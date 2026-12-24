import { speedSettingRecords, speedAdviceRecords, speedTankStateRecords, windowKeyOf, cleanText } from './speed-records.mjs';
import { resolveRoomChatTarget, resolveEngineTarget, resolveTankForTarget, capabilitiesForRoom } from './speed-targets.mjs';
import { setSpeed, clearSpeed } from './speed-settings.mjs';
import { resolveChatSpeed, resolveEngineSpeed } from './speed-resolution.mjs';
import { recordChatResult, recordEngineResult, onTaskEnded, onSessionEnded } from './speed-receipts.mjs';
import { roomSpeedSummary } from './speed-panel.mjs';
import { publishAdvice, actOnAdvice, syncTensionsAfterClear, withdrawAdviceForTank } from './speed-advice.mjs';
import { noteRoomUserMessage, getActiveTankContextsForRoom, collectActiveTankContexts, onQuotaUpdated, resolveLegacySpeedQuotaTensions } from './speed-activity.mjs';

export { speedSettingRecords, speedAdviceRecords, speedTankStateRecords, speedSettingId } from './speed-records.mjs';

function snapshotWindowsMap(quota, nowIso = new Date().toISOString()) {
  const out = {};
  for (const w of (quota?.windows || [])) {
    const key = w.window_key || windowKeyOf(w);
    const rem = Number(w.remaining_percent);
    if (!Number.isFinite(rem)) continue;
    out[key] = {
      remaining_percent: rem,
      resets_at: w.resets_at || null,
      name: w.name || w.label || key,
      observed_at: nowIso,
    };
  }
  return out;
}

function matchWindowInQuota(quota, rawKey) {
  const windows = Array.isArray(quota?.windows) ? quota.windows : [];
  const exact = windows.find(w => (w.window_key || windowKeyOf(w)) === rawKey);
  if (exact) return exact;
  const lower = String(rawKey || '').trim().toLowerCase();
  if (!lower) return null;
  return windows.find(w => {
    const name = String(w.name || w.label || '').trim().toLowerCase();
    const limitId = String(w.limit_id || '').trim().toLowerCase();
    return name === lower || limitId === lower;
  }) || null;
}

