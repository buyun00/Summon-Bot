import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';
import { indexExecutionPages } from '../../capabilities/platform/execution-pages.mjs';
import { RecordStore } from '../../capabilities/shared/store.mjs';

const user = { kind: 'user', id: 'user' };
const context = { actor: user };
const payload = { revision: 4, name: 'one' };
const key = 'a/b%2F';
const encoded = 'a%2Fb%252F';
const get = (deps, path, query = '') => createApi(deps)('GET', '/api/' + path, new URLSearchParams(query), {});

test('health, unmatched paths and method mismatches avoid accidental prefix matches', async () => {
  assert.deepEqual(await get({}, 'health'), { ok: true, service: 'summon-platform' });
  const route = createApi({});
  for (const path of ['api/health', '/api/health/', '/api//rooms', '/api/rooms-more', '/api/rooms/r/tasks/t/extra',
    '/api/bots/b/restore/', '/api/engines//file', '/api/model-settings/connections/c/not-models',
    '/api/files/f/download/preview', '/api/attachments/a/logs', '/api/vault/key/more', '/api/runtime', '/api/unknown']) {
    assert.equal(await route('GET', path, new URLSearchParams(), {}), undefined, path);
  }
  for (const path of ['state', 'bots', 'rooms', 'engines', 'events', 'wakeups', 'calls/c', 'usage', 'push/status',
    'files', 'workspaces', 'host-experience', 'onboarding', 'summon/detail', 'model-settings', 'secrets/deliver']) {
    assert.equal(await route('OPTIONS', '/api/' + path, new URLSearchParams(), {}), undefined, path);
  }
});

test('platform names, arguments and idempotency conflict take precedence over dispatch', async t => {
  const result = { result: 'nested', call_id: 'raw' };
  const executeTool = t.mock.fn(() => result);
  const route = createApi({ platform: { executeTool } });
  const post = (path, body, header) => route('POST', '/api/platform/' + path, new URLSearchParams(), body, header);
  assert.equal(await post('read_item', { arguments: payload, clientId: 'id' }, 'id'), result);
  assert.equal(await post('read_item', { arguments: null }), result);
  assert.equal(await post('not-valid', {}), undefined);
  await assert.rejects(post('read_item', { extra: true }), { code: 'invalid_arguments', status: 400 });
  await assert.rejects(post('not-valid', { clientId: 'x' }, 'y'), { code: 'client_id_conflict', status: 409 });
  assert.deepEqual(executeTool.mock.calls.map(c => c.arguments), [
    ['read_item', payload, { ...context, clientId: 'id' }], ['read_item', {}, { ...context, clientId: undefined }],
  ]);
});

for (const [path, kind, query, scope] of [
  ['bots', 'bot', 'room=R&bot=B', { kind: 'room', id: 'R' }],
  ['rooms', 'room', 'bot=B&space_kind=file&space_id=F', { kind: 'bot', id: 'B' }],
  ['wakeups', 'wakeup', 'space_kind=file&space_id=F', { kind: 'file', id: 'F' }],
  ['events', 'event', 'space_kind=room', undefined], ['files', 'file', '', undefined], ['workspaces', 'workspace', '', undefined],
]) {
  test('GET ' + path + ' resolves scope and pagination', async () => {
    const value = await get({ platform: { find: (...args) => args } }, path, 'cursor=c&query=test&' + query);
    assert.deepEqual(value, [{ kind, scope, cursor: 'c', query: 'test' }, context]);
  });
}

for (const [path, kind] of [
  ['files', 'file'], ['workspaces', 'workspace'], ['events', 'event'], ['calls', 'call'],
  ['executions/session', 'session'], ['executions/conversation', 'conversation'],
]) {
  test('GET ' + path + ' decodes once and limits workspace parameters', async () => {
    const value = await get({ platform: { read: (...args) => args } }, path + '/' + encoded, 'path=P&directory=D&revision=3&limit=100');
    assert.deepEqual(value, [{ ref: { kind, id: key }, cursor: undefined, revision: 3, limit: 100,
      ...(kind === 'workspace' && { path: 'P', directory: 'D' }) }, context]);
  });
}

