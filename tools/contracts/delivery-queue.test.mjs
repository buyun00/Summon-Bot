import assert from 'node:assert/strict';
import test from 'node:test';
import { Deliveries, deliveryRecords, wakeupRecords, wakeupRunRecords } from '../../capabilities/platform/delivery.mjs';
import { waitRecords } from '../../capabilities/platform/calls.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function fixture(t, dependencies = {}) {
  const base = memory(t);
  const { store, record } = base;
  store.save('rooms', { id: room.id, members: ['user', 'lead', 'worker'] });
  for (const bot of [lead, worker]) store.save('platform-bots', { ...bot, enabled: true });
  const access = { event: true, wait: true, reference: true };
  const chatroom = { getMessage: id => store.get('messages', id) };
  const d = new Deliveries({
    ...base, manager: { get: id => store.get('platform-bots', id), canConfigure: () => true },
    chatroom: () => chatroom,
    canReadEvent: () => access.event, canReadWait: () => access.wait, canReadReference: () => access.reference,
    onEnqueue: record('enqueue'), onWaitSettled: record('settle'),
    ...dependencies,
  });
  const event = { id: 'e', kind: 'event', type: 'work.tool', time: at, author: lead, roomId: 'r', space: room };
  const enqueue = () => d.enqueue('worker', event, [{ id: 'rule', kind: 'event', revision: 1 }], []);
  const set = (args = {}, id = 'timer', actor = user) => d.set({
    bot: worker, event_or_time: { kind: 'time', scope: room, at, ...args },
  }, { actor }, id);
  return { ...base, d, event, enqueue, set, access, chatroom };
}

test('directed messages wake only mentioned members and ordinary messages still reach the group', t => {
  const { d } = fixture(t);
  for (const bot of [worker, lead]) d.ensureBase(bot.id, room.id);
  const message = { type: 'message', author: user, roomId: room.id, mentions: [worker.id] };
  d.queueEvent({ ...message, id: 'directed', directed: true });
  d.queueEvent({ ...message, id: 'broadcast', mentions: [] });
  const recipients = id => d.deliveriesFor(id).map(item => item.bot_id).sort();
  assert.deepEqual(recipients('directed'), [worker.id]);
  assert.deepEqual(recipients('broadcast'), [lead.id, worker.id]);
});

test('room chains pause once, resume on user activity and remain independent of autonomous limits', t => {
  const { d, topics, store } = fixture(t);
  const base = d.ensureBase('worker', 'r');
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
  assert.equal(store.get(wakeupRecords, base.id).member_active, false);
  assert.deepEqual(d.list({ actor: user }, room), []);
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
  assert.equal(d.list({ actor: user }, room).find(item => item.id === timer.id).recent_runs.length, 1);
  assert.deepEqual(topics(), ['room', 'enqueue']);
  assert.equal(d.deliveriesFor(event.id).length, 1);
});

