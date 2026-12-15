import { keyOf } from './contract.mjs';
import { roomChainRecords, autonomousWakeGuardRecords, BOT_TEXT_CHAIN_FUSE } from './delivery-records.mjs';

const AUTONOMOUS_GLOBAL_KEY = '__global__';
const AUTONOMOUS_WINDOW_MS = 60 * 60_000;
const AUTONOMOUS_DEFAULT_GLANCE_LIMIT = 20;
const AUTONOMOUS_DEFAULT_PRIVATE_MAIN_LIMIT = 6;
const AUTONOMOUS_SAME_FINGERPRINT_COOLDOWN_MS = 15 * 60_000;
const AUTONOMOUS_MAX_NO_PROGRESS = 4;
const AUTONOMOUS_NO_PROGRESS_COOLDOWN_MS = 90 * 60_000;

export class DeliveryGuards {
  constructor(store, emit) {
    this.store = store;
    this.emit = emit;
  }

  roomChainState(roomId) {
    const stored = this.store.get(roomChainRecords, roomId);
    return stored || { id: roomId, bot_text_chain: 0, paused: false, since_message_id: null, paused_at: null };
  }

  noteRoomActivity(roomId, kind, meta = {}) {
    if (!roomId) return null;
    const current = this.roomChainState(roomId);
    const nowIso = new Date().toISOString();
    if (['user_message', 'tool_progress', 'wakeup_time', 'resume'].includes(kind)) {
      if (!current.bot_text_chain && !current.paused) return current;
      const saved = this.store.save(roomChainRecords, {
        id: roomId,
        bot_text_chain: 0,
        paused: false,
        since_message_id: null,
        paused_at: null,
        updated_at: nowIso,
      });
      if (current.paused) this.emit('room');
      return saved;
    }
    if (kind === 'bot_message') {
      const nextCount = (current.bot_text_chain || 0) + 1;
      const tripped = nextCount >= BOT_TEXT_CHAIN_FUSE;
      const saved = this.store.save(roomChainRecords, {
        id: roomId,
        bot_text_chain: nextCount,
        paused: current.paused || tripped,
        since_message_id: current.paused ? current.since_message_id : (tripped ? (meta.messageId || null) : null),
        paused_at: current.paused ? current.paused_at : (tripped ? nowIso : null),
        updated_at: nowIso,
      });
      if (!current.paused && saved.paused) this.emit('room');
      return saved;
    }
    return current;
  }

  // Independent background autonomous-wake fuse: NEVER reset by noteRoomActivity('tool_progress'),
  // and NEVER consulted for registered platform-waits / call.receipt deliveries.
  checkAutonomousWakeGuard(botId, sourceKey, fingerprint = '', { mode = 'glance', limits = {}, nowMs = Date.now() } = {}) {
    const glanceLimit = Number.isSafeInteger(limits.hourlyGlanceLimit) && limits.hourlyGlanceLimit >= 1
      ? limits.hourlyGlanceLimit : AUTONOMOUS_DEFAULT_GLANCE_LIMIT;
    const privateMainLimit = Number.isSafeInteger(limits.hourlyPrivateMainLimit) && limits.hourlyPrivateMainLimit >= 1
      ? limits.hourlyPrivateMainLimit : AUTONOMOUS_DEFAULT_PRIVATE_MAIN_LIMIT;

    const globalState = this.store.get(autonomousWakeGuardRecords, AUTONOMOUS_GLOBAL_KEY) || {
      id: AUTONOMOUS_GLOBAL_KEY,
      glance_timestamps: [],
      private_main_timestamps: [],
      tripped_until: null,
      tripped_reason: null,
    };
    const cutoff = nowMs - AUTONOMOUS_WINDOW_MS;
    const recentGlances = (globalState.glance_timestamps || []).filter(ts => ts > cutoff);
    const recentPrivates = (globalState.private_main_timestamps || []).filter(ts => ts > cutoff);

    if (mode === 'private_main' && recentPrivates.length >= privateMainLimit) {
      const oldest = recentPrivates[0] || nowMs;
      const trippedUntil = new Date(oldest + AUTONOMOUS_WINDOW_MS).toISOString();
      this.store.save(autonomousWakeGuardRecords, {
        ...globalState,
        id: AUTONOMOUS_GLOBAL_KEY,
        glance_timestamps: recentGlances,
        private_main_timestamps: recentPrivates,
        tripped_until: trippedUntil,
        tripped_reason: `后台私有主运行已达小时上限（${privateMainLimit}/h）`,
        updated_at: new Date(nowMs).toISOString(),
      });
      return { allowed: false, reason: 'hourly_private_main_limit', tripped_until: trippedUntil };
    }
    if (mode !== 'private_main' && recentGlances.length >= glanceLimit) {
      const oldest = recentGlances[0] || nowMs;
      const trippedUntil = new Date(oldest + AUTONOMOUS_WINDOW_MS).toISOString();
      this.store.save(autonomousWakeGuardRecords, {
        ...globalState,
        id: AUTONOMOUS_GLOBAL_KEY,
        glance_timestamps: recentGlances,
        private_main_timestamps: recentPrivates,
        tripped_until: trippedUntil,
        tripped_reason: `后台自主睁眼已达小时上限（${glanceLimit}/h）`,
        updated_at: new Date(nowMs).toISOString(),
      });
      return { allowed: false, reason: 'hourly_glance_limit', tripped_until: trippedUntil };
    }

    const perKeyId = keyOf(botId, sourceKey);
    const entry = this.store.get(autonomousWakeGuardRecords, perKeyId);
    if (entry) {
      const cooldownUntilMs = entry.cooldown_until ? Date.parse(entry.cooldown_until) : 0;
      if (cooldownUntilMs > nowMs) {
        return { allowed: false, reason: 'source_cooldown', cooldown_until: entry.cooldown_until };
      }
      if (fingerprint && entry.last_fingerprint === fingerprint) {
        const lastMs = entry.last_wake_at ? Date.parse(entry.last_wake_at) : 0;
        if (lastMs && nowMs - lastMs < AUTONOMOUS_SAME_FINGERPRINT_COOLDOWN_MS) {
          return { allowed: false, reason: 'same_fingerprint_cooldown' };
        }
      }
    }
    return { allowed: true };
  }

