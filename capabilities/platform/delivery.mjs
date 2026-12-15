import { randomUUID } from 'node:crypto';
import { assertRevision, idOf, identity, keyOf, reject, sameIdentity, sameRef } from './contract.mjs';
import { messageEvent } from '../chatroom/service.mjs';
import { receiptOutcomes, waitRecords } from './calls.mjs';

export const wakeupRecords = 'platform-wakeups';
export const wakeupRunRecords = 'platform-wakeup-runs';
export const deliveryRecords = 'platform-deliveries';
export const roomChainRecords = 'room-chain-state';
export const roomControlRecords = 'room-control';
export const autonomousWakeGuardRecords = 'autonomous-wake-guard';

const AUTONOMOUS_GLOBAL_KEY = '__global__';
const AUTONOMOUS_WINDOW_MS = 60 * 60_000;
const AUTONOMOUS_DEFAULT_GLANCE_LIMIT = 20;
const AUTONOMOUS_DEFAULT_PRIVATE_MAIN_LIMIT = 6;
const AUTONOMOUS_SAME_FINGERPRINT_COOLDOWN_MS = 15 * 60_000;
const AUTONOMOUS_MAX_NO_PROGRESS = 4;
const AUTONOMOUS_NO_PROGRESS_COOLDOWN_MS = 90 * 60_000;

const roomBaseId = (botId, roomId) => keyOf('room_base', botId, roomId);
const unique = (values, key) => [...new Map(values.map(value => [key(value), value])).values()];
const handledWaitStates = new Set(['processed', 'cancelled', 'access_revoked']);
const platformAuthor = { kind: 'platform', id: 'platform' };
const positionOf = ({ id, sequence }) => ({ id, sequence });
const MAX_DELIVERY_RETRIES = 8;
const MAX_DELIVERY_BACKOFF_MS = 60000;
const BOT_TEXT_CHAIN_FUSE = 16;
const TRANSIENT_EVENT_TYPES = new Set(['call.receipt', 'task.alert', 'field.activate', 'wakeup.time', 'session.alert']);

function publicWakeup({ observation, ...wakeup }, recentRuns = undefined) {
  return { ...wakeup, kind: 'wakeup', ...(recentRuns ? { recent_runs: recentRuns } : {}) };
}

function dedupeKeyFor(botId, rule, at = null) {
  if (rule.kind === 'room_base') return roomBaseId(botId, rule.room);
  if (rule.kind === 'time') {
    const scopeKey = rule.scope ? keyOf(rule.scope.kind, rule.scope.id) : null;
    return keyOf('time', botId, scopeKey, at, rule.interval_ms ?? null);
  }
  const authorKey = rule.author ? keyOf(rule.author.kind, rule.author.id) : null;
  const refKey = rule.ref ? keyOf(rule.ref.kind, rule.ref.id) : null;
  return keyOf('event', botId, rule.type, rule.room ?? null, authorKey, refKey);
}

function hasTerminalReturn(delivery) {
  return delivery.event_type === 'call.receipt' && receiptOutcomes.has(delivery.event_status) && delivery.wait_refs?.length > 0;
}

function deliveryRoomId(event) {
  if (!event) return null;
  return event.space?.kind === 'room' ? event.space.id : (event.roomId || null);
}

function deliveryBackoffMs(attempts) {
  return Math.min(MAX_DELIVERY_BACKOFF_MS, 1000 * (2 ** Math.min(Math.max(0, attempts - 1), 6)));
}

