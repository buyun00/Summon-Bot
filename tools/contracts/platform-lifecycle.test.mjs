import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { keyOf } from '../../capabilities/platform/contract.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { SummonPlatform } from '../../capabilities/platform/platform.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function fixture(t) {
  const base = memory(t);
  const { store, emit, record } = base;
  const platform = new SummonPlatform({
    store, emit, models: {}, dataRoot: resolve('unused-host'), releaseRoot: resolve('unused-release'),
  });
  platform.nerves.start = () => {};
  const group = store.save('rooms', { ...room, members: [user.id, worker.id, lead.id], mode: 'group', revision: 1 });
  for (const bot of [worker, lead]) {
    store.save(botRecords, { ...bot, revision: 1, name: bot.id, enabled: true, control: { state: 'active' } });
  }
  const chat = { room: id => store.get('rooms', id), attachments: {} };
  const runtime = { closed: true };
  const exec = {};
  platform.attach({ room: chat, runtime, exec });
  const session = (id, fields = {}) => store.save(sessionRecords, {
    id, status: 'running', engine: 'exec', owner: worker, execution_actor: worker, ...fields,
  });
  platform.deliveries.enqueue = record('enqueue');
  platform.deliveries.queueEvent = record('queue');
  return { ...base, platform, chat, runtime, exec, session, group };
}

test('room stop fences new work synchronously, skips covered sessions and reconciles after runtime stop', async t => {
  const { platform, runtime, record, emit, events, topics, store, session, group } = fixture(t);
  const barrier = Promise.withResolvers();
  runtime.fastRead = { stopRoom: () => barrier.promise };
  runtime.stopRoom = record('runtime-stop');
  platform.tasks.cancelAllForRoomSync = record('cancel');
  platform.tasks.buildWorkState = () => ({ remaining: 0 });
  platform.cognitionResolver.revokeTokensForRoom = record('revoke');
  platform.deliveries.purgeStoppedRoomDeliveries = record('purge');
  platform.deliveries.resumeRoomChain = record('resume');
  platform.deliveries.pauseRoomTimeWakeups = () => assert.fail('wakeups should be left alone');
  platform.executions.forceStopStaleRoomSessions = record('reconcile');
  platform.executions.stop = ({ target, scope }, context, call, options) => {
    emit('stop', target, scope, context, options);
    if (target.id === 'bad') throw Object.assign(Error('busy'), { code: 'busy' });
    return { targets: [{ target: { kind: 'session', id: 'covered' } }] };
  };
  platform.calls.fail = (_, error) => emit('fail', error.code);
  store.save(conversationRecords, { id: 'thread', bot_id: worker.id, space: room });
  store.save(conversationRecords, { id: 'other', space: { ...room, id: 'elsewhere' } });
  session('covered', { origin_room: room });
  session('bad', { space: room });
  session('revoked', { space: room, authority_revoked: true });
  session('done', { space: room, status: 'completed' });
  const stop = platform.stopRoom(room.id, user, { pauseWakeups: false });
  assert.equal(platform.deliveries.roomStopEpoch(room.id), 1);
  assert.deepEqual(topics(), ['revoke', 'cancel', 'purge', 'resume', 'room', 'execution']);
  assert.deepEqual(events[1], ['cancel', room.id, user, { pauseWakeups: false }]);
  session('added', { origin_room: room });
  barrier.resolve();
  const result = await stop;
  assert.deepEqual(result.conversations.map(c => c.conversation_id), ['thread']);
  assert.deepEqual(result.sessions.map(s => s.session_id), ['added']);
  assert.deepEqual(result.paused_wakeups, []);
  assert.deepEqual(result.work_state, { remaining: 0 });
  const stops = events.filter(e => e[0] === 'stop');
  assert.deepEqual(stops.map(e => e[1].id), ['thread', 'bad', 'added']);
  for (const stop of stops) {
    assert.deepEqual(stop.slice(2), ['target_and_owned_calls', { actor: user }, { suppressReceipt: true, suppressWake: true }]);
  }
  assert.deepEqual(events.find(e => e[0] === 'fail'), ['fail', 'busy']);
  assert.deepEqual(events.slice(-5), [
    ['runtime-stop', room.id, group.members], ['purge', room.id], ['reconcile', room.id],
    ['room', { id: room.id }], ['execution', { room_id: room.id }],
  ]);
});