export class InferenceSpeedService {
  constructor({ store, models, engines, emit = () => {}, getRoom = () => null, getTasks = () => null, getExecutions = () => null, getRuntime = () => null, getNerves = () => null, getField = () => null, canUseModel = () => true, activeSessionRecords = () => [] }) {
    Object.assign(this, {
      store, models, engines, emit, getRoom, getTasks, getExecutions, getRuntime, getNerves, getField, canUseModel, activeSessionRecords,
    });
    this.inFlightByScope = new Map(); // settingId -> Set<token>
    this.windowSamples = new Map(); // tankId -> Map<windowKey, { resetsAt, samples: [{ atMs, remainingPercent }] }>
    this.activitySinceEvalByTank = new Map(); // tankId -> { acceleratedCalls, userMessages, lastAtMs }
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS inference_speed_room ON records(json_extract(data,'$.room_id')) WHERE kind='${speedSettingRecords}';
      CREATE INDEX IF NOT EXISTS inference_speed_advice_room ON records(json_extract(data,'$.room_id'), json_extract(data,'$.status')) WHERE kind='${speedAdviceRecords}';
    `);
  }

  listSettings({ roomId = null, activeOnly = false } = {}) {
    const all = this.store.list(speedSettingRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (activeOnly && item.active !== true) return false;
      return true;
    });
  }

  getSetting(id) {
    return id ? this.store.get(speedSettingRecords, id) : null;
  }

  listAdvice({ roomId = null, status = 'open', settingId = null, tankId = null, scope = null } = {}) {
    const all = this.store.list(speedAdviceRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (settingId && item.setting_id !== settingId) return false;
      if (tankId && item.tank_id !== tankId) return false;
      if (scope && (item.scope || 'room') !== scope) return false;
      if (status && item.status !== status) return false;
      return true;
    }).sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  }

  getAdvice(id) {
    return id ? this.store.get(speedAdviceRecords, id) : null;
  }

  getTankState(tankId) {
    return tankId ? this.store.get(speedTankStateRecords, tankId) : null;
  }

  saveTankState(tankId, patch = {}) {
    if (!tankId) return null;
    const nowIso = new Date().toISOString();
    const existing = this.getTankState(tankId) || { id: tankId, tank_id: tankId, created_at: nowIso };
    return this.store.save(speedTankStateRecords, {
      ...existing,
      ...patch,
      id: tankId,
      tank_id: tankId,
      updated_at: nowIso,
    });
  }

  /**
   * Persist AI-chosen per-window watchpoints verbatim (zero magic clamping or threshold overrides).
   * Records current window percent as baseline so trigger admission is strictly edge-triggered.
   */
  saveTankWatchpoint(tankId, watchpointInput, currentQuota = null, { snapshotSig = null, resetCreditsSig = null, downgraded = false, nowMs = Date.now() } = {}) {
    if (!tankId) return null;
    const nowIso = new Date(nowMs).toISOString();
    const currentWindows = snapshotWindowsMap(currentQuota, nowIso);
    const prev = this.getTankState(tankId);
    const normalizedWindows = {};
    const rawWindows = watchpointInput && typeof watchpointInput === 'object' && watchpointInput.windows && typeof watchpointInput.windows === 'object'
      ? watchpointInput.windows
      : null;

    if (rawWindows) {
      for (const [rawKey, spec] of Object.entries(rawWindows)) {
        if (!spec || typeof spec !== 'object') continue;
        const below = Number(spec.below_percent);
        if (!Number.isFinite(below) || below < 0 || below > 100) continue;
        const matched = matchWindowInQuota(currentQuota, rawKey);
        const canonicalKey = matched ? (matched.window_key || windowKeyOf(matched)) : String(rawKey).trim();
        if (!canonicalKey) continue;
        const baselinePercent = matched && Number.isFinite(Number(matched.remaining_percent))
          ? Number(matched.remaining_percent)
          : (currentWindows[canonicalKey]?.remaining_percent ?? null);
        // Edge-trigger safety: if the window is ALREADY below the requested threshold at set time,
        // store armed=false so it never self-triggers until a reset/recovery climbs back >= below_percent.
        const armed = baselinePercent == null || baselinePercent >= below;
        normalizedWindows[canonicalKey] = {
          below_percent: below,
          baseline_percent: baselinePercent,
          resets_at: matched?.resets_at || currentWindows[canonicalKey]?.resets_at || null,
          armed,
        };
      }
    }

    let nextCheckAt = null;
    if (typeof watchpointInput?.next_check_at === 'string' && watchpointInput.next_check_at.trim()) {
      const parsedMs = Date.parse(watchpointInput.next_check_at.trim());
      if (Number.isFinite(parsedMs) && parsedMs > nowMs) {
        nextCheckAt = new Date(parsedMs).toISOString();
      }
    }
    const reason = typeof watchpointInput?.reason === 'string' && watchpointInput.reason.trim()
      ? cleanText(watchpointInput.reason, 240)
      : null;

    const watchpoint = (Object.keys(normalizedWindows).length || nextCheckAt || reason)
      ? {
          windows: normalizedWindows,
          next_check_at: nextCheckAt,
          reason,
          set_at: nowIso,
        }
      : null;

    this.activitySinceEvalByTank.set(tankId, { acceleratedCalls: 0, userMessages: 0, lastAtMs: nowMs });
    return this.saveTankState(tankId, {
      ...(snapshotSig ? { last_evaluated_sig: snapshotSig } : {}),
      ...(resetCreditsSig !== null && resetCreditsSig !== undefined ? { last_reset_credits_sig: resetCreditsSig } : {}),
      last_evaluated_at: nowIso,
      last_windows: Object.keys(currentWindows).length ? currentWindows : (prev?.last_windows || {}),
      last_downgraded: Boolean(downgraded),
      watchpoint,
    });
  }

  /**
   * Pure zero-token edge-triggered admission gate for a quota Tank.
   * Triggers ONLY on:
   *   1) Initial activation (no persisted evaluation baseline yet),
   *   2) Four objective hard events: natural reset, reset-credits change, exhaustion (edge to 0%) / downgrade (edge),
   *      or explicit speed activation (dispatched via onSpeedActivated),
   *   3) Persisted AI watchpoint crossing (previous >= below_percent -> current < below_percent) or watchpoint next_check_at due.
   */
  evaluateTankTrigger(ctx, nowMs = Date.now()) {
    if (!ctx?.tank_id) return { trigger: false, reasons: [] };
    const prev = this.getTankState(ctx.tank_id);
    const nowIso = new Date(nowMs).toISOString();
    const curWindows = snapshotWindowsMap(ctx.quota, nowIso);
    const reasons = [];

    // Hard events (always wake immediately)
    if (ctx.reset_detected) {
      reasons.push(`reset_detected:${(ctx.reset_window_names || []).join(',') || 'window'}`);
    }
    if (ctx.reset_credits_changed) {
      reasons.push('reset_credits_changed');
    }
    for (const [winKey, cur] of Object.entries(curWindows)) {
      const prevRem = prev?.last_windows?.[winKey]?.remaining_percent;
      if (cur.remaining_percent <= 0 && (prevRem == null || prevRem > 0)) {
        reasons.push(`quota_exhausted:${cur.name || winKey}`);
      }
    }
    if (ctx.downgraded && !prev?.last_downgraded) {
      reasons.push('platform_downgraded');
    }

    // First-ever active evaluation on this Tank so QuotaAdvisor can set initial per-window watchpoints
    if (!prev?.last_evaluated_at) {
      reasons.push('initial_tank_activation');
    }

    // Persisted AI per-window watchpoint crossings (strict edge-triggering; never re-fires if already below).
    // IMPORTANT: Do NOT consume triggered watchpoints or overwrite trigger baselines BEFORE QuotaAdvisor succeeds!
    // If no trigger fires, update observed samples and re-arm any recovered watchpoints immediately.
    const rearmedWatchpoint = prev?.watchpoint ? {
      ...prev.watchpoint,
      windows: { ...(prev.watchpoint.windows || {}) },
    } : null;
    let watchpointRearmed = false;

    if (rearmedWatchpoint?.windows) {
      for (const [winKey, wp] of Object.entries(rearmedWatchpoint.windows)) {
        const cur = curWindows[winKey];
        if (!cur) continue;
        const prevRem = prev?.last_windows?.[winKey]?.remaining_percent ?? wp.baseline_percent;
        const crossed = wp.armed !== false
          && (prevRem == null || prevRem >= wp.below_percent)
          && cur.remaining_percent < wp.below_percent;
        if (crossed) {
          reasons.push(`watchpoint_crossed:${cur.name || winKey}<${wp.below_percent}%`);
        } else if (wp.armed === false && cur.remaining_percent >= wp.below_percent) {
          // Window recovered above threshold (e.g. after natural reset): re-arm edge detector.
          rearmedWatchpoint.windows[winKey] = { ...wp, armed: true, baseline_percent: cur.remaining_percent };
          watchpointRearmed = true;
        }
      }
    }

    if (rearmedWatchpoint?.next_check_at) {
      const dueMs = Date.parse(rearmedWatchpoint.next_check_at);
      if (Number.isFinite(dueMs) && dueMs <= nowMs) {
        reasons.push('watchpoint_due');
      }
    }

    if (reasons.length === 0) {
      // Safe to advance quiet observed snapshot & re-armed watchpoints when no evaluation is triggered.
      this.saveTankState(ctx.tank_id, {
        last_windows: Object.keys(curWindows).length ? curWindows : (prev?.last_windows || {}),
        last_downgraded: Boolean(ctx.downgraded),
        ...(ctx.reset_credits_sig ? { last_reset_credits_sig: ctx.reset_credits_sig } : {}),
        ...(watchpointRearmed ? { watchpoint: rearmedWatchpoint } : {}),
      });
    } else if (watchpointRearmed) {
      this.saveTankState(ctx.tank_id, { watchpoint: rearmedWatchpoint });
    }

    return { trigger: reasons.length > 0, reasons };
  }

  recordTankKeepOnAck(tankId, { contextSignature = null, reason = '', adviceId = null } = {}) {
    if (!tankId) return null;
    const nowIso = new Date().toISOString();
    return this.saveTankState(tankId, {
      keep_on_ack: {
        acked_at: nowIso,
        context_signature: contextSignature || null,
        reason: cleanText(reason, 200) || null,
        advice_id: adviceId || null,
      },
    });
  }

  inFlightCount(settingId) {
    return this.inFlightByScope.get(settingId)?.size || 0;
  }

  markInFlight(settingId, tokenId, active) {
    if (!settingId || !tokenId) return;
    if (active) {
      let set = this.inFlightByScope.get(settingId);
      if (!set) { set = new Set(); this.inFlightByScope.set(settingId, set); }
      set.add(tokenId);
    } else {
      const set = this.inFlightByScope.get(settingId);
      if (set) {
        set.delete(tokenId);
        if (!set.size) this.inFlightByScope.delete(settingId);
      }
    }
  }

  resolveRoomChatTarget(roomId, preferredBotId) {
    return resolveRoomChatTarget(this, roomId, preferredBotId);
  }

  resolveEngineTarget(engineId, options) {
    return resolveEngineTarget(this, engineId, options);
  }

  resolveTankForTarget(options) {
    return resolveTankForTarget(this, options);
  }

  capabilitiesForRoom(roomId, options) {
    return capabilitiesForRoom(this, roomId, options);
  }

  setSpeed(args, context) {
    return setSpeed(this, args, context);
  }

  clearSpeed(args, context) {
    return clearSpeed(this, args, context);
  }

  /**
   * Re-read live speed setting right before a chat model request is dispatched.
   * Strictly applies ONLY to room main chat (`conversation` / `deep_discuss`), NEVER to
   * fast_read, task_observer, room_dream, reflection, compression, pulse_glance, quota_advisor, or pi_session.
   */
  resolveChatSpeed(options) {
    return resolveChatSpeed(this, options);
  }

  /**
   * Re-read live speed setting right before a work engine turn (initial, resume `kind:"next"`, or retry).
   */
  resolveEngineSpeed(options) {
    return resolveEngineSpeed(this, options);
  }

  recordChatResult(options) {
    return recordChatResult(this, options);
  }

  recordEngineResult(options) {
    return recordEngineResult(this, options);
  }

  onTaskEnded(roomId, taskId, status) {
    return onTaskEnded(this, roomId, taskId, status);
  }

  onSessionEnded(session) {
    return onSessionEnded(this, session);
  }

  /**
   * Builds the unified host speed snapshot for a room.
   * Lightweight (`includePanel: false`) goes into `/api/state` rooms; full (`includePanel: true`)
   * powers `GET /api/rooms/:id/speed` and the bolt popover/bottom sheet.
   */
  roomSpeedSummary(roomId, options) {
    return roomSpeedSummary(this, roomId, options);
  }

  publishAdvice(args, context) {
    return publishAdvice(this, args, context);
  }

  actOnAdvice(adviceId, options, context) {
    return actOnAdvice(this, adviceId, options, context);
  }

  noteRoomUserMessage(roomId) {
    return noteRoomUserMessage(this, roomId);
  }

  getActiveTankContextsForRoom(roomId) {
    return getActiveTankContextsForRoom(this, roomId);
  }

  collectActiveTankContexts(options) {
    return collectActiveTankContexts(this, options);
  }

  resolveLegacySpeedQuotaTensions() {
    return resolveLegacySpeedQuotaTensions(this);
  }

  /**
   * Called whenever `models.usage` updates. Records per-window consumption samples strictly
   * within the same reset window (never extrapolates across resets), withdraws obsolete advice
   * only when ALL windows on that tank reset, and returns Tank-level active-acceleration contexts.
   */
  onQuotaUpdated(tanksInput) {
    return onQuotaUpdated(this, tanksInput);
  }

  /**
   * Hard event: user explicitly enabled or changed acceleration on a Tank.
   * Dispatches single-hop platform QuotaAdvisor so initial/updated watchpoints are established.
   */
  onSpeedActivated(tankId, { reason = 'speed_activated' } = {}) {
    if (!tankId) return;
    const advisor = this.getRuntime?.()?.quotaAdvisor;
    if (!advisor?.enqueueTank) return;
    const contexts = this.collectActiveTankContexts();
    const ctx = contexts.find(c => c.tank_id === tankId);
    if (!ctx) return;
    advisor.enqueueTank(ctx, [reason]);
  }

  /**
   * Hard event: platform returned standard speed while accelerated speed was requested.
   * Edge-triggered against persisted `last_downgraded` (updated upon QuotaAdvisor completion so failures retain pending signal).
   */
  onDowngradeObserved(tankId) {
    if (!tankId) return;
    const prev = this.getTankState(tankId);
    if (prev?.last_downgraded) return;
    const advisor = this.getRuntime?.()?.quotaAdvisor;
    if (!advisor?.enqueueTank || advisor.isTankActive?.(tankId)) return;
    const contexts = this.collectActiveTankContexts();
    const ctx = contexts.find(c => c.tank_id === tankId);
    if (!ctx) return;
    advisor.enqueueTank({ ...ctx, downgraded: true }, ['platform_downgraded']);
  }

  /**
   * Zero-token sweep called from AttentionScheduler.tick(nowMs) to wake QuotaAdvisor
   * for any active Tank whose persisted AI watchpoint `next_check_at` has come due.
   * Leaves `next_check_at` intact until QuotaAdvisor finishes and writes its new watchpoint (avoiding lost wakes on failure).
   */
  listDueQuotaWatchpoints(nowMs = Date.now()) {
    const states = this.store.list(speedTankStateRecords);
    const dueTankIds = new Set();
    for (const st of states) {
      const nextIso = st?.watchpoint?.next_check_at;
      if (!nextIso) continue;
      const dueMs = Date.parse(nextIso);
      if (Number.isFinite(dueMs) && dueMs <= nowMs) {
        dueTankIds.add(st.tank_id || st.id);
      }
    }
    if (!dueTankIds.size) return [];
    const advisor = this.getRuntime?.()?.quotaAdvisor;
    const activeContexts = this.collectActiveTankContexts();
    const due = [];
    for (const ctx of activeContexts) {
      if (!dueTankIds.has(ctx.tank_id)) continue;
      if (advisor?.isTankActive?.(ctx.tank_id)) continue;
      due.push({ ctx, reasons: ['watchpoint_due'] });
    }
    // Clear stale timers ONLY for Tanks that no longer have active acceleration
    const activeIds = new Set(activeContexts.map(c => c.tank_id));
    for (const tankId of dueTankIds) {
      if (activeIds.has(tankId)) continue;
      const prev = this.getTankState(tankId);
      if (prev?.watchpoint?.next_check_at) {
        this.saveTankState(tankId, {
          watchpoint: { ...prev.watchpoint, next_check_at: null },
        });
      }
    }
    return due;
  }

  markTankEvaluated(tankId, snapshotSig, { resetCreditsSig = null, quota = null, downgraded = null } = {}) {
    if (!tankId) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const patch = {
      last_evaluated_at: nowIso,
      ...(snapshotSig ? { last_evaluated_sig: snapshotSig } : {}),
      ...(resetCreditsSig !== null && resetCreditsSig !== undefined ? { last_reset_credits_sig: resetCreditsSig } : {}),
      ...(downgraded !== null && downgraded !== undefined ? { last_downgraded: Boolean(downgraded) } : {}),
    };
    if (quota) {
      const winMap = snapshotWindowsMap(quota, nowIso);
      if (Object.keys(winMap).length) patch.last_windows = winMap;
    }
    this.saveTankState(tankId, patch);
    this.activitySinceEvalByTank.set(tankId, { acceleratedCalls: 0, userMessages: 0, lastAtMs: nowMs });
  }

  reconcileTankAdviceAfterClear(tankId) {
    if (!tankId) return;
    const activeContexts = this.collectActiveTankContexts();
    if (!activeContexts.some(c => c.tank_id === tankId)) {
      withdrawAdviceForTank(this, tankId, 'turned_off');
    }
  }

  removeForRoom(roomId) {
    if (!roomId) return;
    const touchedTankIds = new Set();
    for (const s of this.listSettings({ roomId })) {
      const tank = this.resolveTankForTarget({ connectionId: s.connection_id, engineId: s.engine_id });
      if (tank?.id) touchedTankIds.add(tank.id);
      this.inFlightByScope.delete(s.id);
      this.store.remove(speedSettingRecords, s.id);
    }
    for (const adv of this.listAdvice({ roomId, status: null })) {
      if (adv.scope === 'tank') continue;
      this.store.remove(speedAdviceRecords, adv.id);
    }
    for (const tankId of touchedTankIds) {
      this.reconcileTankAdviceAfterClear(tankId);
    }
    syncTensionsAfterClear(this, roomId);
  }
}
