import { readConnectionCatalog } from '../../bot/src/agent/connections.mjs';
import { isVerifiedNativeToolRecord, resolveEffectiveConnectionEndpoint, resolveNativeSearchAdapter } from './web-search-protocols.mjs';
import { BASIC_FALLBACK_ENDPOINT, BASIC_FALLBACK_PROVIDER } from './web-search-fallback.mjs';

const AVAILABILITY_COOLDOWN_MS = {
  rate_limited: 2 * 60_000,
  timeout: 60_000,
  network_error: 60_000,
  quota_exhausted: 10 * 60_000,
  auth_failed: 10 * 60_000,
};

export function supportsSearchSource(conn, source = 'web', modelId = null, options = {}) {
  return Boolean(resolveNativeSearchAdapter(conn, modelId ?? conn?.model ?? null, source, options));
}

function readToolRecordFromProfile(profile, conn, modelId, toolKey) {
  if (!conn) return null;
  const entry = profile?.connections?.[conn.id];
  if (!entry) return null;
  const effModel = modelId || conn.model || '';
  if (effModel && entry.model_tools?.[effModel]?.[toolKey]) {
    return entry.model_tools[effModel][toolKey];
  }
  const top = entry.native_tools?.[toolKey];
  if (top && (!top.model || !effModel || top.model === effModel)) {
    return top;
  }
  return null;
}

export function evaluateToolBinding(conn, modelId, source, { profile, searchRouting, thinkingLevel = null, hasCustomTools = true }) {
  const toolKey = source === 'x' ? 'x_search' : 'web_search';
  if (!conn) {
    return {
      toolKey,
      source,
      status: 'unknown',
      mode: 'unconfigured',
      usable: false,
      adapter: null,
      availability: 'unknown',
      evidence: 'none',
      checked_at: null,
      inline_with_tools: 'unknown',
      inline_reason: 'no_bound_connection',
    };
  }
  const eff = resolveEffectiveConnectionEndpoint(conn, modelId);
  const effModel = eff.modelId || conn.model || '';
  const routingRule = searchRouting?.[toolKey] || {};
  const disabledByRouting = Array.isArray(routingRule.disable) && routingRule.disable.includes(conn.id);
  const cached = readToolRecordFromProfile(profile, conn, effModel, toolKey);
  const verifiedSupported = isVerifiedNativeToolRecord(cached);
  const adapter = resolveNativeSearchAdapter(conn, effModel, source, { verifiedSupported });
  const cachedStatus = cached?.status || (source === 'x' && !adapter ? 'unsupported' : 'unknown');
  const availability = disabledByRouting ? 'disabled' : (cached?.availability || 'unknown');
  const evidence = cached?.evidence || (adapter ? 'none' : 'no_adapter');
  const inlineWithTools = cached?.inline_with_tools
    || (adapter?.requiresThinkingForInlineWithTools ? 'requires_thinking' : adapter?.mode === 'isolated_only' ? 'unsupported' : 'unknown');
  const thinkingOn = typeof thinkingLevel === 'string'
    && thinkingLevel.trim() !== ''
    && !['off', 'disabled', 'none'].includes(thinkingLevel.trim().toLowerCase());

  const unavailable = unavailableBinding({ disabledByRouting, adapter, cachedStatus, toolKey, source, conn, effModel, eff, evidence, cached, inlineWithTools, availability });
  if (unavailable) return unavailable;

  const cooling = cooldownBinding({ cached, toolKey, source, conn, effModel, eff, cachedStatus, adapter, evidence, inlineWithTools });
  if (cooling) return cooling;

  let mode = 'inline';
  let inlineReason = null;
  if (adapter.mode === 'isolated_only') {
    mode = 'isolated';
    inlineReason = 'isolated_only_protocol';
  } else if (inlineWithTools === 'unsupported') {
    mode = 'isolated';
    inlineReason = 'mixed_tools_unsupported';
  } else if (hasCustomTools && (adapter.requiresThinkingForInlineWithTools || inlineWithTools === 'requires_thinking') && !thinkingOn) {
    mode = 'isolated';
    inlineReason = 'requires_thinking_for_mixed_tools';
  }

  return {
    toolKey,
    source,
    connection_id: conn.id,
    model_id: effModel,
    api: eff.api,
    base_url: eff.baseUrl,
    status: cachedStatus,
    mode,
    usable: true,
    adapter: adapter.id,
    adapterObject: adapter,
    availability,
    ...(cached?.availability_error ? { availability_error: cached.availability_error } : {}),
    ...(cached?.availability_at ? { availability_at: cached.availability_at } : {}),
    evidence,
    checked_at: cached?.checked_at || null,
    inline_with_tools: inlineWithTools,
    ...(inlineReason ? { inline_reason: inlineReason } : {}),
  };
}

/**
 * Single authoritative resolver for search capabilities, tool exposure, workbench facts,
 * inline native search injection, and basic fallback eligibility.
 */