test('archiving stops the room before notifying webhook listeners, restoring does not stop it again', async t => {
  const { platform, chat, runtime, emit, record, events, group } = fixture(t);
  chat.archiveRoom = () => group;
  chat.restoreRoom = (id, revision, actor, options) => {
    assert.deepEqual([id, revision, actor, options], [room.id, 2, user, { publish: false }]);
    return group;
  };
  chat.publishRoom = saved => { emit('room', saved); return saved; };
  platform.deliveries.purgeArchivedRoomDeliveries = record('archive');
  platform.deliveries.pauseRoomTimeWakeups = record('pause');
  platform.tasks.cancelAllForRoomSync = record('cancel');
  platform.tasks.buildWorkState = () => ({});
  runtime.purgeArchivedRoom = record('cleanup');
  assert.equal(await platform.archiveRoom(room.id, 1), group);
  assert.deepEqual(events[0], ['archive', room.id]);
  assert.deepEqual(events.find(e => e[0] === 'pause'), ['pause', room.id, { reason: 'room_stopped_by_user' }]);
  assert.deepEqual(events.slice(-3), [
    ['cleanup', room.id, group.members], ['room', group], ['webhooks', { room_id: room.id, action: 'room_archived' }],
  ]);
  events.length = 0;
  assert.equal(await platform.restoreRoom(room.id, 2), group);
  assert.equal(events[0][0], 'field');
  assert.equal(events[0][1].action, 'post');
  assert.equal(events[0][1].domain, 'room.work');
  assert.deepEqual(events.slice(1), [['room', group], ['webhooks', { room_id: room.id, action: 'room_restored' }]]);
});

test('retry checks the room epoch, gate and mandate version before resuming the owning conversation', t => {
  const { platform, runtime, emit, events, session, store } = fixture(t);
  session('s', { conversation_id: 'thread', stop_epoch: 0, origin_room: room, task_id: 'work' });
  platform.deliveries.bumpRoomStopEpoch(room.id);
  const task = { title: 'Draft', gate: { locked: true, gate_id: 'g' }, mandate_id: 'm', mandate_version: 5 };
  const retry = () => platform.retryExecution({ target: { kind: 'session', id: 's' }, run_id: 'run' });
  platform.tasks.get = () => task;
  let allowed = false;
  platform.cognitionStore.checkMandateAuthority = (id, options) => {
    assert.deepEqual([id, options], ['m', { expectedVersion: 5 }]);
    return { allowed, code: 'mandate_expired', reason: 'expired' };
  };
  runtime.retrySuspended = (...args) => { emit('retry', ...args); return true; };
  assert.throws(retry, { code: 'stop_epoch_stale' });
  store.save(sessionRecords, { id: 's', stop_epoch: 1 });
  assert.throws(retry, { code: 'gate_locked' });
  task.gate.locked = false;
  assert.throws(retry, { code: 'mandate_expired' });
  assert.deepEqual(events, []);
  allowed = true;
  assert.equal(retry(), true);
  assert.deepEqual(events, [['retry', 'thread', 'run'], ['execution']]);
  runtime.retrySuspended = () => false;
  assert.throws(retry, { code: 'run_not_suspended' });
});

function pauseWorker({ platform, store, record }) {
  // Configure and view normally synchronize files. Keep the real stop settlement and call records.
  platform.manager.configure = (_, context, callId) => store.save(botRecords, {
    id: worker.id, enabled: false, control: {
      state: 'paused', stop_status: 'pending', stop_id: callId, requested_by: context.actor,
    },
  });
  platform.manager.view = bot => bot;
  platform.deliveries.purgePausedDeliveries = record('purge');
  return platform.executeTool('configure_bot', { bot: worker.id, enabled: false, revision: 1 }, { actor: user, call_id: 'pause' });
}

test('pausing a bot tracks the pending stop for shutdown and settles its control and call after failure', async t => {
  const f = fixture(t);
  const { platform, runtime, topics } = f;
  const stopped = Promise.withResolvers();
  const started = Promise.withResolvers();
  runtime.stopBot = id => { started.resolve(id); return stopped.promise; };
  const result = pauseWorker(f);
  assert.equal(await Promise.race([started.promise, result]), worker.id);
  assert.equal(platform.botStops.size, 1);
  assert.equal(platform.calls.get('pause').result.control.stop_status, 'pending');
  stopped.reject(Error('stop failed'));
  assert.equal((await result).result.control.stop_status, 'unknown');
  assert.equal(platform.calls.get('pause').result.control.stop_status, 'unknown');
  assert.equal(platform.botStops.size, 0);
  assert.deepEqual(topics(), ['bot', 'bot']);
});