  recordAutonomousWake(botId, sourceKey, fingerprint = '', { mode = 'glance', progressed = null, countWake = undefined, cooldownMs = null, nowMs = Date.now() } = {}) {
    const nowIso = new Date(nowMs).toISOString();
    const cutoff = nowMs - AUTONOMOUS_WINDOW_MS;
    const shouldCount = countWake !== undefined ? Boolean(countWake) : progressed === null;
    this.store.transaction(() => {
      if (shouldCount) {
        const globalState = this.store.get(autonomousWakeGuardRecords, AUTONOMOUS_GLOBAL_KEY) || {
          id: AUTONOMOUS_GLOBAL_KEY,
          glance_timestamps: [],
          private_main_timestamps: [],
        };
        const recentGlances = (globalState.glance_timestamps || []).filter(ts => ts > cutoff);
        const recentPrivates = (globalState.private_main_timestamps || []).filter(ts => ts > cutoff);
        if (mode === 'private_main') recentPrivates.push(nowMs);
        else recentGlances.push(nowMs);
        this.store.save(autonomousWakeGuardRecords, {
          id: AUTONOMOUS_GLOBAL_KEY,
          glance_timestamps: recentGlances.slice(-200),
          private_main_timestamps: recentPrivates.slice(-100),
          tripped_until: null,
          tripped_reason: null,
          updated_at: nowIso,
        });
      }

      const perKeyId = keyOf(botId, sourceKey);
      const prev = this.store.get(autonomousWakeGuardRecords, perKeyId) || {
        id: perKeyId,
        bot_id: botId,
        source_key: sourceKey,
        consecutive_no_progress: 0,
      };
      let nextNoProgress = prev.consecutive_no_progress || 0;
      let nextCooldown = prev.cooldown_until || null;
      if (progressed === true) {
        nextNoProgress = 0;
        nextCooldown = null;
      } else if (progressed === false) {
        nextNoProgress += 1;
        if (nextNoProgress >= AUTONOMOUS_MAX_NO_PROGRESS) {
          nextCooldown = new Date(nowMs + AUTONOMOUS_NO_PROGRESS_COOLDOWN_MS).toISOString();
        }
      }
      if (Number.isFinite(cooldownMs) && cooldownMs > 0) {
        nextCooldown = new Date(nowMs + cooldownMs).toISOString();
      }
      this.store.save(autonomousWakeGuardRecords, {
        ...prev,
        id: perKeyId,
        bot_id: botId,
        source_key: sourceKey,
        last_wake_at: nowIso,
        last_fingerprint: fingerprint || prev.last_fingerprint || '',
        consecutive_no_progress: nextNoProgress,
        cooldown_until: nextCooldown,
        updated_at: nowIso,
      });
    });
  }

  autonomousWakeStats(nowMs = Date.now()) {
    const cutoff = nowMs - AUTONOMOUS_WINDOW_MS;
    const globalState = this.store.get(autonomousWakeGuardRecords, AUTONOMOUS_GLOBAL_KEY);
    const glancesLastHour = (globalState?.glance_timestamps || []).filter(ts => ts > cutoff).length;
    const privateMainsLastHour = (globalState?.private_main_timestamps || []).filter(ts => ts > cutoff).length;
    const tripped = Boolean(globalState?.tripped_until && Date.parse(globalState.tripped_until) > nowMs);
    return {
      glances_last_hour: glancesLastHour,
      private_mains_last_hour: privateMainsLastHour,
      tripped,
      tripped_until: tripped ? globalState.tripped_until : null,
      tripped_reason: tripped ? globalState.tripped_reason : null,
    };
  }
}
