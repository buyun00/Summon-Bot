import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { BotRuntime } from '../../bot/src/runtime/bot.mjs';
import { Inbox } from '../../bot/src/storage/inbox.mjs';
import { BotStore } from '../../bot/src/storage/store.mjs';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { ChatroomService } from '../../capabilities/chatroom/service.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { SummonPlatform } from '../../capabilities/platform/platform.mjs';
import { memory, room, user, worker } from './platform-fixture.mjs';

// Drive the four production boundaries together. Only host I/O, watchers and model scheduling
// are disabled. Platform records and the bot inbox use separate in-memory SQLite connections.
function setup(t) {
  const { store, emit, record, events } = memory(t);
  const attachments = { resolve: () => [] };
  const dataRoot = resolve('unused-host-path');
  const platform = new SummonPlatform({
    store, emit, attachments, dataRoot, releaseRoot: resolve('unused-release-path'), models: {},
  });
  platform.nerves.start = () => {};
  const chat = new ChatroomService({ store, manager: platform.manager, emit, platform, attachments });
  chat.currentUserName = () => 'Ada';
  const runtime = new BotRuntime({ platform, emit, dataRoot, model: {}, clean: value => value });
  runtime.wake = record('wake');
  const botStore = new BotStore(':memory:');
  t.after(async () => {
    await setImmediate();
    botStore.close();
  });
  const inbox = new Inbox(botStore, worker.id, {
    resolvePlatformEvent(id) {
      const message = chat.getMessage(id);
      return message ? chat.messageEventFor(message) : store.get('platform-events', id);
    },
  });
  runtime.inboxes.set(worker.id, inbox);
  platform.attach({ room: chat, runtime, exec: {} });
  store.save(botRecords, { ...worker, name: 'Worker', enabled: true, control: { control_version: 1 } });
  store.save('rooms', { ...room, name: 'Planning', mode: 'group', revision: 1, members: [user.id, worker.id] });
  platform.ensureRoomBase(worker.id, room.id);
  const send = (callId, text) => platform.executeTool('send', { to: 'room:Planning', text }, { actor: user, call_id: callId });
  return { store, platform, chat, runtime, inbox, send, events };
}

test('sending and replaying a user message delivers a single observation to the real bot inbox', async t => {
  const { platform, chat, runtime, inbox, send, events } = setup(t);
  const { result: { message } } = await send('first', 'hello');
  assert.equal(message.roomId, room.id);
  assert.equal(chat.getMessage(message.id).content, 'hello');
  assert.equal(platform.currentRoomActivitySeq(room.id), 1);
  assert.deepEqual(platform.messageDeliveries(message.id).map(d => d.status), ['pending']);
  await platform.deliveries.flush(runtime);
  const [delivery] = platform.eventDeliveries(message.id);
  assert.equal(delivery.status, 'received');
  assert.equal(delivery.bot_id, worker.id);
  assert.deepEqual(delivery.runs, []);
  assert.equal((await runtime.inboxReceipt(worker.id, delivery.id)).accepted, true);
  assert.equal((await send('first', 'hello')).result.message.id, message.id);
  await setImmediate();
  assert.deepEqual(inbox.pending().map(item => item.event.id), [message.id]);
  assert.equal(events.filter(([name]) => name === 'wake').length, 1);
  assert.equal(platform.currentRoomActivitySeq(room.id), 1);
});

for (const specialist of [false, true]) {
  test('Focus promotion preserves history and wakes the lead only without specialists (specialist=' + specialist + ')', async t => {
    const { store, platform, chat, send } = setup(t);
    const workspace = { id: 'ws-room-' + room.id };
    platform.projects.ensureRoomWorkspace = () => workspace;
    platform.projects.roomWorkspaces = () => ({ roomWorkspace: workspace, attachedWorkspaces: [] });
    store.save(botRecords, { id: worker.id, built_in_role: { id: 'group-lead' } });
    store.save('rooms', { id: room.id, room_lifecycle: 'focus', lead_bot_id: worker.id });
    const { result: { message } } = await send('before', 'plan');
    const wakes = [];
    platform.nerves.triggerFieldActivate = (...args) => wakes.push(args);
    platform.attentionSurface.recordRoomEvidence = id => ({ room_id: id });
    if (specialist) store.save(botRecords, { id: 'editor', name: 'Editor', enabled: true });
    const previous = store.get('rooms', room.id);
    const promoted = platform.lifecycle.promoteRoom(room.id, previous.revision, user, {
      title: 'Project', add_members: specialist ? ['editor'] : [], deferEmit: true,
    });
    assert.equal(wakes.length, 0);
    assert.equal(promoted.room.id, room.id);
    assert.equal(promoted.room.room_lifecycle, 'project');
    assert.equal(promoted.room.members.includes('editor'), specialist);
    assert.equal(chat.getMessage(message.id).roomId, room.id);
    promoted.emitEvents();
    assert.equal(wakes.length, specialist ? 0 : 1);
    if (!specialist) {
      const [[botId, evidence, trigger]] = wakes;
      assert.deepEqual([botId, evidence.room_id, trigger.triggerType, trigger.extraEventFields.promoted_revision],
        [worker.id, room.id, 'room_promoted', promoted.room.revision]);
    }
  });
}

