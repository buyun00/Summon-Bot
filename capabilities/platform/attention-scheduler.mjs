import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanShort } from './cognition-store.mjs';
import { keyOf, reject } from './contract.mjs';

const DEFAULT_PRE_SCREEN_THRESHOLD = 2;
const DEFAULT_MAX_K_PER_TICK = 2;
const DEFAULT_FOREGROUND_RESERVE_PCT = 25;
const DEFAULT_PROBLEM_MAX_CALLS = 6;
const DEFAULT_PROBLEM_MAX_TOKENS = 60_000;
const DEFAULT_DAILY_AUTONOMOUS_CALLS = 24;
const STALE_QUOTA_MAX_AGE_MS = 15 * 60_000;
const DREAM_CONSOLIDATE_SILENCE_MS = 2 * 60_000;
const DREAM_PROMOTE_SILENCE_MS = 3 * 60_000;
const CROSS_ROOM_TAG_SCAN_INTERVAL_MS = 10 * 60_000;
const MAX_DREAMS_PER_TICK = 2;
const DREAM_LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);

function isDreamTension(tension) {
  return Boolean(tension?.meta?.dream_mode || String(tension?.subject || '').startsWith('dream:'));
}

function captureGitDirtyBaseline(workspacePath) {
  if (!workspacePath || !existsSync(workspacePath)) return null;
  try {
    const out = execFileSync('git', ['-C', workspacePath, 'status', '--porcelain'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split(/\r?\n/).filter(Boolean).sort();
  } catch {
    return null;
  }
}

export class AttentionScheduler {
  constructor({ platform, cognitionStore, cognitionResolver }) {
    this.platform = platform;
    this.cognitionStore = cognitionStore;
    this.cognitionResolver = cognitionResolver;
    this.lastIdleScanMs = 0;
    this.lastCrossRoomTagScanMs = 0;
    this.promotedTagStamps = new Map();
    this.idleCursor = 0;
    this.activeExperiments = new Map(); // experimentId -> state
    this.autonomousModelCalls = 0;
    this.dailyCallBucket = { day: '', count: 0 };
    this.latestRoomMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
    this.latestAnyMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
  }

  checkDailyAutonomousBudget(nowMs = Date.now(), maxDailyCalls = DEFAULT_DAILY_AUTONOMOUS_CALLS) {
    const day = new Date(nowMs).toISOString().slice(0, 10);
    if (this.dailyCallBucket.day !== day) {
      this.dailyCallBucket = { day, count: 0 };
    }
    if (this.dailyCallBucket.count >= maxDailyCalls) {
      return { allowed: false, code: 'daily_autonomous_budget_exhausted', count: this.dailyCallBucket.count, maxDailyCalls };
    }
    return { allowed: true, count: this.dailyCallBucket.count, maxDailyCalls };
  }

  consumeDailyAutonomousBudget(nowMs = Date.now(), maxDailyCalls = DEFAULT_DAILY_AUTONOMOUS_CALLS) {
    const check = this.checkDailyAutonomousBudget(nowMs, maxDailyCalls);
    if (!check.allowed) return check;
    this.dailyCallBucket.count++;
    this.autonomousModelCalls++;
    return { allowed: true, count: this.dailyCallBucket.count, maxDailyCalls };
  }

  // ==================== Zero-LLM Structural Pre-Screening (Section 5.2 / R08) ====================

  structuralPreScreen(candidates = [], { nowMs = Date.now(), maxK = DEFAULT_MAX_K_PER_TICK, threshold = DEFAULT_PRE_SCREEN_THRESHOLD } = {}) {
    if (!Array.isArray(candidates) || !candidates.length || maxK <= 0) return [];
    const seenSource = new Set();
    const scored = [];

    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      // 1. Exclude already-processed-with-no-change & still-waiting items
      if (item.evidence_version != null && item.processed_evidence_version != null && item.evidence_version <= item.processed_evidence_version) {
        continue;
      }
      if (item.next_check_at && Date.parse(item.next_check_at) > nowMs) {
        continue;
      }
      if (item.authorized === false) continue;

      const sourceSig = item.source_sig || item.id;
      if (seenSource.has(sourceSig)) continue;
      seenSource.add(sourceSig);

      // Capped discrete structural buckets (no continuous rework-minute guesses in deterministic pre-screen!)
      const reworkPts = Math.min(3, Math.max(0, Math.floor(Number(item.rework_count) || 0)));
      const correctionPts = item.explicit_correction ? 2 : 0;
      // Only actionable blocked items earn block-duration points; idle waiting time alone NEVER restarts a question!
      const blockHours = item.is_actionable_blocked ? Math.max(0, Number(item.blocked_hours) || 0) : 0;
      const blockPts = blockHours >= 24 ? 2 : (blockHours >= 4 ? 1 : 0);
      const newTagPts = Math.min(2, Math.max(0, Math.floor(Number(item.new_tag_links) || 0)));
      const evidenceDeltaPts = item.has_new_evidence_combo ? 1 : 0;

      const structuralScore = reworkPts + correctionPts + blockPts + newTagPts + evidenceDeltaPts;
      if (structuralScore < threshold) continue;

      scored.push({
        ...item,
        structural_score: structuralScore,
        structural_breakdown: { reworkPts, correctionPts, blockPts, newTagPts, evidenceDeltaPts },
      });
    }

    scored.sort((a, b) => (b.structural_score - a.structural_score) || String(a.id).localeCompare(String(b.id)));
    return scored.slice(0, maxK);
  }

  // ==================== Quota, Budget & Foreground Preemption (Section 5.4 / R12) ====================

  checkExternalQuotaAdmission(engineId, { reservePercent = DEFAULT_FOREGROUND_RESERVE_PCT, nowMs = Date.now(), requireKnown = true } = {}) {
    if (!engineId) return { allowed: false, code: 'engine_required', reason: 'No engine specified' };
    const models = this.platform.models;
    if (!models?.buildQuotaTanks) {
      return requireKnown
        ? { allowed: false, code: 'quota_unknown', reason: 'Quota telemetry unavailable for autonomous heavy work' }
        : { allowed: true, tank: null, known: false };
    }
    const catalog = models.catalog?.();
    const engine = this.platform.engines?.get?.(engineId, { fresh: false });
    if (!engine || !engine.available) {
      return { allowed: false, code: 'engine_unavailable', reason: `Engine ${engineId} is not available` };
    }
    const tanks = models.buildQuotaTanks(catalog, [engine]);
    const tank = tanks.find(t => Array.isArray(t.engineIds) && t.engineIds.includes(engineId)) || null;
    if (!tank) {
      return requireKnown
        ? { allowed: false, code: 'quota_unknown', reason: `No quota window telemetry found for ${engineId}` }
        : { allowed: true, tank: null, known: false };
    }
    if (tank.status === 'error') {
      return { allowed: false, code: 'quota_error', reason: `Quota status for ${engineId} is in error state`, tank };
    }
    const checkedRaw = tank.checkedAt || tank.usage?.checkedAt || tank.usage?.fetchedAt || null;
    const checkedMs = checkedRaw ? Date.parse(checkedRaw) : 0;
    const isStale = Boolean(tank.stale) || (checkedMs > 0 && (nowMs - checkedMs) > STALE_QUOTA_MAX_AGE_MS) || (requireKnown && !checkedMs);
    if (requireKnown && isStale) {
      return { allowed: false, code: 'quota_stale', reason: `Quota window cache for ${engineId} is stale or unverified; refresh before autonomous heavy work`, tank };
    }
    const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows : [];
    if (requireKnown && !windows.length && !tank.balanceLabel) {
      return { allowed: false, code: 'quota_unknown', reason: `No quota window or balance telemetry for ${engineId}`, tank };
    }
    // Check EVERY limited window independently against the foreground reserve line (never sum percentages!)
    for (const w of windows) {
      const rem = Number(w.remainingPercent);
      if (Number.isFinite(rem) && rem <= reservePercent) {
        return {
          allowed: false,
          code: 'below_foreground_reserve',
          reason: `Shared quota window (${w.durationMinutes || '?'}m) at ${Math.round(rem)}% is at or below foreground reserve (${reservePercent}%)`,
          tank,
          window: w,
        };
      }
    }
    return { allowed: true, tank, known: true };
  }

  checkProblemBudget(problemId, { maxCalls = DEFAULT_PROBLEM_MAX_CALLS, maxTokens = DEFAULT_PROBLEM_MAX_TOKENS, shadow = false } = {}) {
    if (!problemId) return { allowed: true, usage: null };
    const excludePurposes = shadow ? ['reflection'] : ['reflection_shadow'];
    const usage = this.platform.resources?.problemUsage?.(problemId, Date.now(), { excludePurposes }) || { calls: 0, total_tokens: 0 };
    if (usage.calls >= maxCalls) {
      return { allowed: false, code: 'problem_call_cap', reason: `Problem call budget exhausted (${usage.calls}/${maxCalls})`, usage };
    }
    if (usage.total_tokens >= maxTokens) {
      return { allowed: false, code: 'problem_token_cap', reason: `Problem token budget exhausted (${usage.total_tokens}/${maxTokens})`, usage };
    }
    return { allowed: true, usage };
  }

  /**
   * Called automatically when foreground user work acquires a model or external resource.
   * Stops/preempts contending autonomous experiments & reclaims processes/ports/tokens cleanly (R12).
   */
  preemptForForeground({ kind = 'models', engine_id = null, tank_id = null } = {}) {
    if (!this.activeExperiments.size) return { preempted: [] };
    const preempted = [];
    for (const [expId, exp] of this.activeExperiments.entries()) {
      if (exp.status !== 'running' || !exp.yield_to_foreground) continue;
      const sameEngine = engine_id && exp.engine_id && exp.engine_id === engine_id;
      const sameTank = tank_id && exp.tank_id && exp.tank_id === tank_id;
      const quotaTight = exp.engine_id
        ? !this.checkExternalQuotaAdmission(exp.engine_id, { requireKnown: false }).allowed
        : false;
      if (sameEngine || sameTank || quotaTight || kind === 'external') {
        exp.status = 'preempting';
        exp.preempted_at = new Date().toISOString();
        exp.preempt_reason = sameEngine ? 'foreground_engine_contention' : (sameTank ? 'foreground_quota_tank_contention' : 'foreground_priority');
        preempted.push(expId);
        void this.teardownExperiment(expId, { reason: exp.preempt_reason, preempted: true }).catch(() => {});
      }
    }
    return { preempted };
  }

  // ==================== External Subscriptions Zero-Token Poll (Section 2.3 / R08) ====================

  pollDueSubscriptions(nowMs = Date.now()) {
    const due = this.cognitionStore.listDueSubscriptions(nowMs);
    if (!due.length) return { checked: 0, changed: 0 };
    let changedTotal = 0;

    for (const sub of due) {
      try {
        if (sub.source_type === 'model_catalog') {
          const catalog = this.platform.models?.catalog?.();
          const items = (catalog?.connections || []).map(c => ({
            id: c.id,
            version: `${c.model || ''}:${c.api || ''}:${c.enabled !== false ? '1' : '0'}`,
            name: c.name || c.id,
            model: c.model || null,
          }));
          const res = this.cognitionStore.applySubscriptionPoll(sub.id, items, { nowMs });
          if (res.changed.length) {
            changedTotal += res.changed.length;
            this._handleSubscriptionChanges(sub, res.changed, nowMs);
          }
        } else if (sub.source_type === 'account_availability') {
          const engines = this.platform.engines?.list?.({ fresh: false }) || [];
          const items = engines.map(e => ({
            id: e.id,
            version: `${e.available ? 'ready' : 'unavailable'}:${e.runtime_error || ''}`,
            name: e.name || e.id,
            available: Boolean(e.available),
          }));
          const res = this.cognitionStore.applySubscriptionPoll(sub.id, items, { nowMs });
          if (res.changed.length) {
            changedTotal += res.changed.length;
            this._handleSubscriptionChanges(sub, res.changed, nowMs);
          }
        }
      } catch (error) {
        this.cognitionStore.recordSubscriptionFailure(sub.id, error?.message || 'poll_error', { nowMs });
      }
    }
    return { checked: due.length, changed: changedTotal };
  }

  _handleSubscriptionChanges(sub, changes, nowMs) {
    const nowIso = new Date(nowMs).toISOString();
    for (const ch of changes) {
      this.cognitionStore.upsertClaim({
        claim_type: 'fact',
        subject: `${sub.source_type}:${ch.id}`,
        scope: sub.room_id ? { kind: 'room', id: sub.room_id } : { kind: 'global', id: null },
        proposition: `订阅源 ${sub.source_id} 观测到 ${ch.id} 状态变化：${ch.prev_version || 'none'} -> ${ch.version}`,
        visibility: sub.room_id ? 'domain_private' : 'shared_signal',
        source_room_id: sub.room_id || null,
        allowed_reuse: !sub.room_id,
        positive_evidence: [{ source_kind: 'external_event', source_id: `sub:${sub.id}:${ch.id}:${ch.version}`, observed_at: nowIso }],
        capability_tags: [sub.source_type, ch.id],
      });
      this.platform.field?.postTension?.({
        domain: 'external.watch',
        tension_type: 'cognitive',
        subject: `sub:${sub.source_id}:${ch.id}`,
        summary: `外部订阅 ${sub.source_id} 检测到 ${ch.id} 变化（${ch.version}），待核对是否与现有未解问题或工作案例相关。`,
        visibility: sub.room_id ? 'domain_private' : 'shared_signal',
        room_id: sub.room_id || null,
        evidence_refs: [{ kind: 'external_event', id: `sub:${sub.id}:${ch.id}:${ch.version}`, at: nowIso }],
        energy: 0.65,
        now_ms: nowMs,
      }, { kind: 'platform', id: 'platform' });
    }
  }

  // ==================== Unified Tension -> Dream Scheduling ====================

  isRoomQuietForDream(roomId, minSilenceMs = 0, nowMs = Date.now()) {
    if (!roomId) return true;
    const activities = this.platform.runtime?.roomActivities?.(roomId) || [];
    if (activities.length > 0) return false;
    for (const session of (this.platform.executions?.liveSessions?.() || [])) {
      if (session.authority_revoked || session.control?.state !== 'active') continue;
      if (!DREAM_LIVE_SESSION_STATUSES.has(session.status)) continue;
      const inRoom = session.origin_room?.id === roomId
        || (session.source_space?.kind === 'room' && session.source_space.id === roomId)
        || (session.space?.kind === 'room' && session.space.id === roomId);
      if (inRoom) return false;
    }
    if (minSilenceMs > 0 && this.latestRoomMsgStmt) {
      const row = this.latestRoomMsgStmt.get(roomId);
      const lastMsgMs = Date.parse(row?.created_at || 0) || 0;
      if (lastMsgMs > 0 && (nowMs - lastMsgMs) < minSilenceMs) return false;
    }
    return true;
  }

  isSystemQuietForPromote(nowMs = Date.now()) {
    const activeRuns = this.platform.runtime?.activeRuns?.() || [];
    if (activeRuns.length > 0) return false;
    for (const session of (this.platform.executions?.liveSessions?.() || [])) {
      if (session.authority_revoked || session.control?.state !== 'active') continue;
      if (DREAM_LIVE_SESSION_STATUSES.has(session.status)) return false;
    }
    if (this.latestAnyMsgStmt) {
      const row = this.latestAnyMsgStmt.get();
      const latestMsgMs = Date.parse(row?.created_at || 0) || 0;
      if (latestMsgMs > 0 && (nowMs - latestMsgMs) < DREAM_PROMOTE_SILENCE_MS) return false;
    }

    // Respect shared quota reserve line when dreamer's connection belongs to a tracked quota tank
    try {
      const dreamerModel = this.platform.runtime?.roomDreamer?.resolveModel?.();
      const models = this.platform.models;
      if (dreamerModel?.connection_id && models?.buildQuotaTanks && models?.catalog) {
        const tanks = models.buildQuotaTanks(models.catalog(), this.platform.engines?.list?.({ fresh: false }) || []);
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

  scanCrossRoomPromotionTags(nowMs = Date.now()) {
    if (nowMs - this.lastCrossRoomTagScanMs < CROSS_ROOM_TAG_SCAN_INTERVAL_MS) return 0;
    this.lastCrossRoomTagScanMs = nowMs;
    if (!this.cognitionStore || !this.platform.nerves?.notePromotionCandidates) return 0;

    const meta = this.platform.store?.get?.('room-dream-meta', 'global:promote') || null;
    const lastPromoteMs = Date.parse(meta?.last_promote_at || 0) || 0;
    const byTag = new Map(); // tag -> { rooms: Set, cases: Set, latestMs: number, safeSamples: [] }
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
      const claims = this.cognitionStore.listClaims?.({ status: 'active' }) || [];
      for (const c of claims) {
        const isCounter = c.claim_type === 'counterexample' || (Array.isArray(c.negative_evidence) && c.negative_evidence.length > 0);
        if (!isCounter || !Array.isArray(c.capability_tags) || !c.capability_tags.length) continue;
        const ts = Date.parse(c.updated_at || c.created_at || 0) || 0;
        const roomId = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
        // Never leak private/non-reusable room claim text into cross-room candidate summaries!
        const reusable = c.allowed_reuse === true || c.visibility === 'shared_signal';
        // Deduplicate multiple claims within the same room unless backed by distinct work cases
        const caseKey = roomId ? `room_claims:${roomId}` : `claim:${c.id}`;
        for (const tag of c.capability_tags) {
          addHit(tag, roomId, caseKey, reusable ? c.proposition : null, ts);
        }
      }
      const cases = this.cognitionStore.listWorkCases?.({ limit: 80 }) || [];
      for (const wc of cases) {
        const hasSignal = (Number(wc.repair_count) || 0) >= 2
          || (Array.isArray(wc.user_feedback) && wc.user_feedback.some(f => f?.polarity === 'correction' || f?.polarity === 'negative'));
        if (!hasSignal || !Array.isArray(wc.capability_tags) || !wc.capability_tags.length) continue;
        const ts = Date.parse(wc.updated_at || wc.created_at || 0) || 0;
        const reusable = wc.visibility === 'shared_signal';
        for (const tag of wc.capability_tags) {
          addHit(tag, wc.room_id || null, `case:${wc.id}`, reusable ? wc.title : null, ts);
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
      const seenMs = Math.max(lastPromoteMs, this.promotedTagStamps.get(tag) || 0);
      if (bucket.latestMs <= seenMs) continue;
      this.promotedTagStamps.set(tag, bucket.latestMs);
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
    this.platform.nerves.notePromotionCandidates(candidates, {
      roomId: null,
      reason: 'recurring_capability_tag',
      evidenceRefs,
    });
    return candidates.length;
  }

  tickDreamTensions(nowMs = Date.now()) {
    const dreamer = this.platform.runtime?.roomDreamer;
    if (!dreamer || !dreamer.resolveModel?.()) return { detected: 0, dispatched: 0 };

    let detected = 0;
    try {
      detected += dreamer.detectDigestTriggers?.(nowMs) || 0;
    } catch {}
    try {
      detected += this.scanCrossRoomPromotionTags(nowMs) || 0;
    } catch {}

    const dreamTensions = (this.platform.field?.listTensions?.({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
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
        if (!isBusyWatermark && roomId && !this.isRoomQuietForDream(roomId, 0, nowMs)) {
          this.platform.field.updateCheckState(tension.id, {
            next_check_at: new Date(nowMs + DREAM_CONSOLIDATE_SILENCE_MS).toISOString(),
          }, nowMs);
          continue;
        }
      } else if (mode === 'consolidate') {
        if (!roomId || !this.isRoomQuietForDream(roomId, DREAM_CONSOLIDATE_SILENCE_MS, nowMs)) {
          this.platform.field.updateCheckState(tension.id, {
            next_check_at: new Date(nowMs + DREAM_CONSOLIDATE_SILENCE_MS).toISOString(),
          }, nowMs);
          continue;
        }
      } else if (mode === 'promote') {
        if (!this.isSystemQuietForPromote(nowMs)) {
          this.platform.field.updateCheckState(tension.id, {
            next_check_at: new Date(nowMs + DREAM_PROMOTE_SILENCE_MS).toISOString(),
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

  // ==================== Idle Tick & L4 Shadow Discovery (Section 4.1, 5.2, 9 Step 4) ====================

  tick(nowMs = Date.now()) {
    if (this.platform.draining) return { polled: 0, screened: 0, dispatched: 0, dreams: 0 };
    const subRes = this.pollDueSubscriptions(nowMs);

    if (nowMs - this.lastIdleScanMs < 30_000) {
      return { polled: subRes.checked, screened: 0, dispatched: 0, dreams: 0 };
    }
    this.lastIdleScanMs = nowMs;

    // 0-token attention surface sweep (Focus cap <= 5, cooling warm-shelf, keep-alive locks)
    try { this.platform.attentionSurface?.reconcile?.(nowMs); } catch {}

    // Unified Tension -> Dream background consolidation (always runs for context & memory hygiene)
    const dreamRes = this.tickDreamTensions(nowMs);

    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    if (settings.implicit_proactive_enabled === false) {
      return { polled: subRes.checked, screened: 0, dispatched: 0, dreams: dreamRes.dispatched, skipped: 'implicit_proactive_disabled' };
    }

    // Gather open questions & non-dream cognitive tensions with unprocessed new evidence
    const openQuestions = this.cognitionStore.listOpenQuestions({ status: ['open', 'waiting'] });
    const cognitiveTensions = (this.platform.field?.listTensions?.({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
      tension_type: 'cognitive',
      nowMs,
    }) || []).filter(t => !isDreamTension(t) && (t.evidence_version || 1) > (t.processed_evidence_version || 0));

    const candidates = [
      ...openQuestions.map(q => ({
        id: q.id,
        kind: 'open_question',
        source_sig: `oq:${q.id}:v${q.evidence_version || 1}`,
        room_id: q.room_id,
        evidence_version: q.evidence_version || 1,
        processed_evidence_version: q.evidence_version_processed || 0,
        next_check_at: q.next_check_at,
        rework_count: q.rework_count || 0,
        explicit_correction: Boolean(q.explicit_correction),
        is_actionable_blocked: false,
        new_tag_links: (q.capability_tags || []).length > 0 && (q.related_case_ids || []).length >= 2 ? 2 : 0,
        has_new_evidence_combo: (q.related_case_ids || []).length >= 2,
        record: q,
      })),
      ...cognitiveTensions.map(t => ({
        id: t.id,
        kind: 'cognitive_tension',
        source_sig: `af:${t.id}:v${t.evidence_version || 1}`,
        room_id: t.room_id,
        evidence_version: t.evidence_version || 1,
        processed_evidence_version: t.processed_evidence_version || 0,
        next_check_at: t.next_check_at || t.check_state?.next_check_at,
        rework_count: Number(t.meta?.rework_count) || 0,
        explicit_correction: Boolean(t.meta?.explicit_correction),
        is_actionable_blocked: Boolean(t.task_id),
        blocked_hours: t.last_progress_at ? (nowMs - Date.parse(t.last_progress_at)) / 3_600_000 : 0,
        new_tag_links: Array.isArray(t.meta?.capability_tags) ? t.meta.capability_tags.length : 0,
        has_new_evidence_combo: (t.evidence_refs || []).length >= 2,
        record: t,
      })),
    ];

    if (!candidates.length) {
      return { polled: subRes.checked, screened: 0, dispatched: 0 };
    }

    const l4ShadowMode = settings.l4_shadow_enabled === true;

    // Room-level initiative_policy, shadow-done dedupe & per-problem budget filter BEFORE Top-K so exhausted items never starve other candidates!
    const dailyBudget = this.checkDailyAutonomousBudget(nowMs);
    if (!dailyBudget.allowed) {
      return { polled: subRes.checked, screened: 0, dispatched: 0, skipped_reason: dailyBudget.code };
    }

    const filteredCandidates = candidates.filter(c => {
      if (l4ShadowMode && this.cognitionStore.hasCompletedShadow?.(c.id, c.evidence_version || 1)) return false;
      if (!this.checkProblemBudget(c.id, { shadow: l4ShadowMode }).allowed) return false;
      if (!c.room_id) return true;
      const room = this.platform.store.get('rooms', c.room_id);
      if (!room || room.archivedAt) return false;
      const policy = room.initiative_policy || (room.id === 'summon-hub' ? 'ambient' : 'important_only');
      return policy !== 'off';
    });

    const topK = this.structuralPreScreen(filteredCandidates, { nowMs, maxK: DEFAULT_MAX_K_PER_TICK });
    if (!topK.length) {
      return { polled: subRes.checked, screened: 0, dispatched: 0 };
    }

    let dispatched = 0;

    for (const cand of topK) {
      if (!this.checkDailyAutonomousBudget(nowMs).allowed) break;
      // Dispatch to ReflectionRuntime (which enforces unified daily budget & shadow dedupe for ALL callers including PulseGlance!)
      if (this.platform.runtime?.reflection?.enqueue) {
        const queued = this.platform.runtime.reflection.enqueue({
          problemId: cand.id,
          kind: cand.kind,
          roomId: cand.room_id || null,
          record: cand.record,
          structuralScore: cand.structural_score,
          shadow: l4ShadowMode,
        });
        if (queued) {
          dispatched++;
        }
      }
    }

    return { polled: subRes.checked, screened: topK.length, dispatched, shadow: l4ShadowMode };
  }

  _markCandidateProcessed(cand, nowMs) {
    if (cand.kind === 'open_question') {
      this.cognitionStore.upsertOpenQuestion({
        id: cand.id,
        decision_impact: cand.record.decision_impact,
        evidence_version_processed: cand.evidence_version,
        last_checked_at: new Date(nowMs).toISOString(),
      });
    } else if (cand.kind === 'cognitive_tension') {
      this.platform.field?.markConsidered?.(cand.id, {
        processedEvidenceVersion: cand.evidence_version,
        nowMs,
      });
    }
  }

  // ==================== L5 Autonomous Experiment Isolation & Lifecycle (Section 4.4 / Step 5) ====================

  /**
   * Inspect layered isolation boundaries across Platform, Host/Engine, and ExecRunner (Section 4.4.3).
   * Explicitly reports any missing boundary instead of silently falling back to danger-full-access!
   */
  inspectExperimentIsolation({ engineId, experimentId, prodWorkspacePaths = [] }) {
    const expWorkspacePath = join(resolve(this.platform.dataRoot), 'experiments', experimentId);
    const gaps = [];
    const normalizedProd = prodWorkspacePaths.filter(Boolean).map(p => resolve(p).toLowerCase());
    const normalizedExp = resolve(expWorkspacePath).toLowerCase();
    if (normalizedProd.some(p => normalizedExp === p || normalizedExp.startsWith(p + '\\') || normalizedExp.startsWith(p + '/'))) {
      gaps.push('experiment_path_overlaps_prod_workspace');
    }

    let engineSandboxMode = 'unsupported';
    let writeStepsAllowed = false;
    if (engineId === 'codex') {
      engineSandboxMode = 'workspace-write';
      writeStepsAllowed = true;
    } else if (engineId === 'pi' || engineId === 'exec') {
      engineSandboxMode = 'host_checked_workspace';
      writeStepsAllowed = true;
    } else {
      // Other external engines lack verified OS-level workspace-write enforcement on Windows
      engineSandboxMode = 'unverified_engine_sandbox';
      writeStepsAllowed = false;
      gaps.push(`engine_${engineId}_lacks_verified_write_sandbox`);
    }

    return {
      experiment_id: experimentId,
      experiment_workspace: expWorkspacePath,
      engine_id: engineId,
      engine_sandbox_mode: engineSandboxMode,
      write_steps_allowed: writeStepsAllowed,
      platform_env_stripped: true,
      loopback_ephemeral_ports_only: true,
      gaps,
      fully_isolated: gaps.length === 0,
    };
  }

  prepareAutonomousExperiment({ mandateId, engineId = 'codex', roomId = null, title = '', objective = '', prodWorkspacePaths = [], expectedMandateVersion = null } = {}) {
    const auth = this.cognitionStore.checkMandateAuthority(mandateId, {
      action: 'local_experiment',
      expectedVersion: expectedMandateVersion,
      engineId,
      roomId,
    });
    if (!auth.allowed) {
      reject(auth.code || 'mandate_denied', auth.reason || 'Mandate authority check failed', 403);
    }
    const quota = this.checkExternalQuotaAdmission(engineId, { requireKnown: true });
    if (!quota.allowed) {
      reject(quota.code || 'quota_denied', quota.reason || 'External quota check failed', 409, { quota });
    }

    const experimentId = `exp_${randomUUID().slice(0, 12)}`;
    const isolation = this.inspectExperimentIsolation({ engineId, experimentId, prodWorkspacePaths });
    if (!isolation.fully_isolated || !isolation.write_steps_allowed) {
      reject('experiment_isolation_insufficient', `自主实验隔离边界不满足要求：${isolation.gaps.join(', ') || isolation.engine_sandbox_mode}`, 409, { isolation });
    }
    mkdirSync(isolation.experiment_workspace, { recursive: true });

    // Snapshot pre-existing dirty files on prod workspaces so post-run check NEVER clobbers user/parallel edits!
    const prodBaselines = {};
    for (const p of prodWorkspacePaths) {
      if (p) prodBaselines[resolve(p)] = captureGitDirtyBaseline(resolve(p));
    }

    const nowIso = new Date().toISOString();
    const state = {
      experiment_id: experimentId,
      mandate_id: mandateId,
      mandate_version: auth.mandate.version,
      engine_id: engineId,
      tank_id: quota.tank?.id || null,
      title: cleanShort(title || 'Autonomous Experiment', 120),
      objective: cleanShort(objective || '', 500),
      isolation,
      prod_baselines: prodBaselines,
      yield_to_foreground: auth.mandate.resources?.yield_to_foreground !== false,
      duration_limit_minutes: auth.mandate.duration_limit_minutes || 120,
      delivery_target: auth.mandate.delivery_target || 'summon_hub',
      session_ids: [],
      ephemeral_ports: [],
      status: 'running',
      started_at: nowIso,
    };
    this.activeExperiments.set(experimentId, state);
    this.cognitionStore.recordMandateRun(mandateId, {
      run_id: experimentId,
      status: 'running',
      duration_minutes: 0,
      nowIso,
    });
    return state;
  }

  registerExperimentSession(experimentId, sessionId) {
    const exp = this.activeExperiments.get(experimentId);
    if (exp && sessionId && !exp.session_ids.includes(sessionId)) {
      exp.session_ids.push(sessionId);
    }
  }

  async teardownExperiment(experimentId, { reason = 'completed', preempted = false } = {}) {
    const exp = this.activeExperiments.get(experimentId);
    if (!exp) return null;
    const nowIso = new Date().toISOString();
    const elapsedMin = Math.max(0.1, (Date.now() - Date.parse(exp.started_at || nowIso)) / 60_000);

    // Stop all sessions & revoke cognition query tokens belonging to this experiment
    for (const sid of exp.session_ids) {
      try { this.cognitionResolver?.revokeSessionQueryTokens?.(sid); } catch {}
      const sess = this.platform.store.get('platform-sessions', sid);
      if (sess && this.platform.isActiveSession(sess)) {
        try {
          const { record } = this.platform.calls.begin('stop_session', { actor: { kind: 'platform', id: 'attention_scheduler' } });
          await this.platform.executions.stop(
            { target: { kind: 'session', id: sid }, scope: 'target_and_owned_calls' },
            { actor: { kind: 'user', id: 'user' } },
            record,
            { suppressReceipt: true, suppressWake: true },
          );
        } catch {}
      }
    }

    // Post-run prod workspace integrity check (preserve user/parallel edits; flag unattributed changes, NEVER auto-clean!)
    const unattributedChanges = [];
    for (const [wsPath, baseline] of Object.entries(exp.prod_baselines || {})) {
      if (!Array.isArray(baseline)) continue;
      const after = captureGitDirtyBaseline(wsPath);
      if (!Array.isArray(after)) continue;
      const beforeSet = new Set(baseline);
      const added = after.filter(line => !beforeSet.has(line));
      if (added.length) {
        unattributedChanges.push({ workspace: wsPath, newly_modified_entries: added.slice(0, 40) });
      }
    }

    exp.status = preempted ? 'preempted' : reason;
    exp.finished_at = nowIso;
    exp.unattributed_changes = unattributedChanges;
    this.activeExperiments.delete(experimentId);

    this.cognitionStore.recordMandateRun(exp.mandate_id, {
      run_id: experimentId,
      status: exp.status,
      duration_minutes: Number(elapsedMin.toFixed(2)),
      nowIso,
    });
    return exp;
  }

  async revokeMandateAndStopExperiments(mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'revoked_by_user', pauseOnly = false } = {}) {
    const updated = pauseOnly
      ? this.cognitionStore.pauseMandate(mandateId, { actor, reason })
      : this.cognitionStore.revokeMandate(mandateId, { actor, reason });
    const stopped = [];
    for (const [expId, exp] of [...this.activeExperiments.entries()]) {
      if (exp.mandate_id === mandateId) {
        const res = await this.teardownExperiment(expId, { reason: pauseOnly ? 'mandate_paused' : 'mandate_revoked', preempted: true });
        if (res) stopped.push(expId);
      }
    }
    return { mandate: updated, stopped_experiments: stopped };
  }
}
