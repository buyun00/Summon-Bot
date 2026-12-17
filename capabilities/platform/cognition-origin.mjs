import { redactText } from './cognition-evidence.mjs';

const PURE_PUNCT_RE = /^[\s?？!！.。,，…~～\-_+=·]+$/u;
const LOW_SIGNAL_NUDGE_RE = /^(?:[?？!！….\s]*|(?:在吗|还在吗|进度|进度呢|到哪了|到哪一步了|好了吗|好了没|弄好了吗|做完了吗|快点|快一点|加快|加速|催一下|催催|继续|接着来|接着做|并行|加并行|开几个并行|并行几个|有几个并行|当前并行|status|ping|update|progress|continue|go on|faster|hurry)[?？!！。.\s]*)$/iu;
const CORRECTION_CUE_RE = /(?:不要|别用|别做|取消|停一下|暂停|先停|改用|改成|换成|不是这个|不对|方向不对|重做|推翻|否决|去掉|删掉|别走|stop|cancel|don't|do not|instead|reject|wrong)/iu;

export function isLowSignalNudgeMessage(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  if (PURE_PUNCT_RE.test(trimmed)) return true;
  if (trimmed.length <= 24 && LOW_SIGNAL_NUDGE_RE.test(trimmed)) return true;
  return false;
}

export function isSubstantiveUserMessage(msg) {
  if (!msg || msg.senderId !== 'user') return false;
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) return true;
  if (msg.promptResponse) return true;
  return !isLowSignalNudgeMessage(msg.content || msg.text || '');
}

export function isCorrectionOrStopMessage(msg) {
  if (!msg || msg.senderId !== 'user') return false;
  return CORRECTION_CUE_RE.test(String(msg.content || msg.text || ''));
}

export function isDegradedOriginalSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return true;
  if (snap.sender_id && snap.sender_id !== 'user') return true;
  const hasAttachments = Array.isArray(snap.attachments) && snap.attachments.length > 0;
  if (hasAttachments) return false;
  return isLowSignalNudgeMessage(snap.text || '');
}

export function buildOriginalRequestSnapshot(originMessage, fallbackCreatedAt = null, nowIso = new Date().toISOString()) {
  if (!originMessage) return null;
  return {
    message_id: originMessage.id,
    sender_id: originMessage.senderId || 'user',
    text: redactText(originMessage.content || originMessage.text || '', 2000),
    attachments: Array.isArray(originMessage.attachments)
      ? originMessage.attachments.map(a => ({ id: a.id, name: a.name, mimeType: a.mimeType })).slice(0, 32)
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
  const correctionMessages = [];
  for (const m of windowMessages) {
    if (m.senderId !== 'user') continue;
    if (isSubstantiveUserMessage(m)) substantiveUserMessages.push(m);
    if (isCorrectionOrStopMessage(m)) correctionMessages.push(m);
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
    correction_messages: correctionMessages,
  };
}
