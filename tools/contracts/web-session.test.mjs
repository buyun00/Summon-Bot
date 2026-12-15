import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { page } from './web-page.mjs';

for (const [status, length, expected] of [[403, 0, /权限已撤销/], [404, 0, /被删除/], [200, 131072, /&lt;data&gt;/], [200, 131073, /流式下载/]]) {
  test('workspace reference ' + status + ' with ' + length + ' bytes checks access before preview', async () => {
    const { act, dialogs, context } = await page();
    const calls = [];
    context.fetch = async (url, options) => {
      calls.push([url, options?.method || 'GET']);
      return { ok: status === 200, status, headers: { get: () => length }, text: () => '<data>' };
    };
    context.SummonHub.apiPath = path => '/node' + path;
    await act('open-reference', { kind: 'workspace_file', workspaceId: 'a/b', path: 'doc/a b.txt' });
    const url = '/node/api/workspaces/a%2Fb/file?path=doc%2Fa%20b.txt';
    const expectedCalls = [[url, 'HEAD']];
    if (status === 200 && length <= 131072) expectedCalls.push([url + '&preview=1', 'GET']);
    assert.deepEqual(calls, expectedCalls);
    assert.match(dialogs[0].content, expected);
    if (status !== 200) assert.doesNotMatch(dialogs[0].content, /download/);
  });
}

test('adding references normalizes workspace paths and rejects duplicates and empty choices', async () => {
  const { act, state, ui, room, key, dialogs } = await page();
  state.workspaces = [{ id: 'dev', name: 'Dev', path: '/src' }];
  await act('add-reference');
  const { save } = dialogs[0];
  assert.throws(() => save(new Map([['file_id', '']])), /请选择/);
  const data = new Map([['workspace_id', 'dev'], ['workspace_path', ' /app\\main.js '], ['file_id', 'a']]);
  save(data);
  save(data);
  save(new Map([['file_id', ' b ']]));
  assert.deepEqual(structuredClone(ui.draftReferences[key(room.id)]), [
    { kind: 'workspace_file', workspace_id: 'dev', path: 'app/main.js' }, { kind: 'file', id: 'b' },
  ]);
});

test('call references distinguish HTTP status and process exit code and escape the output', async () => {
  const reply = { tool: 'read', result: { status: 201, native: { exit_code: 2 }, output: { text: '<text>' } } };
  const { act, dialogs, events } = await page({ reply });
  await act('open-reference', { kind: 'call', id: 'call/1' });
  assert.deepEqual(events[0], ['/api/calls/call%2F1']);
  assert.match(dialogs[0].content, /HTTP 状态<\/dt><dd>201/);
  assert.match(dialogs[0].content, /退出码<\/dt><dd>2/);
  assert.match(dialogs[0].content, /&lt;text&gt;/);
});

for (const [id, endpoint] of [['host-profile-form', '/api/host-profile'], ['room-memory-form', '/api/rooms/r%2F1/memory']]) {
  test(id + ' uses the loaded revision once and clears saving state', async () => {
    const { ui, state, events, listeners, room, context } = await page({ reply: { content: 'stored', mtime_ms: 78 } });
    ui.protocolReady = true;
    state.hostProfile = { loaded: true, mtime_ms: 77 };
    ui.roomMemory = { ...state.hostProfile, roomId: room.id };
    context.scheduleRender = () => {};
    context.refreshOpenSettingsBody = () => {};
    const target = { id, dataset: {}, elements: { content: { value: 'save me' } }, querySelector: () => null };
    let prevented = 0;
    const submit = () => listeners.get('submit')[0]({ target, preventDefault() { prevented++; } });
    submit();
    submit();
    await setImmediate();
    assert.equal(prevented, 2);
    assert.deepEqual(events.filter(Array.isArray), [[endpoint, 'PUT', { content: 'save me', expected_mtime_ms: 77 }]]);
    assert.equal((id === 'host-profile-form' ? state.hostProfile : ui.roomMemory).mtime_ms, 78);
    assert.equal(id === 'host-profile-form' ? ui.hostProfileSaving : ui.roomMemorySaving, false);
  });
}

test('profile validation prevents saving a blank name and a valid name while disconnected', async () => {
  const { events, listeners } = await page();
  for (const value of [' ', 'Alice']) {
    const target = { id: 'local-profile-form', elements: { name: { value } } };
    listeners.get('submit')[0]({ target, preventDefault() {} });
  }
  assert.deepEqual(events, ['名字需要 1–24 个字', '服务尚未连接，请稍后再试']);
});

