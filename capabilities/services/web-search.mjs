import {
  connectionModel, connectionRuntime, ModelCredentialStore, modelError,
  officialDeepSeekCompletions, readConnectionCatalog,
} from '../../bot/src/agent/connections.mjs';
import { reject } from '../platform/contract.mjs';
import { renderSearchCitations } from './search-citations.mjs';
import {
  classifySearchError, createSearchEvidenceCollector, isVerifiedNativeToolRecord,
  resolveEffectiveConnectionEndpoint, resolveNativeSearchAdapter,
} from './web-search-protocols.mjs';

export { isVerifiedNativeToolRecord };
import {
  BASIC_FALLBACK_ENDPOINT, BASIC_FALLBACK_PROVIDER, runBasicFallbackSearch,
  validatePublicFallbackUrl,
} from './web-search-fallback.mjs';

const SEARCH_TIMEOUT_MS = 40_000;
const AVAILABILITY_COOLDOWN_MS = {
  rate_limited: 2 * 60_000,
  timeout: 60_000,
  network_error: 60_000,
  quota_exhausted: 10 * 60_000,
  auth_failed: 10 * 60_000,
};

function cleanQuery(raw) {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > 500) reject('invalid_arguments', 'web_search query must be 1–500 characters');
  return s;
}

function cleanOptionalUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') reject('invalid_arguments', 'web_search url must be a string');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) reject('invalid_arguments', 'web_search url must start with http:// or https://');
  return trimmed;
}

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

