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
    bindAttachedWorkspaces: ids => ids.map(id => ({ kind: 'workspace', id, name: id })),
    ensureRoomWorkspace: room => ({ id: 'ws-room-' + room.id }),
    roomWorkspaces: room => ({ roomWorkspace: platform.ensureRoomWorkspace(room), attachedWorkspaces: room.attached_workspaces || [] }),
    recordRoomMessageActivity: record('activity'), queueMessage: record('queue'),
    messageDeliveries: () => [], assertShareable: () => ({ name: 'image.jpg', size: 10, revision: 0 }),
    files: { get: () => null },
  };
  const service = new ChatroomService({ store, manager, attachments, platform, emit: base.emit,
    redact: { detectSecret: value => value === 'blocked' ? { label: 'example' } : null, string: value => value.replace('sensitive', 'safe') } });
  service.currentUserName = () => 'Ada';
  const create = (input = {}, id = 'r') => service.createRoom({ mode: 'group', title: 'Team', members: [worker], skip_welcome: true, ...input }, user, { id });
  const open = () => { create(); events.length = 0; };
  const send = (input, actor = user, options = {}) => service.send('r', input, actor, options);
  return { ...base, service, manager, platform, create, open, send };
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
  const welcome = create({ title: 'Second', skip_welcome: false, attached_workspaces: ['Project'] }, 'other');
  assert.deepEqual(welcome.attached_workspaces.map(w => w.id), ['Project']);
  assert.notEqual(welcome.room_workspace.id, group.room_workspace.id);
  assert.match(welcome.lastMessage.content, /Project/);
  assert.equal(welcome.lastMessage.senderId, 'lead');
});

test('corrections stay in the same room and redact notes in stored and delivered messages', t => {
  const { open, create, send, service } = fixture(t);
  open();
  const first = send({ text: 'original' }, worker).message;
  const update = send({
    text: 'updated', presentation: 'article', supersedes: first.ref, correction_note: ' sensitive ',
  }, worker).message;
  const saved = service.getMessage(update.id);
  assert.deepEqual([saved.presentation, saved.supersedes, saved.correctionNote], ['article', first.id, 'safe']);
  const event = service.messageEventFor(saved);
  assert.deepEqual([event.presentation, event.supersedes, event.correction_note], ['article', first.id, 'safe']);
  assert.throws(() => send({ text: 'oops', correction_note: 'blocked' }), { code: 'plaintext_secret_blocked' });
  create({ title: 'Other' }, 'other');
  assert.throws(() => service.send('other', { text: 'oops', supersedes: first.ref }, user), /同一会话/);
  assert.equal(service.messages('r', user).length, 2);
});