test('missed recurring cycles skip the backlog and revoked scope disables the rule', t => {
  const { d, set, store, topics, access } = fixture(t);
  const timer = set({ interval_ms: 60000 });
  t.mock.timers.tick(130000);
  d.tickTime();
  const skipped = store.get(wakeupRecords, timer.id);
  assert.equal(skipped.skipped_count, 3);
  assert.equal(skipped.next_due, Date.parse(at) + 180000);
  assert.equal(store.list(deliveryRecords).length, 0);
  access.reference = false;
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
  const { d, store, event, events, topics, access } = fixture(t);
  access.wait = false;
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

test('exhausted retries dead-letter normal deliveries and stale receipts cannot revive them', async t => {
  const { d, store, enqueue, topics } = fixture(t);
  let current = enqueue();
  for (let i = 1; i <= 8; ++i) {
    await d.flush({ receive: () => ({ accepted: false, code: 'busy' }) });
    current = store.get(deliveryRecords, current.id);
    assert.equal(current.retry_count, i);
    if (current.retry_at) t.mock.timers.tick(current.retry_at - Date.now());
  }
  assert.deepEqual([current.status, current.retry_at, current.code], ['dead_letter', null, 'busy']);
  assert.deepEqual(topics(), ['enqueue', 'delivery.dead_letter']);
  d.consume('worker', current.id, { accepted: true, processed: true });
  await d.flush({ receive: assert.fail });
  assert.equal(store.get(deliveryRecords, current.id).status, 'dead_letter');
});

test('anchored work rules use room and execution identity, honor exclusions and persist a single run', t => {
  const { d, event, store, access } = fixture(t);
  const execution = { kind: 'session', id: 'session' };
  store.save('platform-events', { ...event, id: 'anchor', execution });
  const rule = { kind: 'event', type: 'work.tool', ref: { kind: 'event', id: 'anchor' } };
  const set = () => d.set({ bot: worker, event_or_time: rule }, { actor: user }, 'rule');
  access.reference = false;
  assert.throws(set, { code: 'wakeup_forbidden' });
  access.reference = true;
  const wakeup = set();
  assert.equal(wakeup.rule.room, 'r');
  const work = { ...event, execution };
  assert.equal(d.matches(wakeup, { ...work, execution: { ...execution, id: 'other' } }), false);
  assert.equal(d.matches(wakeup, work), true);
  assert.equal(d.queueEvent(work, [], true, worker.id), 0);
  assert.equal(d.queueEvent(work), 1);
  assert.equal(d.queueEvent(work), 1);
  assert.equal(d.recordWakeupOutcome('e', 'worker', { outcome: 'acted', outcome_ref: execution }), 1);
  assert.equal(d.recordWakeupOutcome('e', 'worker', { outcome: 'quiet_no_action' }), 0);
  const [record] = d.list({ actor: user }, worker);
  assert.equal(record.recent_runs.length, 1);
  assert.deepEqual(record.recent_runs[0].outcome_ref, execution);
  assert.equal(record.recent_runs[0].outcome, 'acted');
});

test('rule removal cancels only exclusive pending deliveries and publishes after commit', t => {
  const order = [];
  const { d, store, event } = fixture(t, {
    emit: (name, data) => order.push([name, data, store.inTransaction]),
  });
  const rule = d.set({ bot: worker, event_or_time: { kind: 'event', type: 'work.tool', room } }, { actor: user }, 'rule');
  d.queueEvent(event);
  const match = { id: rule.id, kind: 'event', revision: 1 };
  d.enqueue('worker', { ...event, id: 'mixed' }, [match, { ...match, id: 'other' }], []);
  d.enqueue('worker', { ...event, id: 'wait' }, [match], [{ id: 'w' }]);
  assert.throws(() => d.remove('rule', 9, { actor: user }), { status: 409 });
  assert.equal(d.deliveriesFor('e').length, 1);
  assert.deepEqual(d.remove('rule', 1, { actor: user }), { id: 'rule', deleted: true });
  assert.equal(d.messageDeliveries('e')[0].status, 'cancelled');
  assert.equal(d.deliveriesFor('mixed').length, 1);
  assert.equal(d.deliveriesFor('wait').length, 1);
  assert.deepEqual(order, [['wakeup', { id: 'rule', deleted: true }, false], ['room', { id: 'r' }, false]]);
});

test('observation advances monotonically and only releases the suspended matching message', t => {
  const { d, store, chatroom } = fixture(t);
  const base = d.ensureBase('worker', 'r');
  const observation = { generation: 'g', first_user: true, through: { id: 'prior', sequence: 1 }, pending: null };
  store.save(wakeupRecords, { id: base.id, observation, rule: { ...base.rule, message_count: 2 } });
  const message = { id: 'm', roomId: 'r', space: room, senderId: user.id, sequence: 3, content: 'Hello', mentions: ['worker'] };
  chatroom.countedMessage = () => message;
  d.queueMessage(message);
  const [item] = d.deliveriesFor('m');
  assert.deepEqual(item.match_sources[0].reasons, ['first_user', 'mention', 'all', 'message_count']);
  assert.deepEqual(d.roomObservation('worker', 'r').pending, { id: 'm', sequence: 3 });
  d.releaseSuspendedObservation('worker', 'r', ['other']);
  assert.equal(d.roomObservation('worker', 'r').pending.id, 'm');
  d.releaseSuspendedObservation('worker', 'r', ['m']);
  assert.equal(d.roomObservation('worker', 'r').pending, null);
  d.queueDueObservation(store.get(wakeupRecords, base.id));
  assert.equal(d.roomObservation('worker', 'r').pending.id, 'm');
  assert.equal(d.advanceObservationQuiet('worker', 'r', { id: 'm', sequence: 3 }), true);
  assert.equal(d.advanceObservationQuiet('worker', 'r', { id: 'stale', sequence: 2 }), false);
  assert.equal(d.roomObservation('worker', 'r').pending, null);
  assert.equal(d.roomObservation('worker', 'r').through.id, 'm');
  store.save('rooms', { id: 'r', members: ['user'] });
  assert.equal(d.roomObservation('worker', 'r'), null);
});

test('message fallback is reconstructed lazily and received rows stay available for inbox recovery', async t => {
  const { d, store, event } = fixture(t);
  const message = store.save('messages', { id: 'm', roomId: 'r', senderId: 'lead', content: 'Please check', space: room });
  const queued = d.enqueue('worker', { ...event, type: 'message', id: message.id, fallback_reason: 'missed',
    fallback_guidance: 'respond' }, [], []);
  const actual = d.resolveEvent(queued);
  assert.deepEqual([actual.text, actual.fallback_reason, actual.fallback_guidance], ['Please check', 'missed', 'respond']);
  d.enqueue('worker', { ...event, type: 'message', id: 'missing' }, [], []);
  let received;
  await d.flush({ receive: body => { received = body; return { accepted: true }; } });
  assert.deepEqual(received.event, actual);
  assert.equal(JSON.parse(d.receivedByBot.all('worker')[0].data).id, queued.id);
  assert.equal(d.messageDeliveries('missing')[0].status, 'cancelled');
  d.consume('worker', queued.id, { processed: true });
  assert.deepEqual(d.receivedByBot.all('worker'), []);
});

test('the last consumer removes transient events while settled recipients stay visible', async t => {
  const { d, store, event } = fixture(t);
  const alert = { ...event, type: 'task.alert' };
  const first = d.enqueue('worker', alert, [], []);
  const second = d.enqueue('lead', alert, [], []);
  await d.flush({ receive: () => ({ accepted: true }) });
  d.consume('worker', first.id, { processed: true });
  assert.ok(store.get('platform-events', 'e'));
  assert.deepEqual(d.messageDeliveries('e').map(item => item.status), ['processed', 'received']);
  d.consume('lead', second.id, { processed: true });
  assert.equal(store.get('platform-events', 'e'), undefined);
  assert.deepEqual(d.messageDeliveries('e').map(item => item.bot_id), ['worker', 'lead']);
});

test('time delivery rolls back event, run, queued work and schedule when enqueue fails', t => {
  const { d, store, set } = fixture(t, { onEnqueue: () => { throw Error('queue unavailable'); } });
  const rule = set();
  assert.throws(() => d.tickTime(), /queue unavailable/);
  assert.equal(store.get(wakeupRecords, rule.id).next_due, Date.parse(at));
  for (const kind of ['platform-events', wakeupRunRecords, deliveryRecords]) assert.deepEqual(store.list(kind), []);
});

test('a failed wait callback rolls back settlement, unlocks flush and reconciles on the next attempt', async t => {
  let fail = true;
  const trace = [];
  const { d, store, event } = fixture(t, {
    onWaitSettled(wait, state, position) {
      trace.push([state, position, store.inTransaction, !!store.get(waitRecords, wait.id)]);
      if (fail) throw Error('wait store unavailable');
    },
  });
  const wait = store.save(waitRecords, { id: 'w', bot_id: 'worker', latest_event_id: 'e', status: 'pending_delivery' });
  const receipt = { accepted: true, processed: true, waits: [{ id: 'w', state: 'processed' }] };
  const item = d.enqueue('worker', { ...event, type: 'call.receipt', status: 'completed', result_position: 'pos' }, [], [wait]);
  await assert.rejects(d.flush({ receive: () => receipt }), /wait store unavailable/);
  assert.equal(d.flushing, false);
  assert.equal(store.get(deliveryRecords, item.id).status, 'unknown');
  assert.equal(store.get(waitRecords, 'w').status, 'pending_delivery');
  fail = false;
  await d.flush({ inboxReceipt: () => receipt });
  assert.equal(store.get(waitRecords, 'w'), undefined);
  assert.deepEqual(trace, [['processed', 'pos', true, true], ['processed', 'pos', true, true]]);
  assert.equal(d.messageDeliveries('e')[0].status, 'processed');
});

test('terminal returns extend retry while a retained wait exists and settle only discarded waits', async t => {
  const { d, store, event, topics } = fixture(t);
  const waits = ['discard', 'keep'].map(id => store.save(waitRecords, {
    id, bot_id: 'worker', latest_event_id: 'e', status: 'pending_delivery',
  }));
  const item = d.enqueue('worker', { ...event, type: 'call.receipt', status: 'completed' }, [], waits);
  store.save(deliveryRecords, { id: item.id, retry_count: 7 });
  const retainReturnWait = wait => wait.id === 'keep';
  await d.flush({ receive: () => ({ accepted: false }), retainReturnWait });
  const extended = store.get(deliveryRecords, item.id);
  assert.equal(extended.status, 'pending');
  assert.equal(extended.retry_count, 8);
  assert.deepEqual(extended.wait_refs.map(w => w.id), ['keep']);
  assert.equal(store.get(waitRecords, 'discard'), undefined);
  assert.deepEqual(topics(), ['enqueue', 'settle']);
  await d.flush({ retainReturnWait: () => false });
  assert.equal(store.get(waitRecords, 'keep'), undefined);
  assert.equal(d.messageDeliveries('e')[0].status, 'cancelled');
});

test('room stop cancels owned waits before removing linked deliveries and leaves other rooms intact', t => {
  const { d, store, event, topics } = fixture(t);
  assert.equal(d.roomStopEpoch('r'), 0);
  assert.equal(d.bumpRoomStopEpoch('r'), 1);
  assert.equal(d.bumpRoomStopEpoch('r'), 2);
  store.save('platform-conversations', { id: 'c', space: room });
  store.save('platform-sessions', { id: 's', origin_room: room });
  const target = { kind: 'session', id: 's' };
  store.save(waitRecords, { id: 'wc', conversation_id: 'c', status: 'waiting' });
  store.save(waitRecords, { id: 'ws', target, status: 'received' });
  const other = { ...event, id: 'other', roomId: 'other', space: { ...room, id: 'other' } };
  d.enqueue('worker', other, [], []);
  d.enqueue('worker', { ...other, id: 'linked', target }, [], []);
  d.enqueue('worker', { ...event, id: 'own' }, [], []);
  assert.equal(d.purgeStoppedRoomDeliveries('r'), 4);
  assert.deepEqual(topics(), ['enqueue', 'enqueue', 'enqueue', 'settle', 'settle', 'delivery']);
  assert.equal(store.list(waitRecords).length, 0);
  assert.deepEqual(store.list(deliveryRecords).map(r => r.event_id), ['other']);
});

test('task cancellation scopes pending delivery cleanup and time rule pausing', t => {
  const { d, event, store, events, topics } = fixture(t);
  for (const [i, id] of ['a', 'b'].entries()) {
    d.set({ bot: worker, task_id: id, event_or_time: { kind: 'time', scope: room, at: new Date(Date.now() + i * 5000).toISOString() } }, { actor: user }, id);
    d.enqueue('worker', { ...event, id, parent_task_id: id }, [], []);
  }
  events.length = 0;
  assert.equal(d.purgeTaskDeliveries('r', ['a']), 1);
  assert.equal(d.pauseRoomTimeWakeups('r', { taskIds: ['a'], reason: 'cancelled' }).length, 1);
  assert.deepEqual(topics(), ['delivery', 'wakeup', 'room']);
  assert.equal(store.get(wakeupRecords, 'a').disabled_reason, 'cancelled');
  assert.deepEqual(d.listRoomTimeWakeups('r').map(w => w.id), ['b']);
  assert.equal(d.deliveriesFor('b').length, 1);
});

test('membership sync is scoped to group rooms and reactivation rebuilds observation state lazily', t => {
  const { d, store, chatroom } = fixture(t);
  store.save('rooms', { id: 'r', mode: 'group' });
  store.save('rooms', { id: 'dm', mode: 'direct', members: ['user', 'worker'] });
  d.syncObserverMemberships('worker');
  assert.deepEqual(d.roomMembers('r'), ['user', 'lead', 'worker']);
  assert.deepEqual(d.list({ actor: user }).map(w => [w.bot_id, w.rule.room]), [['worker', 'r']]);
  const base = d.ensureBase('worker', 'r');
  store.save(wakeupRecords, { id: base.id, enabled: false, observation: { generation: 'old' } });
  const starts = [];
  chatroom.observationStart = (...args) => {
    starts.push(args);
    return { first_user: true, through: { id: 'start', sequence: 12 } };
  };
  d.set({ id: base.id, bot: worker, revision: base.revision, enabled: true }, { actor: user }, 'restart');
  const state = d.roomObservation('worker', 'r');
  assert.deepEqual(starts, [['r', 'worker']]);
  assert.notEqual(state.generation, 'old');
  assert.equal(state.through.sequence, 12);
  assert.equal(d.resumeRoomChain('r').paused, false);
});

test('pause, archive and Bot removal preserve return waits and unaffected bot subscriptions', t => {
  const { d, event, store } = fixture(t);
  for (const bot of [lead, worker]) {
    d.ensureBase(bot.id, 'r');
    d.enqueue(bot.id, event, [], []);
  }
  d.enqueue('worker', { ...event, id: 'return' }, [], [{ id: 'wait' }]);
  assert.equal(d.purgePausedDeliveries('worker'), 0);
  store.save('platform-bots', { id: 'worker', enabled: false });
  assert.equal(d.purgePausedDeliveries('worker'), 1);
  assert.equal(d.purgeArchivedRoomDeliveries('r'), 1);
  d.removeAllForBot('worker');
  assert.deepEqual(d.list({ actor: user }).map(w => w.bot_id), ['lead']);
  assert.deepEqual(d.messageDeliveries('e').map(row => row.status), ['skipped_while_paused', 'skipped_while_paused']);
  assert.equal(d.deliveriesFor('return').length, 1);
});

test('a recovered terminal return reconciles its inbox and binds processed waits to the latest event only', async t => {
  const { d, event, store, topics, events } = fixture(t);
  const wait = store.save(waitRecords, { id: 'w', bot_id: 'worker', status: 'pending_delivery', latest_event_id: 'e' });
  const stale = store.save(waitRecords, { ...wait, id: 'stale', latest_event_id: 'newer' });
  const item = d.enqueue('worker', { ...event, type: 'call.receipt', status: 'completed' }, [], [wait, stale]);
  store.save(deliveryRecords, { id: item.id, status: 'dead_letter', dead_letter_at: at });
  d.resumeAwaitedReceipt(wait);
  assert.equal(store.get(deliveryRecords, item.id).status, 'unknown');
  await d.flush({
    inboxReceipt: () => ({ accepted: true, processed: false, waits: [
      { id: 'w', state: 'processed' }, { id: 'stale', state: 'processed' },
    ] }),
  });
  assert.deepEqual(topics(), ['enqueue', 'delivery', 'settle', 'delivery']);
  assert.equal(events[2][1].id, 'w');
  assert.equal(store.get(waitRecords, 'w'), undefined);
  assert.deepEqual(store.get(waitRecords, 'stale'), stale);
  d.consume('worker', item.id, { processed: true });
  assert.equal(d.messageDeliveries('e')[0].status, 'processed');
});

test('loss of access and non-retryable inbox failures drop work and finalize the matched run once', async t => {
  const { d, event, access, store } = fixture(t);
  d.set({ bot: worker, event_or_time: { kind: 'event', type: 'work.tool', room } }, { actor: user }, 'rule');
  for (const id of ['revoked', 'forbidden', 'refused']) d.queueEvent({ ...event, id });
  const sent = [];
  access.event = false;
  const runtime = {
    receive: ({ event }) => {
      sent.push(event.id);
      if (event.id === 'forbidden') throw Object.assign(Error('denied'), { status: 403, code: 'denied' });
      return { accepted: false, retryable: false, code: 'rejected' };
    },
  };
  for (const id of ['forbidden', 'refused']) {
    const [delivery] = d.deliveriesFor(id);
    store.save(deliveryRecords, { id: delivery.id, retry_at: Date.now() + 1 });
  }
  await d.flush(runtime);
  access.event = true;
  t.mock.timers.tick(1);
  await d.flush(runtime);
  assert.deepEqual(sent, ['forbidden', 'refused']);
  assert.equal(d.messageDeliveries('revoked')[0].status, 'access_revoked');
  assert.equal(d.messageDeliveries('refused')[0].status, 'rejected');
  assert.deepEqual(store.list(wakeupRunRecords).map(run => run.error), ['access_revoked', 'denied', 'rejected']);
});

test('receipt lookup and permission exceptions preserve retry state before a successful delivery', async t => {
  let readable = false;
  const { d, store, enqueue } = fixture(t, {
    canReadEvent: () => { if (!readable) throw Error('permission unavailable'); return true; },
  });
  const item = enqueue();
  const current = () => store.get(deliveryRecords, item.id);
  await d.flush({});
  assert.equal(current().code, 'read_check_failed');
  store.save(deliveryRecords, { id: item.id, status: 'unknown' });
  t.mock.timers.tick(1000);
  await d.flush({ inboxReceipt: () => { throw Error('busy'); } });
  assert.deepEqual([current().status, current().code, current().retry_count], ['unknown', 'inbox_receipt_unavailable', 2]);
  readable = true;
  t.mock.timers.tick(2000);
  await d.flush({ inboxReceipt: () => null, receive: () => ({ accepted: true, processed: true }) });
  assert.equal(current(), undefined);
});

test('settled history trims at the write boundary and pending batches remain limited to 512', async t => {
  const { d, event, store } = fixture(t);
  store.transaction(() => {
    for (let i = 0; i < 513; i++) d.enqueue('worker', { ...event, id: 'row' + i }, [], []);
  });
  const runtime = { receive: () => ({ accepted: true, processed: true }) };
  await d.flush(runtime);
  assert.deepEqual(d.messageDeliveries('row11'), []);
  assert.equal(d.messageDeliveries('row12')[0].status, 'processed');
  assert.equal(d.messageDeliveries('row512')[0].status, 'pending');
  await d.flush(runtime);
  assert.equal(d.messageDeliveries('row512')[0].status, 'processed');
});
