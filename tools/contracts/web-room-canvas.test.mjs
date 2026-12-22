import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { page } from './web-page.mjs';

test('canvas discovery follows pagination, filters directories and keeps node catalogs separate', async () => {
  const { context, room, ui, act } = await page();
  ui.protocolReady = true;
  room.room_workspace = { id: 'custom' };
  const requests = [];
  context.api = async (path, method, body, { nodeId }) => {
    requests.push([path, nodeId]);
    if (path.includes('.history')) return { items: [{ name: 'old.html' }] };
    if (path.includes('cursor=')) return { entries: [{ name: 'index.html' }] };
    return { items: [{ name: 'plan.htm' }, { name: 'data.json' }, { name: 'dir.html', kind: 'directory' }], next_cursor: 'a/b' };
  };
  const catalog = await context.probeRoomCanvas(room);
  assert.deepEqual(requests, [
    ['/api/workspaces/custom?directory=canvas', null],
    ['/api/workspaces/custom?directory=canvas&cursor=a%2Fb', null],
    ['/api/workspaces/custom?directory=canvas%2F.history', null],
  ]);
  assert.deepEqual(catalog.files.map(f => f.name), ['index.html', 'plan.htm']);
  assert.deepEqual(catalog.history.map(f => f.path), ['canvas/.history/old.html']);
  assert.deepEqual(context.getRoomCanvasCatalog(room.id, 'other').files, []);
  await act('canvas-mode-canvas', { file: 'plan.htm' });
  assert.equal(context.getRoomCanvasViewState(room.id).file, 'plan.htm');
  assert.equal(context.isRoomCanvasActive(room.id, 'other'), false);
  const navigate = [];
  assert.equal(typeof context.selectRoom, 'function');
  context.selectRoom = (...args) => navigate.push(args);
  ui.menu = 'canvas-menu';
  await act('open-room-chat-only', { room: room.id });
  assert.equal(ui.menu, null);
  assert.deepEqual(navigate, [[room.id, null]]);
  assert.equal(context.isRoomCanvasActive(room.id), false);
});

test('design mode isolates the lead request and restores the original draft on cancel', async () => {
  const { act, ui, room, key } = await page();
  room.members.push('peer', 'lead');
  room.lead_bot_id = 'lead';
  const k = key(room.id);
  const draft = { drafts: 'draft', draftTargets: ['peer'], draftReferences: [{ id: 'ref' }],
    draftAttachments: [{ id: 'file' }], draftTaskByRoom: { id: 'task' }, draftReplies: { id: 'reply' } };
  for (const [field, value] of Object.entries(draft)) ui[field][k] = structuredClone(value);
  await act('canvas-design-start');
  assert.equal(ui.canvasDesignModeByRoom[k].leadId, 'lead');
  assert.deepEqual(Object.keys(draft).map(field => ui[field][k]), ['', [], [], [], undefined, undefined]);
  ui.drafts[k] = 'resize the chart';
  await act('canvas-design-cancel');
  for (const [field, value] of Object.entries(draft)) assert.deepEqual(ui[field][k], value);
  assert.equal(ui.canvasDesignModeByRoom[k], undefined);
});

