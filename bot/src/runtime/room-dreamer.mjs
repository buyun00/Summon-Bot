import { IDLE_THRESHOLD_MS, KEEP_LIVE_TAIL_MESSAGES, DIRECT_ROOM_MIN_MESSAGES, IDLE_MIN_MESSAGES,
  IDLE_MIN_TOKENS, BUSY_SOFT_WATERMARK_TOKENS, LIVE_SESSION_STATUSES, DREAM_META_STORE, RETRY_BACKOFF_MS } from './dream-settings.mjs';
import { contextTokens, roomChatMessage } from '../context/projection.mjs';
import { detectPlaintextSecret } from '../../../capabilities/shared/redaction.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { readRoomMemory } from '../../../capabilities/memory/store.mjs';
import { resolveTension, deferTension } from './dream-model.mjs';
import { runPromote } from './dream-promotion.mjs';
import { runConsolidate } from './dream-consolidation.mjs';
import { runDigest } from './dream-digest.mjs';

const STOPPED_SETTLE_MS = 60_000;

function digestTriggerReason({ dream, nowMs, userName, room, stamp, snapshot }) {
  const lastMsgMs = Date.parse(snapshot.messages.at(-1)?.createdAt || 0) || 0;
  const idleMs = lastMsgMs > 0 ? Math.max(0, nowMs - lastMsgMs) : 0;
  const anchors = dream.collectActiveAnchors(room.id);
  const roomStopped = Boolean(dream.platform.deliveries?.isRoomStopped?.(room.id));
  // If the user explicitly stopped the room and no tasks/sessions remain, settle immediately after a brief 60s
  // cooldown so wrap-up digest captures the stop command and final clarifications in ONE complete pass instead of
  // slicing off the last 15 messages and running a redundant second pass 20 minutes later.
  const settledIdleThresholdMs = roomStopped ? STOPPED_SETTLE_MS : IDLE_THRESHOLD_MS;
  const roomIsSettledIdle = idleMs >= settledIdleThresholdMs
    && anchors.active_tasks.length === 0
    && anchors.active_sessions.length === 0;

  let triggerReason = null;
  if (snapshot.messages.length <= KEEP_LIVE_TAIL_MESSAGES) {
    const minForFresh = room.mode === 'direct' ? DIRECT_ROOM_MIN_MESSAGES : 6;
    const worthFinalizingTail = Boolean(snapshot.summary?.summary) || snapshot.messages.length >= minForFresh;
    if (!worthFinalizingTail) {
      dream.quietRooms.set(room.id, { stamp, until: Infinity });
      return null;
    }
    if (!roomIsSettledIdle) {
      dream.quietRooms.set(room.id, { stamp, until: lastMsgMs ? lastMsgMs + settledIdleThresholdMs : Infinity });
      return null;
    }
    triggerReason = 'idle_finalize';
  } else {
    const candidates = roomIsSettledIdle
      ? snapshot.messages
      : snapshot.messages.slice(0, snapshot.messages.length - KEEP_LIVE_TAIL_MESSAGES);
    const prefixTokenCost = contextTokens(
      candidates.map(msg => roomChatMessage(dream.platform.room.messageEventFor(msg), userName)),
    );
    const idleTriggered = idleMs >= settledIdleThresholdMs && (
      roomIsSettledIdle || candidates.length >= IDLE_MIN_MESSAGES || prefixTokenCost >= IDLE_MIN_TOKENS
    );
    const busyTriggered = prefixTokenCost >= BUSY_SOFT_WATERMARK_TOKENS;
    if (!idleTriggered && !busyTriggered) {
      const eligibleWhenIdle = lastMsgMs && (
        snapshot.messages.length >= 4
        || candidates.length >= IDLE_MIN_MESSAGES
        || prefixTokenCost >= IDLE_MIN_TOKENS
        || Boolean(snapshot.summary?.summary)
      );
      dream.quietRooms.set(room.id, { stamp, until: eligibleWhenIdle ? lastMsgMs + settledIdleThresholdMs : Infinity });
      return null;
    }
    triggerReason = roomIsSettledIdle ? 'idle_finalize' : (busyTriggered ? 'busy_watermark' : 'idle');
  }
  return triggerReason;
}

