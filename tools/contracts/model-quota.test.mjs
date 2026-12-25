import assert from 'node:assert/strict';
import test from 'node:test';
import { ModelConnections } from '../../capabilities/models/service.mjs';
import { AttentionScheduler } from '../../capabilities/platform/attention-scheduler.mjs';

const checkedAt = '2026-01-02T12:00:00Z';
const earlier = '2026-01-02T11:00:00Z';
const engine = id => ({ id, name: id, available: true, quota_script: true });
const connection = (id, provider = id) => ({
  id, kind: 'api', provider, allowNoKey: true, balancePath: '/balance', balanceField: 'amount',
});
const windows = (...values) => ({ status: 'ready', checkedAt, windows: values.map(remainingPercent => ({ remainingPercent })) });

// No host initialization, login discovery, model probes, usage requests or real session history.
function fixture({ usage = {}, active = [], stats = [], engines = [] } = {}) {
  return Object.assign(Object.create(ModelConnections.prototype), {
    configured: {}, usage, pendingUsage: new Map(), engines: { available: () => engines },
    platform: { activeSessionRecords: () => active.map(engine => ({ engine })) },
    catalog: () => ({ connections: [] }),
    publicEntry: entry => ({ id: entry.id }),
    chatVisionWarning: () => null,
    recentEngineStats: () => new Map(stats.map(([id, count, lastAt]) => [id, { count, lastAt }])),
    engineUsageTarget(item) {
      if (item.id === 'codex') return { id: 'executor:codex' };
      if (item.id === 'grok-build') return { id: 'executor:grok' };
      return ModelConnections.prototype.engineUsageTarget.call(this, item);
    },
  });
}

test('empty, unconfigured and unsupported connections do not produce quota tanks', () => {
  const models = fixture({ usage: { ignored: { status: 'unsupported' }, 'executor:off': { status: 'unsupported' } } });
  const connections = [connection('ignored'), { ...connection('off'), allowNoKey: false }, { id: 'plain', allowNoKey: true }];
  assert.deepEqual(models.summary({ connections }), {
    activeId: null, primaryEngineId: null, sidebarSlots: [], tanks: [],
    chat: { name: '尚未选择模型', configured: false, usage: { status: 'unconfigured' } },
  });
  assert.deepEqual(models.buildQuotaTanks({}, [engine('off'), { id: 'no-script' }]), []);
  assert.equal(models.summary({ activeId: 'missing', connections }).chat.usage.status, 'unavailable');
});

test('shared account merges chat and engine, preferring ready then most recent usage', () => {
  const ready = { ...windows(74, 19.6), accountId: 'acct' };
  const usage = {
    a: { ...windows(80), checkedAt: earlier, accountId: 'acct' },
    b: { status: 'loading', identity: 'first', accountId: 'acct' },
    'executor:codex': ready,
    low: windows(15),
  };
  const models = fixture({ usage, active: ['codex'], engines: [engine('codex')] });
  const connections = ['a', 'b'].map(id => ({ id, kind: 'codex', allowNoKey: true }));
  const summary = models.summary({
    activeId: 'a', roleRouting: { conversation: { connection_id: 'b' } },
    connections: [...connections, connection('low')],
  });
  assert.equal(summary.primaryEngineId, 'codex');
  assert.deepEqual(summary.sidebarSlots, [
    { tankId: 'codex:acct:acct', roleLabel: '聊天·引擎' }, { tankId: 'conn:low', roleLabel: '偏低' },
  ]);
  assert.equal(summary.tanks.length, 2);
  assert.deepEqual(summary.tanks[1], {
    id: 'codex:acct:acct', shortLabel: 'Codex', brand: 'Codex', name: 'Codex', identity: 'first',
    kind: 'window', status: 'ready', stale: false, alert: false, activeNow: true,
    primaryPercent: 20, balanceLabel: null, resetCredits: null, checkedAt, error: null, usage: ready, sidebarRole: '聊天·引擎',
    connectionIds: ['a', 'b'], engineIds: ['codex'],
    uses: [
      { kind: 'chat', id: 'a', label: '聊天主脑', active: true },
      { kind: 'chat', id: 'b', label: '聊天路由', active: true },
      { kind: 'engine', id: 'codex', label: 'codex', active: true },
    ],
  });
});

