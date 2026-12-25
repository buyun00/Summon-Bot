import { isAcceleratedSpeed, readLocalCodexInheritedSpeed, speedDisplayLabel } from '../models/inference-speed.mjs';
import { activeItemsForRoom } from './speed-panel.mjs';
import { recordTankActivity, projectTankQuota, classifyResetChange, anchoredWindowReset } from './speed-quota.mjs';
import { speedSettingRecords, LIVE_SESSION_STATUSES, speedSettingId, windowKeyOf } from './speed-records.mjs';
import { settleAdvice } from './speed-advice.mjs';
import { summonHubRoomId } from '../bot-management/roles.mjs';

export function noteRoomUserMessage(service, roomId) {
  if (!roomId) return [];
  const active = activeItemsForRoom(service, roomId);
  if (!active.length) return [];
  const touchedTankIds = new Set();
  for (const item of active) {
    const tank = service.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id });
    if (tank) {
      recordTankActivity(service.activitySinceEvalByTank, tank.id, { userMessages: 1 });
      touchedTankIds.add(tank.id);
    }
  }
  return [...touchedTankIds];
}

export function getActiveTankContextsForRoom(service, roomId) {
  if (!roomId) return [];
  const active = activeItemsForRoom(service, roomId);
  if (!active.length) return [];
  let catalog;
  try { catalog = service.models.catalog(); } catch { return []; }
  const tanks = service.models.buildQuotaTanks(catalog, service.engines?.available?.() || []);
  const allContexts = collectActiveTankContexts(service, { catalog, tanks });
  const byTank = new Map();
  for (const item of active) {
    const tank = service.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id, catalog, tanks });
    if (!tank || byTank.has(tank.id)) continue;
    const sharedInfo = allContexts.find(c => c.tank_id === tank.id);
    byTank.set(tank.id, {
      tank_id: tank.id,
      quota: sharedInfo?.quota || projectTankQuota(service.windowSamples, tank),
      room_id: roomId,
      shared_accelerated_room_count: sharedInfo?.shared_accelerated_room_count || 1,
      shared_accelerated_scope_count: sharedInfo?.shared_accelerated_scope_count || active.length,
      activity: sharedInfo?.activity || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 },
    });
  }
  return [...byTank.values()];
}

function collectLiveCodexRoomsWithoutOverride(service) {
  const activeSessions = service.activeSessionRecords() || [];
  const seen = new Set();
  const rooms = [];
  for (const sess of activeSessions) {
    if (!sess || sess.authority_revoked) continue;
    const eng = sess.work_engine?.id || sess.engine;
    if (eng !== 'codex' || !LIVE_SESSION_STATUSES.has(sess.status)) continue;
    const rid = sess.origin_room?.id || (sess.space?.kind === 'room' ? sess.space.id : null);
    if (!rid || seen.has(rid)) continue;
    seen.add(rid);
    const room = service.store.get('rooms', rid);
    if (!room || room.archivedAt) continue;
    const engSettingId = speedSettingId({ roomId: rid, scopeKind: 'room_engine', engineId: 'codex' });
    const existingOverride = service.store.get(speedSettingRecords, engSettingId);
    if (existingOverride?.override_inherited || existingOverride?.active) continue;
    rooms.push({ room_id: rid, room_name: room.name || rid.slice(0, 8) });
  }
  return rooms;
}

/**
 * Collect platform Tank-level global acceleration contexts.
 * - Explicit active room/task settings are grouped by Tank without electing any drifting primary room.
 * - Machine-wide codex/config.toml acceleration is surfaced as a persistent Tank-level fact
 *   (`inherited_codex_speed`) rather than a transient virtual per-room setting, eliminating
 *   `no_active_speed` ping-pong when individual Codex sessions end.
 */