export class RoomDreamer {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.inFlight = new Map();     // jobKey -> { id, mode, roomId, tensionId, controller, startedAt }
    this.backoffUntil = new Map(); // jobKey -> timestampMs
    this.quietRooms = new Map();
    this.closed = false;
  }

  hasSecret(value) {
    if (typeof value !== 'string' || !value) return false;
    if (typeof this.runtime.clean?.detectSecret === 'function') {
      return Boolean(this.runtime.clean.detectSecret(value, { strict: false }));
    }
    return Boolean(detectPlaintextSecret(value, { strict: false }));
  }

  resolveModel() {
    const dreamer = this.platform.models?.resolveRoomDreamer?.();
    if (dreamer?.connection_id && dreamer?.id) return dreamer;
    try {
      const catalog = this.platform.models?.catalog?.();
      const fastSlot = catalog?.roleRouting?.fast_read;
      if (fastSlot?.connection_id && fastSlot?.model) {
        return { connection_id: fastSlot.connection_id, id: fastSlot.model, thinking_level: fastSlot.thinking_level ?? null };
      }
    } catch {}
    return null;
  }

  isBusyFor(mode, roomId = null) {
    const key = mode === 'promote' ? 'promote:global' : `${mode}:${roomId}`;
    if (this.inFlight.has(key)) return true;
    // Do not run digest & consolidate concurrently on the exact same room
    if (roomId && (this.inFlight.has(`digest:${roomId}`) || this.inFlight.has(`consolidate:${roomId}`))) return true;
    return false;
  }

  activeList() {
    return [...this.inFlight.values()].map(item => ({
      id: item.id,
      kind: `room_dream_${item.mode}`,
      room_id: item.roomId,
    }));
  }

  collectActiveAnchors(roomId) {
    const activeTasks = (this.platform.tasks?.listForRoom?.(roomId) || [])
      .filter(task => !['completed', 'cancelled'].includes(task.status))
      .map(task => ({
        id: task.id,
        title: task.title,
        status: task.status,
        intent: task.intent || 'inquiry',
        ...(task.done_criteria ? { done_criteria: task.done_criteria } : {}),
        ...(task.gate ? { gate: { total: task.gate.total ?? null, current: task.gate.current ?? 0, locked: Boolean(task.gate.locked), ...(task.gate.reason ? { reason: task.gate.reason } : {}) } } : {}),
        owner_bot_id: task.owner_bot_id || null,
        ...(task.live_summary ? { live_summary: task.live_summary } : {}),
      }));

    const activeSessions = [];
    for (const session of this.platform.executions.liveSessions()) {
      if (session.authority_revoked || session.control?.state !== 'active') continue;
      if (!LIVE_SESSION_STATUSES.has(session.status)) continue;
      const inRoom = session.origin_room?.id === roomId
        || (session.source_space?.kind === 'room' && session.source_space.id === roomId)
        || (session.space?.kind === 'room' && session.space.id === roomId);
      if (!inRoom) continue;
      activeSessions.push({
        session_id: session.id,
        engine: session.engine,
        status: session.status,
        ...(session.task_id ? { task_id: session.task_id } : {}),
        ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      });
    }
    return { active_tasks: activeTasks, active_sessions: activeSessions };
  }

  /**
   * Zero-token room readiness probe invoked by AttentionScheduler.
   * Posts `dream:digest:<roomShort>` and `dream:consolidate:<roomShort>` tensions when thresholds are crossed.
   */
  detectDigestTriggers(nowMs = Date.now()) {
    if (this.closed || this.runtime.draining || this.platform.draining) return 0;
    if (!this.platform.nerves?.postDreamTension) return 0;

    const userName = userDisplayName(this.platform.dataRoot);
    const rooms = this.platform.store.list('rooms');
    let posted = 0;

    for (const room of rooms) {
      if (!room?.id || room.archivedAt) continue;

      // 1. Soft-watermark check for existing room memory boards (catches boards over watermark without waiting for a new write)
      try {
        const memSnap = readRoomMemory(this.platform.dataRoot, room.id);
        if (memSnap.needs_gc && memSnap.mtime_ms > 0) {
          const meta = this.platform.store.get(DREAM_META_STORE, room.id);
          const lastConsMtime = Number(meta?.last_consolidate_mtime_ms) || 0;
          if (memSnap.mtime_ms > lastConsMtime && !this.isBusyFor('consolidate', room.id)) {
            this.platform.nerves.noteRoomMemorySoftWatermark(room.id, {
              chars: memSnap.content.length,
              entryCount: memSnap.entry_count,
              mtimeMs: memSnap.mtime_ms,
              fromScan: true,
            });
            posted++;
          }
        }
      } catch {}

      // 2. Digest trigger probe (busy watermark >= 45k tokens OR idle >= 20m with >= 12 msgs / 10k tokens)
      if (this.isBusyFor('digest', room.id)) continue;
      if (nowMs < (this.backoffUntil.get(`digest:${room.id}`) || 0)) continue;

      const latest = this.platform.room.lastSavedMessage.get(room.id);
      if (!latest) continue;
      const summary = this.platform.store.get('room-public-history', room.id) || null;
      const roomStoppedFlag = this.platform.deliveries?.isRoomStopped?.(room.id) ? 1 : 0;
      const roomStopEpoch = this.platform.deliveries?.roomStopEpoch?.(room.id) ?? 0;
      const stamp = [latest.sequence, summary?.sequence ?? 0, this.platform.room.lastMessageChange.get(room.id)?.updated_at, userName, roomStoppedFlag, roomStopEpoch].join('/');
      const quiet = this.quietRooms.get(room.id);
      if (quiet?.stamp === stamp && nowMs < quiet.until) continue;

      const snapshot = this.platform.room.publicHistoryForPlatform(room.id, latest, summary);
      if (!snapshot || !snapshot.messages.length) {
        this.quietRooms.set(room.id, { stamp, until: Infinity });
        continue;
      }

      if (room.mode === 'direct' && !snapshot.summary?.summary && snapshot.messages.length < DIRECT_ROOM_MIN_MESSAGES) {
        this.quietRooms.set(room.id, { stamp, until: Infinity });
        continue;
      }

      const triggerReason = digestTriggerReason({ dream: this, nowMs, userName, room, stamp, snapshot });
      if (!triggerReason) continue;

      this.quietRooms.delete(room.id);
      const roomShort = String(room.id).slice(0, 8);
      this.platform.nerves.postDreamTension({
        mode: 'digest',
        roomId: room.id,
        summary: `群「${room.name || roomShort}」未消化对话达到${triggerReason === 'busy_watermark' ? '忙时水位' : '静默消化条件'}，待执行增量浅梦。`,
        evidenceRefs: [{ kind: 'external_event', id: `digest:${roomShort}:${latest.sequence}`, at: new Date(nowMs).toISOString() }],
        energy: triggerReason === 'busy_watermark' ? 0.85 : 0.65,
        delayMs: 0,
        preserveExistingSchedule: true,
        meta: { trigger_reason: triggerReason, latest_sequence: latest.sequence },
      });
      posted++;
    }
    return posted;
  }

  dispatchTension(tension) {
    if (this.closed || this.runtime.draining || this.platform.draining || !tension?.id) return false;
    const mode = tension.meta?.dream_mode || (
      String(tension.subject || '').startsWith('dream:promote') ? 'promote'
        : (String(tension.subject || '').startsWith('dream:consolidate') ? 'consolidate' : 'digest')
    );
    const roomId = mode === 'promote' ? null : (tension.room_id || tension.meta?.source_room_id || null);
    if (mode !== 'promote' && !roomId) {
      resolveTension(this, tension.id, 'missing_room_id');
      return false;
    }
    const jobKey = mode === 'promote' ? 'promote:global' : `${mode}:${roomId}`;
    if (this.isBusyFor(mode, roomId)) return false;
    if (Date.now() < (this.backoffUntil.get(jobKey) || 0)) return false;

    const controller = new AbortController();
    const job = {
      id: `${jobKey}:${tension.id.slice(0, 8)}`,
      mode,
      roomId,
      tensionId: tension.id,
      controller,
      startedAt: Date.now(),
    };
    this.inFlight.set(jobKey, job);

    const runner = mode === 'promote'
      ? runPromote(this, tension, controller)
      : (mode === 'consolidate'
        ? runConsolidate(this, roomId, tension, controller)
        : runDigest(this, roomId, tension, controller));

    void runner
      .catch(() => {
        this.backoffUntil.set(jobKey, Date.now() + RETRY_BACKOFF_MS);
        deferTension(this, tension.id, RETRY_BACKOFF_MS);
      })
      .finally(() => {
        if (this.inFlight.get(jobKey) === job) this.inFlight.delete(jobKey);
      });
    return true;
  }

  applySlottedOpsWithMergeRetry(readFn, mutateFn, ops, beforeSnap) {
    const expectedMtimeMs = beforeSnap ? (beforeSnap.mtime_ms ?? 0) : null;
    const first = mutateFn(ops, { expectedMtimeMs, strict: false });
    if (!first?.conflict) return first;
    const freshSnap = readFn();
    const beforeByTopic = new Map(
      (beforeSnap?.entries || []).filter(e => e.topic).map(e => [e.topic, `${e.section}|${e.text}`]),
    );
    const freshByTopic = new Map(
      (freshSnap?.entries || []).filter(e => e.topic).map(e => [e.topic, `${e.section}|${e.text}`]),
    );
    const safeOps = ops.filter(op => {
      const slug = String(op.topic || '').trim().toLowerCase().replace(/^\[+|\]+$/g, '');
      if (!slug) return false;
      if (beforeByTopic.get(slug) !== freshByTopic.get(slug)) return false;
      if (op.replaces && !beforeSnap?.content && freshSnap?.content) return false;
      return true;
    });
    if (!safeOps.length) return { skipped: true, conflict: true };
    const retried = mutateFn(safeOps, { expectedMtimeMs: freshSnap?.mtime_ms ?? 0, strict: false });
    if (safeOps.length < ops.length) {
      return { ...(retried || {}), partial_conflict: true };
    }
    return retried;
  }

  async close() {
    this.closed = true;
    for (const job of this.inFlight.values()) {
      try { job.controller.abort(); } catch {}
    }
    this.inFlight.clear();
  }
}
