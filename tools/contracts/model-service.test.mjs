import assert from 'node:assert/strict';
import test from 'node:test';
import { api, editing, entry, host, setup, slot } from './model-fixture.mjs';

test('first setup, old catalog normalization and cached usage restoration', async t => {
  const models = setup(t);
  host.files.set(models.usagePath, JSON.stringify({ valid: { status: 'ready' }, skip: 2 }));
  assert.equal(await models.initialize(), models);
  assert.equal(host.catalog.activeId, 'api-deepseek');
  assert.equal(models.isConfigured(entry('api-deepseek')), true);
  assert.deepEqual(host.trace, ['init', 'prune']);
  assert.deepEqual(Object.keys(models.usage), ['valid']);
  const prior = { ...host.catalog, schemaVersion: 2, roleRouting: { conversation: slot('api-deepseek', 'old', 'high') } };
  delete prior.workStyle;
  host.files.set('catalog', JSON.stringify(prior));
  await models.initialize();
  assert.equal(host.catalog.schemaVersion, 3);
  assert.equal(host.catalog.roleRouting.conversation.thinking_level, null);
  await models.close();
});

test('API connection discovery uses the supplied protocol before saving and never persists a key in catalog data', async t => {
  const models = editing(t, { connections: [], activeId: null });
  // Keep the post-save server tool lookup separate from the initial request with the supplied key.
  t.mock.method(models, 'choices', async (id, discover) => {
    host.trace.push('choices:' + id + ':' + discover);
    return { source: 'provider', models: [] };
  });
  let request;
  host.response = (url, init) => { request = [url, init]; return { data: [{ slug: 'discovered' }] }; };
  const result = await models.save({ id: 'custom', kind: 'api', api: 'anthropic-messages', apiKey: ' example ', baseUrl: 'https://example.invalid/' });
  assert.equal(result.savedId, 'custom');
  assert.equal(request[0], 'https://example.invalid/v1/models');
  assert.equal(request[1].headers['x-api-key'], 'example');
  assert.equal(request[1].redirect, 'error');
  assert.equal(host.catalog.activeId, 'custom');
  assert.equal(entry('custom').model, 'discovered');
  assert.equal(entry('custom').apiKey, undefined);
  assert.ok(host.authorized.has('custom'));
  assert.equal(host.probes[0].force, true);
  assert.deepEqual(host.trace, ['fetch:https://example.invalid/v1/models', 'vision:discovered', 'commit',
    'models.changed', 'choices:custom:true', 'refresh:false', 'snapshot']);
});

test('new activation failure persists a non-active connection but suppresses success callbacks', async t => {
  const models = editing(t);
  host.probe = () => ({ status: 'unknown', detail: 'offline' });
  await assert.rejects(models.save(api('c', { activate: true })), error => {
    assert.equal(error.code, 'vision_probe_inconclusive');
    assert.equal(error.status, 422);
    assert.equal(error.details.savedId, 'c');
    return true;
  });
  assert.equal(host.catalog.activeId, 'a');
  assert.equal(entry('c').model, 'c-chat');
  assert.deepEqual(host.trace, ['vision:c-chat', 'commit', 'models.changed']);
});

test('changing a bound endpoint probes distinct active, Pi and Bot models before committing', async t => {
  const models = editing(t, { roleRouting: { conversation: slot(), pi_session: slot('a', 'pi') } });
  models.attach({ platform: { manager: { list: () => [
    { name: 'one', model: { mode: 'custom', connection_id: 'a', id: 'bot' } },
    { name: 'two', model: { mode: 'follow_connection', connection_id: 'a' } },
  ] } } });
  host.probe = ({ modelId }) => ({ status: modelId === 'bot' ? 'unsupported' : 'supported' });
  await assert.rejects(models.save({ id: 'a', kind: 'api', baseUrl: 'https://new.invalid', model: 'new' }), {
    code: 'vision_unsupported_for_chat', status: 422,
  });
  assert.equal(entry('a').model, 'a-chat');
  assert.deepEqual(host.trace, ['vision:new', 'vision:pi', 'vision:bot']);
  host.trace.length = 0;
  await models.save({ id: 'a', kind: 'api', model: 'new', contextWindow: '8192', maxTokens: '512' });
  assert.equal(entry('a').contextWindow, 8192);
  assert.deepEqual(host.trace, ['vision:new', 'commit', 'models.changed', 'refresh:false', 'snapshot']);
});

