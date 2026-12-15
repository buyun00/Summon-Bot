import { randomUUID } from 'node:crypto';
import { keyOf, reject } from './contract.mjs';

export const defaultPeriodMs = 3600000;
const MAX_TRACKED_PROBLEMS = 512;

export class HostResources {
  constructor({ period_ms = defaultPeriodMs, onForegroundAcquire = null } = {}) {
    this.periodMs = Number.isSafeInteger(period_ms) && period_ms >= 1000 ? period_ms : defaultPeriodMs;
    this.onForegroundAcquire = typeof onForegroundAcquire === 'function' ? onForegroundAcquire : null;
    this.active = new Map();
    this.bucket = this.emptyBucket(Date.now());
    this.problemStats = new Map();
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
    if (!problemId) return { calls: 0, running: 0, measured_tokens: 0, estimated_tokens: 0, reserved_tokens: 0, total_tokens: 0, active_ms: 0 };
    const id = String(problemId);
    const excluded = excludePurposes.length ? new Set(excludePurposes) : null;
    let calls = 0;
    let measured = 0;
    let estimated = 0;
    let reserved = 0;
    let running = 0;
    let activeMs = 0;

    const settledByPurpose = this.problemStats.get(id);
    if (settledByPurpose) {
      for (const [purpose, stat] of settledByPurpose.entries()) {
        if (excluded && purpose && excluded.has(purpose)) continue;
        calls += stat.calls;
        measured += stat.measured_tokens;
        estimated += stat.estimated_tokens;
        activeMs += stat.active_ms;
      }
    }
    for (const item of this.active.values()) {
      if (item.problem_id !== id) continue;
      if (excluded && item.purpose && excluded.has(item.purpose)) continue;
      calls++;
      running++;
      reserved += item.reserved_tokens || 0;
      estimated += item.reserved_tokens || 0;
      activeMs += Math.max(0, time - (item.began_at || time));
    }
    return {
      problem_id: id,
      calls,
      running,
      measured_tokens: measured,
      estimated_tokens: estimated,
      total_tokens: measured + estimated,
      reserved_tokens: reserved,
      active_ms: activeMs,
    };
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
    problem_id = null,
    goal_id = null,
    mandate_id = null,
    purpose = null,
    priority = 'foreground', // foreground | commitment | autonomous
    engine_id = null,
    tank_id = null,
  } = {}) {
    if (!['models', 'external', 'message'].includes(kind)) throw new Error('Unknown host resource');
    if (!Number.isSafeInteger(reserve_tokens) || reserve_tokens < 0) throw new Error('Invalid token reservation');
    const cleanPriority = ['foreground', 'commitment', 'autonomous'].includes(priority) ? priority : 'foreground';
    const leaseId = keyOf(kind, id);
    if (this.active.has(leaseId)) reject('usage_id_conflict', 'This call already has a resource reservation', 409);
    const time = Date.now();
    const record = {
      id: leaseId,
      resource: kind,
      charge_account: 'host',
      priority: cleanPriority,
      ...(problem_id ? { problem_id: String(problem_id) } : {}),
      ...(goal_id ? { goal_id: String(goal_id) } : {}),
      ...(mandate_id ? { mandate_id: String(mandate_id) } : {}),
      ...(purpose ? { purpose: String(purpose) } : {}),
      ...(engine_id ? { engine_id: String(engine_id) } : {}),
      ...(tank_id ? { tank_id: String(tank_id) } : {}),
      began_at: time,
      ended_at: null,
      reserved_tokens: reserve_tokens,
      tokens: null,
      estimated_tokens: null,
      outcome: 'running',
    };
    this.active.set(leaseId, record);
    if (cleanPriority === 'foreground' && this.onForegroundAcquire) {
      try {
        this.onForegroundAcquire({ kind, engine_id, tank_id, lease: record });
      } catch {}
    }
    return { id: record.id, finish: result => this.finish(record.id, result) };
  }

  finish(id, result = {}) {
    const lease = this.active.get(id);
    if (!lease) return null;
    this.active.delete(id);
    const now = Date.now();
    const tokens = Number.isSafeInteger(result.tokens) && result.tokens >= 0 ? result.tokens : null;
    const estimatedTokens = tokens == null && Number.isSafeInteger(result.estimated_tokens) && result.estimated_tokens >= 0
      ? result.estimated_tokens
      : (tokens == null && result.outcome === 'unknown' ? (lease.reserved_tokens || 0) : null);
    const settled = {
      ...lease,
      ended_at: now,
      tokens,
      estimated_tokens: estimatedTokens,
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
      const stat = byPurpose.get(purposeKey) || { calls: 0, measured_tokens: 0, estimated_tokens: 0, active_ms: 0 };
      stat.calls++;
      if (tokens != null) stat.measured_tokens += tokens;
      else if (estimatedTokens != null) stat.estimated_tokens += estimatedTokens;
      stat.active_ms += Math.max(0, now - (settled.began_at || now));
      byPurpose.set(purposeKey, stat);
    }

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
