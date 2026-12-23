export const DEFAULT_DEEP_IDLE_TTL_MS = 20 * 60_000;

/**
 * Room-level sticky state for the automatic behind-the-scenes deep discussion track.
 * Locking the resolved backend/model inside an active window preserves provider KV caches
 * across multi-turn design discussions and prevents mid-conversation thrashing.
 */
export class RoomDeepTrackState {
  constructor({ idleTtlMs = DEFAULT_DEEP_IDLE_TTL_MS } = {}) {
    this.idleTtlMs = idleTtlMs;
    // Per-(roomId, botId) read-only research & model elevation state (P2/P3: removes room-exclusive single-bot monopoly!)
    this.byRoomBot = new Map();
  }

  #key(roomId, botId) {
    return `${roomId}:${botId}`;
  }

  #evictIfExpired(key, entry, nowMs) {
    if (!entry) return null;
    if (!entry.active) {
      this.byRoomBot.delete(key);
      return null;
    }
    if (nowMs - entry.last_active_at > (entry.idle_ttl_ms || this.idleTtlMs)) {
      this.byRoomBot.delete(key);
      return null;
    }
    return entry;
  }

  get(roomId, nowMs = Date.now(), botId = null) {
    if (!roomId) return null;
    if (botId) {
      const key = this.#key(roomId, botId);
      return this.#evictIfExpired(key, this.byRoomBot.get(key), nowMs);
    }
    let latest = null;
    for (const [key, entry] of this.byRoomBot.entries()) {
      if (entry.room_id !== roomId) continue;
      const alive = this.#evictIfExpired(key, entry, nowMs);
      if (alive && (!latest || alive.last_active_at > latest.last_active_at)) latest = alive;
    }
    return latest;
  }

  snapshotForFastRead(roomId, botId, nowMs = Date.now()) {
    const entry = this.get(roomId, nowMs, botId);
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
    const key = this.#key(roomId, botId);
    const existing = this.get(roomId, nowMs, botId);
    const sameTarget = existing && existing.backend === target.mode && existing.target_snapshot?.candidate_key === target.candidate_key;
    if (sameTarget) {
      existing.target_snapshot = { ...target };
      existing.last_active_at = nowMs;
      return existing;
    }
    const preserveSession = existing?.backend === 'engine' && target.mode === 'engine' && existing.target_snapshot?.engine_id === target.engine_id;
    const next = {
      room_id: roomId,
      active: true,
      lead_bot_id: botId,
      backend: target.mode, // 'chat' | 'engine'
      target_snapshot: { ...target },
      engine_session_id: preserveSession ? existing.engine_session_id : null,
      synced_seq: preserveSession ? (existing.synced_seq || 0) : 0,
      activated_at: nowMs,
      last_active_at: nowMs,
      idle_ttl_ms: this.idleTtlMs,
    };
    this.byRoomBot.set(key, next);
    return next;
  }

  touch(roomId, nowMs = Date.now(), botId = null) {
    const entry = this.get(roomId, nowMs, botId);
    if (entry) entry.last_active_at = nowMs;
    return entry;
  }

  updateEngineSession(roomId, { sessionId = undefined, syncedSeq = undefined, nowMs = Date.now(), botId = null } = {}) {
    const entry = this.get(roomId, nowMs, botId);
    if (!entry) return null;
    if (sessionId !== undefined) entry.engine_session_id = sessionId;
    if (Number.isSafeInteger(syncedSeq) && syncedSeq > (entry.synced_seq || 0)) {
      entry.synced_seq = syncedSeq;
    }
    entry.last_active_at = nowMs;
    return entry;
  }

  resetEngineSession(roomId, botId = null) {
    const entry = this.get(roomId, Date.now(), botId);
    if (!entry) return;
    entry.engine_session_id = null;
    entry.synced_seq = 0;
  }

  exit(roomId, _reason = 'normal', { onlyIfBotId = null } = {}) {
    if (!roomId) return false;
    if (onlyIfBotId) {
      return this.byRoomBot.delete(this.#key(roomId, onlyIfBotId));
    }
    let removed = false;
    for (const [key, entry] of this.byRoomBot.entries()) {
      if (entry.room_id === roomId) {
        this.byRoomBot.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  clearBot(botId) {
    if (!botId) return;
    for (const [key, entry] of this.byRoomBot.entries()) {
      if (entry.lead_bot_id === botId) this.byRoomBot.delete(key);
    }
  }

  clearRoom(roomId) {
    if (!roomId) return;
    for (const [key, entry] of this.byRoomBot.entries()) {
      if (entry.room_id === roomId) this.byRoomBot.delete(key);
    }
  }

  clearAll() {
    this.byRoomBot.clear();
  }
}
