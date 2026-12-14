import { randomUUID } from 'node:crypto';
import { keyOf, reject } from './contract.mjs';

export const defaultPeriodMs = 3600000;

export class HostResources {
  constructor(store, { period_ms = defaultPeriodMs, onForegroundAcquire = null } = {}) {
    this.store = store;
    this.periodMs = Number.isSafeInteger(period_ms) && period_ms >= 1000 ? period_ms : defaultPeriodMs;
    this.onForegroundAcquire = typeof onForegroundAcquire === 'function' ? onForegroundAcquire : null;
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS platform_usage_end ON records (json_extract(data,'$.ended_at')) WHERE kind='platform-usage';
      CREATE INDEX IF NOT EXISTS platform_usage_problem ON records (json_extract(data,'$.problem_id')) WHERE kind='platform-usage';
    `);
    this.currentUsage = this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_usage_end
      WHERE kind='platform-usage' AND json_extract(data,'$.ended_at') IS NULL
      UNION ALL
      SELECT data FROM records INDEXED BY platform_usage_end
      WHERE kind='platform-usage' AND json_extract(data,'$.ended_at')>=?`);
    this.byProblemStmt = this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_usage_problem
      WHERE kind='platform-usage' AND json_extract(data,'$.problem_id')=?`);
  }

  setForegroundHook(fn) {
    this.onForegroundAcquire = typeof fn === 'function' ? fn : null;
  }

  bounds(time = Date.now()) {
    const number = Math.floor(time / this.periodMs);
    return { from: number * this.periodMs, until: (number + 1) * this.periodMs };
  }

  recordCurrentUsage(time = Date.now()) {
    const { from, until } = this.bounds(time);
    const all = this.currentUsage.all(from).map(row => JSON.parse(row.data));
    const pending = all.filter(item => item.ended_at == null);
    const period = all.filter(item => item.began_at >= from && item.began_at < until);
    return {
      pending,
      calls: period.length,
      tokens: period.reduce((total, item) => total + (item.tokens ?? item.estimated_tokens ?? item.reserved_tokens ?? 0), 0),
      measured_tokens: period.reduce((total, item) => total + (item.tokens ?? 0), 0),
      estimated_tokens: period.reduce((total, item) => total + (item.tokens == null ? (item.estimated_tokens ?? item.reserved_tokens ?? 0) : 0), 0),
      active_ms: all.reduce((total, item) => total + Math.max(0, Math.min(time, item.ended_at ?? time) - Math.max(from, item.began_at)), 0),
      resets_at: new Date(until).toISOString(),
      period_ms: this.periodMs,
    };
  }

  problemUsage(problemId, time = Date.now(), { excludePurposes = [] } = {}) {
    if (!problemId) return { calls: 0, running: 0, measured_tokens: 0, estimated_tokens: 0, reserved_tokens: 0, total_tokens: 0, active_ms: 0 };
    const excluded = excludePurposes.length ? new Set(excludePurposes) : null;
    const rows = this.byProblemStmt.all(String(problemId))
      .map(r => JSON.parse(r.data))
      .filter(item => !excluded || !excluded.has(item.purpose));
    let measured = 0;
    let estimated = 0;
    let reserved = 0;
    let running = 0;
    let activeMs = 0;
    for (const item of rows) {
      if (item.ended_at == null) {
        running++;
        reserved += item.reserved_tokens || 0;
      }
      if (Number.isSafeInteger(item.tokens)) measured += item.tokens;
      else if (Number.isSafeInteger(item.estimated_tokens)) estimated += item.estimated_tokens;
      else if (item.ended_at == null) estimated += item.reserved_tokens || 0;
      activeMs += Math.max(0, Math.min(time, item.ended_at ?? time) - (item.began_at || time));
    }
    return {
      problem_id: String(problemId),
      calls: rows.length,
      running,
      measured_tokens: measured,
      estimated_tokens: estimated,
      total_tokens: measured + estimated,
      reserved_tokens: reserved,
      active_ms: activeMs,
    };
  }

  activeAutonomousLeases() {
    const rows = this.store.db.prepare(
      `SELECT data FROM records INDEXED BY platform_usage_end WHERE kind='platform-usage' AND json_extract(data,'$.ended_at') IS NULL`
    ).all().map(r => JSON.parse(r.data));
    return rows.filter(item => item.priority === 'autonomous');
  }

  acquire(kind, source, {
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
    const res = this.store.transaction(() => {
      const leaseId = keyOf(kind, id);
      if (this.store.get('platform-usage', leaseId)) reject('usage_id_conflict', 'This call already has a resource reservation', 409);
      const time = Date.now();
      const record = this.store.save('platform-usage', {
        id: leaseId,
        resource: kind,
        charge_account: 'host',
        source,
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
      });
      return { id: record.id, record, finish: result => this.finish(record.id, result) };
    });
    if (cleanPriority === 'foreground' && this.onForegroundAcquire) {
      try {
        this.onForegroundAcquire({ kind, engine_id, tank_id, lease: res.record });
      } catch {}
    }
    return { id: res.id, finish: res.finish };
  }

  finish(id, result = {}) {
    return this.store.transaction(() => {
      const lease = this.store.get('platform-usage', id);
      if (!lease || lease.ended_at != null) return lease;
      const tokens = Number.isSafeInteger(result.tokens) && result.tokens >= 0 ? result.tokens : null;
      const estimatedTokens = tokens == null && Number.isSafeInteger(result.estimated_tokens) && result.estimated_tokens >= 0
        ? result.estimated_tokens
        : (tokens == null && result.outcome === 'unknown' ? (lease.reserved_tokens || 0) : null);
      return this.store.save('platform-usage', {
        id,
        ended_at: Date.now(),
        tokens,
        estimated_tokens: estimatedTokens,
        reserved_tokens: 0, // Release unused reservation on settlement
        outcome: result.outcome || 'complete',
      });
    });
  }

  recoverModels() {
    const rows = this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_usage_end WHERE kind='platform-usage' AND json_extract(data,'$.ended_at') IS NULL`).all();
    for (const row of rows) {
      const item = JSON.parse(row.data);
      if (item.resource !== 'external' && item.ended_at == null) this.finish(item.id, { outcome: 'unknown' });
    }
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
