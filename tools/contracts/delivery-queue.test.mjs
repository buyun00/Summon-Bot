import assert from 'node:assert/strict';
import test from 'node:test';
import { Deliveries, deliveryRecords, wakeupRecords } from '../../capabilities/platform/delivery.mjs';
import { waitRecords } from '../../capabilities/platform/calls.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function fixture(t) {
  const base = memory(t);
  const { store, record } = base;
  store.save('rooms', { id: room.id, members: ['user', 'lead', 'worker'] });
  for (const bot of [lead, worker]) store.save('platform-bots', { ...bot, enabled: true });
  const d = new Deliveries({
    ...base, manager: { get: id => store.get('platform-bots', id), canConfigure: () => true },
    chatroom: () => ({ getMessage: id => store.get('messages', id) }),
    canReadEvent: () => true, canReadWait: () => true, canReadReference: () => true,
    onEnqueue: record('enqueue'), onWaitSettled: record('settle'),
  });
  const event = { id: 'e', kind: 'event', type: 'work.tool', time: at, author: lead, roomId: 'r', space: room };
  const enqueue = () => d.enqueue('worker', event, [{ id: 'rule', kind: 'event', revision: 1 }], []);
  const set = (args = {}, id = 'timer', actor = user) => d.set({
    bot: worker, event_or_time: { kind: 'time', scope: room, at, ...args },
  }, { actor }, id);
  return { ...base, d, event, enqueue, set };
}

test('room chains pause once, resume on user activity and remain independent of autonomous limits', t => {
  const { d, topics } = fixture(t);
  d.ensureBase('worker', 'r');
  d.recordAutonomousWake('worker', 'source', 'same');
  for (let i = 1; i <= 17; i++) d.noteRoomActivity('r', 'bot_message', { messageId: String(i) });
  assert.equal(d.roomChainState('r').since_message_id, '16');
  assert.equal(d.queueEvent({ id: 'b', type: 'message', author: lead, roomId: 'r' }), 0);
  d.noteRoomActivity('r', 'tool_progress');
  assert.deepEqual(topics(), ['room', 'room']);
  assert.equal(d.checkAutonomousWakeGuard('worker', 'source', 'same').reason, 'same_fingerprint_cooldown');
  assert.equal(d.checkAutonomousWakeGuard('lead', 'source', '', { limits: { hourlyGlanceLimit: 1 } }).reason, 'hourly_glance_limit');
  assert.equal(d.autonomousWakeStats().tripped, true);
  assert.equal(d.autonomousWakeStats(Date.now() + 3600000).glances_last_hour, 0);
  assert.equal(d.queueEvent({ id: 'u', type: 'message', author: user, roomId: 'r' }), 1);
  d.removeBase('worker', 'r');
  assert.equal(d.wasRemoved('worker', 'r'), true);
});

test('time wakeups bind the sole owned task, reuse identical rules, and record late one-shot delivery', t => {
  const { d, set, store, topics } = fixture(t);
  store.save('room-tasks', { id: 'goal', status: 'active', room_id: 'r', owner_bot_id: 'worker' });
  const timer = set({ note: ' ping ' }, 'timer', worker);
  assert.equal(timer.task_id, 'goal');
  assert.ok(set({}, 'other').reused);
  assert.throws(() => d.set({ bot: worker, id: timer.id, revision: 8, enabled: false }, { actor: user }), { status: 409 });
  t.mock.timers.tick(6000);
  d.tickTime(); d.tickTime();
  const fired = store.get(wakeupRecords, timer.id);
  assert.equal(fired.archived, true);
  const event = store.get('platform-events', fired.last_event_id);
  assert.deepEqual([event.note, event.misfired, event.scheduled_at], ['ping', true, at]);
  assert.equal(d.recentRunsFor(timer.id).length, 1);
  assert.deepEqual(topics(), ['room', 'enqueue']);
  assert.equal(d.deliveriesFor(event.id).length, 1);
});

