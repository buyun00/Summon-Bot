import { randomUUID } from 'node:crypto';
import { keyOf, reject } from './contract.mjs';

export const defaultPeriodMs = 3600000;
export const resourceLedgerRecords = 'resource-ledger';
export const resourceReservationRecords = 'resource-reservations';

const MAX_TRACKED_PROBLEMS = 512;

function dayKeyOf(time = Date.now()) {
  return new Date(time).toISOString().slice(0, 10);
}

function emptyPurposeStat() {
  return {
    calls: 0,
    measured_tokens: 0,
    estimated_tokens: 0,
    unknown_inflight_tokens: 0,
    measured_cost_usd: 0,
    estimated_cost_usd: 0,
    active_ms: 0,
  };
}

function roundUsd(value) {
  return Number((Number(value) || 0).toFixed(6));
}

export class HostResources {
  constructor({ store = null, period_ms = defaultPeriodMs, onForegroundAcquire = null } = {}) {
    this.store = store;
    this.periodMs = Number.isSafeInteger(period_ms) && period_ms >= 1000 ? period_ms : defaultPeriodMs;
    this.onForegroundAcquire = typeof onForegroundAcquire === 'function' ? onForegroundAcquire : null;
    this.active = new Map();
    this.bucket = this.emptyBucket(Date.now());
    this.problemStats = new Map();
    if (this.store?.db) {
      try {
        this.store.db.exec(`
          CREATE INDEX IF NOT EXISTS resource_reservations_status ON records (json_extract(data,'$.status'), json_extract(data,'$.mandate_id')) WHERE kind='${resourceReservationRecords}';
        `);
      } catch {}
    }
  }

  emptyBucket(time = Date.now()) {
    const { from, until } = this.bounds(time);
    return { from, until, calls: 0, measured_tokens: 0, estimated_tokens: 0, active_ms: 0 };
  }

  ensureBucket(time = Date.now()) {
    const { from } = this.bounds(time);
    if (this.bucket.from !== from) this.bucket = this.emptyBucket(time);
    return this.bucket;
  }

  setForegroundHook(fn) {
    this.onForegroundAcquire = typeof fn === 'function' ? fn : null;
  }

  bounds(time = Date.now()) {
    const number = Math.floor(time / this.periodMs);
    return { from: number * this.periodMs, until: (number + 1) * this.periodMs };
  }

  _readDailyLedger(day) {
    if (!this.store) return null;
    return this.store.get(resourceLedgerRecords, `day:${day}`) || {
      id: `day:${day}`,
      kind: 'daily',
      day,
      autonomous_calls: 0,
      measured_tokens: 0,
      estimated_tokens: 0,
      measured_cost_usd: 0,
      estimated_cost_usd: 0,
      active_ms: 0,
      by_purpose: {},
    };
  }

  _readProblemLedger(problemId, day = null) {
    if (!this.store || !problemId) return null;
    const key = day ? `probday:${day}:${problemId}` : `prob:${problemId}`;
    return this.store.get(resourceLedgerRecords, key) || null;
  }

  _persistReservation(record) {
    if (!this.store || record.priority !== 'autonomous') return;
    try {
      this.store.save(resourceReservationRecords, {
        ...record,
        status: 'running',
        updated_at: new Date().toISOString(),
      });
    } catch {}
  }