// Use the actual injected SDK and MessageChannel. Only the iframe, DOM and host I/O are synthetic.
async function mount(t, { lite = false, boot = true } = {}) {
  const fixture = await page();
  const { context, act, room, listeners } = fixture;
  room.members.push('lead');
  context.__SUMMON_LITE_RELEASE__ = lite;
  context.fetch = async () => new Response('<html><head></head><body>Panel</body></html>');
  const frame = {
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, fn) { this[name] = fn; },
    remove() { this.removed = true; },
  };
  context.document.createElement = tag => {
    assert.equal(tag, 'iframe');
    return frame;
  };
  const stage = { append(el) { this.child = el; }, querySelector: () => null };
  await act('canvas-mode-canvas');
  t.after(() => context.disposeRoomCanvas(room.id, null));
  await context.mountRoomCanvas(stage, room);
  assert.equal(stage.child, frame);
  assert.equal(frame.sandbox, 'allow-scripts');
  assert.equal(frame.referrerpolicy, 'no-referrer');
  if (!boot) return { ...fixture, frame };
  const sendToHost = (data, source = frame.contentWindow) => {
    for (const fn of listeners.get('message')) fn({ source, data });
  };
  const handlers = {};
  const child = {
    addEventListener(name, fn) { handlers[name] = fn; },
    parent: { postMessage: data => sendToHost(data) },
    postMessage(data, origin, ports) {
      if (data.summonCanvasHtml) this.html = data.summonCanvasHtml;
      else handlers.message({ data, ports });
    },
  };
  frame.contentWindow = child;
  if (lite) {
    assert.equal(frame.src, '/__canvas_frame');
    assert.equal(frame.srcdoc, undefined);
    sendToHost({ summonCanvasFrameReady: true }, {});
    assert.equal(child.html, undefined);
    sendToHost({ summonCanvasFrameReady: true });
  }
  const html = lite ? child.html : frame.srcdoc;
  assert.match(html, /connect-src 'none'/);
  const navigator = { userActivation: { isActive: true } };
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    window: child, navigator, document: { documentElement: { classList: { toggle() {} }, style: { setProperty() {} } } },
  });
  const sdk = child.SummonCanvas;
  assert.ok(Object.isFrozen(sdk));
  return { ...fixture, sdk, frame, navigator };
}

for (const lite of [false, true]) {
  test((lite ? 'Lite' : 'Web') + ' canvas enforces workspace scope, carries data revisions and receives theme changes',
    { timeout: 5000 }, async t => {
      const { context, sdk, room, events } = await mount(t, { lite });
      await assert.rejects(sdk.listFiles('unattached'), /不属于当前群聊/);
      await assert.rejects(sdk.writeData('../other.json', {}), /无效/);
      assert.equal(events.some(Array.isArray), false);
      context.fetch = async () => new Response('{"count":1}', { headers: { 'x-summon-revision': '7' } });
      assert.equal((await sdk.readData('stats.json')).count, 1);
      await sdk.writeData('stats.json', { count: 2 });
      const [[path, method, body]] = events.filter(Array.isArray);
      assert.deepEqual([path, method, body.space, body.path, body.revision],
        ['/api/files', 'POST', { kind: 'workspace', id: 'ws-room-' + room.id }, 'canvas/data/stats.json', 7]);
      assert.deepEqual(JSON.parse(body.content_or_source), { count: 2 });
      const changed = new Promise(resolve => sdk.onRoomChange(resolve));
      context.document.documentElement.style.setProperty('--accent', ' #abc ');
      context.document.documentElement.classList.toggle('dark', true);
      context.notifyAllCanvasesThemeChanged();
      const event = await changed;
      assert.equal(event.type, 'theme.changed');
      assert.deepEqual(event.payload, { dark: true, vars: { '--accent': '#abc' } });
    });
}

test('canvas sends require foreground interaction and host confirmation before directed delivery', { timeout: 5000 }, async t => {
  const { context, sdk, navigator, room, act, events } = await mount(t);
  await assert.rejects(sdk.sendToBot('hidden'), /前台/);
  context.document.hidden = false;
  navigator.userActivation.isActive = false;
  await assert.rejects(sdk.sendToBot('automated'), /点击/);
  navigator.userActivation.isActive = true;
  await assert.rejects(sdk.sendToBot({ text: 'invalid', targetBot: 'outsider' }), /不在当前群聊/);
  const pending = Promise.withResolvers();
  context.render = pending.resolve;
  const result = sdk.sendToBot({ text: 'confirmed', quiet: true });
  await pending.promise;
  assert.equal(events.some(Array.isArray), false);
  await act('canvas-confirm-send');
  assert.equal((await result).ok, true);
  await act('canvas-confirm-send');
  const requests = events.filter(Array.isArray);
  assert.equal(requests.length, 1);
  const [[path, method, body]] = requests;
  assert.deepEqual([path, method, body.text, body.mentions, body.directed, body.quiet],
    [context.roomPath(room.id) + '/messages', 'POST', 'confirmed', ['lead'], true, true]);
});

test('a canvas that misses the ready deadline is disposed and returns to chat', async t => {
  const { context, room, timers, frame } = await mount(t, { boot: false });
  timers.at(-1)();
  assert.equal(frame.removed, true);
  assert.equal(context.isRoomCanvasActive(room.id), false);
  assert.match(context.getRoomCanvasViewState(room.id).crashNotice, /超时/);
});