test('malformed IDs and invalid read pagination fail before access', async () => {
  for (const path of ['bots/%', 'files/%', 'rooms/%', 'engines/%', 'events/%', 'workspaces/%', 'model-settings/connections/%']) {
    await assert.rejects(get({}, path), URIError);
  }
  for (const query of ['limit=101', 'limit=1.2', 'limit=0', 'revision=0', 'revision=invalid']) {
    await assert.rejects(get({}, 'calls/c', query), { status: 400, code: query.startsWith('limit') ? 'invalid_page' : 'invalid_revision' });
  }
});

for (const [path, tool, extra = {}, method = 'POST'] of [
  ['bots', 'create_bot'], ['rooms', 'create_room'], ['wakeups', 'set_wakeup'], ['files', 'save_file'],
  ['bots/' + encoded, 'configure_bot', { bot: { kind: 'bot', id: key } }, 'PATCH'],
  ['rooms/' + encoded, 'configure_room', { room: { kind: 'room', id: key } }, 'PATCH'],
  ['rooms/' + encoded + '/messages', 'send', { to: { kind: 'room', id: key } }],
  ['rooms/r/tasks/' + encoded, 'update_task', { room: { kind: 'room', id: 'r' }, task_id: key }],
  ['executions', 'open_session'], ['executions/input', 'send_input'], ['executions/stop', 'stop_session'],
]) {
  test(method + ' ' + path + ' strips clientId and preserves the tool receipt', async t => {
    const executeTool = t.mock.fn(() => ({ result: { done: true }, call_id: 'c1' }));
    const route = createApi({ platform: { executeTool } });
    const body = Object.freeze({ ...payload, clientId: 'id' });
    assert.deepEqual(await route(method, '/api/' + path, new URLSearchParams(), body), { done: true, call_id: 'c1' });
    assert.deepEqual(executeTool.mock.calls.map(c => c.arguments), [[tool, { ...payload, ...extra }, { actor: user, clientId: 'id' }]]);
  });
}

