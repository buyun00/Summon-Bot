import { now, runtimeFailure, sessionRef } from '../storage/runtime-records.mjs';

export function activeRoomMainJob(runtime, botId, roomId) {
  if (!botId || !roomId) return null;
  for (const job of runtime.active.values()) {
    if (job.botId === botId && job.conversation?.kind === 'room' && job.conversation?.space?.id === roomId && !job.conversation?.session_id && !job.signal?.aborted) {
      return job;
    }
  }
  return null;
}

export function applyFastReadDirective(runtime, botId, roomId, { runId, action, reason, source = 'fast_read' } = {}) {
  if (!action || action === 'continue') return false;
  const job = runtime.activeRoomMainJob(botId, roomId);
  if (!job || job.runId !== runId) return false;
  const MAX_INTERRUPTS_PER_RUN = 3;
  const notice = {
    action,
    reason: String(reason || '').trim().slice(0, 240) || (action === 'interrupt' ? '群内已有同伴接手或出现新的方向调整，请立即核对并停止重复工作' : '群内有新动态可供参考'),
    source,
    time: now(),
  };
  if (!Array.isArray(job.pendingFastReadNotices)) job.pendingFastReadNotices = [];
  job.pendingFastReadNotices.push(notice);
  if (job.pendingFastReadNotices.length > 8) job.pendingFastReadNotices.splice(0, job.pendingFastReadNotices.length - 8);
  if (action === 'interrupt' && (job.preemptCount ?? 0) < MAX_INTERRUPTS_PER_RUN) {
    job.preemptCount = (job.preemptCount ?? 0) + 1;
    job.fastReadInterrupted = true;
    if (job.activeStream && !job.inToolCall && !job.signal?.aborted) {
      job.activeStream.controller.abort(runtimeFailure('fast_read_interrupted', notice.reason, 409));
    }
  }
  return true;
}

export function notifyRoomActivity(runtime, roomId, activity) {
  if (!roomId || !activity || runtime.closed || runtime.draining) return;
  // No blind stream aborts on peer chat messages: fast_read governs live coordination.
  // When a peer launches a non-exec work session (pi/codex/agy), let active room main bots'
  // fast_read inspect the live room state and optionally hint/interrupt their own work.
  if (activity.tool === 'open_session' && activity.engine && activity.engine !== 'exec') {
    runtime.fastRead?.watchPeerActivity?.(roomId, activity);
  }
}

export function roomIdForConversation(runtime, conversation) {
  if (!conversation) return null;
  if (conversation.space?.kind === 'room') return conversation.space.id;
  if (conversation.session_id) {
    const session = runtime.platform.executions.record(sessionRef(conversation.session_id));
    if (session?.origin_room?.id) return session.origin_room.id;
    if (session?.source_space?.kind === 'room') return session.source_space.id;
    if (session?.space?.kind === 'room') return session.space.id;
  }
  return null;
}
