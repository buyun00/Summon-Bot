import { connectionModel, modelChoices, normalizeWorkStyle, resolveSemanticThinkingLevel } from '../../bot/src/agent/connections.mjs';

const BUILTIN_READ_ONLY_ENGINES = new Set(['codex', 'agy', 'claude-code', 'grok-build', 'opencode']);

// Capability tiers (0-100) for flagship deep-thinking vs balanced chat selection.
// Newer models outside this table fall back to structured heuristic scoring below.
const MODEL_SCORE_RULES = [
  [/^gpt-6\.3-astra\b/i, 99],
  [/^gpt-6\.2-astra\b/i, 97],
  [/^gpt-6(?:\.\d+)?-astra\b/i, 95],
  [/^gemini-4(?:\.\d+)?-neon\b/i, 98],
  [/^claude-opus-4(?:[-.]\d+)?\b/i, 96],
  [/^claude-opus\b/i, 94],
  [/^gpt-5\.\d+-pro\b/i, 94],
  [/^o3-pro\b|^o4-pro\b/i, 94],
  [/^gpt-6\.2-sol\b/i, 87],
  [/^gpt-6\.1-sol\b|^gpt-6-sol\b/i, 85],
  [/^gemini-4(?:\.\d+)?-hydrogen\b/i, 88],
  [/^claude-sonnet-4(?:[-.]\d+)?\b/i, 87],
  [/^deepseek-v4(?:\.\d+)?-pro\b/i, 85],
  [/^deepseek-reasoner\b/i, 82],
  [/^grok-4(?:\.\d+)?\b/i, 84],
  [/^qwen3\.8-max\b/i, 83],
  [/^kimi-k3\b/i, 82],
  [/^glm-5\.3\b(?!-flash)/i, 80],
  [/^gpt-5\.\d+\b/i, 82],
  [/^gpt-6(?:\.\d+)?-terra\b/i, 74],
  [/^gpt-6(?:\.\d+)?-luna\b/i, 72],
  [/^gemini-3\.8-flash\b/i, 73],
  [/^deepseek-v4(?:\.\d+)?-flash\b/i, 73],
  [/^claude-haiku/i, 70],
  [/^qwen3\.8-flash\b|^glm-5\.3-flash\b/i, 70],
];

const EFFORT_BONUS = Object.freeze({
  max: 6,
  xhigh: 5,
  high: 3,
  medium: 1,
  low: 0,
  minimal: 0,
  off: 0,
});

const EFFORT_RANK = Object.freeze({
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
});

