import assert from 'node:assert/strict';
import test from 'node:test';
import { page } from './web-page.mjs';

test('mentions prefer longest bot names, skip email and invalid members and preserve explicit order', async () => {
  const { context, state, room } = await page();
  state.bots = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Ada Lovelace' }, { id: 'c', name: '助手' }];
  room.members.push('a', 'b', 'c');
  assert.deepEqual([...context.extractMentionsFromText(room, 'a@Ada @Ada2 ＠Ada Lovelace @助手', ['x', 'c', 'c'])], ['c', 'b']);
  assert.deepEqual([...context.extractMentionsFromText(room, '@Ada, @Ada')], ['a']);
});

test('media grouping keeps missing files and non-image references and encodes preview paths once', async () => {
  const { context } = await page();
  const media = context.collectMessageMedia({
    attachments: [{ name: 'report.jpg', url: '/api/attachments/pic' }, { name: 'gone.png', unavailable: true }],
    references: [{ kind: 'workspace_file', workspace_id: 'a/b', path: 'images/图.png' }, { kind: 'room', id: 'r' }],
  });
  assert.equal(media.images[0].thumbSrc, '/api/attachments/pic/preview?thumb=1');
  assert.equal(media.images[1].fullSrc, '/api/workspaces/a%2Fb/file?path=images%2F%E5%9B%BE.png&preview=1');
  assert.equal(media.fileAttachments[0].name, 'gone.png');
  assert.equal(media.nonImageRefs[0].id, 'r');
  assert.equal(context.attachmentUrl({ url: 'https://outside.invalid/file' }), '');
});

test('desktop drops prefer the deepest authorized workspace and reject traversal and partial prefixes', async () => {
  const { context, state } = await page();
  state.workspaces = [{ id: 'parent', path: 'C:/Desk' }, { id: 'child', path: 'C:/Desk/Art' }];
  assert.deepEqual(structuredClone(context.matchAuthorizedWorkspaceFile('c:\\desk\\art\\File.png')),
    { kind: 'workspace_file', workspace_id: 'child', path: 'File.png' });
  for (const path of ['C:/Desktop/x.png', 'C:/Desk/../x.png', '', null]) assert.equal(context.matchAuthorizedWorkspaceFile(path), null);
});

test('rich messages escape HTML, keep inline formatting and hide restricted reference labels', async () => {
  const { context } = await page();
  assert.equal(context.richText('**Hi** <b>'), '<p><strong>Hi</strong> &lt;b&gt;</p>');
  assert.equal(context.safeHref('//outside.invalid'), '');
  assert.equal(context.safeHref('/view?id=1'), '/view?id=1');
  assert.equal(context.safeHref('javascript:alert(1)'), '');
  const chip = context.renderReference({ kind: 'event', id: '12345678privatePart', access: 'redacted' });
  assert.match(chip, /受限来源 \(12345678\)/);
  assert.doesNotMatch(chip, /privatePart|data-action/);
  const rich = context.richText('[' + 'site](https://example.invalid) <script>');
  assert.match(rich, /href="https:\/\/example.invalid"/);
  assert.doesNotMatch(rich, /<script>/);
});

test('article, bubble and quiet presentation preserve content and link corrections to the latest sent version', async () => {
  const { context, room } = await page();
  context.SummonAvatars = { defaults: () => ({ color: '#222' }), normalize: v => v };
  const first = { id: 'a', senderId: 'bot', content: 'Original', presentation: 'article' };
  const second = { ...first, id: 'b', supersedes: 'a', presentation: 'bubble', content: '# Heading' };
  const latest = { ...first, id: 'c', supersedes: 'b', correctionNote: '<revised>' };
  const timeline = [first, second, latest, { ...latest, id: 'pending', supersedes: 'c', _delivery: 'sending' }];
  const ctx = context.buildTimelineCtx(timeline);
  const render = msg => context.renderChatMessage(msg, timeline, false, false, null, null, room.id, [], ctx);
  const old = render(first);
  assert.match(old, /is-article/);
  assert.match(old, /is-superseded/);
  assert.match(old, /data-msg-id="c"/);
  assert.match(old, /&lt;revised&gt;/);
  assert.doesNotMatch(render(second), /is-article/);
  assert.match(render({ ...second, presentation: undefined }), /is-article/);
  assert.match(render(latest), /data-msg-id="b"/);
  assert.doesNotMatch(render(latest), /is-superseded|<revised>/);
  const quiet = render({ ...first, quiet: true });
  assert.match(quiet, /<details class="quiet-op-details">/);
  assert.match(quiet, /quiet-op-body.*Original/);
  assert.doesNotMatch(quiet, /is-article/);
});

test('an offline hub replaces the chat once and stops the previous scroll handler', async () => {
  const { context } = await page();
  let stops = 0;
  context.SummonHub = { state: { initialized: true }, onlineNodes: () => [], renderNoOnlineNodesEmpty: () => '<p>offline</p>' };
  const main = { dataset: {}, querySelector: () => ({ _summonChatScroll: { stop() { stops++; } } }) };
  context.mountOrPatchChat(main, 'desk');
  context.mountOrPatchChat(main, 'desk');
  assert.equal(main.dataset.viewKey, 'chat:no-nodes');
  assert.equal(main.innerHTML, '<p>offline</p>');
  assert.equal(stops, 1);
});

