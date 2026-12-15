import { fail } from '../shared/validation.mjs';
import { idOf, identity } from '../platform/contract.mjs';
import { userDisplayName } from '../platform/user-profile.mjs';
import { botMaintenanceRoomId, groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import { identifier, VALID_INITIATIVE_POLICIES, VALID_ROOM_PRESENTATIONS, migrateLegacyRoomPolicy, normalizeCard, roomActivity, visibleToUserMessage, rowMessage, messageEvent } from './message-data.mjs';
import * as promptState from './prompt-state.mjs';
import * as roomLifecycle from './room-lifecycle.mjs';
import * as outgoing from './message-send.mjs';

export { isInternalOnlyMessage, messageEvent } from './message-data.mjs';

function prepareMessageQueries(service, store) {
  service.messageSummaryRows = store.db.prepare(`
    SELECT data FROM records
    WHERE kind='room-message-summaries' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.messageId')=?
    ORDER BY rowid
  `);
  service.roomMessages = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY created_at,rowid
  `);
  service.publicMessages = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=?
    AND rowid>? AND rowid<=? ORDER BY rowid
  `);
  service.messagePage = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND (? IS NULL OR (created_at,rowid)<(?,?))
    ORDER BY created_at DESC,rowid DESC LIMIT ?
  `);
  service.userMessagePage = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND ${visibleToUserMessage}
      AND (? IS NULL OR (created_at,rowid)<(?,?))
    ORDER BY created_at DESC,rowid DESC LIMIT ?
  `);
  service.latestMessage = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.promptResponse') IS NULL
      AND ${visibleToUserMessage}
    ORDER BY created_at DESC,rowid DESC LIMIT 1
  `);
  service.recentVisibleMessages = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND ${visibleToUserMessage}
    ORDER BY created_at DESC,rowid DESC LIMIT 25
  `);
  service.openPromptMessages = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records
    WHERE kind='messages' AND json_extract(data,'$.roomId')=?
      AND json_extract(data,'$.prompt') IS NOT NULL
      AND json_extract(data,'$.promptAnswer') IS NULL
    ORDER BY rowid DESC LIMIT 12
  `);
  service.messageRow = store.db.prepare("SELECT rowid AS sequence,created_at,data FROM records WHERE kind='messages' AND id=?");
  service.sentReply = store.db.prepare(`SELECT rowid AS sequence,data FROM records WHERE kind='messages'
    AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')=? AND json_extract(data,'$.replyTo')=?
    ORDER BY rowid LIMIT 1`);
  store.db.exec(`CREATE INDEX IF NOT EXISTS room_observation_activity ON records(json_extract(data,'$.roomId')) WHERE ${roomActivity}`);
  const roomRange = `FROM records WHERE ${roomActivity} AND json_extract(data,'$.roomId')=?`;
  service.lastActivity = store.db.prepare(`SELECT id,rowid AS sequence ${roomRange} ORDER BY rowid DESC LIMIT 1`);
  service.lastSavedMessage = store.db.prepare(`SELECT id,rowid AS sequence FROM records
    WHERE ${roomActivity} AND json_extract(data,'$.roomId')=? AND kind='messages' ORDER BY rowid DESC LIMIT 1`);
  service.lastMessageChange = store.db.prepare(`SELECT updated_at FROM records WHERE kind='messages'
    AND json_extract(data,'$.roomId')=? ORDER BY updated_at DESC LIMIT 1`);
  service.activityRange = store.db.prepare(`SELECT kind,rowid AS sequence,data ${roomRange}
    AND rowid>? AND rowid<=? AND (kind='messages' OR rowid>?) ORDER BY rowid`);
  service.countMessage = store.db.prepare(`SELECT rowid AS sequence,data ${roomRange}
    AND kind='messages' AND rowid>? AND json_extract(data,'$.senderId') NOT IN ('system',?)
    ORDER BY rowid LIMIT 1 OFFSET ?`);
  service.messageByClient = store.db.prepare(`
    SELECT rowid AS sequence,data FROM records WHERE kind='messages'
    AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')=? AND json_extract(data,'$.clientId')=?
    ORDER BY created_at,rowid LIMIT 1
  `);
  service.attachmentMessages = store.db.prepare(`
    SELECT DISTINCT json_extract(records.data,'$.roomId') AS roomId
    FROM records,json_each(records.data,'$.attachments') AS attachment
    WHERE records.kind='messages' AND json_extract(attachment.value,'$.id')=?
      AND COALESCE(json_extract(attachment.value,'$.grants_room_access'),1)=1
  `);
}

export class ChatroomService {
  constructor({ store, manager, attachments, platform, emit = () => {}, redact = null }) {
    Object.assign(this, { store, manager, attachments, platform, emit, redact });
    store.db.exec(`
      CREATE INDEX IF NOT EXISTS records_room ON records(kind,json_extract(data,'$.roomId'),created_at);
      CREATE INDEX IF NOT EXISTS room_message_sequence ON records(kind) WHERE kind='messages';
      CREATE INDEX IF NOT EXISTS room_message_updated ON records(json_extract(data,'$.roomId'),updated_at) WHERE kind='messages';
      CREATE INDEX IF NOT EXISTS records_message_client ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.senderId'),json_extract(data,'$.clientId')
      ) WHERE kind='messages' AND json_extract(data,'$.clientId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_room_summary ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.messageId')
      ) WHERE kind='room-message-summaries';
      CREATE INDEX IF NOT EXISTS records_room_reply ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.senderId'),json_extract(data,'$.replyTo')
      ) WHERE kind='messages' AND json_extract(data,'$.replyTo') IS NOT NULL;
    `);
    prepareMessageQueries(this, store);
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
    return userDisplayName(this.platform?.dataRoot);
  }

  hasUnansweredMessagePrompt(roomId, userName = undefined) {
    return promptState.hasUnansweredMessagePrompt(this, roomId, userName);
  }

  listOpenPromptsForRoom(room, userName = undefined) {
    return promptState.listOpenPromptsForRoom(this, room, userName);
  }

  listOpenPrompts(roomId, userName = undefined) {
    return promptState.listOpenPrompts(this, roomId, userName);
  }

  pendingPromptsForRoom(room, userName = undefined, options = {}) {
    return promptState.pendingPromptsForRoom(this, room, userName, options);
  }

  pendingPromptForRoom(room, userName = undefined, options = {}) {
    return promptState.pendingPromptForRoom(this, room, userName, options);
  }

  ensureRoomsMigrated() {
    if (this._roomsMigrated) return;
    this._roomsMigrated = true;
    try {
      this.store.transaction(() => {
        for (const room of this.store.list('rooms')) {
          if (room.proactivity_tier === undefined && VALID_INITIATIVE_POLICIES.has(room.initiative_policy) && VALID_ROOM_PRESENTATIONS.has(room.room_presentation)) {
            continue;
          }
          const { initiative_policy, room_presentation } = migrateLegacyRoomPolicy(room);
          const { proactivity_tier: _dropped, ...rest } = room;
          this.store.replace('rooms', { ...rest, initiative_policy, room_presentation });
        }
      });
    } catch {}
  }

  projectRoom(room, userName = this.currentUserName()) {
    this.ensureRoomsMigrated();
    const { id, name, members, mode, pins, revision, createdAt, updatedAt, lead_bot_id, archivedAt, auto_title_pending, origin_room } = room;
    const { initiative_policy, room_presentation } = migrateLegacyRoomPolicy(room);
    const pendingPrompts = this.pendingPromptsForRoom(room, userName);
    const pendingPrompt = pendingPrompts.length ? { ...pendingPrompts[0], count: pendingPrompts.length } : null;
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
      workspace: room.workspace ?? null, revision, createdAt, updatedAt,
      lastMessage: rowMessage(this.latestMessage.get(id), userName) };
  }

  projectMessage(row, userName = this.currentUserName()) {
    const message = rowMessage(row, userName);
    if (!message) return null;
    if (!message.senderName && message.senderId && message.senderId !== 'user' && message.senderId !== 'system') {
      const live = this.store.get('platform-bots', message.senderId);
      message.senderName = live?.name || this.manager.deletedName(message.senderId) || null;
    }
    message.attachments = message.attachments.map(file => {
      if (!file.url) return file;
      if (file.url.startsWith('/api/files/')) {
        const stored = this.platform.files.get(file.id);
        return stored ? file : { ...file, unavailable: true };
      }
      const stored = this.attachments.find(file.id);
      return stored ? file : { ...file, unavailable: true };
    });
    return message;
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
    return this.messagePage.all(room.id, null, null, null, limit).map(row => rowMessage(row, userName));
  }

  replyBy(roomId, senderId, eventId) {
    return rowMessage(this.sentReply.get(roomId, senderId, eventId), this.currentUserName());
  }

  repliesTo(roomId, eventId) {
    const userName = this.currentUserName();
    return this.store.db.prepare(`SELECT rowid AS sequence,data FROM records WHERE kind='messages'
      AND json_extract(data,'$.roomId')=? AND (json_extract(data,'$.replyTo')=? OR json_extract(data,'$.originMessageId')=?)
      ORDER BY rowid`).all(roomId, eventId, eventId).map(row => rowMessage(row, userName));
  }

  latestSequence(roomId) {
    return this.lastSavedMessage.get(roomId)?.sequence ?? 0;
  }

  messageEventFor(message) {
    return messageEvent(message);
  }

  filterContextMessages(roomId, messages, userName) {
    if (!messages.length) return messages;
    const referencedIds = new Set();
    for (const msg of messages) {
      if (!msg.excludeFromContext && msg.replyTo) referencedIds.add(msg.replyTo);
    }
    const kept = [];
    const seenIds = new Set();
    for (const msg of messages) {
      if (msg.excludeFromContext && !referencedIds.has(msg.id)) continue;
      kept.push(msg);
      seenIds.add(msg.id);
    }
    // If a non-excluded message explicitly replied to an older passive card before the current range,
    // pull that card in right before the reply so the Bot understands what card the user is asking about.
    const missingRefs = [...referencedIds].filter(refId => !seenIds.has(refId));
    if (missingRefs.length) {
      const extra = [];
      for (const refId of missingRefs) {
        const refMsg = rowMessage(this.messageRow.get(refId), userName);
        if (refMsg && refMsg.roomId === roomId && refMsg.excludeFromContext) extra.push(refMsg);
      }
      if (extra.length) {
        return [...extra, ...kept].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
      }
    }
    return kept;
  }

  publicHistory(id, actor, end = this.observationEnd(id, actor)) {
    this.room(id, actor);
    const stored = this.store.get('room-public-history', id);
    const summary = stored && stored.sequence <= end ? stored : null;
    const userName = this.currentUserName();
    const raw = this.publicMessages.all(id, summary?.sequence ?? 0, end).map(row => rowMessage(row, userName));
    const messages = this.filterContextMessages(id, raw, userName);
    return { summary, messages, end };
  }

  publicMessagesRange(id, actor, afterSequence = 0, end = this.observationEnd(id, actor)) {
    this.room(id, actor);
    const userName = this.currentUserName();
    const raw = end > afterSequence ? this.publicMessages.all(id, afterSequence, end).map(row => rowMessage(row, userName)) : [];
    const messages = this.filterContextMessages(id, raw, userName);
    return { messages, end };
  }

  publicHistoryForPlatform(roomId, latest = this.lastSavedMessage.get(roomId), summary = this.store.get('room-public-history', roomId) || null) {
    const room = this.store.get('rooms', roomId);
    if (!room) return null;
    const end = latest?.sequence ?? 0;
    const userName = this.currentUserName();
    const raw = end > (summary?.sequence ?? 0)
      ? this.publicMessages.all(roomId, summary?.sequence ?? 0, end).map(row => rowMessage(row, userName))
      : [];
    const messages = this.filterContextMessages(roomId, raw, userName);
    return { room, summary, messages, end, latest };
  }

  savePublicSummary(roomId, actor, previous, through, summary, meta = null) {
    return this.store.transaction(() => {
      const isPlatform = actor === 'platform' || actor?.kind === 'platform';
      if (isPlatform) {
        if (!this.store.get('rooms', roomId)) fail('会话不存在', 404);
      } else {
        this.room(roomId, actor);
      }
      const current = this.store.get('room-public-history', roomId);
      if ((current?.through ?? null) !== (previous?.through ?? null)) return current;
      const row = this.messageRow.get(through);
      if (!row || rowMessage(row).roomId !== roomId || row.sequence <= (current?.sequence ?? 0))
        fail('群公共摘要的原文位置已经变化', 409);
      const next = {
        id: roomId,
        through,
        sequence: row.sequence,
        summary,
        time: Date.now(),
        ...(meta && typeof meta === 'object' ? {
          ...(meta.lastDreamAt ? { lastDreamAt: meta.lastDreamAt } : {}),
          ...(Number.isSafeInteger(meta.dreamCount) ? { dreamCount: meta.dreamCount } : {}),
          ...(Array.isArray(meta.updatedKnowledgePaths) ? { updatedKnowledgePaths: meta.updatedKnowledgePaths } : {}),
          ...(meta.updatedHostProfile !== undefined ? { updatedHostProfile: Boolean(meta.updatedHostProfile) } : {}),
        } : {}),
      };
      return this.store.save('room-public-history', next);
    });
  }

  saveMessageSummary(roomId, messageId, botId, summary) {
    roomId = idOf(roomId, 'room');
    messageId = identifier(messageId, '消息 ID');
    botId = identity(botId).id;
    let text = typeof summary === 'string' ? summary.replace(/\s+/g, ' ').trim() : '';
    const saved = this.store.transaction(() => {
      const message = rowMessage(this.messageRow.get(messageId));
      if (message?.roomId !== roomId) return null;
      this.room(roomId, botId);
      const missingNames = (message.attachments ?? []).map(file => file.name).filter(name => name && !text.includes(name));
      if (missingNames.length) {
        const suffix = `附件${missingNames.map(name => `「${name}」`).join('、')}`;
        text = text ? `${text} ${suffix}` : suffix;
      }
      if (!text && message.references?.length) text = `附有 ${message.references.length} 项引用`;
      text = text.slice(0, 240);
      if (!text) return null;
      const id = JSON.stringify([roomId, messageId, botId]);
      const updated_at = new Date().toISOString();
      return this.store.save('room-message-summaries', { id, roomId, messageId, bot_id: botId, summary: text, updated_at });
    });
    if (saved) this.emit('delivery');
    return saved;
  }

  messageSummaries(roomId, messageIds) {
    const result = {};
    if (!Array.isArray(messageIds) || !messageIds.length) return result;
    for (const messageId of messageIds) {
      const rows = this.messageSummaryRows.all(roomId, messageId);
      if (!rows.length) continue;
      result[messageId] = rows.map(row => {
        const { bot_id, summary, updated_at } = JSON.parse(row.data);
        return { bot_id, summary, updated_at };
      });
    }
    return result;
  }

  observationEnd(roomId, botId) {
    this.room(roomId, botId);
    return this.lastActivity.get(roomId)?.sequence ?? 0;
  }

  observationStart(roomId, botId) {
    const work_start = this.observationEnd(roomId, botId);
    const through = this.lastSavedMessage.get(roomId) ?? null;
    const room = this.store.get('rooms', roomId);
    const hasLead = Boolean(room?.lead_bot_id) || (room?.members || []).some(member =>
      member !== 'user' && this.store.get('platform-bots', member)?.built_in_role?.id === groupLeadRole);
    return { through, start_sequence: through?.sequence ?? 0, work_start, first_user: !through && !hasLead, pending: null };
  }

  countedMessage(roomId, botId, after, count) {
    this.room(roomId, botId);
    return rowMessage(this.countMessage.get(roomId, after, botId, count - 1), this.currentUserName());
  }

  observationPage(roomId, context, after, until, workStart, limit = 64) {
    this.room(roomId, context.actor);
    const userName = this.currentUserName();
    const events = [];
    for (const row of this.activityRange.iterate(roomId, after, until, workStart)) {
      const event = row.kind === 'messages' ? messageEvent(rowMessage(row, userName)) : { ...JSON.parse(row.data), sequence: row.sequence };
      if (!this.platform.canReadEvent(event, context)) continue;
      if (events.length === limit) return { events, more: true };
      events.push(event);
    }
    return { events, more: false };
  }

  read({ ref, cursor, limit = 40 }, actor, options = {}) {
    if (ref?.kind === 'event') {
      const row = this.messageRow.get(ref.id);
      const event = this.projectMessage(row);
      if (!event) fail('消息不存在', 404);
      const actorId = identity(actor).id;
      const raw = JSON.parse(row.data);
      const shared = Array.isArray(raw.shared_rooms) && raw.shared_rooms.some(rid => {
        const sharedRoom = this.store.get('rooms', rid);
        return sharedRoom && (actorId === 'user' || sharedRoom.members.includes(actorId));
      });
      if (!shared) this.room(event.roomId, actor, options);
      return event;
    }
    if (ref?.kind !== 'room') fail('需要会话或消息引用');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('消息页大小须为 1 至 100');
    const room = this.room(ref.id, actor, options);
    const before = cursor == null ? null : this.messageRow.get(identifier(cursor, '消息游标'));
    if (cursor != null && (!before || rowMessage(before).roomId !== room.id)) fail('消息游标已失效', 409);
    const pageQuery = identity(actor).kind === 'user' ? this.userMessagePage : this.messagePage;
    const rows = pageQuery.all(room.id, before?.sequence ?? null, before?.created_at ?? null, before?.sequence ?? null, limit + 1);
    const userName = this.currentUserName();
    const messages = rows.slice(0, limit).map(row => this.projectMessage(row, userName)).reverse();
    return { room: this.projectRoom(room, userName), messages, cursor: rows.length > limit ? messages[0].id : null };
  }

  validateMembers(members, actor) {
    return roomLifecycle.validateMembers(this, members, actor);
  }

  ensureMaintenanceRoom(input = {}) {
    return roomLifecycle.ensureMaintenanceRoom(this, input);
  }

  ensureSummonHubRoom() {
    return roomLifecycle.ensureSummonHubRoom(this);
  }

  findDuplicateGroup(name, excludeId = null) {
    return roomLifecycle.findDuplicateGroup(this, name, excludeId);
  }

  uniqueGroupTitle(baseTitle, excludeId = null) {
    return roomLifecycle.uniqueGroupTitle(this, baseTitle, excludeId);
  }

  createRoom(input, actor, options = {}) {
    return roomLifecycle.createRoom(this, input, actor, options);
  }

  configureRoom(id, input, actor) {
    return roomLifecycle.configureRoom(this, id, input, actor);
  }

  archiveRoom(id, revision, actor) {
    return roomLifecycle.archiveRoom(this, id, revision, actor);
  }

  restoreRoom(id, revision, actor) {
    return roomLifecycle.restoreRoom(this, id, revision, actor);
  }

  deleteGroup(id, revision, actor) {
    return roomLifecycle.deleteGroup(this, id, revision, actor);
  }

  assertShareable(ref, room, actor, members = room.members) {
    if (ref.kind === 'event') {
      const message = rowMessage(this.messageRow.get(ref.id), this.currentUserName());
      if (message?.roomId === room.id) return message;
    }
    return this.platform.assertShareable(ref, { actor, room, members });
  }

  attachmentRooms(id) {
    return this.attachmentMessages.all(id).map(row => this.store.get('rooms', row.roomId)).filter(Boolean);
  }

  attachment(id, actor) {
    actor = identity(actor).id;
    const file = this.attachments.get(id);
    const owned = file.ownerId === actor;
    const shared = this.attachmentRooms(id).some(room => room.members.includes(actor));
    if (!owned && !shared) fail('无权读取这个附件', 403);
    return file;
  }

  send(id, input, actor, options = {}) {
    return outgoing.send(this, id, input, actor, options);
  }

  closePrompts(roomId, items, options = {}) {
    return promptState.closePrompts(this, roomId, items, options);
  }

  closeTaskPrompts(roomId, taskId, options = {}) {
    return promptState.closeTaskPrompts(this, roomId, taskId, options);
  }

  latestVisibleMessage(roomId) {
    return rowMessage(this.latestMessage.get(roomId), this.currentUserName());
  }

  getMessage(messageId) {
    return rowMessage(this.messageRow.get(messageId), this.currentUserName());
  }

  updateMessageCard(messageId, cardPatch, { content = undefined } = {}) {
    if (!messageId || !cardPatch || typeof cardPatch !== 'object') return null;
    const userName = this.currentUserName();
    let updated = null;
    this.store.transaction(() => {
      const row = this.messageRow.get(messageId);
      if (!row) return;
      const existing = JSON.parse(row.data);
      if (!existing?.card) return;
      const mergedCard = normalizeCard({ ...existing.card, ...cardPatch });
      const patch = { id: messageId, card: mergedCard };
      if (typeof content === 'string') patch.content = content.slice(0, 16000);
      this.store.save('messages', patch);
      updated = this.projectMessage(this.messageRow.get(messageId), userName);
    });
    if (updated && !updated.internalOnly) this.emit('message', updated);
    return updated;
  }

  ackMessage(roomId, messageId, botId, label = '收到') {
    if (!roomId || !messageId || !botId) return null;
    let updated = null;
    this.store.transaction(() => {
      const row = this.messageRow.get(messageId);
      if (!row) return;
      const msg = JSON.parse(row.data);
      if (msg.roomId !== roomId || msg.senderId === botId) return;
      const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
      // User messages are acknowledged by any Bot whose fast-read routes them into its main run;
      // Bot-to-bot messages stay quiet unless explicitly @mentioned to avoid noisy receipt spam.
      if (msg.senderId !== 'user' && !mentions.includes(botId)) return;
      const current = Array.isArray(msg.acks) ? msg.acks : [];
      if (current.some(item => item && item.botId === botId)) return;
      const nextAcks = [...current, { botId, label: String(label || '收到').slice(0, 16), at: new Date().toISOString() }];
      this.store.save('messages', { id: messageId, acks: nextAcks });
      updated = this.projectMessage(this.messageRow.get(messageId));
    });
    if (updated && !updated.internalOnly) this.emit('message', updated);
    return updated;
  }

  dismissAwaitingReply(id, actor, options = {}) {
    return promptState.dismissAwaitingReply(this, id, actor, options);
  }

  messageReceipt(message) {
    return { message, deliveries: this.platform.messageDeliveries(message.id) };
  }

  receipt(id, clientId, actor) {
    id = idOf(id, 'room');
    actor = identity(actor).id;
    this.room(id, actor);
    const message = this.projectMessage(this.messageByClient.get(id, actor, identifier(clientId, '客户端发送 ID')));
    if (!message) fail('尚无此发送记录', 404);
    return this.messageReceipt(message);
  }
}
