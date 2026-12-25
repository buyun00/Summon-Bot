// Removed hardcoded provider-specific percentage reserves (10%/5%/25%) and arbitrary 240/day & 40/problem caps.
// Only explicit user limits, true provider errors, and failure/stagnation runaway loop fuses apply.
export const DEFAULT_BATCH_CAPACITY = 6;
const SHORT_WINDOW_RUNAWAY_MS = 10 * 60_000;
const SHORT_WINDOW_FAILURE_FUSE = 20;
const SHORT_WINDOW_PROBLEM_RUNAWAY_FUSE = 18;

// Shared helper for confirmed quota exhaustion across all autonomous / external / dream paths.
// Never confuses transient usage-polling errors with quota exhaustion, and honors availableCount on resetCredits.
export function isQuotaTankExhausted(tank) {
  if (!tank || typeof tank !== 'object') {
    return { exhausted: false, confirmedError: false, exhaustedWindow: false, hasResetCredits: false };
  }
  const errCode = String(tank?.usage?.errorCode || tank?.error?.code || '').toLowerCase();
  const errStatus = Number(tank?.usage?.httpStatus || tank?.error?.status || 0);
  const confirmedError = Boolean(
    tank?.status === 'error' && (
      errStatus === 429
      || errCode.includes('quota')
      || errCode.includes('rate_limit')
      || errCode.includes('insufficient')
      || errCode.includes('billing')
    ),
  );
  const windows = Array.isArray(tank?.usage?.windows) ? tank.usage.windows : [];
  const exhaustedWindow = windows.some(w => Number.isFinite(Number(w?.remainingPercent)) && Number(w.remainingPercent) <= 0);
  const availableCredits = Number(tank?.resetCredits?.availableCount ?? tank?.resetCredits?.remaining ?? 0);
  const hasResetCredits = tank?.resetCredits?.status === 'known' && Number.isFinite(availableCredits) && availableCredits > 0;
  return {
    exhausted: confirmedError || (exhaustedWindow && !hasResetCredits),
    confirmedError,
    exhaustedWindow,
    hasResetCredits,
  };
}

export function checkDailyAutonomousBudget(scheduler, nowMs = Date.now(), explicitMaxDailyCalls = null, { reserveTokens = 0, scopeKey = null } = {}) {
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
  // Enforce explicit user daily call limit only when configured by the user.
  if (userLimit != null && Number.isFinite(userLimit) && userLimit >= 1 && todayCalls >= userLimit) {
    return {
      allowed: false,
      code: 'daily_autonomous_call_cap',
      count: todayCalls,
      maxDailyCalls: userLimit,
      snapshot: snap,
    };
  }
  // Per-connection/tank consecutive failure fuse: one success resets the streak, and Connection A failing never blocks Connection B!
  const recentFailures = scheduler.platform.resources?.recentAutonomousFailureCount?.(SHORT_WINDOW_RUNAWAY_MS, nowMs, { scopeKey }) ?? 0;
  if (recentFailures >= SHORT_WINDOW_FAILURE_FUSE) {
    return {
      allowed: false,
      code: 'short_window_failure_fuse',
      reason: `该连接后台自主调用在 10 分钟短窗内连续失败达防失控熔断线（${recentFailures}/${SHORT_WINDOW_FAILURE_FUSE}）`,
      count: recentFailures,
      maxDailyCalls: userLimit,
      snapshot: snap,
    };
  }
  return {
    allowed: true,
    count: todayCalls,
    maxDailyCalls: userLimit,
    user_configured: userLimit != null,
    snapshot: snap,
  };
}

export function checkProblemBudget(scheduler, problemId, { maxCalls = null, maxTokens = null, shadow = false, hasNewEvidence = false } = {}) {
  if (!problemId) return { allowed: true, usage: null };
  const excludePurposes = shadow ? ['reflection', 'discovery', 'investigation'] : ['reflection_shadow', 'discovery_shadow'];
  const nowMs = Date.now();
  const usage = scheduler.platform.resources?.problemUsage?.(problemId, nowMs, { excludePurposes }) || {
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
  const effectiveMaxTokens = maxTokens != null
    ? Number(maxTokens)
    : (settings.user_configured_limits?.problem_token_limit ?? null);

  if (userCallCap != null && Number.isFinite(userCallCap) && userCallCap >= 1 && usage.calls >= userCallCap) {
    return {
      allowed: false,
      code: 'problem_call_cap',
      reason: `Problem 24h call limit reached (${usage.calls}/${userCallCap})`,
      usage,
    };
  }
  if (!hasNewEvidence) {
    const recentProblemCalls = scheduler.platform.resources?.recentAutonomousCallCount?.(SHORT_WINDOW_RUNAWAY_MS, nowMs, { problemId }) ?? 0;
    if (recentProblemCalls >= SHORT_WINDOW_PROBLEM_RUNAWAY_FUSE) {
      return {
        allowed: false,
        code: 'problem_short_window_runaway_fuse',
        reason: `单问题无新证据在 10 分钟内连续触发熔断（${recentProblemCalls}/${SHORT_WINDOW_PROBLEM_RUNAWAY_FUSE}）`,
        usage,
      };
    }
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

export function checkExternalQuotaAdmission(platform, engineId, { reservePercent = null } = {}) {
  if (!engineId) return { allowed: false, code: 'engine_required', reason: 'No engine specified' };
  const engine = platform.engines?.get?.(engineId, { fresh: false });
  if (!engine || !engine.available) {
    return { allowed: false, code: 'engine_unavailable', reason: `Engine ${engineId} is not available` };
  }
  const models = platform.models;
  if (!models?.buildQuotaTanks) {
    return { allowed: true, tank: null, known: false };
  }
  const catalog = models.catalog?.();
  const tanks = models.buildQuotaTanks(catalog, [engine]);
  const tank = tanks.find(t => Array.isArray(t.engineIds) && t.engineIds.includes(engineId)) || null;
  if (!tank) {
    return { allowed: true, tank: null, known: false };
  }
  const quotaEval = isQuotaTankExhausted(tank);
  if (quotaEval.confirmedError) {
    return { allowed: false, code: 'quota_error', reason: `Quota status for ${engineId} reported confirmed rate/quota error`, tank };
  }
  // Only honor an explicit caller/mandate reservePercent when intentionally provided; never hardcode 25% or block unknown quota.
  if (reservePercent != null && Number.isFinite(Number(reservePercent)) && Number(reservePercent) > 0) {
    const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows : [];
    for (const w of windows) {
      const rem = Number(w.remainingPercent);
      if (Number.isFinite(rem) && rem <= Number(reservePercent)) {
        return {
          allowed: false,
          code: 'below_explicit_reserve',
          reason: `Shared quota window (${w.durationMinutes || '?'}m) at ${Math.round(rem)}% is at or below explicit reserve (${reservePercent}%)`,
          tank,
          window: w,
        };
      }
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