test('drafts and pending delivery receipts remain scoped to their node, room and sender', async () => {
  const { context, ui, room, key } = await page();
  const k = key(room.id);
  ui.draftAttachments[k] = [{ id: 'a', preview: 'temporary' }];
  ui.localMessages[k] = { c: { clientId: 'c', message: { id: 'local-c' }, status: 'sending' } };
  assert.equal(context.mergedRoomMessages(room.id, [])[0]._delivery, 'sending');
  assert.equal(context.mergedRoomMessages(room.id, [{ id: 'local-c' }]).length, 1);
  const snapshot = context.clientSessionSnapshot();
  assert.equal(snapshot.localMessages[k][0].clientId, 'c');
  assert.equal(Object.hasOwn(snapshot.attachments[k][0], 'preview'), false);
  context.reconcileRoomMessages(room.id, [{ senderId: 'bot', clientId: 'c' }]);
  assert.ok(ui.localMessages[k].c);
  context.SummonHub.state = { activeNodeId: 'other' };
  assert.equal(context.mergedRoomMessages(room.id).length, 0);
  context.SummonHub.state.activeNodeId = null;
  context.reconcileRoomMessages(room.id, [{ senderId: 'user', clientId: 'c' }]);
  assert.equal(ui.localMessages[k].c, undefined);
});

for (const [status, failure, expected, methods] of [
  ['queued', 0, 'saved', ['POST']], ['unconfirmed', 0, 'saved', ['GET']],
  ['unconfirmed', 404, 'saved', ['GET', 'POST']], ['unconfirmed', 503, 'unconfirmed', ['GET']],
  ['queued', 422, 'rejected', ['POST']], ['queued', 503, 'unconfirmed', ['POST']],
  ['queued', 200, 'unconfirmed', ['POST']], ['saved', 0, 'saved', []],
]) {
  test('send ' + status + ' with first response ' + failure + ' preserves receipt and retry semantics', async () => {
    const { context, ui, room, key } = await page();
    ui.protocolReady = true;
    const entry = { clientId: 'c/1', nodeId: null, roomId: room.id, status, payload: { content: 'hello' } };
    ui.localMessages[key(room.id)] = { [entry.clientId]: entry };
    const calls = [];
    context.api = async (path, method, body) => {
      calls.push([path, method, body]);
      if (failure === 200) return { message: { id: 'wrong' } };
      if (failure && calls.length === 1) throw Object.assign(new Error('blocked'), { status: failure });
      return { message: { id: 'm1', roomId: room.id, clientId: entry.clientId, senderId: 'user' } };
    };
    await context.sendLocalMessage(entry);
    assert.equal(entry.status, expected);
    assert.equal(ui.sendingRooms.size, 0);
    assert.deepEqual(calls.map(c => c[1]), methods);
    for (const [path, method, body] of calls) {
      assert.equal(path, '/api/rooms/r%2F1/messages' + (method === 'GET' ? '/receipt?clientId=c%2F1' : ''));
      if (method === 'POST') assert.equal(body.clientId, entry.clientId);
    }
  });
}

test('old work responses cannot resurrect a stopped task and visible updates propagate to cache', async () => {
  const { context, ui, state, room } = await page();
  ui.messageCache.set(room.id, { snapshot: { room } });
  const stopped = { stop_epoch: 4, tasks: [], summary: { visible: false } };
  context.applyRoomWorkState(room.id, stopped);
  context.applyRoomWorkState(room.id, { stop_epoch: 3, tasks: [{ id: 'stale' }] });
  assert.equal(ui.roomTasks.length, 0);
  assert.equal(state.rooms[0].work_state, stopped);
  assert.equal(ui.messageCache.get(room.id).snapshot.work_state, stopped);
  context.applyRoomWorkState(room.id, { stop_epoch: 5, tasks: [{ id: 'new' }], summary: { visible: true } });
  assert.equal(ui.roomTasks[0].id, 'new');
  assert.equal(ui.messageCache.get(room.id).snapshot.tasks[0].id, 'new');
});

test('delta mismatch retries without cursor, and a node change suppresses a stale snapshot', async () => {
  const { context, ui } = await page();
  const calls = [];
  context.SummonCache = { applySync(previous) { if (previous) throw new Error('stale'); return 'fresh'; } };
  context.api = async url => { calls.push(url); return { sync: { cursor: 'c2' } }; };
  const path = '/api/rooms/r/messages';
  const next = await context.requestSyncedSnapshot(path, { snapshot: 'old', cursor: 'c1' });
  assert.deepEqual(calls, [path + '?active=1&sync=1&pages=1&taskDeltas=1&since=c1', path + '?active=1&sync=1&pages=1&taskDeltas=1']);
  assert.equal(next.snapshot, 'fresh');
  assert.equal(next.cursor, 'c2');
  context.api = async () => { ui.nodeGeneration++; return {}; };
  assert.equal(await context.requestSyncedSnapshot(path, null), null);
});

test('history changes retire the previous generation, clear messages and keep drafts', async () => {
  const { context, ui } = await page();
  ui.historyEpoch = 'one';
  ui.messages = [{ id: 'm' }];
  ui.drafts = { desk: 'draft' };
  assert.equal(await context.acceptHistoryEpoch({ historyEpoch: 'two' }, 0), true);
  assert.equal(ui.messages.length, 0);
  assert.equal(ui.drafts.desk, 'draft');
  assert.equal(await context.acceptHistoryEpoch({ historyEpoch: 'one' }, 1), false);
  assert.equal(await context.acceptHistoryEpoch({ historyEpoch: 'three' }, 0), false);
  assert.equal(ui.historyEpoch, 'two');
});