test('missed recurring cycles skip the backlog and revoked scope disables the rule', t => {
  const { d, set, store, topics } = fixture(t);
  const timer = set({ interval_ms: 60000 });
  t.mock.timers.tick(130000);
  d.tickTime();
  const skipped = store.get(wakeupRecords, timer.id);
  assert.equal(skipped.skipped_count, 3);
  assert.equal(skipped.next_due, Date.parse(at) + 180000);
  assert.equal(store.list(deliveryRecords).length, 0);
  d.canReadReference = () => false;
  t.mock.timers.tick(50000);
  d.tickTime();
  assert.equal(store.get(wakeupRecords, timer.id).disabled_reason, 'scope_unavailable');
  assert.deepEqual(topics(), ['room', 'wakeup']);
});

test('enqueue deduplicates sources and a receipt for an older revision cannot settle a changed delivery', async t => {
  const { d, event, enqueue, topics, store } = fixture(t);
  const first = enqueue();
  assert.equal(enqueue().revision, 1);
  const second = d.enqueue('worker', event, [{ id: 'second', revision: 2, kind: 'event' }], []);
  assert.equal(second.revision, 2);
  assert.equal(second.match_sources.length, 2);
  await d.flush({ receive: async body => {
    assert.equal(store.get(deliveryRecords, body.id).status, 'unknown');
    await d.flush({ receive: assert.fail });
    return { accepted: true, processed: true, revision: 1 };
  } });
  assert.equal(store.get(deliveryRecords, first.id).status, 'received');
  assert.deepEqual(topics(), ['enqueue', 'enqueue', 'delivery']);
  d.consume('worker', first.id, { accepted: true, processed: true, revision: 2 });
  assert.equal(store.get(deliveryRecords, first.id), undefined);
  assert.equal(d.messageDeliveries(event.id)[0].status, 'processed');
});

test('uncertain inbox failures back off and reconcile an earlier acceptance without resending', async t => {
  const { d, enqueue, store } = fixture(t);
  const { id } = enqueue();
  const runtime = { receive: () => { throw new Error('timeout'); } };
  await d.flush(runtime);
  const unknown = store.get(deliveryRecords, id);
  assert.deepEqual([unknown.status, unknown.retry_count, unknown.retry_at], ['unknown', 1, Date.now() + 1000]);
  let lookups = 0;
  runtime.inboxReceipt = async () => { lookups++; return { accepted: true, processed: true }; };
  await d.flush(runtime);
  assert.equal(lookups, 0);
  t.mock.timers.tick(1000);
  await d.flush(runtime);
  assert.equal(lookups, 1);
  assert.equal(store.get(deliveryRecords, id), undefined);
  assert.equal(d.flushing, false);
});

test('revoked waits receive a minimal receipt and are settled before removal', async t => {
  const { d, store, event, events, topics } = fixture(t);
  d.canReadWait = () => false;
  const wait = store.save(waitRecords, { id: 'w', bot_id: 'worker', input_call_id: 'input', latest_event_id: 'e', status: 'pending_delivery' });
  d.enqueue('worker', { ...event, type: 'call.receipt', status: 'completed', text: 'private' }, [], [wait]);
  let payload;
  await d.flush({ receive: async body => {
    payload = body.event;
    return { accepted: true, processed: true, waits: [{ id: 'w', state: 'access_revoked' }] };
  } });
  assert.equal(payload.result_access, 'revoked');
  assert.equal(payload.text, undefined);
  assert.deepEqual(topics(), ['enqueue', 'delivery', 'settle', 'delivery']);
  assert.deepEqual(events[2].slice(2), ['access_revoked', null, 'revoked']);
  assert.equal(store.get(waitRecords, 'w'), undefined);
});

test('exhausted retries dead-letter normal deliveries and stale updates cannot revive them', t => {
  const { d, store, enqueue, topics } = fixture(t);
  let current = enqueue();
  for (let i = 1; i <= 8; ++i) {
    d.scheduleDeliveryRetry({}, current, 'busy');
    current = store.get(deliveryRecords, current.id);
    assert.equal(current.retry_count, i);
  }
  assert.deepEqual([current.status, current.retry_at, current.code], ['dead_letter', null, 'busy']);
  assert.deepEqual(topics(), ['enqueue', 'delivery.dead_letter']);
  assert.equal(d.updateDelivery(current.id, 1, { status: 'pending' }), undefined);
});