  _persistSettlement(settled) {
    if (!this.store) return;
    const nowIso = new Date(settled.ended_at || Date.now()).toISOString();
    const durationMs = Math.max(0, (settled.ended_at || Date.now()) - (settled.began_at || Date.now()));
    const isUnknownOutcome = settled.outcome === 'unknown';
    const measuredTokens = settled.tokens != null ? settled.tokens : 0;
    const estimatedTokens = settled.tokens == null && settled.estimated_tokens != null ? settled.estimated_tokens : 0;
    const measuredCost = Number.isFinite(settled.measured_cost_usd) ? settled.measured_cost_usd : 0;
    const estimatedCost = settled.measured_cost_usd == null && Number.isFinite(settled.estimated_cost_usd)
      ? settled.estimated_cost_usd
      : (settled.measured_cost_usd == null && isUnknownOutcome ? (settled.reserved_cost_usd || 0) : 0);

    try {
      if (settled.priority === 'autonomous') {
        this.store.save(resourceReservationRecords, {
          ...settled,
          status: isUnknownOutcome ? 'unknown_inflight' : 'settled',
          measured_cost_usd: settled.measured_cost_usd ?? null,
          estimated_cost_usd: estimatedCost || null,
          updated_at: nowIso,
        });

        const day = dayKeyOf(settled.ended_at || Date.now());
        const daily = this._readDailyLedger(day);
        const pKey = settled.purpose || 'autonomous';
        const byPurpose = { ...(daily.by_purpose || {}) };
        const pStat = { ...emptyPurposeStat(), ...(byPurpose[pKey] || {}) };
        pStat.calls += 1;
        pStat.measured_tokens += measuredTokens;
        pStat.estimated_tokens += estimatedTokens;
        if (isUnknownOutcome) pStat.unknown_inflight_tokens += (settled.estimated_tokens || 0);
        pStat.measured_cost_usd = roundUsd(pStat.measured_cost_usd + measuredCost);
        pStat.estimated_cost_usd = roundUsd(pStat.estimated_cost_usd + estimatedCost);
        pStat.active_ms += durationMs;
        byPurpose[pKey] = pStat;
        this.store.save(resourceLedgerRecords, {
          ...daily,
          id: `day:${day}`,
          kind: 'daily',
          day,
          autonomous_calls: (daily.autonomous_calls || 0) + 1,
          measured_tokens: (daily.measured_tokens || 0) + measuredTokens,
          estimated_tokens: (daily.estimated_tokens || 0) + estimatedTokens,
          measured_cost_usd: roundUsd((daily.measured_cost_usd || 0) + measuredCost),
          estimated_cost_usd: roundUsd((daily.estimated_cost_usd || 0) + estimatedCost),
          active_ms: (daily.active_ms || 0) + durationMs,
          by_purpose: byPurpose,
          updated_at: nowIso,
        });
      }

      if (settled.problem_id) {
        const day = dayKeyOf(settled.ended_at || Date.now());
        const pKey = settled.purpose || '';
        const bumpProblemLedger = (id, extra) => {
          const prev = this.store.get(resourceLedgerRecords, id) || {
            id,
            kind: extra.kind,
            problem_id: settled.problem_id,
            ...(extra.day ? { day: extra.day } : {}),
            by_purpose: {},
          };
          const byPurpose = { ...(prev.by_purpose || {}) };
          const pStat = { ...emptyPurposeStat(), ...(byPurpose[pKey] || {}) };
          pStat.calls += 1;
          pStat.measured_tokens += measuredTokens;
          pStat.estimated_tokens += estimatedTokens;
          pStat.measured_cost_usd = roundUsd(pStat.measured_cost_usd + measuredCost);
          pStat.estimated_cost_usd = roundUsd(pStat.estimated_cost_usd + estimatedCost);
          pStat.active_ms += durationMs;
          byPurpose[pKey] = pStat;
          this.store.save(resourceLedgerRecords, {
            ...prev,
            by_purpose: byPurpose,
            updated_at: nowIso,
          });
        };
        bumpProblemLedger(`probday:${day}:${settled.problem_id}`, { kind: 'problem_daily', day });
        bumpProblemLedger(`prob:${settled.problem_id}`, { kind: 'problem' });
      }
    } catch {}
  }

