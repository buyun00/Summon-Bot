import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const nonNegNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const cleanText = (value, maxLen = 2000) => typeof value === 'string' && value ? value.slice(0, maxLen) : null;

export const USAGE_PRICING = {
  currency: 'USD',
  checkedAt: '2026-11-03',
  source: 'https://api-docs.deepseek.com/quick_start/pricing/',
  note: '按官方低峰至高峰单价给出参考区间，实际扣费以供应商账单为准。',
  models: {
    'deepseek-flash': { cacheHit: [0.003, 0.006], cacheMiss: [0.15, 0.3], output: [0.6, 1.2] },
    'deepseek-v4-pro': { cacheHit: [0.022, 0.044], cacheMiss: [0.66, 1.32], output: [1.98, 3.96] },
  },
};

// Missing usage is unknown, including a disconnected request that may be billed.
export function reportedUsage(source) {
  const inputTokens = count(source?.prompt_tokens), outputTokens = count(source?.completion_tokens);
  const rawHit = source?.prompt_cache_hit_tokens ?? source?.prompt_tokens_details?.cached_tokens;
  const rawMiss = source?.prompt_cache_miss_tokens;
  const hitProvided = rawHit !== undefined && rawHit !== null;
  const missProvided = rawMiss !== undefined && rawMiss !== null;
  let cacheHitTokens = count(rawHit);
  let cacheMissTokens = count(rawMiss);
  if (hitProvided && cacheHitTokens === null || missProvided && cacheMissTokens === null) {
    cacheHitTokens = cacheMissTokens = null;
  } else if (inputTokens !== null) {
    if (cacheHitTokens !== null && cacheMissTokens !== null) {
      if (cacheHitTokens + cacheMissTokens !== inputTokens) cacheHitTokens = cacheMissTokens = null;
    } else if (cacheHitTokens !== null) {
      if (cacheHitTokens <= inputTokens) cacheMissTokens = inputTokens - cacheHitTokens;
      else cacheHitTokens = null;
    } else if (cacheMissTokens !== null) {
      if (cacheMissTokens <= inputTokens) cacheHitTokens = inputTokens - cacheMissTokens;
      else cacheMissTokens = null;
    }
  }
  return {
    usageReported: inputTokens !== null && outputTokens !== null,
    inputTokens,
    outputTokens,
    totalTokens: count(source?.total_tokens) ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null),
    cacheHitTokens,
    cacheMissTokens,
    reasoningTokens: count(source?.completion_tokens_details?.reasoning_tokens),
  };
}

export function referenceCost(usage, model, official) {
  const rates = official && USAGE_PRICING.models[model];
  if (!rates || !usage.usageReported || usage.cacheHitTokens === null || usage.cacheMissTokens === null) return null;
  const price = index => (usage.cacheHitTokens * rates.cacheHit[index] + usage.cacheMissTokens * rates.cacheMiss[index] + usage.outputTokens * rates.output[index]) / 1e6;
  return { min: price(0), max: price(1), currency: 'USD', pricingDate: USAGE_PRICING.checkedAt };
}

