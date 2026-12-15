import assert from 'node:assert/strict';
import test from 'node:test';
import { editing, host, setup, slot } from './model-fixture.mjs';

test('binding modes preserve explicit purpose overrides, observer inheritance and validation', t => {
  const models = setup(t, { roleRouting: { fast_read: slot('b', 'read') } });
  assert.deepEqual(models.selectBinding(), { mode: 'follow_default' });
  assert.equal(models.selectBinding(null), null);
  assert.deepEqual(models.selectBinding('a'), { mode: 'follow_connection', connection_id: 'a' });
  const binding = models.selectBinding({
    mode: 'custom', connection_id: 'a', id: ' custom ', purposes: { pi_session: { connection_id: 'b', id: ' pi ', thinking_level: '' } },
  });
  assert.deepEqual(binding.purposes.pi_session, { connection_id: 'b', id: 'pi', thinking_level: null });
  assert.equal(models.resolveForBot({ model: binding }).id, 'custom');
  assert.equal(models.resolveAllForBot(binding).pi_session.id, 'pi');
  assert.equal(models.resolveTaskObserver().id, 'read');
  for (const [input, code] of [
    ['missing', 'connection_not_found'], [{ mode: 'other' }, 'invalid_model_binding'],
    [{ connection_id: 'a', id: 'bad\nid' }, 'invalid_model_id'],
    [{ connection_id: 'a', purposes: { pi_session: { thinking_level: '!' } } }, 'invalid_thinking_level'],
  ]) assert.throws(() => models.selectBinding(input), { code });
});

test('routing merges roles, clears inherited effort, validates shared vision once and applies search exclusions', async t => {
  const models = editing(t, {
    roleRouting: { conversation: slot('a', 'old', 'high'), pi_session: slot('a', 'old', 'high') },
    engineRouting: { demo: { standard: { model: 'old', effort: 'low', when: 'default' }, deep: { model: 'd' } } },
    searchRouting: { x_search: { prefer: ['a'] } },
  });
  await models.saveRouting({
    merge: true, work_style: ' DEEP ', autoGrantPurposeConnections: false,
    roleRouting: { conversation: slot('b', 'next', 'high'), pi_session: { connection_id: 'b', model: 'next' }, fast_read: slot('a', 'flash') },
    engineRouting: { demo: { standard: { effort: ' HIGH ' }, deep: null } },
    search_routing: { web_search: { prefer: ['a', ' b ', 'b'], disable: ['a'] } },
  });
  const cat = host.catalog;
  assert.equal(cat.activeId, 'b');
  assert.equal(cat.autoGrantPurposeConnections, false);
  assert.equal(cat.workStyle, 'deep');
  assert.deepEqual(cat.roleRouting.conversation, slot('b', 'next', 'high'));
  assert.deepEqual(cat.roleRouting.pi_session, slot('b', 'next'));
  assert.deepEqual(cat.engineRouting.demo, { standard: { model: 'old', effort: 'high', when: 'default' } });
  assert.deepEqual(cat.searchRouting, { x_search: { prefer: ['a'] }, web_search: { prefer: ['b'], disable: ['a'] } });
  assert.equal(cat.autoConfig.source, 'manual');
  assert.deepEqual(host.trace, ['vision:next', 'commit', 'models.changed', 'refresh:false', 'snapshot']);
});

test('role partial updates distinguish omitted thinking, explicit reset, replacement and work style change', async t => {
  const models = editing(t, { roleRouting: { conversation: slot('a', 'special', 'high'), pi_session: slot('b', 'special', 'high') } });
  await models.saveRouting({ merge: true, roleRouting: { conversation: {}, pi_session: { thinking_level: '' } } });
  assert.equal(host.catalog.roleRouting.conversation.thinking_level, 'high');
  assert.equal(host.catalog.roleRouting.pi_session.thinking_level, null);
  await models.saveRouting({ workStyle: 'economy', search_routing: null });
  assert.equal(host.catalog.roleRouting.conversation.thinking_level, null);
  await models.saveRouting({ roleRouting: { conversation: null }, searchRouting: { web_search: { prefer: ['a'] } }, markCustomized: false });
  assert.equal(host.catalog.roleRouting.conversation, null);
  assert.equal(host.catalog.autoConfig.customized, false);
  assert.deepEqual(host.catalog.searchRouting, { web_search: { prefer: ['a'] } });
});

test('routing errors before probes and during mutation leave the catalog unchanged and writes recover', async t => {
  const models = editing(t);
  const original = structuredClone(host.catalog);
  for (const [input, code] of [
    [null, 'invalid_model_routing'], [{ workStyle: 'invalid' }, 'invalid_model_routing'],
    [{ roleRouting: [] }, 'invalid_model_routing'], [{ roleRouting: { conversation: {} } }, 'connection_not_found'],
    [{ roleRouting: { conversation: slot('a', 'bad\nmodel') } }, 'invalid_model_id'],
    [{ roleRouting: { conversation: slot('a', 'chat', '!') } }, 'invalid_thinking_level'],
    [{ engineRouting: { demo: { deep: { model: 'other' } } } }, 'invalid_model_routing'],
    [{ engineRouting: { demo: { standard: { model: 'm', effort: '!' } } } }, 'invalid_thinking_level'],
    [{ searchRouting: { web_search: { prefer: ['unavailable'] } } }, 'connection_not_found'],
    [{ search_routing: { x_search: { disable: 'bad' } } }, 'invalid_model_routing'],
  ]) await assert.rejects(models.saveRouting(input), { code });
  assert.deepEqual(host.catalog, original);
  assert.deepEqual(host.trace, []);
  await models.saveRouting({ workStyle: 'deep' });
  assert.equal(host.catalog.workStyle, 'deep');
});