  /**
   * Reconcile persisted autonomous reservations after a crash or restart:
   * - If linked session is still running: keep reserved.
   * - If linked session terminated cleanly: settle.
   * - If outcome cannot be confirmed: mark `unknown_after_restart` and retain reserved tokens/cost
   *   so unknown in-flight spend is NEVER prematurely treated as available budget!
   */
  reconcileReservationsOnStartup(activeSessions = [], nowMs = Date.now()) {
    if (!this.store) return { settled: 0, preserved_running: 0, unknown_inflight: 0 };
    const nowIso = new Date(nowMs).toISOString();
    const liveById = new Map((activeSessions || []).filter(Boolean).map(s => [s.id, s]));
    const summary = { settled: 0, preserved_running: 0, unknown_inflight: 0 };
    this.store.transaction(() => {
      for (const rec of this.store.list(resourceReservationRecords)) {
        if (!rec || rec.status !== 'running') continue;
        if (this.active.has(rec.id)) {
          summary.preserved_running++;
          continue;
        }
        const linkedCallId = rec.call_id || null;
        const call = linkedCallId ? this.store.get('platform-calls', linkedCallId) : null;
        const sessId = rec.session_id || call?.session_id || null;
        const liveSess = sessId ? liveById.get(sessId) : null;
        const linkedExp = rec.experiment_id ? this.store.get('autonomous-experiments', rec.experiment_id) : null;
        const expHasLiveSess = Boolean(
          linkedExp && ['prepared', 'running', 'preempting'].includes(linkedExp.status)
          && Array.isArray(linkedExp.session_ids)
          && linkedExp.session_ids.some(sid => {
            const s = liveById.get(sid);
            return s && ['opening', 'running', 'submitted', 'waiting', 'queued'].includes(s.status);
          }),
        );
        if ((liveSess && ['opening', 'running', 'submitted', 'waiting', 'queued'].includes(liveSess.status)) || expHasLiveSess) {
          // Restore live persisted reservation back into in-memory active map so finish() can release it!
          this.active.set(rec.id, { ...rec, outcome: 'running' });
          summary.preserved_running++;
          continue;
        }
        if ((call && ['completed', 'failed', 'stopped', 'not_submitted', 'cancelled'].includes(call.status))
            || (linkedExp && ['completed', 'start_failed', 'cancelled_before_start', 'preempted'].includes(linkedExp.status))) {
          this.store.save(resourceReservationRecords, {
            ...rec,
            status: 'settled',
            outcome: call?.status || linkedExp?.status || 'settled',
            ended_at: nowMs,
            updated_at: nowIso,
          });
          summary.settled++;
          continue;
        }
        // In-process model leases that never received a completion before crash/restart:
        // preserve estimated cost in unknown_after_restart if external, settle internal aborted leases safely.
        const nextStatus = rec.resource === 'external' ? 'unknown_after_restart' : 'settled';
        this.store.save(resourceReservationRecords, {
          ...rec,
          status: nextStatus,
          outcome: nextStatus === 'unknown_after_restart' ? 'unknown' : 'interrupted_by_restart',
          ended_at: nowMs,
          updated_at: nowIso,
        });
        if (nextStatus === 'unknown_after_restart') summary.unknown_inflight++;
        else summary.settled++;
      }
    });
    return summary;
  }

  mandateReservedUsage(mandateId) {
    if (!mandateId) return { running: 0, reserved_tokens: 0, reserved_cost_usd: 0, unknown_inflight_cost_usd: 0 };
    let running = 0;
    let reservedTokens = 0;
    let reservedCost = 0;
    let unknownCost = 0;
    const seen = new Set();
    for (const item of this.active.values()) {
      if (item.mandate_id !== mandateId) continue;
      seen.add(item.id);
      running++;
      reservedTokens += item.reserved_tokens || 0;
      reservedCost += item.reserved_cost_usd || 0;
    }
    if (this.store) {
      for (const rec of this.store.list(resourceReservationRecords)) {
        if (!rec || rec.mandate_id !== mandateId || seen.has(rec.id)) continue;
        if (rec.status === 'running') {
          running++;
          reservedTokens += rec.reserved_tokens || 0;
          reservedCost += rec.reserved_cost_usd || 0;
        } else if (rec.status === 'unknown_inflight' || rec.status === 'unknown_after_restart') {
          unknownCost += rec.estimated_cost_usd || rec.reserved_cost_usd || 0;
        }
      }
    }
    return {
      running,
      reserved_tokens: reservedTokens,
      reserved_cost_usd: roundUsd(reservedCost),
      unknown_inflight_cost_usd: roundUsd(unknownCost),
    };
  }