test('account identity and matched connections share usage without conflating duplicate brands', () => {
  const usage = {
    'executor:grok': { ...windows(81), identity: 'NAME@EXAMPLE' },
    'executor:agent': { matchedConnectionId: 'a', status: 'ready', credits: 10 },
    'executor:custom': { identity: 'Guest', status: 'loading' },
    a: { status: 'error', checkedAt, identity: 'abcdefghi@example' },
  };
  const models = fixture({ usage, engines: ['grok-build', 'agent', 'custom'].map(engine) });
  const connections = [
    { id: 'g', kind: 'grok', allowNoKey: true, identity: 'name@example' },
    connection('a', 'openai'), { ...connection('b', 'openai'), name: 'other' },
  ];
  const tanks = models.buildQuotaTanks({ connections });
  const byId = Object.fromEntries(tanks.map(tank => [tank.id, tank]));
  assert.equal(tanks.length, 4);
  assert.deepEqual(byId['grok:id:name@example'].engineIds, ['grok-build']);
  assert.equal(byId['conn:a'].balanceLabel, '$10.0');
  assert.equal(byId['conn:a'].shortLabel, 'OpenAI·abcdefgh');
  assert.equal(byId['conn:b'].shortLabel, 'OpenAI·other');
  assert.equal(byId['custom:id:guest'].kind, 'loading');
});

test('local account aliases and engines merge by normalized path without losing ready usage', t => {
  t.mock.property(process, 'env', { CODEX_HOME: 'sample', GROK_AUTH_PATH: 'sample/other.json' });
  const connections = [
    { id: 'local', kind: 'codex', authMode: 'codex-local', allowNoKey: true },
    { id: 'alias', kind: 'codex', authMode: 'codex-local', authFile: 'sample/sub/../auth.json', allowNoKey: true },
    { id: 'other', kind: 'grok', authMode: 'grok-local', allowNoKey: true },
  ];
  const models = fixture({ usage: { local: windows(52), alias: { status: 'loading' } } });
  const tanks = models.buildQuotaTanks({ connections }, [engine('codex'), engine('grok-build')]);
  assert.equal(tanks.length, 2);
  const codex = tanks.find(tank => tank.engineIds.includes('codex'));
  assert.deepEqual(codex.connectionIds, ['local', 'alias']);
  assert.equal(codex.primaryPercent, 52);
  assert.deepEqual(tanks.find(tank => tank.engineIds.includes('grok-build')).connectionIds, ['other']);
});

test('low quota precedes active, error and idle tanks, including clamping and stale flags', () => {
  const usage = {
    bad: { status: 'error', checkedAt, error: 'unavailable' }, a: windows(98), lo: windows(15),
    neg: windows(-1), hi: windows(116), b: windows(16), idle: windows(54),
  };
  const connections = Object.keys(usage).map(id => connection(id));
  const tanks = fixture({ usage }).buildQuotaTanks({ connections, activeId: 'a', roleRouting: { pi_session: { connection_id: 'b' } } });
  assert.deepEqual(tanks.map(t => [t.id, t.primaryPercent, t.alert]), [
    ['conn:neg', 0, true], ['conn:lo', 15, true], ['conn:b', 16, false], ['conn:a', 98, false],
    ['conn:bad', null, true], ['conn:idle', 54, false], ['conn:hi', 100, false],
  ]);
  assert.equal(tanks[4].stale, true);
  assert.equal(tanks[4].error, 'unavailable');
});

test('balance display retains currency, precision, positive wallet preference and provider labels', () => {
  for (const [provider, label, data, balance] of [
    ['opencode-go', 'Go', { balances: [{ amount: 0 }, { amount: 9, currency: 'cny' }] }, '¥9.00'],
    ['opencode', 'OpenCode', { balances: [{ amount: -10, currency: 'RMB' }] }, '¥-10.0'],
    ['deepseek', 'DeepSeek', { balance: { amount: 100, currency: 'eur' } }, '€100'],
    ['openrouter', 'OpenRouter', { balance: { amount: 42, currency: 'jpy' } }, 'JPY 42.0'],
    ['anthropic', 'Claude', { balance: { amount: 'N/A' } }, null],
    ['xai', 'xAI', { credits: 0 }, '$0.00'],
    ['any-other-provider', 'any-other-pr', { balance: { amount: 2.35 } }, '$2.35'],
  ]) {
    const models = fixture({ usage: { a: { status: 'ready', ...data } } });
    const [tank] = models.buildQuotaTanks({ connections: [connection('a', provider)] });
    assert.deepEqual([tank.shortLabel, tank.balanceLabel], [label, balance]);
  }
});

for (const [criterion, ids, active, stats, expected] of [
  ['count', ['a', 'b'], ['a'], [['a', 1], ['b', 2]], 'b'],
  ['running', ['a', 'b'], ['b'], [['a', 1, checkedAt], ['b', 1, earlier]], 'b'],
  ['recency', ['a', 'b'], [], [['a', 1, earlier], ['b', 1, checkedAt]], 'b'],
  ['preferred order', ['codex', 'agy'], [], [], 'agy'],
  ['alphabetical', ['z', 'a'], [], [], 'a'],
  ['excluded session engines', ['exec', 'pi', 'a'], ['exec', 'pi'], [], 'a'],
]) {
  test('primary engine selection by ' + criterion, () => {
    const models = fixture({ active, stats, engines: ids.map(engine), usage: { 'executor:codex': { accountId: 'demo' } } });
    const { primaryEngineId, sidebarSlots } = models.summary();
    assert.equal(primaryEngineId, expected);
    assert.deepEqual(sidebarSlots.map(slot => slot.roleLabel), ['主引擎', '引擎']);
  });
}

