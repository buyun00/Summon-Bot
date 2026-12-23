import assert from 'node:assert/strict';
import test from 'node:test';
import { settled } from '../replay/observe.mjs';
import { requestPurpose } from '../replay/server.mjs';
import { scriptedBackground } from '../replay/scripted-background.mjs';

test('the reflection connection preserves distinct supervisor, discovery and reflection protocols', () => {
  const msg = data => ({ role: 'user', content: JSON.stringify(data) });
  const run = { note() {}, spec: {} };
  const route = messages => requestPurpose('reflection', messages);
  const answer = messages => scriptedBackground(run, { bot: 'global', purpose: route(messages), request: { messages } });
  const anchor = msg({ type: 'tension_supervisor_anchor', room_id: 'r' });
  const delta = { type: 'tension_supervisor_delta', room_id: 'r', tasks: [], recent_messages: [],
    triggers: [{ id: 'a', kind: 'normal_completion_audit' }] };
  const review = [anchor, msg(delta)];
  assert.equal(route(review), 'tension_supervisor');
  assert.equal(JSON.parse(answer(review).text).verdict, 'ok');
  assert.throws(() => answer([anchor, msg({ ...delta, room_id: 'other' })]), /matching room/);
  const hub = [...review, msg({ ...delta, triggers: [{ id: 'b', kind: 'hub_user_directive', from_hub: true }] })];
  assert.equal(route(hub), 'tension_supervisor_hub');
  assert.ok(JSON.parse(answer(hub).text).hub_reply.summary);
  assert.equal(route([msg({ type: 'discovery_input' })]), 'discovery');
  assert.throws(() => answer([msg({ type: 'reflection_input' })]), /no problem identity/);
});

function fixture() {
  const bots = { lead: 'lead-id', peer: 'peer-id' };
  const session = {
    kind: 'session', id: 'session', engine: 'codex', status: 'completed', access: 'read',
    origin_message_id: 'question', origin_room: { id: 'r' }, execution_actor: { id: bots.lead },
  };
  const call = { id: 'dispatch', status: 'completed', target: session, wait_refs: [{ id: 'w', status: 'processed' }] };
  const messages = [
    { senderId: 'user', id: 'question', clientId: 'client' },
    { senderId: bots.lead, id: 'answer', content: 'private text', callId: 'send', createdAt: '2026-01-02', roomId: 'r' },
  ];
  const deliveries = Object.values(bots).map(bot_id => ({ bot_id, status: 'processed' }));
  const requests = Object.values(bots).flatMap(botId => ['fast_read', 'conversation'].map(purpose => ({
    id: botId + purpose, botId, roomId: 'r', purpose, status: 'succeeded', httpStatus: 200, connectionId: 'conn',
  })));
  const job = {
    alias: 'lookup', fast_read: { lead: 'main', peer: 'quiet' }, room: 'room', messageId: 'question', send: { client_id: 'client' },
    starts: [{ callId: call.id }], dispatch: { engine: session.engine, access: session.access },
    expect: { contains: 'private', session_status: session.status, engine_starts: 1 },
    terminal: { id: 'receipt', time: '2026-01-01' },
    hits: new Set(['lead.fast_read', 'peer.fast_read', 'dispatch', 'receipt.send']),
  };
  const routes = {
    '/rooms/r/messages?limit=100': { messages },
    '/executions?room=r': { items: [session] },
    '/executions/session/session': session,
    '/calls/dispatch': call,
    '/calls/send': { tool: 'send', status: 'completed', result: { message: { id: 'answer' } }, source_event_ids: ['receipt'] },
    '/usage?period=all&limit=100&offset=0': { requests },
    '/events/question/deliveries': { deliveries },
    '/events/answer/deliveries': { deliveries: [{ bot_id: bots.peer, status: 'processed' }] },
  };
  const connection = { connection_id: 'conn' };
  const run = {
    rooms: { room: { id: 'r' } }, jobs: [job], bots, opt: { mode: 'scripted' }, baseline: new Set(),
    bindings: { lead: { fast_read: connection, conversation: connection }, peer: { fast_read: connection } },
    globalBindings: {}, note() {}, live: () => false,
    api: { get: async path => { assert.ok(routes[path], path); return routes[path]; } },
  };
  return { run, call, deliveries };
}

test('settlement distinguishes missing and open return waits and clears the reason after settlement', async () => {
  const { run, call } = fixture();
  call.wait_refs = [];
  assert.equal(await settled(run), false);
  assert.deepEqual(run.last.pending, { kind: 'return_waits', job: 'lookup', call_id: 'dispatch', waits: [] });
  call.wait_refs.push({ id: 'w', status: 'received', result: 'private text' });
  assert.equal(await settled(run), false);
  assert.deepEqual(run.last.pending.waits, [{ id: 'w', status: 'received' }]);
  call.wait_refs[0].status = 'processed';
  assert.equal(await settled(run), true);
  assert.equal(run.last.pending, undefined);
});

test('settlement reports missing and unprocessed recipients without copying message content', async () => {
  const { run, deliveries } = fixture();
  const peer = deliveries.pop();
  deliveries[0].status = 'received';
  assert.equal(await settled(run), false);
  assert.equal(run.last.pending.message_id, 'question');
  assert.deepEqual(run.last.pending.missing, ['peer-id']);
  assert.deepEqual(run.last.pending.deliveries.map(d => d.status), ['received']);
  assert.doesNotMatch(JSON.stringify(run.last), /private text/);
  deliveries.push(peer);
  assert.equal(await settled(run), false);
  deliveries[0].status = 'processed';
  assert.equal(await settled(run), true);
});
