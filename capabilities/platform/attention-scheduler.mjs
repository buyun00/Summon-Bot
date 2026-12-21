import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanShort } from './cognition-store.mjs';
import { experimentRecords } from './cognition-evidence.mjs';
import { reject } from './contract.mjs';

const DEFAULT_FOREGROUND_RESERVE_PCT = 25;
const DEFAULT_BATCH_CAPACITY = 6;
const RUNAWAY_DAILY_AUTONOMOUS_CEILING = 240;
const RUNAWAY_PROBLEM_CALL_CEILING = 40;
const STALE_QUOTA_MAX_AGE_MS = 15 * 60_000;
const DREAM_CONSOLIDATE_SILENCE_MS = 2 * 60_000;
const DREAM_PROMOTE_SILENCE_MS = 3 * 60_000;
const CROSS_ROOM_TAG_SCAN_INTERVAL_MS = 10 * 60_000;
const DISCOVERY_MIN_GAP_MS = 3 * 60_000;
const MAX_DREAMS_PER_TICK = 2;
const DREAM_LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);

function isDreamTension(tension) {
  return Boolean(tension?.meta?.dream_mode || String(tension?.subject || '').startsWith('dream:'));
}

function normalizeTagSet(values = []) {
  const out = new Set();
  for (const raw of (Array.isArray(values) ? values : [values])) {
    const s = String(raw || '').trim().toLowerCase();
    if (s) out.add(s);
  }
  return out;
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
    this.lastDiscoveryDispatchMs = 0;
    this.lastCrossRoomTagScanMs = 0;
    this.promotedTagStamps = new Map();
    this.activeExperiments = new Map(); // experimentId -> persistent state mirror
    this.autonomousModelCalls = 0;
    this.latestRoomMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
    this.latestAnyMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
  }

  _proactiveSettings() {
    return this.platform.nerves?.readProactiveSettings?.() || {};
  }

  // ==================== Persistent Budget & Admission (P0.2 / Section 2.2 & 5.3) ====================

  checkDailyAutonomousBudget(nowMs = Date.now(), explicitMaxDailyCalls = null) {
    const settings = this._proactiveSettings();
    const userLimit = explicitMaxDailyCalls != null
      ? Number(explicitMaxDailyCalls)
      : (settings.user_configured_limits?.daily_autonomous_call_limit ?? null);
    const budgetCheck = this.platform.resources?.checkAutonomousBudget?.({
      settings,
      nowMs,
    });
    if (budgetCheck && !budgetCheck.allowed) {
      return {
        allowed: false,
        code: budgetCheck.code || 'daily_autonomous_budget_exhausted',
        reason: budgetCheck.reason,
        snapshot: budgetCheck.snapshot,
      };
    }
    const snap = budgetCheck?.snapshot || this.platform.resources?.autonomousBudgetSnapshot?.({ settings, nowMs }) || null;
    const todayCalls = snap?.today?.calls ?? this.autonomousModelCalls;
    const effectiveCap = Number.isFinite(userLimit) && userLimit >= 1 ? userLimit : RUNAWAY_DAILY_AUTONOMOUS_CEILING;
    if (todayCalls >= effectiveCap) {
      return {
        allowed: false,
        code: userLimit != null ? 'daily_autonomous_call_cap' : 'runaway_autonomous_call_fuse',
        count: todayCalls,
        maxDailyCalls: effectiveCap,
        snapshot: snap,
      };
    }
    return {
      allowed: true,
      count: todayCalls,
      maxDailyCalls: effectiveCap,
      user_configured: userLimit != null,
      snapshot: snap,
    };
  }

  consumeDailyAutonomousBudget(nowMs = Date.now(), explicitMaxDailyCalls = null) {
    const check = this.checkDailyAutonomousBudget(nowMs, explicitMaxDailyCalls);
    if (!check.allowed) return check;
    this.autonomousModelCalls++;
    return { ...check, count: (check.count || 0) + 1 };
  }

  checkProblemBudget(problemId, { maxCalls = null, maxTokens = null, shadow = false, hasNewEvidence = false } = {}) {
    if (!problemId) return { allowed: true, usage: null };
    const excludePurposes = shadow ? ['reflection', 'discovery', 'investigation'] : ['reflection_shadow', 'discovery_shadow'];
    const usage = this.platform.resources?.problemUsage?.(problemId, Date.now(), { excludePurposes }) || {
      calls: 0,
      lifetime_calls: 0,
      total_tokens: 0,
      measured_tokens: 0,
      estimated_tokens: 0,
      cost_usd: 0,
    };
    const settings = this._proactiveSettings();
    const userCallCap = maxCalls != null
      ? Number(maxCalls)
      : (settings.user_configured_limits?.problem_call_limit ?? null);
    const effectiveMaxCalls = userCallCap != null ? userCallCap : RUNAWAY_PROBLEM_CALL_CEILING;
    const effectiveMaxTokens = maxTokens != null
      ? Number(maxTokens)
      : (settings.user_configured_limits?.problem_token_limit ?? null);

    // Explicit user cap always applies; runaway 24h fuse skips when brand-new evidence arrived so long-running problems stay reachable.
    const enforceCallLimit = userCallCap != null || !hasNewEvidence;
    if (enforceCallLimit && Number.isFinite(effectiveMaxCalls) && effectiveMaxCalls >= 1 && usage.calls >= effectiveMaxCalls) {
      return {
        allowed: false,
        code: userCallCap != null ? 'problem_call_cap' : 'problem_runaway_fuse',
        reason: `Problem 24h call safety limit reached (${usage.calls}/${effectiveMaxCalls})`,
        usage,
      };
    }
    if (Number.isFinite(effectiveMaxTokens) && effectiveMaxTokens >= 1 && usage.total_tokens >= effectiveMaxTokens) {
      return {
        allowed: false,
        code: 'problem_token_cap',
        reason: `Problem 24h token budget exhausted (${usage.total_tokens}/${effectiveMaxTokens})`,
        usage,
      };
    }
    return {
      allowed: true,
      usage,
      budget_hint: {
        problem_calls_24h: usage.calls,
        problem_lifetime_calls: usage.lifetime_calls ?? usage.calls,
        problem_tokens_24h: usage.total_tokens,
        problem_cost_usd_24h: usage.cost_usd || 0,
      },
    };
  }

  // ==================== Fair Capacity-Batched Screening (NO Score Cutoff! Section 2.2 / R08) ====================

  structuralPreScreen(candidates = [], {
    nowMs = Date.now(),
    maxK = DEFAULT_BATCH_CAPACITY,
    cursorKey = null,
    persistCursor = false,
  } = {}) {
    if (!Array.isArray(candidates) || !candidates.length || maxK <= 0) return [];
    const seenSource = new Set();
    const eligible = [];

    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      if (item.authorized === false) continue;

      const evVer = Number(item.evidence_version ?? 1);
      const procVer = Number(item.processed_evidence_version ?? 0);
      const hasNewEvidence = evVer > procVer;
      const pendingSignals = Array.isArray(item.pending_reactivation_signals) ? item.pending_reactivation_signals : [];
      const hasReactivation = pendingSignals.length > 0;
      const nextCheckMs = item.next_check_at ? Date.parse(item.next_check_at) : 0;
      const dueScheduledCheck = Number.isFinite(nextCheckMs) && nextCheckMs > 0 && nextCheckMs <= nowMs;
      const deferredFuture = Number.isFinite(nextCheckMs) && nextCheckMs > nowMs;

      // Skip items that have no new evidence, no reactivation signal, and are not due for re-evaluation
      if (!hasNewEvidence && !hasReactivation && !dueScheduledCheck) continue;
      // Respect future deferral unless brand-new evidence or an explicit reactivation signal arrived
      if (deferredFuture && !hasNewEvidence && !hasReactivation) continue;

      const sourceSig = item.source_sig || item.id;
      if (seenSource.has(sourceSig)) continue;
      seenSource.add(sourceSig);

      const reworkCount = Math.max(0, Math.floor(Number(item.rework_count) || 0));
      const blockHours = item.is_actionable_blocked ? Math.max(0, Number(item.blocked_hours) || 0) : 0;
      const tagCount = Math.max(0, Math.floor(Number(item.new_tag_links) || 0));

      // Keep structural facts purely informative for the LLM — NEVER exclude low-score single-evidence items!
      const structuralFacts = {
        has_new_evidence: hasNewEvidence,
        has_reactivation_signals: hasReactivation,
        reactivation_count: pendingSignals.length,
        due_scheduled_check: dueScheduledCheck,
        rework_count: reworkCount,
        explicit_correction: Boolean(item.explicit_correction),
        is_actionable_blocked: Boolean(item.is_actionable_blocked),
        blocked_hours: Number(blockHours.toFixed(1)),
        capability_tag_count: tagCount,
        has_new_evidence_combo: Boolean(item.has_new_evidence_combo),
      };

      const priorityHint = (hasReactivation ? 3 : 0)
        + (dueScheduledCheck ? 2 : 0)
        + (item.explicit_correction ? 2 : 0)
        + Math.min(3, reworkCount)
        + (blockHours >= 4 ? 1 : 0)
        + (hasNewEvidence ? 1 : 0);

      eligible.push({
        ...item,
        structural_score: priorityHint,
        structural_facts: structuralFacts,
        structural_breakdown: structuralFacts,
      });
    }

    if (!eligible.length) return [];

    // Deterministic order so persistent cursor rotation guarantees every item is reachable across ticks
    eligible.sort((a, b) => String(a.id).localeCompare(String(b.id)));

    let selected;
    if (eligible.length <= maxK) {
      selected = eligible;
      if (cursorKey && persistCursor) {
        this.cognitionStore.saveCursor(cursorKey, { last_id: null, total_eligible: eligible.length });
      }
    } else {
      const prevCursor = cursorKey ? this.cognitionStore.getCursor(cursorKey) : null;
      const lastId = prevCursor?.last_id || null;
      let startIdx = 0;
      if (lastId) {
        const nextIdx = eligible.findIndex(item => String(item.id) > String(lastId));
        startIdx = nextIdx >= 0 ? nextIdx : 0;
      }
      selected = [];
      for (let i = 0; i < Math.min(maxK, eligible.length); i++) {
        selected.push(eligible[(startIdx + i) % eligible.length]);
      }
      if (cursorKey && persistCursor && selected.length) {
        this.cognitionStore.saveCursor(cursorKey, {
          last_id: selected[selected.length - 1].id,
          total_eligible: eligible.length,
          batch_size: selected.length,
        });
      }
    }

    // Order the picked batch so highest-signal items enter the queue first while preserving fair batch reachability
    return selected.sort((a, b) => (b.structural_score - a.structural_score) || String(a.id).localeCompare(String(b.id)));
  }

  // ==================== Quota & Foreground Preemption (Section 5.3 / R12) ====================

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

  preemptForForeground({ kind = 'models', engine_id = null, tank_id = null } = {}) {
    const preempted = [];
    for (const [expId, exp] of this.activeExperiments.entries()) {
      if (exp.status !== 'running' || !exp.yield_to_foreground) continue;
      const sameEngine = engine_id && exp.engine_id && exp.engine_id === engine_id;
      const sameTank = tank_id && exp.tank_id && exp.tank_id === tank_id;
      const quotaTight = exp.engine_id
        ? !this.checkExternalQuotaAdmission(exp.engine_id, { requireKnown: false }).allowed
        : false;
      if (sameEngine || sameTank || quotaTight) {
        exp.status = 'preempting';
        exp.preempted_at = new Date().toISOString();
        exp.preempt_reason = sameEngine ? 'foreground_engine_contention' : (sameTank ? 'foreground_quota_tank_contention' : 'foreground_priority');
        this._saveExperimentRecord(exp);
        preempted.push(expId);
        void this.teardownExperiment(expId, { reason: exp.preempt_reason, preempted: true }).catch(() => {});
      }
    }
    // Also yield active autonomous discovery/reflection when foreground competes for tight shared model quota
    let abortedAutonomousReflection = 0;
    if (kind === 'models' || kind === 'external') {
      try {
        const reflModel = this.platform.runtime?.reflection?.resolveReflectionModel?.();
        let sameReflTank = false;
        const quotaTight = reflModel?.connection_id && this.platform.models?.buildQuotaTanks && this.platform.models?.catalog
          ? (() => {
              const tanks = this.platform.models.buildQuotaTanks(
                this.platform.models.catalog(),
                this.platform.engines?.list?.({ fresh: false }) || [],
              );
              const tank = tanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(reflModel.connection_id));
              if (tank_id && tank?.id === tank_id) sameReflTank = true;
              return Boolean(tank?.usage?.windows?.some(w => Number.isFinite(Number(w.remainingPercent)) && Number(w.remainingPercent) <= DEFAULT_FOREGROUND_RESERVE_PCT));
            })()
          : false;
        if ((quotaTight || sameReflTank) && this.platform.runtime?.reflection?.abortAutonomous) {
          abortedAutonomousReflection = this.platform.runtime.reflection.abortAutonomous({ reason: 'foreground_priority' }) || 0;
        }
      } catch {}
    }
    return { preempted, aborted_autonomous_reflection: abortedAutonomousReflection };
  }

  // ==================== P2: Condition-Driven Reactivation (Zero NL Parsing) ====================

  propagateSignalToDormantItems(signal = {}, nowMs = Date.now()) {
    if (!signal || typeof signal !== 'object') return { reactivated_questions: 0, reactivated_tensions: 0 };
    const nowIso = signal.observed_at || new Date(nowMs).toISOString();
    const signalRoomId = signal.room_id || null;
    const signalSourceId = String(signal.source_id || '').trim();
    const signalSourceType = String(signal.source_type || '').trim();
    const signalTags = normalizeTagSet([
      ...(Array.isArray(signal.capability_tags) ? signal.capability_tags : []),
      signalSourceId,
      signalSourceType,
      signal.item_id,
    ]);
    if (!signalTags.size && !signalSourceId) return { reactivated_questions: 0, reactivated_tensions: 0 };

    const signalEntry = {
      source_id: signalSourceId || signalSourceType || 'signal',
      source_type: signalSourceType || signal.signal_type || 'external_event',
      version: signal.version != null ? String(signal.version) : nowIso,
      verification_stage: signal.verification_stage || null,
      summary: String(signal.summary || '').trim(),
      observed_at: nowIso,
    };

    const matchesStructured = (sources, tags, extraMetaTags = []) => {
      const targetSources = normalizeTagSet(sources);
      if (signalSourceId && targetSources.has(signalSourceId.toLowerCase())) return true;
      if (signalSourceType && targetSources.has(signalSourceType.toLowerCase())) return true;
      if (signal.item_id && targetSources.has(String(signal.item_id).toLowerCase())) return true;
      const targetTags = normalizeTagSet([...(Array.isArray(tags) ? tags : []), ...extraMetaTags]);
      for (const t of targetTags) {
        if (signalTags.has(t)) return true;
      }
      return false;
    };

    let reactivatedQuestions = 0;
    try {
      const questions = this.cognitionStore.listOpenQuestions({ status: ['open', 'waiting'] });
      for (const q of questions) {
        if (signalRoomId && q.room_id && q.room_id !== signalRoomId) continue;
        if (!matchesStructured(q.reactivation_sources || [], q.capability_tags || [])) continue;
        const prev = Array.isArray(q.pending_reactivation_signals) ? q.pending_reactivation_signals : [];
        const sigKey = `${signalEntry.source_id}:${signalEntry.version}`;
        if (prev.some(s => `${s.source_id}:${s.version}` === sigKey)) continue;
        this.cognitionStore.upsertOpenQuestion({
          id: q.id,
          decision_impact: q.decision_impact,
          pending_reactivation_signals: [...prev, signalEntry],
          next_check_at: nowIso,
          bump_evidence: true,
        });
        reactivatedQuestions++;
      }
    } catch {}

    let reactivatedTensions = 0;
    try {
      const allTensions = this.platform.field?.listTensions?.({
        actor: { kind: 'user', id: 'user' },
        platform: this.platform,
        includeClosed: true,
        nowMs,
      }) || [];
      for (const t of allTensions) {
        if (!t || ['dismissed', 'resolved'].includes(t.status)) continue;
        if (isDreamTension(t) || t.meta?.attention_surface === true) continue;
        if (signalRoomId && t.room_id && t.room_id !== signalRoomId) continue;
        const extraTags = [
          t.meta?.engine_id,
          t.meta?.subscription_source_id,
          t.meta?.source_type,
        ].filter(Boolean);
        const matched = matchesStructured(
          t.reactivation_sources || [],
          t.meta?.capability_tags || [],
          extraTags,
        );
        if (!matched) continue;
        const updated = this.platform.field?.attachReactivationSignal?.(t.id, signalEntry, { nowMs });
        if (updated) reactivatedTensions++;
      }
    } catch {}

    return { reactivated_questions: reactivatedQuestions, reactivated_tensions: reactivatedTensions };
  }

  // ==================== P2: External Subscriptions Zero-Token Poll ====================

  pollDueSubscriptions(nowMs = Date.now(), { forceSourceTypes = null, baselineOnly = false } = {}) {
    const due = this.cognitionStore.listDueSubscriptions(nowMs, { forceSourceTypes });
    if (!due.length) return { checked: 0, changed: 0 };
    let changedTotal = 0;
    let checkedCount = 0;

    for (const sub of due) {
      if (baselineOnly && sub.baseline_established) continue;
      checkedCount++;
      try {
        if (sub.source_type === 'model_catalog') {
          const catalog = this.platform.models?.catalog?.();
          const profileConns = this.platform.capabilityProfile?.refreshConnections?.({ write: false })?.connections || {};
          const items = (catalog?.connections || []).map(c => {
            const prof = profileConns[c.id];
            const configured = this.platform.models?.isConfigured?.(c) !== false;
            const hasVerifiedTool = Boolean(prof?.native_tools && Object.values(prof.native_tools).some(v => v?.status === 'supported'));
            const stage = !configured
              ? 'unconfigured'
              : (c.enabled === false ? 'disabled' : (hasVerifiedTool ? 'locally_verified' : 'host_connected'));
            return {
              id: c.id,
              version: `${c.model || ''}:${c.api || ''}:${c.enabled !== false ? '1' : '0'}:${stage}`,
              verification_stage: stage,
              name: c.name || c.id,
              model: c.model || null,
            };
          });
          const res = this.cognitionStore.applySubscriptionPoll(sub.id, items, { nowMs });
          if (res.changed.length) {
            changedTotal += res.changed.length;
            this._handleSubscriptionChanges(sub, res.changed, nowMs);
          }
        } else if (sub.source_type === 'account_availability') {
          const engines = this.platform.engines?.list?.({ fresh: false }) || [];
          const engineProfiles = this.platform.capabilityProfile?.read?.()?.engines || {};
          const items = engines.map(e => {
            const prof = engineProfiles[e.id] || null;
            const verified = Boolean(e.available && (prof?.verified_at || prof?.checked_at || (prof?.skills?.length > 0)));
            const stage = verified
              ? 'locally_verified'
              : (e.available ? 'host_connected' : (e.installed ? 'installed_unverified' : 'unavailable'));
            return {
              id: e.id,
              version: `${e.available ? 'ready' : 'unavailable'}:${stage}:${e.runtime_error || ''}`,
              verification_stage: stage,
              name: e.name || e.id,
              available: Boolean(e.available),
            };
          });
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
    return { checked: checkedCount, changed: changedTotal };
  }

  _handleSubscriptionChanges(sub, changes, nowMs) {
    const nowIso = new Date(nowMs).toISOString();
    for (const ch of changes) {
      const stage = ch.verification_stage || 'host_connected';
      const tags = [...new Set([
        sub.source_type,
        sub.source_id,
        ch.id,
        ...(Array.isArray(sub.watch_tags) ? sub.watch_tags : []),
        ...(ch.item?.model ? [ch.item.model] : []),
      ].filter(Boolean))];
      const summary = `订阅源 ${sub.source_id} 观测到 ${ch.id} 变化（${ch.change_kind || 'updated'}，阶段：${stage}）：${ch.prev_version || 'none'} -> ${ch.version}`;
      this.cognitionStore.upsertClaim({
        claim_type: 'fact',
        subject: `${sub.source_type}:${ch.id}`,
        scope: sub.room_id ? { kind: 'room', id: sub.room_id } : { kind: 'global', id: null },
        proposition: summary,
        visibility: sub.room_id ? 'domain_private' : 'shared_signal',
        source_room_id: sub.room_id || null,
        allowed_reuse: !sub.room_id,
        positive_evidence: [{ source_kind: 'external_event', source_id: `sub:${sub.id}:${ch.id}:${ch.version}`, observed_at: nowIso }],
        capability_tags: tags,
      });
      this.platform.field?.postTension?.({
        domain: 'external.watch',
        tension_type: 'cognitive',
        subject: `sub:${sub.source_id}:${ch.id}`,
        summary: `外部订阅 ${sub.source_id} 检测到 ${ch.id} 变化（${ch.version}，核实阶段：${stage}），待模型核对是否与现有未解问题、历史案例或新机会相关。`,
        visibility: sub.room_id ? 'domain_private' : 'shared_signal',
        room_id: sub.room_id || null,
        evidence_refs: [{ kind: 'external_event', id: `sub:${sub.id}:${ch.id}:${ch.version}`, at: nowIso }],
        energy: 0.68,
        now_ms: nowMs,
        meta: {
          subscription_source_id: sub.source_id,
          source_type: sub.source_type,
          item_id: ch.id,
          verification_stage: stage,
          change_kind: ch.change_kind || 'updated',
          capability_tags: tags,
        },
      }, { kind: 'platform', id: 'platform' });
      this.cognitionStore.noteDiscoverySignal?.({
        signal_type: 'subscription_change',
        source_id: sub.source_id,
        source_type: sub.source_type,
        item_id: ch.id,
        room_id: sub.room_id || null,
        version: ch.version,
        verification_stage: stage,
        summary,
        capability_tags: tags,
        observed_at: nowIso,
      });
      this.propagateSignalToDormantItems({
        signal_type: 'subscription_change',
        source_id: sub.source_id,
        source_type: sub.source_type,
        item_id: ch.id,
        room_id: sub.room_id || null,
        version: ch.version,
        verification_stage: stage,
        summary,
        capability_tags: tags,
        observed_at: nowIso,
      }, nowMs);
    }
  }

  // ==================== Durable Follow-Up Action Dispatcher (P0.1 / Section 4.2 & 4.3) ====================

  dispatchPendingActions(nowMs = Date.now(), settings = this._proactiveSettings()) {
    if (!this.cognitionStore?.listFollowUpActions) return { checked: 0, dispatched: 0, cancelled: 0 };
    const dueActions = this.cognitionStore.listFollowUpActions({ dueOnly: true, nowMs });
    if (!dueActions.length) return { checked: 0, dispatched: 0, cancelled: 0 };

    let dispatched = 0;
    let cancelled = 0;

    for (const action of dueActions) {
      if (dispatched >= DEFAULT_BATCH_CAPACITY) break;
      // 1. Validate live room state & user stop_epoch
      if (action.room_id) {
        const room = this.platform.store?.get?.('rooms', action.room_id);
        if (!room || room.archivedAt) {
          this.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'room_archived_or_missing', now_ms: nowMs });
          cancelled++;
          continue;
        }
        const liveEpoch = this.platform.deliveries?.roomStopEpoch?.(action.room_id) ?? 0;
        if (liveEpoch > (action.stop_epoch ?? 0)) {
          this.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'room_stop_epoch_advanced', now_ms: nowMs });
          cancelled++;
          continue;
        }
      }
      // 2. Validate live mandate authority & version when bound to a mandate
      if (action.mandate_id) {
        const mAuth = this.cognitionStore.checkMandateAuthority(action.mandate_id, {
          action: action.action_kind === 'autonomous_experiment' ? 'local_experiment' : 'discover',
          expectedVersion: action.mandate_version ?? null,
          roomId: action.room_id || null,
          activeRunCount: this.activeExperimentCountForMandate(action.mandate_id),
          nowMs,
        });
        if (!mAuth.allowed) {
          const transientCodes = new Set([
            'mandate_frequency_exhausted',
            'mandate_concurrency_exceeded',
            'mandate_not_yet_valid',
            'mandate_cost_budget_exceeded',
          ]);
          if (transientCodes.has(mAuth.code)) {
            this.cognitionStore.updateFollowUpAction(action.id, {
              status: 'failed_retryable',
              retry_count: (action.retry_count || 0) + 1,
              retry_reason: `mandate_deferred:${mAuth.code}`,
              next_run_at: new Date(nowMs + 30 * 60_000).toISOString(),
              now_ms: nowMs,
            });
            continue;
          }
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'cancelled',
            retry_reason: `mandate_invalid:${mAuth.code || mAuth.reason}`,
            now_ms: nowMs,
          });
          cancelled++;
          continue;
        }
      }
      // 3. Respect proactive toggle & shadow mode for non-mandated autonomous follow-ups
      if (!action.mandate_id && settings.implicit_proactive_enabled === false) {
        continue;
      }
      if (!action.mandate_id && settings.l4_shadow_enabled === true && !action.shadow) {
        continue;
      }
      // 4. Budget admission check before claiming
      const budget = this.checkDailyAutonomousBudget(nowMs);
      if (!budget.allowed) break;

      // 5. Claim and route according to action_kind
      if (action.action_kind === 'reflect_escalate') {
        const claimed = this.cognitionStore.claimFollowUpAction(action.id, { owner: 'attention_scheduler', nowMs });
        if (!claimed) continue;
        const tension = action.target_kind === 'cognitive_tension' || action.target_kind === 'tension'
          ? this.platform.field?.getTension?.(action.target_id)
          : null;
        const question = action.target_kind === 'open_question'
          ? this.cognitionStore.getOpenQuestion?.(action.target_id)
          : null;
        const record = tension || question || action.payload?.record || null;
        if (!record) {
          this.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'target_missing', now_ms: nowMs });
          cancelled++;
          continue;
        }
        const enq = this.platform.runtime?.reflection?.enqueue?.({
          problemId: action.target_id,
          kind: question ? 'open_question' : 'cognitive_tension',
          roomId: action.room_id || record.room_id || null,
          record,
          structuralScore: 1,
          shadow: Boolean(action.shadow || settings.l4_shadow_enabled === true),
          actionId: action.id,
        });
        if (enq?.queued || enq === true) {
          dispatched++;
        } else {
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'failed_retryable',
            retry_count: (action.retry_count || 0) + 1,
            retry_reason: enq?.reason || 'reflection_queue_busy',
            next_run_at: new Date(nowMs + 2 * 60_000).toISOString(),
            now_ms: nowMs,
          });
        }
        continue;
      }

      if (action.action_kind === 'investigate') {
        const claimed = this.cognitionStore.claimFollowUpAction(action.id, { owner: 'reflection_runtime', nowMs });
        if (!claimed) continue;
        const enq = this.platform.runtime?.reflection?.enqueueInvestigation?.(claimed);
        if (enq?.queued) {
          dispatched++;
        } else {
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'failed_retryable',
            retry_count: (action.retry_count || 0) + 1,
            retry_reason: enq?.reason || 'investigation_queue_busy',
            next_run_at: new Date(nowMs + 2 * 60_000).toISOString(),
            now_ms: nowMs,
          });
        }
        continue;
      }

      if (action.action_kind === 'handoff_main' || action.action_kind === 'autonomous_experiment') {
        // Yield if foreground user conversation is active in target room
        if (action.room_id && !this.isRoomQuietForDream(action.room_id, 0, nowMs)) {
          continue;
        }
        const claimed = this.cognitionStore.claimFollowUpAction(action.id, { owner: 'main_handoff', leaseMs: 30 * 60_000, nowMs });
        if (!claimed) continue;
        const nowIso = new Date(nowMs).toISOString();
        const normalizedEvidence = Array.isArray(action.payload?.evidence_refs)
          ? action.payload.evidence_refs
              .filter(e => e && typeof e === 'object')
              .map(e => ({
                kind: e.kind || e.source_kind || '',
                id: e.id || e.source_id || '',
                at: e.at || e.observed_at || nowIso,
              }))
              .filter(e => e.kind && e.id)
          : [];
        const handoffBriefParts = [
          action.summary || action.payload?.objective || '来自自主发现/调查的待执行移交目标',
          action.payload?.expected_gain ? `预期收益：${action.payload.expected_gain}` : '',
          action.payload?.baseline_summary ? `基线对照：${action.payload.baseline_summary}` : '',
          action.payload?.evaluation_plan ? `评估标准：${action.payload.evaluation_plan}` : '',
          action.mandate_id ? `绑定常驻委托：${action.mandate_id} (v${action.mandate_version ?? 1})` : '',
          `跟进动作 ID：${action.id}`,
        ].filter(Boolean);
        const handoffTension = this.platform.field?.postTension?.({
          domain: action.action_kind === 'autonomous_experiment' ? 'team.reflect' : 'room.work',
          tension_type: 'action',
          subject: `handoff:${action.id}`,
          summary: action.summary || action.payload?.objective || '来自自主发现/调查的待执行移交目标',
          visibility: action.room_id ? 'domain_private' : 'shared_signal',
          room_id: action.room_id || null,
          deliverable: action.payload?.deliverable || action.payload?.objective || action.summary || null,
          evidence_refs: normalizedEvidence.length
            ? normalizedEvidence
            : [{ kind: 'external_event', id: `decision:${action.decision_id || action.id}`, at: nowIso }],
          energy: 0.82,
          now_ms: nowMs,
          meta: {
            action_id: action.id,
            decision_id: action.decision_id || null,
            mandate_id: action.mandate_id || null,
            mandate_version: action.mandate_version ?? null,
            engine_id: action.payload?.engine_id || null,
            expected_gain: action.payload?.expected_gain || null,
            baseline_summary: action.payload?.baseline_summary || null,
            evaluation_plan: action.payload?.evaluation_plan || null,
            objective: action.payload?.objective || action.summary || null,
            action_kind: action.action_kind,
            autonomous_discovery_handoff: true,
          },
        }, { kind: 'platform', id: 'platform' });

        const targetBotId = handoffTension ? this.platform.nerves?.resolveTargetBotForTension?.(handoffTension) : null;
        if (!targetBotId || !handoffTension) {
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'failed_retryable',
            retry_count: (action.retry_count || 0) + 1,
            retry_reason: 'no_target_bot_available',
            next_run_at: new Date(nowMs + 5 * 60_000).toISOString(),
            now_ms: nowMs,
          });
          continue;
        }

        const triggered = this.platform.nerves?.triggerFieldActivate?.(targetBotId, handoffTension, {
          sourceKey: `action:${action.id}`,
          fingerprint: `v${action.target_version || 1}:${action.retry_count || 0}`,
          triggerType: action.action_kind,
          bypassGuard: Boolean(action.mandate_id),
          extraEventFields: {
            action_id: action.id,
            decision_id: action.decision_id || null,
            mandate_id: action.mandate_id || null,
            mandate_version: action.mandate_version ?? null,
            engine_id: action.payload?.engine_id || null,
            expected_gain: action.payload?.expected_gain || null,
            baseline_summary: action.payload?.baseline_summary || null,
            evaluation_plan: action.payload?.evaluation_plan || null,
            handoff_mode: action.payload?.handoff_mode || 'private',
            handoff_brief: handoffBriefParts.join('\n'),
          },
        });
        if (triggered) {
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'waiting_receipt',
            owner_bot_id: targetBotId,
            receipt_ref: { kind: 'tension', id: handoffTension.id },
            now_ms: nowMs,
          });
          dispatched++;
        } else {
          this.cognitionStore.updateFollowUpAction(action.id, {
            status: 'failed_retryable',
            retry_count: (action.retry_count || 0) + 1,
            retry_reason: 'trigger_field_activate_deferred',
            next_run_at: new Date(nowMs + 5 * 60_000).toISOString(),
            now_ms: nowMs,
          });
        }
      }
    }

    return { checked: dueActions.length, dispatched, cancelled };
  }

  // ==================== P1: Open-Ended Idle Discovery Trigger ====================

  tickDiscovery(nowMs = Date.now(), settings = this._proactiveSettings()) {
    if (settings.implicit_proactive_enabled === false || settings.discovery_enabled === false) {
      return { triggered: false, reason: 'disabled' };
    }
    if (!this.platform.runtime?.reflection?.enqueueDiscovery) {
      return { triggered: false, reason: 'runtime_unavailable' };
    }
    // Only explore during foreground idle & not composing
    const activeRuns = this.platform.runtime?.activeRuns?.() || [];
    if (activeRuns.length > 0) return { triggered: false, reason: 'foreground_busy' };
    if (this.platform.nerves?.isUserComposing?.(null, nowMs)) return { triggered: false, reason: 'user_composing' };
    if (nowMs - this.lastDiscoveryDispatchMs < DISCOVERY_MIN_GAP_MS) {
      return { triggered: false, reason: 'cooldown' };
    }
    const budget = this.checkDailyAutonomousBudget(nowMs);
    if (!budget.allowed) return { triggered: false, reason: budget.code };

    const shadow = settings.l4_shadow_enabled === true;
    const cursorKey = shadow ? 'discovery_shadow:global' : 'discovery:global';
    const cursor = this.cognitionStore.getCursor(cursorKey);
    const sinceIso = cursor?.last_reviewed_at || cursor?.since_iso || null;
    const afterId = cursor?.last_signal_id || null;
    const caseOffset = Number.isSafeInteger(cursor?.case_offset) && cursor.case_offset > 0 ? cursor.case_offset : 0;

    // Zero-token check: only wake discovery LLM if genuinely new signals, new work cases (incl. successes), continuing page, or due plans exist!
    const newSignals = this.cognitionStore.listDiscoverySignals?.({ sinceIso, afterId, limit: 20 }) || [];
    const recentCases = this.cognitionStore.listWorkCases?.({ limit: 30 }) || [];
    const newCases = sinceIso
      ? recentCases.filter(c => String(c.updated_at || c.created_at || '') > sinceIso)
      : recentCases;
    const dueQuestions = (this.cognitionStore.listOpenQuestions?.({ status: ['open', 'waiting'] }) || []).filter(q => {
      const nextMs = q.next_check_at ? Date.parse(q.next_check_at) : 0;
      const due = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
      const newer = !sinceIso || String(q.updated_at || '') > sinceIso;
      return due || newer;
    });

    if (!newSignals.length && !newCases.length && !dueQuestions.length && caseOffset === 0) {
      return { triggered: false, reason: 'nothing_new_or_due' };
    }

    const res = this.platform.runtime.reflection.enqueueDiscovery({
      shadow,
      sinceIso,
      afterId,
      caseOffset,
      roomId: null,
      triggerReason: newSignals.length ? 'new_signals' : (newCases.length ? 'new_work_cases' : (caseOffset > 0 ? 'next_case_page' : 'due_questions')),
    });
    if (res?.queued) {
      this.lastDiscoveryDispatchMs = nowMs;
      return { triggered: true, shadow, batch_id: res.batch_id || null };
    }
    return { triggered: false, reason: res?.reason || 'not_queued' };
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
      const claims = this.cognitionStore.listClaims?.({ status: 'active' }) || [];
      for (const c of claims) {
        const isCounter = c.claim_type === 'counterexample' || (Array.isArray(c.negative_evidence) && c.negative_evidence.length > 0);
        if (!isCounter || !Array.isArray(c.capability_tags) || !c.capability_tags.length) continue;
        const ts = Date.parse(c.updated_at || c.created_at || 0) || 0;
        const roomId = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
        const reusable = c.allowed_reuse === true || c.visibility === 'shared_signal';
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
    try { detected += dreamer.detectDigestTriggers?.(nowMs) || 0; } catch {}
    try { detected += this.scanCrossRoomPromotionTags(nowMs) || 0; } catch {}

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
            check_outcome: 'active_wait',
          }, nowMs);
          continue;
        }
      } else if (mode === 'consolidate') {
        if (!roomId || !this.isRoomQuietForDream(roomId, DREAM_CONSOLIDATE_SILENCE_MS, nowMs)) {
          this.platform.field.updateCheckState(tension.id, {
            next_check_at: new Date(nowMs + DREAM_CONSOLIDATE_SILENCE_MS).toISOString(),
            check_outcome: 'active_wait',
          }, nowMs);
          continue;
        }
      } else if (mode === 'promote') {
        if (!this.isSystemQuietForPromote(nowMs)) {
          this.platform.field.updateCheckState(tension.id, {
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

  // ==================== Main Scheduler Tick ====================

  enforceExperimentTimeouts(nowMs = Date.now()) {
    let timedOut = 0;
    for (const [expId, exp] of [...this.activeExperiments.entries()]) {
      if (exp.status === 'prepared' && exp.prepared_at) {
        const preparedAgeMin = (nowMs - Date.parse(exp.prepared_at)) / 60_000;
        if (Number.isFinite(preparedAgeMin) && preparedAgeMin >= 15) {
          this.releasePreparedExperiment(expId, 'prepared_timeout_unstarted');
          timedOut++;
        }
        continue;
      }
      if (exp.status !== 'running' || !exp.started_at) continue;
      const limitMin = Number(exp.duration_limit_minutes) || 120;
      const elapsedMin = (nowMs - Date.parse(exp.started_at)) / 60_000;
      if (Number.isFinite(elapsedMin) && elapsedMin >= limitMin) {
        exp.status = 'preempting';
        this._saveExperimentRecord(exp);
        timedOut++;
        void this.teardownExperiment(expId, { reason: 'duration_limit_exceeded', preempted: true }).catch(() => {});
      }
    }
    return timedOut;
  }

  tick(nowMs = Date.now()) {
    if (this.platform.draining) return { polled: 0, screened: 0, dispatched: 0, dreams: 0 };

    // 1. Always enforce active L5 experiment duration limits & poll due zero-token subscriptions
    this.enforceExperimentTimeouts(nowMs);
    const subRes = this.pollDueSubscriptions(nowMs);

    if (nowMs - this.lastIdleScanMs < 30_000) {
      return { polled: subRes.checked, screened: 0, dispatched: 0, dreams: 0 };
    }
    this.lastIdleScanMs = nowMs;

    // 2. 0-token attention surface sweep (Focus cap <= 5, cooling warm-shelf, due resurface horizons)
    try { this.platform.attentionSurface?.reconcile?.(nowMs); } catch {}

    // 3. Unified Tension -> Dream background consolidation (always runs for context & memory hygiene)
    const dreamRes = this.tickDreamTensions(nowMs);

    const settings = this._proactiveSettings();

    // 4. Dispatch durable follow-up actions (including mandated handoffs & investigations)
    const actionRes = this.dispatchPendingActions(nowMs, settings);

    if (settings.implicit_proactive_enabled === false) {
      return {
        polled: subRes.checked,
        screened: 0,
        dispatched: actionRes.dispatched,
        actions_dispatched: actionRes.dispatched,
        dreams: dreamRes.dispatched,
        skipped: 'implicit_proactive_disabled',
      };
    }

    // 5. Gather open questions & non-dream cognitive tensions with unprocessed evidence, reactivation signals, or due re-check
    const openQuestions = this.cognitionStore.listOpenQuestions({ status: ['open', 'waiting'] });
    const cognitiveTensions = (this.platform.field?.listTensions?.({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
      tension_type: 'cognitive',
      nowMs,
    }) || []).filter(t => {
      if (isDreamTension(t)) return false;
      const hasNewEv = (t.evidence_version || 1) > (t.processed_evidence_version || 0);
      const hasReactivation = Array.isArray(t.pending_reactivation_signals) && t.pending_reactivation_signals.length > 0;
      const nextMs = t.next_check_at ? Date.parse(t.next_check_at) : 0;
      const due = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
      return hasNewEv || hasReactivation || due;
    });

    const candidates = [
      ...openQuestions.map(q => ({
        id: q.id,
        kind: 'open_question',
        source_sig: `oq:${q.id}:v${q.evidence_version || 1}`,
        room_id: q.room_id,
        evidence_version: q.evidence_version || 1,
        processed_evidence_version: q.evidence_version_processed || 0,
        next_check_at: q.next_check_at,
        pending_reactivation_signals: q.pending_reactivation_signals || [],
        rework_count: q.rework_count || 0,
        explicit_correction: Boolean(q.explicit_correction),
        is_actionable_blocked: false,
        new_tag_links: (q.capability_tags || []).length,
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
        pending_reactivation_signals: t.pending_reactivation_signals || [],
        rework_count: Number(t.meta?.rework_count) || 0,
        explicit_correction: Boolean(t.meta?.explicit_correction),
        is_actionable_blocked: Boolean(t.task_id),
        blocked_hours: t.last_progress_at ? (nowMs - Date.parse(t.last_progress_at)) / 3_600_000 : 0,
        new_tag_links: Array.isArray(t.meta?.capability_tags) ? t.meta.capability_tags.length : 0,
        has_new_evidence_combo: (t.evidence_refs || []).length >= 2,
        record: t,
      })),
    ];

    const l4ShadowMode = settings.l4_shadow_enabled === true;
    const dailyBudget = this.checkDailyAutonomousBudget(nowMs);
    if (!dailyBudget.allowed) {
      return {
        polled: subRes.checked,
        screened: 0,
        dispatched: actionRes.dispatched,
        actions_dispatched: actionRes.dispatched,
        dreams: dreamRes.dispatched,
        skipped_reason: dailyBudget.code,
      };
    }

    const filteredCandidates = candidates.filter(c => {
      if (l4ShadowMode && this.cognitionStore.hasCompletedShadow?.(c.id, c.evidence_version || 1)) return false;
      const hasNewEvidence = (c.evidence_version || 1) > (c.processed_evidence_version || 0)
        || (Array.isArray(c.pending_reactivation_signals) && c.pending_reactivation_signals.length > 0);
      if (!this.checkProblemBudget(c.id, { shadow: l4ShadowMode, hasNewEvidence }).allowed) return false;
      if (!c.room_id) return true;
      const room = this.platform.store.get('rooms', c.room_id);
      if (!room || room.archivedAt) return false;
      const policy = room.initiative_policy || (room.id === 'summon-hub' ? 'ambient' : 'important_only');
      return policy !== 'off';
    });

    const batchCapacity = Math.max(1, Number(settings.user_configured_limits?.max_concurrent_autonomous) || DEFAULT_BATCH_CAPACITY);
    const batch = this.structuralPreScreen(filteredCandidates, {
      nowMs,
      maxK: batchCapacity,
      cursorKey: l4ShadowMode ? 'reflection_batch_shadow' : 'reflection_batch',
      persistCursor: true,
    });

    let dispatched = 0;
    for (const cand of batch) {
      if (!this.checkDailyAutonomousBudget(nowMs).allowed) break;
      if (this.platform.runtime?.reflection?.enqueue) {
        const res = this.platform.runtime.reflection.enqueue({
          problemId: cand.id,
          kind: cand.kind,
          roomId: cand.room_id || null,
          record: cand.record,
          structuralScore: cand.structural_score,
          structuralFacts: cand.structural_facts,
          shadow: l4ShadowMode,
        });
        if (res?.queued || res === true) {
          dispatched++;
        }
      }
    }

    // 6. Open-ended L4 idle discovery (zero LLM calls when nothing new or due!)
    const discoveryRes = dispatched === 0 ? this.tickDiscovery(nowMs, settings) : { triggered: false, reason: 'reflection_batch_dispatched' };

    return {
      polled: subRes.checked,
      screened: batch.length,
      dispatched,
      actions_dispatched: actionRes.dispatched,
      discovery_triggered: Boolean(discoveryRes.triggered),
      dreams: dreamRes.dispatched,
      shadow: l4ShadowMode,
    };
  }

  _markCandidateProcessed(cand, nowMs) {
    if (cand.kind === 'open_question') {
      this.cognitionStore.upsertOpenQuestion({
        id: cand.id,
        decision_impact: cand.record.decision_impact,
        evidence_version_processed: cand.evidence_version,
        pending_reactivation_signals: [],
        last_checked_at: new Date(nowMs).toISOString(),
      });
    } else if (cand.kind === 'cognitive_tension') {
      this.platform.field?.markConsidered?.(cand.id, {
        processedEvidenceVersion: cand.evidence_version,
        nowMs,
      });
    }
  }

  // ==================== P3: Persistent L5 Autonomous Experiment Lifecycle ====================

  _saveExperimentRecord(exp) {
    if (!exp?.experiment_id || !this.platform.store) return exp;
    return this.platform.store.save(experimentRecords, {
      ...exp,
      id: exp.experiment_id,
      updated_at: new Date().toISOString(),
    });
  }

  getExperiment(experimentId) {
    if (!experimentId) return null;
    return this.activeExperiments.get(experimentId)
      || this.platform.store?.get?.(experimentRecords, experimentId)
      || null;
  }

  listExperiments({ status = null, mandateId = null, roomId = null } = {}) {
    const statusSet = status ? new Set(Array.isArray(status) ? status : [status]) : null;
    return (this.platform.store?.list?.(experimentRecords) || [])
      .filter(exp => {
        if (statusSet && !statusSet.has(exp.status)) return false;
        if (mandateId && exp.mandate_id !== mandateId) return false;
        if (roomId && exp.room_id !== roomId) return false;
        return true;
      })
      .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  }

  activeExperimentCountForMandate(mandateId) {
    if (!mandateId) return 0;
    return this.listExperiments({ mandateId, status: ['prepared', 'running', 'preempting', 'unknown_start'] }).length;
  }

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

  prepareAutonomousExperiment({
    mandateId,
    engineId = 'codex',
    roomId = null,
    title = '',
    objective = '',
    expectedImprovement = '',
    baselineSummary = '',
    evaluationPlan = '',
    decisionId = null,
    actionId = null,
    prodWorkspacePaths = [],
    expectedMandateVersion = null,
    estimatedCostUsd = 0,
    isExtraBilling = false,
  } = {}) {
    const reservedUsage = this.platform.resources?.mandateReservedUsage?.(mandateId) || { reserved_cost_usd: 0 };
    const activeRunCount = this.activeExperimentCountForMandate(mandateId);
    const auth = this.cognitionStore.checkMandateAuthority(mandateId, {
      action: 'local_experiment',
      expectedVersion: expectedMandateVersion,
      engineId,
      roomId,
      estimatedCostUsd,
      reservedCostUsd: reservedUsage.reserved_cost_usd || 0,
      activeRunCount,
      isExtraBilling: Boolean(isExtraBilling || Number(estimatedCostUsd) > 0),
    });
    if (!auth.allowed) {
      reject(auth.code || 'mandate_denied', auth.reason || 'Mandate authority check failed', 403);
    }
    const settings = this._proactiveSettings();
    const budgetCheck = this.platform.resources?.checkAutonomousBudget?.({
      settings,
      estimatedCostUsd,
    });
    if (budgetCheck && !budgetCheck.allowed) {
      reject(budgetCheck.code || 'autonomous_budget_exceeded', budgetCheck.reason || 'Autonomous budget check failed', 409, { budget: budgetCheck });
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

    const prodBaselines = {};
    for (const p of prodWorkspacePaths) {
      if (p) prodBaselines[resolve(p)] = captureGitDirtyBaseline(resolve(p));
    }

    const nowIso = new Date().toISOString();
    const rawLeaseId = `exp_res:${experimentId}`;
    const lease = this.platform.resources?.acquire?.('external', `experiment:${experimentId}`, {
      id: rawLeaseId,
      priority: 'autonomous',
      purpose: 'autonomous_experiment',
      mandate_id: mandateId,
      experiment_id: experimentId,
      engine_id: engineId,
      reserved_cost_usd: Number(estimatedCostUsd) || 0,
      estimated_cost_usd: Number(estimatedCostUsd) || 0,
    });
    const leaseId = lease?.id || rawLeaseId;

    // Status starts as 'prepared' — ONLY transitions to 'running' after open_session actually accepts and starts!
    const state = {
      id: experimentId,
      experiment_id: experimentId,
      mandate_id: mandateId,
      mandate_version: auth.mandate.version,
      room_id: roomId || auth.mandate.room_id || null,
      decision_id: decisionId || null,
      action_id: actionId || null,
      engine_id: engineId,
      tank_id: quota.tank?.id || null,
      lease_id: leaseId,
      title: cleanShort(title || 'Autonomous Experiment', 180),
      objective: String(objective || '').trim(),
      expected_improvement: String(expectedImprovement || '').trim() || null,
      baseline_summary: String(baselineSummary || '').trim() || null,
      evaluation_plan: String(evaluationPlan || '').trim() || null,
      isolation,
      prod_baselines: prodBaselines,
      yield_to_foreground: auth.mandate.resources?.yield_to_foreground !== false,
      duration_limit_minutes: auth.mandate.duration_limit_minutes || 120,
      delivery_target: auth.mandate.delivery_target || 'summon_hub',
      estimated_cost_usd: Number(estimatedCostUsd) || 0,
      session_ids: [],
      ephemeral_ports: [],
      status: 'prepared',
      prepared_at: nowIso,
      started_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this._saveExperimentRecord(state);
    this.activeExperiments.set(experimentId, state);
    return state;
  }

  attachPendingSession(experimentId, sessionId) {
    const exp = this.getExperiment(experimentId);
    if (!exp || !sessionId) return { ok: false, reason: 'experiment_not_found' };
    if (!['prepared', 'running'].includes(exp.status)) {
      return { ok: false, reason: `experiment_not_active:${exp.status}`, status: exp.status };
    }
    if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
    if (!exp.session_ids.includes(sessionId)) {
      exp.session_ids.push(sessionId);
    }
    this.activeExperiments.set(experimentId, exp);
    this._saveExperimentRecord(exp);
    return { ok: true, experiment: exp };
  }

  registerExperimentSession(experimentId, sessionId) {
    return this.attachPendingSession(experimentId, sessionId).experiment || null;
  }

  markExperimentRunning(experimentId, sessionId) {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    // Never resurrect an experiment already preempted, revoked, cancelled, or failed before start.
    if (!['prepared', 'running'].includes(exp.status)) {
      return null;
    }
    const nowIso = new Date().toISOString();
    if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
    if (sessionId && !exp.session_ids.includes(sessionId)) {
      exp.session_ids.push(sessionId);
    }
    const wasPrepared = exp.status === 'prepared';
    // Preserve original started_at across continuations so duration_limit_minutes is NEVER reset!
    exp.started_at = exp.started_at || nowIso;
    exp.status = 'running';
    this.activeExperiments.set(experimentId, exp);
    const saved = this._saveExperimentRecord(exp);
    if (wasPrepared) {
      this.cognitionStore.recordMandateRun(exp.mandate_id, {
        run_id: experimentId,
        decision_id: exp.decision_id || null,
        status: 'running',
        started_at: exp.started_at,
        duration_minutes: 0,
        nowIso,
      });
    }
    return saved;
  }

  markExperimentUnknown(experimentId, sessionId = null, reason = 'start_status_unknown') {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    if (sessionId) {
      if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
      if (!exp.session_ids.includes(sessionId)) exp.session_ids.push(sessionId);
    }
    // Keep resource reservation & activeExperiments entry intact until live session state is confirmed!
    exp.status = 'unknown_start';
    exp.failure_reason = cleanShort(reason || 'start_status_unknown', 240);
    this.activeExperiments.set(experimentId, exp);
    return this._saveExperimentRecord(exp);
  }

  releasePreparedExperiment(experimentId, reason = 'start_failed') {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    if (exp.status !== 'prepared') return exp;
    const nowIso = new Date().toISOString();
    exp.status = 'start_failed';
    exp.failure_reason = cleanShort(reason || 'start_failed', 240);
    exp.finished_at = nowIso;
    if (exp.lease_id) {
      try { this.platform.resources?.finish?.(exp.lease_id, { outcome: 'failed' }); } catch {}
    }
    this.activeExperiments.delete(experimentId);
    return this._saveExperimentRecord(exp);
  }

  onExperimentSessionSettled(session, facts = {}) {
    if (!session?.experiment_id) return null;
    const exp = this.getExperiment(session.experiment_id);
    if (!exp) return null;
    exp.last_session_status = facts.status || session.status || null;
    exp.last_session_settled_at = new Date().toISOString();
    if (facts.stale_mandate === true && ['prepared', 'running'].includes(exp.status)) {
      void this.teardownExperiment(exp.experiment_id, { reason: 'mandate_revoked', preempted: true }).catch(() => {});
    }
    return this._saveExperimentRecord(exp);
  }

  async completeExperiment(experimentId, {
    observedResult = '',
    evaluationVerdict = 'inconclusive', // improved | no_improvement | regressed | inconclusive | rejected
    independentEvaluatorRef = null,
    unverifiedItems = [],
    deliverySummary = '',
    applicableConditions = '',
    knownLimitations = '',
    artifacts = [],
    costUsd = 0,
  } = {}) {
    const exp = this.getExperiment(experimentId);
    if (!exp) reject('experiment_not_found', `Experiment not found: ${experimentId}`, 404);
    if (['prepared', 'start_failed', 'cancelled_before_start'].includes(exp.status)) {
      reject('experiment_not_started', `自主实验 ${experimentId} 尚未实际运行（当前状态：${exp.status}），不能结案或交付成果`, 409);
    }
    const cleanEvaluatorRef = typeof independentEvaluatorRef === 'string' && independentEvaluatorRef.trim()
      ? independentEvaluatorRef.trim()
      : null;
    exp.observed_result = String(observedResult || '').trim() || null;
    exp.evaluation_verdict = String(evaluationVerdict || 'inconclusive').trim();
    exp.independent_evaluator_ref = cleanEvaluatorRef;
    exp.self_reported = !cleanEvaluatorRef;
    exp.unverified_items = Array.isArray(unverifiedItems) ? unverifiedItems : [];
    exp.delivery_summary = String(deliverySummary || '').trim() || null;
    exp.applicable_conditions = String(applicableConditions || '').trim() || null;
    exp.known_limitations = String(knownLimitations || '').trim() || null;
    if (Array.isArray(artifacts) && artifacts.length) exp.artifacts = artifacts;
    this._saveExperimentRecord(exp);

    // Check live mandate state (including expiry) & linked action cancellation BEFORE tearing down & delivering!
    const nowMs = Date.now();
    const liveMandate = exp.mandate_id ? this.cognitionStore.getMandate(exp.mandate_id) : null;
    const mandateExpired = Boolean(liveMandate?.valid_until && Date.parse(liveMandate.valid_until) <= nowMs);
    if (mandateExpired && liveMandate?.status === 'active') {
      try {
        this.platform.store?.save?.('platform-mandates', {
          id: liveMandate.id,
          status: 'expired',
          updated_at: new Date(nowMs).toISOString(),
        });
      } catch {}
    }
    const mandateActive = Boolean(
      liveMandate
      && liveMandate.status === 'active'
      && !mandateExpired
      && (exp.mandate_version == null || liveMandate.version === exp.mandate_version),
    );
    const linkedAction = exp.action_id ? this.cognitionStore.getFollowUpAction?.(exp.action_id) : null;
    const actionCancelled = Boolean(linkedAction && linkedAction.status === 'cancelled');

    const tornDown = await this.teardownExperiment(experimentId, {
      reason: 'completed',
      preempted: false,
      costUsd,
      evaluationVerdict: exp.evaluation_verdict,
    });

    let deliveryResult = null;
    let deliveryMessage = null;
    let deliveryChannel = null;
    let deliveryError = null;
    const resultId = `experiment:${experimentId}`;
    const shouldDeliver = Boolean(mandateActive && !actionCancelled && exp.evaluation_verdict !== 'rejected');
    if (exp.delivery_summary || exp.observed_result) {
      const existingRevs = (this.platform.store?.list?.('delivery-results') || [])
        .filter(r => r?.result_id === resultId)
        .map(r => Number(r.result_revision) || 1);
      const nextRev = existingRevs.length ? (Math.max(...existingRevs) + 1) : 1;
      const evalSummary = `[${exp.evaluation_verdict}] ${exp.observed_result || ''}${cleanEvaluatorRef ? ` (独立评价来源: ${cleanEvaluatorRef})` : ' (自评结果，未提供独立评价来源)'}`.trim();
      const summaryText = exp.delivery_summary || exp.observed_result || '';
      const fullDeliveryLines = [
        summaryText,
        `评估结论：${evalSummary}`,
        exp.applicable_conditions ? `适用条件：${exp.applicable_conditions}` : '',
        exp.known_limitations ? `已知局限：${exp.known_limitations}` : '',
        exp.unverified_items.length ? `未验证项：${exp.unverified_items.join('；')}` : '',
      ].filter(Boolean).join('\n');

      if (shouldDeliver) {
        const target = String(exp.delivery_target || 'summon_hub').trim();
        try {
          if (target.startsWith('room:') && this.platform.room?.send) {
            const targetRoomId = target.slice('room:'.length).trim() || exp.room_id;
            if (targetRoomId) {
              deliveryChannel = `room:${targetRoomId}`;
              const sent = this.platform.room.send(targetRoomId, {
                text: `【自主实验成果】${exp.title || experimentId}\n${fullDeliveryLines}`,
                delivery_meta: {
                  result_id: resultId,
                  result_revision: nextRev,
                  experiment_id: experimentId,
                  mandate_id: exp.mandate_id || null,
                },
              }, 'system', { skipDelivery: true, webhookNotify: false, senderName: exp.title || '自主实验成果' });
              deliveryMessage = sent?.message || sent || null;
              if (!deliveryMessage?.id) {
                deliveryError = 'room_send_returned_no_message_id';
              }
            } else {
              deliveryError = 'missing_target_room_id';
            }
          } else if (this.platform.surfaceToSummon) {
            deliveryChannel = 'summon_hub';
            const surfaced = this.platform.surfaceToSummon({
              kind: 'relay',
              title: `自主实验成果 · ${exp.title || experimentId}`,
              summary: fullDeliveryLines,
              badge: exp.evaluation_verdict,
              sourceRoomId: exp.room_id || null,
              sourceKey: `experiment:${experimentId}`,
              resultId,
              resultRevision: nextRev,
              respectPresence: false,
            });
            deliveryMessage = surfaced?.message || null;
            if (!deliveryMessage?.id) {
              deliveryError = surfaced?.reason || 'surface_to_summon_no_message_id';
            }
          } else {
            deliveryError = 'delivery_channel_unavailable';
          }
        } catch (err) {
          deliveryError = err?.message || String(err || 'delivery_failed');
        }
        if (deliveryError) {
          exp.delivery_error = cleanShort(deliveryError, 320);
          this._saveExperimentRecord(exp);
        }
      }

      try {
        deliveryResult = this.cognitionStore.registerDeliveryResult({
          user_id: 'user',
          result_id: resultId,
          result_revision: nextRev,
          room_id: exp.room_id || null,
          decision_id: exp.decision_id || null,
          mandate_id: exp.mandate_id || null,
          experiment_id: experimentId,
          title: exp.title || `自主实验 ${experimentId}`,
          summary: summaryText,
          evaluation_summary: evalSummary,
          applicable_conditions: exp.applicable_conditions,
          known_limitations: exp.known_limitations,
          unverified_items: exp.unverified_items,
          artifacts: Array.isArray(exp.artifacts) ? exp.artifacts : [],
          channel: deliveryChannel,
          message_id: deliveryMessage?.id || null,
          status: deliveryMessage?.id ? 'delivered' : (deliveryError ? 'failed' : 'generated'),
        });
      } catch {}
    }
    if (exp.action_id && !actionCancelled) {
      try {
        const baseSummary = `[${exp.evaluation_verdict}] ${exp.delivery_summary || exp.observed_result || ''}`.trim();
        this.cognitionStore.updateFollowUpAction(exp.action_id, {
          status: 'completed',
          ...(deliveryError ? { last_error: deliveryError } : {}),
          result_summary: deliveryError ? `${baseSummary}（成果投递失败：${deliveryError}）` : baseSummary,
        });
      } catch {}
    }
    try {
      this.cognitionStore.noteDiscoverySignal?.({
        signal_type: 'experiment_completed',
        source_id: `experiment:${experimentId}`,
        room_id: exp.room_id || null,
        summary: `自主实验「${exp.title}」完成（结论：${exp.evaluation_verdict}）：${exp.observed_result || exp.delivery_summary || ''}`,
        capability_tags: [exp.engine_id, 'autonomous_experiment', exp.evaluation_verdict].filter(Boolean),
      });
    } catch {}
    return {
      experiment: tornDown || exp,
      delivery_result: deliveryResult,
      delivered: Boolean(deliveryMessage?.id),
      delivery_channel: deliveryChannel,
      ...(deliveryError ? { delivery_error: deliveryError } : {}),
      ...(actionCancelled ? { delivery_skipped_reason: 'action_cancelled' } : (!mandateActive ? { delivery_skipped_reason: mandateExpired ? 'mandate_expired' : 'mandate_inactive' } : {})),
    };
  }

  async teardownExperiment(experimentId, { reason = 'completed', preempted = false, costUsd = 0, evaluationVerdict = null } = {}) {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    const nowIso = new Date().toISOString();
    const startMs = Date.parse(exp.started_at || exp.prepared_at || nowIso);
    const elapsedMin = exp.started_at ? Math.max(0.1, (Date.now() - startMs) / 60_000) : 0;

    const stopUnconfirmed = [];
    for (const sid of (exp.session_ids || [])) {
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
          const afterSess = this.platform.store.get('platform-sessions', sid);
          if (afterSess && this.platform.isActiveSession(afterSess)) {
            stopUnconfirmed.push(sid);
          }
        } catch {
          stopUnconfirmed.push(sid);
        }
      }
    }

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

    const wasNeverStarted = exp.status === 'prepared';
    exp.status = wasNeverStarted ? 'cancelled_before_start' : (preempted ? 'preempted' : reason);
    exp.teardown_reason = reason;
    exp.finished_at = nowIso;
    exp.elapsed_minutes = Number(elapsedMin.toFixed(2));
    exp.cost_usd = Number((Number(costUsd) || exp.cost_usd || 0).toFixed(6));
    exp.unattributed_changes = unattributedChanges;
    if (stopUnconfirmed.length) {
      exp.stop_unconfirmed_sessions = stopUnconfirmed;
    }
    if (exp.lease_id) {
      try {
        this.platform.resources?.finish?.(exp.lease_id, {
          outcome: stopUnconfirmed.length ? 'unknown' : exp.status,
          cost_usd: exp.cost_usd || null,
          measuredCostUsd: exp.cost_usd || null,
        });
      } catch {}
    }
    this.activeExperiments.delete(experimentId);
    const saved = this._saveExperimentRecord(exp);

    if (!wasNeverStarted) {
      this.cognitionStore.recordMandateRun(exp.mandate_id, {
        run_id: experimentId,
        decision_id: exp.decision_id || null,
        evaluation_verdict: evaluationVerdict || exp.evaluation_verdict || null,
        status: exp.status,
        duration_minutes: Number(elapsedMin.toFixed(2)),
        cost_usd: exp.cost_usd,
        nowIso,
      });
    }
    if (preempted && exp.action_id) {
      try {
        const isMandateClosed = reason === 'mandate_paused' || reason === 'mandate_revoked';
        this.cognitionStore.updateFollowUpAction(exp.action_id, {
          status: isMandateClosed ? 'cancelled' : 'failed_retryable',
          retry_reason: reason,
          ...(isMandateClosed ? {} : { next_run_at: new Date(Date.now() + 10 * 60_000).toISOString() }),
        });
      } catch {}
    }
    return saved;
  }

  reconcileExperimentsOnStartup(activeSessions = [], nowMs = Date.now()) {
    const liveIds = new Set((Array.isArray(activeSessions) ? activeSessions : []).map(s => s?.id).filter(Boolean));
    const unresolved = this.listExperiments({ status: ['prepared', 'running', 'preempting', 'unknown_start'] });
    let restored = 0;
    let released = 0;
    let tornDown = 0;

    for (const exp of unresolved) {
      if (exp.status === 'prepared') {
        const hasLive = (exp.session_ids || []).some(sid => liveIds.has(sid));
        if (!hasLive) {
          this.releasePreparedExperiment(exp.experiment_id, 'restarted_before_session_start');
          released++;
          continue;
        }
      }
      const mAuth = this.cognitionStore.checkMandateAuthority(exp.mandate_id, {
        action: 'local_experiment',
        expectedVersion: exp.mandate_version ?? null,
        engineId: exp.engine_id,
        roomId: exp.room_id || null,
        experimentId: exp.experiment_id,
        experimentStartedAt: exp.started_at || exp.prepared_at,
        nowMs,
      });
      if (!mAuth.allowed) {
        void this.teardownExperiment(exp.experiment_id, { reason: `startup_invalid:${mAuth.code}`, preempted: true }).catch(() => {});
        tornDown++;
        continue;
      }
      const hasLive = (exp.session_ids || []).some(sid => liveIds.has(sid));
      if (!hasLive && (exp.status === 'running' || exp.status === 'unknown_start')) {
        void this.teardownExperiment(exp.experiment_id, { reason: 'interrupted_by_restart', preempted: true }).catch(() => {});
        tornDown++;
        continue;
      }
      this.activeExperiments.set(exp.experiment_id, exp);
      restored++;
    }
    return { restored, released, torn_down: tornDown };
  }

  async cancelExperimentsForAction(actionId, { reason = 'cancelled_by_user' } = {}) {
    if (!actionId) return { action_id: null, stopped_experiments: [] };
    const targetIds = new Set([
      ...[...this.activeExperiments.values()].filter(e => e.action_id === actionId).map(e => e.experiment_id),
      ...this.listExperiments({ status: ['prepared', 'running', 'preempting', 'unknown_start'] })
        .filter(e => e.action_id === actionId)
        .map(e => e.experiment_id),
    ]);
    const stopped = [];
    for (const expId of targetIds) {
      const res = await this.teardownExperiment(expId, { reason, preempted: true });
      if (res) stopped.push(expId);
    }
    return { action_id: actionId, stopped_experiments: stopped };
  }

  async revokeMandateAndStopExperiments(mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'revoked_by_user', pauseOnly = false } = {}) {
    const updated = pauseOnly
      ? this.cognitionStore.pauseMandate(mandateId, { actor, reason })
      : this.cognitionStore.revokeMandate(mandateId, { actor, reason });
    const teardownReason = pauseOnly ? 'mandate_paused' : 'mandate_revoked';
    try {
      this.cognitionStore.cancelFollowUpActionsFor?.({
        mandate_id: mandateId,
        reason: teardownReason,
      });
    } catch {}
    const stopped = [];
    const targetIds = new Set([
      ...[...this.activeExperiments.values()].filter(e => e.mandate_id === mandateId).map(e => e.experiment_id),
      ...this.listExperiments({ mandateId, status: ['prepared', 'running', 'preempting', 'unknown_start'] }).map(e => e.experiment_id),
    ]);
    for (const expId of targetIds) {
      const res = await this.teardownExperiment(expId, { reason: teardownReason, preempted: true });
      if (res) stopped.push(expId);
    }
    return { mandate: updated, stopped_experiments: stopped };
  }
}
