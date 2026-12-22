import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { RelayConnector } from '../../web/backend/relay-connector.mjs';
import {
  richText, stripMarkdown, splitTableRow, safeHref, renderInline,
} from '../../web/frontend/app/markdown.js';

test('Markdown keeps nested emphasis, task status, code and unsafe links distinct', () => {
  const input = '# Title\n\n- [x] ***x***\n- [item](/view?q=1)\n\n> ~~test~~';
  assert.equal(stripMarkdown(input), 'Title ☑ x item test');
  assert.equal(richText(input), '<h1 class="md-h md-h1">Title</h1><ul class="md-list md-task-list">'
    + '<li class="md-task-item is-checked"><span class="md-task-box" aria-hidden="true">✓</span>'
    + '<div class="md-task-body"><strong><em>x</em></strong></div></li>'
    + '<li><a class="message-link" href="/view?q=1" target="_blank" rel="noopener noreferrer">item</a></li></ul>'
    + '<blockquote class="md-quote"><p><del>test</del></p></blockquote>');
  assert.deepEqual(splitTableRow('| `a|b` | c |'), ['`a|b`', 'c']);
  assert.equal(safeHref('//other.invalid/path'), '');
  assert.equal(renderInline('[x](javascript:void(0)) <b>'), '[x](javascript:void(0)) &lt;b&gt;');
  assert.equal(renderInline('a_b_c ~~abc~~\n`**z**`'), 'a_b_c <del>abc</del><br><code>**z**</code>');
});

test('tunnel rejects non-API and internal paths, drops late chunks and ends once', async () => {
  const relay = new RelayConnector({ gatewayUrl: 'https://gateway.invalid' });
  const sent = [];
  relay.sendTunnelJson = msg => sent.push(msg);
  for (const path of ['/api/internal/state', '/hub/auth/me']) {
    relay.handleTunnelText({ type: 'http.req.start', streamId: 9, path });
  }
  assert.deepEqual(sent.map(m => [m.streamId, m.status, m.code]), [[9, 400, 'invalid_path'], [9, 400, 'invalid_path']]);
  const seen = [];
  relay.tunnelStreams.set(9, { req: {
    write: data => seen.push(data.toString()), end: () => seen.push('end'), destroy: () => seen.push('destroy'),
  } });
  const chunk = Buffer.from([1, 0, 0, 0, 9, 65]);
  relay.handleTunnelBinary(chunk.subarray(0, 4));
  relay.handleTunnelBinary(chunk);
  for (let i = 0; i < 2; i++) relay.handleTunnelText({ type: 'http.req.end', streamId: 9 });
  relay.handleTunnelBinary(chunk);
  for (let i = 0; i < 2; i++) relay.handleTunnelText({ type: 'http.req.abort', streamId: 9 });
  assert.deepEqual(seen, ['A', 'end', 'destroy']);
  assert.equal(relay.tunnelStreams.size, 0);
  await relay.handleHookDeliver({ deliveryId: 'missing-target' });
  assert.equal(sent.at(-1).body.code, 'invalid_hook');
});

async function lite(t, commit) {
  const events = [];
  const listeners = {};
  const scope = {
    isFreezing: () => false, afterUpdate: async () => {}, getScope: () => ({ userId: 'u', nodeId: 'a' }),
    getActiveNodeForUser: () => 'a',
    lockScope: value => events.push(['lock', value]),
    setPendingRoomJump: (...args) => events.push(['jump', ...args]),
    setActiveNodeForUser: (...args) => events.push(['pin', ...args]),
    beginReloadTransition: value => events.push(['reload', value]),
  };
  const browser = {
    window: globalThis, document: { addEventListener() {} }, addEventListener(type, fn) { listeners[type] = fn; },
    SummonLiteScope: scope, SummonLiteCommitSession: async () => { events.push(['commit']); await commit?.(); },
    SummonHub: undefined,
    EventSource: class { close() { events.push(['closed']); } },
    fetch: async path => {
      if (path === '/hub/auth/me') return Response.json({ user: { id: 'u' } });
      if (path === '/hub/nodes') return Response.json({ nodes: [
        { id: 'b', online: true, name: 'B' }, { id: 'a', online: false, name: '<A>' }, { id: 'bad/node', online: true },
      ] });
      throw new Error('Unexpected request ' + path);
    },
  };
  for (const [key, value] of Object.entries(browser)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => prev ? Object.defineProperty(globalThis, key, prev) : delete globalThis[key]);
  }
  // Start a fresh ES module graph per login. A new entry alone would reuse the previous session.
  const base = new URL('../../desktop-lite/frontend/', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      if (!resolved.url.startsWith(base.href)) return resolved;
      const url = new URL(resolved.url);
      url.searchParams.set('fixture', t.name);
      return { ...resolved, url: url.href };
    },
  });
  try {
    await import(new URL('lite-hub.js', base));
  } finally {
    hooks.deregister();
  }
  const hub = globalThis.SummonHub;
  const result = await hub.init({ toast: (...args) => events.push(['toast', ...args]) });
  assert.deepEqual(result, { ready: true, activeNodeId: 'a' });
  assert.equal(typeof listeners.online, 'function');
  events.length = 0;
  return { hub, events };
}

test('Lite keeps the offline pinned computer and commits its draft before a cross-node jump', async t => {
  const { hub, events } = await lite(t);
  assert.equal(hub.apiPath('/api/tasks'), '/nodes/a/api/tasks');
  assert.equal(hub.apiPath('/api/tasks', 'x/x'), '/api/__lite_no_active_node__');
  assert.equal(hub.nodeById('bad/node'), null);
  assert.equal(hub.activeNodeOnline(), false);
  assert.match(hub.renderNodeFilterBar(), /&lt;A&gt;/);
  assert.equal(hub.mixedRooms([{ id: 'cached' }])[0]._nodeId, 'a');
  assert.equal(await hub.switchNodeAndSelectRoom('b', 'r', { highlightMessageId: 'm' }), true);
  assert.deepEqual(events, [
    ['commit'], ['closed'], ['jump', 'u', 'b', { roomId: 'r', highlightMessageId: 'm' }],
    ['pin', 'u', 'b'], ['reload', { userId: 'u', nodeId: 'b' }],
  ]);
});

test('Lite aborts node changes when draft persistence fails', async t => {
  const { hub, events } = await lite(t, () => { throw new Error('write failed'); });
  assert.equal(await hub.switchNode('b'), false);
  assert.deepEqual(events, [['commit'], ['toast', 'write failed', true]]);
  assert.equal(hub.activeNode().id, 'a');
});