// The delegate is the only available method. Returning undefined must not dispatch a second operation.
for (const [method, path, delegate, expected] of [
  ['GET', 'ui-preferences', 'platform.readUiPreferences', []],
  ['PUT', 'ui-preferences', 'platform.writeUiPreferences', [payload]],
  ['PATCH', 'ui-preferences', 'platform.writeUiPreferences', [payload]],
  ['GET', 'proactive-settings', 'platform.nerves.readProactiveSettings', []],
  ['PATCH', 'proactive-settings', 'platform.nerves.writeProactiveSettings', [payload]],
  ['PUT', 'proactive-settings', 'platform.nerves.writeProactiveSettings', [payload]],
  ['POST', 'presence/transition', 'platform.nerves.recordPresenceTransition', [payload]],
  ['POST', 'mandates', 'platform.cognitionStore.createMandateDraft', [payload, user]],
  ['POST', 'mandates/' + encoded + '/confirm', 'platform.cognitionStore.confirmMandate', [key, { actor: user, version: undefined, source_message_id: null }]],
  ['POST', 'mandates/m/pause', 'platform.attentionScheduler.revokeMandateAndStopExperiments', ['m', { actor: user, reason: 'paused_by_user', pauseOnly: true }]],
  ['POST', 'mandates/m/resume', 'platform.cognitionStore.resumeMandate', ['m', { actor: user, version: undefined }]],
  ['POST', 'mandates/m/revoke', 'platform.attentionScheduler.revokeMandateAndStopExperiments', ['m', { actor: user, reason: 'revoked_by_user', pauseOnly: false }]],
  ['POST', 'cognition/decisions/' + encoded + '/outcome', 'platform.cognitionStore.recordDecisionOutcome', [key, payload]],
  ['POST', 'field/tensions/' + encoded + '/dismiss', 'platform.field.dismissTension', [key, 4, user, '用户已取消关注']],
  ['GET', 'usage', 'getUsage', [new URLSearchParams('path=file&fresh=1'), context]],
  ['GET', 'push/status', 'push.status', []], ['POST', 'push/devices', 'push.register', [payload]], ['DELETE', 'push/devices', 'push.remove', [payload]],
  ['GET', 'knowledge/file', 'platform.knowledge.read', ['file']],
  ['GET', 'engines/' + encoded + '/models', 'platform.engines.discoverModels', [key, { fresh: true }]],
  ['POST', 'engines/e/check', 'platform.checkWorkEngine', ['e', { roomId: null, wake: true }]],
  ['POST', 'bots/' + encoded + '/archive', 'platform.archiveBot', [key, 4, user]],
  ['POST', 'bots/b/restore', 'platform.restoreBot', ['b', 4, user]],
  ['DELETE', 'bots/b', 'platform.deleteBot', ['b', 4, user]],
  ['POST', 'rooms/' + encoded + '/archive', 'platform.archiveRoom', [key, 4, user]],
  ['POST', 'rooms/r/restore', 'platform.restoreRoom', ['r', 4, user]],
  ['POST', 'rooms/r/stop', 'platform.stopRoom', ['r', user, { pauseWakeups: true }]],
  ['DELETE', 'wakeups/' + encoded, 'platform.deliveries.remove', [key, 4, context]],
  ['POST', 'executions/retry', 'platform.retryExecution', [payload, user]],
  ['POST', 'workspaces', 'platform.configureWorkspace', [payload]],
  ['GET', 'onboarding', 'platform.onboardingState', []], ['POST', 'onboarding/finish', 'platform.finishOnboarding', []],
  ['GET', 'model-settings', 'models.snapshot', []], ['GET', 'model-settings/local', 'models.localLogins', []],
  ['GET', 'model-settings/usage', 'models.summary', []], ['POST', 'model-settings/usage', 'models.refreshUsage', [false]],
  ['GET', 'vault', 'secrets.listVaultForUser', []], ['POST', 'vault', 'secrets.saveVaultItem', [payload]],
  ['POST', 'vault/' + encoded + '/reveal', 'secrets.revealVaultSecret', [key, null]],
  ['DELETE', 'vault/' + encoded, 'secrets.deleteVaultItem', [key]],
  ['GET', 'secrets/env', 'secrets.listEnvKeys', []], ['DELETE', 'secrets/env/' + encoded, 'secrets.deleteEnvSecret', [key]],
  ['POST', 'secrets/deliver', 'secrets.deliver', [payload, 'client']],
]) {
  test(method + ' ' + path + ' dispatches once to ' + delegate, async t => {
    const deps = {};
    const keys = delegate.split('.');
    const name = keys.pop();
    const target = keys.reduce((obj, k) => obj[k] = {}, deps);
    const call = target[name] = t.mock.fn();
    const route = createApi(deps);
    assert.equal(await route(method, '/api/' + path, new URLSearchParams('path=file&fresh=1'), { ...payload }, 'client'), undefined);
    assert.deepEqual(call.mock.calls.map(c => c.arguments), [expected]);
    if (target !== deps) assert.equal(call.mock.calls[0].this, target);
  });
}

test('events and execution pages authorize exactly the scope they return', async t => {
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  indexExecutionPages(store.db);
  store.save('platform-sessions', { id: 's', space: { kind: 'room', id: 'R' } });
  store.save('platform-conversations', { id: 'c', bot_id: 'B' });
  const platform = {
    executions: { store, baseView: ref => ref },
    canReadReference: (ref, ctx) => { assert.deepEqual(ctx, context); return ref.id !== 'denied'; },
    eventDeliveries: id => [id],
  };
  await assert.rejects(get({ platform }, 'executions', 'room=denied'), { status: 404, code: 'scope_unavailable' });
  await assert.rejects(get({ platform }, 'events/denied/deliveries'), { status: 404, code: 'object_not_found' });
  assert.deepEqual(await get({ platform }, 'events/' + encoded + '/deliveries'), { event: { kind: 'event', id: key }, deliveries: [key] });
  assert.deepEqual(await get({ platform }, 'executions', 'room=R&order=recent'), { items: [{ kind: 'session', id: 's' }], next_cursor: null });
  assert.deepEqual((await get({ platform }, 'executions', 'bot=B')).items, [{ kind: 'conversation', id: 'c' }]);
  await assert.rejects(get({ platform }, 'executions', 'cursor=missing'), { status: 409, code: 'cursor_expired' });
});
