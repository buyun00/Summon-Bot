import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { api, editing, entry, host, setup } from './model-fixture.mjs';

test('snapshot caches discovery, retains current choice and projects public settings', async t => {
  const models = setup(t, { connections: [api('a'), api('b', { allowNoKey: false })] });
  host.vision.set('a/extra', { status: 'supported' });
  host.response = () => ({ models: [{ slug: 'extra', display_name: 'More', thinking_levels: ['high', 5, 'bad!'] }] });
  models.attach({ engines: { available: () => [{ id: 'work', name: 'Work' }], discoverModels: async () => { throw Error(); } } });
  const initial = await models.snapshot();
  assert.equal(initial.chat.configured, true);
  assert.deepEqual(initial.connections[0].availableModels, [
    { id: 'a-chat', name: 'a-chat' }, { id: 'extra', name: 'More', thinkingLevels: ['high'], vision: 'supported' },
  ]);
  assert.deepEqual(initial.connections[1].availableModels, []);
  assert.equal(initial.enabledEngines[0].modelSource, 'preset');
  assert.equal(initial.localSubscriptions.sources[0].status, 'missing');
  await models.snapshot();
  assert.equal(host.trace.filter(s => s.startsWith('fetch:')).length, 1);
  host.runtime.getAuth = async () => null;
  await assert.rejects(models.choices('a', true), /API Key/);
});

test('local login states and imports keep identity metadata and probe before activation', async t => {
  const models = editing(t);
  host.files.set('sample-codex', '{');
  host.files.set('sample-grok', JSON.stringify({ identity: 'test-account', authScope: 'local' }));
  assert.deepEqual((await models.localLogins()).sources.map(s => s.status), ['unreadable', 'available']);
  await assert.rejects(models.importLocal('other'), /Codex/);
  await assert.rejects(models.importLocal('codex'), /无法读取/);
  const result = await models.importLocal('grok', { activate: true });
  assert.equal(result.importedId, 'grok-local');
  assert.equal(entry('grok-local').identity, 'test-account');
  assert.equal(host.catalog.activeId, 'grok-local');
  assert.ok(host.trace.indexOf('vision:grok-4.7') < host.trace.lastIndexOf('commit'));
  host.files.set('sample-codex', JSON.stringify({ tokens: {} }));
  await models.importLocal('codex');
  assert.equal(entry('codex-local').identity, 'example@invalid.test');
  assert.throws(() => models.startLogin('codex-local'), /独立订阅/);
});

test('device login keeps only the latest authorization, clears codes and cancels pending work', async t => {
  const models = editing(t, { connections: [{ id: 'sub', kind: 'codex', model: 'demo' }] });
  const pending = [];
  host.runtime.login = (id, mode, flow) => new Promise((resolve, reject) => {
    pending.push({ flow, resolve });
    flow.signal.addEventListener('abort', () => reject(Error('aborted')));
  });
  assert.equal(models.loginStatus('sub').status, 'idle');
  assert.equal(models.startLogin('sub').status, 'starting');
  models.startLogin('sub');
  assert.equal(pending[0].flow.signal.aborted, true);
  const { flow, resolve } = pending[1];
  assert.equal(await flow.prompt({ type: 'select', options: [{ id: 'device_code' }] }), 'device_code');
  flow.notify({ type: 'device_code', userCode: 'example', verificationUri: 'about:blank' });
  pending[0].flow.notify({ type: 'device_code', userCode: 'ignored' });
  assert.equal(models.loginStatus('sub').userCode, 'example');
  assert.equal(models.loginStatus('sub').controller, undefined);
  resolve();
  await new Promise(done => setImmediate(done));
  assert.equal(models.loginStatus('sub').status, 'completed');
  assert.equal(models.loginStatus('sub').userCode, undefined);
  models.startLogin('sub');
  await models.close();
  assert.equal(models.loginStatus('sub').status, 'cancelled');
});

