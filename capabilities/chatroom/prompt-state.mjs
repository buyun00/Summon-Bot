import { idOf, identity } from '../platform/contract.mjs';
import { rowMessage } from './message-data.mjs';

export function hasUnansweredMessagePrompt(service, roomId, userName = service.currentUserName()) {
  if (!roomId) return false;
  const room = service.store.get('rooms', roomId);
  if (!room || room.archivedAt) return false;
  const pending = service.pendingPromptForRoom(room, userName, { includeTaskFallback: false });
  return Boolean(pending);
}

export function listOpenPromptsForRoom(service, room, userName = service.currentUserName()) {
  if (!room?.id || room.archivedAt) return [];
  const recentRows = service.recentVisibleMessages.all(room.id);
  const recentMessages = recentRows.map(r => rowMessage(r, userName)).filter(Boolean);
  const answeredIds = new Set();
  let latestUserSeq = 0;
  for (const msg of recentMessages) {
    if (msg.senderId === 'user') {
      if ((msg.sequence || 0) > latestUserSeq) latestUserSeq = msg.sequence || 0;
      const pid = msg.promptResponse?.prompt_message_id;
      if (pid) answeredIds.add(pid);
    }
  }
  const promptRows = service.openPromptMessages.all(room.id);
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
  const out = [];
  for (const msg of unansweredPrompts.slice(0, 6)) {
    const kind = msg.prompt?.kind || 'question';
    const title = String(msg.prompt?.title || msg.prompt?.questions?.[0]?.label || '').trim().slice(0, 80);
    const preview = String(msg.prompt?.description || msg.content || title).replace(/\s+/g, ' ').trim().slice(0, 140);
    const senderName = msg.senderName || service.store.get('platform-bots', msg.senderId)?.name || msg.senderId;
    out.push({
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
    });
  }
  if (openReply) {
    const senderName = openReply.senderName || service.store.get('platform-bots', openReply.senderId)?.name || openReply.senderId;
    const preview = String(openReply.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    out.push({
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
    });
  }
  return out;
}

export function listOpenPrompts(service, roomId, userName = service.currentUserName()) {
  if (!roomId) return [];
  const room = service.store.get('rooms', roomId);
  if (!room || room.archivedAt) return [];
  return service.listOpenPromptsForRoom(room, userName);
}

export function pendingPromptsForRoom(service, room, userName = service.currentUserName(), { includeTaskFallback = true } = {}) {
  if (!room?.id || room.archivedAt) return [];
  const openItems = service.listOpenPromptsForRoom(room, userName);
  if (openItems.length) return openItems;
  if (includeTaskFallback && service.platform?.tasks?.rawForRoom) {
    const lockedTasks = service.platform.tasks.rawForRoom(room.id).filter(t => t && t.gate?.locked);
    if (lockedTasks.length) {
      const top = lockedTasks[0];
      const senderId = top.owner_bot_id || room.lead_bot_id || null;
      const senderName = senderId ? (service.store.get('platform-bots', senderId)?.name || senderId) : null;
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
  }
  return [];
}

export function pendingPromptForRoom(service, room, userName = service.currentUserName(), { includeTaskFallback = true } = {}) {
  const items = service.pendingPromptsForRoom(room, userName, { includeTaskFallback });
  if (!items.length) return null;
  return { ...items[0], count: items.length };
}

export function closePrompts(service, roomId, items, { by = 'platform', defaultReason = '已随对话翻篇', allowedSenderId = null } = {}) {
  if (!roomId || !Array.isArray(items) || !items.length) return [];
  const room = service.store.get('rooms', roomId);
  if (!room) return [];
  const userName = service.currentUserName();
  const nowIso = new Date().toISOString();
  const closed = [];
  const affectedTaskIds = new Set();
  service.store.transaction(() => {
    for (const raw of items) {
      const msgId = typeof raw === 'string'
        ? raw.trim()
        : (typeof raw?.message_id === 'string' ? raw.message_id.trim() : typeof raw?.id === 'string' ? raw.id.trim() : '');
      if (!msgId) continue;
      const reason = (typeof raw === 'object' && typeof raw?.reason === 'string' && raw.reason.trim())
        ? raw.reason.trim().slice(0, 60)
        : defaultReason;
      const row = service.messageRow.get(msgId);
      if (!row) continue;
      const msg = rowMessage(row, userName);
      if (!msg || msg.roomId !== roomId || msg.senderId === 'user' || msg.senderId === 'system') continue;
      if (allowedSenderId && msg.senderId !== allowedSenderId) continue;
      if (msg.prompt?.questions?.length) {
        if (msg.promptAnswer) continue;
        service.store.save('messages', {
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
        const projected = service.projectMessage(service.messageRow.get(msg.id), userName);
        if (projected) closed.push(projected);
        if (msg.taskId) affectedTaskIds.add(msg.taskId);
      } else if (msg.awaitingReply) {
        service.store.save('messages', { id: msg.id, awaitingReply: false });
        const projected = service.projectMessage(service.messageRow.get(msg.id), userName);
        if (projected) closed.push(projected);
        if (msg.taskId) affectedTaskIds.add(msg.taskId);
      }
    }
  });
  if (!closed.length) return [];
  for (const msg of closed) {
    if (!msg.internalOnly) service.emit('message', msg);
  }
  service.emit('room', { id: roomId });
  return closed;
}

export function closeTaskPrompts(service, roomId, taskId, { reason = '任务已结束', by = 'platform' } = {}) {
  if (!roomId || !taskId) return [];
  const open = service.listOpenPrompts(roomId);
  const matching = open
    .filter(item => item.task_id === taskId)
    .map(item => ({ message_id: item.message_id, reason }));
  if (!matching.length) return [];
  return service.closePrompts(roomId, matching, { by, defaultReason: reason });
}

export function dismissAwaitingReply(service, id, actor, { taskId = null, messageId = null } = {}) {
  id = idOf(id, 'room');
  actor = identity(actor).id;
  const room = service.room(id, actor);
  const userName = service.currentUserName();
  const updatedMessages = [];
  const targetBotIds = new Set();
  let latestReplyMsg = null;

  service.store.transaction(() => {
    const rows = service.recentVisibleMessages.all(id);
    const messages = rows.map(r => rowMessage(r, userName)).filter(Boolean);
    let latestUserSeq = 0;
    for (const msg of messages) {
      if (msg.senderId === 'user' && (msg.sequence || 0) > latestUserSeq) {
        latestUserSeq = msg.sequence || 0;
      }
    }
    for (const msg of messages) {
      if (msg.senderId === 'user' || msg.senderId === 'system') continue;
      if (msg.prompt?.questions?.length) continue;
      const matches = (msg.sequence || 0) > latestUserSeq || (Boolean(messageId) && msg.id === messageId);
      if (msg.awaitingReply && matches) {
        service.store.save('messages', { id: msg.id, awaitingReply: false });
        const projected = service.projectMessage(service.messageRow.get(msg.id), userName);
        if (projected) updatedMessages.push(projected);
        if (msg.senderId) targetBotIds.add(msg.senderId);
        if (!latestReplyMsg || (msg.sequence || 0) > (latestReplyMsg.sequence || 0)) {
          latestReplyMsg = msg;
        }
      }
    }
  });

  const taskResult = (taskId && service.platform.tasks?.dismissWaiting)
    ? service.platform.tasks.dismissWaiting(id, taskId)
    : { count: 0, botIds: [], removedTaskIds: [] };
  for (const botId of taskResult.botIds || []) targetBotIds.add(botId);

  for (const msg of updatedMessages) {
    if (!msg.internalOnly) service.emit('message', msg);
  }
  service.emit('room', { id });

  const dismissedCount = updatedMessages.length + (taskResult.count || 0);
  let notified = false;
  if (dismissedCount > 0) {
    const mentions = [...targetBotIds].filter(botId => botId && botId !== 'user' && botId !== 'system' && room.members.includes(botId));
    if (!mentions.length && room.lead_bot_id && room.members.includes(room.lead_bot_id)) {
      mentions.push(room.lead_bot_id);
    }
    if (mentions.length) {
      service.send(id, {
        text: '',
        details: '用户手动关闭了「等待回复」提示，表示暂时不想回复，请不要再等待用户回复或继续追问；若没有其他必须推进的工作请直接保持静默，不要再发送 awaiting_reply。',
        mentions,
        ...(latestReplyMsg ? { reply_to: { kind: 'event', id: latestReplyMsg.id } } : {}),
      }, actor);
      notified = true;
    }
  }

  return {
    room_id: id,
    dismissed: dismissedCount > 0,
    dismissed_messages: updatedMessages.length,
    dismissed_tasks: taskResult.count || 0,
    notified,
  };
}
