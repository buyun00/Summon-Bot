import { DEFAULT_FOREGROUND_RESERVE_PCT } from './attention-admission.mjs';
import { isDreamTension } from './attention-signals.mjs';

const DREAM_CONSOLIDATE_SILENCE_MS = 2 * 60_000;
const DREAM_CONSOLIDATE_INFLIGHT_COOLDOWN_MS = 30 * 60_000;
const DREAM_CONSOLIDATE_FORCE_MIN_COOLDOWN_MS = 5 * 60_000;
const DREAM_PROMOTE_SILENCE_MS = 3 * 60_000;
const CROSS_ROOM_TAG_SCAN_INTERVAL_MS = 10 * 60_000;

const MAX_DREAMS_PER_TICK = 4;
const DREAM_LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);

export function isRoomQuietForDream(scheduler, roomId, minSilenceMs = 0, nowMs = Date.now()) {
  if (!roomId) return true;
  const activities = scheduler.platform.runtime?.roomActivities?.(roomId) || [];
  if (activities.length > 0) return false;
  for (const session of (scheduler.platform.executions?.liveSessions?.() || [])) {
    if (session.authority_revoked || session.control?.state !== 'active') continue;
    if (!DREAM_LIVE_SESSION_STATUSES.has(session.status)) continue;
    const inRoom = session.origin_room?.id === roomId
      || (session.source_space?.kind === 'room' && session.source_space.id === roomId)
      || (session.space?.kind === 'room' && session.space.id === roomId);
    if (inRoom) return false;
  }
  if (minSilenceMs > 0 && scheduler.latestRoomMsgStmt) {
    const row = scheduler.latestRoomMsgStmt.get(roomId);
    const lastMsgMs = Date.parse(row?.created_at || 0) || 0;
    if (lastMsgMs > 0 && (nowMs - lastMsgMs) < minSilenceMs) return false;
  }
  return true;
}

export function isSystemQuietForPromote(scheduler, nowMs = Date.now()) {
  const activeRuns = scheduler.platform.runtime?.activeRuns?.() || [];
  if (activeRuns.length > 0) return false;
  for (const session of (scheduler.platform.executions?.liveSessions?.() || [])) {
    if (session.authority_revoked || session.control?.state !== 'active') continue;
    if (DREAM_LIVE_SESSION_STATUSES.has(session.status)) return false;
  }
  if (scheduler.latestAnyMsgStmt) {
    const row = scheduler.latestAnyMsgStmt.get();
    const latestMsgMs = Date.parse(row?.created_at || 0) || 0;
    if (latestMsgMs > 0 && (nowMs - latestMsgMs) < DREAM_PROMOTE_SILENCE_MS) return false;
  }

  try {
    const dreamerModel = scheduler.platform.runtime?.roomDreamer?.resolveModel?.();
    const models = scheduler.platform.models;
    if (dreamerModel?.connection_id && models?.buildQuotaTanks && models?.catalog) {
      const tanks = models.buildQuotaTanks(models.catalog(), scheduler.platform.engines?.list?.({ fresh: false }) || []);
      const tank = tanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(dreamerModel.connection_id));
      if (tank && Array.isArray(tank.usage?.windows)) {
        for (const w of tank.usage.windows) {
          const rem = Number(w.remainingPercent);
          if (Number.isFinite(rem) && rem <= DEFAULT_FOREGROUND_RESERVE_PCT) return false;
        }
      }
    }
  } catch {}
  return true;
}