  recordCurrentUsage(time = Date.now()) {
    const bucket = this.ensureBucket(time);
    const { from, until } = bucket;
    const pending = [...this.active.values()];
    let calls = bucket.calls;
    let measured = bucket.measured_tokens;
    let estimated = bucket.estimated_tokens;
    let activeMs = bucket.active_ms;
    for (const item of pending) {
      if (item.began_at >= from && item.began_at < until) {
        calls++;
        estimated += item.reserved_tokens || 0;
      }
      activeMs += Math.max(0, Math.min(time, until) - Math.max(from, item.began_at));
    }
    return {
      pending,
      calls,
      tokens: measured + estimated,
      measured_tokens: measured,
      estimated_tokens: estimated,
      active_ms: activeMs,
      resets_at: new Date(until).toISOString(),
      period_ms: this.periodMs,
    };
  }

  problemUsage(problemId, time = Date.now(), { excludePurposes = [] } = {}) {
    if (!problemId) {
      return { calls: 0, lifetime_calls: 0, running: 0, measured_tokens: 0, estimated_tokens: 0, reserved_tokens: 0, total_tokens: 0, measured_cost_usd: 0, estimated_cost_usd: 0, active_ms: 0 };
    }
    const id = String(problemId);
    const day = dayKeyOf(time);
    const excluded = excludePurposes.length ? new Set(excludePurposes) : null;
    let calls = 0;
    let lifetimeCalls = 0;
    let measured = 0;
    let estimated = 0;
    let reserved = 0;
    let measuredCost = 0;
    let estimatedCost = 0;
    let running = 0;
    let activeMs = 0;

    // Use today's persisted daily problem ledger (24h window) so historical totals NEVER permanently lock a problem!
    const persistedToday = this._readProblemLedger(id, day);
    if (persistedToday?.by_purpose) {
      for (const [purpose, stat] of Object.entries(persistedToday.by_purpose)) {
        if (excluded && purpose && excluded.has(purpose)) continue;
        calls += stat.calls || 0;
        measured += stat.measured_tokens || 0;
        estimated += stat.estimated_tokens || 0;
        measuredCost += stat.measured_cost_usd || 0;
        estimatedCost += stat.estimated_cost_usd || 0;
        activeMs += stat.active_ms || 0;
      }
    }
    const persistedLifetime = this._readProblemLedger(id, null);
    if (persistedLifetime?.by_purpose) {
      for (const [purpose, stat] of Object.entries(persistedLifetime.by_purpose)) {
        if (excluded && purpose && excluded.has(purpose)) continue;
        lifetimeCalls += stat.calls || 0;
      }
    }

    for (const item of this.active.values()) {
      if (item.problem_id !== id) continue;
      if (excluded && item.purpose && excluded.has(item.purpose)) continue;
      calls++;
      lifetimeCalls++;
      running++;
      reserved += item.reserved_tokens || 0;
      estimated += item.reserved_tokens || 0;
      estimatedCost += item.reserved_cost_usd || 0;
      activeMs += Math.max(0, time - (item.began_at || time));
    }
    return {
      problem_id: id,
      day,
      calls,
      lifetime_calls: Math.max(calls, lifetimeCalls),
      running,
      measured_tokens: measured,
      estimated_tokens: estimated,
      total_tokens: measured + estimated,
      reserved_tokens: reserved,
      measured_cost_usd: roundUsd(measuredCost),
      estimated_cost_usd: roundUsd(estimatedCost),
      active_ms: activeMs,
    };
  }