test('sync applies a new model configuration once, prunes missing rooms and clears the busy flag', async () => {
  const { ui, room, context, state } = await page();
  const calls = [];
  const banner = { querySelector: () => ({}) };
  context.document.querySelector = selector => selector === '#connection-banner' ? banner : null;
  context.SummonHub = { state: { initialized: true, activeNodeId: 'host', sseConnected: true }, onlineNodes: () => ['host'] };
  context.SummonModels = { sync: m => calls.push(m.id), start: () => calls.push('start'), invalidate: () => calls.push('invalidate') };
  context.api = async path => {
    if (path === '/api/bootstrap') return { protocolVersion: 3 };
    assert.equal(path, '/api/state');
    return { rooms: [room], modelSettings: { id: 'new' }, workspaces: [{ id: 'existing' }] };
  };
  ui.messageCache.set('gone', {});
  await context.refresh();
  await context.refresh();
  assert.deepEqual(calls, ['new', 'start', 'invalidate', 'new', 'start']);
  assert.equal(ui.messageCache.has('gone'), false);
  assert.equal(ui.refreshing, false);
  assert.equal(ui.loading, false);
  assert.equal(state.modelSettings.id, 'new');
});

test('cross-room reply posts to the original room with task and sender and clears the local draft', async () => {
  const { ui, state, events, key, room, context } = await page();
  room.id = ui.roomId = 'room-default-summon';
  ui.protocolReady = true;
  state.rooms.push({ id: 'r/2', members: ['user', 'bot'] });
  ui.drafts[key(room.id)] = 'hello';
  ui.hubCrossReply = { roomId: 'r/2', senderId: 'bot', taskId: 't', messageId: 'm', roomName: 'Room' };
  await context.submitRoomMessage({ dataset: { roomId: room.id }, querySelector: () => ({ value: 'hello' }) });
  const [path, method, payload] = events.find(Array.isArray);
  assert.equal(path, '/api/rooms/r%2F2/messages');
  assert.equal(method, 'POST');
  assert.equal(payload.reply_to.id, 'm');
  assert.equal(payload.task_id, 't');
  assert.deepEqual(payload.mentions, ['bot']);
  assert.equal(ui.hubCrossReply, null);
  assert.equal(ui.sendingRooms.size, 0);
  assert.equal(ui.drafts[key(room.id)], '');
});

test('workspace picker paginates and ignores a stale listing after the selection changes', async () => {
  const { context, dialogs, state, act, ui } = await page({ transport: true });
  ui.protocolReady = true;
  state.workspaces = [{ id: 'old', name: 'Old' }, { id: 'new', name: 'New' }];
  const control = () => ({
    addEventListener(type, fn) { this[type] = fn; },
    querySelector: () => null,
  });
  const controls = { '[data-ws-list]': control(), '[data-ws-up]': control(), '[data-ws-crumb]': {} };
  const list = controls['[data-ws-list]'];
  const select = { ...control(), value: 'old' };
  const form = {
    isConnected: true,
    elements: { workspace_id: select, workspace_path: {} },
    querySelector: selector => controls[selector],
  };
  context.document.querySelector = selector => selector === '#modal-form' ? form : null;
  const firstListing = Promise.withResolvers();
  const calls = [];
  const file = { name: 'a.txt', path: 'a.txt', kind: 'file' };
  const directory = { name: 'Docs', path: 'docs', kind: 'directory' };
  context.fetch = async (url, options) => {
    calls.push([url, options.method, options.headers['X-Summon-Protocol']]);
    const result = url.includes('/files?') ? { items: [{ id: 'attachment', name: 'report.doc' }] }
      : url.includes('/old?') ? firstListing.promise
      : url.includes('&cursor=') ? { items: [file, directory] }
      : { items: [file], next_cursor: 'more/1' };
    return { ok: true, status: 200, json: async () => result };
  };
  await act('add-reference');
  assert.match(dialogs[0].content, /report\.doc/);
  select.value = 'new';
  select.change();
  await setImmediate();
  assert.match(list.innerHTML, /加载更多/);
  list.click({ target: { closest: s => s === '[data-ws-more]' } });
  await setImmediate();
  firstListing.resolve({ items: [{ kind: 'file', name: 'stale', path: 'stale' }] });
  await setImmediate();
  assert.deepEqual(calls, [
    ['/api/files?room=r%2F1', 'GET', '3'],
    ['/api/workspaces/old?directory=.', 'GET', '3'],
    ['/api/workspaces/new?directory=.', 'GET', '3'],
    ['/api/workspaces/new?directory=.&cursor=more%2F1', 'GET', '3'],
  ]);
  assert.match(list.innerHTML, /Docs\/.*a\.txt/s);
  assert.doesNotMatch(list.innerHTML, /stale|加载更多/);
  assert.equal(list.innerHTML.match(/data-ws-entry-path="a.txt"/g).length, 1);
});

test('window blur flushes a pending draft before reporting activity and pagehide avoids a duplicate write', async () => {
  const { listeners, context, ui, room, key } = await page();
  const calls = [];
  ui.cacheReady = true;
  ui.drafts[key(room.id)] = 'kept';
  context.SummonCache = {
    status: { persistent: true },
    async writeSession(session) { calls.push(session.drafts[key(room.id)]); return true; },
  };
  context.SummonAvatars = { setActive: value => calls.push(value) };
  context.setTimeout = () => 1;
  context.schedulePersistClientSession();
  for (const listener of listeners.get('blur')) listener();
  for (const listener of listeners.get('pagehide')) listener();
  await ui.lastSessionWrite;
  assert.deepEqual(calls, ['kept', false]);
});
