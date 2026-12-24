import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';

const user = { kind: 'user', id: 'user' };
const context = { actor: user };
const ref = { kind: 'room', id: 'a/b' };
const roomPath = 'rooms/a%2Fb';
const messages = roomPath + '/messages';

function fixture() {
  const calls = [];
  const fn = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  const platform = {}, room = {}, attachments = {}, sync = {};
  const route = createApi({ platform, room, attachments, sync, historyEpoch: 7, emit: fn('emit') });
  const request = (method, path, body = {}, query = '') => route(method, '/api/' + path, new URLSearchParams(query), body, 'req');
  return { platform, room, attachments, sync, calls, fn, request };
}

test('message snapshots keep task and history cursors independent of pagination', async () => {
  const { platform, request, sync, fn, calls } = fixture();
  platform.read = () => ({ items: [1] });
  platform.runtime = { roomActivities: () => ['a'], suspendedRunsForRoom: () => ['s'] };
  platform.tasks = { buildWorkState: () => ({ tasks: ['t'], live_executions: ['run'] }) };
  const full = { items: [1], activities: ['a'], suspendedRuns: ['s'], tasks: ['t'],
    work_state: { live_executions: ['run'] }, inference_speed: null, historyEpoch: 7 };
  assert.deepEqual(await request('GET', roomPath, {}, 'sync=1'), full);
  assert.deepEqual(await request('GET', messages, {}, 'cursor=c&taskSync=1&active=1'), { items: [1], historyEpoch: 7 });
  sync.respond = fn('sync', { patch: 'response' });
  assert.deepEqual(await request('GET', messages, {}, 'sync=1&taskSync=1&since=prev&active=1'), { patch: 'response', historyEpoch: 7, activeExecutions: ['run'] });
  assert.deepEqual(calls, [['sync', 'room:a/b', full, 'prev', { taskDeltas: false }]]);
  sync.respond = (key, value, since, opts) => {
    assert.deepEqual([key, value, since, opts], ['room:a/b', full, 'task', { taskDeltas: true }]);
    return { sync: { cursor: 'next' }, patch: { values: {}, taskPatches: ['delta'] } };
  };
  const { tasks, ...withoutTasks } = full;
  assert.deepEqual(await request('GET', messages, {}, 'taskSync=1&sinceTask=task'), { ...withoutTasks, taskCursor: 'next', taskPatches: ['delta'] });
  sync.respond = () => ({ sync: { cursor: 'now' }, patch: { values: { tasks } } });
  assert.deepEqual(await request('GET', messages, {}, 'taskSync=1'), { ...full, taskCursor: 'now' });
});

test('room deletion removes related state, then awaits revocation before wake', async () => {
  const { platform, room, request, fn, calls } = fixture();
  room.deleteGroup = fn('delete', 'deleted');
  platform.tasks = { remove: fn('tasks') };
  platform.webhooks = { removeForRoom: fn('hooks') };
  platform.cognitionStore = { invalidateRoomData: fn('invalidate') };
  platform.cognitionResolver = { revokeTokensForRoom: fn('tokens') };
  platform.revokeSessions = async reference => { await Promise.resolve(); calls.push(['revoke', reference]); };
  platform.runtime = { wake: fn('wake') };
  assert.equal(await request('DELETE', roomPath, { revision: 2 }), 'deleted');
  assert.deepEqual(calls, [
    ['delete', 'a/b', 2, user], ['tasks', 'a/b', null, { hardDelete: true }], ['hooks', 'a/b'], ['invalidate', 'a/b', { reason: 'room_deleted' }],
    ['tokens', 'a/b'], ['emit', 'room'], ['revoke', ref], ['wake'],
  ]);
});

test('dismissal checks room membership, trims IDs and honors stop settings', async () => {
  const { platform, room, request, fn, calls } = fixture();
  platform.room = { room: fn('access') };
  platform.runtime = { dismissSuspendedRuns: fn('dismiss', 3) };
  platform.stopRoom = fn('stop');
  room.dismissAwaitingReply = fn('reply');
  assert.deepEqual(await request('POST', roomPath + '/suspended/dismiss', { run_id: ' x ', bot_id: 42 }), { room_id: 'a/b', dismissed: 3 });
  await request('POST', roomPath + '/dismiss-awaiting-reply', { task_id: ' ', message_id: ' m ' });
  await request('POST', roomPath + '/stop', { pause_wakeups: false });
  assert.deepEqual(calls, [
    ['access', 'a/b', 'user'], ['dismiss', 'a/b', { runId: 'x', botId: null }],
    ['reply', 'a/b', 'user', { taskId: null, messageId: 'm' }], ['stop', 'a/b', user, { pauseWakeups: false }],
  ]);
});