/** Billing survives conversation cleanup and deletion of a temporary Bot. */
export class UsageLedger {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS model_usage (
        id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        purpose TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL,
        room_id TEXT,
        usage_reported INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER,
        cache_hit_tokens INTEGER,
        cache_miss_tokens INTEGER,
        reasoning_tokens INTEGER,
        cost_min REAL,
        cost_max REAL,
        latency_ms INTEGER,
        finish_reason TEXT,
        message_count INTEGER,
        tool_count INTEGER,
        system_chars INTEGER,
        tool_def_chars INTEGER,
        historical INTEGER NOT NULL DEFAULT 0,
        session_id TEXT,
        run_id TEXT,
        response_id TEXT,
        connection_id TEXT,
        http_status INTEGER,
        sent_model TEXT,
        response_model TEXT,
        usage_source TEXT,
        requested_effort TEXT,
        policy_effort TEXT,
        user_requested_effort TEXT,
        sent_effort TEXT,
        sent_effort_source TEXT,
        reasoning_status TEXT,
        turn_kind TEXT,
        prune_stage INTEGER,
        requested_speed TEXT,
        sent_speed TEXT,
        reported_speed TEXT,
        speed_reason TEXT,
        error TEXT,
        PRIMARY KEY (bot_id, id)
      );
      CREATE INDEX IF NOT EXISTS model_usage_started ON model_usage(started_at);
      CREATE INDEX IF NOT EXISTS model_usage_room ON model_usage(room_id, started_at);
      CREATE TABLE IF NOT EXISTS usage_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS provider_usage(id TEXT PRIMARY KEY,day TEXT NOT NULL,data TEXT NOT NULL);`);
      const existingCols = new Set(this.db.prepare('PRAGMA table_info(model_usage)').all().map(c => c.name));
      for (const [col, def] of [
        ['connection_id', 'TEXT'], ['http_status', 'INTEGER'], ['sent_model', 'TEXT'], ['response_model', 'TEXT'], ['usage_source', 'TEXT'],
        ['requested_effort', 'TEXT'], ['policy_effort', 'TEXT'], ['user_requested_effort', 'TEXT'],
        ['sent_effort', 'TEXT'], ['sent_effort_source', 'TEXT'], ['reasoning_status', 'TEXT'], ['turn_kind', 'TEXT'], ['prune_stage', 'INTEGER'],
        ['requested_speed', 'TEXT'], ['sent_speed', 'TEXT'], ['reported_speed', 'TEXT'], ['speed_reason', 'TEXT'],
      ]) {
        if (!existingCols.has(col)) this.db.exec(`ALTER TABLE model_usage ADD COLUMN ${col} ${def}`);
      }
      this.db.prepare("INSERT OR IGNORE INTO usage_meta VALUES('collectionStartedAt',?)").run(new Date().toISOString());
      this.upsertStmt = this.db.prepare(`INSERT INTO model_usage(
        id, bot_id, started_at, purpose, model, status, room_id,
        usage_reported, input_tokens, output_tokens, total_tokens,
        cache_hit_tokens, cache_miss_tokens, reasoning_tokens,
        cost_min, cost_max, latency_ms, finish_reason,
        message_count, tool_count, system_chars, tool_def_chars,
        historical, session_id, run_id, response_id,
        connection_id, http_status, sent_model, response_model, usage_source,
        requested_effort, policy_effort, user_requested_effort, sent_effort, sent_effort_source,
        reasoning_status, turn_kind, prune_stage, requested_speed, sent_speed, reported_speed, speed_reason, error
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(bot_id, id) DO UPDATE SET
        model=excluded.model,
        status=excluded.status,
        room_id=COALESCE(excluded.room_id, model_usage.room_id),
        usage_reported=excluded.usage_reported,
        input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens,
        total_tokens=excluded.total_tokens,
        cache_hit_tokens=excluded.cache_hit_tokens,
        cache_miss_tokens=excluded.cache_miss_tokens,
        reasoning_tokens=excluded.reasoning_tokens,
        cost_min=excluded.cost_min,
        cost_max=excluded.cost_max,
        latency_ms=excluded.latency_ms,
        finish_reason=excluded.finish_reason,
        message_count=excluded.message_count,
        tool_count=excluded.tool_count,
        system_chars=excluded.system_chars,
        tool_def_chars=excluded.tool_def_chars,
        historical=excluded.historical,
        session_id=COALESCE(excluded.session_id, model_usage.session_id),
        run_id=COALESCE(excluded.run_id, model_usage.run_id),
        response_id=COALESCE(excluded.response_id, model_usage.response_id),
        connection_id=COALESCE(excluded.connection_id, model_usage.connection_id),
        http_status=COALESCE(excluded.http_status, model_usage.http_status),
        sent_model=COALESCE(excluded.sent_model, model_usage.sent_model),
        response_model=COALESCE(excluded.response_model, model_usage.response_model),
        usage_source=COALESCE(excluded.usage_source, model_usage.usage_source),
        requested_effort=COALESCE(excluded.requested_effort, model_usage.requested_effort),
        policy_effort=COALESCE(excluded.policy_effort, model_usage.policy_effort),
        user_requested_effort=COALESCE(excluded.user_requested_effort, model_usage.user_requested_effort),
        sent_effort=COALESCE(excluded.sent_effort, model_usage.sent_effort),
        sent_effort_source=COALESCE(excluded.sent_effort_source, model_usage.sent_effort_source),
        reasoning_status=COALESCE(excluded.reasoning_status, model_usage.reasoning_status),
        turn_kind=COALESCE(excluded.turn_kind, model_usage.turn_kind),
        prune_stage=COALESCE(excluded.prune_stage, model_usage.prune_stage),
        requested_speed=COALESCE(excluded.requested_speed, model_usage.requested_speed),
        sent_speed=COALESCE(excluded.sent_speed, model_usage.sent_speed),
        reported_speed=COALESCE(excluded.reported_speed, model_usage.reported_speed),
        speed_reason=COALESCE(excluded.speed_reason, model_usage.speed_reason),
        error=excluded.error`);
    } catch (error) { this.db.close(); throw error; }
  }

  save(record) {
    const latency = nonNegNumber(record.latencyMs);
    this.upsertStmt.run(
      record.id,
      record.botId,
      record.startedAt,
      record.purpose || 'other',
      record.model || 'unknown',
      record.status,
      record.roomId || null,
      record.usageReported === true ? 1 : 0,
      count(record.inputTokens),
      count(record.outputTokens),
      count(record.totalTokens),
      count(record.cacheHitTokens),
      count(record.cacheMissTokens),
      count(record.reasoningTokens),
      nonNegNumber(record.cost?.min),
      nonNegNumber(record.cost?.max),
      latency === null ? null : Math.round(latency),
      cleanText(record.finishReason, 120),
      count(record.messageCount),
      count(record.toolCount),
      count(record.systemChars),
      count(record.toolDefinitionChars),
      record.historical === true ? 1 : 0,
      cleanText(record.sessionId, 240),
      cleanText(record.runId, 240),
      cleanText(record.responseId, 240),
      cleanText(record.connectionId, 160),
      count(record.httpStatus),
      cleanText(record.sentModel, 200),
      cleanText(record.responseModel, 200),
      cleanText(record.usageSource, 80),
      cleanText(record.requestedEffort ?? record.thinkingLevel, 64),
      cleanText(record.policyEffort, 64),
      cleanText(record.userRequestedEffort, 64),
      cleanText(record.sentReasoningEffort, 64),
      cleanText(record.sentReasoningEffortSource, 80),
      cleanText(record.reasoningStatus, 64),
      cleanText(record.turnKind, 32),
      count(record.pruneStage),
      cleanText(record.requestedSpeed, 64),
      cleanText(record.sentSpeed, 64),
      cleanText(record.reportedSpeed, 64),
      cleanText(record.speedReason, 320),
      cleanText(record.error, 2000),
    );
  }

  recoverBot(botId) {
    this.db.prepare("UPDATE model_usage SET status='unknown', error=? WHERE bot_id=? AND status='pending'")
      .run('进程停止前未收到完整回执，实际扣费未知', botId);
  }

  recoverAllPending() {
    const res = this.db.prepare("UPDATE model_usage SET status='unknown', error=? WHERE status='pending'")
      .run('进程重启前未收到完整回执，实际扣费未知');
    return res?.changes || 0;
  }

  coverage(range) {
    const startedAt = this.db.prepare("SELECT value FROM usage_meta WHERE key='collectionStartedAt'").get().value;
    return { collectionStartedAt: startedAt, includesUntrackedHistory: !range.from || range.from < startedAt };
  }

  saveProviderReport(report) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(report.day) || !Number.isSafeInteger(report.calls) || report.calls < 0 || !Number.isSafeInteger(report.totalTokens) || report.totalTokens < 0 || !Number.isFinite(report.amount) || report.amount < 0) throw new Error('Invalid provider usage report');
    this.db.prepare('INSERT INTO provider_usage VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET day=excluded.day,data=excluded.data').run(report.id, report.day, JSON.stringify(report));
  }

  providerReports(range) {
    const day = at => new Date(Date.parse(at) + 8 * 3600000).toISOString().slice(0, 10);
    const from = range.from ? day(range.from) : '', to = day(new Date(Date.parse(range.to) - 1).toISOString());
    return this.db.prepare('SELECT data FROM provider_usage WHERE day>=? AND day<=? ORDER BY day').all(from, to).map(row => JSON.parse(row.data));
  }

  snapshot(read) {
    this.db.exec('BEGIN');
    try { const result = read(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  reclaimFreePages(maxPages = 256) {
    if (this.closed) return;
    const pages = Math.max(1, Math.min(4096, Math.floor(Number(maxPages) || 256)));
    try { this.db.exec(`PRAGMA incremental_vacuum(${pages})`); } catch {}
  }

  close() { if (!this.closed) { this.db.close(); this.closed = true; } }
}

export function usageRange(period = 'today', at = Date.now()) {
  if (!['today', 'yesterday', '7d', 'all'].includes(period)) throw Object.assign(new Error('无效的用量时间范围'), { status: 400 });
  const day = 86400000, midnight = Math.floor((at + 8 * 3600000) / day) * day - 8 * 3600000;
  return {
    period,
    timezone: 'Asia/Shanghai',
    from: period === 'all' ? '' : new Date(midnight - (period === 'yesterday' ? day : period === '7d' ? 6 * day : 0)).toISOString(),
    to: new Date(period === 'yesterday' ? midnight : at).toISOString(),
  };
}

export function emptyUsageTotals() {
  return {
    calls: 0, succeeded: 0, failed: 0, cancelled: 0, pending: 0, unknown: 0, reportedCalls: 0, unreportedCalls: 0,
    inputTokens: 0, inputReportedCalls: 0, outputTokens: 0, totalTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, cacheKnownInputTokens: 0,
    reasoningTokens: 0, reasoningReportedCalls: 0, pricedCalls: 0, costMin: 0, costMax: 0, latencyMs: 0, timedCalls: 0, historicalCalls: 0,
  };
}

export function finishUsageTotals(totals) {
  return {
    ...totals,
    cacheHitRate: totals.cacheKnownInputTokens > 0 ? totals.cacheHitTokens / totals.cacheKnownInputTokens : null,
    cacheCoverage: totals.inputTokens > 0 ? totals.cacheKnownInputTokens / totals.inputTokens : null,
    averageInputTokens: totals.inputReportedCalls ? totals.inputTokens / totals.inputReportedCalls : null,
    averageLatencyMs: totals.timedCalls ? totals.latencyMs / totals.timedCalls : null,
  };
}

const VALID_REPORTED_SQL = 'usage_reported=1 AND input_tokens IS NOT NULL AND input_tokens>=0 AND output_tokens IS NOT NULL AND output_tokens>=0';
const VALID_CACHE_SQL = `${VALID_REPORTED_SQL} AND cache_hit_tokens IS NOT NULL AND cache_miss_tokens IS NOT NULL AND cache_hit_tokens>=0 AND cache_miss_tokens>=0 AND cache_hit_tokens<=input_tokens AND (input_tokens - cache_hit_tokens)=cache_miss_tokens`;
const VALID_COST_SQL = 'cost_min IS NOT NULL AND cost_max IS NOT NULL AND cost_min>=0 AND cost_max>=0';

const AGGREGATE_COLUMNS = `
  COUNT(*) AS calls,
  COALESCE(SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
  COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END), 0) AS cancelled,
  COALESCE(SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END), 0) AS pending,
  COALESCE(SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END), 0) AS unknown,
  COALESCE(SUM(CASE WHEN ${VALID_REPORTED_SQL} THEN 1 ELSE 0 END), 0) AS reportedCalls,
  COALESCE(SUM(CASE WHEN NOT (${VALID_REPORTED_SQL}) THEN 1 ELSE 0 END), 0) AS unreportedCalls,
  COALESCE(SUM(CASE WHEN input_tokens IS NOT NULL AND input_tokens>=0 THEN input_tokens ELSE 0 END), 0) AS inputTokens,
  COALESCE(SUM(CASE WHEN input_tokens IS NOT NULL AND input_tokens>=0 THEN 1 ELSE 0 END), 0) AS inputReportedCalls,
  COALESCE(SUM(CASE WHEN output_tokens IS NOT NULL AND output_tokens>=0 THEN output_tokens ELSE 0 END), 0) AS outputTokens,
  COALESCE(SUM(CASE WHEN total_tokens IS NOT NULL AND total_tokens>=0 THEN total_tokens ELSE 0 END), 0) AS totalTokens,
  COALESCE(SUM(CASE WHEN ${VALID_CACHE_SQL} THEN cache_hit_tokens ELSE 0 END), 0) AS cacheHitTokens,
  COALESCE(SUM(CASE WHEN ${VALID_CACHE_SQL} THEN cache_miss_tokens ELSE 0 END), 0) AS cacheMissTokens,
  COALESCE(SUM(CASE WHEN ${VALID_CACHE_SQL} THEN input_tokens ELSE 0 END), 0) AS cacheKnownInputTokens,
  COALESCE(SUM(CASE WHEN reasoning_tokens IS NOT NULL AND reasoning_tokens>=0 THEN reasoning_tokens ELSE 0 END), 0) AS reasoningTokens,
  COALESCE(SUM(CASE WHEN reasoning_tokens IS NOT NULL AND reasoning_tokens>=0 THEN 1 ELSE 0 END), 0) AS reasoningReportedCalls,
  COALESCE(SUM(CASE WHEN ${VALID_COST_SQL} THEN 1 ELSE 0 END), 0) AS pricedCalls,
  COALESCE(SUM(CASE WHEN ${VALID_COST_SQL} THEN cost_min ELSE 0.0 END), 0.0) AS costMin,
  COALESCE(SUM(CASE WHEN ${VALID_COST_SQL} THEN cost_max ELSE 0.0 END), 0.0) AS costMax,
  COALESCE(SUM(CASE WHEN latency_ms IS NOT NULL AND latency_ms>=0 THEN latency_ms ELSE 0 END), 0) AS latencyMs,
  COALESCE(SUM(CASE WHEN latency_ms IS NOT NULL AND latency_ms>=0 THEN 1 ELSE 0 END), 0) AS timedCalls,
  COALESCE(SUM(CASE WHEN historical=1 THEN 1 ELSE 0 END), 0) AS historicalCalls
