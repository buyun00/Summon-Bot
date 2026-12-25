import { rowMessage, visibleToUserMessage } from './message-data.mjs';

export function dismissalNotice(room, targetBotIds, latestReplyMsg) {
  const mentions = [...targetBotIds].filter(botId =>
    botId && botId !== 'user' && botId !== 'system' && room.members.includes(botId));
  if (!mentions.length && room.lead_bot_id && room.members.includes(room.lead_bot_id)) {
    mentions.push(room.lead_bot_id);
  }
  if (!mentions.length) return null;
  return {
    text: '',
    details: '用户手动关闭了「等待回复」提示，表示暂时不想回复，请不要再等待用户回复或继续追问；若没有其他必须推进的工作请直接保持静默，不要再发送 awaiting_reply。',
    mentions,
    ...(latestReplyMsg ? { reply_to: { kind: 'event', id: latestReplyMsg.id } } : {}),
  };
}

export class RoomPrompts {
  constructor({ store, messageRow, projectMessage, roomTasks, dismissWaiting }) {
    this.store = store;
    this.messageRow = messageRow;
    this.projectMessage = projectMessage;
    this.roomTasks = roomTasks;
    this.dismissWaiting = dismissWaiting;
    store.db.exec(`CREATE INDEX IF NOT EXISTS messages_open_prompts ON records(json_extract(data,'$.roomId'))
      WHERE kind='messages' AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND json_extract(data,'$.prompt') IS NOT NULL AND json_extract(data,'$.promptAnswer') IS NULL`);
    this.recentVisibleMessages = store.db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND ${visibleToUserMessage}
      ORDER BY created_at DESC,rowid DESC LIMIT 25
    `);
    this.openPromptMessages = store.db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND json_extract(data,'$.prompt') IS NOT NULL
        AND json_extract(data,'$.promptAnswer') IS NULL
      ORDER BY rowid DESC LIMIT 12
    `);
  }

  open(room, userName) {
    if (!room?.id || room.archivedAt) return [];
    const recentRows = this.recentVisibleMessages.all(room.id);
    const recentMessages = recentRows.map(r => rowMessage(r, userName)).filter(Boolean);
    const answeredIds = new Set();
    let latestUserSeq = 0;
    for (const msg of recentMessages) {
      if (msg.senderId === 'user') {
        if (!msg.canvasDesign && (msg.sequence || 0) > latestUserSeq) latestUserSeq = msg.sequence || 0;
        const pid = msg.promptResponse?.prompt_message_id;
        if (pid) answeredIds.add(pid);
      }
    }
    const promptRows = this.openPromptMessages.all(room.id);
    const seenPromptIds = new Set();
    const unansweredPrompts = [];
    for (const row of promptRows) {
      const msg = rowMessage(row, userName);
      if (!msg || msg.senderId === 'user' || msg.senderId === 'system') continue;
      if (!msg.prompt?.questions?.length) continue;
      if (msg.promptAnswer || answeredIds.has(msg.id)) continue;
      if (seenPromptIds.has(msg.id)) continue;
      seenPromptIds.add(msg.id);
      unansweredPrompts.push(msg);
    }
    let openReply = null;
    for (const msg of recentMessages) {
      if (msg.senderId === 'user' || msg.senderId === 'system') continue;
      if (msg.prompt?.questions?.length) continue;
      if (msg.awaitingReply && (msg.sequence || 0) > latestUserSeq && !openReply) {
        openReply = msg;
      }
    }
    const rank = kind => (kind === 'secret' || kind === 'permission' || kind === 'confirm' ? 0 : 1);
    unansweredPrompts.sort((a, b) => {
      const dr = rank(a.prompt?.kind) - rank(b.prompt?.kind);
      if (dr !== 0) return dr;
      return (b.sequence || 0) - (a.sequence || 0);
    });
    const out = unansweredPrompts.slice(0, 6).map(msg => this.#promptItem(msg));
    if (openReply) out.push(this.#replyItem(openReply));
    return out;
  }

  #promptItem(msg) {
    const kind = msg.prompt?.kind || 'question';
    const title = String(msg.prompt?.title || msg.prompt?.questions?.[0]?.label || '').trim().slice(0, 80);
    const preview = String(msg.prompt?.description || msg.content || title).replace(/\s+/g, ' ').trim().slice(0, 140);
    const senderName = msg.senderName || this.store.get('platform-bots', msg.senderId)?.name || msg.senderId;
    return {
      kind,
      message_id: msg.id,
      sequence: msg.sequence || null,
      sender_id: msg.senderId,
      sender_name: senderName,
      title: title || (kind === 'confirm' ? '待你确认' : kind === 'permission' ? '权限确认' : kind === 'secret' ? '隐私输入' : '待你选择'),
      preview,
      content: String(msg.content || '').trim().slice(0, 1200),
      created_at: msg.createdAt || null,
      ...(msg.taskId ? { task_id: msg.taskId } : {}),
      prompt: msg.prompt,
    };
  }

  #replyItem(openReply) {
    const senderName = openReply.senderName || this.store.get('platform-bots', openReply.senderId)?.name || openReply.senderId;
    const preview = String(openReply.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return {
      kind: 'reply',
      message_id: openReply.id,
      sequence: openReply.sequence || null,
      sender_id: openReply.senderId,
      sender_name: senderName,
      title: `${senderName} 等你回复`,
      preview,
      content: String(openReply.content || '').trim().slice(0, 1200),
      created_at: openReply.createdAt || null,
      ...(openReply.taskId ? { task_id: openReply.taskId } : {}),
    };
  }

  pending(room, userName, precomputedOpen = null) {
    if (!room?.id || room.archivedAt) return [];
    const openItems = Array.isArray(precomputedOpen) ? precomputedOpen : this.open(room, userName);
    if (openItems.length) return openItems;
    const locked = this.roomTasks(room.id).filter(t => t && t.gate?.locked);
    if (!locked.length) return [];
    const top = locked[0];
    const senderId = top.owner_bot_id || room.lead_bot_id || null;
    const senderName = senderId ? (this.store.get('platform-bots', senderId)?.name || senderId) : null;
    return [{
      kind: 'task_waiting',
      message_id: top.origin_message_id || top.id,
      task_id: top.id,
      sequence: null,
      sender_id: senderId,
      sender_name: senderName,
      title: String(top.title || '待你确认').trim().slice(0, 80),
      preview: String(top.gate?.reason || top.waiting_reason || top.title || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      content: String(top.gate?.reason || top.waiting_reason || top.title || '').trim().slice(0, 600),
      created_at: top.updated_at || top.created_at || null,
    }];
  }

  close(roomId, items, userName, { by, defaultReason, allowedSenderId }) {
    const nowIso = new Date().toISOString();
    const closed = [];
    this.store.transaction(() => {
      for (const raw of items) {
        const msgId = typeof raw === 'string'
          ? raw.trim()
          : (typeof raw?.message_id === 'string' ? raw.message_id.trim() : typeof raw?.id === 'string' ? raw.id.trim() : '');
        if (!msgId) continue;
        const reason = (typeof raw === 'object' && typeof raw?.reason === 'string' && raw.reason.trim())
          ? raw.reason.trim().slice(0, 60)
          : defaultReason;
        const row = this.messageRow.get(msgId);
        if (!row) continue;
        const msg = rowMessage(row, userName);
        if (!msg || msg.roomId !== roomId || msg.senderId === 'user' || msg.senderId === 'system') continue;
        if (allowedSenderId && msg.senderId !== allowedSenderId) continue;
        if (msg.prompt?.questions?.length) {
          if (msg.promptAnswer) continue;
          this.store.save('messages', {
            id: msg.id,
            awaitingReply: false,
            promptAnswer: {
              by,
              answeredAt: nowIso,
              closed: true,
              reason,
              answers: [],
            },
          });
        } else if (msg.awaitingReply) {
          this.store.save('messages', { id: msg.id, awaitingReply: false });
        } else {
          continue;
        }
        const projected = this.projectMessage(this.messageRow.get(msg.id), userName);
        if (projected) closed.push(projected);
      }
    });
    return closed;
  }

  dismissReplies(id, userName, { taskId, messageId }) {
    const updatedMessages = [];
    const targetBotIds = new Set();
    let latestReplyMsg = null;

    this.store.transaction(() => {
      const rows = this.recentVisibleMessages.all(id);
      const messages = rows.map(r => rowMessage(r, userName)).filter(Boolean);
      let latestUserSeq = 0;
      for (const msg of messages) {
        if (msg.senderId === 'user' && !msg.canvasDesign && (msg.sequence || 0) > latestUserSeq) {
          latestUserSeq = msg.sequence || 0;
        }
      }
      for (const msg of messages) {
        if (msg.senderId === 'user' || msg.senderId === 'system') continue;
        if (msg.prompt?.questions?.length) continue;
        const matches = (msg.sequence || 0) > latestUserSeq || (Boolean(messageId) && msg.id === messageId);
        if (msg.awaitingReply && matches) {
          this.store.save('messages', { id: msg.id, awaitingReply: false });
          const projected = this.projectMessage(this.messageRow.get(msg.id), userName);
          if (projected) updatedMessages.push(projected);
          if (msg.senderId) targetBotIds.add(msg.senderId);
          if (!latestReplyMsg || (msg.sequence || 0) > (latestReplyMsg.sequence || 0)) {
            latestReplyMsg = msg;
          }
        }
      }
    });
    // A task failure must not undo message edits that have already committed.
    const taskResult = this.dismissWaiting(id, taskId);
    for (const botId of taskResult.botIds || []) targetBotIds.add(botId);
    return { updatedMessages, targetBotIds, latestReplyMsg, taskResult };
  }

  // Both answer and replacement edits belong to the insert transaction.
  applySend({ id, actor, userName, eventId, promptRes, prompt, taskId, awaitingReply }) {
    let updatedPromptMessage = null;
    const supersededMessages = [];
    let shouldEmitRoomState = false;
    if (promptRes) {
      this.store.save('messages', {
        id: promptRes.promptMsg.id,
        awaitingReply: false,
        promptAnswer: {
          by: actor,
          messageId: eventId,
          answeredAt: new Date().toISOString(),
          ...(promptRes.value.skipped ? { skipped: true } : {}),
          ...(promptRes.value.secret_delivery ? { secret_delivery: promptRes.value.secret_delivery } : {}),
          answers: promptRes.value.answers,
        },
      });
      updatedPromptMessage = this.projectMessage(this.messageRow.get(promptRes.promptMsg.id), userName);
      shouldEmitRoomState = true;
    }
    if (actor !== 'user' && actor !== 'system' && prompt) {
      const nowIso = new Date().toISOString();
      for (const row of this.openPromptMessages.all(id)) {
        const prev = rowMessage(row, userName);
        if (!prev || prev.id === eventId || prev.promptAnswer) continue;
        const sameSender = prev.senderId === actor;
        const sameTask = Boolean(taskId && prev.taskId === taskId);
        if (!sameSender && !sameTask) continue;
        this.store.save('messages', {
          id: prev.id,
          awaitingReply: false,
          promptAnswer: {
            by: actor,
            answeredAt: nowIso,
            closed: true,
            reason: '已由新提问替代',
            answers: [],
          },
        });
        const projected = this.projectMessage(this.messageRow.get(prev.id), userName);
        if (projected) supersededMessages.push(projected);
      }
      for (const row of this.recentVisibleMessages.all(id)) {
        const prev = rowMessage(row, userName);
        if (!prev || prev.id === eventId || prev.prompt?.questions?.length || !prev.awaitingReply) continue;
        if (prev.senderId !== actor && !(taskId && prev.taskId === taskId)) continue;
        this.store.save('messages', { id: prev.id, awaitingReply: false });
        const projected = this.projectMessage(this.messageRow.get(prev.id), userName);
        if (projected) supersededMessages.push(projected);
      }
    }
    if (actor === 'user' || prompt || awaitingReply || supersededMessages.length) {
      shouldEmitRoomState = true;
    }
    return { updatedPromptMessage, supersededMessages, shouldEmitRoomState };
  }
}