export function collectActiveTankContexts(service, { catalog: catalogInput = null, tanks: tanksInput = null, resetWindowsByTank = new Map() } = {}) {
  let catalog = catalogInput;
  if (!catalog) {
    try { catalog = service.models.catalog(); } catch { return []; }
  }
  const tanks = Array.isArray(tanksInput)
    ? tanksInput
    : service.models.buildQuotaTanks(catalog, service.engines?.available?.() || []);

  const grouped = new Map(); // tankId -> { tank, scopes: [], inheritedCodex: null }
  const seenScopeIds = new Set();
  const ensureBucket = tank => {
    if (!tank) return null;
    let bucket = grouped.get(tank.id);
    if (!bucket) { bucket = { tank, scopes: [], inheritedCodex: null }; grouped.set(tank.id, bucket); }
    return bucket;
  };

  // 1. Explicit active saved settings across all non-archived rooms
  const tasks = service.getTasks?.();
  for (const s of service.listSettings({ activeOnly: true })) {
    const room = service.store.get('rooms', s.room_id);
    if (!room || room.archivedAt) continue;
    if (s.scope_kind === 'task_engine' && s.task_id && tasks) {
      const taskRec = tasks.get?.(s.task_id);
      if (taskRec && ['completed', 'cancelled'].includes(taskRec.status)) continue;
    }
    if (seenScopeIds.has(s.id)) continue;
    const tank = service.resolveTankForTarget({ connectionId: s.connection_id, engineId: s.engine_id, catalog, tanks });
    const bucket = ensureBucket(tank);
    if (!bucket) continue;
    seenScopeIds.add(s.id);
    bucket.scopes.push({ setting: s, room });
  }

  // 2. Machine-wide inherited Codex config.toml acceleration as a Tank-level fact (NOT a transient room setting)
  const inherited = readLocalCodexInheritedSpeed();
  if (inherited && isAcceleratedSpeed(inherited.speed)) {
    const codexTank = service.resolveTankForTarget({ engineId: 'codex', catalog, tanks });
    const bucket = ensureBucket(codexTank);
    if (bucket) {
      bucket.inheritedCodex = {
        speed: inherited.speed,
        label: speedDisplayLabel(inherited.speed),
        source: 'engine_config',
        model_id: service.models?.engineTiers?.('codex')?.standard?.model || null,
        active_codex_rooms: collectLiveCodexRoomsWithoutOverride(service),
      };
    }
  }

  return describeActiveTanks(service, grouped, resetWindowsByTank);
}

export function resolveLegacySpeedQuotaTensions(service) {
  const field = service.getField?.();
  if (!field) return 0;
  let closed = 0;
  try {
    const openSpeedTensions = field.listTensions({
      actor: { kind: 'user', id: 'user' },
      domain: 'room.work',
      tension_type: 'interaction',
    }).filter(t => String(t.subject || '').startsWith('speed:quota:'));
    for (const t of openSpeedTensions) {
      try {
        field.resolveTension(t.id, t.revision, { kind: 'platform', id: 'platform' }, '额度监控已升级为平台 Tank 层直连评估');
        closed++;
      } catch {}
    }
  } catch {}
  return closed;
}

export function onQuotaUpdated(service, tanksInput = null) {
  resolveLegacySpeedQuotaTensions(service);
  let catalog;
  try { catalog = service.models.catalog(); } catch { return []; }
  const tanks = Array.isArray(tanksInput)
    ? tanksInput
    : service.models.buildQuotaTanks(catalog, service.engines?.available?.() || []);
  const nowMs = Date.now();
  const resetWindowsByTank = new Map(); // tankId -> Set<windowKey>
  const totalWindowsByTank = new Map(); // tankId -> number

  for (const tank of tanks) {
    const windows = Array.isArray(tank?.usage?.windows) ? tank.usage.windows : [];
    totalWindowsByTank.set(tank.id, windows.length);
    let byWin = service.windowSamples.get(tank.id);
    if (!byWin) { byWin = new Map(); service.windowSamples.set(tank.id, byWin); }
    for (const w of windows) {
      const rem = Number(w.remainingPercent);
      if (!Number.isFinite(rem)) continue;
      const key = windowKeyOf(w);
      const resetsAt = w.resetsAt || null;
      const prev = byWin.get(key);
      if (!prev) {
        byWin.set(key, { resetsAt, samples: [{ atMs: nowMs, remainingPercent: rem }] });
      } else {
        const { sameWindow, naturalReset } = classifyResetChange(prev.resetsAt, resetsAt, w.durationMinutes);
        if (!sameWindow) {
          // Window naturally reset -> drop old window samples (never extrapolate across resets!)
          if (naturalReset) {
            let set = resetWindowsByTank.get(tank.id);
            if (!set) { set = new Set(); resetWindowsByTank.set(tank.id, set); }
            set.add(key);
          }
          byWin.set(key, { resetsAt, samples: [{ atMs: nowMs, remainingPercent: rem }] });
        } else {
          if (!prev.resetsAt && resetsAt) prev.resetsAt = resetsAt;
          const last = prev.samples.at(-1);
          if (!last || last.remainingPercent !== rem || (nowMs - last.atMs) >= 5 * 60_000) {
            prev.samples.push({ atMs: nowMs, remainingPercent: rem });
            if (prev.samples.length > 24) prev.samples.splice(0, prev.samples.length - 24);
          }
        }
      }
    }
  }

  // Persist per-window reset boundary timestamps so subsequent ticks compare against the real reset boundary
  // instead of Date.now() (neither wiping post-reset downgrades nor reviving pre-reset downgrades!).
  const resetAtIso = new Date(nowMs).toISOString();
  for (const [tankId, resetKeys] of resetWindowsByTank.entries()) {
    if (!resetKeys?.size) continue;
    try {
      const prevTank = service.getTankState(tankId) || {};
      const nextResetMap = { ...(prevTank.last_reset_at_by_window || {}) };
      for (const wk of resetKeys) {
        nextResetMap[wk] = resetAtIso;
      }
      service.saveTankState(tankId, { last_reset_at_by_window: nextResetMap });
    } catch {}
  }

  // Withdraw open advice automatically ONLY when every tracked window on the tank naturally reset
  // (if only the short 5h window reset while weekly did not, keep weekly advice and let QuotaAdvisor re-evaluate!)
  for (const [tankId, resetKeys] of resetWindowsByTank.entries()) {
    const totalWins = totalWindowsByTank.get(tankId) || 0;
    const allWindowsReset = totalWins > 0 && resetKeys.size >= totalWins;
    if (!allWindowsReset) continue;
    for (const adv of service.listAdvice({ tankId, status: 'open' })) {
      settleAdvice(service, adv, 'withdrawn', '额度窗口已自然重置，旧建议已撤回');
      const roomsToEmit = new Set([adv.room_id, summonHubRoomId, ...(adv.affected_room_ids || [])].filter(Boolean));
      for (const rid of roomsToEmit) {
        service.emit('inference_speed', { roomId: rid, adviceId: adv.id });
        service.emit('room', { id: rid });
      }
    }
  }

  return collectActiveTankContexts(service, { catalog, tanks, resetWindowsByTank });
}

