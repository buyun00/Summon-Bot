import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decodeModelToken, localCodexAuthPath } from '../../bot/src/agent/connections.mjs';

export const CANONICAL_SPEEDS = Object.freeze(['standard', 'fast', 'ultrafast']);

const SPEED_ALIASES = new Map([
  ['standard', 'standard'],
  ['default', 'standard'],
  ['normal', 'standard'],
  ['off', 'standard'],
  ['auto', 'standard'],
  ['fast', 'fast'],
  ['priority', 'fast'],
  ['nitro', 'fast'],
  ['high_throughput', 'fast'],
  ['ultrafast', 'ultrafast'],
  ['ultra', 'ultrafast'],
]);

export function normalizeSpeed(raw) {
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim().toLowerCase();
  return SPEED_ALIASES.get(key) || null;
}

export function isAcceleratedSpeed(speed) {
  return speed === 'fast' || speed === 'ultrafast';
}

export function codexHomeDir() {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

export function codexModelsCachePath() {
  return join(codexHomeDir(), 'models_cache.json');
}

export function codexConfigTomlPath() {
  return join(codexHomeDir(), 'config.toml');
}

let cachedCodexModelsMeta = { mtimeMs: -1, path: '', fetchedAt: null, accountId: null, bySlug: new Map() };

/**
 * Reads local Codex models_cache.json (zero-cost metadata cache written by Codex CLI/App Server).
 * Never infers speed support from model name strings.
 */
export function readLocalCodexModelsCache() {
  const filePath = codexModelsCachePath();
  if (!existsSync(filePath)) return { available: false, fetchedAt: null, accountId: null, bySlug: new Map() };
  try {
    const st = statSync(filePath);
    if (cachedCodexModelsMeta.path === filePath && cachedCodexModelsMeta.mtimeMs === st.mtimeMs) {
      return { available: true, ...cachedCodexModelsMeta };
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const bySlug = new Map();
    for (const item of (Array.isArray(raw?.models) ? raw.models : [])) {
      const slug = String(item?.slug || item?.model || item?.id || '').trim();
      if (!slug) continue;
      const tiers = normalizeAdvertisedCodexTiers(item);
      bySlug.set(slug, {
        slug,
        displayName: String(item.display_name || item.displayName || slug),
        defaultServiceTier: typeof (item.default_service_tier ?? item.defaultServiceTier) === 'string'
          ? String(item.default_service_tier ?? item.defaultServiceTier).trim().toLowerCase()
          : null,
        serviceTiers: tiers,
      });
    }
    const accountId = raw?.identity?.chatgpt_account_id || raw?.identity?.account_id || null;
    const fetchedAt = typeof raw?.fetched_at === 'string' ? raw.fetched_at : null;
    cachedCodexModelsMeta = { mtimeMs: st.mtimeMs, path: filePath, fetchedAt, accountId, bySlug };
    return { available: true, ...cachedCodexModelsMeta };
  } catch {
    return { available: false, fetchedAt: null, accountId: null, bySlug: new Map() };
  }
}

export function normalizeAdvertisedCodexTiers(item) {
  const out = [];
  const seen = new Set();
  const pushTier = (id, name, description = '') => {
    const cleanId = String(id || '').trim().toLowerCase();
    const canonical = normalizeSpeed(cleanId);
    if (!canonical || canonical === 'standard') return;
    if (seen.has(canonical)) return;
    seen.add(canonical);
    out.push({
      speed: canonical,
      wireId: cleanId === 'fast' ? 'priority' : cleanId,
      name: String(name || (canonical === 'ultrafast' ? 'Ultrafast' : 'Fast')).trim(),
      description: String(description || '').trim(),
    });
  };
  const rawList = Array.isArray(item?.service_tiers)
    ? item.service_tiers
    : (Array.isArray(item?.serviceTiers) ? item.serviceTiers : []);
  for (const t of rawList) {
    if (t && typeof t === 'object') pushTier(t.id, t.name, t.description);
    else if (typeof t === 'string') pushTier(t, '');
  }
  const extra = Array.isArray(item?.additional_speed_tiers)
    ? item.additional_speed_tiers
    : (Array.isArray(item?.additionalSpeedTiers) ? item.additionalSpeedTiers : []);
  for (const t of extra) {
    if (typeof t === 'string') pushTier(t, '');
  }
  return out;
}

let cachedCodexConfig = { mtimeMs: -1, path: '', rawServiceTier: null, speed: null };

/**
 * Reads top-level `service_tier` from local `~/.codex/config.toml` so Summon knows when Codex
 * inherits a machine-wide speed setting (without modifying user's global config).
 */
export function readLocalCodexInheritedSpeed() {
  const filePath = codexConfigTomlPath();
  if (!existsSync(filePath)) return null;
  try {
    const st = statSync(filePath);
    if (cachedCodexConfig.path === filePath && cachedCodexConfig.mtimeMs === st.mtimeMs) {
      return cachedCodexConfig.rawServiceTier
        ? { raw: cachedCodexConfig.rawServiceTier, speed: cachedCodexConfig.speed, source: 'engine_config', path: filePath }
        : null;
    }
    const content = readFileSync(filePath, 'utf8');
    let rawServiceTier = null;
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[')) break; // Only top-level root config keys apply globally to new threads.
      const m = trimmed.match(/^service_tier\s*=\s*["']([^"']+)["']/);
      if (m) {
        rawServiceTier = m[1].trim().toLowerCase();
        break;
      }
    }
    const speed = rawServiceTier ? normalizeSpeed(rawServiceTier) : null;
    cachedCodexConfig = { mtimeMs: st.mtimeMs, path: filePath, rawServiceTier, speed };
    return rawServiceTier ? { raw: rawServiceTier, speed, source: 'engine_config', path: filePath } : null;
  } catch {
    return null;
  }
}

export function billingTermsForTarget({ kind = 'api', provider = '', engineId = null } = {}) {
  if (engineId === 'codex' || kind === 'codex') {
    return {
      mode: 'subscription_allowance',
      short_label: '可能多用订阅额度',
      panel_notice: '加速请求可能消耗更多订阅额度。',
      requires_explicit_cost_auth: false,
    };
  }
  if (kind === 'grok' || engineId === 'grok-build') {
    return {
      mode: 'subscription_allowance',
      short_label: '可能多用订阅额度',
      panel_notice: '加速请求可能消耗更多订阅额度。',
      requires_explicit_cost_auth: false,
    };
  }
  return {
    mode: 'billed_separately',
    short_label: '另行计费',
    panel_notice: '加速请求可能另行计费，实际费用以供应商账单为准。',
    requires_explicit_cost_auth: true,
  };
}

export function speedDisplayLabel(speed, { style = 'speed' } = {}) {
  if (speed === 'ultrafast') return 'Ultra';
  if (speed === 'fast') {
    if (style === 'priority') return '优先处理';
    if (style === 'throughput') return '高速路由';
    return 'Fast';
  }
  return '标准';
}

function isDirectAnthropicHost(baseUrl) {
  if (!baseUrl) return true;
  try { return new URL(baseUrl).hostname === 'api.anthropic.com'; }
  catch { return false; }
}

function isDirectOpenAIHost(baseUrl) {
  if (!baseUrl) return true;
  try { return new URL(baseUrl).hostname === 'api.openai.com'; }
  catch { return false; }
}

function isOpenRouterHost(baseUrl) {
  if (!baseUrl) return false;
  try { return new URL(baseUrl).hostname === 'openrouter.ai'; }
  catch { return false; }
}

function isGeminiHost(baseUrl) {
  if (!baseUrl) return false;
  try { return new URL(baseUrl).hostname.includes('generativelanguage.googleapis.com'); }
  catch { return false; }
}

function codexCapabilitiesForModel(modelId, discoveredModels = [], { isLocalAccount = true } = {}) {
  const cleanModel = String(modelId || '').trim();
  const discoveredMatch = Array.isArray(discoveredModels)
    ? discoveredModels.find(m => (m?.id || m?.model || m?.slug) === cleanModel)
    : null;
  const cache = readLocalCodexModelsCache();
  const cacheMatch = cleanModel ? cache.bySlug.get(cleanModel) : null;

  let advertised = null;
  let source = 'unknown';
  if (discoveredMatch && (Array.isArray(discoveredMatch.serviceTiers) || Array.isArray(discoveredMatch.additionalSpeedTiers))) {
    advertised = normalizeAdvertisedCodexTiers(discoveredMatch);
    source = 'codex_app_server';
  } else if (cacheMatch && isLocalAccount) {
    advertised = cacheMatch.serviceTiers || [];
    source = 'codex_models_cache';
  }

  const tiers = {
    standard: {
      status: 'supported',
      wireParam: 'service_tier',
      wireValue: 'default',
      turnWireParam: 'serviceTierForTurn',
      turnWireValue: 'default',
      label: '标准',
      style: 'speed',
    },
    fast: { status: 'unknown', label: 'Fast', style: 'speed', wireParam: 'service_tier', wireValue: 'priority', turnWireParam: 'serviceTierForTurn', turnWireValue: 'priority' },
    ultrafast: { status: 'unknown', label: 'Ultra', style: 'speed', wireParam: 'service_tier', wireValue: 'ultrafast', turnWireParam: 'serviceTierForTurn', turnWireValue: 'ultrafast' },
  };

  if (advertised !== null) {
    const bySpeed = new Map(advertised.map(t => [t.speed, t]));
    for (const s of ['fast', 'ultrafast']) {
      const hit = bySpeed.get(s);
      if (hit) {
        tiers[s] = {
          status: 'supported',
          wireParam: 'service_tier',
          wireValue: hit.wireId,
          turnWireParam: 'serviceTierForTurn',
          turnWireValue: hit.wireId,
          label: s === 'ultrafast' ? 'Ultra' : 'Fast',
          providerName: hit.name,
          description: hit.description,
          style: 'speed',
        };
      } else {
        tiers[s] = {
          status: 'unsupported',
          label: s === 'ultrafast' ? 'Ultra' : 'Fast',
          style: 'speed',
          reason: `当前模型 ${cleanModel || '未知'} 未公布 ${s === 'ultrafast' ? 'Ultrafast' : 'Fast'} 加速档位`,
        };
      }
    }
  }

  // Collect alternatives from known models that DO advertise fast / ultrafast
  const alternatives = { fast: [], ultrafast: [] };
  const pool = discoveredModels?.length
    ? discoveredModels.map(m => ({ id: m.id || m.model || m.slug, name: m.name || m.displayName || m.id, tiers: normalizeAdvertisedCodexTiers(m) }))
    : (isLocalAccount ? [...cache.bySlug.values()].map(m => ({ id: m.slug, name: m.displayName, tiers: m.serviceTiers })) : []);
  for (const item of pool) {
    if (!item.id || item.id === cleanModel) continue;
    for (const t of item.tiers) {
      if (t.speed === 'fast' && alternatives.fast.length < 6) alternatives.fast.push({ model: item.id, name: item.name });
      if (t.speed === 'ultrafast' && alternatives.ultrafast.length < 6) alternatives.ultrafast.push({ model: item.id, name: item.name });
    }
  }

  return {
    source,
    model_id: cleanModel || null,
    tiers,
    alternatives,
    inherited_default: isLocalAccount ? readLocalCodexInheritedSpeed() : null,
  };
}

/**
 * Discovers inference speed capabilities for a chat model connection or work engine
 * using real provider/engine metadata without making billable probe requests.
 */
export function readLocalCodexAccountId() {
  try {
    const authPath = localCodexAuthPath();
    if (!existsSync(authPath)) return null;
    const auth = JSON.parse(readFileSync(authPath, 'utf8'));
    const token = auth?.tokens?.access_token || auth?.access_token || null;
    const direct = auth?.tokens?.account_id || auth?.account_id || null;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    if (typeof token === 'string' && token) {
      const decoded = decodeModelToken(token);
      return decoded?.['https://api.openai.com/auth']?.chatgpt_account_id || null;
    }
    return null;
  } catch {
    return null;
  }
}

export function discoverSpeedCapabilities({
  connection = null,
  modelId = null,
  engineId = null,
  discoveredModels = [],
  accountMatchesLocalCodex = null,
} = {}) {
  const effectiveModel = String(modelId || connection?.model || '').trim();
  const billing = billingTermsForTarget({
    kind: connection?.kind || (engineId === 'codex' ? 'codex' : 'api'),
    provider: connection?.provider || '',
    engineId,
  });

  if (engineId === 'codex' || connection?.kind === 'codex') {
    const isLocal = engineId === 'codex'
      || connection?.authMode === 'codex-local'
      || (accountMatchesLocalCodex === true && existsSync(localCodexAuthPath()));
    const codexCaps = codexCapabilitiesForModel(effectiveModel, discoveredModels, { isLocalAccount: isLocal });
    return {
      target_kind: engineId ? 'engine' : 'chat',
      engine_id: engineId || null,
      connection_id: connection?.id || null,
      protocol: engineId ? 'codex-app-server' : (connection?.api || 'openai-codex-responses'),
      model_id: effectiveModel || null,
      billing,
      ...codexCaps,
    };
  }

  if (!engineId && connection) {
    const api = connection.api || '';
    const provider = String(connection.provider || '').toLowerCase();
    const baseUrl = connection.baseUrl || '';

    // Direct Anthropic Messages API (`speed: "fast"`, reports `usage.speed`)
    if (api === 'anthropic-messages' && (provider === 'anthropic' || isDirectAnthropicHost(baseUrl))) {
      return {
        target_kind: 'chat',
        engine_id: null,
        connection_id: connection.id,
        protocol: api,
        model_id: effectiveModel || null,
        source: 'anthropic_protocol',
        billing,
        inherited_default: null,
        alternatives: { fast: [], ultrafast: [] },
        tiers: {
          standard: { status: 'supported', wireParam: 'speed', wireValue: null, label: '标准', style: 'speed' },
          fast: { status: 'unknown', wireParam: 'speed', wireValue: 'fast', label: 'Fast', style: 'speed', note: 'Claude API 支持 speed:"fast"（需对应模型与账号权限，另行计费）' },
          ultrafast: { status: 'unsupported', label: 'Ultra', style: 'speed', reason: 'Claude API 不提供 Ultrafast 档位' },
        },
      };
    }

    // Direct OpenAI Responses API (`service_tier: "priority"`)
    if (api === 'openai-responses' && (provider === 'openai' || isDirectOpenAIHost(baseUrl))) {
      return {
        target_kind: 'chat',
        engine_id: null,
        connection_id: connection.id,
        protocol: api,
        model_id: effectiveModel || null,
        source: 'openai_responses_protocol',
        billing,
        inherited_default: null,
        alternatives: { fast: [], ultrafast: [] },
        tiers: {
          standard: { status: 'supported', wireParam: 'service_tier', wireValue: 'default', label: '标准', style: 'priority' },
          fast: { status: 'unknown', wireParam: 'service_tier', wireValue: 'priority', label: '优先处理', style: 'priority', note: 'OpenAI API 支持 service_tier:"priority"（另行计费，结果以服务回报为准）' },
          ultrafast: { status: 'unsupported', label: 'Ultra', style: 'speed', reason: 'OpenAI API 不提供 Ultrafast 档位' },
        },
      };
    }

    // OpenRouter throughput routing
    if (provider === 'openrouter' || isOpenRouterHost(baseUrl)) {
      return {
        target_kind: 'chat',
        engine_id: null,
        connection_id: connection.id,
        protocol: api,
        model_id: effectiveModel || null,
        source: 'openrouter_routing',
        billing,
        inherited_default: null,
        alternatives: { fast: [], ultrafast: [] },
        tiers: {
          standard: { status: 'supported', wireParam: 'openrouter_throughput', wireValue: null, label: '标准', style: 'throughput' },
          fast: { status: 'supported', wireParam: 'openrouter_throughput', wireValue: 'throughput', label: '高速路由', style: 'throughput', note: '按吞吐量优先选择供应商，不承诺固定倍速' },
          ultrafast: { status: 'unsupported', label: 'Ultra', style: 'throughput', reason: 'OpenRouter 路由不提供固定 Ultrafast 档位' },
        },
      };
    }

    // Gemini Priority inference (if configured over Gemini endpoint)
    if (provider === 'google' || provider === 'gemini' || isGeminiHost(baseUrl)) {
      return {
        target_kind: 'chat',
        engine_id: null,
        connection_id: connection.id,
        protocol: api,
        model_id: effectiveModel || null,
        source: 'gemini_priority_protocol',
        billing,
        inherited_default: null,
        alternatives: { fast: [], ultrafast: [] },
        tiers: {
          standard: { status: 'supported', wireParam: 'service_tier', wireValue: 'standard', label: '标准', style: 'priority' },
          fast: { status: 'unknown', wireParam: 'service_tier', wireValue: 'priority', label: '优先处理', style: 'priority', note: 'Gemini Priority 推理（另行计费，结果以服务回报为准）' },
          ultrafast: { status: 'unsupported', label: 'Ultra', style: 'priority', reason: 'Gemini API 不提供 Ultrafast 档位' },
        },
      };
    }
  }

  return {
    target_kind: engineId ? 'engine' : 'chat',
    engine_id: engineId || null,
    connection_id: connection?.id || null,
    protocol: engineId ? 'bridge' : (connection?.api || 'unknown'),
    model_id: effectiveModel || null,
    source: 'unknown',
    billing,
    inherited_default: null,
    alternatives: { fast: [], ultrafast: [] },
    tiers: {
      standard: { status: 'supported', wireParam: null, wireValue: null, label: '标准', style: 'speed' },
      fast: { status: 'unsupported', label: 'Fast', style: 'speed', reason: '当前连接或工作引擎未声明支持的同模型加速协议' },
      ultrafast: { status: 'unsupported', label: 'Ultra', style: 'speed', reason: '当前连接或工作引擎未声明支持的 Ultrafast 协议' },
    },
  };
}

/**
 * Classifies a provider/engine error as an inference-speed eligibility/unsupported rejection.
 */
export function isSpeedEligibilityError(httpStatus, errorText) {
  const text = String(errorText || '').toLowerCase();
  if (!text) return false;
  const mentionsSpeed = /\b(service_tier|servicetier|ultrafast|fast\s*mode|priority\s*tier|speed\s*tier|unknown\s+parameter.*speed|invalid.*service_tier)\b/.test(text);
  if (!mentionsSpeed) return false;
  if (!httpStatus || [400, 403, 404, 422].includes(Number(httpStatus))) return true;
  return /unsupported|not\s+supported|not\s+available|not\s+eligible|invalid|unknown|permission|entitlement|plan/i.test(text);
}