test('recommendation validates AI model IDs, fallback, effort, deduplication and request limits', async t => {
  const models = editing(t);
  models.attach({ engines: {
    available: () => [{ id: 'custom' }],
    discoverModels: async () => ({ source: 'local', models: [{ id: 'new-high' }, { id: 'fast' }] }),
  } });
  let request;
  host.runtime.streamSimple = (_, context, options) => {
    request = [JSON.parse(context.messages[0].content[0].text), options];
    const result = { rationale: '  chosen  ', roleRouting: { conversation: slot('b'), pi_session: slot('b', 'invented') },
      engineRouting: { custom: { standard: { model: 'fast', effort: ' LOW ', when: ' now ' }, deep: { model: 'not-found' } } } };
    return [{ type: 'text_delta', delta: 'json ' + JSON.stringify(result) }, { type: 'done' }];
  };
  const res = await models.autoRecommend();
  assert.deepEqual(res.autoRecommendation, { applied: true, source: 'ai', rationale: 'chosen' });
  assert.equal(request[0].chat_connections.length, 2);
  assert.equal(request[1].maxTokens, 1400);
  assert.equal(request[1].maxRetries, 0);
  assert.deepEqual(host.catalog.roleRouting.conversation, slot('b'));
  assert.deepEqual(host.catalog.roleRouting.pi_session, slot('a'));
  assert.equal(host.catalog.roleRouting.task_observer, null);
  assert.equal(host.catalog.activeId, 'b');
  assert.deepEqual(host.catalog.engineRouting.custom.standard, { model: 'fast', effort: 'low', when: 'now' });
  assert.equal(host.catalog.engineRouting.custom.deep, undefined);
  assert.deepEqual(host.probes.map(p => p.modelId), ['b-chat', 'a-chat']);
});

test('recommendation preview deduplicates vision and falls back through existing and configured models', async t => {
  const models = editing(t, { roleRouting: { pi_session: slot('a', 'still-valid') } });
  host.probe = ({ modelId }) => ({ status: modelId === 'a-chat' ? 'unknown' : 'supported' });
  const before = structuredClone(host.catalog);
  const result = await models.autoRecommend({ apply: false });
  assert.equal(result.autoRecommendation.source, 'heuristic');
  assert.equal(result.autoRecommendation.applied, false);
  assert.deepEqual(host.probes.map(input => input.modelId), ['a-chat', 'b-chat', 'still-valid']);
  assert.deepEqual(host.catalog, before);
  assert.ok(!host.trace.includes('refresh:false'));
});

test('automatic engine-only recommendations share in-flight work and preserve existing routing', async t => {
  const models = editing(t, {
    connections: [], activeId: null, engineRouting: { codex: { standard: { model: 'keep' } } },
  });
  const inventory = {
    agy: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
    codex: ['sol', 'astra', 'terra'], 'claude-code': ['sonnet', 'opus', 'haiku'],
    opencode: ['deepseek-v4.1-flash', 'deepseek-v4-pro'],
  };
  models.attach({ engines: {
    available: () => Object.keys(inventory).map(id => ({ id })),
    discoverModels: async id => ({ models: inventory[id].map(id => ({ id })) }),
  } });
  const run = () => models.autoRecommend({ reason: 'engine_enabled', onlyMissingEngines: true });
  await Promise.all([run(), run()]);
  const tiers = host.catalog.engineRouting;
  assert.equal(tiers.codex.standard.model, 'keep');
  assert.equal(tiers.agy.deep.model, 'gemini-4-neon');
  assert.equal(tiers['claude-code'].fast.model, 'haiku');
  assert.equal(tiers.opencode.standard.model, 'deepseek-v4.1-flash');
  assert.equal(host.catalog.autoConfig.customized, true);
  assert.deepEqual(host.trace, ['commit', 'models.changed', 'refresh:false', 'snapshot']);
});

test('conflicting route edits re-check the live catalog after the vision probe', async t => {
  const models = editing(t);
  const pending = Promise.withResolvers();
  host.probe = () => pending.promise;
  const write = models.saveRouting({ roleRouting: { conversation: slot('b') } });
  await models.remove('b');
  pending.resolve({ status: 'supported' });
  await assert.rejects(write, { code: 'connection_not_found' });
  assert.equal(host.catalog.activeId, 'a');
  assert.equal(host.trace.filter(item => item === 'commit').length, 1);
});

test('engine enablement schedules only missing tiers and returns detached saved settings', t => {
  const models = setup(t, { engineRouting: { ready: { standard: { model: 'existing' } } } });
  const calls = [];
  t.mock.method(models, 'autoRecommend', async args => { calls.push(args); });
  models.engineTiers('ready').standard.model = 'other';
  models.ensureEngineRouting('ready');
  models.ensureEngineRouting('new');
  assert.equal(models.engineTiers('ready').standard.model, 'existing');
  assert.deepEqual(calls, [{ apply: true, onlyMissingEngines: true, reason: 'engine_enabled' }]);
});
