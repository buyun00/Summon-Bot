export const DEFAULT_DEEP_IDLE_TTL_MS = 20 * 60_000;

/**
 * Room-level sticky state for the automatic behind-the-scenes deep discussion track.
 * Locking the resolved backend/model inside an active window preserves provider KV caches
 * across multi-turn design discussions and prevents mid-conversation thrashing.
 */
export class RoomDeepTrackState {
  constructor({ idleTtlMs = DEFAULT_DEEP_IDLE_TTL_MS } = {}) {
    this.idleTtlMs = idleTtlMs;
    this.byRoom = new Map();
  }

  get(roomId, nowMs = Date.now()) {
    if (!roomId) return null;
    const entry = this.byRoom.get(roomId);
    if (!entry) return null;
    if (!entry.active) {
      this.byRoom.delete(roomId);
      return null;
    }
    if (nowMs - entry.last_active_at > (entry.idle_ttl_ms || this.idleTtlMs)) {
      this.byRoom.delete(roomId);
      return null;
    }
    return entry;
  }

  snapshotForFastRead(roomId, botId, nowMs = Date.now()) {
    const entry = this.get(roomId, nowMs);
    if (!entry) return null;
    return {
      active: true,
      lead_bot_id: entry.lead_bot_id,
      is_self_lead: entry.lead_bot_id === botId,
      backend: entry.backend,
    };
  }

  enter(roomId, botId, target, { nowMs = Date.now() } = {}) {
    if (!roomId || !botId || !target || target.mode === 'none') return null;
    const existing = this.get(roomId, nowMs);
    const sameLead = existing && existing.lead_bot_id === botId;
    const sameTarget = sameLead && existing.backend === target.mode && existing.target_snapshot?.candidate_key === target.candidate_key;
    if (sameTarget) {
      existing.last_active_at = nowMs;
      return existing;
    }
    const next = {
      room_id: roomId,
      active: true,
      lead_bot_id: botId,
      backend: target.mode, // 'chat' | 'engine'
      target_snapshot: { ...target },
      engine_session_id: sameLead && existing?.backend === 'engine' && existing.target_snapshot?.engine_id === target.engine_id
        ? existing.engine_session_id
        : null,
      synced_seq: sameLead && existing?.backend === 'engine' && existing.target_snapshot?.engine_id === target.engine_id
        ? (existing.synced_seq || 0)
        : 0,
      activated_at: nowMs,
      last_active_at: nowMs,
      idle_ttl_ms: this.idleTtlMs,
    };
    this.byRoom.set(roomId, next);
    return next;
  }

  touch(roomId, nowMs = Date.now()) {
    const entry = this.get(roomId, nowMs);
    if (entry) entry.last_active_at = nowMs;
    return entry;
  }

  updateEngineSession(roomId, { sessionId = undefined, syncedSeq = undefined, nowMs = Date.now() } = {}) {
    const entry = this.get(roomId, nowMs);
    if (!entry) return null;
    if (sessionId !== undefined) entry.engine_session_id = sessionId;
    if (Number.isSafeInteger(syncedSeq) && syncedSeq > (entry.synced_seq || 0)) {
      entry.synced_seq = syncedSeq;
    }
    entry.last_active_at = nowMs;
    return entry;
  }

  resetEngineSession(roomId) {
    const entry = this.byRoom.get(roomId);
    if (!entry) return;
    entry.engine_session_id = null;
    entry.synced_seq = 0;
  }

  exit(roomId, reason = 'normal', { onlyIfBotId = null } = {}) {
    if (!roomId) return false;
    const entry = this.byRoom.get(roomId);
    if (!entry) return false;
    if (onlyIfBotId && entry.lead_bot_id !== onlyIfBotId) return false;
    this.byRoom.delete(roomId);
    return true;
  }

  clearBot(botId) {
    if (!botId) return;
    for (const [roomId, entry] of this.byRoom.entries()) {
      if (entry.lead_bot_id === botId) this.byRoom.delete(roomId);
    }
  }

  clearRoom(roomId) {
    if (roomId) this.byRoom.delete(roomId);
  }

  clearAll() {
    this.byRoom.clear();
  }
}