export class Deliveries {
  constructor({ store, resources, emit, canReadEvent, canReadWait, canReadReference, manager, chatroom, onEnqueue, onWaitSettled = null }) {
    Object.assign(this, { store, resources, emit, canReadEvent, canReadWait, canReadReference, manager, chatroom, onEnqueue, onWaitSettled });
    this._settledDeliveryWrites = 0;
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_delivery_status ON records (json_extract(data,'$.status')) WHERE kind='platform-deliveries';
      CREATE INDEX IF NOT EXISTS platform_delivery_event_id ON records (json_extract(data,'$.event_id')) WHERE kind='platform-deliveries';
      CREATE INDEX IF NOT EXISTS platform_received_bot ON records(json_extract(data,'$.bot_id'),created_at)
        WHERE kind='platform-deliveries' AND json_extract(data,'$.status')='received';
      CREATE INDEX IF NOT EXISTS platform_wakeup_run_rule ON records (json_extract(data,'$.wakeup_id')) WHERE kind='platform-wakeup-runs';
      CREATE INDEX IF NOT EXISTS platform_active_waits ON records(created_at)
        WHERE kind='platform-waits' AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received');
      CREATE INDEX IF NOT EXISTS task_time_wakeup ON records(json_extract(data,'$.rule.kind'),CAST(json_extract(data,'$.next_due') AS REAL))
        WHERE kind='platform-wakeups';
      CREATE TABLE IF NOT EXISTS recent_settled_deliveries(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        event_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        status TEXT NOT NULL,
        match_sources TEXT,
        received_at TEXT
      );
      CREATE INDEX IF NOT EXISTS recent_settled_deliveries_event ON recent_settled_deliveries(event_id)`);
    this.returningRecords = store.db.prepare(`SELECT data FROM records INDEXED BY platform_delivery_status WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','unknown')
      AND (COALESCE(json_extract(data,'$.retry_at'),0)<=? OR json_extract(data,'$.retry_count')>=${MAX_DELIVERY_RETRIES})
      AND (json_extract(data,'$.status')='unknown' OR COALESCE(json_array_length(data,'$.wait_refs'),0)>0) ORDER BY rowid`);
    this.pendingRecords = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='pending' AND COALESCE(json_extract(data,'$.retry_at'),0)<=?
      AND COALESCE(json_array_length(data,'$.wait_refs'),0)=0 ORDER BY rowid LIMIT ?`);
    this.pendingDeliveries = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='pending' ORDER BY rowid`);
    this.activeDeliveries = store.db.prepare(`SELECT data FROM records INDEXED BY platform_delivery_status WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','received','unknown') ORDER BY rowid`);
    this.receivedByBot = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='received' AND json_extract(data,'$.bot_id')=? ORDER BY created_at,rowid`);
    this.eventRecords = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries' AND json_extract(data,'$.event_id')=? ORDER BY rowid`);
    this.wakeupRunsByRule = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeup-runs'
      AND json_extract(data,'$.wakeup_id')=? ORDER BY rowid DESC LIMIT 5`);
    this.dueWakeups = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
      AND json_extract(data,'$.rule.kind')='time' AND CAST(json_extract(data,'$.next_due') AS REAL)<=?
      AND json_extract(data,'$.enabled') AND json_extract(data,'$.archived') IS NOT 1 ORDER BY created_at,rowid`);
    this.upsertSettledDeliveryStmt = store.db.prepare(`INSERT INTO recent_settled_deliveries(id, event_id, bot_id, status, match_sources, received_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status, match_sources=excluded.match_sources, received_at=COALESCE(excluded.received_at, recent_settled_deliveries.received_at)`);
    this.selectSettledDeliveriesStmt = store.db.prepare(`SELECT id, bot_id, status, match_sources, received_at
      FROM recent_settled_deliveries WHERE event_id=? ORDER BY seq`);
    this.trimSettledDeliveriesStmt = store.db.prepare(`DELETE FROM recent_settled_deliveries
      WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - 500 FROM recent_settled_deliveries)`);
  }

  deliveriesFor(eventId) { return this.eventRecords.all(eventId).map(row => JSON.parse(row.data)); }

  resolveEvent(delivery) {
    if (!delivery?.event_id) return null;
    if (delivery.event_type === 'message') {
      const msg = this.chatroom?.()?.getMessage?.(delivery.event_id);
      if (!msg) return null;
      const base = messageEvent(msg);
      return (delivery.fallback_reason || delivery.fallback_guidance)
        ? {
            ...base,
            ...(delivery.fallback_reason ? { fallback_reason: delivery.fallback_reason } : {}),
            ...(delivery.fallback_guidance ? { fallback_guidance: delivery.fallback_guidance } : {}),
          }
        : base;
    }
    return this.store.get('platform-events', delivery.event_id) || null;
  }

  recordSettledDelivery(delivery, finalStatus = 'processed') {
    if (!delivery?.id || !delivery?.event_id) return;
    this.upsertSettledDeliveryStmt.run(
      delivery.id,
      delivery.event_id,
      delivery.bot_id,
      finalStatus,
      JSON.stringify(delivery.match_sources || []),
      delivery.received_at || null,
    );
    this._settledDeliveryWrites++;
    if (this._settledDeliveryWrites % 64 === 0) this.trimSettledDeliveriesStmt.run();
  }

  dequeueDelivery(delivery, finalStatus = 'processed') {
    if (!delivery?.id) return;
    this.recordSettledDelivery(delivery, finalStatus);
    this.store.remove(deliveryRecords, delivery.id);
    if (delivery.event_id && TRANSIENT_EVENT_TYPES.has(delivery.event_type) && this.deliveriesFor(delivery.event_id).length === 0) {
      this.store.remove('platform-events', delivery.event_id);
    }
  }

  roomMembers(roomId) { return this.store.get('rooms', roomId)?.members ?? []; }

  wasRemoved(botId, roomId) { return this.store.get(wakeupRecords, roomBaseId(botId, roomId))?.member_active === false; }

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

  resumeRoomChain(roomId) {
    return this.noteRoomActivity(roomId, 'resume');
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

  ensureBase(botId, roomId) {
    const id = roomBaseId(botId, roomId);
    const previous = this.store.get(wakeupRecords, id);
    const active = previous && previous.member_active !== false;
    if (active && !previous.observation && previous.rule?.mode === 'all') return previous;
    const rule = { kind: 'room_base', room: roomId, mode: 'all' };
    return this.store.save(wakeupRecords, { id, bot_id: botId, rule, dedupe_key: id,
      observation: null,
      member_active: true, enabled: active ? previous.enabled : true, revision: (previous?.revision ?? 0) + 1 });
  }

  syncObserverMemberships(botId) {
    for (const room of this.store.list('rooms')) {
      if (room.mode !== 'group') continue;
      for (const member of room.members) {
        if (member === 'user' || botId && member !== botId) continue;
        this.ensureBase(member, room.id);
      }
    }
  }

  roomObservation(botId, roomId) {
    if (!this.roomMembers(roomId).includes(botId)) return null;
    const base = this.store.get(wakeupRecords, roomBaseId(botId, roomId));
    return base?.member_active && base.observation ? base.observation : null;
  }

  removeBase(botId, roomId) {
    const id = roomBaseId(botId, roomId);
    const wakeup = this.store.get(wakeupRecords, id);
    if (wakeup?.member_active !== false) {
      this.store.save(wakeupRecords, { id, bot_id: botId, rule: wakeup?.rule ?? { kind: 'room_base', room: roomId, mode: 'all' },
        member_active: false, enabled: false, observation: null, revision: (wakeup?.revision ?? 0) + 1 });
    }
    for (const row of this.pendingDeliveries.all()) {
      const delivery = JSON.parse(row.data);
      if (delivery.bot_id === botId && delivery.room_id === roomId && !delivery.wait_refs?.length && delivery.status === 'pending') {
        this.dequeueDelivery(delivery, 'access_revoked');
      }
    }
  }

  canManage(botId, actor) { return this.manager.canConfigure(actor, this.manager.get(botId)); }

  ruleUsable(rule, botId) {
    return (!rule.room || this.roomMembers(rule.room).includes(botId));
  }

  recentRunsFor(wakeupId) {
    return this.wakeupRunsByRule.all(wakeupId).map(row => JSON.parse(row.data));
  }

  list(context, scope) {
    return this.store.list(wakeupRecords).filter(wakeup => {
      const bot = this.store.get('platform-bots', wakeup.bot_id);
      if (!bot || wakeup.member_active === false ||
          wakeup.observation && !this.roomMembers(wakeup.rule.room).includes(context.actor.id) ||
          !this.ruleUsable(wakeup.rule, wakeup.bot_id) || !this.manager.canConfigure(context.actor, bot)) return false;
      if (scope?.kind === 'bot') return wakeup.bot_id === scope.id;
      if (scope?.kind === 'room') return wakeup.rule.room === scope.id || sameRef(wakeup.rule.scope, scope);
      return !scope;
    }).map(wakeup => publicWakeup(wakeup, wakeup.rule.kind === 'room_base' ? undefined : this.recentRunsFor(wakeup.id)));
  }

  cancelRulePendingDeliveries(wakeupId, botId, reason = 'wakeup_updated') {
    let cancelled = 0;
    for (const row of this.pendingDeliveries.all()) {
      const delivery = JSON.parse(row.data);
      if (delivery.bot_id !== botId || delivery.status !== 'pending' || delivery.wait_refs?.length) continue;
      const sources = delivery.match_sources || [];
      if (!sources.length || !sources.every(src => src.id === wakeupId)) continue;
      this.dequeueDelivery(delivery, 'cancelled');
      cancelled++;
    }
    return cancelled;
  }

  set(args, context, callId) {
    const botId = idOf(args.bot, 'bot');
    const bot = this.manager.get(botId);
    if (!this.canManage(botId, context.actor)) {
      reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
    }
    if (context.session) reject('wakeup_forbidden', 'This Session has no Bot subscription configuration authority', 403);
    const current = args.id ? this.store.get(wakeupRecords, args.id) : null;
    if (args.id !== undefined && (!current || current.bot_id !== botId || current.member_active === false))
      reject('wakeup_not_found', 'Use an existing wakeup ID and revision to edit. Omit both when creating a wakeup.', 404);
    if (current) assertRevision(current.revision, args.revision);
    else if (args.revision !== undefined) assertRevision(null, args.revision);
    if (!args.event_or_time && (!current || args.enabled === undefined)) reject('invalid_wakeup', 'Specify a Wakeup rule or change enabled');
    const rule = { ...(args.event_or_time || current.rule) };
    const targetContext = { actor: { kind: 'bot', id: botId } };
    for (const ref of [rule.scope, rule.ref].filter(Boolean)) {
      if (!this.canReadReference(ref, context) || !this.canReadReference(ref, targetContext)) reject('wakeup_forbidden', 'Wakeup reference is unavailable', 403);
    }
    if (rule.kind === 'event' && rule.type === 'work.tool' && rule.ref) {
      if (rule.ref.kind === 'event') {
        const anchor = this.store.get('platform-events', rule.ref.id);
        if (anchor?.type !== 'work.tool' || rule.room && idOf(rule.room, 'room') !== anchor.roomId)
          reject('invalid_wakeup', 'Select a published work.tool event in the work Room');
        rule.room ??= anchor.roomId;
      } else if (!['session', 'call'].includes(rule.ref.kind)) {
        reject('invalid_wakeup', 'Select a published work.tool event, its session, or its call');
      }
    }
    if (rule.room) {
      rule.room = idOf(rule.room, 'room');
      if (!this.roomMembers(rule.room).includes(context.actor.id) || !this.ruleUsable(rule, botId)) {
        reject('wakeup_forbidden', 'Room membership is required for this Wakeup', 403);
      }
    }
    if (rule.author) rule.author = rule.author === 'platform' || sameIdentity(rule.author, platformAuthor) ? platformAuthor : identity(rule.author);
    if (current && (current.rule.kind !== rule.kind || rule.kind === 'room_base' && current.rule.room !== rule.room)) {
      reject('wakeup_conflict', 'Wakeup category and its base Room are fixed', 409);
    }
    const at = rule.kind === 'time' ? Date.parse(rule.at) : null;
    if (at !== null && !Number.isFinite(at)) reject('invalid_wakeup', 'Specify a valid time for this Wakeup');
    if (rule.kind === 'time' && !current && at < Date.now() - 5000) {
      reject('invalid_wakeup', 'Specify a future timestamp for a new time Wakeup');
    }

    const dedupe_key = dedupeKeyFor(botId, rule, at);
    if (!current && rule.kind !== 'room_base') {
      const existing = this.store.list(wakeupRecords).find(w =>
        w.bot_id === botId && w.member_active !== false && w.archived !== true && w.dedupe_key === dedupe_key);
      if (existing) {
        return { ...publicWakeup(existing, this.recentRunsFor(existing.id)), reused: true };
      }
    }

    const id = current?.id || (rule.kind === 'room_base' ? roomBaseId(botId, rule.room) : callId);
    const duplicate = !current && this.store.get(wakeupRecords, id);
    if (duplicate) assertRevision(duplicate.revision, args.revision);
    if (rule.kind === 'room_base') {
      if (rule.message_count !== undefined && (!current?.observation || !Number.isSafeInteger(rule.message_count) || rule.message_count < 1))
        reject('invalid_wakeup', 'Use a positive message count for an EggBot in a group Room');
      if (current?.observation) rule.message_count ??= current.rule.message_count;
    }
    const next_due = args.event_or_time ? at : current.next_due;
    const enabled = args.enabled ?? current?.enabled ?? true;
    if (rule.kind === 'time' && enabled && next_due === null) reject('wakeup_time_required', 'Set the next time for an expired Wakeup', 409);
    const restart = current?.observation && !current.enabled && args.enabled === true;
    const scopeRoomId = rule.room || (rule.scope?.kind === 'room' ? rule.scope.id : null);
    let taskId = current?.task_id ?? null;
    if (args.task_id !== undefined) {
      taskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
    } else if (!current && rule.kind === 'time' && scopeRoomId && context.actor?.kind === 'bot') {
      const activeTasks = this.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
        AND json_extract(data,'$.room_id')=? AND json_extract(data,'$.status') IN ('active','pending_verify')
        ORDER BY created_at DESC, rowid DESC`).all(scopeRoomId).map(row => JSON.parse(row.data));
      const owned = activeTasks.filter(t => t.owner_bot_id === botId);
      if (owned.length === 1) taskId = owned[0].id;
      else if (activeTasks.length === 1) taskId = activeTasks[0].id;
    }
    const saved = this.store.save(wakeupRecords, {
      id, bot_id: botId, rule, dedupe_key, next_due,
      ...(taskId ? { task_id: taskId } : {}),
      ...(restart && { observation: { generation: randomUUID(), ...this.chatroom().observationStart(rule.room, botId) } }),
      enabled,
      archived: false,
      disabled_reason: enabled ? null : (current?.disabled_reason ?? null),
      created_by: current?.created_by ?? context.actor,
      updated_by: context.actor,
      source_call_id: current?.source_call_id ?? callId ?? null,
      revision: (current?.revision || 0) + 1,
      member_active: true,
    });
    if (current && (!saved.enabled || args.event_or_time)) {
      this.cancelRulePendingDeliveries(saved.id, botId, !saved.enabled ? 'wakeup_disabled' : 'wakeup_updated');
    }
    if (saved.observation && saved.enabled) this.queueDueObservation(saved);
    if (rule.kind === 'time' && scopeRoomId) this.emit('room', { id: scopeRoomId });
    return publicWakeup(saved, saved.rule.kind === 'room_base' ? undefined : this.recentRunsFor(saved.id));
  }

  remove(id, revision, context) {
    const current = this.store.get(wakeupRecords, id);
    if (!current || current.member_active === false) reject('wakeup_not_found', 'Wakeup not found', 404);
    if (!this.canManage(current.bot_id, context.actor)) reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
    if (current.rule?.kind === 'room_base') reject('wakeup_conflict', 'Room base subscription cannot be deleted', 409);
    if (revision !== undefined) assertRevision(current.revision, revision);
    this.store.transaction(() => {
      this.cancelRulePendingDeliveries(current.id, current.bot_id, 'wakeup_deleted');
      this.store.remove(wakeupRecords, current.id);
    });
    this.emit('wakeup', { id: current.id, deleted: true });
    const removedRoomId = current.rule?.room || (current.rule?.scope?.kind === 'room' ? current.rule.scope.id : null);
    if (removedRoomId) this.emit('room', { id: removedRoomId });
    return { id: current.id, deleted: true };
  }

  matches(wakeup, event) {
    const { rule, bot_id } = wakeup;
    if (!wakeup.enabled || wakeup.member_active === false || wakeup.archived === true || rule.kind === 'time' || !this.ruleUsable(rule, bot_id)) return false;
    if (event.type === 'message' && event.author.id === bot_id && event.author.kind === 'bot') return false;
    if (rule.kind === 'room_base') {
      return event.type === 'message' && event.roomId === rule.room && (rule.mode === 'all' ||
        event.mentions?.includes(bot_id) || event.replyAuthorId === bot_id);
    }
    return rule.type === event.type && (!rule.room || event.roomId === rule.room || sameRef(event.space, { kind: 'room', id: rule.room })) &&
      (!rule.author || sameIdentity(event.author, rule.author)) && (!rule.ref || this.matchesEventRef(rule.ref, event));
  }

  matchesEventRef(ref, event) {
    if (event.type !== 'work.tool') return sameRef(ref, event.ref || event.target);
    if (ref.kind !== 'event') return sameRef(ref, event.execution) || sameRef(ref, event.call_ref);
    const anchor = this.store.get('platform-events', ref.id);
    return anchor?.type === 'work.tool' && sameRef(anchor.space, event.space) && sameRef(anchor.execution, event.execution);
  }

  queueMessage(message) {
    if (message.senderId === 'user') this.noteRoomActivity(message.roomId, 'user_message', { messageId: message.id });
    else if (message.senderId && message.senderId !== 'system') this.noteRoomActivity(message.roomId, 'bot_message', { messageId: message.id });
    this.queueEvent(messageEvent(message));
  }

  countDue(base) {
    const { room, message_count } = base.rule;
    return this.chatroom().countedMessage(room, base.bot_id, base.observation.through?.sequence ?? 0, message_count);
  }

  observationMatch(base, event) {
    const { observation, bot_id, rule } = base;
    if (!base.enabled || !base.member_active || rule.room !== event.roomId ||
        event.author.id === bot_id || !this.canReadEvent(bot_id, event) ||
        event.sequence <= (observation.through?.sequence ?? 0)) return null;
    const reasons = [];
    const first = observation.first_user && event.author.kind === 'user';
    if (first) reasons.push('first_user');
    if (event.mentions?.includes(bot_id)) reasons.push('mention');
    if (event.replyAuthorId === bot_id) reasons.push('reply');
    if (rule.mode === 'all') reasons.push('all');
    if (!observation.pending && (!observation.first_user || first) && ['user','bot'].includes(event.author.kind) &&
        this.countDue(base)) reasons.push('message_count');
    if (!reasons.length) return null;
    if (first || !observation.pending) this.store.save(wakeupRecords, { id: base.id, observation: { ...observation,
      first_user: observation.first_user && !first, pending: observation.pending ?? positionOf(event) } });
    return { id: base.id, revision: base.revision, kind: rule.kind, generation: observation.generation, reasons };
  }

  queueDueObservation(base) {
    if (!base.enabled || base.observation.pending || base.observation.first_user) return;
    const due = this.countDue(base);
    if (!due) return;
    const event = messageEvent(due);
    const match = this.observationMatch(base, event);
    if (match) this.enqueue(base.bot_id, event, [match], []);
  }

  finishObservation(botId, roomId, result) {
    return this.store.transaction(() => {
      const id = roomBaseId(botId, roomId);
      const base = this.store.get(wakeupRecords, id);
      const state = this.roomObservation(botId, roomId);
      if (!state || state.generation !== result.generation) return false;
      if (state.checkpoint?.id === result.checkpoint.id) return true;
      if (!samePosition(state.through, result.from) || (state.checkpoint?.id ?? null) !== result.base_checkpoint)
        return (state.through?.sequence ?? 0) >= (result.through?.sequence ?? 0);
      const through = result.through ?? state.through;
      const pending = state.pending?.sequence > (through?.sequence ?? 0) ? state.pending : null;
      const observation = { ...state, through, pending, checkpoint: { id: result.checkpoint.id, run_id: result.checkpoint.run_id } };
      const saved = this.store.save(wakeupRecords, { id: base.id, observation });
      this.queueDueObservation(saved);
      return true;
    });
  }

  advanceObservationQuiet(botId, roomId, throughPos, eventIds = []) {
    return this.store.transaction(() => {
      const id = roomBaseId(botId, roomId);
      const base = this.store.get(wakeupRecords, id);
      const state = this.roomObservation(botId, roomId);
      if (!base || !state) return false;
      const currentSeq = state.through?.sequence ?? 0;
      const nextThrough = throughPos && throughPos.sequence > currentSeq ? throughPos : state.through;
      const nextSeq = nextThrough?.sequence ?? 0;
      const clearedPending = state.pending && (state.pending.sequence <= nextSeq || eventIds.includes(state.pending.id));
      const pending = clearedPending ? null : state.pending;
      if (nextThrough === state.through && pending === state.pending) return false;
      this.store.save(wakeupRecords, { id: base.id, observation: { ...state, through: nextThrough, pending } });
      return true;
    });
  }

  releaseSuspendedObservation(botId, roomId, eventIds) {
    const state = this.roomObservation(botId, roomId);
    if (state?.pending && eventIds.includes(state.pending.id)) this.store.save(wakeupRecords, {
      id: roomBaseId(botId, roomId), observation: { ...state, pending: null } });
  }

  recordWakeupRun(wakeup, event, { scheduledAt = null, misfired = false } = {}) {
    if (!wakeup || wakeup.rule?.kind === 'room_base') return null;
    const nowIso = new Date().toISOString();
    const id = keyOf('wakeup_run', wakeup.id, event.id);
    if (this.store.get(wakeupRunRecords, id)) return this.store.get(wakeupRunRecords, id);
    return this.store.save(wakeupRunRecords, {
      id,
      wakeup_id: wakeup.id,
      event_id: event.id,
      bot_id: wakeup.bot_id,
      kind: wakeup.rule.kind,
      space: event.space || null,
      scheduled_at: scheduledAt,
      enqueued_at: nowIso,
      consumed_at: null,
      outcome: 'pending',
      outcome_ref: null,
      error: null,
      ...(misfired ? { misfired: true } : {}),
    });
  }

  recordWakeupOutcome(eventId, botId, { outcome, outcome_ref = null, error = null } = {}) {
    const nowIso = new Date().toISOString();
    let updated = 0;
    for (const run of this.store.list(wakeupRunRecords)) {
      if (run.event_id !== eventId || (botId && run.bot_id !== botId)) continue;
      if (run.outcome !== 'pending' && outcome === 'quiet_no_action') continue;
      this.store.save(wakeupRunRecords, {
        id: run.id,
        consumed_at: run.consumed_at || nowIso,
        outcome,
        ...(outcome_ref ? { outcome_ref } : {}),
        ...(error ? { error } : {}),
      });
      updated++;
    }
    if (updated) this.emit('wakeup');
    return updated;
  }

  queueEvent(event, waits = [], matchWakeups = true, excludedBotId) {
    if (event.roomId && this.store.get('rooms', event.roomId)?.archivedAt) {
      matchWakeups = false;
    }
    if (event.type === 'work.tool' && event.roomId) {
      this.noteRoomActivity(event.roomId, 'tool_progress');
    }
    const chainPaused = event.type === 'message' && event.author?.kind === 'bot' && event.roomId &&
      this.roomChainState(event.roomId).paused === true;
    const byBot = new Map();
    const matchedWakeups = [];
    const entry = id => {
      if (!byBot.has(id)) byBot.set(id, { matches: [], waits: [] });
      return byBot.get(id);
    };
    for (const wait of waits) entry(wait.bot_id).waits.push(wait);
    for (const wakeup of matchWakeups ? this.store.list(wakeupRecords) : []) {
      if (wakeup.bot_id === excludedBotId) continue;
      const targetBot = this.store.get('platform-bots', wakeup.bot_id);
      if (!targetBot || !targetBot.enabled || targetBot.archivedAt) continue;
      if (chainPaused && wakeup.rule?.kind === 'room_base') continue;
      if (wakeup.observation && event.type === 'message') {
        const match = this.observationMatch(wakeup, event);
        if (match) entry(wakeup.bot_id).matches.push(match);
        continue;
      }
      if (!this.matches(wakeup, event)) continue;
      try { if (!this.canReadEvent(wakeup.bot_id, event)) continue; }
      catch { /* Delivery will recheck access before the event reaches an inbox. */ }
      entry(wakeup.bot_id).matches.push({ id: wakeup.id, revision: wakeup.revision, kind: wakeup.rule.kind });
      if (wakeup.rule.kind !== 'room_base') matchedWakeups.push(wakeup);
    }
    const existing = this.deliveriesFor(event.id);
    if (event.type !== 'message' && !this.store.get('platform-events', event.id)) this.store.save('platform-events', event);
    for (const wakeup of matchedWakeups) this.recordWakeupRun(wakeup, event);
    for (const [botId, links] of byBot) this.enqueue(botId, event, links.matches, links.waits, existing);
    return byBot.size;
  }

  enqueue(botId, event, matches, waits, deliveries = this.deliveriesFor(event.id)) {
    if (event.type !== 'message' && !this.store.get('platform-events', event.id)) {
      this.store.save('platform-events', event);
    }
    const previous = deliveries.find(item => item.bot_id === botId && item.event_id === event.id);
    const match_sources = unique([...(previous?.match_sources || []), ...matches], item => keyOf(item.id, item.revision, item.kind));
    const wait_refs = unique([...(previous?.wait_refs || []), ...waits], item => item.id);
    if (previous && match_sources.length === (previous.match_sources?.length || 0) && wait_refs.length === (previous.wait_refs?.length || 0)) return previous;
    const roomId = deliveryRoomId(event);
    const saved = this.store.save(deliveryRecords, {
      id: previous?.id ?? keyOf('delivery', botId, event.id),
      bot_id: botId,
      event_id: event.id,
      event_type: event.type,
      ...(roomId ? { room_id: roomId } : {}),
      ...(event.task_id ? { task_id: event.task_id } : {}),
      ...(event.parent_task_id ? { parent_task_id: event.parent_task_id } : {}),
      ...(event.target ? { target: event.target } : {}),
      ...(event.session_id ? { session_id: event.session_id } : {}),
      ...(event.origin_room ? { origin_room: event.origin_room } : {}),
      ...(event.owner_conversation_id ? { owner_conversation_id: event.owner_conversation_id } : {}),
      ...(event.status ? { event_status: event.status } : {}),
      ...(event.result_position ? { result_position: event.result_position } : {}),
      ...(event.fallback_reason ? { fallback_reason: event.fallback_reason } : {}),
      ...(event.fallback_guidance ? { fallback_guidance: event.fallback_guidance } : {}),
      match_sources,
      wait_refs,
      revision: (previous ? previous.revision ?? 1 : 0) + 1,
      status: 'pending',
      received_at: null,
      processed_at: null,
      sent_wait_access: null,
      retry_at: null,
      retry_count: 0,
    });
    this.onEnqueue?.();
    return saved;
  }

  tickTime() {
    this.store.transaction(() => {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      for (const row of this.dueWakeups.all(now)) {
        const wakeup = JSON.parse(row.data);
        const { bot_id, rule } = wakeup;
        const scheduledMs = wakeup.next_due;
        const scheduledIso = new Date(scheduledMs).toISOString();
        if (rule.expires_at && Number.isFinite(Date.parse(rule.expires_at)) && Date.parse(rule.expires_at) <= now) {
          this.store.save(wakeupRecords, { id: wakeup.id, enabled: false, archived: true, next_due: null, disabled_reason: 'expired' });
          continue;
        }
        const next_due = rule.interval_ms ? scheduledMs + (Math.floor((now - scheduledMs) / rule.interval_ms) + 1) * rule.interval_ms : null;
        const targetBot = this.store.get('platform-bots', bot_id);
        if (!targetBot || !targetBot.enabled || targetBot.archivedAt) {
          this.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
          continue;
        }
        if (rule.scope?.kind === 'room' && this.store.get('rooms', rule.scope.id)?.archivedAt) {
          this.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
          continue;
        }
        if (rule.scope && !this.canReadReference(rule.scope, { actor: { kind: 'bot', id: bot_id } })) {
          this.store.save(wakeupRecords, {
            id: wakeup.id,
            enabled: false,
            next_due: null,
            disabled_reason: 'scope_unavailable',
            disabled_at: nowIso,
            revision: (wakeup.revision || 0) + 1,
          });
          this.emit('wakeup', { id: wakeup.id, disabled_reason: 'scope_unavailable' });
          continue;
        }
        // Built-in minimal misfire policy: recurring skips missed cycles and records stats; one-shot fires once marked misfired.
        if (rule.interval_ms) {
          const lagMs = now - scheduledMs;
          const graceMs = Math.min(60000, rule.interval_ms);
          if (lagMs > graceMs) {
            const skipped = Math.floor(lagMs / rule.interval_ms) + 1;
            this.store.save(wakeupRecords, {
              id: wakeup.id,
              next_due,
              last_misfired_at: nowIso,
              skipped_count: (wakeup.skipped_count || 0) + skipped,
            });
            continue;
          }
        }
        const misfired = !rule.interval_ms && (now - scheduledMs) > 5000;
        const space = rule.scope?.kind === 'room' || rule.scope?.kind === 'bot' ? rule.scope : { kind: 'bot', id: bot_id };
        if (space.kind === 'room') this.noteRoomActivity(space.id, 'wakeup_time');
        const event = this.store.save('platform-events', {
          id: keyOf('time', wakeup.id, scheduledMs),
          kind: 'event',
          type: 'wakeup.time',
          author: platformAuthor,
          bot_id,
          space,
          ref: rule.scope || null,
          time: scheduledIso,
          scheduled_at: scheduledIso,
          ...(typeof rule.note === 'string' && rule.note.trim() ? { note: rule.note.trim().slice(0, 400) } : {}),
          ...(misfired ? { misfired: true } : {}),
        });
        this.recordWakeupRun(wakeup, event, { scheduledAt: scheduledIso, misfired });
        this.enqueue(bot_id, event, [{ id: wakeup.id, revision: wakeup.revision, kind: 'time' }], []);
        this.store.save(wakeupRecords, {
          id: wakeup.id,
          next_due,
          last_event_id: event.id,
          ...(!rule.interval_ms ? { enabled: false, archived: true } : {}),
        });
      }
    });
  }

  purgePausedDeliveries(botId = null) {
    let purged = 0;
    this.store.transaction(() => {
      for (const row of this.activeDeliveries.all()) {
        const item = JSON.parse(row.data);
        if (botId && item.bot_id !== botId) continue;
        if (item.wait_refs?.length) continue;
        const bot = this.store.get('platform-bots', item.bot_id);
        if (bot && bot.enabled && !bot.archivedAt) continue;
        this.dequeueDelivery(item, 'skipped_while_paused');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  purgeArchivedRoomDeliveries(roomId) {
    let purged = 0;
    this.store.transaction(() => {
      for (const row of this.activeDeliveries.all()) {
        const item = JSON.parse(row.data);
        if (item.room_id !== roomId) continue;
        if (item.wait_refs?.length) continue;
        this.dequeueDelivery(item, 'skipped_while_paused');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  purgeStoppedRoomDeliveries(roomId) {
    let purged = 0;
    this.store.transaction(() => {
      const roomConvIds = new Set(
        this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-conversations'
          AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id)
      );
      const roomSessionIds = new Set([
        ...this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?`).all(roomId).map(r => r.id),
        ...this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id),
      ]);
      for (const row of this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
          AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
        const wait = JSON.parse(row.data);
        const inRoom = (wait.conversation_id && roomConvIds.has(wait.conversation_id))
          || (wait.target?.kind === 'session' && roomSessionIds.has(wait.target.id));
        if (!inRoom) continue;
        this.onWaitSettled?.(wait, 'cancelled');
        this.store.remove(waitRecords, wait.id);
        purged++;
      }
      for (const row of this.activeDeliveries.all()) {
        const item = JSON.parse(row.data);
        const inRoom = item.room_id === roomId
          || item.origin_room?.id === roomId
          || (item.owner_conversation_id && roomConvIds.has(item.owner_conversation_id))
          || (item.target?.kind === 'session' && roomSessionIds.has(item.target.id));
        if (!inRoom) continue;
        this.dequeueDelivery(item, 'cancelled');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  roomStopEpoch(roomId) {
    if (!roomId) return 0;
    const rec = this.store.get(roomControlRecords, roomId);
    return Number.isSafeInteger(rec?.stop_epoch) ? rec.stop_epoch : 0;
  }

  bumpRoomStopEpoch(roomId) {
    if (!roomId) return 0;
    const next = this.roomStopEpoch(roomId) + 1;
    this.store.save(roomControlRecords, {
      id: roomId,
      stop_epoch: next,
      updated_at: new Date().toISOString(),
    });
    return next;
  }

  listRoomTimeWakeups(roomId) {
    if (!roomId) return [];
    const nowMs = Date.now();
    const rows = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
      AND json_extract(data,'$.rule.kind')='time'
      AND json_extract(data,'$.enabled')=1
      AND COALESCE(json_extract(data,'$.archived'),0)=0
      AND COALESCE(json_extract(data,'$.member_active'),1)!=0
      ORDER BY CAST(json_extract(data,'$.next_due') AS REAL) ASC`).all();
    const out = [];
    for (const row of rows) {
      const w = JSON.parse(row.data);
      const scopeRoom = w.rule?.room || (w.rule?.scope?.kind === 'room' ? w.rule.scope.id : null);
      if (scopeRoom !== roomId) continue;
      const nextDue = Number(w.next_due);
      if (!Number.isFinite(nextDue)) continue;
      if (!w.rule?.interval_ms && nextDue < nowMs - 60_000) continue;
      out.push({
        id: w.id,
        bot_id: w.bot_id,
        task_id: w.task_id || null,
        note: typeof w.rule?.note === 'string' ? w.rule.note.trim() : '',
        interval_ms: w.rule?.interval_ms || null,
        next_due: nextDue,
        revision: w.revision ?? 1,
      });
    }
    return out;
  }

  pauseRoomTimeWakeups(roomId, { taskId = null, taskIds = null, reason = 'stopped_by_user' } = {}) {
    if (!roomId) return [];
    const targetIds = taskIds ? new Set(taskIds) : (taskId ? new Set([taskId]) : null);
    const active = this.listRoomTimeWakeups(roomId);
    const paused = [];
    this.store.transaction(() => {
      for (const item of active) {
        if (targetIds && !targetIds.has(item.task_id)) continue;
        const current = this.store.get(wakeupRecords, item.id);
        if (!current || !current.enabled) continue;
        this.store.save(wakeupRecords, {
          id: current.id,
          enabled: false,
          disabled_reason: reason,
          revision: (current.revision ?? 0) + 1,
        });
        this.cancelRulePendingDeliveries(current.id, current.bot_id, reason);
        paused.push({ id: current.id, bot_id: current.bot_id, note: item.note });
      }
    });
    if (paused.length) {
      this.emit('wakeup', { room_id: roomId, paused_count: paused.length });
      this.emit('room', { id: roomId });
    }
    return paused;
  }

  purgeTaskDeliveries(roomId, taskIds = [], sessionIds = []) {
    const taskSet = new Set(Array.isArray(taskIds) ? taskIds : [taskIds].filter(Boolean));
    const sessionSet = new Set(Array.isArray(sessionIds) ? sessionIds : []);
    if (!taskSet.size && !sessionSet.size) return 0;
    let purged = 0;
    this.store.transaction(() => {
      if (sessionSet.size) {
        for (const row of this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
            AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
          const wait = JSON.parse(row.data);
          if (wait.target?.kind === 'session' && sessionSet.has(wait.target.id)) {
            this.onWaitSettled?.(wait, 'cancelled');
            this.store.remove(waitRecords, wait.id);
            purged++;
          }
        }
      }
      for (const row of this.activeDeliveries.all()) {
        const item = JSON.parse(row.data);
        const matchesTask = Boolean(item.task_id && taskSet.has(item.task_id))
          || Boolean(item.parent_task_id && taskSet.has(item.parent_task_id));
        const matchesSession = Boolean(item.target?.kind === 'session' && sessionSet.has(item.target.id))
          || Boolean(item.session_id && sessionSet.has(item.session_id));
        if (!matchesTask && !matchesSession) continue;
        if (roomId && item.room_id && item.room_id !== roomId) continue;
        this.dequeueDelivery(item, 'cancelled');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  removeAllForBot(botId) {
    this.store.transaction(() => {
      for (const wakeup of this.store.list(wakeupRecords)) {
        if (wakeup.bot_id === botId) this.store.remove(wakeupRecords, wakeup.id);
      }
    });
    this.purgePausedDeliveries(botId);
  }

  messageDeliveries(id) {
    const byId = new Map();
    for (const row of this.selectSettledDeliveriesStmt.all(id)) {
      byId.set(row.id, {
        id: row.id,
        bot_id: row.bot_id,
        status: row.status,
        match_sources: row.match_sources ? JSON.parse(row.match_sources) : [],
        received_at: row.received_at || undefined,
      });
    }
    for (const d of this.deliveriesFor(id)) {
      byId.set(d.id, {
        id: d.id,
        bot_id: d.bot_id,
        status: d.status,
        match_sources: d.match_sources,
        received_at: d.received_at,
      });
    }
    return [...byId.values()];
  }

  consume(botId, id, receipt) {
    this.store.transaction(() => {
      const item = this.store.get(deliveryRecords, id);
      if (!item || item.bot_id !== botId || item.status !== 'received' || !receipt || receipt.accepted === false ||
          (receipt.revision ?? 1) !== (item.revision ?? 1)) return;
      const processed_at = new Date().toISOString();
      const included = new Map((item.wait_refs || []).map(wait => [wait.id, wait]));
      const outcomes = new Map(Object.entries(item.wait_receipts ?? {}));
      const event = item.wait_refs?.length ? this.resolveEvent(item) : null;
      let changed = false;
      for (const wait of receipt.waits || []) {
        const link = included.get(wait.id);
        const prior = outcomes.get(wait.id);
        if (!link || !handledWaitStates.has(wait.state) || handledWaitStates.has(prior?.state)) continue;
        const live = this.store.get(waitRecords, wait.id);
        const latest = live?.latest_event_id === item.event_id;
        const accessRevoked = wait.state === 'access_revoked' || wait.result_access === 'revoked' ||
          (link.input_call_id && event && !this.canReadWait(link, event));
        const availability = accessRevoked ? 'revoked' : prior?.availability ?? (latest ? live.availability : undefined);
        outcomes.set(wait.id, { state: wait.state, availability, processed_at });
        changed = true;
        if (latest) {
          const waitTerminal = wait.state === 'cancelled' || wait.state === 'access_revoked' || receiptOutcomes.has(item.event_status);
          const resultPosition = wait.state === 'processed' ? (item.result_position ?? item.event_id) : null;
          if (waitTerminal) {
            this.onWaitSettled?.(live, wait.state, resultPosition, availability);
            this.store.remove(waitRecords, wait.id);
          } else {
            this.store.save(waitRecords, { id: wait.id, status: wait.state, availability, processed_at,
              ...(resultPosition ? { result_position: resultPosition } : {}) });
          }
        }
      }
      if (receipt.processed === true) {
        this.dequeueDelivery(item, 'processed');
        this.recordWakeupOutcome(item.event_id, botId, { outcome: 'quiet_no_action' });
        this.emit('delivery');
      } else if (changed) {
        this.store.save(deliveryRecords, { id, wait_receipts: Object.fromEntries(outcomes) });
        this.emit('delivery');
      }
    });
  }

  resumeAwaitedReceipt(wait) {
    const delivery = this.deliveriesFor(wait.latest_event_id).find(item => item.bot_id === wait.bot_id &&
      item.status === 'dead_letter' && hasTerminalReturn(item) && item.wait_refs.some(link => link.id === wait.id));
    if (delivery) this.store.save(deliveryRecords, { id: delivery.id, status: 'unknown', retry_at: null, dead_letter_at: null });
  }

  retainOpenReceiptWaits(delivery, runtime, inboxChecked = false) {
    const current = this.store.get(deliveryRecords, delivery.id);
    if (!current || (current.revision ?? 1) !== (delivery.revision ?? 1) || !['pending', 'unknown'].includes(current.status)) return null;
    const cancelled = [];
    const waits = current.wait_refs.filter(link => {
      const wait = this.store.get(waitRecords, link.id);
      if (wait?.latest_event_id !== current.event_id || !['pending_delivery', 'received'].includes(wait.status)) return false;
      if (runtime.retainReturnWait(wait, current, inboxChecked)) return true;
      cancelled.push(wait.id);
      return false;
    });
    if (waits.length === current.wait_refs.length) return current;
    return this.store.transaction(() => {
      for (const id of cancelled) {
        const live = this.store.get(waitRecords, id);
        if (live) this.onWaitSettled?.(live, 'cancelled');
        this.store.remove(waitRecords, id);
      }
      if (waits.length) return this.store.save(deliveryRecords, { id: current.id, wait_refs: waits });
      this.dequeueDelivery(current, 'cancelled');
      return null;
    });
  }

  scheduleDeliveryRetry(runtime, delivery, code = 'delivery_retry', keepUnknown = false) {
    const attempts = Math.min(MAX_DELIVERY_RETRIES, (delivery.retry_count || 0) + 1);
    const revision = delivery.revision ?? 1;
    if (attempts === MAX_DELIVERY_RETRIES && hasTerminalReturn(delivery)) {
      if (!this.retainOpenReceiptWaits(delivery, runtime)) return;
    } else if (attempts === MAX_DELIVERY_RETRIES) {
      const deadAt = new Date().toISOString();
      const dead = this.updateDelivery(delivery.id, revision, {
        status: 'dead_letter',
        code,
        retry_count: attempts,
        retry_at: null,
        dead_letter_at: deadAt,
      });
      if (!dead) return;
      this.recordWakeupOutcome(delivery.event_id, delivery.bot_id, { outcome: 'failed', error: code });
      this.emit('delivery.dead_letter', { id: delivery.id, bot_id: delivery.bot_id, event_id: delivery.event_id, code });
      return;
    }
    this.updateDelivery(delivery.id, revision, {
      ...(keepUnknown ? {} : { status: 'pending' }),
      code,
      retry_count: attempts,
      retry_at: Date.now() + deliveryBackoffMs(attempts),
    });
  }

  async flush(runtime) {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const now = Date.now();
      const deliveries = [...this.returningRecords.all(now), ...this.pendingRecords.all(now, 512)];
      for (const row of deliveries) {
        let delivery = JSON.parse(row.data);
        const { id, bot_id, revision = 1, match_sources = [] } = delivery;
        const event = this.resolveEvent(delivery);
        if (!event) {
          this.store.transaction(() => {
            const current = this.store.get(deliveryRecords, id);
            if (current && (current.revision ?? 1) === revision) this.dequeueDelivery(current, 'cancelled');
          });
          continue;
        }
        const extendedRetry = delivery.retry_count >= MAX_DELIVERY_RETRIES;
        if (extendedRetry && delivery.retry_at > now) {
          this.retainOpenReceiptWaits(delivery, runtime);
          continue;
        }
        let prior;
        try { prior = (delivery.status === 'unknown' || extendedRetry) ? await runtime.inboxReceipt(bot_id, id) : null; }
        catch {
          this.scheduleDeliveryRetry(runtime, delivery, 'inbox_receipt_unavailable', true);
          continue;
        }
        const alreadyReceived = prior?.accepted && (prior.revision ?? 1) >= revision;
        if (extendedRetry && !alreadyReceived) {
          delivery = this.retainOpenReceiptWaits(delivery, runtime, true);
          if (!delivery) continue;
        }
        const wait_refs = delivery.wait_refs || [];
        let readable, waitAccess;
        try {
          readable = this.canReadEvent(bot_id, event);
          waitAccess = new Map(wait_refs.map(wait => [wait.id, readable && (!wait.input_call_id || this.canReadWait(wait, event))]));
        } catch {
          this.scheduleDeliveryRetry(runtime, delivery, 'read_check_failed', delivery.status === 'unknown');
          continue;
        }
        const read = readable && (!wait_refs.length || match_sources.length > 0 || [...waitAccess.values()].some(Boolean));
        if (alreadyReceived) {
          const acceptedAccess = new Map([...waitAccess].map(([waitId, allowed]) =>
            [waitId, allowed && delivery.sent_wait_access?.[waitId] !== false]));
          this.markReceived(delivery, acceptedAccess, prior);
          continue;
        }
        if (!read && !wait_refs.length) {
          if (!this.dropDelivery(id, revision, 'access_revoked')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: 'access_revoked' });
          continue;
        }
        const body = read ? event : { id: event.id, kind: 'event', type: event.type, call_id: event.call_id, status: event.status,
          result_position: event.result_position, result_access: 'revoked', time: event.time, author: event.author };
        if (!this.updateDelivery(id, revision, { status: 'unknown', sent_wait_access: Object.fromEntries(waitAccess) }, delivery.status)) continue;
        let result;
        try { result = await runtime.receive({ id, bot_id, event: body, match_sources, wait_refs, revision }); }
        catch (error) {
          if ([400, 403, 404, 409].includes(error.status)) {
            if (!this.dropDelivery(id, revision, 'rejected')) continue;
            this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: error.code || 'delivery_rejected' });
          } else this.scheduleDeliveryRetry(runtime, delivery, error.code || 'receive_failed', true);
          continue;
        }
        if (result?.accepted) this.markReceived(delivery, waitAccess, result);
        else if (result?.retryable !== false) this.scheduleDeliveryRetry(runtime, delivery, result?.code || 'delivery_deferred', false);
        else {
          if (!this.dropDelivery(id, revision, 'rejected')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: result.code || 'delivery_rejected' });
        }
      }
    } finally { this.flushing = false; }
  }

  dropDelivery(id, revision, finalStatus = 'rejected') {
    return this.store.transaction(() => {
      const current = this.store.get(deliveryRecords, id);
      if (!current || (current.revision ?? 1) !== revision || !['pending', 'unknown'].includes(current.status)) return false;
      this.dequeueDelivery(current, finalStatus);
      return true;
    });
  }

  updateDelivery(id, revision, value, expectedStatus) {
    const current = this.store.get(deliveryRecords, id);
    if (!current || (current.revision ?? 1) !== revision || !['pending', 'unknown'].includes(current.status)) return;
    if (expectedStatus && current.status !== expectedStatus) return;
    return this.store.save(deliveryRecords, { id, ...value });
  }

  markReceived(delivery, waitAccess, receipt) {
    this.store.transaction(() => {
      const record = this.updateDelivery(delivery.id, delivery.revision ?? 1, { status: 'received', received_at: new Date().toISOString(),
        sent_wait_access: null, retry_at: null });
      if (!record) return;
      const outcomes = new Map(Object.entries(record.wait_receipts ?? {}));
      for (const wait of record.wait_refs || []) {
        const current = this.store.get(waitRecords, wait.id);
        if (handledWaitStates.has(outcomes.get(wait.id)?.state)) continue;
        const availability = waitAccess.get(wait.id) && receipt?.result_access !== 'revoked' ? 'available' : 'revoked';
        outcomes.set(wait.id, { state: 'received', availability });
        if (current?.latest_event_id === record.event_id && ['pending_delivery', 'received'].includes(current.status)) {
          this.store.save(waitRecords, { id: wait.id, status: 'received', availability });
        }
      }
      if (outcomes.size) this.store.save(deliveryRecords, { id: record.id, wait_receipts: Object.fromEntries(outcomes) });
      this.emit('delivery', { id: record.id, event_id: record.event_id, bot_id: record.bot_id, status: record.status });
      this.consume(record.bot_id, record.id, receipt);
    });
  }
}

const samePosition = (left, right) => (left?.sequence ?? 0) === (right?.sequence ?? 0) && left?.id === right?.id;
