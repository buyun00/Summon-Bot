import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
globalThis.innerWidth = 1200;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const classes = new Set();
const shell = { classList: {
  add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key),
} };
globalThis.document = { querySelector: selector => selector === '.app-shell' ? shell : null };
const saved = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value),
} });

const host = await import('../../web/frontend/app/room-canvas/sandbox-host.js');
const split = await import('../../web/frontend/app/room-canvas/split-pane.js');
const { state, ui } = await import('../../web/frontend/app/state.js');

test('canvas visibility gates room reads by node, collapse state and room details', () => {
  const room = { id: 'review' };
  state.rooms.push(room);
  const view = host.getRoomCanvasViewState(room.id, 'a');
  view.mode = 'canvas';
  host.getRoomCanvasViewState(room.id, 'b').mode = 'canvas';
  assert.equal(host.isRoomChatVisible(room.id, 'a'), true);
  split.setCanvasChatCollapsed(room.id, true, 'a');
  assert.equal(host.isRoomChatVisible(room.id, 'a'), false);
  assert.equal(host.isRoomChatVisible(room.id, 'b'), true);
  ui.detailOpen = true;
  assert.equal(host.isRoomChatVisible(room.id, 'b'), false);
  ui.detailOpen = false;
  view.mode = 'chat';
  assert.equal(host.isRoomChatVisible(room.id, 'a'), true);
});

test('leaving canvas restores only a sidebar automatically collapsed by the split layout', () => {
  host.syncAutoCollapseLeftSidebar(true);
  assert.ok(classes.has('sidebar-collapsed'));
  host.syncAutoCollapseLeftSidebar(false);
  assert.ok(!classes.has('sidebar-collapsed'));
  classes.add('sidebar-collapsed');
  host.syncAutoCollapseLeftSidebar(true);
  host.syncAutoCollapseLeftSidebar(false);
  assert.ok(classes.has('sidebar-collapsed'));
});

test('canvas divider respects both pane minimums, persists width and resets on double click', () => {
  const handlers = new Map();
  const canvasResizer = { addEventListener(name, fn) {
    assert.ok(!handlers.has(name));
    handlers.set(name, fn);
  } };
  const widths = [];
  const refs = { canvasResizer, split: {
    getBoundingClientRect: () => ({ width: 890 }),
    style: { setProperty: (name, width) => widths.push([name, width]) },
  } };
  host.installCanvasSplitResizer(refs);
  host.installCanvasSplitResizer(refs);
  handlers.get('pointerdown')({ button: 0, clientX: 400, preventDefault() {} });
  handlers.get('pointermove')({ clientX: 850 });
  handlers.get('pointermove')({ clientX: 50 });
  handlers.get('pointerup')({});
  assert.equal(split.readSplitChatWidth(), 530);
  handlers.get('dblclick')();
  assert.equal(split.readSplitChatWidth(), 390);
  assert.deepEqual(widths, ['300px', '530px', '390px'].map(width => ['--canvas-chat-width', width]));
});