export function resolveSearchSurface(platform, {
  connectionId = null,
  modelId = null,
  thinkingLevel = null,
  hasCustomTools = true,
  purpose = 'conversation',
  catalog: preloadedCatalog = null,
} = {}) {
  let catalog = preloadedCatalog;
  if (!catalog) {
    try { catalog = platform.models?.catalog?.() || readConnectionCatalog(platform.models?.path); }
    catch { catalog = null; }
  }
  const profile = platform.capabilityProfile?.refreshConnections?.({ write: false }) || { connections: {} };
  const configured = (catalog?.connections || []).filter(c => platform.models?.isConfigured?.(c));
  const searchRouting = catalog?.searchRouting || {};

  const fallbackSlot = catalog?.roleRouting?.[purpose] || catalog?.roleRouting?.conversation || null;
  const resolvedConnId = connectionId || fallbackSlot?.connection_id || catalog?.activeId || null;
  const currentConn = resolvedConnId ? configured.find(c => c.id === resolvedConnId) || null : null;
  const currentModelId = modelId
    || (currentConn && fallbackSlot?.connection_id === currentConn.id ? fallbackSlot.model : null)
    || currentConn?.model
    || '';

  const currentWeb = evaluateToolBinding(currentConn, currentModelId, 'web', {
    profile, searchRouting, thinkingLevel, hasCustomTools,
  });
  const currentX = evaluateToolBinding(currentConn, currentModelId, 'x', {
    profile, searchRouting, thinkingLevel, hasCustomTools,
  });

  // Enabled and available work engines are default web-capable; never filter by search history or tool lists.
  const { dispatchableWorkEngines, otherSearchConnections, basicFallbackEligible, basicFallbackReason } = searchAlternatives({ platform, configured, searchRouting, currentWeb, currentConn, profile });

  const { inlineTools, inlineInclude } = inlineSearchTools(currentWeb, currentX);

  return {
    current_model: {
      connection_id: currentConn?.id || null,
      connection_name: currentConn?.name || null,
      kind: currentConn?.kind || null,
      provider: currentConn?.provider || currentConn?.kind || null,
      model_id: currentModelId || null,
      api: currentWeb.api || null,
      base_url: currentWeb.base_url || null,
      configured: Boolean(currentConn),
      web_search: currentWeb,
      x_search: currentX,
    },
    inline_native: {
      active: inlineTools.length > 0,
      has_web: inlineTools.some(item => item.source === 'web'),
      has_x: inlineTools.some(item => item.source === 'x'),
      tools: inlineTools,
      include: [...inlineInclude],
    },
    dispatchable_work_engines: dispatchableWorkEngines,
    other_search_connections: otherSearchConnections,
    basic_fallback: {
      eligible: basicFallbackEligible,
      provider: BASIC_FALLBACK_PROVIDER,
      endpoint: BASIC_FALLBACK_ENDPOINT,
      ...(basicFallbackReason ? { reason: basicFallbackReason } : {}),
      ...(basicFallbackEligible ? {
        note: '当前聊天模型无可用原生搜索且本机无可用工作引擎，可经 web_search 使用免 Key 基础公开网页搜索兜底（仅用于公开信息、初始问答与查阅工作引擎安装说明；不得发送私密上下文或带签名链接，不用于深度调查或 X 原帖）。',
      } : {}),
    },
  };
}

function unavailableBinding({ disabledByRouting, adapter, cachedStatus, toolKey, source, conn, effModel, eff, evidence, cached, inlineWithTools, availability }) {
  if (disabledByRouting) {
    return {
      toolKey,
      source,
      connection_id: conn.id,
      model_id: effModel,
      api: eff.api,
      base_url: eff.baseUrl,
      status: cachedStatus,
      mode: 'disabled',
      usable: false,
      disabled_by_routing: true,
      adapter: adapter?.id || null,
      adapterObject: adapter,
      availability: 'disabled',
      availability_error: 'blocked_by_search_routing',
      evidence,
      checked_at: cached?.checked_at || null,
      inline_with_tools: inlineWithTools,
      inline_reason: 'disabled_by_search_routing',
    };
  }
  if (!adapter) {
    return {
      toolKey,
      source,
      connection_id: conn.id,
      model_id: effModel,
      api: eff.api,
      base_url: eff.baseUrl,
      status: source === 'x' ? 'unsupported' : cachedStatus,
      mode: 'no_adapter',
      usable: false,
      adapter: null,
      adapterObject: null,
      availability,
      evidence: cached?.evidence || 'no_adapter',
      checked_at: cached?.checked_at || null,
      inline_with_tools: 'unsupported',
      inline_reason: 'no_adapter',
    };
  }
  if (cachedStatus === 'unsupported') {
    return {
      toolKey,
      source,
      connection_id: conn.id,
      model_id: effModel,
      api: eff.api,
      base_url: eff.baseUrl,
      status: 'unsupported',
      mode: 'unsupported',
      usable: false,
      adapter: adapter.id,
      adapterObject: adapter,
      availability,
      evidence: cached?.evidence || 'protocol_rejected',
      error_code: cached?.error_code || null,
      checked_at: cached?.checked_at || null,
      inline_with_tools: inlineWithTools,
      inline_reason: 'protocol_rejected',
    };
  }
}