test('task controls enforce draining, target precedence and waiting-only dismissal', async () => {
  const { platform, room, request, fn, calls } = fixture();
  const post = (action, args = {}, suffix = '') => request('POST', roomPath + '/tasks' + suffix, { action, ...args });
  platform.tasks = {
    cancel: fn('cancel'), approveGate: fn('approve'), resume: fn('resume'), resolveAlert: fn('alert'), view: fn('view', 'shown'),
    get: id => ({ status: 'waiting', runtime_status: id === 'live' ? 'running' : null }),
    rawForRoom: () => [{ status: 'awaiting_user' }],
  };
  room.dismissAwaitingReply = fn('dismiss');
  platform.draining = true;
  await assert.rejects(post('resume'), { status: 503, code: 'updating' });
  await assert.rejects(post('update'), { status: 503, code: 'updating' });
  await post('stop', { task_id: ' t ' });
  await post('cancel', { task_id: 'x' }, '/t%2F1');
  await post('approve_gate', { goal_revision: 0, gate_id: 'gate' });
  await post('clear', { task_id: 'waiting' });
  await post('clear');
  await post('clear', { task_id: 'live' });
  assert.equal(await post('dismiss_alert', { task_id: 'alert' }), 'shown');
  platform.draining = false;
  await post('resume', { revision: 1 });
  assert.deepEqual(calls, [
    ['cancel', 'a/b', 't', user], ['cancel', 'a/b', 't/1', user],
    ['approve', 'a/b', null, user, { gate_id: 'gate', goal_revision: 0, revision: null, stage_id: null }],
    ['dismiss', 'a/b', 'user', { taskId: 'waiting' }], ['dismiss', 'a/b', 'user', { taskId: null }],
    ['cancel', 'a/b', 'live', user], ['alert', 'alert', { force: true }], ['view', 'alert'],
    ['resume', 'a/b', null, user, { goal_revision: null, revision: 1 }],
  ]);
  const result = { updated: true };
  platform.executeTool = fn('tool', { result });
  assert.equal(await post('update'), result);
  assert.deepEqual(calls.at(-1), ['tool', 'update_task', { action: 'update', room: ref }, { actor: user, clientId: 'req' }]);
});

test('hidden bots never reach file, access or avatar changes, even on unsupported access verbs', async () => {
  const { request, platform } = fixture();
  platform.getBot = () => null;
  platform.visibleBot = () => false;
  platform.store = { transaction: fn => fn() };
  for (const [method, suffix] of [['GET', '/files'], ['GET', '/file'], ['PATCH', '/access'], ['HEAD', '/access'], ['PATCH', '']]) {
    await assert.rejects(request(method, 'bots/b' + suffix, { avatar: '#336699' }), { status: 404, code: 'bot_not_found' });
  }
});

test('avatar edits use revision checks, avoid overwriting a concurrent create and skip reused bots', async () => {
  const { request, platform, fn, calls } = fixture();
  const bot = { id: 'b', revision: 4, avatar: { color: '#123456' } };
  const avatar = '#336699';
  platform.getBot = () => bot;
  platform.visibleBot = () => true;
  platform.manager = { view: value => value };
  platform.store = { transaction: callback => callback(), save: (kind, patch) => { calls.push([kind, patch.id, patch.revision]); return patch; } };
  await assert.rejects(request('PATCH', 'bots/b', { avatar, revision: 2 }), { code: 'revision_conflict', status: 409 });
  await assert.rejects(request('PATCH', 'bots/b', { avatar, name: 'other' }), { code: 'invalid_arguments' });
  platform.executeTool = fn('tool', { result: { id: 'b', revision: 4 }, call_id: 'created' });
  const result = await request('POST', 'bots', { name: 'B', avatar });
  assert.deepEqual([result.id, result.revision, result.call_id, result.avatar.color], ['b', 5, 'created', avatar]);
  assert.deepEqual(calls, [['tool', 'create_bot', { name: 'B' }, { actor: user, clientId: 'req' }], ['platform-bots', 'b', 5], ['emit', 'bot']]);
  platform.executeTool = () => ({ result: { id: 'b', revision: 1 }, call_id: 'raced' });
  assert.deepEqual(await request('POST', 'bots', { avatar }), { ...bot, call_id: 'raced' });
  platform.executeTool = () => ({ result: { reused: true } });
  assert.deepEqual(await request('POST', 'bots', { avatar }), { reused: true });
  assert.equal(calls.length, 3);
});

