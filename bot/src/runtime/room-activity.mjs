import { now, runtimeFailure, sessionRef } from '../storage/runtime-records.mjs';

export class RunningJobs {
  active = new Map();
  starting = new Map();

  activeRuns() { return [...this.active.values()].map(job => ({ run_id: job.runId, bot_id: job.inbox.botId, conversation_id: job.conversation.id })); }

  activeRoomMainJob(botId, roomId) {
    if (!botId || !roomId) return null;
    for (const job of this.active.values()) {
      // #5: Exclude internal work conversations (work_kind) so main-conversation interrupts/hints never hit progress/research/team_management!
      if (job.botId === botId && job.conversation?.kind === 'room' && job.conversation?.space?.id === roomId && !job.conversation?.session_id && !job.conversation?.work_kind && !job.signal?.aborted) {
        return job;
      }
    }
    return null;
  }

  isRoomMainBusy(botId, roomId, inbox = null) {
    if (!botId || !roomId) return false;
    if (this.activeRoomMainJob(botId, roomId)) return true;
    if (!inbox || !this.starting.size) return false;
    for (const conversationId of this.starting.keys()) {
      const conv = inbox.conversation(conversationId);
      if (conv?.kind === 'room' && conv.space?.id === roomId && !conv.session_id && !conv.work_kind) {
        return true;
      }
    }
    return false;
  }

  applyFastReadDirective(botId, roomId, { runId, action, reason, source = 'fast_read' } = {}) {
    if (!action || action === 'continue') return false;
    const job = this.activeRoomMainJob(botId, roomId);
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
}

export function roomIdForConversation(platform, conversation) {
  if (!conversation) return null;
  if (conversation.space?.kind === 'room') return conversation.space.id;
  if (conversation.session_id) {
    const session = platform.executions.record(sessionRef(conversation.session_id));
    if (session?.origin_room?.id) return session.origin_room.id;
    if (session?.source_space?.kind === 'room') return session.source_space.id;
    if (session?.space?.kind === 'room') return session.space.id;
  }
  return null;
}