export function scanCrossRoomPromotionTags(scheduler, nowMs = Date.now()) {
  if (nowMs - scheduler.lastCrossRoomTagScanMs < CROSS_ROOM_TAG_SCAN_INTERVAL_MS) return 0;
  scheduler.lastCrossRoomTagScanMs = nowMs;
  if (!scheduler.cognitionStore || !scheduler.platform.nerves?.notePromotionCandidates) return 0;

  const meta = scheduler.platform.store?.get?.('room-dream-meta', 'global:promote') || null;
  const lastPromoteMs = Date.parse(meta?.last_promote_at || 0) || 0;
  const byTag = new Map();
  const addHit = (rawTag, roomId, caseKey, safeSummary, updatedMs) => {
    const tag = String(rawTag || '').trim().toLowerCase();
    if (!tag || tag.length < 2) return;
    let bucket = byTag.get(tag);
    if (!bucket) {
      bucket = { rooms: new Set(), cases: new Set(), latestMs: 0, safeSamples: [] };
      byTag.set(tag, bucket);
    }
    if (roomId) bucket.rooms.add(roomId);
    if (caseKey) bucket.cases.add(caseKey);
    if (updatedMs > bucket.latestMs) bucket.latestMs = updatedMs;
    if (bucket.safeSamples.length < 3 && safeSummary && !bucket.safeSamples.includes(safeSummary)) {
      bucket.safeSamples.push(String(safeSummary).slice(0, 120));
    }
  };

  try {
    const isPrivateSource = (rec, roomId) => {
      if (rec?.private_to_user === true || rec?.explicit_private === true || rec?.result_access === 'revoked') return true;
      if (roomId) {
        const room = scheduler.platform.store?.get?.('rooms', roomId);
        if (room && room.mode === 'direct') return true;
      }
      return false;
    };
    const claims = scheduler.cognitionStore.listClaims?.({ status: 'active' }) || [];
    for (const c of claims) {
      const isCounter = c.claim_type === 'counterexample' || (Array.isArray(c.negative_evidence) && c.negative_evidence.length > 0);
      if (!isCounter || !Array.isArray(c.capability_tags) || !c.capability_tags.length) continue;
      const ts = Date.parse(c.updated_at || c.created_at || 0) || 0;
      const roomId = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
      if (isPrivateSource(c, roomId)) continue;
      const caseKey = roomId ? `room_claims:${roomId}` : `claim:${c.id}`;
      for (const tag of c.capability_tags) {
        addHit(tag, roomId, caseKey, c.proposition, ts);
      }
    }
    const cases = scheduler.cognitionStore.listWorkCases?.({ limit: 80 }) || [];
    for (const wc of cases) {
      const hasSignal = (Number(wc.repair_count) || 0) >= 2
        || (Array.isArray(wc.user_feedback) && wc.user_feedback.some(f => f?.polarity === 'correction' || f?.polarity === 'negative'));
      if (!hasSignal || !Array.isArray(wc.capability_tags) || !wc.capability_tags.length) continue;
      if (isPrivateSource(wc, wc.room_id)) continue;
      const ts = Date.parse(wc.updated_at || wc.created_at || 0) || 0;
      for (const tag of wc.capability_tags) {
        addHit(tag, wc.room_id || null, `case:${wc.id}`, wc.title, ts);
      }
    }
  } catch {
    return 0;
  }

  const candidates = [];
  const evidenceRefs = [];
  const nowIso = new Date(nowMs).toISOString();
  for (const [tag, bucket] of byTag.entries()) {
    const crossRoomOrMultiCase = bucket.rooms.size >= 2 || bucket.cases.size >= 2;
    if (!crossRoomOrMultiCase) continue;
    const seenMs = Math.max(lastPromoteMs, scheduler.promotedTagStamps.get(tag) || 0);
    if (bucket.latestMs <= seenMs) continue;
    scheduler.promotedTagStamps.set(tag, bucket.latestMs);
    const sampleTail = bucket.safeSamples.length ? `：${bucket.safeSamples.join('；')}` : '（跨群复现信号，详细原件由全局整理器按权限核验）';
    candidates.push({
      topic: `tag-${tag.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 36)}`,
      category: 'host_experience',
      summary: `能力标签「${tag}」已在 ${Math.max(bucket.rooms.size, 1)} 个群 / ${bucket.cases.size} 个独立来源中复现${sampleTail}`,
      rationale: `recurring_capability_tag:${tag} rooms=${bucket.rooms.size} cases=${bucket.cases.size}`,
      capability_tags: [tag],
    });
    evidenceRefs.push({ kind: 'external_event', id: `recurring_tag:${tag}:${bucket.latestMs}`, at: nowIso });
  }
  if (!candidates.length) return 0;
  scheduler.platform.nerves.notePromotionCandidates(candidates, {
    roomId: null,
    reason: 'recurring_capability_tag',
    evidenceRefs,
  });
  return candidates.length;
}

function isDreamerQuotaHealthy(scheduler) {
  try {
    const dreamerModel = scheduler.platform.runtime?.roomDreamer?.resolveModel?.();
    const models = scheduler.platform.models;
    if (dreamerModel?.connection_id && models?.buildQuotaTanks && models?.catalog) {
      const tanks = models.buildQuotaTanks(models.catalog(), scheduler.platform.engines?.list?.({ fresh: false }) || []);
      const tank = tanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(dreamerModel.connection_id));
      if (tank && Array.isArray(tank.usage?.windows)) {
        for (const w of tank.usage.windows) {
          const rem = Number(w.remainingPercent);
          if (Number.isFinite(rem) && rem <= DEFAULT_FOREGROUND_RESERVE_PCT) return false;
        }
      }
    }
  } catch {}
  return true;
}