test('one failed session stop is recorded without skipping later sessions or losing pause settlement', async t => {
  const f = fixture(t);
  const { platform, runtime, session, emit, events } = f;
  runtime.stopBot = () => ({ status: 'stopped' });
  session('first');
  session('second');
  let failedCall;
  platform.executions.stop = ({ target }, { actor }, call) => {
    emit('stop', target.id, actor);
    if (target.id === 'first') {
      failedCall = call.id;
      throw Object.assign(Error('failed'), { code: 'stop_failed' });
    }
    return { status: 'stopped' };
  };
  const { result } = await pauseWorker(f);
  assert.equal(result.control.stop_status, 'stopped');
  assert.equal(platform.calls.get(failedCall).status, 'failed');
  assert.deepEqual(events.slice(1), [
    ['stop', 'first', user], ['stop', 'second', user], ['purge', worker.id], ['bot'],
  ]);
  assert.equal(platform.botStops.size, 0);
});

test('removing a member strips explicit grants in that room before revoking dependent sessions', async t => {
  const { platform, store, session, chat, exec } = fixture(t);
  const scope = { kind: 'room_members' };
  const sharing = { readers: [lead, worker, scope], submitters: [worker], controllers: [lead] };
  session('shared', { space: room, sharing, workspace: { path: 'available' } });
  session('other', { space: { ...room, id: 'other' }, sharing });
  session('dependent', { origin_room: room, execution_actor: { kind: 'bot', id: 'missing' } });
  chat.configureRoom = (id, patch) => {
    assert.deepEqual(patch.remove_members, [worker.id]);
    return { id };
  };
  const observations = [];
  exec.stop = ({ session }) => {
    observations.push([session.id, store.get(sessionRecords, 'shared').sharing]);
    return { status: 'stopped' };
  };
  await platform.executeTool('configure_room', { room, revision: 1, remove_members: [worker] }, { actor: user, call_id: 'remove' });
  assert.deepEqual(observations, [['dependent', { readers: [lead, scope], submitters: [], controllers: [lead] }]]);
  assert.deepEqual(store.get(sessionRecords, 'other').sharing, sharing);
});

test('archive and delete release only unshared live sessions while restore realigns before wake', async t => {
  const { platform, runtime, store, session, emit, record, topics, events } = fixture(t);
  const manager = platform.manager;
  manager.archive = () => ({ control: { stop_id: 'arch' } });
  manager.restore = record('restore');
  manager.settleStop = record('settle');
  manager.view = bot => bot;
  manager.assertRemovable = () => ({ revision: 4 });
  manager.remove = (id, rev) => { emit('remove', id, rev); return { id }; };
  runtime.stopBot = record('stop-bot');
  runtime.alignBotOnEnable = record('align');
  runtime.disposeBot = record('dispose');
  runtime.wake = record('wake');
  platform.deliveries.purgePausedDeliveries = record('purge');
  platform.deliveries.removeBase = record('base');
  platform.deliveries.removeAllForBot = record('all');
  platform.executions.stop = ({ target }) => { emit('stop', target.id); return {}; };
  session('running');
  session('done', { status: 'completed' });
  session('shared', { sharing: { readers: [worker] }, space: room });
  session('revoked', { authority_revoked: true });
  session('other', { owner: lead, execution_actor: lead });
  await platform.archiveBot(worker.id, 1);
  assert.deepEqual(topics(), ['purge', 'base', 'stop-bot', 'stop', 'settle', 'bot', 'room']);
  assert.deepEqual(events[3], ['stop', 'running']);
  assert.deepEqual(events[4], ['settle', worker.id, 'arch', 'stopped']);
  assert.deepEqual(store.get('rooms', room.id).members, [user.id, lead.id]);
  assert.deepEqual(store.get(sessionRecords, 'shared').sharing.readers, []);
  events.length = 0;
  await platform.restoreBot(worker.id, 2);
  assert.deepEqual(topics(), ['restore', 'purge', 'align', 'bot', 'wake']);
  events.length = 0;
  assert.deepEqual(await platform.deleteBot(worker.id, 3), { id: worker.id });
  assert.deepEqual(topics(), ['stop-bot', 'stop', 'all', 'remove', 'dispose', 'bot', 'room']);
  assert.deepEqual(events[3], ['remove', worker.id, 4]);
});