test('invalid saves and persistence failures cannot commit or trigger side effects', async t => {
  const models = editing(t);
  for (const [input, message] of [
    [api('bad id'), /无效的连接编号/], [api('c', { apiKey: ' ' }), /无效的 API Key/],
    [api('c', { baseUrl: 'https://example.invalid?x' }), /API 地址/],
    [api('c', { balancePath: '//other.invalid' }), /同一个 API/],
    [api('c', { api: 'wrong' }), /API 协议/], [{ id: 'a', kind: 'codex' }, /不同类型/],
    [api('c', { thinkingLevel: '!' }), /思考强度/], [api('c', { model: '' }), /默认模型 ID/],
  ]) await assert.rejects(models.save(input), message);
  host.trace.length = 0;
  host.writeError = Error('rejected');
  await assert.rejects(models.save(api('c')), /rejected/);
  assert.equal(entry('c'), undefined);
  assert.deepEqual(host.trace, []);
});

test('selection preserves customized non-chat slots and removal falls back only to supported vision', async t => {
  const models = editing(t, { roleRouting: { fast_read: slot('a', 'fast'), pi_session: slot('a', 'pi') } });
  host.vision.set('a/a-chat', { status: 'supported' });
  await models.select('b');
  assert.equal(host.catalog.roleRouting.conversation.connection_id, 'b');
  assert.equal(host.catalog.roleRouting.fast_read.model, 'fast');
  assert.equal(host.catalog.roleRouting.pi_session.model, 'pi');
  await models.remove('b');
  assert.equal(host.catalog.activeId, 'a');
  assert.equal(host.catalog.roleRouting.conversation, null);
  assert.deepEqual(host.trace.slice(-4), ['commit', 'prune:b', 'models.changed', 'snapshot']);
  await models.select(null);
  assert.equal(host.catalog.activeId, null);
  await assert.rejects(models.remove('missing'), { code: 'connection_not_found' });
});

test('a save that needs no probe joins the write queue before a subsequent delete', async t => {
  const models = editing(t);
  await Promise.all([models.save(api('new')), models.remove('new')]);
  assert.equal(entry('new'), undefined);
  assert.equal(host.trace.filter(item => item === 'commit').length, 2);
  assert.equal(host.trace.filter(item => item === 'vision:new-chat').length, 0);
});

test('saving an idle connection probes only after commit and cache eviction', async t => {
  const models = editing(t);
  await models.save(api('new'));
  await new Promise(done => setImmediate(done));
  assert.deepEqual(host.trace, ['commit', 'models.changed', 'vision:new-chat', 'refresh:false', 'snapshot', 'models.changed']);
});

test('startup and bot checks avoid duplicate vision calls and report invalidation', async t => {
  const models = setup(t, { roleRouting: { conversation: slot(), pi_session: slot() } });
  await models.probeActiveChatModelsOnStartup();
  assert.equal(host.probes.length, 1);
  assert.deepEqual(host.events[0], ['models.changed', { reason: 'startup_vision_probe' }]);
  await models.ensureBotModelVision({ mode: 'follow_connection', connection_id: 'b' });
  assert.equal(host.probes.length, 2);
  host.vision.set('a/a-chat', { status: 'unsupported', detail: 'text only' });
  await models.probeActiveChatModelsOnStartup();
  assert.equal(host.probes.length, 2);
  assert.equal(models.summary().chatVisionWarning.connection_id, 'a');
  host.probe = () => ({ status: 'unsupported' });
  models.handleRuntimeVisionFailure({ connectionId: 'a', modelId: 'a-chat' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.vision.has('a/a-chat'), false);
  assert.equal(host.probes.at(-1).force, true);
  assert.deepEqual(host.events.at(-1), ['models.changed', { id: 'a', reason: 'vision_runtime_invalidated' }]);
});

test('model test distinguishes image, text-only, inconclusive and broken streams', async t => {
  const models = setup(t);
  const supported = await models.testConnection('a');
  assert.equal(supported.latencyMs, 2);
  assert.equal(supported.vision.status, 'supported');
  host.probe = () => ({ status: 'unsupported' });
  assert.equal((await models.testConnection('a')).preview, 'OK');
  host.runtime.streamSimple = () => [{ type: 'error', reason: 'bad stream' }];
  await assert.rejects(models.testConnection('a'), { status: 400, code: 'model_test_failed' });
  host.probe = () => ({ status: 'unknown' });
  await assert.rejects(models.testConnection('a'), { status: 400, code: 'model_test_failed' });
});