function canRunConsolidateInFlight(scheduler, roomId, tension, nowMs) {
  if (!roomId) return false;
  if (scheduler.platform.nerves?.isUserComposing?.(roomId, nowMs)) return false;
  if (!isDreamerQuotaHealthy(scheduler)) return false;
  const meta = scheduler.platform.store?.get?.('room-dream-meta', roomId) || null;
  const lastMs = meta?.last_consolidate_at ? (Date.parse(meta.last_consolidate_at) || 0) : 0;
  if (tension.meta?.force_in_flight === true) {
    return !lastMs || (nowMs - lastMs) >= DREAM_CONSOLIDATE_FORCE_MIN_COOLDOWN_MS;
  }
  return !lastMs || (nowMs - lastMs) >= DREAM_CONSOLIDATE_INFLIGHT_COOLDOWN_MS;
}

export function tickDreamTensions(scheduler, nowMs = Date.now()) {
  const dreamer = scheduler.platform.runtime?.roomDreamer;
  if (!dreamer || !dreamer.resolveModel?.()) return { detected: 0, dispatched: 0 };

  let detected = 0;
  try { detected += dreamer.detectDigestTriggers?.(nowMs) || 0; } catch {}
  try { detected += scheduler.scanCrossRoomPromotionTags(nowMs) || 0; } catch {}

  const dreamTensions = (scheduler.platform.field?.listTensions?.({
    actor: { kind: 'user', id: 'user' },
    platform: scheduler.platform,
    domain: 'team.reflect',
    tension_type: 'cognitive',
    nowMs,
  }) || []).filter(t => {
    if (!isDreamTension(t)) return false;
    const rawNext = t.next_check_at || t.check_state?.next_check_at;
    if (rawNext && Date.parse(rawNext) > nowMs) return false;
    return true;
  });

  if (!dreamTensions.length) return { detected, dispatched: 0 };

  let dispatched = 0;
  for (const tension of dreamTensions) {
    if (dispatched >= MAX_DREAMS_PER_TICK) break;
    const mode = tension.meta?.dream_mode || (
      String(tension.subject || '').startsWith('dream:promote') ? 'promote'
        : (String(tension.subject || '').startsWith('dream:consolidate') ? 'consolidate' : 'digest')
    );
    const roomId = tension.room_id || tension.meta?.source_room_id || null;
    if (dreamer.isBusyFor?.(mode, roomId)) continue;

    if (mode === 'digest') {
      const isBusyWatermark = tension.meta?.trigger_reason === 'busy_watermark';
      if (!isBusyWatermark && roomId && !scheduler.isRoomQuietForDream(roomId, 0, nowMs)) {
        scheduler.platform.field.updateCheckState(tension.id, {
          next_check_at: new Date(nowMs + DREAM_CONSOLIDATE_SILENCE_MS).toISOString(),
          check_outcome: 'active_wait',
        }, nowMs);
        continue;
      }
    } else if (mode === 'consolidate') {
      const meta = roomId ? (scheduler.platform.store?.get?.('room-dream-meta', roomId) || null) : null;
      const lastConsolidateMs = meta?.last_consolidate_at ? (Date.parse(meta.last_consolidate_at) || 0) : 0;
      const minCooldownPassed = !lastConsolidateMs || (nowMs - lastConsolidateMs) >= DREAM_CONSOLIDATE_FORCE_MIN_COOLDOWN_MS;
      const quietReady = Boolean(minCooldownPassed && roomId && scheduler.isRoomQuietForDream(roomId, DREAM_CONSOLIDATE_SILENCE_MS, nowMs));
      const inFlightReady = !quietReady && minCooldownPassed && canRunConsolidateInFlight(scheduler, roomId, tension, nowMs);
      if (!quietReady && !inFlightReady) {
        scheduler.platform.field.updateCheckState(tension.id, {
          next_check_at: new Date(nowMs + DREAM_CONSOLIDATE_SILENCE_MS).toISOString(),
          check_outcome: 'active_wait',
        }, nowMs);
        continue;
      }
    } else if (mode === 'promote') {
      if (!scheduler.isSystemQuietForPromote(nowMs)) {
        scheduler.platform.field.updateCheckState(tension.id, {
          next_check_at: new Date(nowMs + DREAM_PROMOTE_SILENCE_MS).toISOString(),
          check_outcome: 'active_wait',
        }, nowMs);
        continue;
      }
    }

    if (dreamer.dispatchTension?.(tension)) {
      dispatched++;
    }
  }
  return { detected, dispatched };
}
