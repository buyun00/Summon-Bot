import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname, basename } from 'node:path';
import { before, beforeEach, test } from 'node:test';

// Resolve only these modules' filesystem imports to the in-process map below.
// A NUL in dataRoot also makes real filesystem calls invalid if an import changes.
let createApi;
before(async () => {
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (name === 'node:fs' && /\/capabilities\/(?:gateway\/[^/]+|platform\/user-profile|memory\/store|bot-management\/folders)\.mjs$/.test(ctx.parentURL)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return next(name, ctx);
    },
  });
  try { ({ createApi } = await import('../../capabilities/gateway/api.mjs')); }
  finally { hooks.deregister(); }
});

const files = new Map();
let renameFailures = 0, avatarFailure;
beforeEach(() => { files.clear(); renameFailures = 0; avatarFailure = undefined; });
export const cpSync = () => assert.fail('unexpected copy');
export const mkdirSync = () => {};
export const existsSync = path => files.has(path) || [...files.keys()].some(file => dirname(file) === path);
export const writeFileSync = (path, data) => files.set(path, Buffer.from(data));
export function rmSync(path) {
  if (avatarFailure && basename(path) === 'user-avatar.jpg') throw avatarFailure;
  return files.delete(path);
}
export function readFileSync(path, encoding) {
  if (avatarFailure && basename(path) === 'user-avatar.jpg') throw avatarFailure;
  if (!files.has(path)) throw Object.assign(new Error('unavailable'), { code: 'ENOENT' });
  return encoding ? files.get(path).toString(encoding) : files.get(path);
}
export function renameSync(from, to) {
  if (renameFailures > 0) { renameFailures--; throw new Error('rename failed'); }
  writeFileSync(to, readFileSync(from));
  rmSync(from);
}
export function statSync(path) {
  return { size: readFileSync(path).length, mtime: new Date(1000), mtimeMs: 1000, isFile: () => true, isDirectory: () => false };
}
export function readdirSync(path) {
  return [...files.keys()].filter(file => dirname(file) === path).map(file => ({ name: basename(file), ...statSync(file) }));
}

function fixture(extra = {}, services = {}) {
  const calls = [];
  const platform = { dataRoot: '\0in-memory', rebuildKnowledgeIndex: () => calls.push('index'), ...extra };
  const route = createApi({ platform, emit: (...args) => calls.push(args), ...services });
  const request = (method, path, body = {}, query = '') => route(method, '/api/' + path, new URLSearchParams(query), body);
  return { request, calls, platform };
}

test('user profile names are trimmed, length checked and emitted only on success', async () => {
  const { request, calls } = fixture();
  for (const displayName of [1, ' ', 's'.repeat(25)]) {
    await assert.rejects(request('PUT', 'user-profile', { displayName }), { code: 'invalid_display_name', status: 400 });
  }
  const saved = await request('PUT', 'user-profile', { displayName: ' Ada ' });
  assert.equal(saved.displayName, 'Ada');
  assert.deepEqual(await request('GET', 'user-profile'), saved);
  assert.deepEqual(calls, [['user_profile']]);
});

const avatar = 'user-profile/avatar';
for (const [mime, data] of [
  ['png', Buffer.from([137, 80, 78, 71])], ['jpeg', Buffer.from([255, 216, 255])], ['webp', Buffer.from('RIFF....WEBP')],
]) {
  test('avatar ' + mime + ' replacement, GET/HEAD and deletion', async () => {
    const { request, calls } = fixture();
    renameFailures = 1;
    const saved = await request('PUT', avatar, { dataUrl: 'data:image/' + mime + ';base64,' + data.toString('base64') });
    assert.equal(saved.avatarVersion, 1);
    for (const method of ['GET', 'HEAD']) {
      assert.deepEqual(await request(method, avatar), {
        bytes: data, headers: { 'Content-Type': 'image/' + mime, 'Content-Length': String(data.length), 'Cache-Control': 'private, max-age=31536000, immutable' },
      });
    }
    assert.equal((await request('DELETE', avatar)).avatarVersion, 2);
    await assert.rejects(request('GET', avatar), { code: 'avatar_not_found', status: 404 });
    assert.deepEqual(calls, [['user_profile'], ['user_profile']]);
  });
}

test('bad or oversized avatars and exhausted rename retries leave no writes or events', async () => {
  const { request, calls } = fixture();
  for (const dataUrl of [null, 'invalid', 'data:image/png;base64,YWJj']) {
    await assert.rejects(request('PUT', avatar, { dataUrl }), { code: 'invalid_avatar', status: 400 });
  }
  const dataUrl = 'data:image/png;base64,' + Buffer.alloc(1024 * 1024 + 1).toString('base64');
  await assert.rejects(request('PUT', avatar, { dataUrl }), { code: 'avatar_too_large', status: 413 });
  renameFailures = 2;
  await assert.rejects(request('PUT', avatar, { dataUrl: 'data:image/jpeg;base64,/9j/' }), /rename failed/);
  assert.equal(files.size, 0);
  assert.deepEqual(calls, []);
});