test('revocation follows attachment and event dependencies and settles interrupted work before its receipt', async t => {
  const { platform, runtime, exec, store, chat, session, events, emit, record } = fixture(t);
  const attached = { kind: 'file', id: 'attached' };
  const pending = Promise.withResolvers();
  store.save(botRecords, { id: lead.id, enabled: false });
  session('pi', {
    engine: 'pi', execution_actor: lead, owner_conversation_id: 'chat', resource_refs: [attached], latest_call_id: 'initial',
  });
  session('native', { execution_actor: lead, resource_refs: [{ kind: 'event', id: 'e' }] });
  session('transient', { project_room: room });
  session('other', { origin_room: room, sharing: { readers: [lead] } });
  store.save('platform-calls', { id: 'initial', status: 'submitted' });
  store.save('platform-events', { id: 'e', target: { kind: 'conversation', id: 'thread' } });
  store.save(conversationRecords, { id: 'thread', space: room });
  platform.files.get = () => null;
  chat.attachmentRooms = id => id === attached.id ? [room] : [];
  platform.cognitionResolver.revokeSessionQueryTokens = record('tokens');
  runtime.pi = { stop: ({ session }) => { emit('pi', session.id); return pending.promise; } };
  exec.stop = () => { throw Error('unavailable'); };
  platform.executions.receipt = (...args) => {
    const id = store.get(sessionRecords, 'pi').revocation_call_id;
    emit('receipt', platform.calls.get(id).status, ...args);
  };
  const revoked = platform.revokeSessions(room);
  const current = id => store.get(sessionRecords, id);
  assert.equal(current('pi').revocation_stop, 'pending');
  assert.equal(platform.calls.get(current('pi').revocation_call_id).status, 'submitted');
  assert.deepEqual(events.find(e => e[0] === 'tokens'), ['tokens', 'pi']);
  assert.deepEqual(events.find(e => e[0] === 'pi'), ['pi', 'pi']);
  const queued = events.find(e => e[0] === 'queue')[1];
  assert.equal(queued.type, 'execution.revoked');
  assert.deepEqual(queued.ref, { kind: 'conversation', id: 'chat' });
  assert.equal(events.find(e => e[0] === 'enqueue')[2], queued);
  pending.resolve({ status: 'stopped', partial_snapshot: 'partial' });
  await revoked;
  assert.deepEqual(events.find(e => e[0] === 'receipt'), ['receipt', 'completed', 'pi', 'initial', {
    status: 'stopped', position: keyOf('revoke_stop', current('pi').revocation_call_id),
    safe_to_disconnect: true, output: { text: 'partial' },
  }]);
  assert.equal(current('native').revocation_stop, 'unknown');
  assert.equal(current('transient').authority_revoked, undefined);
  assert.equal(current('other').authority_revoked, undefined);
  assert.deepEqual(events.find(e => e[0] === 'execution.authority_unavailable'), [
    'execution.authority_unavailable', { session_id: 'transient' },
  ]);
});

test('bot-specific revocation matches only its own model and workspace bindings, including resource references', async t => {
  const { platform, store, session } = fixture(t);
  store.save(botRecords, { id: worker.id, enabled: false });
  store.save(botRecords, { id: lead.id, enabled: false });
  const model = { connection_id: 'm' };
  const workspace = { kind: 'workspace', id: 'w' };
  session('bound', { status: 'completed', model_binding: model });
  session('workspace', { status: 'completed', workspace_ref: workspace });
  session('resource', { status: 'completed', resource_refs: [workspace] });
  session('other', { status: 'completed', model, execution_actor: lead });
  session('unrelated', { status: 'completed', model: { connection_id: 'elsewhere' } });
  const revoked = () => store.list(sessionRecords).filter(s => s.authority_revoked).map(s => s.id).sort();
  await platform.revokeSessions({ ...worker, model_ids: ['m'], workspace_ids: ['w'] });
  assert.deepEqual(revoked(), ['bound', 'resource', 'workspace']);
  await platform.revokeSessions({ kind: 'model', id: 'm' });
  assert.deepEqual(revoked(), ['bound', 'other', 'resource', 'workspace']);
  assert.deepEqual(store.list('platform-calls'), []);
});