  autonomousBudgetSnapshot({ nowMs = Date.now(), settings = null } = {}) {
    const day = dayKeyOf(nowMs);
    const daily = this._readDailyLedger(day) || {
      day,
      autonomous_calls: 0,
      measured_tokens: 0,
      estimated_tokens: 0,
      measured_cost_usd: 0,
      estimated_cost_usd: 0,
      active_ms: 0,
      by_purpose: {},
    };
    const activeAutonomous = this.activeAutonomousLeases();
    // Deduplicate concurrent slot count by experiment_id so 1 experiment + its child session = 1 slot (not 2!)
    const distinctSlots = new Set();
    let reservedTokens = 0;
    let reservedCostUsd = 0;
    for (const item of activeAutonomous) {
      distinctSlots.add(item.experiment_id ? `exp:${item.experiment_id}` : item.id);
      reservedTokens += item.reserved_tokens || 0;
      reservedCostUsd += item.reserved_cost_usd || 0;
    }
    const runningSlotCount = distinctSlots.size;
    let unknownInflightCount = 0;
    let unknownInflightCostUsd = 0;
    let unknownInflightTokens = 0;
    if (this.store) {
      for (const rec of this.store.list(resourceReservationRecords)) {
        if (!rec) continue;
        if (rec.status === 'unknown_inflight' || rec.status === 'unknown_after_restart') {
          unknownInflightCount++;
          unknownInflightCostUsd += rec.estimated_cost_usd || rec.reserved_cost_usd || 0;
          unknownInflightTokens += rec.estimated_tokens || rec.reserved_tokens || 0;
        }
      }
    }
    const userCaps = {
      daily_call_limit: Number.isSafeInteger(settings?.daily_autonomous_call_limit) && settings.daily_autonomous_call_limit >= 1
        ? settings.daily_autonomous_call_limit : null,
      daily_token_limit: Number.isSafeInteger(settings?.daily_autonomous_token_limit) && settings.daily_autonomous_token_limit >= 1000
        ? settings.daily_autonomous_token_limit : null,
      daily_cost_usd_limit: Number.isFinite(Number(settings?.daily_autonomous_cost_usd)) && Number(settings.daily_autonomous_cost_usd) >= 0 && settings?.daily_autonomous_cost_usd !== null
        ? Number(settings.daily_autonomous_cost_usd) : null,
      max_concurrent_autonomous: Number.isSafeInteger(settings?.max_concurrent_autonomous) && settings.max_concurrent_autonomous >= 1
        ? settings.max_concurrent_autonomous : 3,
    };
    const callsToday = (daily.autonomous_calls || 0) + runningSlotCount;
    const measuredTokensToday = daily.measured_tokens || 0;
    const estimatedTokensToday = (daily.estimated_tokens || 0) + reservedTokens;
    const measuredCostToday = roundUsd(daily.measured_cost_usd || 0);
    const estimatedCostToday = roundUsd((daily.estimated_cost_usd || 0) + reservedCostUsd);
    return {
      day,
      autonomous_calls_today: callsToday,
      measured_tokens_today: measuredTokensToday,
      estimated_tokens_today: estimatedTokensToday,
      reserved_tokens_inflight: reservedTokens,
      reserved_cost_usd: roundUsd(reservedCostUsd),
      unknown_inflight_count: unknownInflightCount,
      unknown_inflight_tokens: unknownInflightTokens,
      measured_cost_usd_today: measuredCostToday,
      estimated_cost_usd_today: estimatedCostToday,
      unknown_inflight_cost_usd: roundUsd(unknownInflightCostUsd),
      running_autonomous: runningSlotCount,
      active_autonomous_reservations: runningSlotCount + unknownInflightCount,
      today: {
        day,
        calls: callsToday,
        measured_tokens: measuredTokensToday,
        estimated_tokens: estimatedTokensToday,
        measured_cost_usd: measuredCostToday,
        estimated_cost_usd: estimatedCostToday,
      },
      by_purpose: daily.by_purpose || {},
      user_caps: userCaps,
    };
  }

