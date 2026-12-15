import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatroomService, messageEvent } from '../../capabilities/chatroom/service.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function fixture(t) {
  const base = memory(t);
  const { store, record, events } = base;
  for (const b of [lead, worker]) store.save('platform-bots', { ...b, name: b.id.toUpperCase() });
  const manager = {
    get: id => store.get('platform-bots', id), deletedName: () => null,
    ensureSummonLead: () => manager.get('lead'), eggBot: () => null,
  };
  const attachments = {
    resolve: (refs, resolve) => refs.map(ref => resolve(ref, attachments.find(ref.id))),
    find: id => store.get('attachments', id), project: item => item, get: id => attachments.find(id),
  };
  const platform = {
    ensureRoomBase: record('ensure'), removeRoomBase: record('remove'), canReadSpace: () => true,
    bindRoomWorkspace: name => ({ name }), recordRoomMessageActivity: record('activity'), queueMessage: record('queue'),
    messageDeliveries: () => [], assertShareable: () => ({ name: 'image.jpg', size: 10, revision: 0 }),
    files: { get: () => null },
  };
  const service = new ChatroomService({ store, manager, attachments, platform, emit: base.emit,
    redact: { detectSecret: value => value === 'blocked' ? { label: 'example' } : null, string: value => value.replace('sensitive', 'safe') } });
  service.currentUserName = () => 'Ada';
  const create = (input = {}, id = 'r') => service.createRoom({ mode: 'group', title: 'Team', members: [worker], skip_welcome: true, ...input }, user, { id });
  const open = () => { create(); events.length = 0; };
  const send = (input, actor = user, options = {}) => service.send('r', input, actor, options);
  return { ...base, service, platform, create, open, send };
}