function evaluateToolBinding(conn, modelId, source, { profile, searchRouting, thinkingLevel = null, hasCustomTools = true }) {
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

function buildIsolatedSearchPrompt({ query, source, url, recency, maxResults }) {
  const recencyLine = recency ? `优先聚焦时间范围：${recency}。` : '';
  const limitLine = `最多整理 ${maxResults} 条最直接相关的结果，每条必须附真实来源 URL、标题与发布时间（若可得）。`;
  if (url) {
    return `请读取指定公开网页并回答问题：${url}\n问题：${query}\n${recencyLine}严禁编造链接或内容；如无法打开该网页请如实说明。`;
  }
  if (source === 'x') {
    return `请使用原生 X 搜索工具实时检索 X (Twitter) 原帖：${query}\n${recencyLine}${limitLine}严禁编造链接或凭记忆猜帖子；若未查到明确原帖请如实说明。`;
  }
  return `请使用原生联网搜索工具实时检索公开网页信息：${query}\n${recencyLine}${limitLine}严禁编造链接；每条关键结论保留来源 URL，并区分已核实与未核实信息。`;
}

async function callNativeSearchViaPiSdk(conn, modelId, adapter, {
  catalogPath, query, source, url, recency, maxResults, signal,
}) {
  const effectiveModelId = modelId || conn.model;
  const connWithModel = {
    ...conn,
    model: effectiveModelId,
    connectionStore: catalogPath,
  };
  const model = connectionModel(connWithModel, { visionStatus: null });
  const credStore = new ModelCredentialStore(catalogPath);
  const runtime = connectionRuntime(connWithModel, credStore, model);
  const includeReadUrl = Boolean(url && adapter.supportsReadUrl);
  const serverTools = typeof adapter.serverTools === 'function' ? adapter.serverTools({ includeReadUrl, maxUses: 3 }) : [];
  const payloadPatch = typeof adapter.payloadPatch === 'function' ? adapter.payloadPatch() : null;
  const collector = createSearchEvidenceCollector({ protocol: adapter.evidenceProtocol, source });

  const isCodex = model.api === 'openai-codex-responses';
  const isDeepSeekCompletions = officialDeepSeekCompletions(connWithModel, model.api, model.baseUrl);
  const promptText = buildIsolatedSearchPrompt({ query, source, url, recency, maxResults });
  const systemPrompt = source === 'x'
    ? 'You are a factual X (Twitter) search assistant. Always execute the native x_search tool and report exact post URLs, dates, and unverified gaps honestly.'
    : 'You are a factual web search assistant. Always execute the native web search tool and report exact source URLs, titles, dates, and unverified gaps honestly.';

  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let httpStatus = 0;
  let rawErrorText = '';
  const stream = runtime.models.streamSimple(
    model,
    {
      systemPrompt,
      messages: [{ role: 'user', content: [{ type: 'text', text: promptText }], timestamp: Date.now() }],
    },
    {
      signal: requestSignal,
      timeoutMs: SEARCH_TIMEOUT_MS + 1000,
      maxRetries: 0,
      ...(isCodex ? { transport: 'auto' } : {}),
      sessionId: `summon-search-${conn.id}`,
      onProviderStreamEvent: async event => {
        collector.observeStreamEvent(event);
      },
      onPayload: async payload => {
        const next = { ...payload };
        // Strictly isolated single-turn call: zero custom function tools!
        if (serverTools.length) {
          next.tools = serverTools;
        } else {
          delete next.tools;
        }
        if (payloadPatch) Object.assign(next, payloadPatch);
        if (Array.isArray(adapter.include) && adapter.include.length) {
          next.include = [...new Set([...(Array.isArray(next.include) ? next.include : []), ...adapter.include])];
        }
        if (isDeepSeekCompletions) {
          delete next.reasoning_effort;
          next.thinking = { type: 'disabled' };
        }
        return next;
      },
      fetch: async (input, init) => {
        const res = await fetch(input, { ...init, redirect: 'error' });
        httpStatus = res.status;
        if (!res.ok) {
          const clone = res.clone();
          rawErrorText = await clone.text().catch(() => '');
        }
        return res;
      },
    },
  );

  const message = await stream.result();
  if (message?.stopReason === 'error' || message?.stopReason === 'aborted') {
    const errMsg = rawErrorText || message?.errorMessage || `HTTP ${httpStatus || 0}`;
    const err = new Error(modelError(errMsg));
    err.httpStatus = httpStatus || 0;
    throw err;
  }

  const finalText = (message?.content || [])
    .filter(p => p?.type === 'text' && typeof p.text === 'string')
    .map(p => p.text)
    .join('\n\n');

  const evidence = collector.finalize(finalText);
  return { text: renderSearchCitations(finalText, evidence.structured_citations).trim(), evidence,
    model: effectiveModelId, api: model.api, baseUrl: model.baseUrl };
}

function formatUnavailableOptions(surface, { internalEngineCall = false } = {}) {
  const out = {};
  if (!internalEngineCall && surface.dispatchable_work_engines.length) {
    out.available_work_engines = surface.dispatchable_work_engines;
  }
  if (surface.other_search_connections.length) {
    out.other_search_connections = surface.other_search_connections;
  }
  out.basic_fallback_eligible = !internalEngineCall && surface.basic_fallback.eligible;
  if (surface.basic_fallback.reason) out.basic_fallback_reason = surface.basic_fallback.reason;
  return out;
}

export async function runWebSearch(platform, args = {}, context = null) {
  const query = cleanQuery(args.query);
  const source = args.source === 'x' ? 'x' : 'web';
  const url = cleanOptionalUrl(args.url);
  const recency = typeof args.recency === 'string' ? args.recency.trim().slice(0, 64) : '';
  const maxResults = Math.max(1, Math.min(10, Number.isSafeInteger(args.max_results) ? args.max_results : 5));
  const requestedConn = typeof (args.connection ?? args.connection_id) === 'string'
    ? String(args.connection ?? args.connection_id).trim()
    : '';
  const toolKey = source === 'x' ? 'x_search' : 'web_search';
  const internalEngineCall = Boolean(context?.internalEngineCall);

  let catalog;
  try { catalog = readConnectionCatalog(platform.models.path); }
  catch {
    return {
      ok: false,
      source,
      query,
      degraded: true,
      tool_executed: false,
      code: 'no_model_catalog',
      message: '未读取到宿主机模型连接目录，无法发起联网搜索。',
    };
  }

  const boundModel = context?.boundModel || null;
  const surface = resolveSearchSurface(platform, {
    connectionId: boundModel?.connection_id || null,
    modelId: boundModel?.model_id || null,
    thinkingLevel: boundModel?.thinking_level ?? null,
    hasCustomTools: false,
    catalog,
  });
  const configured = (catalog.connections || []).filter(conn => platform.models.isConfigured(conn));
  const routingRule = catalog.searchRouting?.[toolKey] || {};
  const disableSet = new Set(Array.isArray(routingRule.disable) ? routingRule.disable : []);

  let targetConn = null;
  let targetModelId = null;

  if (requestedConn) {
    targetConn = configured.find(c => c.id === requestedConn) || null;
    if (!targetConn) {
      const nameMatches = configured.filter(c => c.name?.toLowerCase() === requestedConn.toLowerCase());
      if (nameMatches.length > 1) {
        return {
          ok: false,
          source,
          query,
          requested_connection: requestedConn,
          degraded: true,
          tool_executed: false,
          code: 'ambiguous_connection',
          message: `存在多个同名连接「${requestedConn}」，为避免误扣错账号已停止调用，请改用精确的 connection ID。`,
          matched_connections: nameMatches.map(c => ({ id: c.id, name: c.name, kind: c.kind, model: c.model })),
        };
      }
      targetConn = nameMatches[0] || null;
    }
    if (!targetConn) {
      return {
        ok: false,
        source,
        query,
        requested_connection: requestedConn,
        degraded: true,
        tool_executed: false,
        code: 'connection_not_found',
        message: `未找到已配置的模型连接「${requestedConn}」，已按要求直接返回、未自动切换其他账号。`,
        ...formatUnavailableOptions(surface, { internalEngineCall }),
      };
    }
    if (disableSet.has(targetConn.id)) {
      return {
        ok: false,
        source,
        query,
        provider_connection_id: targetConn.id,
        provider_connection_name: targetConn.name,
        degraded: true,
        tool_executed: false,
        code: 'blocked_by_search_routing',
        message: `指定连接「${targetConn.name}」（${targetConn.id}）已在搜索路由 searchRouting.${toolKey}.disable 中禁用；已遵守用户禁用设置，未执行调用或切换其他账号。如需放行请通过 manage_settings({ action: "set_model_routing", search_routing: ... }) 调整。`,
        ...formatUnavailableOptions(surface, { internalEngineCall }),
      };
    }
    targetModelId = (boundModel?.connection_id === targetConn.id && boundModel?.model_id)
      ? boundModel.model_id
      : targetConn.model;
  } else {
    // Strictly bind to the current turn's connection & model — NEVER iterate over other accounts!
    const currentId = surface.current_model.connection_id;
    targetConn = currentId ? configured.find(c => c.id === currentId) || null : null;
    targetModelId = surface.current_model.model_id || targetConn?.model || null;
  }

  // If no explicit connection was pinned, evaluate the bound model's native search capability.
  const targetEvaluation = targetConn
    ? evaluateToolBinding(targetConn, targetModelId, source, {
        profile: platform.capabilityProfile?.refreshConnections?.({ write: false }) || { connections: {} },
        searchRouting: catalog.searchRouting || {},
        hasCustomTools: false,
      })
    : null;

  if (requestedConn && (!targetEvaluation || !targetEvaluation.usable)) {
    const reasonCode = targetEvaluation?.mode === 'no_adapter'
      ? 'adapter_unavailable'
      : targetEvaluation?.mode === 'temporarily_unavailable'
        ? 'temporarily_unavailable'
        : targetEvaluation?.mode === 'unsupported'
          ? 'connection_unsupported'
          : 'search_unavailable';
    return {
      ok: false,
      source,
      query,
      provider_connection_id: targetConn.id,
      provider_connection_name: targetConn.name,
      model: targetModelId,
      degraded: true,
      tool_executed: false,
      code: reasonCode,
      capability_status: targetEvaluation?.status || 'unknown',
      ...(targetEvaluation?.availability ? { availability: targetEvaluation.availability } : {}),
      ...(targetEvaluation?.cooldown_until ? { cooldown_until: targetEvaluation.cooldown_until } : {}),
      message: reasonCode === 'adapter_unavailable'
        ? `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）本机暂未实现该协议的原生 ${toolKey} 适配器（能力状态保持未知）；已直接返回，未静默切换其他账号。`
        : reasonCode === 'temporarily_unavailable'
          ? `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）当前处于临时不可用冷却期（${targetEvaluation.availability}${targetEvaluation.availability_error ? `：${targetEvaluation.availability_error}` : ''}，预计冷却至 ${targetEvaluation.cooldown_until}）；已保留原有能力状态并直接返回，未静默切换其他账号。`
          : `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）不支持原生 ${toolKey}；已直接返回，未静默切换其他账号。`,
      ...formatUnavailableOptions(surface, { internalEngineCall }),
    };
  }

  // Current bound connection is disabled by user searchRouting.
  // If basic fallback is explicitly eligible (source === 'web', not internalEngineCall, zero work engines, fallback not disabled),
  // fall through cleanly to basic fallback so resolveSearchSurface and runWebSearch stay strictly aligned.
  if (!requestedConn && targetEvaluation?.mode === 'disabled' && !(source === 'web' && !internalEngineCall && surface.basic_fallback.eligible)) {
    return {
      ok: false,
      source,
      query,
      provider_connection_id: targetConn.id,
      provider_connection_name: targetConn.name,
      model: targetModelId,
      degraded: true,
      tool_executed: false,
      code: 'blocked_by_search_routing',
      message: `当前绑定连接「${targetConn.name}」（${targetConn.id}）已在 searchRouting.${toolKey}.disable 中禁用；已遵守用户设置，未自动切换到其他账号。${!internalEngineCall && surface.dispatchable_work_engines.length ? '可直接派发已启用的工作引擎联网查证。' : ''}`,
      ...formatUnavailableOptions(surface, { internalEngineCall }),
    };
  }

  // If current bound connection+model has a usable native search adapter, run isolated native search on it ONLY.
  if (targetConn && targetEvaluation?.usable && targetEvaluation.adapterObject) {
    const adapter = targetEvaluation.adapterObject;
    if (url) {
      const check = validatePublicFallbackUrl(url);
      if (!check.ok) {
        return {
          ok: false,
          source,
          query,
          url,
          degraded: true,
          tool_executed: false,
          code: check.reason,
          message: check.message,
        };
      }
    }
    const startGen = platform.capabilityProfile?.connectionGeneration?.(targetConn.id) ?? 0;
    const isFreshBinding = () => {
      try {
        if ((platform.capabilityProfile?.connectionGeneration?.(targetConn.id) ?? 0) !== startGen) return false;
        const latest = readConnectionCatalog(platform.models.path);
        const live = latest.connections.find(c => c.id === targetConn.id);
        return Boolean(live && platform.models.isConfigured(live));
      } catch {
        return false;
      }
    };

    try {
      const result = await callNativeSearchViaPiSdk(targetConn, targetModelId, adapter, {
        catalogPath: platform.models.path,
        query,
        source,
        url,
        recency,
        maxResults,
        signal: context?.signal || null,
      });

      // If credentials, endpoint, or authorization changed/revoked mid-flight, discard late results immediately.
      if (!isFreshBinding()) {
        return {
          ok: false,
          channel: 'native_search',
          source,
          query,
          ...(url ? { url } : {}),
          provider_connection_id: targetConn.id,
          provider_connection_name: targetConn.name,
          model: targetModelId,
          adapter: adapter.id,
          degraded: true,
          tool_executed: false,
          tool_execution_status: 'discarded',
          evidence_status: 'connection_changed',
          code: 'connection_revoked_or_changed',
          message: `搜索执行期间连接「${targetConn.name}」的授权、凭据或配置已变更/撤销，已按安全边界丢弃旧请求结果且未更新能力档案。`,
        };
      }

      const ev = result.evidence;
      if (ev.tool_execution_status === 'completed' && !ev.tool_error) {
        platform.capabilityProfile?.markConnectionNativeTool?.(targetConn.id, toolKey, {
          status: 'supported',
          model: result.model,
          api: result.api,
          base_url: result.baseUrl,
          adapter: adapter.id,
          method: adapter.mode === 'isolated_only' ? 'isolated' : 'inline',
          availability: 'available',
          evidence: 'tool_execution',
        });
      } else if (ev.tool_error) {
        platform.capabilityProfile?.markConnectionNativeTool?.(targetConn.id, toolKey, {
          model: result.model,
          api: result.api,
          base_url: result.baseUrl,
          adapter: adapter.id,
          availability: 'unknown',
          availability_error: String(ev.tool_error).slice(0, 120),
        });
      }

      if (ev.tool_error) {
        return {
          ok: false,
          channel: 'native_search',
          source,
          query,
          ...(url ? { url } : {}),
          provider_connection_id: targetConn.id,
          provider_connection_name: targetConn.name,
          provider: targetConn.provider || targetConn.kind,
          api: result.api,
          model: result.model,
          adapter: adapter.id,
          tool_executed: Boolean(ev.tool_executed),
          tool_execution_status: 'error',
          tool_calls: ev.tool_calls,
          evidence_status: 'tool_error',
          code: 'provider_search_tool_error',
          degraded: true,
          summary: result.text,
          structured_citations: ev.structured_citations.slice(0, maxResults),
          citations: ev.structured_citations.slice(0, maxResults),
          ...(ev.text_urls.length ? { text_urls: ev.text_urls } : {}),
          message: `连接「${targetConn.name}」的原生 ${toolKey} 服务端工具返回错误（${ev.tool_error}）。`,
          ...formatUnavailableOptions(surface, { internalEngineCall }),
        };
      }

      // HTTP 200 without confirmed server search completion -> DO NOT treat as verified search!
      if (!ev.tool_executed) {
        const isIncomplete = ev.tool_execution_status === 'in_progress';
        return {
          ok: false,
          channel: 'native_search',
          source,
          query,
          ...(url ? { url } : {}),
          provider_connection_id: targetConn.id,
          provider_connection_name: targetConn.name,
          provider: targetConn.provider || targetConn.kind,
          api: result.api,
          model: result.model,
          adapter: adapter.id,
          tool_executed: false,
          tool_execution_status: ev.tool_execution_status || 'not_observed',
          tool_calls: ev.tool_calls || [],
          evidence_status: ev.evidence_status || 'unverified_text_only',
          code: isIncomplete ? 'search_incomplete' : 'search_not_executed',
          degraded: true,
          summary: result.text,
          structured_citations: ev.structured_citations.slice(0, maxResults),
          citations: ev.structured_citations.slice(0, maxResults),
          ...(ev.text_urls.length ? { text_urls: ev.text_urls } : {}),
          message: isIncomplete
            ? `连接「${targetConn.name}」（${result.model}）观测到原生 ${toolKey} 启动但未收到完成事件或结果，无法确认搜索完成，能力状态保持不变。${!internalEngineCall && surface.dispatchable_work_engines.length ? '建议直接派发工作引擎查证。' : ''}`
            : `连接「${targetConn.name}」（${result.model}）返回了文本，但未观测到服务端原生 ${toolKey} 执行完成事件或搜索用量；不能确认实际执行了联网检索，能力状态保持未知。${!internalEngineCall && surface.dispatchable_work_engines.length ? '建议直接派发工作引擎查证。' : ''}`,
          ...formatUnavailableOptions(surface, { internalEngineCall }),
        };
      }

      const structuredCitations = ev.structured_citations.slice(0, maxResults);
      let degraded = false;
      let warning = null;
      if (ev.evidence_status === 'executed_no_x_post_citations') {
        degraded = true;
        warning = '服务端已执行 x_search，但未返回可验证的 x.com/twitter.com 原帖结构化引用；普通网页命中不能充当 X 原帖，请如实说明未核实项或改派支持 X 检索的工作引擎。';
      } else if (ev.evidence_status === 'executed_no_structured_citations') {
        degraded = true;
        warning = '服务端已执行原生搜索，但未返回结构化来源引用（若正文含网址已单列在 text_urls，未经结构化引用核实）。';
      }

      return {
        ok: true,
        channel: 'native_search',
        source,
        query,
        ...(url ? { url } : {}),
        provider_connection_id: targetConn.id,
        provider_connection_name: targetConn.name,
        provider: targetConn.provider || targetConn.kind,
        api: result.api,
        model: result.model,
        adapter: adapter.id,
        tool_executed: true,
        tool_execution_status: 'completed',
        tool_calls: ev.tool_calls,
        evidence_status: ev.evidence_status,
        summary: result.text,
        structured_citations: structuredCitations,
        citations: structuredCitations,
        ...(ev.text_urls.length ? { text_urls: ev.text_urls } : {}),
        degraded,
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      if (!isFreshBinding()) {
        return {
          ok: false,
          channel: 'native_search',
          source,
          query,
          ...(url ? { url } : {}),
          provider_connection_id: targetConn.id,
          provider_connection_name: targetConn.name,
          model: targetModelId,
          adapter: adapter.id,
          degraded: true,
          tool_executed: false,
          tool_execution_status: 'discarded',
          evidence_status: 'connection_changed',
          code: 'connection_revoked_or_changed',
          message: `搜索执行期间连接「${targetConn.name}」的授权、凭据或配置已变更/撤销，已丢弃旧请求结果且未更新能力档案。`,
        };
      }
      const status = error?.httpStatus || 0;
      const msg = modelError(error?.message || 'search_failed').slice(0, 300);
      const classified = classifySearchError(status, msg, error);
      if (classified.capabilityStatus === 'unsupported') {
        platform.capabilityProfile?.markConnectionNativeTool?.(targetConn.id, toolKey, {
          status: 'unsupported',
          model: targetModelId,
          adapter: adapter.id,
          evidence: 'protocol_rejected',
          error_code: status ? `http_${status}` : 'unsupported',
        });
        platform.nerves?.onCapabilityFailure?.('native_tool', `${targetConn.id}:${toolKey}`, status || 'unsupported', msg, { model: targetModelId });
      } else if (classified.availability) {
        // Transient / auth / quota / rate-limit error: preserve known capability status, record current availability only!
        platform.capabilityProfile?.markConnectionNativeTool?.(targetConn.id, toolKey, {
          model: targetModelId,
          adapter: adapter.id,
          availability: classified.availability,
          availability_error: msg.slice(0, 140),
        });
      }
      return {
        ok: false,
        channel: 'native_search',
        source,
        query,
        ...(url ? { url } : {}),
        provider_connection_id: targetConn.id,
        provider_connection_name: targetConn.name,
        model: targetModelId,
        adapter: adapter.id,
        tool_executed: false,
        tool_execution_status: 'not_observed',
        evidence_status: 'tool_error',
        degraded: true,
        code: requestedConn ? 'pinned_connection_failed' : (classified.kind || 'native_search_failed'),
        availability: classified.availability || 'unknown',
        http_status: status || null,
        message: requestedConn
          ? `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）调用失败（${msg}）；已直接返回，未静默切换其他账号。`
          : `当前绑定连接「${targetConn.name}」（${targetModelId}）原生 ${toolKey} 调用失败（${msg}）；未自动切换到其他账号。${!internalEngineCall && surface.dispatchable_work_engines.length ? '可直接派发已启用的工作引擎继续查证。' : ''}`,
        ...formatUnavailableOptions(surface, { internalEngineCall }),
      };
    }
  }

  // Work engines calling host internal native-search MUST NEVER trigger engine re-dispatch or basic fallback recursion.
  if (internalEngineCall) {
    return {
      ok: false,
      source,
      query,
      ...(targetConn ? { provider_connection_id: targetConn.id, provider_connection_name: targetConn.name, model: targetModelId } : {}),
      degraded: true,
      tool_executed: false,
      code: 'native_search_unavailable',
      message: `宿主当前聊天连接不支持原生 ${toolKey}；工作引擎应直接使用自身的搜索、网页读取或命令行工具，禁止经宿主入口再次派工。`,
      ...(surface.other_search_connections.length ? { other_search_connections: surface.other_search_connections } : {}),
    };
  }

  // Basic keyless fallback: strictly ONLY for source:"web" when current model has no native search AND zero dispatchable work engines exist!
  if (source === 'web' && surface.basic_fallback.eligible) {
    return await runBasicFallbackSearch({
      query,
      url,
      maxResults,
      signal: context?.signal || null,
    });
  }

  // Current model has no usable native search, and either work engines are available or source is 'x'.
  const hasEngines = surface.dispatchable_work_engines.length > 0;
  const engineNames = surface.dispatchable_work_engines.map(e => e.id).join(' / ');
  const isTempUnavailable = targetEvaluation?.mode === 'temporarily_unavailable';
  const reasonDetail = isTempUnavailable
    ? `当前处于临时不可用冷却期：${targetEvaluation.availability}${targetEvaluation.cooldown_until ? `，预计至 ${targetEvaluation.cooldown_until}` : ''}`
    : targetEvaluation?.mode === 'no_adapter'
      ? '本机缺少该协议适配器，能力保持未知'
      : '不支持或未配置';
  const message = source === 'x'
    ? (hasEngines
        ? `当前聊天模型「${targetModelId || '未绑定'}」原生 x_search 暂不可用（${reasonDetail}）；可直接派发已启用的工作引擎（${engineNames}）查证，或仅在用户授权时显式指定支持 X 搜索的连接（connection）。`
        : `当前聊天模型原生 x_search 暂不可用（${reasonDetail}），且本机无可用工作引擎（基础公开网页搜索不可替代 X 原帖检索）；请接入 Grok/xAI 连接、等待恢复或启用相应工作引擎。`)
    : (hasEngines
        ? `当前聊天模型「${targetModelId || '未绑定'}」无可用原生 web_search（${reasonDetail}）；本机已启用工作引擎（${engineNames}）默认可直接承接联网任务，请直接调用 open_session 派工，勿尝试基础兜底或静默消费其他账号。`
        : `当前聊天模型无可用原生 web_search（${reasonDetail}），且本机无可用工作引擎或基础搜索已禁用，当前无法联网，请如实告知用户并引导配置支持搜索的模型或工作引擎。`);

  return {
    ok: false,
    source,
    query,
    ...(targetConn ? { provider_connection_id: targetConn.id, provider_connection_name: targetConn.name, model: targetModelId } : {}),
    degraded: true,
    tool_executed: false,
    code: isTempUnavailable
      ? 'temporarily_unavailable'
      : targetEvaluation?.mode === 'no_adapter'
        ? 'adapter_unavailable'
        : 'search_unavailable',
    capability_status: targetEvaluation?.status || 'unknown',
    ...(targetEvaluation?.availability ? { availability: targetEvaluation.availability } : {}),
    ...(targetEvaluation?.cooldown_until ? { cooldown_until: targetEvaluation.cooldown_until } : {}),
    message,
    ...formatUnavailableOptions(surface, { internalEngineCall }),
  };
}