export function stripProviderPrefix(modelId) {
  const s = String(modelId || '').trim();
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

export function scoreModelCapability(modelId, { effort = null, thinkingLevels = null } = {}) {
  const raw = String(modelId || '').trim();
  if (!raw) return 0;
  const bare = stripProviderPrefix(raw).replace(/-(low|medium|high|xhigh|max)$/i, '');
  let base = null;
  for (const [re, score] of MODEL_SCORE_RULES) {
    if (re.test(bare) || re.test(raw)) {
      base = score;
      break;
    }
  }
  if (base === null) {
    if (/(?:astra|neon|opus|o3|o4|reasoner)/i.test(bare)) base = 92;
    else if (/(?:pro|max|ultra)(?:$|[-_.])/i.test(bare)) base = 85;
    else if (/(?:sonnet|sol|hydrogen|grok-4|gpt-6|gpt-5|kimi-k3)/i.test(bare)) base = 83;
    else if (/(?:terra|luna|chat|v4)/i.test(bare)) base = 74;
    else if (/(?:flash|mini|haiku|nano|lite|fast)/i.test(bare)) base = 68;
    else base = 72;
  }
  let resolvedEffort = effort ? String(effort).trim().toLowerCase() : null;
  if (!resolvedEffort && Array.isArray(thinkingLevels) && thinkingLevels.length) {
    resolvedEffort = resolveSemanticThinkingLevel(thinkingLevels, 'deep_discuss_max', { fallbackLevel: null, reasoning: true });
  }
  const bonus = resolvedEffort && Object.hasOwn(EFFORT_BONUS, resolvedEffort) ? EFFORT_BONUS[resolvedEffort] : 0;
  return base + bonus;
}

export function pickFlagshipModel(models, { requireVision = false } = {}) {
  const list = Array.isArray(models) ? models.filter(m => m?.id) : [];
  if (!list.length) return null;
  const pool = requireVision
    ? (list.filter(m => m.vision !== 'unsupported').length ? list.filter(m => m.vision !== 'unsupported') : list)
    : list;
  let best = null;
  let bestScore = -1;
  for (const item of pool) {
    const score = scoreModelCapability(item.id, { thinkingLevels: item.thinkingLevels || item.efforts });
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

export function pickBalancedChatModel(models, { requireVision = true, currentModel = '' } = {}) {
  const list = Array.isArray(models) ? models.filter(m => m?.id) : [];
  if (!list.length) return null;
  const pool = requireVision
    ? (list.filter(m => m.vision !== 'unsupported').length ? list.filter(m => m.vision !== 'unsupported') : list)
    : list;
  // Prefer responsive mid-to-upper models (72..90) for everyday group chat over ultra-heavy flagship or bare tiny models.
  const ranked = pool.map(item => {
    const raw = scoreModelCapability(item.id);
    const idealDist = Math.abs(raw - 84);
    const tooHeavyPenalty = raw >= 95 ? 14 : 0;
    const tooWeakPenalty = raw < 70 ? 8 : 0;
    const currentBonus = currentModel && item.id === currentModel && raw >= 74 && raw < 94 ? 2 : 0;
    return { item, fit: 100 - idealDist - tooHeavyPenalty - tooWeakPenalty + currentBonus, raw };
  }).sort((a, b) => b.fit - a.fit || b.raw - a.raw);
  return ranked[0]?.item || pool[0];
}

export function normalizeDeepDiscussConfig(raw, connById = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { mode: 'auto' };
  const mode = typeof raw.mode === 'string' ? raw.mode.trim().toLowerCase() : 'auto';
  if (mode === 'off') return { mode: 'off' };
  if (mode === 'chat') {
    const connection_id = typeof raw.connection_id === 'string' ? raw.connection_id.trim() : '';
    if (!connection_id || (connById && !connById.has(connection_id))) return { mode: 'auto' };
    const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
    const thinking_level = typeof raw.thinking_level === 'string' && raw.thinking_level.trim()
      ? raw.thinking_level.trim().toLowerCase()
      : null;
    return { mode: 'chat', connection_id, ...(model ? { model } : {}), thinking_level };
  }
  if (mode === 'engine') {
    const engine_id = typeof raw.engine_id === 'string' ? raw.engine_id.trim() : '';
    if (!engine_id) return { mode: 'auto' };
    const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
    const effort = typeof raw.effort === 'string' && raw.effort.trim() ? raw.effort.trim().toLowerCase() : null;
    return { mode: 'engine', engine_id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }
  return { mode: 'auto' };
}

export function engineSupportsReadOnly(eng) {
  if (!eng || typeof eng !== 'object') return false;
  if (eng.supports_read_only === true) return true;
  if (eng.supports_read_only === false) return false;
  return BUILTIN_READ_ONLY_ENGINES.has(eng.id);
}

/** Tracks per-tank quota burn deltas and short-lived candidate cooldowns in memory. */
export class DeepBurnTracker {
  constructor() {
    this.samples = new Map();   // tankId -> [{ at, drop }]
    this.cooldowns = new Map(); // candidateKey -> { until, reason }
  }

  recordBurn(tankId, beforePercent, afterPercent) {
    if (!tankId || !Number.isFinite(beforePercent) || !Number.isFinite(afterPercent)) return;
    const drop = Math.max(0, beforePercent - afterPercent);
    const nowMs = Date.now();
    const list = (this.samples.get(tankId) || []).filter(item => nowMs - item.at < 6 * 3600_000);
    list.push({ at: nowMs, drop });
    if (list.length > 8) list.splice(0, list.length - 8);
    this.samples.set(tankId, list);
  }

  averageDrop(tankId) {
    if (!tankId) return 0;
    const nowMs = Date.now();
    const list = (this.samples.get(tankId) || []).filter(item => nowMs - item.at < 6 * 3600_000);
    if (!list.length) return 0;
    return list.reduce((sum, item) => sum + item.drop, 0) / list.length;
  }

  markCooldown(candidateKey, reason = 'unavailable', durationMs = 15 * 60_000) {
    if (!candidateKey) return;
    this.cooldowns.set(candidateKey, { until: Date.now() + durationMs, reason: String(reason || 'unavailable') });
  }

  isCoolingDown(candidateKey) {
    if (!candidateKey) return false;
    const entry = this.cooldowns.get(candidateKey);
    if (!entry) return false;
    if (Date.now() >= entry.until) {
      this.cooldowns.delete(candidateKey);
      return false;
    }
    return true;
  }

  clearCooldown(candidateKey) {
    if (candidateKey) this.cooldowns.delete(candidateKey);
  }
}

function capThinkingForBudget(levels, desiredCeiling, fallbackLevel = 'high') {
  const list = Array.isArray(levels) && levels.length ? levels : [];
  if (!list.length) return desiredCeiling || fallbackLevel;
  if (desiredCeiling === 'max') {
    return resolveSemanticThinkingLevel(list, 'deep_discuss_max', { fallbackLevel, reasoning: true });
  }
  if (desiredCeiling === 'xhigh') {
    return resolveSemanticThinkingLevel(list, 'deep_discuss_high', { fallbackLevel, reasoning: true });
  }
  if (desiredCeiling === 'high') {
    return resolveSemanticThinkingLevel(list, 'work_standard', { fallbackLevel, reasoning: true });
  }
  return resolveSemanticThinkingLevel(list, 'balanced', { fallbackLevel, reasoning: true });
}

function tankHasAvailableCredits(tank) {
  const usage = tank?.usage;
  if (!usage) return false;
  if (Number.isFinite(Number(usage.credits)) && Number(usage.credits) > 0) return true;
  if (Number.isFinite(Number(usage.balance?.amount)) && Number(usage.balance.amount) > 0) return true;
  if (Array.isArray(usage.balances) && usage.balances.some(b => Number.isFinite(Number(b?.amount)) && Number(b.amount) > 0)) return true;
  if (usage.resetCredits?.status === 'known' && Number.isFinite(Number(usage.resetCredits.remaining)) && Number(usage.resetCredits.remaining) > 0) return true;
  return false;
}

function tankNextWindowResetAt(tank) {
  const windows = Array.isArray(tank?.usage?.windows) ? tank.usage.windows : [];
  const nowMs = Date.now();
  // Pick the reset timestamp of the ACTUAL bottleneck window (lowest remainingPercent),
  // so a 5h short window resetting earlier never expires a weekly-window policy decision!
  let bottleneck = null;
  let minPct = Infinity;
  for (const w of windows) {
    const pct = Number(w?.remainingPercent);
    const raw = w?.resetAt || w?.resetsAt || w?.reset_at || null;
    const ms = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(pct)) continue;
    if (pct < minPct || (pct === minPct && Number.isFinite(ms) && ms > (bottleneck?.ms ?? 0))) {
      minPct = pct;
      bottleneck = { pct, ms: Number.isFinite(ms) && ms > nowMs ? ms : null };
    }
  }
  if (bottleneck?.ms) return new Date(bottleneck.ms).toISOString();
  let latestMs = 0;
  for (const w of windows) {
    const raw = w?.resetAt || w?.resetsAt || w?.reset_at || null;
    const ms = raw ? Date.parse(raw) : NaN;
    if (Number.isFinite(ms) && ms > nowMs && ms > latestMs) latestMs = ms;
  }
  return latestMs > 0 ? new Date(latestMs).toISOString() : null;
}

export function evaluateTankPolicy(tank, workStyle, burnTracker, { policyLease = null } = {}) {
  const style = normalizeWorkStyle(workStyle);
  const pct = tank && Number.isFinite(tank.primaryPercent) ? tank.primaryPercent : null;
  const avgDrop = tank?.id ? (burnTracker?.averageDrop?.(tank.id) || 0) : 0;
  const isWindowTank = Boolean(tank && tank.kind === 'window' && pct !== null);
  const creditsAvailable = tankHasAvailableCredits(tank);
  const windowResetAt = tankNextWindowResetAt(tank);
  const creditsAuthorized = Boolean(creditsAvailable && policyLease?.decision === 'allow_credits');

  const rejectLowWindow = threshold => {
    if (creditsAuthorized) {
      return {
        allowed: true,
        ceiling: 'high',
        allowCrossModelUpgrade: style !== 'economy',
        degraded: true,
        reason: `油箱余量 ${pct}% < ${threshold}%，已按用户本周期授权使用 Credits 放行`,
      };
    }
    return {
      allowed: false,
      ceiling: 'high',
      degraded: true,
      reason: `油箱余量 ${pct}% < ${threshold}%`,
      credits_fallback_available: creditsAvailable,
      window_reset_at: windowResetAt,
      tank,
    };
  };

  if (style === 'economy') {
    if (isWindowTank && pct < 35) return rejectLowWindow(35);
    return { allowed: true, ceiling: 'high', allowCrossModelUpgrade: false, degraded: false, reason: '省流模式（仅同模型提档，禁用 max）' };
  }

  if (style === 'deep') {
    if (isWindowTank && pct < 10) return rejectLowWindow(10);
    if (isWindowTank && pct < 15) return { allowed: true, ceiling: 'high', allowCrossModelUpgrade: true, degraded: true, reason: `油箱余量 ${pct}% 偏低，暂收至 high` };
    return { allowed: true, ceiling: 'max', allowCrossModelUpgrade: true, degraded: false, reason: '深度优先' };
  }

  // balanced (default)
  if (isWindowTank && pct < 20) {
    return rejectLowWindow(20);
  }
  if ((isWindowTank && pct < 40) || avgDrop >= 6) {
    const why = avgDrop >= 6 ? `单轮消耗偏快（均约 ${avgDrop.toFixed(1)}%）` : `油箱余量 ${pct}%`;
    return { allowed: true, ceiling: 'high', allowCrossModelUpgrade: true, degraded: true, reason: `${why}，平滑收至 high` };
  }
  return { allowed: true, ceiling: 'max', allowCrossModelUpgrade: true, degraded: false, reason: '均衡模式（油箱充裕）' };
}

function modelsForChatConnection(conn, connModelsMap) {
  const cached = connModelsMap?.get?.(conn.id)?.models;
  const builtins = modelChoices(conn.kind, conn.provider);
  const byId = new Map();
  for (const m of builtins) byId.set(m.id, { ...m });
  if (Array.isArray(cached)) {
    for (const m of cached) {
      if (!m?.id) continue;
      const prev = byId.get(m.id);
      byId.set(m.id, {
        id: m.id,
        name: m.name || prev?.name || m.id,
        thinkingLevels: m.thinkingLevels?.length ? m.thinkingLevels : prev?.thinkingLevels,
        vision: m.vision || prev?.vision,
      });
    }
  }
  if (conn.model && !byId.has(conn.model)) {
    try {
      const info = connectionModel(conn);
      byId.set(conn.model, { id: conn.model, name: info.name || conn.model, thinkingLevels: info.thinkingLevels, vision: info.visionStatus });
    } catch {
      byId.set(conn.model, { id: conn.model, name: conn.model });
    }
  }
  return [...byId.values()];
}

function thinkingLevelsOfChatModel(conn, modelId, modelEntry) {
  if (Array.isArray(modelEntry?.thinkingLevels) && modelEntry.thinkingLevels.length) return modelEntry.thinkingLevels;
  try {
    const info = connectionModel({ ...conn, model: modelId });
    if (Array.isArray(info.thinkingLevels) && info.thinkingLevels.length) return info.thinkingLevels;
    if (info.thinkingLevelMap && typeof info.thinkingLevelMap === 'object') {
      return Object.entries(info.thinkingLevelMap).filter(([, mapped]) => mapped !== null).map(([lv]) => lv);
    }
  } catch {}
  return [];
}

function buildChatCandidate({ conn, modelId, explicitThinking, ceiling, visionStatus, tank, policy, connModelsMap }) {
  const list = modelsForChatConnection(conn, connModelsMap);
  const modelEntry = list.find(m => m.id === modelId) || { id: modelId, name: modelId };
  const vision = visionStatus?.(conn, modelId)?.status || modelEntry.vision || 'unprobed';
  const levels = thinkingLevelsOfChatModel(conn, modelId, modelEntry);
  const thinking_level = explicitThinking !== undefined && explicitThinking !== null && explicitThinking !== ''
    ? explicitThinking
    : capThinkingForBudget(levels, ceiling, levels.includes('high') ? 'high' : (levels[0] || null));
  const score = scoreModelCapability(modelId, { effort: thinking_level, thinkingLevels: levels });
  return {
    mode: 'chat',
    candidate_key: `chat:${conn.id}:${modelId}`,
    connection_id: conn.id,
    connection_name: conn.name || conn.provider || conn.kind,
    model_id: modelId,
    thinking_level: thinking_level || null,
    vision,
    score,
    tank_id: tank?.id || null,
    tank_percent: tank?.primaryPercent ?? null,
    tank_kind: tank?.kind || null,
    degraded: Boolean(policy?.degraded),
    policy_reason: policy?.reason || '',
  };
}

function buildEngineCandidate({ eng, tiers, explicitModel, explicitEffort, ceiling, tank, policy }) {
  const deepTier = tiers?.deep || tiers?.standard || null;
  const modelId = explicitModel || deepTier?.model || '';
  if (!modelId) return null;
  const rawEffort = explicitEffort || deepTier?.effort || 'high';
  let effort = rawEffort;
  if (!explicitEffort && ceiling === 'high' && ['max', 'xhigh'].includes(String(rawEffort || '').toLowerCase())) {
    effort = 'high';
  } else if (!explicitEffort && ceiling === 'max' && eng.id === 'codex' && /astra/i.test(modelId) && String(rawEffort || '').toLowerCase() === 'xhigh') {
    effort = 'max';
  }
  const score = scoreModelCapability(modelId, { effort });
  return {
    mode: 'engine',
    candidate_key: `engine:${eng.id}:${modelId}`,
    engine_id: eng.id,
    engine_name: eng.short_label || eng.name || eng.id,
    model_id: modelId,
    effort: effort || null,
    score,
    tank_id: tank?.id || null,
    tank_percent: tank?.primaryPercent ?? null,
    tank_kind: tank?.kind || null,
    degraded: Boolean(policy?.degraded),
    policy_reason: policy?.reason || '',
  };
}

function isMeaningfulUpgrade(candidate, baseSelection) {
  if (!candidate) return false;
  if (candidate.mode === 'engine') return true;
  if (!baseSelection?.connection_id || !baseSelection?.id) return true;
  if (candidate.connection_id === baseSelection.connection_id && candidate.model_id === baseSelection.id) {
    const baseRank = EFFORT_RANK[String(baseSelection.thinking_level || 'off').toLowerCase()] ?? 0;
    const nextRank = EFFORT_RANK[String(candidate.thinking_level || 'off').toLowerCase()] ?? 0;
    return nextRank > baseRank;
  }
  const baseScore = scoreModelCapability(baseSelection.id, { effort: baseSelection.thinking_level || null });
  return candidate.score > baseScore;
}

export function resolveDeepTrackTarget({
  catalog,
  bot = null,
  roomId = null,
  baseConversationSelection = null,
  hasWorkspace = false,
  hasImages = false,
  needsCodeInspection = false,
  originalsToInspect = null,
  allowEngine = true,
  configuredCheck = () => true,
  canBotUseConnection = () => true,
  visionStatus = null,
  enginesList = [],
  engineTiersFor = () => ({}),
  tanks = [],
  burnTracker = null,
  connModelsMap = null,
  getPolicyLease = null,
  onPolicyBlocked = null,
} = {}) {
  if (!catalog) return { mode: 'none', reason: 'catalog_unavailable' };
  const workStyle = normalizeWorkStyle(catalog.workStyle);
  const connById = new Map((catalog.connections || []).map(c => [c.id, c]));
  const deepCfg = normalizeDeepDiscussConfig(catalog.deepDiscuss, connById);
  const tankForConn = connId => (tanks || []).find(t => (t.connectionIds || []).includes(connId)) || null;
  const tankForEngine = engId => (tanks || []).find(t => (t.engineIds || []).includes(engId)) || null;

  // 1. Per-Bot explicit deep_discuss override (if configured on bot.model.purposes)
  const botOverride = bot?.model?.mode === 'custom' ? bot.model.purposes?.deep_discuss : null;
  if (botOverride && (botOverride.connection_id || botOverride.id || botOverride.thinking_level !== undefined)) {
    const connId = botOverride.connection_id || bot.model.connection_id;
    const conn = connById.get(connId);
    if (conn && configuredCheck(conn) && canBotUseConnection(conn.id)) {
      const tank = tankForConn(conn.id);
      const policyLease = tank?.id ? getPolicyLease?.({ kind: 'credits_deep', tankId: tank.id, roomId }) : null;
      const policy = evaluateTankPolicy(tank, workStyle, burnTracker, { policyLease });
      if (!policy.allowed) {
        if (policy.credits_fallback_available && tank?.id) {
          try {
            onPolicyBlocked?.({
              kind: 'credits_deep',
              tank,
              roomId,
              reason: policy.reason || 'Bot 专属深度模型所在账号订阅窗口余量过低',
              windowResetAt: policy.window_reset_at || tankNextWindowResetAt(tank),
              severityStage: 'blocked_updated',
            });
          } catch {}
        }
        return { mode: 'none', source: 'bot_override', reason: `Bot 专属深度模型受限（${policy.reason || '配额不足'}），保持常规轨` };
      }
      const modelId = botOverride.id || bot.model.id || conn.model;
      const cand = buildChatCandidate({
        conn, modelId,
        explicitThinking: botOverride.thinking_level,
        ceiling: policy.ceiling || 'max',
        visionStatus,
        tank,
        policy: { reason: 'Bot 专属深度讨论覆盖', degraded: policy.degraded },
        connModelsMap,
      });
      if (!burnTracker?.isCoolingDown?.(cand.candidate_key) && (!hasImages || cand.vision !== 'unsupported')) {
        return { ...cand, source: 'bot_override' };
      }
    }
  }

  // 2. Host-level explicit deepDiscuss setting
  if (deepCfg.mode === 'off') {
    return { mode: 'none', source: 'manual_off', reason: '已在高级设置中关闭自动深度讨论' };
  }
  if (deepCfg.mode === 'chat') {
    const conn = connById.get(deepCfg.connection_id);
    if (conn && configuredCheck(conn) && canBotUseConnection(conn.id)) {
      const tank = tankForConn(conn.id);
      const policyLease = tank?.id ? getPolicyLease?.({ kind: 'credits_deep', tankId: tank.id, roomId }) : null;
      const policy = evaluateTankPolicy(tank, workStyle, burnTracker, { policyLease });
      if (!policy.allowed) {
        if (policy.credits_fallback_available && tank?.id) {
          try {
            onPolicyBlocked?.({
              kind: 'credits_deep',
              tank,
              roomId,
              reason: policy.reason || '手动指定的深度聊天模型所在账号订阅窗口余量过低',
              windowResetAt: policy.window_reset_at || tankNextWindowResetAt(tank),
              severityStage: 'blocked_updated',
            });
          } catch {}
        }
        return { mode: 'none', source: 'manual_chat', reason: `手动指定的深度聊天模型受限（${policy.reason || '配额不足'}），保持常规轨` };
      }
      const list = modelsForChatConnection(conn, connModelsMap);
      const modelId = deepCfg.model || pickFlagshipModel(list, { requireVision: hasImages })?.id || conn.model;
      const cand = buildChatCandidate({
        conn, modelId,
        explicitThinking: deepCfg.thinking_level,
        ceiling: policy.ceiling || 'max',
        visionStatus,
        tank,
        policy: { reason: '高级设置手动指定聊天模型', degraded: policy.degraded },
        connModelsMap,
      });
      if (!burnTracker?.isCoolingDown?.(cand.candidate_key) && (!hasImages || cand.vision !== 'unsupported')) {
        return { ...cand, source: 'manual_chat' };
      }
    }
    return { mode: 'none', source: 'manual_chat', reason: '手动指定的深度聊天模型当前不可用，保持常规轨' };
  }
  if (deepCfg.mode === 'engine') {
    const engTank = tankForEngine(deepCfg.engine_id);
    if (!allowEngine) {
      // Allow chat fallback ONLY when the user explicitly granted allow_engine_fallback for this pinned engine + room!
      const fallbackLease = getPolicyLease?.({ kind: 'engine_unavailable', engineId: deepCfg.engine_id, tankId: engTank?.id || null, roomId }) || null;
      if (fallbackLease?.decision !== 'allow_engine_fallback') {
        return { mode: 'none', source: 'manual_engine', reason: '已手动指定工作引擎，主对话保持常规轨' };
      }
    } else {
      const eng = (enginesList || []).find(e => e.id === deepCfg.engine_id && e.available && !e.runtime_error && engineSupportsReadOnly(e));
      let failKind = 'engine_unavailable';
      let failReason = '手动指定的工作引擎当前不可用或已离线';
      let failResetAt = tankNextWindowResetAt(engTank);

      if (eng) {
        const engCreditsLease = engTank?.id ? getPolicyLease?.({ kind: 'credits_deep', tankId: engTank.id, roomId }) : null;
        const engPolicy = evaluateTankPolicy(engTank, workStyle, burnTracker, { policyLease: engCreditsLease });
        if (engPolicy.allowed) {
          const cand = buildEngineCandidate({
            eng,
            tiers: engineTiersFor(catalog, eng.id),
            explicitModel: deepCfg.model,
            explicitEffort: deepCfg.effort,
            ceiling: engPolicy.ceiling || 'max',
            tank: engTank,
            policy: { reason: '高级设置手动指定工作引擎', degraded: engPolicy.degraded },
          });
          if (cand && !burnTracker?.isCoolingDown?.(cand.candidate_key)) {
            return { ...cand, source: 'manual_engine' };
          }
          failKind = 'engine_unavailable';
          failReason = cand ? '手动指定的工作引擎正在失败冷却中' : '手动指定的工作引擎缺少可用深度模型档位';
        } else {
          failKind = engPolicy.credits_fallback_available ? 'credits_deep' : 'engine_unavailable';
          failReason = engPolicy.reason || '手动指定的工作引擎订阅窗口余量过低';
          failResetAt = engPolicy.window_reset_at || failResetAt;
        }
      }

      const fallbackLease = getPolicyLease?.({ kind: 'engine_unavailable', engineId: deepCfg.engine_id, tankId: engTank?.id || null, roomId }) || null;
      if (fallbackLease?.decision !== 'allow_engine_fallback') {
        try {
          onPolicyBlocked?.({
            kind: failKind,
            engineId: deepCfg.engine_id,
            tank: engTank,
            roomId,
            reason: failReason,
            windowResetAt: failResetAt,
            severityStage: 'blocked_updated',
          });
        } catch {}
        return { mode: 'none', source: 'manual_engine', reason: `${failReason}，未授权切备选轨，保持常规轨` };
      }
    }
  }

  // 3. Auto-Pilot: compare all healthy chat connections and read-only work engines
  const chatCandidates = [];
  const blockedCreditsTanks = [];
  for (const conn of (catalog.connections || [])) {
    if (!configuredCheck(conn) || !canBotUseConnection(conn.id)) continue;
    if (workStyle === 'economy' && baseConversationSelection?.connection_id && conn.id !== baseConversationSelection.connection_id) {
      continue;
    }
    const tank = tankForConn(conn.id);
    const policyLease = tank?.id ? getPolicyLease?.({ kind: 'credits_deep', tankId: tank.id, roomId }) : null;
    const policy = evaluateTankPolicy(tank, workStyle, burnTracker, { policyLease });
    if (!policy.allowed) {
      if (policy.credits_fallback_available && tank?.id) blockedCreditsTanks.push({ tank, policy });
      continue;
    }

    const list = modelsForChatConnection(conn, connModelsMap);
    let chosenModelId;
    if (workStyle === 'economy' && baseConversationSelection?.connection_id === conn.id && baseConversationSelection?.id) {
      chosenModelId = baseConversationSelection.id;
    } else {
      const picked = pickFlagshipModel(list, { requireVision: true });
      chosenModelId = picked?.id || conn.model;
    }
    if (!chosenModelId) continue;
    const cand = buildChatCandidate({
      conn,
      modelId: chosenModelId,
      explicitThinking: null,
      ceiling: policy.ceiling,
      visionStatus,
      tank,
      policy,
      connModelsMap,
    });
    if (cand.vision === 'unsupported') continue;
    if (burnTracker?.isCoolingDown?.(cand.candidate_key)) continue;
    if (!isMeaningfulUpgrade(cand, baseConversationSelection)) continue;
    chatCandidates.push(cand);
  }
  chatCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Prefer subscription window tank over pay-per-token API when capability ties
    const aw = a.tank_kind === 'window' ? 1 : 0;
    const bw = b.tank_kind === 'window' ? 1 : 0;
    if (bw !== aw) return bw - aw;
    return (b.tank_percent ?? 50) - (a.tank_percent ?? 50);
  });

  const engineCandidates = [];
  if (allowEngine && workStyle !== 'economy') {
    for (const eng of (enginesList || [])) {
      if (!eng?.available || eng.runtime_error || !engineSupportsReadOnly(eng)) continue;
      const tank = tankForEngine(eng.id);
      const policyLease = tank?.id ? getPolicyLease?.({ kind: 'credits_deep', tankId: tank.id, roomId }) : null;
      const policy = evaluateTankPolicy(tank, workStyle, burnTracker, { policyLease });
      if (!policy.allowed) {
        if (policy.credits_fallback_available && tank?.id) blockedCreditsTanks.push({ tank, policy });
        continue;
      }
      const cand = buildEngineCandidate({
        eng,
        tiers: engineTiersFor(catalog, eng.id),
        explicitModel: null,
        explicitEffort: null,
        ceiling: policy.ceiling,
        tank,
        policy,
      });
      if (!cand) continue;
      if (burnTracker?.isCoolingDown?.(cand.candidate_key)) continue;
      engineCandidates.push(cand);
    }
    engineCandidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (b.tank_percent ?? 50) - (a.tank_percent ?? 50);
    });
  }

  const bestChat = chatCandidates[0] || null;
  const bestEngine = engineCandidates[0] || null;

  if (!bestChat && !bestEngine) {
    if (blockedCreditsTanks.length && onPolicyBlocked) {
      const first = blockedCreditsTanks[0];
      try {
        onPolicyBlocked({
          kind: 'credits_deep',
          tank: first.tank,
          roomId,
          reason: first.policy.reason,
          windowResetAt: first.policy.window_reset_at || null,
          severityStage: 'warned',
        });
      } catch {}
    }
    return {
      mode: 'none',
      source: 'auto',
      reason: '当前无更高档位或油箱余量偏低，保持常规轨',
      selection_reason: 'no_higher_tier_available',
      downgrade_reason: workStyle === 'economy' ? 'economy_budget_policy' : 'quota_or_cooldown_limit',
    };
  }
  if (bestEngine && !bestChat) {
    return {
      ...bestEngine,
      source: 'auto',
      reason: hasWorkspace ? '可用只读工作引擎且可直查工程原件' : '无更强聊天连接，由只读引擎基于已授权资料深研',
      selection_reason: hasWorkspace ? 'engine_only_with_workspace' : 'engine_only_authorized_materials',
      downgrade_reason: hasWorkspace ? null : 'no_attached_workspace_materials_only',
      fallback: null,
    };
  }
  if (bestChat && !bestEngine) {
    return {
      ...bestChat,
      source: 'auto',
      reason: !allowEngine
        ? '核心主对话内动态升档聊天深思模型'
        : (workStyle === 'economy' ? '经济档优先聊天深思以控成本' : '当前无可用只读工作引擎，采用聊天深思模型'),
      selection_reason: !allowEngine ? 'main_chat_deep_upgrade' : 'chat_only_available',
      downgrade_reason: !allowEngine ? null : (workStyle === 'economy' ? 'engine_skipped_for_economy_cost' : 'no_read_only_engine_available'),
      fallback: null,
    };
  }

  // P3.5 Need-driven read-only engine selection weighing:
  // (1) primary artifacts/source inspection needs, (2) workspace availability, (3) independent research value, (4) cost/quota.
  const wantsCodeInspection = Boolean(needsCodeInspection || (Array.isArray(originalsToInspect) && originalsToInspect.length));
  const engineClearlyStronger = bestEngine.score >= bestChat.score + 8;
  const workspaceResearchValue = Boolean(hasWorkspace) && bestEngine.score >= bestChat.score - 4 && bestEngine.score >= 85;
  const targetedOriginalsInspection = wantsCodeInspection && Boolean(hasWorkspace) && bestEngine.score >= bestChat.score - 8;
  if (engineClearlyStronger || workspaceResearchValue || targetedOriginalsInspection) {
    return {
      ...bestEngine,
      source: 'auto',
      reason: targetedOriginalsInspection
        ? '需直查绑定工程原件与代码证据，启用只读研究引擎'
        : (engineClearlyStronger ? '只读研究引擎能力显著高于聊天连接' : '已绑定项目工程，用只读研究引擎结合源码核实方案'),
      selection_reason: targetedOriginalsInspection
        ? 'primary_source_code_inspection'
        : (engineClearlyStronger ? 'engine_capability_advantage' : 'workspace_research_value'),
      downgrade_reason: null,
      fallback: bestChat,
    };
  }
  return {
    ...bestChat,
    source: 'auto',
    reason: hasWorkspace
      ? '聊天强模型已足够覆盖当前讨论且无子进程冷启动成本'
      : '未绑定项目工程，基于已授权资料由聊天强模型推进讨论（确需查源码时先定位可访问工程）',
    selection_reason: hasWorkspace ? 'chat_higher_value_lower_cost' : 'no_workspace_authorized_discussion',
    downgrade_reason: wantsCodeInspection && !hasWorkspace ? 'missing_accessible_workspace' : null,
    fallback: bestEngine,
  };
}

