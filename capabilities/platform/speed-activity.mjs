import { isAcceleratedSpeed, readLocalCodexInheritedSpeed, speedDisplayLabel } from '../models/inference-speed.mjs';
import { activeItemsForRoom } from './speed-panel.mjs';
import { recordTankActivity, projectTankQuota, classifyResetChange, anchoredWindowReset } from './speed-quota.mjs';
import { speedSettingRecords, LIVE_SESSION_STATUSES, speedSettingId } from './speed-records.mjs';
import { settleAdvice } from './speed-advice.mjs';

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
  const byTank = new Map();
  for (const item of active) {
    const tank = service.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id, catalog, tanks });
    if (!tank || byTank.has(tank.id)) continue;
    const quota = projectTankQuota(service.windowSamples, tank);
    const activity = service.activitySinceEvalByTank.get(tank.id) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
    const allContexts = collectGroupedActiveTankContexts(service, catalog, tanks);
    const sharedInfo = allContexts.find(c => c.tank_id === tank.id);
    byTank.set(tank.id, {
      tank_id: tank.id,
      quota,
      primary_room_id: roomId,
      primary_setting: {
        id: item.id,
        revision: item.revision,
        speed: item.speed,
        label: item.label,
        scope_kind: item.scope_kind,
        model_id: item.model_id,
        source: item.source || 'user',
        keep_on_ack: service.store.get(speedSettingRecords, item.id)?.keep_on_ack || null,
      },
      shared_accelerated_room_count: sharedInfo?.shared_accelerated_room_count || 1,
      shared_accelerated_scope_count: sharedInfo?.shared_accelerated_scope_count || active.length,
      activity: { ...activity },
    });
  }
  return [...byTank.values()];
}

function collectGroupedActiveTankContexts(service, catalog, tanks, resetWindowsByTank = new Map()) {
  const grouped = new Map(); // tankId -> { tank, scopes: [] }
  const seenScopeIds = new Set();
  const addScope = (tank, setting, room) => {
    if (!tank || !setting || seenScopeIds.has(setting.id)) return;
    seenScopeIds.add(setting.id);
    let bucket = grouped.get(tank.id);
    if (!bucket) { bucket = { tank, scopes: [] }; grouped.set(tank.id, bucket); }
    bucket.scopes.push({ setting, room });
  };

  // 1. Explicit active saved settings
  for (const s of service.listSettings({ activeOnly: true })) {
    const room = service.store.get('rooms', s.room_id);
    if (!room || room.archivedAt) continue;
    const tank = service.resolveTankForTarget({ connectionId: s.connection_id, engineId: s.engine_id, catalog, tanks });
    addScope(tank, s, room);
  }

  // 2. Rooms actively running Codex under machine-wide inherited config.toml Fast/Ultra (not overridden)
  const inherited = readLocalCodexInheritedSpeed();
  if (inherited && isAcceleratedSpeed(inherited.speed)) {
    const codexTank = service.resolveTankForTarget({ engineId: 'codex', catalog, tanks });
    if (codexTank) {
      const activeSessions = service.activeSessionRecords() || [];
      const activeCodexRoomIds = new Set();
      for (const sess of activeSessions) {
        if (!sess || sess.authority_revoked) continue;
        const eng = sess.work_engine?.id || sess.engine;
        if (eng !== 'codex' || !LIVE_SESSION_STATUSES.has(sess.status)) continue;
        const rid = sess.origin_room?.id || (sess.space?.kind === 'room' ? sess.space.id : null);
        if (rid) activeCodexRoomIds.add(rid);
      }
      for (const rid of activeCodexRoomIds) {
        const room = service.store.get('rooms', rid);
        if (!room || room.archivedAt) continue;
        const engSettingId = speedSettingId({ roomId: rid, scopeKind: 'room_engine', engineId: 'codex' });
        const existingOverride = service.store.get(speedSettingRecords, engSettingId);
        if (existingOverride?.override_inherited || existingOverride?.active) continue;
        addScope(codexTank, {
          id: engSettingId,
          room_id: rid,
          scope_kind: 'room_engine',
          engine_id: 'codex',
          connection_id: null,
          model_id: service.models?.engineTiers?.('codex')?.standard?.model || null,
          speed: inherited.speed,
          label: speedDisplayLabel(inherited.speed),
          source: 'engine_config',
          revision: 0,
          updated_at: new Date().toISOString(),
          keep_on_ack: null,
        }, room);
      }
    }
  }

  return describeActiveTanks(service, grouped, resetWindowsByTank);
}

