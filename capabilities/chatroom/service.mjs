import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { idOf, identity } from '../platform/contract.mjs';
import { userDisplayName } from '../platform/user-profile.mjs';
import { botMaintenanceRoomId, isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import { identifier, migrateLegacyRoomPolicy, normalizeCard, rowMessage, messageEvent } from './message-data.mjs';
import { MessageIndex } from './message-index.mjs';
import { MessageAccess } from './message-access.mjs';
import { MessageWriter } from './message-send.mjs';
import { RoomHistory } from './room-history.mjs';
import { RoomPrompts, dismissalNotice } from './prompt-state.mjs';
import { RoomLifecycle } from './room-lifecycle.mjs';

export { isInternalOnlyMessage, messageEvent } from './message-data.mjs';

export class ChatroomService {
  #dataRoot;
  #describeRoomWorkspaces;
  #index;
  #access;
  #writer;
  #prompts;
  #lifecycle;

  constructor({ store, manager, attachments, platform, emit = () => {}, redact = null }) {
    this.store = store;
    this.attachments = attachments;
    this.#dataRoot = () => platform?.dataRoot;
    this.#describeRoomWorkspaces = room => platform?.roomWorkspaces?.(room) || { roomWorkspace: null, attachedWorkspaces: [] };
    this.emit = emit;
    const currentUserName = () => this.currentUserName();
    const requireRoom = (id, actor) => this.room(id, actor);
    this.#index = new MessageIndex(store.db);
    const { messageRow } = this.#index;
    this.history = new RoomHistory({
      store, messageRow, currentUserName, requireRoom,
      canReadEvent: (event, context) => platform.canReadEvent(event, context),
      emit: (...args) => this.emit(...args),
    });
    // Active run and notification readers also use these statements directly.
    this.messageRow = messageRow;
    this.roomMessages = this.#index.roomMessages;
    this.latestMessage = this.#index.latestMessage;
    this.lastSavedMessage = this.history.lastSavedMessage;
    this.lastMessageChange = this.history.lastMessageChange;

    this.#access = new MessageAccess({
      store, attachments, messageRow, currentUserName,
      deletedName: id => manager.deletedName(id),
      platformFile: id => platform.files.get(id),
      checkShare: (ref, options) => platform.assertShareable(ref, options),
    });
    this.#prompts = new RoomPrompts({
      store, messageRow,
      projectMessage: (row, name) => this.projectMessage(row, name),
      roomTasks: id => platform?.tasks?.rawForRoom ? platform.tasks.rawForRoom(id) : [],
      dismissWaiting: (id, taskId) => taskId && platform.tasks?.dismissWaiting
        ? platform.tasks.dismissWaiting(id, taskId)
        : { count: 0, botIds: [], removedTaskIds: [] },
    });
    this.#writer = new MessageWriter({
      store, messageRow, access: this.#access, currentUserName, redact,
      resolveTask: (id, actor, draft) => platform.tasks?.resolveMessageTask
        ? platform.tasks.resolveMessageTask(id, actor, draft)
        : null,
      recordActivity: message => platform.recordRoomMessageActivity?.(message),
      queueMessage: message => platform.queueMessage(message),
      deliveries: id => platform.messageDeliveries(id),
    });
    this.#lifecycle = new RoomLifecycle({
      store, requireRoom,
      getBot: id => manager.get(id),
      ensureLead: () => manager.ensureSummonLead(),
      eggBot: () => manager.eggBot(),
      canReadSpace: (actor, ref) => platform.canReadSpace(actor, ref),
      bindAttachedWorkspaces: (values, actor, mode) => platform.bindAttachedWorkspaces(values, actor, mode),
      ensureRoomWorkspace: room => platform.ensureRoomWorkspace(room),
      ensureBase: (member, id) => platform.ensureRoomBase(member, id),
      removeBase: (member, id) => platform.removeRoomBase(member, id),
      retainResults: id => platform.executions.retainRoomResults(id),
      assertShareable: this.#access.assertShareable.bind(this.#access),
    });
  }

  room(id, actor, { allowCrossRoomGroup = false } = {}) {
    id = idOf(id, 'room');
    actor = identity(actor).id;
    const room = this.store.get('rooms', id);
    if (!room)
      fail('会话不存在', 404);
    if (!room.members.includes(actor)) {
      if (!(allowCrossRoomGroup && actor !== 'user' && room.mode === 'group' && !room.archivedAt)) {
        fail('无权访问这个会话', 403);
      }
    }
    return room;
  }

  currentUserName() {
    return userDisplayName(this.#dataRoot());
  }

  hasUnansweredMessagePrompt(roomId, userName = undefined) {
    return this.listOpenPrompts(roomId, userName).length > 0;
  }

  listOpenPrompts(roomId, userName = undefined) {
    if (userName === undefined) userName = this.currentUserName();
    if (!roomId) return [];
    const room = this.store.get('rooms', roomId);
    return this.#prompts.open(room, userName);
  }

  projectRoom(room, userName = this.currentUserName()) {
    this.#lifecycle.ensureRoomsMigrated();
    const { id, name, members, mode, pins, revision, createdAt, updatedAt, lead_bot_id, archivedAt, auto_title_pending, origin_room } = room;
    const { initiative_policy, room_presentation } = migrateLegacyRoomPolicy(room);
    const pendingPrompts = this.#prompts.pending(room, userName);
    const pendingPrompt = pendingPrompts.length ? { ...pendingPrompts[0], count: pendingPrompts.length } : null;
    const { roomWorkspace, attachedWorkspaces } = this.#describeRoomWorkspaces(room);
    return { id, ref: { kind: 'room', id }, name, members, mode, pins,
      is_hub: id === summonHubRoomId,
      is_maintenance: id === botMaintenanceRoomId,
      deletable: mode === 'group' && !isBuiltinSystemRoom(id),
      archivable: mode === 'group' && !isBuiltinSystemRoom(id),
      archived_at: archivedAt || null,
      initiative_policy,
      room_presentation,
      ...(lead_bot_id ? { lead_bot_id } : {}),
      ...(origin_room ? { origin_room } : {}),
      ...(auto_title_pending ? { auto_title_pending: true } : {}),
      ...(pendingPrompt ? { pending_prompt: pendingPrompt } : {}),
      ...(pendingPrompts.length ? { pending_prompts: pendingPrompts } : {}),
      room_workspace: roomWorkspace ? { kind: 'workspace', id: roomWorkspace.id, name: roomWorkspace.name, path: roomWorkspace.path, write: true } : null,
      attached_workspaces: attachedWorkspaces.map(w => ({ kind: 'workspace', id: w.id, name: w.name, path: w.path, write: w.write !== false })),
      revision, createdAt, updatedAt,
      lastMessage: rowMessage(this.latestMessage.get(id), userName) };
  }

  projectMessage(row, userName = this.currentUserName()) {
    return this.#access.project(row, userName);
  }

  rooms(actor) {
    actor = identity(actor).id;
    const userName = this.currentUserName();
    return this.store.list('rooms')
      .filter(room => room.members.includes(actor))
      .map(room => this.projectRoom(room, userName));
  }

  readableRooms(actor, { includeCrossRoomGroups = false } = {}) {
    actor = identity(actor).id;
    const userName = this.currentUserName();
    return this.store.list('rooms')
      .filter(room => room.members.includes(actor) || (includeCrossRoomGroups && actor !== 'user' && room.mode === 'group' && !room.archivedAt))
      .map(room => ({ ...this.projectRoom(room, userName), joined: room.members.includes(actor) }));
  }

  messages(id, actor, options = {}) {
    const room = this.room(id, actor, options);
    const userName = this.currentUserName();
    return this.roomMessages.all(room.id).map(row => rowMessage(row, userName));
  }

  recentMessages(id, actor, limit = 25, options = {}) {
    const room = this.room(id, actor, options);
    const userName = this.currentUserName();
    return this.#index.messagePage.all(room.id, null, null, null, limit).map(row => rowMessage(row, userName));
  }

  replyBy(roomId, senderId, eventId) {
    return rowMessage(this.#index.sentReply.get(roomId, senderId, eventId), this.currentUserName());
  }

  repliesTo(roomId, eventId) {
    const userName = this.currentUserName();
    return this.#index.replies.all(roomId, eventId, eventId).map(row => rowMessage(row, userName));
  }

  messageEventFor(message) {
    return messageEvent(message);
  }

  publicHistory(id, actor, end = this.observationEnd(id, actor)) {
    this.room(id, actor);
    const stored = this.store.get('room-public-history', id);
    const summary = stored && stored.sequence <= end ? stored : null;
    const userName = this.currentUserName();
    const messages = this.history.range(id, summary?.sequence ?? 0, end, userName);
    return { summary, messages, end };
  }

  publicMessagesRange(id, actor, afterSequence = 0, end = this.observationEnd(id, actor)) {
    this.room(id, actor);
    const userName = this.currentUserName();
    const messages = end > afterSequence ? this.history.range(id, afterSequence, end, userName) : [];
    return { messages, end };
  }

  publicHistoryForPlatform(roomId, latest = this.lastSavedMessage.get(roomId), summary = this.store.get('room-public-history', roomId) || null) {
    const room = this.store.get('rooms', roomId);
    if (!room) return null;
    const end = latest?.sequence ?? 0;
    const userName = this.currentUserName();
    const after = summary?.sequence ?? 0;
    const messages = end > after ? this.history.range(roomId, after, end, userName) : [];
    return { room, summary, messages, end, latest };
  }

  savePublicSummary(roomId, actor, previous, through, summary, meta = null) {
    return this.history.advanceSummary(roomId, actor, previous, through, summary, meta);
  }

  observationEnd(roomId, botId) {
    this.room(roomId, botId);
    return this.history.lastActivity.get(roomId)?.sequence ?? 0;
  }

  observationStart(roomId, botId) {
    return this.history.start(roomId, this.observationEnd(roomId, botId));
  }

  countedMessage(roomId, botId, after, count) {
    this.room(roomId, botId);
    return rowMessage(this.history.countMessage.get(roomId, after, botId, count - 1), this.currentUserName());
  }

  read({ ref, cursor, limit = 40 }, actor, options = {}) {
    if (ref?.kind === 'event') {
      const row = this.messageRow.get(ref.id);
      const event = this.projectMessage(row);
      if (!event) fail('消息不存在', 404);
      const actorId = identity(actor).id;
      const raw = JSON.parse(row.data);
      if (!this.#access.sharedWith(raw, actorId)) this.room(event.roomId, actor, options);
      return event;
    }
    if (ref?.kind !== 'room') fail('需要会话或消息引用');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('消息页大小须为 1 至 100');
    const room = this.room(ref.id, actor, options);
    const before = cursor == null ? null : this.messageRow.get(identifier(cursor, '消息游标'));
    if (cursor != null && (!before || rowMessage(before).roomId !== room.id)) fail('消息游标已失效', 409);
    const rows = this.#index.page(room.id, before, limit, identity(actor).kind === 'user');
    const userName = this.currentUserName();
    const messages = rows.slice(0, limit).map(row => this.projectMessage(row, userName)).reverse();
    return { room: this.projectRoom(room, userName), messages, cursor: rows.length > limit ? messages[0].id : null };
  }

  ensureRoomsMigrated() {
    this.#lifecycle.ensureRoomsMigrated();
  }

  ensureMaintenanceRoom(input = {}) {
    const { defaultWorkspaceId = null } = input;
    return this.#ensureBuiltin(botMaintenanceRoomId, defaultWorkspaceId);
  }

  ensureSummonHubRoom() {
    return this.#ensureBuiltin(summonHubRoomId);
  }

  #ensureBuiltin(id, workspaceId) {
    const { create, room, changed } = this.#lifecycle.prepareBuiltin(id, workspaceId);
    if (create) return this.createRoom(create, 'user', { id });
    if (changed) this.emit('room', this.projectRoom(room));
    return this.projectRoom(room);
  }

  uniqueGroupTitle(baseTitle, excludeId = null) {
    return this.#lifecycle.uniqueGroupTitle(baseTitle, excludeId);
  }

  createRoom(input, actor, options = {}) {
    const { saved, openingMessage } = this.#lifecycle.create(input, actor, options, opening => {
      const { opening_message, room, actor, included, id, leadBotId, boundWorkspace, sourceRoomId } = opening;
      return opening_message != null
        ? this.#writer.opening(opening_message, room, actor, included, id, { sourceRoomId })
        : this.#writer.welcome(leadBotId, boundWorkspace, id);
    });
    const projection = this.#publishRoom(saved);
    if (openingMessage) this.emit('message', openingMessage);
    return projection;
  }

  #publishRoom(saved) {
    const room = this.projectRoom(saved);
    this.emit('room', room);
    return room;
  }

  configureRoom(id, input, actor) {
    return this.#publishRoom(this.#lifecycle.configure(id, input, actor));
  }

  archiveRoom(id, revision, actor) {
    return this.#publishRoom(this.#lifecycle.archive(id, revision, actor));
  }

  restoreRoom(id, revision, actor) {
    return this.#publishRoom(this.#lifecycle.restore(id, revision, actor));
  }

  deleteGroup(id, revision, actor) {
    return this.#lifecycle.deleteGroup(id, revision, actor);
  }

  attachmentRooms(id) {
    return this.#access.attachmentRooms(id);
  }

  attachment(id, actor) {
    return this.#access.requireAttachment(id, actor);
  }

  send(id, input, actor, options = {}) {
    id = idOf(id, 'room');
    actor = identity(actor).id;
    const clientId = input.clientId === undefined ? undefined : identifier(input.clientId, '客户端发送 ID');
    const callId = options.callId;
    let promptChanges;
    const result = this.store.transaction(() => {
      const card = normalizeCard(input.card ?? options.card);
      const excludeFromContext = Boolean(options.excludeFromContext || input.exclude_from_context);
      const room = actor === 'system' && (options.webhookNotify !== undefined || Boolean(card))
        ? this.store.get('rooms', id) || fail('会话不存在', 404)
        : this.room(id, actor);
      if (room.archivedAt) fail('该群聊已归档，请先移出归档后再发送消息', 409);
      const userName = this.currentUserName();
      const eventId = options.eventId || callId || randomUUID();
      const existing = rowMessage(this.messageRow.get(eventId), userName);
      if (existing) {
        if (existing.roomId !== id || existing.senderId !== actor || existing.callId !== callId) fail('发送身份已被占用', 409);
        return this.#writer.receipt(existing);
      }
      if (clientId) {
        const previous = rowMessage(this.#index.messageByClient.get(id, actor, clientId), userName);
        if (previous) return this.#writer.receipt(previous);
      }
      const draft = this.#writer.prepare({ input, actor, room, userName, id, card });
      const conflict = this.history.sequenceConflict(id, actor, options, userName);
      if (conflict) return conflict;
      const { message, taskId } = this.#writer.insert(draft, {
        id, actor, options, input, eventId, callId, clientId, card, excludeFromContext,
      });
      const { prompt, promptRes, awaitingReply } = draft;
      promptChanges = this.#prompts.applySend({ id, actor, userName, eventId, promptRes, prompt, taskId, awaitingReply });
      const saved = rowMessage(this.messageRow.get(message.id), userName);
      this.#writer.enqueue(saved, excludeFromContext, options);
      return this.#writer.receipt(saved);
    });
    if (!promptChanges) return result;
    const { updatedPromptMessage, supersededMessages, shouldEmitRoomState } = promptChanges;
    if (updatedPromptMessage) this.emit('message', updatedPromptMessage);
    for (const msg of supersededMessages) {
      if (!msg.internalOnly) this.emit('message', msg);
    }
    if (!result.message.internalOnly) this.emit('message', result.message);
    if (shouldEmitRoomState) this.emit('room', { id });
    return result;
  }

  closePrompts(roomId, items, options = {}) {
    const { by = 'platform', defaultReason = '已随对话翻篇', allowedSenderId = null } = options;
    if (!roomId || !Array.isArray(items) || !items.length) return [];
    const room = this.store.get('rooms', roomId);
    if (!room) return [];
    const closed = this.#prompts.close(roomId, items, this.currentUserName(), { by, defaultReason, allowedSenderId });
    if (!closed.length) return [];
    for (const msg of closed) {
      if (!msg.internalOnly) this.emit('message', msg);
    }
    this.emit('room', { id: roomId });
    return closed;
  }

  closeTaskPrompts(roomId, taskId, options = {}) {
    const { reason = '任务已结束', by = 'platform' } = options;
    if (!roomId || !taskId) return [];
    const open = this.listOpenPrompts(roomId);
    const matching = open
      .filter(item => item.task_id === taskId)
      .map(item => ({ message_id: item.message_id, reason }));
    if (!matching.length) return [];
    return this.closePrompts(roomId, matching, { by, defaultReason: reason });
  }

  latestVisibleMessage(roomId) {
    return rowMessage(this.latestMessage.get(roomId), this.currentUserName());
  }

  getMessage(messageId) {
    return rowMessage(this.messageRow.get(messageId), this.currentUserName());
  }

  updateMessageCard(messageId, cardPatch, { content = undefined } = {}) {
    if (!messageId || !cardPatch || typeof cardPatch !== 'object') return null;
    const updated = this.#writer.updateCard(messageId, cardPatch, content);
    if (updated && !updated.internalOnly) this.emit('message', updated);
    return updated;
  }

  ackMessage(roomId, messageId, botId, label = '收到') {
    if (!roomId || !messageId || !botId) return null;
    const updated = this.#writer.acknowledge(roomId, messageId, botId, label);
    if (updated && !updated.internalOnly) this.emit('message', updated);
    return updated;
  }

  dismissAwaitingReply(id, actor, options = {}) {
    const { taskId = null, messageId = null } = options;
    id = idOf(id, 'room');
    actor = identity(actor).id;
    const room = this.room(id, actor);
    const userName = this.currentUserName();
    const { updatedMessages, targetBotIds, latestReplyMsg, taskResult } =
      this.#prompts.dismissReplies(id, userName, { taskId, messageId });

    for (const msg of updatedMessages) {
      if (!msg.internalOnly) this.emit('message', msg);
    }
    this.emit('room', { id });

    const dismissed = updatedMessages.length + (taskResult.count || 0) > 0;
    const notice = dismissed ? dismissalNotice(room, targetBotIds, latestReplyMsg) : null;
    if (notice) this.send(id, notice, actor);

    return {
      room_id: id,
      dismissed,
      dismissed_messages: updatedMessages.length,
      dismissed_tasks: taskResult.count || 0,
      notified: Boolean(notice),
    };
  }

  receipt(id, clientId, actor) {
    id = idOf(id, 'room');
    actor = identity(actor).id;
    this.room(id, actor);
    const message = this.projectMessage(this.#index.messageByClient.get(id, actor, identifier(clientId, '客户端发送 ID')));
    if (!message) fail('尚无此发送记录', 404);
    return this.#writer.receipt(message);
  }
}