test('canvas design messages retain routing flags without inheriting or binding a task', t => {
  const { open, send, service } = fixture(t);
  open();
  const parent = send({ text: 'plan', task_id: 'original' }).message;
  const { message } = send({
    text: 'adjust', reply_to: parent.ref, task_id: 'explicit', mentions: [lead],
    canvas_design: true, directed: true, quiet: true,
  });
  const event = service.messageEventFor(message);
  assert.deepEqual([event.canvas_design, event.directed, event.quiet], [true, true, true]);
  assert.deepEqual(event.mentions, [lead.id]);
  assert.equal(event.task_id, undefined);
  assert.equal(service.getMessage(message.id).taskId, undefined);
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

test('built-in room repair restores only the lead, leaves legacy bots out and opens no welcome message', t => {
  const { service, manager, store, events, topics, platform } = fixture(t);
  manager.eggBot = () => ({ id: 'egg', enabled: true });
  store.save('platform-bots', { id: 'egg', name: 'Egg' });
  const maintenance = service.ensureMaintenanceRoom({ defaultWorkspaceId: 'w' });
  assert.ok(maintenance.is_maintenance);
  assert.deepEqual(maintenance.members, ['user', 'lead']);
  assert.deepEqual(maintenance.attached_workspaces.map(w => w.id), ['w']);
  assert.equal(maintenance.lastMessage, null);
  const hub = service.ensureSummonHubRoom();
  assert.equal(hub.room_presentation, 'companion');
  assert.equal(hub.initiative_policy, 'ambient');
  assert.equal(hub.archivable, false);
  assert.equal(hub.deletable, false);
  assert.throws(() => service.archiveRoom(hub.id, hub.revision, user), { status: 403 });
  store.save('rooms', { id: hub.id, archivedAt: at, members: ['worker'], lead_bot_id: null });
  store.save('rooms', { id: maintenance.id, name: ' Summon ', attached_workspaces: [], members: ['user'] });
  events.length = 0;
  const repairedHub = service.ensureSummonHubRoom();
  assert.equal(repairedHub.archived_at, null);
  assert.deepEqual(repairedHub.members, ['user', 'lead', 'worker']);
  assert.equal(repairedHub.lead_bot_id, 'lead');
  assert.deepEqual(topics(), ['ensure', 'ensure', 'room']);
  events.length = 0;
  platform.bindAttachedWorkspaces = () => { throw new Error('no workspace'); };
  const repaired = service.ensureMaintenanceRoom({ defaultWorkspaceId: 'w' });
  assert.equal(repaired.name, '系统维护');
  assert.deepEqual(repaired.attached_workspaces, []);
  assert.equal(repaired.room_workspace.id, maintenance.room_workspace.id);
  assert.deepEqual(repaired.members, ['user', 'lead']);
  assert.equal(repaired.revision, 2);
  assert.deepEqual(topics(), ['ensure', 'room']);
  events.length = 0;
  service.ensureMaintenanceRoom();
  service.ensureSummonHubRoom();
  assert.deepEqual(topics(), []);
});

test('group creation validates members, origin access and naming before binding the workspace', t => {
  const { service, create, platform, topics, events, store } = fixture(t);
  store.save('platform-bots', { id: 'retired', archivedAt: at });
  assert.throws(() => create({ members: ['retired'] }), { status: 403 });
  assert.throws(() => create({ lead_bot: user }), /主责成员/);
  assert.throws(() => create({ mode: 'direct', members: [lead, worker] }), /私聊/);
  const main = create({ title: undefined, auto_title: true, lead_bot: worker });
  assert.equal(main.name, '新群聊');
  assert.equal(main.lead_bot_id, 'worker');
  assert.ok(main.auto_title_pending);
  assert.equal(service.uniqueGroupTitle('新群聊'), '新群聊 2');
  assert.equal(service.uniqueGroupTitle('新群聊', main.id), '新群聊');
  events.length = 0;
  platform.canReadSpace = () => false;
  assert.throws(() => create({ origin_room: main.ref, attached_workspaces: ['w'] }, 'bad'), { status: 404 });
  assert.deepEqual(topics(), []);
  assert.equal(store.get('rooms', 'bad'), undefined);
  const named = service.configureRoom('r', { revision: 1, title: 'Named', initiative_policy: 'off', room_presentation: 'companion' }, user);
  assert.equal(named.auto_title_pending, undefined);
  assert.equal(named.initiative_policy, 'off');
  assert.equal(named.room_presentation, 'companion');
  assert.throws(() => service.configureRoom('r', { revision: 2, remove_members: ['user'] }, user), { status: 403 });
  assert.throws(() => service.configureRoom('r', { revision: 2, add_members: [lead], remove_members: [lead] }, user), /同一成员/);
});

test('direct to group promotion checks sharing against the new member list before changing grants', t => {
  const { service, platform, events, store, topics } = fixture(t);
  service.createRoom({ members: [worker] }, user, { id: 'dm' });
  events.length = 0;
  const pin = { kind: 'file', id: 'p' };
  const input = { revision: 1, add_members: [lead], pin_add: [pin] };
  platform.assertShareable = (ref, options) => {
    assert.ok(store.inTransaction);
    assert.deepEqual(ref, pin);
    assert.deepEqual(options.members, ['user', 'worker', 'lead']);
    assert.equal(options.actor, 'user');
    throw new Error('denied');
  };
  assert.throws(() => service.configureRoom('dm', input, user), /denied/);
  assert.equal(service.room('dm', user).mode, 'direct');
  assert.deepEqual(topics(), []);
  platform.assertShareable = () => true;
  const changed = service.configureRoom('dm', input, user);
  assert.deepEqual(changed.pins, [pin]);
  assert.equal(changed.mode, 'group');
  assert.deepEqual(events.slice(0, 2), [['ensure', 'worker', 'dm'], ['ensure', 'lead', 'dm']]);
  assert.deepEqual(topics(), ['ensure', 'ensure', 'room']);
  const result = service.configureRoom('dm', { revision: 2, pin_remove: [pin] }, user);
  assert.deepEqual(result.pins, []);
});

test('group deletion is transactional, requires its current revision and retains results only once', t => {
  const { service, open, store, platform, topics, events } = fixture(t);
  open();
  assert.throws(() => service.deleteGroup('r', 1, lead), { status: 403 });
  assert.throws(() => service.deleteGroup('r', null, user), { status: 400 });
  assert.throws(() => service.deleteGroup('r', 2, user), { code: 'revision_conflict' });
  const retain = id => {
    assert.ok(store.inTransaction);
    assert.equal(store.get('rooms', id), undefined);
    assert.equal(store.get('deleted-rooms', id).revision, 1);
    events.push(['retain', id]);
  };
  platform.executions = { retainRoomResults: id => { retain(id); throw new Error('retention failed'); } };
  assert.throws(() => service.deleteGroup('r', 1, user), /retention failed/);
  assert.ok(store.get('rooms', 'r'));
  assert.equal(store.get('deleted-rooms', 'r'), undefined);
  platform.executions.retainRoomResults = retain;
  events.length = 0;
  const deleted = service.deleteGroup('r', 1, user);
  assert.deepEqual(service.deleteGroup('r', 1, user), deleted);
  assert.deepEqual(deleted, { id: 'r', deleted: true });
  assert.deepEqual(topics(), ['remove', 'remove', 'retain']);
  assert.throws(() => service.deleteGroup('r', 2, user), { status: 409 });
});

test('room projection migrates old policies once, keeps raw access distinct and reuses a name per listing', t => {
  const { service, store, create } = fixture(t);
  const legacy = { id: 'old', name: 'Old', mode: 'group', members: ['user'], pins: [], proactivity_tier: 'companion',
    workspace: { kind: 'workspace', id: 'previous' } };
  store.save('rooms', legacy);
  const projected = service.projectRoom(legacy, 'User');
  assert.equal(projected.initiative_policy, 'ambient');
  assert.equal(projected.room_presentation, 'companion');
  assert.equal(store.get('rooms', 'old').proactivity_tier, undefined);
  assert.equal(Object.hasOwn(store.get('rooms', 'old'), 'workspace'), false);
  assert.deepEqual(store.get('rooms', 'old').attached_workspaces, [legacy.workspace]);
  store.save('rooms', { ...legacy, id: 'late' });
  store.save('rooms', { ...legacy, id: 'archived', archivedAt: at });
  create();
  let reads = 0;
  service.currentUserName = () => 'A' + (++reads);
  assert.deepEqual(service.rooms(worker).map(r => r.id), ['r']);
  assert.equal(reads, 1);
  assert.deepEqual(service.readableRooms(worker, { includeCrossRoomGroups: true }).map(r => [r.id, r.joined]), [
    ['old', false], ['late', false], ['archived', false], ['r', true],
  ]);
  assert.equal(reads, 2);
  assert.equal(store.get('rooms', 'late').proactivity_tier, 'companion');
  assert.throws(() => service.room('old', worker), { status: 403 });
  assert.equal(service.room('old', worker, { allowCrossRoomGroup: true }).id, 'old');
  assert.equal(service.room('archived', worker, { allowCrossRoomGroup: true }).id, 'archived');
});

test('attachment grants distinguish owned, existing room, forwarded and platform files, including opening messages', t => {
  const { service, open, store, send, create, platform } = fixture(t);
  open();
  for (const id of ['owned', 'forwarded']) {
    store.save('attachments', { id, ownerId: id === 'owned' ? 'user' : 'outside', name: id, url: '/attachment/' + id });
  }
  const checks = [];
  platform.assertShareable = ref => { checks.push(ref.id); return { name: 'panel.jpg', revision: 0, size: 10 }; };
  const first = send({ attachments: ['owned', 'forwarded', 'platform'] }).message;
  assert.deepEqual(checks, ['forwarded', 'platform']);
  assert.deepEqual(store.get('messages', first.id).attachments.map(a => a.grants_room_access), [true, false, undefined]);
  assert.equal(first.attachments[2].previewUrl, '/api/files/platform/download?preview=1');
  assert.equal(service.attachment('owned', worker).name, 'owned');
  assert.deepEqual(service.attachmentRooms('forwarded'), []);
  assert.throws(() => service.attachment('forwarded', worker), { status: 403 });
  assert.equal(service.attachment('forwarded', 'outside').id, 'forwarded');
  send({ attachments: ['owned'], references: [first.ref] }, worker);
  assert.deepEqual(checks, ['forwarded', 'platform']);
  create({ title: 'Other', opening_message: { text: 'open', attachments: ['owned', 'forwarded', 'platform'] } }, 'second');
  assert.deepEqual(checks, ['forwarded', 'platform', 'forwarded', 'platform']);
  store.remove('attachments', 'owned');
  const shown = service.read({ ref: first.ref }, worker);
  assert.deepEqual(shown.attachments.map(file => file.unavailable), [true, undefined, true]);
  assert.equal(service.getMessage(first.id).attachments[0].unavailable, undefined);
  assert.equal(shown.attachments[2].revision, 0);
});

test('event shares do not expose an entire room and missing or cross-room cursors stop pagination', t => {
  const { service, store, open, send } = fixture(t);
  open();
  const first = send({ text: 'shared' }).message;
  assert.throws(() => service.read({ ref: first.ref }, 'other'), { status: 403 });
  const second = service.createRoom({ members: [lead], title: 'Other' }, user, { id: 'other-room' });
  store.save('rooms', { id: second.id, members: ['user', 'other'] });
  store.save('messages', { id: first.id, shared_rooms: [second.id] });
  assert.equal(service.read({ ref: first.ref }, 'other').id, first.id);
  assert.throws(() => service.read({ ref: room }, 'other'), { status: 403 });
  assert.throws(() => service.read({ ref: { kind: 'event', id: 'none' } }, user), { status: 404 });
  assert.throws(() => service.read({ ref: second.ref, cursor: first.id }, user), { status: 409 });
  assert.throws(() => service.read({ ref: room, cursor: 'none' }, user), { status: 409 });
  assert.throws(() => service.read({ ref: room, limit: 101 }, user), { status: 400 });
  assert.throws(() => service.receipt('r', 'missing', worker), { status: 404 });
});

test('prompt priority, sender constraints and task closures use committed state for message-before-room notifications', t => {
  const { service, open, send, events, topics, platform } = fixture(t);
  open();
  const important = send({ text: 'first', prompt, task_id: 'x' }, worker).message;
  const ordinary = send({ text: 'second', prompt: { ...prompt, kind: 'question' }, task_id: 'y' }, lead).message;
  const reply = send({ text: 'reply', awaiting_reply: true, task_id: 'y' }, lead).message;
  const ordered = service.listOpenPrompts('r');
  assert.deepEqual(ordered.map(item => item.message_id), [important.id, ordinary.id, reply.id]);
  const shown = service.projectRoom(service.room('r', lead));
  assert.deepEqual(shown.pending_prompt, { ...ordered[0], count: 3 });
  assert.deepEqual(shown.pending_prompts, ordered);
  events.length = 0;
  const closed = service.closePrompts('r', [null, ' ', { id: important.id }, ordinary.id, reply.id], { allowedSenderId: 'worker', by: 'worker' });
  assert.equal(closed.length, 1);
  assert.equal(closed[0].promptAnswer.by, 'worker');
  assert.deepEqual(topics(), ['message', 'room']);
  events.length = 0;
  assert.deepEqual(service.closeTaskPrompts('r', 'y', { reason: 'done' }).map(m => m.id), [ordinary.id, reply.id]);
  assert.deepEqual(topics(), ['message', 'message', 'room']);
  assert.equal(service.getMessage(ordinary.id).promptAnswer.reason, 'done');
  assert.equal(service.getMessage(reply.id).awaitingReply, undefined);
  assert.deepEqual(service.closeTaskPrompts('r', 'y'), []);
  platform.tasks = { rawForRoom: () => [{ id: 'pending', gate: { locked: true, reason: '  reason ' }, title: '  Title ', owner_bot_id: 'worker' }] };
  assert.equal(service.hasUnansweredMessagePrompt('r'), false);
  const fallback = service.rooms(user)[0].pending_prompt;
  assert.deepEqual([fallback.kind, fallback.count, fallback.sender_name, fallback.preview], ['task_waiting', 1, 'WORKER', 'reason']);
  assert.deepEqual(service.listOpenPrompts('missing'), []);
  assert.equal(service.archiveRoom('r', 1, user).pending_prompt, undefined);
});

test('dismissal respects the user reply boundary and informs only current members after the task update', t => {
  const { service, open, send, platform, store, events, topics } = fixture(t);
  open();
  const old = send({ text: 'old', awaiting_reply: true }, lead).message;
  send({ text: 'answered' });
  const last = send({ text: 'new', awaiting_reply: true }, worker).message;
  events.length = 0;
  platform.tasks = {
    dismissWaiting(id, taskId) {
      assert.equal(store.inTransaction, false);
      assert.equal(store.get('messages', last.id).awaitingReply, false);
      events.push(['dismiss', id, taskId]);
      return { count: 1, botIds: ['outside', 'user', 'lead', 'system', 'worker'] };
    },
  };
  const result = service.dismissAwaitingReply(room, user, { taskId: 't' });
  assert.deepEqual(result, { room_id: 'r', dismissed: true, dismissed_messages: 1, dismissed_tasks: 1, notified: true });
  assert.deepEqual(topics(), ['dismiss', 'message', 'room', 'activity', 'queue', 'room']);
  assert.deepEqual(events[0], ['dismiss', 'r', 't']);
  assert.equal(events[3][1].internalOnly, true);
  assert.deepEqual(events[3][1].mentions, ['worker', 'lead']);
  assert.equal(events[3][1].replyTo, last.id);
  assert.equal(service.getMessage(old.id).awaitingReply, true);
  assert.equal(service.dismissAwaitingReply('r', user, { messageId: old.id }).dismissed_messages, 1);
  events.length = 0;
  assert.equal(service.dismissAwaitingReply('r', user).notified, false);
  assert.deepEqual(topics(), ['room']);
});

test('same-task prompts supersede other senders atomically, retaining older items on queue failure', t => {
  const { open, send, service, platform, events, topics } = fixture(t);
  open();
  const old = send({ text: 'old', prompt, task_id: 't' }, worker).message;
  const waiting = send({ text: 'waiting', awaiting_reply: true, task_id: 't' }, worker).message;
  const originalQueue = platform.queueMessage;
  platform.tasks = { resolveMessageTask: (id, actor, draft) => {
    assert.deepEqual([id, actor, draft.explicitTaskId, draft.isInternalOnly], ['r', 'lead', null, false]);
    return 't';
  } };
  platform.queueMessage = () => { throw new Error('queue failed'); };
  events.length = 0;
  assert.throws(() => send({ text: 'new', prompt }, lead), /queue failed/);
  assert.deepEqual(topics(), ['activity']);
  assert.equal(service.getMessage(old.id).promptAnswer, undefined);
  assert.equal(service.getMessage(waiting.id).awaitingReply, true);
  events.length = 0;
  platform.queueMessage = originalQueue;
  const saved = send({ text: 'new', prompt }, lead).message;
  assert.equal(saved.taskId, 't');
  assert.deepEqual(topics(), ['activity', 'queue', 'message', 'message', 'message', 'room']);
  assert.deepEqual(events.slice(2, 5).map(([, msg]) => msg.id), [old.id, waiting.id, saved.id]);
});

test('sequence checks stay behind input validation and receipts read fresh delivery status on every replay', t => {
  const { open, send, service, platform, topics, events } = fixture(t);
  open();
  let generation = 1;
  platform.messageDeliveries = id => [{ id, generation }];
  const first = send({ text: 'first', clientId: 'duplicate' }, user, { eventId: 'one' });
  assert.deepEqual(first.deliveries, [{ id: 'one', generation: 1 }]);
  generation++;
  events.length = 0;
  assert.deepEqual(send({ text: 'blocked', clientId: 'duplicate' }).deliveries, [{ id: 'one', generation: 2 }]);
  assert.deepEqual(service.receipt(room, 'duplicate', user).deliveries, [{ id: 'one', generation: 2 }]);
  assert.throws(() => send({ mentions: ['other'] }, worker, { expectedSequence: 0 }), /当前成员/);
  assert.throws(() => send({ reply_to: 'none' }, lead, { expectedSequence: 0 }), /同一会话/);
  assert.deepEqual(topics(), []);
  for (let i = 0; i < 9; i++) send({ text: 'entry ' + i }, user, { eventId: 'e' + i });
  send({ text: 'passive' }, 'system', { webhookNotify: false, excludeFromContext: true });
  const result = send({ text: 'stale' }, lead, { expectedSequence: 0 });
  assert.deepEqual(result.new_messages.map(m => m.id), ['one', 'e0', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8']);
  assert.equal(service.latestVisibleMessage('r').content, 'passive');
});

test('public history restores only referenced passive cards, enforces the summary cursor and keeps row order', t => {
  const { service, open, send, store } = fixture(t);
  open();
  const first = send({ text: 'first' }).message;
  const passive = send({ text: 'passive' }, 'system', { webhookNotify: false, excludeFromContext: true }).message;
  const other = send({ text: 'other' }, 'system', { webhookNotify: false, excludeFromContext: true }).message;
  const last = send({ text: 'question', reply_to: passive.ref }).message;
  const answer = send({ text: 'answer', reply_to: last.ref }, worker).message;
  const ids = items => items.map(m => m.id);
  assert.deepEqual(ids(service.messages('r', user)), [first.id, passive.id, other.id, last.id, answer.id]);
  assert.deepEqual(ids(service.recentMessages('r', worker, 2)), [answer.id, last.id]);
  assert.deepEqual(ids(service.publicHistory('r', worker).messages), [first.id, passive.id, last.id, answer.id]);
  assert.deepEqual(ids(service.publicMessagesRange('r', worker, other.sequence).messages), [passive.id, last.id, answer.id]);
  assert.deepEqual(service.publicMessagesRange('r', worker, answer.sequence, 0), { messages: [], end: 0 });
  assert.equal(service.replyBy('r', 'worker', last.id).id, answer.id);
  assert.deepEqual(ids(service.repliesTo('r', last.id)), [answer.id]);
  assert.equal(service.messageEventFor(answer).reply_to, last.id);
  assert.equal(service.latestMessage.get('r').sequence, answer.sequence);
  assert.equal(service.messageRow.get(answer.id).sequence, answer.sequence);
  assert.equal(service.lastMessageChange.get('r').updated_at, at);
  assert.equal(service.roomMessages.all('r').length, 5);
  assert.deepEqual(service.lastSavedMessage.get('r').id, answer.id);
  const summary = service.savePublicSummary('r', 'platform', null, other.id, 'summary', {
    lastDreamAt: at, dreamCount: 0, updatedKnowledgePaths: ['notes'], updatedHostProfile: false,
  });
  assert.equal(summary.sequence, other.sequence);
  assert.equal(summary.dreamCount, 0);
  assert.equal(summary.updatedHostProfile, false);
  assert.deepEqual(service.savePublicSummary('r', worker, null, answer.id, 'stale'), summary);
  assert.throws(() => service.savePublicSummary('r', worker, summary, first.id, 'backward'), { status: 409 });
  assert.equal(service.publicHistory('r', worker, first.sequence).summary, null);
  const history = service.publicHistoryForPlatform('r');
  assert.deepEqual(history.summary, summary);
  assert.deepEqual(ids(history.messages), [passive.id, last.id, answer.id]);
  assert.equal(service.publicHistoryForPlatform('absent'), null);
  assert.equal(store.get('room-public-history', 'r').through, other.id);
  assert.throws(() => service.publicHistory('r', 'unknown'), { status: 403 });
});

test('observation boundaries count bot-external messages, gate tool events by start and check access before limiting', t => {
  const { service, open, send, store, platform } = fixture(t);
  open();
  assert.deepEqual(service.observationStart('r', worker), {
    through: null, start_sequence: 0, work_start: 0, first_user: false, pending: null,
  });
  store.save('platform-events', { id: 'before', type: 'work.tool', roomId: 'r' });
  const first = send({ text: 'one' }).message;
  send({ text: 'self' }, worker);
  send({ text: 'ignored' }, 'system', { webhookNotify: false });
  const second = send({ text: 'two' }, lead).message;
  store.save('platform-events', { id: 'tool', type: 'work.tool', roomId: 'r' });
  const end = service.observationEnd('r', worker);
  assert.ok(end > second.sequence);
  const boundary = service.observationStart('r', worker);
  assert.deepEqual([boundary.start_sequence, boundary.work_start, boundary.through.id], [second.sequence, end, second.id]);
  assert.equal(service.countedMessage('r', 'worker', 0, 2).id, second.id);
  assert.equal(service.countedMessage('r', 'worker', 0, 3), null);
  const seen = [];
  platform.canReadEvent = (event, context) => {
    assert.equal(context.actor.id, 'worker');
    seen.push(event.id);
    return [first.id, second.id, 'tool'].includes(event.id);
  };
  const page = service.history.observationPage('r', { actor: worker }, 0, end, first.sequence, 2);
  assert.deepEqual(page.events.map(e => e.id), [first.id, second.id]);
  assert.equal(page.more, true);
  assert.equal(seen.includes('before'), false);
  assert.equal(seen.at(-1), 'tool');
  assert.equal(service.history.observationPage('r', { actor: worker }, second.sequence, end, first.sequence).more, false);
});

test('message summaries retain file names and references and emit only for a committed summary', t => {
  const { open, send, service, topics, events } = fixture(t);
  open();
  const file = send({ attachments: ['sample'] }).message;
  const reference = send({ references: [file.ref] }).message;
  const text = send({ text: 'plain' }).message;
  events.length = 0;
  assert.equal(service.history.saveMessageSummary('r', text.id, worker, '  '), null);
  assert.equal(service.history.saveMessageSummary('r', 'none', worker, 'ignored'), null);
  assert.deepEqual(topics(), []);
  assert.equal(service.history.saveMessageSummary('r', file.id, worker, '  two   words ').summary, 'two words 附件「image.jpg」');
  assert.equal(service.history.saveMessageSummary('r', reference.id, lead, '').summary, '附有 1 项引用');
  assert.deepEqual(topics(), ['delivery', 'delivery']);
  assert.deepEqual(service.history.messageSummaries('r', [file.id, 'none']), {
    [file.id]: [{ bot_id: worker.id, summary: 'two words 附件「image.jpg」', updated_at: at }],
  });
});

test('the activity callback runs inside the insert transaction before the delivery decision and the receipt', t => {
  const { service, open, send, platform, store, events, topics } = fixture(t);
  open();
  const options = { eventId: 'posted', skipDelivery: false };
  platform.recordRoomMessageActivity = message => {
    assert.ok(store.inTransaction);
    assert.equal(store.get('messages', message.id).content, 'hello');
    events.push(['activity']);
    options.skipDelivery = true;
  };
  platform.messageDeliveries = id => {
    assert.ok(store.inTransaction);
    events.push(['receipt', id]);
    return [{ id }];
  };
  const publish = service.emit;
  service.emit = (...args) => {
    assert.equal(store.inTransaction, false);
    publish(...args);
  };
  const posted = send({ text: 'hello' }, user, options);
  assert.deepEqual(posted.deliveries, [{ id: 'posted' }]);
  assert.deepEqual(topics(), ['activity', 'receipt', 'message', 'room']);
  events.length = 0;
  platform.messageDeliveries = () => { throw new Error('receipt failed'); };
  assert.throws(() => send({ text: 'hello' }, user, { eventId: 'failed' }), /receipt failed/);
  assert.equal(service.getMessage('failed'), null);
  assert.deepEqual(topics(), ['activity', 'queue']);
});

test('explicitly dismissed tasks fall back to the lead without creating a visible message', t => {
  const { service, open, platform, events, topics } = fixture(t);
  open();
  platform.tasks = { dismissWaiting: () => ({ count: 1, botIds: ['missing', 'user', 'system'] }) };
  const result = service.dismissAwaitingReply(room, user, { taskId: 'only-task' });
  assert.equal(result.notified, true);
  assert.deepEqual(topics(), ['room', 'activity', 'queue', 'room']);
  assert.deepEqual(events[1][1].mentions, ['lead']);
  assert.equal(events[1][1].replyTo, null);
  assert.equal(service.latestVisibleMessage('r'), null);
});

test('event projection resolves historical bot names, while prompt validation and duplicate renames never write', t => {
  const { service, open, store, manager, send, create, events, topics } = fixture(t);
  open();
  assert.equal(ChatroomService.prototype.currentUserName.call(service), '用户');
  store.save('messages', { id: 'old', senderId: 'retired', roomId: 'r', content: 'old' });
  manager.deletedName = id => id === 'retired' ? 'Former bot' : null;
  assert.equal(service.read({ ref: { kind: 'event', id: 'old' } }, user).senderName, 'Former bot');
  store.save('platform-bots', { id: 'retired', name: 'Current name' });
  assert.equal(service.projectMessage(service.messageRow.get('old')).senderName, 'Current name');
  create({ title: 'Other' }, 'second');
  service.archiveRoom('second', 1, user);
  const question = send({ text: 'value?', prompt: { kind: 'question', questions: [{ label: 'Input', mode: 'text' }] } }, worker).message;
  events.length = 0;
  assert.throws(() => service.configureRoom('r', { title: ' Other ', revision: 1 }, user), /已归档/);
  assert.throws(() => send({ prompt }, worker), /text/);
  assert.throws(() => send({ prompt_response: { prompt_message_id: question.id, answers: [{ question_id: 'q1', custom_text: 'blocked' }] } }), { code: 'plaintext_secret_blocked' });
  assert.equal(service.getMessage(question.id).promptAnswer, undefined);
  assert.deepEqual(topics(), []);
});

test('card edits and acknowledgements commit only after projection, then publish exactly the visible edits', t => {
  const { service, open, send, store, platform, events, topics } = fixture(t);
  open();
  const card = send({ card: { kind: 'reminder', title: 'Today' }, attachments: ['photo'] }).message;
  const plain = send({ text: 'plain' }).message;
  const hidden = send({ details: 'internal', mentions: ['lead'] }, worker).message;
  events.length = 0;
  platform.files.get = () => {
    assert.ok(store.inTransaction);
    throw new Error('projection failed');
  };
  assert.throws(() => service.updateMessageCard(card.id, { status: 'acked' }), /projection failed/);
  assert.throws(() => service.ackMessage('r', card.id, 'lead'), /projection failed/);
  assert.equal(service.getMessage(card.id).card.status, 'open');
  assert.equal(service.getMessage(card.id).acks, undefined);
  assert.equal(service.updateMessageCard(plain.id, {}), null);
  assert.equal(service.ackMessage('another', plain.id, 'lead'), null);
  assert.equal(service.ackMessage('r', hidden.id, 'worker'), null);
  assert.deepEqual(service.ackMessage('r', hidden.id, 'lead', '').acks, [{ botId: 'lead', label: '收到', at }]);
  assert.deepEqual(topics(), []);
  platform.files.get = id => ({ id });
  const publish = service.emit;
  service.emit = (...args) => {
    assert.equal(store.inTransaction, false);
    publish(...args);
  };
  const updated = service.updateMessageCard(card.id, { status: 'acked' }, { content: 'x'.repeat(16001) });
  assert.equal(updated.content.length, 16000);
  assert.equal(updated.card.title, 'Today');
  const ack = service.ackMessage('r', card.id, 'lead', 'A'.repeat(17));
  assert.equal(ack.acks[0].label, 'A'.repeat(16));
  assert.deepEqual(events, [['message', updated], ['message', ack]]);
});

test('a failed task dismissal leaves committed reply edits intact and suppresses later notifications', t => {
  const { service, open, send, store, platform, events, topics } = fixture(t);
  open();
  const reply = send({ text: 'answer?', awaiting_reply: true }, worker).message;
  const question = send({ text: 'confirm?', prompt }, lead).message;
  events.length = 0;
  platform.tasks = { dismissWaiting() {
    assert.equal(store.inTransaction, false);
    throw new Error('dismiss failed');
  } };
  assert.throws(() => service.dismissAwaitingReply('r', user, { taskId: 'blocked' }), /dismiss failed/);
  assert.equal(store.get('messages', reply.id).awaitingReply, false);
  assert.equal(service.getMessage(question.id).awaitingReply, true);
  assert.deepEqual(service.closePrompts('r', [reply.id]), []);
  assert.deepEqual(topics(), []);
});

test('empty direct rooms detect implicit leads and a task close without an eligible recipient stays silent', t => {
  const { service, store, platform, events, topics } = fixture(t);
  service.createRoom({ members: [worker] }, user, { id: 'dm' });
  assert.equal(service.observationStart('dm', worker).first_user, true);
  store.save('platform-bots', { id: worker.id, built_in_role: { id: 'group-lead' } });
  assert.equal(service.observationStart('dm', worker).first_user, false);
  platform.tasks = { dismissWaiting: () => ({ count: 1, botIds: ['outside'] }) };
  events.length = 0;
  const result = service.dismissAwaitingReply('dm', user, { taskId: 'only-task' });
  assert.equal(result.dismissed, true);
  assert.equal(result.notified, false);
  assert.deepEqual(topics(), ['room']);
  assert.deepEqual(service.messages('dm', user), []);
});

test('with the lead disabled, a regular group uses its first bot but built-in rooms still include the lead', t => {
  const { store, manager, platform, topics } = fixture(t);
  store.save('platform-bots', { id: lead.id, enabled: false });
  const service = new ChatroomService({ store, manager, platform });
  const group = service.createRoom({ mode: 'group', members: [worker] }, user, { id: 'custom' });
  assert.deepEqual(group.members, ['user', 'worker']);
  assert.equal(group.lead_bot_id, 'worker');
  assert.equal(group.lastMessage.senderId, 'worker');
  assert.deepEqual(topics(), ['ensure']);
  const hub = service.ensureSummonHubRoom();
  assert.deepEqual(hub.members, ['user', 'lead']);
  assert.equal(hub.lead_bot_id, 'lead');
  assert.equal(hub.lastMessage, null);
});