test('sidebar favors represented engines, then role routing, balance or an idle route', () => {
  const models = fixture({ stats: [['plain', 9]], usage: { a: { credits: 42 } } });
  const plain = { id: 'plain' };
  const catalog = { connections: [connection('a')], roleRouting: { conversation: { connection_id: 'a' } } };
  const summary = models.summary(catalog, [plain, engine('worker')]);
  assert.equal(summary.primaryEngineId, 'worker');
  assert.deepEqual(summary.sidebarSlots, [{ tankId: 'conn:a', roleLabel: '聊天' }, { tankId: 'engine:worker', roleLabel: '主引擎' }]);
  assert.equal(models.summary({}, [plain]).primaryEngineId, 'plain');
  assert.deepEqual(models.summary({ connections: [connection('a')] }).sidebarSlots, [{ tankId: 'conn:a', roleLabel: '余额' }]);
  assert.deepEqual(models.summary({ connections: [connection('b')] }).sidebarSlots, [{ tankId: 'conn:b', roleLabel: '路由' }]);
  const busy = fixture({ stats: [['primary', 8], ['worker', 3]], engines: ['backup', 'primary', 'worker'].map(engine) });
  assert.deepEqual(busy.summary().sidebarSlots.map(slot => slot.tankId), ['engine:primary', 'engine:worker']);
});

test('stamina limits display to two windows, preserves the global minimum and reports reset time', t => {
  const now = Date.parse(checkedAt);
  t.mock.method(Date, 'now', () => now);
  const models = fixture();
  const reset = minutes => new Date(now + minutes * 60000).toISOString();
  const w = (durationMinutes, remainingPercent, minutes) => ({ durationMinutes, remainingPercent, resetsAt: reset(minutes) });
  const show = (...windows) => models.engineStaminaSummary(engine('e'), {}, [
    { engineIds: ['e'], primaryPercent: 1, stale: true, usage: { windows } },
  ]);
  assert.deepEqual(show(w(300, 20, 2.1), w(10080, 19, 65), w(300, 1, 9)), {
    state: 'ready', text: 'ready · 5h余 20%（3m后重置） / 周余 19%（1h后重置） · 缓存', primaryPercent: 1,
  });
  assert.equal(show(w(43200, 1, 2880), w(10, 21, 1)).text, 'ready · 月余 1%（2d后重置） / 余 21% · 缓存');
  assert.equal(show(w(10, 1, -5), {}).text, 'ready · 余 1% / 余 0% · 缓存');
});

test('stamina keeps engine availability, balance and missing telemetry separate', () => {
  const models = fixture({ usage: {
    'executor:charged': { credits: 5, stale: true }, 'executor:failed': { status: 'error' },
  } });
  assert.equal(models.engineStaminaSummary(null), null);
  assert.equal(models.engineStaminaSummary({ runtime_error: 'X'.repeat(90) }).text, 'needs_auth (' + 'X'.repeat(80) + ')');
  assert.deepEqual(models.engineStaminaSummary({ installed: true }), { state: 'disabled', text: 'disabled' });
  assert.deepEqual(models.engineStaminaSummary({}), { state: 'missing', text: 'not_installed' });
  assert.equal(models.engineStaminaSummary({ available: true, id: 'plain' }).text, 'ready');
  assert.equal(models.engineStaminaSummary(engine('idle')).text, 'ready');
  assert.equal(models.engineStaminaSummary(engine('charged')).text, 'ready · 余额 $5.00 · 缓存');
  assert.equal(models.engineStaminaSummary(engine('failed')).text, 'ready · 额度查询暂不可用');
});

test('scheduler honors explicit reserve and confirmed quota errors without hardcoded percentage cutoffs', () => {
  const nowMs = Date.parse(checkedAt);
  for (const [sample, opts, code] of [
    [windows(90, 25), { nowMs }, undefined],
    [windows(90, 25), { nowMs, reservePercent: 25 }, 'below_explicit_reserve'],
    [windows(90, 26), { nowMs, reservePercent: 25 }, undefined],
    [{ ...windows(90), checkedAt: earlier }, { nowMs }, undefined],
    [{ status: 'error', error: { status: 429, code: 'rate_limit_exceeded' } }, { nowMs }, 'quota_error'],
    [{ status: 'error', error: { message: 'transient network timeout' } }, { nowMs }, undefined],
    [{ status: 'ready', checkedAt }, { nowMs }, undefined],
  ]) {
    const models = fixture({ usage: { 'executor:worker': sample } });
    const scheduler = new AttentionScheduler({ platform: { models, engines: { get: engine } } });
    const result = scheduler.checkExternalQuotaAdmission('worker', opts);
    assert.deepEqual([result.allowed, result.code], [!code, code]);
  }
});