test('loss of direct room access between enqueue and flush leaves the inbox empty', async t => {
  const { store, platform, runtime, inbox, send, events } = setup(t);
  store.save('rooms', { id: room.id, mode: 'direct' });
  const { result: { message } } = await send('private', 'question');
  assert.equal(platform.messageDeliveries(message.id).length, 1);
  store.save('rooms', { id: room.id, members: [user.id] });
  await platform.deliveries.flush(runtime);
  await setImmediate();
  assert.deepEqual(inbox.pending(), []);
  assert.equal(events.some(([name]) => name === 'wake'), false);
  assert.equal(platform.messageDeliveries(message.id).some(d => d.status === 'received'), false);
});

test('room storage failure rolls back the message and outbox and marks the tool call failed', async t => {
  const { store, platform, inbox, send } = setup(t);
  const original = platform.queueMessage.bind(platform);
  platform.queueMessage = event => {
    original(event);
    throw Object.assign(new Error('write interrupted'), { code: 'test_interruption' });
  };
  await assert.rejects(send('broken', 'try'), { code: 'test_interruption', call_id: 'broken' });
  assert.equal(platform.calls.get('broken').status, 'failed');
  assert.equal(store.list('messages').length, 0);
  assert.equal(store.list('platform-deliveries').length, 0);
  await setImmediate();
  assert.deepEqual(inbox.pending(), []);
});

// The engine can finish between the lead's first turn and its public reply. A gateway
// tick during that interval must not replace the original delivery with a fallback.
async function dispatchLookup(t) {
  const setupResult = setup(t);
  const { store, platform, runtime, inbox, send } = setupResult;
  platform.models.resolveForBot = () => ({ connection_id: 'local' });
  platform.models.catalog = () => ({ connections: [{ id: 'local' }] });
  const { result: { message } } = await send('question', 'lookup');
  await platform.deliveries.flush(runtime);
  const conversation = inbox.putConversation({ id: 'main', kind: 'room', space: room });
  store.save(conversationRecords, conversation);
  const run = inbox.createRun(conversation, inbox.pending(), { state: 'running' });
  inbox.recordInjection(run.id, [message.id]);
  const origin = { conversation_id: conversation.id, run_id: run.id, control_version: run.control_version, event_ids: [message.id] };
  const target = { kind: 'session', id: 'work' };
  store.save(sessionRecords, { ...target, engine: 'codex', execution_actor: worker, origin_room: room,
    space: room, origin_message_id: message.id, status: 'running', control: { state: 'active' } });
  platform.calls.begin('open_session', { actor: worker, call_id: 'dispatch', origin });
  platform.calls.bind('dispatch', { target, status: 'submitted' });
  inbox.complete(run.id, 'waiting', [message.id]);
  runtime.ledger.consumeDeliveries(inbox, [message.id]);
  assert.deepEqual(platform.messageDeliveries(message.id).map(d => d.status), ['processed']);
  return { ...setupResult, message, conversation, run, origin, target };
}