test('bot access revokes removed grants before resuming added ones', async () => {
  const { request, platform, calls, fn } = fixture();
  platform.getBot = id => ({ id });
  platform.visibleBot = () => true;
  platform.accessFor = () => ({});
  assert.deepEqual(await request('GET', 'bots/b/access'), { id: 'b', revision: 0, model_ids: [], workspace_ids: [] });
  platform.accessFor = () => ({ model_ids: ['a', 'b'], workspace_ids: ['s'] });
  const access = { model_ids: ['b', 'c'], workspace_ids: ['t'] };
  platform.configureAccess = fn('configure', access);
  platform.revokeSessions = async value => { await Promise.resolve(); calls.push(['revoke', value]); };
  platform.runtime = { resumeRecoveredRuns: fn('resume') };
  assert.equal(await request('PATCH', 'bots/b/access', access), access);
  assert.deepEqual(calls, [
    ['configure', 'b', access, context], ['revoke', { kind: 'bot', id: 'b', model_ids: ['a'], workspace_ids: ['s'] }],
    ['resume', { kind: 'bot_access', bot_id: 'b', model_ids: ['c'], workspace_ids: ['t'] }], ['emit', 'bot'],
  ]);
  calls.length = 0;
  platform.accessFor = () => access;
  await request('PATCH', 'bots/b/access', access);
  assert.deepEqual(calls, [['configure', 'b', access, context], ['emit', 'bot']]);
});

test('attachment retries replay terminal records, resume prepared uploads and record failures', async () => {
  const { request, platform, attachments, calls, fn } = fixture();
  const record = { id: 'a', status: 'completed' };
  platform.calls = { begin: fn('begin', { record, existing: true }), replay: fn('replay', 'prior'), finish: fn('finish', 'saved'), fail: fn('fail') };
  attachments.upload = fn('upload', 'result');
  const post = () => request('POST', 'attachments', { name: 'x' });
  const begin = ['begin', 'upload_attachment', { actor: user, clientId: 'req' }];
  assert.equal(await post(), 'prior');
  assert.deepEqual(calls.splice(0), [begin, ['replay', record, context]]);
  record.status = 'prepared';
  assert.equal(await post(), 'saved');
  assert.deepEqual(calls.splice(0), [begin, ['upload', { name: 'x' }, { ownerId: 'user', id: 'a' }], ['finish', 'a', 'completed', 'result']]);
  const failure = new Error('failed');
  attachments.upload = async () => { throw failure; };
  await assert.rejects(post(), error => error === failure);
  assert.deepEqual(calls, [begin, ['fail', 'a', failure]]);
});

test('attachment GET and HEAD recheck permissions after reading, including thumbnails', async () => {
  const { request, room, attachments, calls, fn } = fixture();
  room.attachment = fn('guard');
  attachments.read = fn('read', 'bytes');
  for (const [suffix, variant] of [['', false], ['/preview', true], ['/view', 'view']]) {
    for (const method of ['GET', 'HEAD']) {
      assert.equal(await request(method, 'attachments/a%2Fb' + suffix, {}, 'thumb=1'), 'bytes');
      assert.deepEqual(calls.splice(0), [['guard', 'a/b', 'user'], ['read', 'a/b', variant, { thumb: true }], ['guard', 'a/b', 'user']]);
    }
  }
  attachments.read = async () => { room.attachment = () => { throw new Error('revoked'); }; return 'hidden'; };
  await assert.rejects(request('GET', 'attachments/f'), /revoked/);
});

test('downloads preserve revision, preview and thumbnail selection for files and workspaces', async () => {
  const { request, platform, calls, fn } = fixture();
  platform.files = { download: fn('download') };
  platform.streamWorkspaceFile = fn('stream');
  const options = { preview: true, thumb: false };
  for (const method of ['GET', 'HEAD']) {
    await request(method, 'files/a%2Fb/download', {}, 'preview=1&revision=3');
    await request(method, 'workspaces/w/file', {}, 'path=a%2Fb&preview=1');
    assert.deepEqual(calls.splice(0), [['download', 'a/b', context, 3, options], ['stream', 'w', 'a/b', context, options]]);
  }
  await assert.rejects(request('GET', 'files/f/download', {}, 'revision=1.5'), { code: 'invalid_arguments' });
  await request('GET', 'files/f/download');
  await request('GET', 'workspaces/w/file', {}, 'thumb=1');
  assert.deepEqual(calls, [
    ['download', 'f', context, undefined, { preview: false, thumb: false }],
    ['stream', 'w', '', context, { preview: false, thumb: true }],
  ]);
});

test('workspace permission changes resume or revoke precisely the affected workspace', async () => {
  const { request, platform, calls, fn } = fixture();
  const ref = { kind: 'workspace', id: 'w' };
  platform.runtime = { resumeRecoveredRuns: fn('resume') };
  platform.revokeSessions = fn('revoke');
  platform.configureWorkspace = args => args;
  for (const [write, path, expected] of [[false, 'old', ['revoke']], [true, 'old', ['resume']], [false, 'new', ['revoke', 'resume']]]) {
    platform.workspaceRecords = () => [{ id: 'w', write: !write, path: 'old' }];
    const result = await request('PATCH', 'workspaces/w', { id: 'ignored', write, path });
    assert.deepEqual(result, { id: 'w', write, path });
    assert.deepEqual(calls.splice(0), expected.map(action => [action, ref]));
  }
});