`;

function rowToTotals(row) {
  if (!row || !row.calls) return finishUsageTotals(emptyUsageTotals());
  return finishUsageTotals({
    calls: Number(row.calls || 0),
    succeeded: Number(row.succeeded || 0),
    failed: Number(row.failed || 0),
    cancelled: Number(row.cancelled || 0),
    pending: Number(row.pending || 0),
    unknown: Number(row.unknown || 0),
    reportedCalls: Number(row.reportedCalls || 0),
    unreportedCalls: Number(row.unreportedCalls || 0),
    inputTokens: Number(row.inputTokens || 0),
    inputReportedCalls: Number(row.inputReportedCalls || 0),
    outputTokens: Number(row.outputTokens || 0),
    totalTokens: Number(row.totalTokens || 0),
    cacheHitTokens: Number(row.cacheHitTokens || 0),
    cacheMissTokens: Number(row.cacheMissTokens || 0),
    cacheKnownInputTokens: Number(row.cacheKnownInputTokens || 0),
    reasoningTokens: Number(row.reasoningTokens || 0),
    reasoningReportedCalls: Number(row.reasoningReportedCalls || 0),
    pricedCalls: Number(row.pricedCalls || 0),
    costMin: Number(row.costMin || 0),
    costMax: Number(row.costMax || 0),
    latencyMs: Number(row.latencyMs || 0),
    timedCalls: Number(row.timedCalls || 0),
    historicalCalls: Number(row.historicalCalls || 0),
  });
}

function rowToRequest(row) {
  return {
    id: row.id,
    botId: row.bot_id,
    startedAt: row.started_at,
    purpose: row.purpose,
    model: row.model,
    status: row.status,
    roomId: row.room_id ?? null,
    usageReported: row.usage_reported === 1,
    inputTokens: row.input_tokens ?? null,
    outputTokens: row.output_tokens ?? null,
    totalTokens: row.total_tokens ?? null,
    cacheHitTokens: row.cache_hit_tokens ?? null,
    cacheMissTokens: row.cache_miss_tokens ?? null,
    reasoningTokens: row.reasoning_tokens ?? null,
    cost: row.cost_min != null && row.cost_max != null
      ? { min: Number(row.cost_min), max: Number(row.cost_max), currency: 'USD' }
      : null,
    latencyMs: row.latency_ms ?? null,
    finishReason: row.finish_reason ?? null,
    messageCount: row.message_count ?? null,
    toolCount: row.tool_count ?? null,
    systemChars: row.system_chars ?? null,
    toolDefinitionChars: row.tool_def_chars ?? null,
    historical: row.historical === 1,
    sessionId: row.session_id ?? null,
    runId: row.run_id ?? null,
    responseId: row.response_id ?? null,
    connectionId: row.connection_id ?? null,
    httpStatus: row.http_status ?? null,
    sentModel: row.sent_model ?? null,
    responseModel: row.response_model ?? null,
    usageSource: row.usage_source ?? null,
    requestedEffort: row.requested_effort ?? null,
    policyEffort: row.policy_effort ?? null,
    userRequestedEffort: row.user_requested_effort ?? null,
    sentEffort: row.sent_effort ?? null,
    sentEffortSource: row.sent_effort_source ?? null,
    reasoningStatus: row.reasoning_status ?? null,
    turnKind: row.turn_kind ?? null,
    pruneStage: row.prune_stage ?? null,
    requestedSpeed: row.requested_speed ?? null,
    sentSpeed: row.sent_speed ?? null,
    reportedSpeed: row.reported_speed ?? null,
    speedReason: row.speed_reason ?? null,
    error: row.error ?? null,
  };
}

export function readUsage(db, range, { offset = 0, limit = 25, detail = true, roomId, botId, botIds, excludeBotIds } = {}) {
  const empty = { totals: finishUsageTotals(emptyUsageTotals()), purposes: [], models: [], days: [], rooms: [], bots: [], requests: [], offset, limit, hasMore: false, firstRecordAt: null };
  if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_usage'").get()) return empty;
  if (botIds?.length === 0) return empty;
  const cols = new Set(db.prepare('PRAGMA table_info(model_usage)').all().map(c => c.name));
  const optCol = name => (cols.has(name) ? name : `NULL AS ${name}`);
  const allowed = botIds ? ` AND bot_id IN (${botIds.map(() => '?').join(',')})`
    : excludeBotIds?.length ? ` AND bot_id NOT IN (${excludeBotIds.map(() => '?').join(',')})` : '';
  const filter = (roomId !== undefined ? ' AND room_id IS ?' : '') + (botId ? ' AND bot_id=?' : '') + allowed;
  const filterArgs = [...(roomId !== undefined ? [roomId] : []), ...(botId ? [botId] : []), ...(botIds || excludeBotIds || [])];
  const where = 'started_at>=? AND started_at<?' + filter;
  const args = [range.from, range.to, ...filterArgs];
  const coverage = db.prepare(`SELECT MIN(started_at) AS firstRecordAt FROM model_usage WHERE 1=1${filter}`).get(...filterArgs);

  const totals = rowToTotals(db.prepare(`SELECT ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where}`).get(...args));
  const rooms = db.prepare(`SELECT room_id AS key, ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where} GROUP BY room_id ORDER BY totalTokens DESC`)
    .all(...args)
    .map(row => ({ key: row.key ?? null, name: null, kind: null, ...rowToTotals(row) }));

  if (!detail) return { ...empty, totals, rooms, ...coverage };

  const bots = db.prepare(`SELECT bot_id AS key, ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where} GROUP BY bot_id ORDER BY totalTokens DESC`)
    .all(...args)
    .map(row => ({ key: row.key, name: null, ...rowToTotals(row) }));
  const purposes = db.prepare(`SELECT purpose AS key, ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where} GROUP BY purpose ORDER BY totalTokens DESC`)
    .all(...args)
    .map(row => ({ key: row.key, ...rowToTotals(row) }));
  const models = db.prepare(`SELECT model AS key, ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where} GROUP BY model ORDER BY totalTokens DESC`)
    .all(...args)
    .map(row => ({ key: row.key, ...rowToTotals(row) }));
  const days = db.prepare(`SELECT COALESCE(date(started_at, '+8 hours'), '') AS key, ${AGGREGATE_COLUMNS} FROM model_usage WHERE ${where} GROUP BY key ORDER BY key ASC`)
    .all(...args)
    .map(row => ({ key: row.key, ...rowToTotals(row) }));

  const requests = db.prepare(`SELECT
    id, bot_id, started_at, purpose, model, status, room_id,
    usage_reported, input_tokens, output_tokens, total_tokens,
    cache_hit_tokens, cache_miss_tokens, reasoning_tokens,
    cost_min, cost_max, latency_ms, finish_reason,
    message_count, tool_count, system_chars, tool_def_chars,
    historical, session_id, run_id, response_id,
    connection_id, http_status, sent_model, response_model, usage_source,
    ${optCol('requested_effort')}, ${optCol('policy_effort')}, ${optCol('user_requested_effort')},
    ${optCol('sent_effort')}, ${optCol('sent_effort_source')}, ${optCol('reasoning_status')},
    ${optCol('turn_kind')}, ${optCol('prune_stage')},
    ${optCol('requested_speed')}, ${optCol('sent_speed')}, ${optCol('reported_speed')}, ${optCol('speed_reason')}, error
    FROM model_usage WHERE ${where} ORDER BY started_at DESC, bot_id, id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit + 1, offset)
    .map(rowToRequest);

  return {
    totals,
    rooms,
    bots,
    ...coverage,
    purposes,
    models,
    days,
    requests: requests.slice(0, limit),
    offset,
    limit,
    hasMore: requests.length > limit,
  };
}
