import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { BotRuntime } from '../../bot/src/runtime/bot.mjs';
import { Inbox } from '../../bot/src/storage/inbox.mjs';
import { BotStore } from '../../bot/src/storage/store.mjs';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { ChatroomService } from '../../capabilities/chatroom/service.mjs';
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