test('unexpected avatar I/O failures propagate while deletion tolerates a missing file', async () => {
  const { request, calls } = fixture();
  avatarFailure = Object.assign(new Error('denied'), { code: 'EACCES' });
  for (const method of ['GET', 'DELETE']) {
    await assert.rejects(request(method, avatar), error => error === avatarFailure);
  }
  assert.deepEqual(calls, []);
  avatarFailure = Object.assign(new Error('missing'), { code: 'ENOENT' });
  assert.equal((await request('DELETE', avatar)).avatarVersion, 1);
  assert.deepEqual(calls, [['user_profile']]);
});

for (const [path, channel] of [['host-profile', 'host_profile'], ['host-experience', 'host_experience'], ['rooms/r%2F1/memory', 'room_memory']]) {
  test(path + ' read, guarded updates and conflicts', async () => {
    const { request, calls } = fixture({ store: { get: (kind, id) => kind === 'rooms' && id === 'r/1' ? { name: 'Room' } : null } });
    const first = await request('POST', path, { content: 123 });
    assert.equal(first.content, '123');
    const saved = await request('PUT', path, { content: ' next ', expected_mtime_ms: first.mtime_ms });
    assert.equal(saved.content, 'next');
    await assert.rejects(request('PUT', path, { content: 'lost', expected_mtime_ms: 5 }), {
      code: 'memory_conflict', status: 409, details: { mtime_ms: 1000 },
    });
    assert.deepEqual(await request('GET', path), saved);
    if (channel === 'room_memory') {
      assert.deepEqual([saved.room_id, saved.room_name, saved.path], ['r/1', 'Room', 'memory/rooms/r-1.md']);
      assert.deepEqual(calls, [[channel, { roomId: 'r/1' }], [channel, { roomId: 'r/1' }]]);
      await assert.rejects(request('GET', 'rooms/none/memory'), { code: 'room_not_found', status: 404 });
    } else assert.deepEqual(calls, ['index', [channel], 'index', [channel]]);
  });
}

test('bot file writes only rebuild knowledge for skills and instructions and synchronize selected metadata', async () => {
  const saved = [];
  const { request, calls } = fixture({
    getBot: id => ({ id, revision: 3 }), visibleBot: () => true,
    read: ({ ref }) => ref, store: { save: (...args) => saved.push(args) },
  });
  const path = 'bots/b/file';
  await request('POST', path, { path: 'instructions.md', content: 'changed' });
  await request('PUT', path, { path: 'skills/topic.md', content: 'topic' });
  await request('PUT', path, { path: 'bot.json', content: JSON.stringify({ name: ' Alex ', public_duty: ' job ', env_slots: ['one'], ignored: 'none' }) });
  assert.deepEqual(saved, [
    ['platform-bots', { id: 'b', revision: 4, instructions: 'changed' }],
    ['platform-bots', { id: 'b', revision: 4, name: 'Alex', public_duty: 'job', env_slots: ['one'] }],
  ]);
  assert.deepEqual(calls, ['index', ['bot'], 'index', ['bot'], ['bot']]);
  assert.equal((await request('GET', path, {}, 'path=instructions.md')).content, 'changed');
  const list = await request('GET', 'bots/b/files');
  assert.deepEqual(list.items.map(file => file.path), ['bot.json', 'instructions.md']);
  assert.deepEqual(await request('GET', 'bots/b'), { kind: 'bot', id: 'b', folder_files: list.items, memory_items: [] });
});

test('bot metadata ignores invalid JSON, blank names and non-array slots without suppressing file events', async () => {
  const saved = [];
  const { request, calls } = fixture({
    getBot: id => ({ id, revision: 6 }), visibleBot: () => true, read: () => ({ folder_files: [] }),
    store: { save: (kind, patch) => saved.push(patch) },
  });
  for (const content of ['{', '{"name":"  ","env_slots":3}', '{}']) {
    await request('POST', 'bots/b/file', { path: 'bot.json', content });
  }
  assert.deepEqual(saved, [{ id: 'b', revision: 7 }, { id: 'b', revision: 7 }]);
  assert.deepEqual(calls, [['bot'], ['bot'], ['bot']]);
  assert.deepEqual((await request('GET', 'bots/b')).folder_files, []);
});