const prompt = { kind: 'confirm', questions: [{ label: 'Continue?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] };

test('creation chooses direct or group members and announces the room before its opening message', t => {
  const { service, create, events, topics } = fixture(t);
  const direct = service.createRoom({ members: [worker] }, user, { id: 'dm' });
  assert.equal(direct.mode, 'direct');
  assert.deepEqual(direct.members, ['user', 'worker']);
  events.length = 0;
  const group = create({ opening_message: JSON.stringify({ text: 'hello', mentions: ['worker', 'worker'] }), origin_room: 'dm' });
  assert.deepEqual(group.members, ['user', 'lead', 'worker']);
  assert.equal(group.lead_bot_id, 'lead');
  assert.equal(group.origin_room.id, 'dm');
  assert.deepEqual(group.lastMessage.mentions, ['worker']);
  assert.deepEqual(topics(), ['ensure', 'ensure', 'activity', 'queue', 'room', 'message']);
  assert.throws(() => create({ title: ' team ' }, 'dup'), /同名|已存在/);
  const welcome = create({ title: 'Second', skip_welcome: false, workspace: 'Project' }, 'other');
  assert.match(welcome.lastMessage.content, /Project/);
  assert.equal(welcome.lastMessage.senderId, 'lead');
});

test('failed opening and failed delivery roll back SQLite changes before publishing new messages', t => {
  const { open, create, send, platform, store, topics } = fixture(t);
  assert.throws(() => create({ opening_message: { text: 'hello', mentions: ['absent'] } }), /新群成员/);
  assert.equal(store.get('rooms', 'r'), undefined);
  open();
  platform.queueMessage = msg => {
    assert.ok(store.inTransaction);
    assert.ok(store.get('messages', msg.id));
    throw new Error('outbox failed');
  };
  assert.throws(() => send({ text: 'test' }), /outbox failed/);
  assert.deepEqual(store.list('messages'), []);
  assert.deepEqual(topics(), ['activity']);
});

test('configuration checks revision and membership and archived rooms reject writes until restored', t => {
  const { open, service, send, events } = fixture(t);
  open();
  const updated = service.configureRoom('r', { title: 'New', remove_members: ['worker'], revision: 1 }, user);
  assert.deepEqual(events[0], ['remove', 'worker', 'r']);
  assert.deepEqual(updated.members, ['user', 'lead']);
  assert.throws(() => service.configureRoom('r', { revision: 1 }, user), { status: 409 });
  assert.throws(() => service.read({ ref: room }, worker), { status: 403 });
  assert.equal(service.archiveRoom('r', 2, user).archived_at, at);
  assert.throws(() => send({ text: 'a' }), /归档/);
  assert.equal(service.restoreRoom('r', 3, user).revision, 4);
  assert.equal(send({ text: 'a' }).message.senderName, 'Ada');
});

test('duplicate sends return the existing receipt without queueing and stale bot sends expose only new context', t => {
  const { open, send, service, topics, store } = fixture(t);
  open();
  const first = send({ text: 'hello', clientId: 'client' }, user, { eventId: 'e' });
  assert.deepEqual(send({ text: 'ignored', clientId: 'client' }), first);
  assert.deepEqual(service.receipt(room, 'client', user), first);
  assert.deepEqual(send({ text: 'ignored' }, user, { eventId: 'e' }), first);
  assert.throws(() => send({ text: 'clash' }, worker, { eventId: 'e' }), { status: 409 });
  assert.deepEqual(topics(), ['activity', 'queue', 'message', 'room']);
  const stale = send({ text: 'reply' }, worker, { expectedSequence: 0 });
  assert.equal(stale.status, 'room_sequence_changed');
  assert.deepEqual(stale.new_messages.map(m => m.id), ['e']);
  assert.equal(store.list('messages').length, 1);
  const next = send({ text: 'sensitive', reply_to: 'e', details: ' sensitive ' }, worker, { callId: 'c' });
  assert.equal(next.message.content, 'safe');
  assert.equal(next.message.details, 'safe');
  assert.equal(messageEvent(next.message).origin_message_id, 'e');
  const again = send({ text: 'next' }, worker, { expectedSequence: first.message.sequence, ownRunCallIds: new Set(['c']) });
  assert.equal(again.message.content, 'next');
});

test('prompt replacement and answers close older messages, notify the author and preserve event order', t => {
  const { open, send, service, events, topics } = fixture(t);
  open();
  const first = send({ text: 'one', prompt }, lead).message;
  events.length = 0;
  const next = send({ text: 'two', prompt }, lead).message;
  assert.deepEqual(topics(), ['activity', 'queue', 'message', 'message', 'room']);
  assert.equal(events[2][1].id, first.id);
  assert.equal(events[2][1].promptAnswer.closed, true);
  assert.equal(service.hasUnansweredMessagePrompt('r'), true);
  const answer = ids => ({ prompt_response: { prompt_message_id: next.id, answers: [{ question_id: 'q1', selected_ids: ids }] } });
  assert.throws(() => send(answer(['yes', 'no'])), /单选/);
  assert.throws(() => send(answer(['bad'])), /无效选项/);
  events.length = 0;
  const response = send(answer(['yes', 'yes'])).message;
  assert.deepEqual(response.mentions, ['lead']);
  assert.equal(response.replyTo, next.id);
  assert.deepEqual(response.promptResponse.answers[0].selected_labels, ['Yes']);
  assert.equal(service.getMessage(next.id).promptAnswer.messageId, response.id);
  assert.equal(service.hasUnansweredMessagePrompt('r'), false);
  assert.deepEqual(topics(), ['activity', 'queue', 'message', 'message', 'room']);
  assert.deepEqual(events.slice(2, 4).map(([, e]) => e.id), [next.id, response.id]);
});

test('plain text detection rejects unsafe input while secret fields only store a redacted receipt', t => {
  const { open, send, store } = fixture(t);
  open();
  assert.throws(() => send({ text: 'blocked' }), { code: 'plaintext_secret_blocked' });
  const { message } = send({ text: 'configure', prompt: { kind: 'secret', secret_target: { kind: 'env' },
    questions: [{ id: 'one', label: 'Password', mode: 'text', default_value: 'discard-me' }] } }, worker);
  assert.equal(message.prompt.questions[0].mode, 'secret');
  const answer = send({ prompt_response: { prompt_message_id: message.id,
    answers: [{ question_id: 'one', custom_text: 'discard-me' }], secret_delivery: { configured_keys: [' EXAMPLE ', ''] } } }).message;
  assert.ok(answer.promptResponse.answers[0].redacted);
  assert.deepEqual(answer.promptResponse.secret_delivery.configured_keys, ['EXAMPLE']);
  assert.ok(!JSON.stringify(store.list('messages')).includes('discard-me'));
});

test('history hides internal detail from users, paginates and only acknowledges each bot once', t => {
  const { open, send, service, topics, events } = fixture(t);
  open();
  const first = send({ text: 'a' }).message;
  events.length = 0;
  const hidden = send({ details: 'context' }, worker).message;
  assert.equal(hidden.internalOnly, true);
  assert.deepEqual(topics(), ['activity', 'queue']);
  const last = send({ text: 'b' }, worker).message;
  const page = service.read({ ref: room, limit: 1 }, user);
  assert.equal(page.cursor, last.id);
  assert.deepEqual(service.read({ ref: room, cursor: page.cursor }, user).messages.map(m => m.id), [first.id]);
  assert.deepEqual(service.read({ ref: room }, lead).messages.map(m => m.id), [first.id, hidden.id, last.id]);
  assert.equal(service.ackMessage('r', first.id, 'lead').acks.length, 1);
  assert.equal(service.ackMessage('r', first.id, 'lead'), null);
  assert.equal(service.ackMessage('r', last.id, 'lead'), null);
});

test('system cards trim summaries, bound result revisions and keep message identity when updated', t => {
  const { open, send, service, store, topics } = fixture(t);
  open();
  const card = { kind: 'relay', title: ' Notice ', status: 'bad', delivery_meta: { result_id: 'x', result_revision: -1 },
    items: [{ summary: ' item ' }, { summary: ' ' }] };
  const message = send({ card }, 'system', { skipDelivery: true, excludeFromContext: true }).message;
  assert.deepEqual(topics(), ['message']);
  assert.equal(message.senderName, 'Notice');
  assert.equal(message.card.status, 'open');
  assert.deepEqual(message.card.items, [{ summary: 'item' }]);
  assert.deepEqual(store.get('messages', message.id).delivery_meta, { result_id: 'x', result_revision: 1 });
  assert.equal(service.updateMessageCard(message.id, { status: 'acked' }).id, message.id);
  assert.equal(service.getMessage(message.id).card.status, 'acked');
});