function cooldownBinding({ cached, toolKey, source, conn, effModel, eff, cachedStatus, adapter, evidence, inlineWithTools }) {
  const cooldownMs = cached?.availability ? (AVAILABILITY_COOLDOWN_MS[cached.availability] || 0) : 0;
  const availTs = cached?.availability_at ? Date.parse(cached.availability_at) : NaN;
  const cooldownRemainingMs = (cooldownMs > 0 && Number.isFinite(availTs))
    ? (availTs + cooldownMs) - Date.now()
    : 0;
  if (cooldownRemainingMs > 0) {
    return {
      toolKey,
      source,
      connection_id: conn.id,
      model_id: effModel,
      api: eff.api,
      base_url: eff.baseUrl,
      status: cachedStatus,
      mode: 'temporarily_unavailable',
      usable: false,
      adapter: adapter.id,
      adapterObject: adapter,
      availability: cached.availability,
      ...(cached.availability_error ? { availability_error: cached.availability_error } : {}),
      availability_at: cached.availability_at,
      cooldown_until: new Date(availTs + cooldownMs).toISOString(),
      evidence,
      checked_at: cached?.checked_at || null,
      inline_with_tools: inlineWithTools,
      inline_reason: `temporarily_unavailable:${cached.availability}`,
    };
  }
}

function searchAlternatives({ platform, configured, searchRouting, currentWeb, currentConn, profile }) {
  const rawWorkEngines = typeof platform.workEngines === 'function'
    ? (platform.workEngines() || [])
    : (typeof platform.engines?.available === 'function' ? (platform.engines.available() || []) : []);
  const dispatchableWorkEngines = rawWorkEngines
    .filter(eng => eng && eng.available && !eng.runtime_error)
    .map(eng => ({
      id: eng.id,
      name: eng.name,
      default_web_capable: true,
    }));

  const otherSearchConnections = configured
    .filter(conn => !currentConn || conn.id !== currentConn.id)
    .map(conn => {
      const w = evaluateToolBinding(conn, conn.model, 'web', { profile, searchRouting, hasCustomTools: false });
      const x = evaluateToolBinding(conn, conn.model, 'x', { profile, searchRouting, hasCustomTools: false });
      if (!w.usable && !x.usable) return null;
      const preferWeb = Array.isArray(searchRouting.web_search?.prefer) && searchRouting.web_search.prefer.includes(conn.id);
      const preferX = Array.isArray(searchRouting.x_search?.prefer) && searchRouting.x_search.prefer.includes(conn.id);
      return {
        id: conn.id,
        name: conn.name,
        kind: conn.kind,
        model: conn.model,
        web_search: { status: w.status, usable: w.usable, availability: w.availability, ...(preferWeb ? { preferred: true } : {}) },
        x_search: { status: x.status, usable: x.usable, availability: x.availability, ...(preferX ? { preferred: true } : {}) },
        separate_account: true,
      };
    })
    .filter(Boolean);

  // Basic fallback requires ALL three conditions:
  // 1. User allows web search (not explicitly disabled via searchRouting.web_search.disable_fallback)
  // 2. Current bound chat model has no usable native web search
  // 3. Zero dispatchable work engines (missing search logs on enabled engines NEVER trigger fallback)
  const fallbackDisabledByUser = searchRouting.web_search?.disable_fallback === true;
  const basicFallbackEligible = !fallbackDisabledByUser
    && !currentWeb.usable
    && dispatchableWorkEngines.length === 0;

  let basicFallbackReason = null;
  if (fallbackDisabledByUser) basicFallbackReason = 'disabled_by_user';
  else if (currentWeb.usable) basicFallbackReason = 'current_model_native_available';
  else if (dispatchableWorkEngines.length > 0) basicFallbackReason = 'work_engines_available';
  return { dispatchableWorkEngines, otherSearchConnections, basicFallbackEligible, basicFallbackReason };
}

function inlineSearchTools(currentWeb, currentX) {
  const inlineTools = [];
  const inlineInclude = new Set();
  if (currentWeb.usable && currentWeb.mode === 'inline' && currentWeb.adapterObject) {
    for (const t of currentWeb.adapterObject.serverTools()) {
      inlineTools.push({ source: 'web', toolKey: 'web_search', adapter: currentWeb.adapterObject, tool: t });
    }
    for (const inc of (currentWeb.adapterObject.include || [])) inlineInclude.add(inc);
  }
  if (currentX.usable && currentX.mode === 'inline' && currentX.adapterObject) {
    for (const t of currentX.adapterObject.serverTools()) {
      inlineTools.push({ source: 'x', toolKey: 'x_search', adapter: currentX.adapterObject, tool: t });
    }
    for (const inc of (currentX.adapterObject.include || [])) inlineInclude.add(inc);
  }
  return { inlineTools, inlineInclude };
}