test('sparse state retains defaults without optional subsystems or stale task details', async () => {
  const { request } = fixture({
    store: { list: () => [] },
    listBots: () => [{ id: 'b' }], visibleBot: () => true, activeSessionRecords: () => [],
    manager: { view: bot => bot }, tasks: { buildWorkState: id => id === 'empty' ? {} : {
      tasks: [{ id: 'new', status: 'active', goal_revision: 2, revision: 7 }],
    } },
    engines: { list: () => [{ id: 'e' }] }, onboardingState: () => ({}), readUiPreferences: () => ({}),
  }, {
    room: { rooms: () => [{ id: 'empty' }, { id: 'r' }] },
    models: { catalog: () => ({}), summary: () => ({}) },
  });
  const state = await request('GET', 'state');
  assert.deepEqual(state.fieldSummary, { active_tensions: 0, open_ideas: 0, active_mandates: 0 });
  assert.deepEqual(state.rooms[0].tasks, []);
  assert.deepEqual(state.rooms[1].tasks, [{ id: 'new', status: 'active', goal_revision: 2, revision: 7,
    title: undefined, room_id: undefined, updated_at: undefined, steps: [] }]);
  assert.deepEqual(state.engines, [{ id: 'e', stamina: null }]);
});

test('state shares the active-session snapshot, filters archived work and emits lean tasks with names', async () => {
  const activeSessions = ['s'], liveConvIds = new Set(['c']), activities = ['running'];
  const bots = [{ id: 'b', name: 'B' }, { id: 'old', archivedAt: true, enabled: false }, { id: 'hidden' }];
  const task = { id: 't', status: 'waiting', waiting_reason: 'question', runtime_status: 'paused', gate: {}, progress: 'half', steps: ['private'] };
  const block = { id: 'blocked', room_id: 'r', status: 'blocked_by_update' };
  const { request } = fixture({
    store: { list: kind => kind === 'rooms' ? [{ id: 'r', members: ['user'] }] :
      kind === 'dispatch-blocks' ? [block, { room_id: 'r', status: 'resolved' }] : [] },
    listBots: () => bots, visibleBot: bot => bot.id !== 'hidden', activeSessionRecords: () => activeSessions,
    executions: { liveConversationIds: () => liveConvIds },
    manager: { view: (bot, user, options) => { assert.equal(options.includeFolderFiles, false); return { id: bot.id }; } },
    runtime: { roomActivities: (id, sessions) => { assert.equal(sessions, activeSessions); return activities; } },
    tasks: { buildWorkState: (id, ctx, shared) => {
      assert.equal(id, 'r');
      assert.deepEqual(shared, { activeSessions, liveConvIds, activities,
        openPromptsByRoom: new Map(), roomActivitiesByRoom: new Map([['r', activities]]),
        dispatchBlocksByRoom: new Map([['r', [block]]]) });
      return { tasks: [task, null, { status: 'completed' }], stop_epoch: 3 };
    } },
    engines: { list: () => [{ id: 'one', available: true }, { id: 'two' }] },
    field: { listIdeas: () => [{ room_id: 'r', source_bot_id: 'b' }], listTensions: () => ['t'] },
    cognitionStore: { listMandates: () => ['m'] }, onboardingState: () => 'done', readUiPreferences: () => ({}),
  }, {
    room: { rooms: () => [{ id: 'r', name: 'Room' }, { id: 'archived', archived_at: true }] },
    models: { catalog: () => 'cat', summary: (_, engines) => ({ tanks: engines.length }), engineStaminaSummary: (_, __, tanks) => tanks },
    historyEpoch: 7, sync: { respond: (key, value, since, opts) => ({ key, value, since, opts }) },
  });
  const response = await request('GET', 'state', {}, 'sync=1&since=old&taskDeltas=1');
  const { value, ...meta } = response;
  assert.deepEqual(meta, { key: 'state', since: 'old', opts: { taskDeltas: true }, historyEpoch: 7 });
  assert.deepEqual(value.bots, [{ id: 'b', activity: 'idle' }]);
  assert.deepEqual(value.archivedBots, [{ id: 'old', activity: 'paused' }]);
  assert.deepEqual(value.archivedRooms[0].tasks, []);
  assert.equal(value.archivedRooms[0].work_state.summary.visible, false);
  assert.deepEqual(value.rooms[0].tasks, [{ ...task, room_id: undefined, title: undefined, updated_at: undefined, steps: [], revision: 0, goal_revision: 1 }]);
  assert.deepEqual(value.rooms[0].work_state, { stop_epoch: 3 });
  assert.deepEqual(value.openIdeas, [{ room_id: 'r', source_bot_id: 'b', source_room_name: 'Room', source_bot_name: 'B' }]);
  assert.deepEqual(value.fieldSummary, { active_tensions: 1, open_ideas: 1, active_mandates: 1 });
  assert.deepEqual(value.engines.map(engine => engine.stamina), [1, 1]);
  assert.equal(value.historyEpoch, 7);
});