export function onQuotaUpdated(service, tanksInput = null) {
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
      const key = `${w.limitId || 'default'}:${w.durationMinutes || 0}`;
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

  // Withdraw open advice automatically ONLY when every tracked window on the tank naturally reset
  // (if only the short 5h window reset while weekly did not, keep weekly advice and let tension re-evaluate!)
  for (const [tankId, resetKeys] of resetWindowsByTank.entries()) {
    const totalWins = totalWindowsByTank.get(tankId) || 0;
    const allWindowsReset = totalWins > 0 && resetKeys.size >= totalWins;
    if (!allWindowsReset) continue;
    for (const adv of service.listAdvice({ status: 'open' })) {
      if (adv.tank_id === tankId) {
        settleAdvice(service, adv, 'withdrawn', '额度窗口已自然重置，旧建议已撤回');
        service.emit('inference_speed', { roomId: adv.room_id, adviceId: adv.id });
        service.emit('room', { id: adv.room_id });
      }
    }
  }

  return collectGroupedActiveTankContexts(service, catalog, tanks, resetWindowsByTank);
}

function describeActiveTanks(service, grouped, resetWindowsByTank) {
  const contexts = [];
  for (const [tankId, { tank, scopes }] of grouped.entries()) {
    const quota = projectTankQuota(service.windowSamples, tank);
    const activity = service.activitySinceEvalByTank.get(tankId) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
    const resetCardSig = quota.reset_credits.status === 'known'
      ? `${quota.reset_credits.availableCount}:${quota.reset_credits.credits.map(c => `${c.resetType}:${c.expiresAt || ''}:${c.status}`).sort().join(',')}`
      : 'unknown';
    const prevResetCardSig = service.lastResetCreditsSigByTank.get(tankId);
    const resetCreditsChanged = prevResetCardSig !== undefined && prevResetCardSig !== resetCardSig;
    service.lastResetCreditsSigByTank.set(tankId, resetCardSig);

    const winSig = quota.windows.map(w => {
      const anchoredReset = anchoredWindowReset(service.windowSamples, tankId, w);
      return `${w.limit_id}:${w.duration_minutes}:${w.remaining_percent}:${anchoredReset}`;
    }).join('|');
    // Privacy-safe fingerprint: do NOT embed other rooms' setting/task/credit IDs
    const scopeSig = scopes.map(({ setting }) => `${setting.scope_kind}:${setting.speed}:r${setting.revision}:${setting.keep_on_ack?.acked_at || ''}`).sort().join('|');
    const snapshotSig = `${winSig}||${resetCardSig}||${quota.balance_label || ''}||${scopes.length}||${scopeSig}`;
    const prevSig = service.lastEvaluatedSigByTank.get(tankId);
    const resetWins = resetWindowsByTank.get(tankId);
    const resetWindowNames = resetWins?.size
      ? quota.windows.filter(w => resetWins.has(`${w.limit_id || 'default'}:${w.duration_minutes || 0}`)).map(w => w.name || w.label)
      : [];
    const hasActivity = activity.acceleratedCalls > 0 || activity.userMessages > 0 || Boolean(resetWins?.size) || resetCreditsChanged;
    const changed = snapshotSig !== prevSig;

    const sortedScopes = [...scopes].sort((a, b) => String(b.setting.updated_at || '').localeCompare(String(a.setting.updated_at || '')));
    const primary = sortedScopes[0];
    const distinctRoomIds = [...new Set(scopes.map(s => s.setting.room_id))];

    contexts.push({
      tank_id: tankId,
      quota,
      snapshot_signature: snapshotSig,
      changed,
      has_activity: hasActivity,
      reset_detected: Boolean(resetWins?.size),
      reset_window_names: resetWindowNames,
      reset_credits_changed: resetCreditsChanged,
      primary_room_id: primary.setting.room_id,
      primary_setting: {
        id: primary.setting.id,
        revision: primary.setting.revision,
        speed: primary.setting.speed,
        label: primary.setting.label,
        scope_kind: primary.setting.scope_kind,
        model_id: primary.setting.model_id,
        source: primary.setting.source || 'user',
        keep_on_ack: primary.setting.keep_on_ack || null,
      },
      shared_accelerated_room_count: distinctRoomIds.length,
      shared_accelerated_scope_count: scopes.length,
      activity: { ...activity },
    });
  }
  return contexts;
}