test('session alerts prefer a live task, then notify the owner privately with bounded detail', t => {
  const { platform, session, store, events, topics } = fixture(t);
  session('s', { origin_room: room });
  const task = { id: 'task', status: 'running' };
  platform.tasks.findBySession = () => task;
  platform.tasks.deliverTaskAlert = (...args) => args;
  const alert = { summary: '  work    stalled ', recent_steps: ['a', 'b', 'c', 'd', 'e'] };
  assert.deepEqual(platform.deliverSessionAlert('s', alert), [task.id, alert, { sessionId: 's' }]);
  assert.deepEqual(events, []);
  task.status = 'completed';
  const saved = platform.deliverSessionAlert('s', alert);
  assert.equal(saved.summary, 'work stalled');
  assert.deepEqual(saved.recent_steps, ['b', 'c', 'd', 'e']);
  assert.deepEqual(topics(), ['enqueue', 'execution']);
  const [, botId, event] = events[0];
  assert.equal(botId, worker.id);
  assert.deepEqual(event.space, room);
  assert.deepEqual(store.get('platform-events', event.id).alert, saved);
  store.save('rooms', { id: room.id, archivedAt: at });
  platform.deliverSessionAlert('s', alert);
  assert.deepEqual(events[2][2].space, worker);
  assert.equal(events[2][2].roomId, undefined);
  store.save(sessionRecords, { id: 's', authority_revoked: true });
  assert.equal(platform.deliverSessionAlert('s', alert), null);
  assert.equal(events.length, 4);
});

test('failed host handoff leaves no deduplication mark and retries reuse a direct room with readable references', t => {
  const { platform, store, chat, session, events } = fixture(t);
  const input = { session: session('s', { origin_room: room }), reason: 'origin_room_deleted',
    status: 'completed', callId: 'c', receipt: { kind: 'event', id: 'private' } };
  store.save(botRecords, { id: worker.id, archivedAt: at });
  store.save(botRecords, { id: lead.id, built_in_role: { id: 'eggbot' } });
  store.save('platform-calls', { id: 'c', status: 'completed' });
  chat.createRoom = options => store.save('rooms', { ...options, id: 'direct' });
  chat.send = () => { throw Error('try later'); };
  assert.equal(platform.deliverResultToHost(input), null);
  assert.equal(store.get(sessionRecords, 's').host_fallback_delivered_at, undefined);
  assert.deepEqual(events, []);
  const sent = { message: { id: 'reply' } };
  const sends = [];
  chat.send = (...args) => { sends.push(args); return sent; };
  assert.equal(platform.deliverResultToHost(input), sent);
  assert.equal(platform.deliverResultToHost(input), null);
  assert.equal(sends.length, 1);
  const [[id, payload, sender, options]] = sends;
  assert.deepEqual([id, sender, options], ['direct', lead.id, { callId: keyOf('host_fallback', 's', 'c') }]);
  assert.deepEqual(payload.references, [{ kind: 'session', id: 's' }, { kind: 'call', id: 'c' }]);
  assert.equal(store.get(sessionRecords, 's').host_fallback_message_id, 'reply');
  assert.deepEqual(events, [['execution']]);
});

test('unanswered fallback rechecks the current runtime, eligible lead and persistent deduplication', t => {
  const { platform, chat, session, store, events, topics } = fixture(t);
  store.save('rooms', { id: room.id, lead_bot_id: lead.id });
  const message = { id: 'm', roomId: room.id, senderId: user.id, createdAt: at };
  chat.latestMessage = { get: () => ({ data: JSON.stringify(message) }) };
  chat.projectMessage = row => JSON.parse(row.data);
  chat.repliesTo = () => [];
  chat.messageEventFor = msg => ({ ...msg, type: 'message' });
  platform.models.resolveForBot = bot => ({ connection_id: bot.id });
  const available = () => ({ connections: [{ id: worker.id }, { id: lead.id }] });
  platform.models.catalog = available;
  const check = () => platform.checkUnansweredFallbacks();
  const runtime = { closed: true, messageActivity: () => ({ inFlight: true }) };
  platform.attach({ room: chat, runtime, exec: {} });
  check();
  runtime.messageActivity = () => ({ inFlight: false });
  platform.draining = true;
  check();
  platform.draining = false;
  session('s', { origin_room: room, origin_message_id: 'm' });
  check();
  store.save(sessionRecords, { id: 's', status: 'completed' });
  platform.models.catalog = () => ({ connections: [] });
  check();
  assert.deepEqual(events, []);
  platform.models.catalog = available;
  check();
  check();
  assert.deepEqual(topics(), ['enqueue', 'room']);
  assert.equal(events[0][1], lead.id);
  assert.equal(events[0][2].fallback_reason, 'unanswered_by_team');
  assert.equal(store.get('unanswered-fallbacks', 'm').bot_id, lead.id);
});
