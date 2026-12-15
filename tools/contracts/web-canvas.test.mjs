import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
const noop = () => {};

const node = () => ({
  dataset: {}, style: {}, classList: { remove: noop }, setAttribute: noop,
  addEventListener(name, fn) { this[name] = fn; },
});
const nodes = { children: [], append(el) {
  this.children.push(el);
  el.remove = () => { this.children = this.children.filter(item => item !== el); };
} };
const stage = node(), empty = node(), detached = node();
const slots = { '[data-cv-stage]': stage, '[data-cv-nodes]': nodes, '[data-cv-empty]': empty, '[data-cv-detached]': detached };
const host = { ...node(), querySelector: selector => slots[selector] };
const main = { querySelector: () => host };
globalThis.document = { createElement: node, querySelector: () => null };
globalThis.requestAnimationFrame = noop;
globalThis.cancelAnimationFrame = noop;

await import('../../web/frontend/canvas-overview.js');
const canvas = window.SummonCanvasOverview;
const state = {};
const ctx = {
  state, executionLabel: () => 'Execution', icon: () => '', esc: x => String(x ?? ''), avatar: () => '', groupAvatar: () => '', labels: {},
  roomById: id => state.rooms?.find(r => r.id === id), botById: id => state.bots?.find(b => b.id === id),
  refKey: r => r.id, sameRef: (a, b) => a.id === b.id, LIVE_EXEC_STATUSES: new Set(['running']),
};
const ids = () => nodes.children.map(n => n.dataset.nodeId);

test('shell and empty state mount once with controls and no nodes', () => {
  canvas.setContext(ctx);
  assert.match(canvas.renderShell(), /data-cv-ctrl="fit"/);
  canvas.mount(main);
  const click = host.click;
  canvas.mount(main);
  assert.equal(host.click, click);
  assert.equal(typeof click, 'function');
  assert.equal(empty.hidden, false);
  assert.deepEqual(ids(), []);
});

test('only groups appear, expanded rooms reuse their DOM and expose nested execution nodes', () => {
  state.rooms = [{ mode: 'direct', id: 'd' }, { mode: 'group', id: 'r', name: 'Group', members: ['user', 'b'] }];
  state.bots = [{ id: 'b', name: 'Helper' }];
  state.executions = [{ execution_ref: { id: 'x' }, space: { kind: 'room', id: 'r' }, bot_id: 'b', status: 'running' }];
  canvas.mount(main);
  assert.deepEqual(ids(), ['room:r']);
  const first = nodes.children[0];
  assert.equal(empty.hidden, true);
  canvas.focusRoom('r');
  canvas.mount(main);
  assert.equal(nodes.children[0], first);
  assert.ok(ids().includes('bot:r:b'));
  canvas.focusExecution({ id: 'x' });
  canvas.mount(main);
  assert.ok(ids().includes('exec:r:b:x'));
  assert.equal(canvas.closeInspectorIfOpen(), true);
  assert.equal(canvas.closeInspectorIfOpen(), false);
});

test('room files, detached banner and inspectors follow state changes', () => {
  state.files = [{ id: 'f', name: 'Plan', space: { kind: 'room', id: 'r' } }];
  state.detached = [{ connection_id: 'c' }];
  canvas.focusFile('f');
  canvas.mount(main);
  assert.ok(ids().includes('file:cat:rfiles:r:f'));
  assert.equal(detached.hidden, false);
  assert.equal(canvas.closeInspectorIfOpen(), true);
  for (const key of Object.keys(state)) delete state[key];
  canvas.resetInit();
  canvas.mount(main);
  assert.deepEqual(ids(), []);
  assert.equal(detached.hidden, true);
  canvas.focusBot('missing');
  assert.equal(canvas.closeInspectorIfOpen(), true);
});

test('execution drawer preserves the retry target and aggregates model output, messages and pages', () => {
  const inspector = slots['[data-cv-inspector-slot]'] = node();
  ctx.executionError = () => '';
  state.executions = [{ execution_ref: { id: 'suspended' }, status: 'suspended',
    output: 'initial', messages: [{ content: [{ text: 'later' }] }], output_pages: [{ text: 'last' }] }];
  canvas.focusExecution({ id: 'suspended' });
  canvas.mount(main);
  assert.match(inspector.innerHTML, /data-action="retry-suspended" data-conversation="suspended"/);
  assert.match(inspector.innerHTML, /initial[\s\S]*later[\s\S]*last/);
  canvas.closeInspectorIfOpen();
  canvas.mount(main);
  assert.equal(inspector.innerHTML, '');
});