  checkAutonomousBudget({ settings = null, reserveTokens = 0, estimatedCostUsd = 0, nowMs = Date.now() } = {}) {
    const snap = this.autonomousBudgetSnapshot({ nowMs, settings });
    const caps = snap.user_caps;
    if (snap.running_autonomous >= caps.max_concurrent_autonomous) {
      return {
        allowed: false,
        code: 'autonomous_concurrency_full',
        reason: `后台自主任务并发已满（${snap.running_autonomous}/${caps.max_concurrent_autonomous}）`,
        snapshot: snap,
      };
    }
    if (caps.daily_call_limit != null && snap.autonomous_calls_today >= caps.daily_call_limit) {
      return {
        allowed: false,
        code: 'user_daily_call_cap',
        reason: `已达用户设定的每日自主调用上限（${snap.autonomous_calls_today}/${caps.daily_call_limit}）`,
        snapshot: snap,
      };
    }
    const projectedTokens = snap.measured_tokens_today + snap.estimated_tokens_today + snap.unknown_inflight_tokens + (Number(reserveTokens) || 0);
    if (caps.daily_token_limit != null && projectedTokens > caps.daily_token_limit) {
      return {
        allowed: false,
        code: 'user_daily_token_cap',
        reason: `预计消耗将超出用户设定的每日自主 Token 上限（${projectedTokens}/${caps.daily_token_limit}）`,
        snapshot: snap,
      };
    }
    const projectedCost = snap.measured_cost_usd_today + snap.estimated_cost_usd_today + snap.unknown_inflight_cost_usd + (Number(estimatedCostUsd) || 0);
    if (caps.daily_cost_usd_limit != null && projectedCost > caps.daily_cost_usd_limit) {
      return {
        allowed: false,
        code: 'user_daily_cost_cap',
        reason: `预计费用将超出用户设定的每日自主费用上限（$${projectedCost.toFixed(4)}/$${caps.daily_cost_usd_limit}）`,
        snapshot: snap,
      };
    }
    return { allowed: true, snapshot: snap };
  }

  activeAutonomousLeases() {
    const out = [];
    for (const item of this.active.values()) {
      if (item.priority === 'autonomous') out.push(item);
    }
    return out;
  }

  acquire(kind, _source, {
    id = randomUUID(),
    reserve_tokens = 0,
    reserved_cost_usd = undefined,
    estimated_cost_usd = undefined,
    problem_id = null,
    goal_id = null,
    mandate_id = null,
    experiment_id = null,
    purpose = null,
    priority = 'foreground', // foreground | commitment | autonomous
    engine_id = null,
    tank_id = null,
    call_id = null,
    session_id = null,
  } = {}) {
    if (!['models', 'external', 'message'].includes(kind)) throw new Error('Unknown host resource');
    if (!Number.isSafeInteger(reserve_tokens) || reserve_tokens < 0) throw new Error('Invalid token reservation');
    const cleanPriority = ['foreground', 'commitment', 'autonomous'].includes(priority) ? priority : 'foreground';
    const leaseId = keyOf(kind, id);
    if (this.active.has(leaseId)) reject('usage_id_conflict', 'This call already has a resource reservation', 409);
    const time = Date.now();
    const rawCost = reserved_cost_usd !== undefined ? reserved_cost_usd : estimated_cost_usd;
    const cleanReservedCost = Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0
      ? roundUsd(rawCost) : 0;
    const record = {
      id: leaseId,
      resource: kind,
      charge_account: 'host',
      priority: cleanPriority,
      ...(problem_id ? { problem_id: String(problem_id) } : {}),
      ...(goal_id ? { goal_id: String(goal_id) } : {}),
      ...(mandate_id ? { mandate_id: String(mandate_id) } : {}),
      ...(experiment_id ? { experiment_id: String(experiment_id) } : {}),
      ...(purpose ? { purpose: String(purpose) } : {}),
      ...(engine_id ? { engine_id: String(engine_id) } : {}),
      ...(tank_id ? { tank_id: String(tank_id) } : {}),
      ...(call_id ? { call_id: String(call_id) } : {}),
      ...(session_id ? { session_id: String(session_id) } : {}),
      began_at: time,
      ended_at: null,
      reserved_tokens: reserve_tokens,
      reserved_cost_usd: cleanReservedCost,
      tokens: null,
      estimated_tokens: null,
      measured_cost_usd: null,
      estimated_cost_usd: null,
      outcome: 'running',
    };
    this.active.set(leaseId, record);
    this._persistReservation(record);
    if (cleanPriority === 'foreground' && this.onForegroundAcquire) {
      try {
        this.onForegroundAcquire({ kind, engine_id, tank_id, lease: record });
      } catch {}
    }
    return { id: record.id, finish: result => this.finish(record.id, result) };
  }

