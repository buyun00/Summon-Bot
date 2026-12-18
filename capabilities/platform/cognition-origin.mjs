import { redactText } from './cognition-evidence.mjs';

export function isSubstantiveUserMessage(msg) {
  if (!msg || msg.senderId !== 'user') return false;
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) return true;
  if (msg.promptResponse) return true;
  return Boolean(String(msg.content || msg.text || '').trim());
}

export function isDegradedOriginalSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return true;
  if (snap.sender_id && snap.sender_id !== 'user') return true;
  const hasAttachments = Array.isArray(snap.attachments) && snap.attachments.length > 0;
  if (hasAttachments || snap.prompt_response) return false;
  return !String(snap.text || '').trim();
}

export function buildOriginalRequestSnapshot(originMessage, fallbackCreatedAt = null, nowIso = new Date().toISOString()) {
  if (!originMessage) return null;
  return {
    message_id: originMessage.id,
    sender_id: originMessage.senderId || 'user',
    text: redactText(originMessage.content || originMessage.text || ''),
    attachments: Array.isArray(originMessage.attachments)
      ? originMessage.attachments.map(a => ({ id: a.id, name: a.name, mimeType: a.mimeType }))
      : [],
    ...(originMessage.promptResponse ? { prompt_response: originMessage.promptResponse } : {}),
    observed_at: originMessage.createdAt || fallbackCreatedAt || nowIso,
    learned_at: fallbackCreatedAt || nowIso,
  };
}

function loadRoomMessages(store, roomId, roomService = null, actorId = 'user') {
  if (!roomId) return [];
  if (roomService?.messages) {
    try { return roomService.messages(roomId, actorId) || []; } catch {}
  }
  if (store?.db) {
    try {
      return store.db.prepare(
        `SELECT rowid AS sequence, created_at, updated_at, data FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY rowid ASC`,
      ).all(roomId).map(row => {
        const parsed = JSON.parse(row.data);
        return { ...parsed, sequence: parsed.sequence ?? row.sequence, createdAt: parsed.createdAt || row.created_at };
      });
    } catch {}
  }
  return [];
}

function beforeCutoff(iso, asOfMs) {
  if (asOfMs == null) return true;
  if (!iso) return true;
  const ms = Date.parse(iso);
  return !Number.isFinite(ms) || ms <= asOfMs;
}

/**
 * Separates the immediate triggering message (which may be "?" or a progress nudge)
 * from the substantive user message(s) that define the goal, plus subsequent corrections and authorizations.
 */
export function resolveGoalOrigins(store, {
  roomId = null,
  originMessageId = null,
  triggerMessageId = null,
  task = null,
  session = null,
  asOfMs = null,
  messages = null,
  roomService = null,
  actorId = 'user',
} = {}) {
  const effectiveRoomId = roomId || task?.room_id || session?.origin_room?.id || null;
  const rawMessages = Array.isArray(messages)
    ? messages
    : loadRoomMessages(store, effectiveRoomId, roomService, actorId);
  const filtered = rawMessages.filter(m => m && beforeCutoff(m.createdAt || m.time, asOfMs));
  const byId = new Map(filtered.map(m => [m.id, m]));
  const indexById = new Map(filtered.map((m, idx) => [m.id, idx]));

  const resolvedTriggerId = triggerMessageId || session?.trigger_message_id || originMessageId || session?.origin_message_id || task?.trigger_message_id || task?.origin_message_id || null;
  const triggerMessage = resolvedTriggerId ? (byId.get(resolvedTriggerId) || null) : (filtered.at(-1) || null);

  const walkChainForSubstantiveUser = startId => {
    let cursorId = startId;
    const visited = new Set();
    let hops = 0;
    while (cursorId && !visited.has(cursorId) && hops < 16) {
      visited.add(cursorId);
      hops++;
      const msg = byId.get(cursorId) || (store?.get?.('messages', cursorId) || null);
      if (!msg || (effectiveRoomId && msg.roomId && msg.roomId !== effectiveRoomId)) break;
      if (isSubstantiveUserMessage(msg)) return msg;
      cursorId = msg.originMessageId || msg.replyTo || null;
    }
    return null;
  };

  let goalOriginMessage = null;
  const candidateSeedIds = [
    task?.goal_origin_message_id,
    task?.original_request_snapshot?.message_id,
    task?.origin_message_id,
    session?.goal_origin_message_id,
    originMessageId,
    session?.origin_message_id,
    resolvedTriggerId,
  ].filter(Boolean);

  for (const seedId of candidateSeedIds) {
    const found = walkChainForSubstantiveUser(seedId);
    if (found) {
      goalOriginMessage = found;
      break;
    }
  }

  const targetTaskId = task?.id || session?.task_id || null;
  const belongsToOtherTask = m => {
    if (!targetTaskId || !m) return false;
    const msgTaskId = m.taskId || m.task_id || null;
    return Boolean(msgTaskId && msgTaskId !== targetTaskId);
  };

  // Fallback: walk backward from the trigger position in the same room to find the nearest substantive user message,
  // #12: strictly skipping messages explicitly tagged with a DIFFERENT parallel taskId BEFORE choosing the origin!
  if (!goalOriginMessage && filtered.length) {
    const anchorIdx = triggerMessage && indexById.has(triggerMessage.id)
      ? indexById.get(triggerMessage.id)
      : (filtered.length - 1);
    for (let i = anchorIdx; i >= 0; i--) {
      if (belongsToOtherTask(filtered[i])) continue;
      if (isSubstantiveUserMessage(filtered[i])) {
        goalOriginMessage = filtered[i];
        break;
      }
    }
  }

  const originIdx = goalOriginMessage && indexById.has(goalOriginMessage.id)
    ? indexById.get(goalOriginMessage.id)
    : -1;
  const windowStart = originIdx >= 0 ? Math.max(0, originIdx - 1) : Math.max(0, filtered.length - 24);
  // #14: When resolving a specific task, exclude messages explicitly tagged with a DIFFERENT parallel taskId!
  const windowMessages = filtered.slice(windowStart).filter(m => {
    if (belongsToOtherTask(m) && m.id !== goalOriginMessage?.id) return false;
    return true;
  });

  const substantiveUserMessages = [];
  for (const m of windowMessages) {
    if (m.senderId !== 'user') continue;
    if (isSubstantiveUserMessage(m)) substantiveUserMessages.push(m);
  }

  const original_request_gap = !goalOriginMessage;
  return {
    trigger_message_id: triggerMessage?.id || resolvedTriggerId || null,
    trigger_message: triggerMessage,
    goal_origin_message_id: goalOriginMessage?.id || null,
    goal_origin_message: goalOriginMessage,
    original_request_gap,
    gap_reason: original_request_gap ? 'no_substantive_user_origin_in_room' : null,
    window_messages: windowMessages,
    substantive_user_messages: substantiveUserMessages,
  };
}