export function describeDeepTrackSummary(resolved, catalog) {
  const cfg = normalizeDeepDiscussConfig(catalog?.deepDiscuss);
  if (cfg.mode === 'off') {
    return { mode: 'off', label: '已关闭（仅使用常规主脑）', target: null };
  }
  if (!resolved || resolved.mode === 'none') {
    return {
      mode: cfg.mode,
      label: `${cfg.mode === 'auto' ? '自动托管' : '手动配置'}（当前保持常规轨${resolved?.reason ? `：${resolved.reason}` : ''}）`,
      target: null,
    };
  }
  const prefix = cfg.mode === 'auto' ? '自动托管' : '手动指定';
  if (resolved.mode === 'engine') {
    const effortPart = resolved.effort ? ` ${resolved.effort}` : '';
    return {
      mode: cfg.mode,
      backend: 'engine',
      label: `${prefix}（当前：${resolved.engine_name} · ${resolved.model_id}${effortPart}，只读热会话）`,
      target: {
        backend: 'engine',
        engine_id: resolved.engine_id,
        engine_name: resolved.engine_name,
        model_id: resolved.model_id,
        effort: resolved.effort,
        degraded: resolved.degraded,
        policy_reason: resolved.policy_reason || resolved.reason || '',
      },
    };
  }
  const thinkPart = resolved.thinking_level ? ` ${resolved.thinking_level}` : '';
  return {
    mode: cfg.mode,
    backend: 'chat',
    label: `${prefix}（当前：${resolved.connection_name} · ${resolved.model_id}${thinkPart}）`,
    target: {
      backend: 'chat',
      connection_id: resolved.connection_id,
      connection_name: resolved.connection_name,
      model_id: resolved.model_id,
      thinking_level: resolved.thinking_level,
      degraded: resolved.degraded,
      policy_reason: resolved.policy_reason || resolved.reason || '',
    },
  };
}