test('quota refresh persists successful, unsupported and stale observations from provider responses', async t => {
  const models = setup(t, { connections: [
    api('deep', { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' }),
    api('router', { provider: 'openrouter', baseUrl: 'https://openrouter.ai' }),
    api('custom', { balancePath: '/balance', balanceField: 'data.amount', balanceCurrency: 'EUR' }),
    api('broken', { balancePath: '/balance', balanceField: 'missing' }),
    api('go', { provider: 'opencode-go' }),
    { id: 'codex', kind: 'codex', model: 'demo', allowNoKey: true },
    { id: 'grok', kind: 'grok', model: 'demo', allowNoKey: true },
  ], activeId: null });
  host.files.set(models.usagePath, JSON.stringify({ broken: { checkedAt: '2026-01-01T00:00:00Z', credits: 8 } }));
  host.files.set('catalog', JSON.stringify(host.catalog));
  await models.initialize();
  host.response = url => {
    if (url.includes('deepseek')) return { balance_infos: [{ total_balance: '3.5', currency: 'CNY' }] };
    if (url.includes('openrouter')) return { data: { total_credits: '10', total_usage: '3' } };
    if (url.includes('inference/go')) throw Error('old endpoint');
    if (url.includes('zen/go')) return { usage: { rolling: { percent: 5 }, weekly: { usagePercent: 60 }, monthly: { percent: 80 } } };
    if (url.includes('/wham/')) return { rate_limit: { primary_window: { used_percent: 51, limit_window_seconds: 18000 } } };
    if (url.includes('/billing')) return { config: { creditUsagePercent: 120, prepaidBalance: { val: 400 } } };
    return { data: { amount: '4.25' } };
  };
  models.attach({ engines: { available: () => [{ id: 'disabled', quota_script: true }] } });
  await models.refreshUsage(true);
  const saved = JSON.parse(host.files.get(models.usagePath));
  assert.deepEqual(saved.deep.balances, [{ amount: 3.5, currency: 'CNY' }]);
  assert.deepEqual(saved.router.balance, { amount: 7, currency: 'USD' });
  assert.deepEqual(saved.custom.balance, { amount: 4.25, currency: 'EUR' });
  assert.deepEqual([saved.broken.status, saved.broken.stale, saved.broken.credits], ['error', true, 8]);
  assert.deepEqual(saved.go.windows.map(w => w.remainingPercent), [95, 40, 20]);
  assert.equal(saved.codex.windows[0].remainingPercent, 49);
  assert.equal(saved.grok.windows[0].remainingPercent, 0);
  assert.equal(saved['executor:disabled'].status, 'unsupported');
  assert.equal(host.trace.at(-1), 'usage');
  const requests = () => host.trace.filter(item => item.startsWith('fetch:')).length;
  const prior = requests();
  await models.refreshUsage(false);
  assert.equal(requests(), prior);
});

test('overlapping refreshes share a request and pausing prevents late data from becoming visible', async t => {
  const models = setup(t, { connections: [api('a', { balancePath: '/wallet', balanceField: 'value' })] });
  const pending = Promise.withResolvers();
  host.response = () => pending.promise;
  const first = models.refreshUsage(true);
  const second = models.refreshUsage(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.trace.filter(s => s.startsWith('fetch:')).length, 1);
  const stopping = models.pauseUsage();
  pending.resolve({ value: 13 });
  await Promise.all([first, second, stopping]);
  assert.deepEqual(JSON.parse(host.files.get(models.usagePath)), {});
});

test('engine history aggregates work sessions and refreshes cached counts after two minutes', t => {
  const models = setup(t, { connections: [], activeId: null });
  let queries = 0, index = 0, now = Date.parse('2026-01-03T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const db = {
    exec() { index++; },
    prepare: () => ({ all() {
      queries++;
      return [
        { engine: 'pi', cnt: 40 }, { engine: 'exec', cnt: 18 },
        { engine: 'other', cnt: 5 }, { engine: 'worker', cnt: 3 },
        { work_engine_id: 'worker', engine: 'exec', cnt: 3, last_at: '2026-01-01' },
      ];
    } }),
  };
  models.attach({ platform: { store: { db } }, engines: { available: () => [{ id: 'other' }, { id: 'worker' }, { id: 'pi' }] } });
  assert.equal(models.summary().primaryEngineId, 'worker');
  now += 119_999;
  models.summary();
  assert.equal(queries, 1);
  now++;
  models.summary();
  assert.deepEqual([queries, index], [2, 1]);
});

test('catalog fallback and merging respect provider-specific rules', async t => {
  const models = setup(t, { connections: [api('a'), api('go', { provider: 'opencode-go' })] });
  const builtins = await models.choices('go');
  assert.ok(builtins.models.length);
  host.response = () => { throw Error('invalid response'); };
  assert.deepEqual(await models.choices('go', true), builtins);
  await assert.rejects(models.choices('a', true), /JSON/);
  host.response = () => ({ unexpected: true });
  assert.deepEqual(await models.choices('go', true), builtins);
  await assert.rejects(models.choices('a', true), /目录/);
  const snap = await models.snapshot();
  assert.deepEqual(snap.connections[0].availableModels, [{ id: 'a-chat', name: 'a-chat' }]);
  host.response = () => ({ data: [{ id: builtins.models[0].id }, { id: 'unlisted' }] });
  const merged = await models.choices('go', true);
  assert.equal(merged.models.length, builtins.models.length + 1);
  assert.equal(merged.models.at(-1).id, 'unlisted');
});

test('executor quotas use the configured tier and preserve local subscription identities', async t => {
  const models = setup(t, {
    connections: [], activeId: null, engineRouting: { plugin: { standard: { model: 'chosen' } } },
  });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.includes('/quota-contract.mjs?t=')) return next(specifier, context);
      return { url: 'data:text/javascript,export function readQuota({model}){return { source: model, windows: [] }}', shortCircuit: true };
    },
  });
  t.after(() => hook.deregister());
  host.files.set('sample-codex', '{}');
  host.files.set('sample-grok', JSON.stringify({ identity: 'local' }));
  models.attach({ engines: {
    available: () => [{ id: 'codex' }, { id: 'grok-build' }, { id: 'plugin', quota_script: true }],
    get: id => ({ id, quota_script: true }), scriptPath: () => 'quota-contract.mjs',
  } });
  await models.refreshUsage(true);
  const data = JSON.parse(host.files.get(models.usagePath));
  assert.equal(data['executor:plugin'].source, 'chosen');
  assert.equal(data['executor:codex'].accountId, 'sample');
  assert.equal(data['executor:grok'].identity, 'local');
});