for (const [status, restart] of [['completed', true], ['failed', false]]) {
  test(`a ${status} session does not reopen the user's delivery while the lead ${restart ? 'recovers' : 'replies'}`, async t => {
    const { store, platform, runtime, inbox, send, message, conversation, run, origin, target } = await dispatchLookup(t);
    store.save(sessionRecords, { id: target.id, status });
    const event = platform.calls.recordReceipt('dispatch', { status, position: 'terminal' }, target);
    await platform.deliveries.flush(runtime);
    assert.ok(inbox.pending().some(route => route.event_id === event.id && route.run_id === run.id));
    inbox.recordInjection(run.id, [event.id]);
    inbox.putRun({ id: run.id, state: restart ? 'interrupted' : 'running' });
    if (restart) runtime.ledger.reconcileDeliveries(inbox);
    else assert.equal((await send('question', 'lookup')).result.message.id, message.id);
    platform.checkUnansweredFallbacks();
    await platform.deliveries.flush(runtime);
    inbox.putRun({ id: run.id, state: 'running' });
    await platform.executeTool('send', { to: 'room:Planning', text: status }, {
      actor: worker, call_id: 'reply', origin: { ...origin, event_ids: [event.id] },
    });
    inbox.complete(run.id, 'completed', [event.id]);
    runtime.ledger.consumeDeliveries(inbox, [event.id]);
    inbox.cleanupTerminalRun(conversation.id, run.id);
    runtime.ledger.reconcileDeliveries(inbox);
    await setImmediate();
    assert.equal(store.list('messages').length, 2);
    const [delivery] = platform.eventDeliveries(message.id);
    assert.equal(delivery.runs[0].state, 'completed');
    assert.equal(delivery.status, 'processed', JSON.stringify(delivery.match_sources));
    const call = await platform.read({ ref: { kind: 'call', id: 'dispatch' } }, { actor: user });
    assert.deepEqual(call.wait_refs.map(wait => wait.status), ['processed']);
    assert.equal(store.get('unanswered-fallbacks', message.id), undefined);
    assert.deepEqual(inbox.pending(), []);
  });
}

test('a silent run defers fallback only while it is active, then schedules it once', async t => {
  const { store, platform, runtime, inbox, message, run, target } = await dispatchLookup(t);
  store.save(sessionRecords, { id: target.id, status: 'completed' });
  for (const state of ['waiting', 'running', 'interrupted', 'retry']) {
    inbox.putRun({ id: run.id, state });
    assert.equal(runtime.messageActivity(room.id, message.id).inFlight, true, state);
    platform.checkUnansweredFallbacks();
    assert.equal(store.get('unanswered-fallbacks', message.id), undefined);
  }
  inbox.putRun({ id: run.id, state: 'completed' });
  platform.checkUnansweredFallbacks();
  platform.checkUnansweredFallbacks();
  await platform.deliveries.flush(runtime);
  assert.equal(store.get('unanswered-fallbacks', message.id).bot_id, worker.id);
  assert.deepEqual(inbox.pending().map(r => r.event.fallback_reason), ['unanswered_by_team']);
});

async function reopenForFallback(t) {
  const lookup = await dispatchLookup(t);
  const { store, platform, runtime, inbox, message, run, target } = lookup;
  store.save(sessionRecords, { id: target.id, status: 'failed' });
  inbox.putRun({ id: run.id, state: 'suspended' });
  platform.checkUnansweredFallbacks();
  await platform.deliveries.flush(runtime);
  assert.deepEqual(inbox.pending().map(route => route.event_id), [message.id]);
  return lookup;
}

test('finishing the former owner cannot acknowledge a reopened fallback', async t => {
  const { inbox, run, conversation, message } = await reopenForFallback(t);
  inbox.complete(run.id, 'completed', []);
  inbox.cleanupTerminalRun(conversation.id, run.id);
  assert.deepEqual(inbox.pending().map(route => [route.event_id, route.run_id]), [[message.id, null]]);
});

test('terminal cleanup preserves a new owner’s receipt until the platform consumes it', async t => {
  const { inbox, platform, runtime, run, conversation, message } = await reopenForFallback(t);
  const next = inbox.createRun(conversation, inbox.pending());
  inbox.recordInjection(next.id, [message.id]);
  inbox.complete(next.id, 'completed', [message.id]);
  inbox.putRun({ id: run.id, state: 'cancelled' });
  inbox.cleanupTerminalRun(conversation.id, run.id);
  runtime.ledger.consumeDeliveries(inbox, [message.id]);
  const [delivery] = platform.eventDeliveries(message.id);
  assert.equal(delivery.match_sources[0].kind, 'unanswered_fallback');
  assert.equal(delivery.status, 'processed');
});