function describeActiveTanks(service, grouped, resetWindowsByTank) {
  const contexts = [];
  for (const [tankId, { tank, scopes, inheritedCodex }] of grouped.entries()) {
    const quota = projectTankQuota(service.windowSamples, tank);
    const activity = service.activitySinceEvalByTank.get(tankId) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
    const persisted = service.getTankState(tankId);
    const resetCardSig = quota.reset_credits.status === 'known'
      ? `${quota.reset_credits.availableCount}:${quota.reset_credits.credits.map(c => `${c.resetType}:${c.expiresAt || ''}:${c.status}`).sort().join(',')}`
      : 'unknown';
    const prevResetCardSig = persisted?.last_reset_credits_sig;
    const resetCreditsChanged = prevResetCardSig !== undefined && prevResetCardSig !== null && prevResetCardSig !== resetCardSig;

    const winSig = quota.windows.map(w => {
      const anchoredReset = anchoredWindowReset(service.windowSamples, tankId, w);
      return `${w.window_key || windowKeyOf(w)}:${w.remaining_percent}:${anchoredReset}`;
    }).join('|');
    const scopeSig = scopes
      .map(({ setting }) => `${setting.scope_kind}:${setting.speed}:r${setting.revision}:${setting.keep_on_ack?.acked_at || ''}`)
      .sort()
      .join('|');
    const inheritedSig = inheritedCodex ? `inherited:${inheritedCodex.speed}` : '';
    const snapshotSig = `${winSig}||${resetCardSig}||${quota.balance_label || ''}||${scopes.length}||${scopeSig}||${inheritedSig}`;
    const prevSig = persisted?.last_evaluated_sig || null;
    const resetWins = resetWindowsByTank.get(tankId);
    const resetWindowKeys = resetWins?.size ? [...resetWins] : [];
    const resetWindowNames = resetWins?.size
      ? quota.windows.filter(w => resetWins.has(w.window_key || windowKeyOf(w))).map(w => w.name || w.label)
      : [];

    const persistedResetMap = persisted?.last_reset_at_by_window && typeof persisted.last_reset_at_by_window === 'object'
      ? persisted.last_reset_at_by_window
      : {};
    const resetBoundaryMsForKey = key => {
      const iso = persistedResetMap[key];
      const ms = iso ? Date.parse(iso) : NaN;
      return Number.isFinite(ms) ? ms : null;
    };
    const allTrackedWindowKeys = quota.windows.map(w => w.window_key || windowKeyOf(w));
    const constrainedWindowResetBoundaries = quota.windows
      .filter(w => {
        const wk = w.window_key || windowKeyOf(w);
        return Boolean(resetBoundaryMsForKey(wk))
          || (Number.isFinite(Number(w.remaining_percent)) && Number(w.remaining_percent) <= 0);
      })
      .map(w => resetBoundaryMsForKey(w.window_key || windowKeyOf(w)));
    // Only consider all constrained windows reset when every constrained/zero window has a persisted reset boundary
    // and no active 0% window remains unreset (a 5h short-window reset never wipes an active weekly constraint!).
    const hasUnresetExhaustedWindow = quota.windows.some(w => {
      const wk = w.window_key || windowKeyOf(w);
      return Number.isFinite(Number(w.remaining_percent)) && Number(w.remaining_percent) <= 0 && !resetWins?.has(wk);
    });
    const allResetBoundaryMs = allTrackedWindowKeys
      .map(wk => resetBoundaryMsForKey(wk))
      .filter(ms => ms != null);
    const earliestResetBoundaryMs = (!hasUnresetExhaustedWindow && allResetBoundaryMs.length > 0 && constrainedWindowResetBoundaries.every(ms => ms != null))
      ? Math.min(...allResetBoundaryMs)
      : null;

    const activeScopes = scopes.map(({ setting, room }) => {
      const lr = setting.last_result || null;
      const lrRevValid = !lr?.settings_revision || Number(lr.settings_revision) === Number(setting.revision || 1);
      const lrMs = lr?.recorded_at ? Date.parse(lr.recorded_at) : 0;
      const updatedMs = setting.updated_at ? Date.parse(setting.updated_at) : 0;
      const ackMs = setting.keep_on_ack?.acked_at ? Date.parse(setting.keep_on_ack.acked_at) : 0;
      const boundaryMs = lr?.window_key ? resetBoundaryMsForKey(lr.window_key) : earliestResetBoundaryMs;
      const resetSuperseded = Boolean(boundaryMs != null && Number.isFinite(lrMs) && lrMs > 0 && lrMs < boundaryMs);
      const lrFresh = Boolean(
        lr && lrRevValid && !resetSuperseded
        && (!Number.isFinite(updatedMs) || !Number.isFinite(lrMs) || lrMs >= updatedMs - 5000)
        && (!Number.isFinite(ackMs) || !Number.isFinite(lrMs) || lrMs > ackMs),
      );
      return {
        id: setting.id,
        room_id: setting.room_id,
        room_name: room?.name || setting.room_id.slice(0, 8),
        scope_kind: setting.scope_kind,
        engine_id: setting.engine_id || null,
        connection_id: setting.connection_id || null,
        model_id: setting.model_id || null,
        task_id: setting.task_id || null,
        task_title: setting.task_title || null,
        speed: setting.speed,
        label: setting.label || speedDisplayLabel(setting.speed),
        source: setting.source || 'user',
        revision: setting.revision || 1,
        eligibility: setting.eligibility || 'eligible',
        last_result_status: lrFresh ? (lr.status || null) : null,
        last_result_at: lrFresh ? (lr.recorded_at || null) : null,
        updated_at: setting.updated_at || null,
        keep_on_ack: setting.keep_on_ack || null,
      };
    });

    const roomBuckets = new Map();
    for (const sc of activeScopes) {
      let rb = roomBuckets.get(sc.room_id);
      if (!rb) { rb = { room_id: sc.room_id, room_name: sc.room_name, scopes: [] }; roomBuckets.set(sc.room_id, rb); }
      rb.scopes.push(sc);
    }
    const activeRooms = [...roomBuckets.values()].map(rb => ({
      room_id: rb.room_id,
      room_name: rb.room_name,
      scope_count: rb.scopes.length,
      scopes: rb.scopes.map(sc => ({ id: sc.id, scope_kind: sc.scope_kind, speed: sc.speed, label: sc.label, task_title: sc.task_title })),
    }));
    const downgraded = activeScopes.some(sc => sc.last_result_status === 'downgraded_standard');
    const openAdvice = service.listAdvice({ tankId, status: 'open' }).map(a => ({
      id: a.id,
      scope: a.scope || 'room',
      surface: a.surface,
      headline: a.headline,
      message: a.message,
      recommended_action: a.recommended_action,
      context_signature: a.context_signature,
      created_at: a.created_at,
    }));

    contexts.push({
      tank_id: tankId,
      quota,
      snapshot_signature: snapshotSig,
      reset_credits_sig: resetCardSig,
      changed: snapshotSig !== prevSig,
      reset_detected: Boolean(resetWins?.size),
      reset_window_keys: resetWindowKeys,
      reset_window_names: resetWindowNames,
      reset_credits_changed: resetCreditsChanged,
      downgraded,
      active_scopes: activeScopes,
      active_rooms: activeRooms,
      inherited_codex_speed: inheritedCodex,
      shared_accelerated_room_count: activeRooms.length + (inheritedCodex ? inheritedCodex.active_codex_rooms.filter(r => !roomBuckets.has(r.room_id)).length : 0),
      shared_accelerated_scope_count: activeScopes.length + (inheritedCodex ? 1 : 0),
      tank_keep_on_ack: persisted?.keep_on_ack || null,
      previous_watchpoint: persisted?.watchpoint || null,
      open_advice: openAdvice,
      activity: { ...activity },
    });
  }
  return contexts;
}
