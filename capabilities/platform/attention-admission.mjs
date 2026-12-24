export const DEFAULT_FOREGROUND_RESERVE_PCT = 10;
export const SUPERVISOR_CRITICAL_RESERVE_PCT = 5;
export const EXTERNAL_EXPERIMENT_RESERVE_PCT = 25;
export const DEFAULT_BATCH_CAPACITY = 6;
const RUNAWAY_DAILY_AUTONOMOUS_CEILING = 240;
const RUNAWAY_PROBLEM_CALL_CEILING = 40;
const STALE_QUOTA_MAX_AGE_MS = 15 * 60_000;

export function checkDailyAutonomousBudget(scheduler, nowMs = Date.now(), explicitMaxDailyCalls = null, { reserveTokens = 0 } = {}) {
  const settings = scheduler._proactiveSettings();
  const userLimit = explicitMaxDailyCalls != null
    ? Number(explicitMaxDailyCalls)
    : (settings.user_configured_limits?.daily_autonomous_call_limit ?? null);
  const budgetCheck = scheduler.platform.resources?.checkAutonomousBudget?.({
    settings,
    reserveTokens,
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
  const snap = budgetCheck?.snapshot || scheduler.platform.resources?.autonomousBudgetSnapshot?.({ settings, nowMs }) || null;
  const todayCalls = snap?.today?.calls ?? scheduler.autonomousModelCalls;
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

export function checkProblemBudget(scheduler, problemId, { maxCalls = null, maxTokens = null, shadow = false, hasNewEvidence = false } = {}) {
  if (!problemId) return { allowed: true, usage: null };
  const excludePurposes = shadow ? ['reflection', 'discovery', 'investigation'] : ['reflection_shadow', 'discovery_shadow'];
  const usage = scheduler.platform.resources?.problemUsage?.(problemId, Date.now(), { excludePurposes }) || {
    calls: 0,
    lifetime_calls: 0,
    total_tokens: 0,
    measured_tokens: 0,
    estimated_tokens: 0,
    cost_usd: 0,
  };
  const settings = scheduler._proactiveSettings();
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

export function structuralPreScreen(cognitionStore, candidates = [], {
  nowMs = Date.now(),
  maxK = DEFAULT_BATCH_CAPACITY,
  cursorKey = null,
  persistCursor = false,
} = {}) {
  if (!Array.isArray(candidates) || !candidates.length || maxK <= 0) return [];
  const eligible = eligibleCandidates(candidates, nowMs);

  if (!eligible.length) return [];

  // Deterministic order so persistent cursor rotation guarantees every item is reachable across ticks
  eligible.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  let selected;
  if (eligible.length <= maxK) {
    selected = eligible;
    if (cursorKey && persistCursor) {
      cognitionStore.saveCursor(cursorKey, { last_id: null, total_eligible: eligible.length });
    }
  } else {
    const prevCursor = cursorKey ? cognitionStore.getCursor(cursorKey) : null;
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
      cognitionStore.saveCursor(cursorKey, {
        last_id: selected[selected.length - 1].id,
        total_eligible: eligible.length,
        batch_size: selected.length,
      });
    }
  }

  // Order the picked batch so highest-signal items enter the queue first while preserving fair batch reachability
  return selected.sort((a, b) => (b.structural_score - a.structural_score) || String(a.id).localeCompare(String(b.id)));
}

export function checkExternalQuotaAdmission(platform, engineId, { reservePercent = EXTERNAL_EXPERIMENT_RESERVE_PCT, nowMs = Date.now(), requireKnown = true } = {}) {
  if (!engineId) return { allowed: false, code: 'engine_required', reason: 'No engine specified' };
  const models = platform.models;
  if (!models?.buildQuotaTanks) {
    return requireKnown
      ? { allowed: false, code: 'quota_unknown', reason: 'Quota telemetry unavailable for autonomous heavy work' }
      : { allowed: true, tank: null, known: false };
  }
  const catalog = models.catalog?.();
  const engine = platform.engines?.get?.(engineId, { fresh: false });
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

function eligibleCandidates(candidates, nowMs) {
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
  return eligible;
}