  finish(id, result = {}) {
    let resolvedId = id;
    let lease = this.active.get(resolvedId);
    if (!lease && typeof id === 'string') {
      for (const k of ['external', 'models', 'message']) {
        const candidate = keyOf(k, id);
        if (this.active.has(candidate)) {
          resolvedId = candidate;
          lease = this.active.get(candidate);
          break;
        }
      }
    }
    if (!lease && this.store && resolvedId) {
      const persisted = this.store.get(resourceReservationRecords, resolvedId)
        || this.store.get(resourceReservationRecords, keyOf('external', resolvedId))
        || this.store.get(resourceReservationRecords, keyOf('models', resolvedId));
      if (persisted && persisted.status === 'running') {
        resolvedId = persisted.id;
        lease = persisted;
      }
    }
    if (!lease) return null;
    this.active.delete(resolvedId);
    const now = Date.now();
    const tokens = Number.isSafeInteger(result.tokens) && result.tokens >= 0 ? result.tokens : null;
    const estimatedTokens = tokens == null && Number.isSafeInteger(result.estimated_tokens) && result.estimated_tokens >= 0
      ? result.estimated_tokens
      : (tokens == null && result.outcome === 'unknown' ? (lease.reserved_tokens || 0) : null);
    const rawMeasuredCost = result.cost_usd !== undefined ? result.cost_usd : result.measuredCostUsd;
    const measuredCost = rawMeasuredCost != null && Number.isFinite(Number(rawMeasuredCost)) && Number(rawMeasuredCost) >= 0
      ? roundUsd(rawMeasuredCost)
      : null;
    const estimatedCost = measuredCost == null && Number.isFinite(Number(result.estimated_cost_usd)) && Number(result.estimated_cost_usd) >= 0
      ? roundUsd(result.estimated_cost_usd)
      : (measuredCost == null && result.outcome === 'unknown' ? (lease.reserved_cost_usd || 0) : null);
    const settled = {
      ...lease,
      ended_at: now,
      tokens,
      estimated_tokens: estimatedTokens,
      measured_cost_usd: measuredCost,
      estimated_cost_usd: estimatedCost,
      reserved_tokens: 0,
      outcome: result.outcome || 'complete',
    };

    const bucket = this.ensureBucket(now);
    if (settled.began_at >= bucket.from && settled.began_at < bucket.until) {
      bucket.calls++;
      if (tokens != null) bucket.measured_tokens += tokens;
      else if (estimatedTokens != null) bucket.estimated_tokens += estimatedTokens;
    }
    const periodActiveMs = Math.max(0, Math.min(now, bucket.until) - Math.max(bucket.from, settled.began_at));
    bucket.active_ms += periodActiveMs;

    if (settled.problem_id) {
      let byPurpose = this.problemStats.get(settled.problem_id);
      if (!byPurpose) {
        byPurpose = new Map();
        this.problemStats.set(settled.problem_id, byPurpose);
        if (this.problemStats.size > MAX_TRACKED_PROBLEMS) {
          const oldest = this.problemStats.keys().next().value;
          if (oldest) this.problemStats.delete(oldest);
        }
      }
      const purposeKey = settled.purpose || '';
      const stat = byPurpose.get(purposeKey) || emptyPurposeStat();
      stat.calls++;
      if (tokens != null) stat.measured_tokens += tokens;
      else if (estimatedTokens != null) stat.estimated_tokens += estimatedTokens;
      if (measuredCost != null) stat.measured_cost_usd = roundUsd(stat.measured_cost_usd + measuredCost);
      else if (estimatedCost != null) stat.estimated_cost_usd = roundUsd(stat.estimated_cost_usd + estimatedCost);
      stat.active_ms += Math.max(0, now - (settled.began_at || now));
      byPurpose.set(purposeKey, stat);
    }

    this._persistSettlement(settled);
    return settled;
  }

  snapshot() {
    const { pending, ...totals } = this.recordCurrentUsage();
    return {
      ...totals,
      running_models: pending.filter(item => item.resource === 'models').length,
      running_external: pending.filter(item => item.resource === 'external').length,
      running_autonomous: pending.filter(item => item.priority === 'autonomous').length,
    };
  }
}
