import { fail } from '../shared/validation.mjs';
import { idOf, identity } from '../platform/contract.mjs';
import { groupLeadRole } from '../bot-management/roles.mjs';
import { identifier, messageEvent, roomActivity, rowMessage } from './message-data.mjs';

// Room activity uses SQLite row sequence. Presentation order by creation time belongs to MessageIndex.
export class RoomHistory {
  constructor({ store, messageRow, requireRoom, currentUserName, canReadEvent, emit }) {
    this.store = store;
    this.messageRow = messageRow;
    this.requireRoom = requireRoom;
    this.currentUserName = currentUserName;
    this.canReadEvent = canReadEvent;
    this.emit = emit;
    this.messageSummaryRows = store.db.prepare(`
      SELECT data FROM records
      WHERE kind='room-message-summaries' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.messageId')=?
      ORDER BY rowid
    `);
    this.publicMessages = store.db.prepare(`
      SELECT rowid AS sequence,data FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=?
      AND rowid>? AND rowid<=? ORDER BY rowid
    `);
    store.db.exec(`CREATE INDEX IF NOT EXISTS room_observation_activity ON records(json_extract(data,'$.roomId')) WHERE ${roomActivity}`);
    const roomRange = `FROM records WHERE ${roomActivity} AND json_extract(data,'$.roomId')=?`;
    this.lastActivity = store.db.prepare(`SELECT id,rowid AS sequence ${roomRange} ORDER BY rowid DESC LIMIT 1`);
    this.lastSavedMessage = store.db.prepare(`SELECT id,rowid AS sequence FROM records
      WHERE ${roomActivity} AND json_extract(data,'$.roomId')=? AND kind='messages' ORDER BY rowid DESC LIMIT 1`);
    this.lastMessageChange = store.db.prepare(`SELECT updated_at FROM records WHERE kind='messages'
      AND json_extract(data,'$.roomId')=? ORDER BY updated_at DESC LIMIT 1`);
    this.activityRange = store.db.prepare(`SELECT kind,rowid AS sequence,data ${roomRange}
      AND rowid>? AND rowid<=? AND (kind='messages' OR rowid>?) ORDER BY rowid`);
    this.countMessage = store.db.prepare(`SELECT rowid AS sequence,data ${roomRange}
      AND kind='messages' AND rowid>? AND json_extract(data,'$.senderId') NOT IN ('system',?)
      ORDER BY rowid LIMIT 1 OFFSET ?`);
  }

  range(id, after, end, userName) {
    const rows = this.publicMessages.all(id, after, end);
    const messages = rows.map(row => rowMessage(row, userName));
    return this.#filterContextMessages(id, messages, userName);
  }

  #filterContextMessages(roomId, messages, userName) {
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

  sequenceConflict(id, actor, options, userName) {
    if (actor !== 'user' && Number.isSafeInteger(options.expectedSequence)) {
      const latestSeq = this.lastSavedMessage.get(id)?.sequence ?? 0;
      if (latestSeq > options.expectedSequence) {
        const ownCalls = options.ownRunCallIds instanceof Set ? options.ownRunCallIds : new Set();
        const newer = this.publicMessages.all(id, options.expectedSequence, latestSeq)
          .map(row => rowMessage(row, userName))
          .filter(msg => !msg.excludeFromContext && !(msg.senderId === actor && msg.callId && ownCalls.has(msg.callId)));
        if (newer.length) {
          return {
            sent: false,
            status: 'room_sequence_changed',
            expected_sequence: options.expectedSequence,
            latest_sequence: latestSeq,
            new_messages: newer.slice(-8).map(msg => ({
              id: msg.id,
              sequence: msg.sequence,
              sender_id: msg.senderId,
              author: msg.author,
              text: msg.content.slice(0, 8000),
              ...(msg.details ? { details: msg.details.slice(0, 8000) } : {}),
              ...(msg.internalOnly ? { internal_only: true } : {}),
              reply_to: msg.replyTo,
              mentions: msg.mentions,
              created_at: msg.createdAt,
            })),
            guidance: 'New room messages arrived while you were composing. Read them carefully: if the question is already fully answered and no correction or delta is needed, stay silent; otherwise send only the concise delta or correction.',
          };
        }
      }
    }
    return null;
  }

  advanceSummary(roomId, actor, previous, through, summary, meta = null) {
    return this.store.transaction(() => {
      const isPlatform = actor === 'platform' || actor?.kind === 'platform';
      if (isPlatform) {
        if (!this.store.get('rooms', roomId)) fail('会话不存在', 404);
      } else {
        this.requireRoom(roomId, actor);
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
      this.requireRoom(roomId, botId);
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

  start(roomId, work_start) {
    const through = this.lastSavedMessage.get(roomId) ?? null;
    const room = this.store.get('rooms', roomId);
    const hasLead = Boolean(room?.lead_bot_id) || (room?.members || []).some(member =>
      member !== 'user' && this.store.get('platform-bots', member)?.built_in_role?.id === groupLeadRole);
    return { through, start_sequence: through?.sequence ?? 0, work_start, first_user: !through && !hasLead, pending: null };
  }

  observationPage(roomId, context, after, until, workStart, limit = 64) {
    this.requireRoom(roomId, context.actor);
    const userName = this.currentUserName();
    const events = [];
    for (const row of this.activityRange.iterate(roomId, after, until, workStart)) {
      const event = row.kind === 'messages' ? messageEvent(rowMessage(row, userName)) : { ...JSON.parse(row.data), sequence: row.sequence };
      if (!this.canReadEvent(event, context)) continue;
      if (events.length === limit) return { events, more: true };
      events.push(event);
    }
    return { events, more: false };
  }
}
