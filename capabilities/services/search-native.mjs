import { connectionModel, connectionRuntime, ModelCredentialStore, modelError, officialDeepSeekCompletions, readConnectionCatalog } from '../../bot/src/agent/connections.mjs';
import { renderSearchCitations } from './search-citations.mjs';
import { classifySearchError, createSearchEvidenceCollector } from './web-search-protocols.mjs';
import { validatePublicFallbackUrl } from './web-search-fallback.mjs';
import { formatUnavailableOptions } from './search-options.mjs';

const SEARCH_TIMEOUT_MS = 40_000;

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
        return isolatedPayload({ payload, serverTools, payloadPatch, adapter, isDeepSeekCompletions });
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

function observeToolResult({ result, platform, targetConn, toolKey, adapter }) {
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
  return ev;
}

function searchEvidenceError({ ev, source, query, url, targetConn, result, adapter, maxResults, toolKey, surface, internalEngineCall }) {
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
}

function successfulSearch({ ev, maxResults, source, query, url, targetConn, result, adapter }) {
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
}

function failedSearch({ isFreshBinding, error, source, query, url, targetConn, targetModelId, adapter, requestedConn, toolKey, internalEngineCall, surface, platform }) {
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

export async function executeNativeSearch({ targetEvaluation, url, platform, targetConn, source, query, targetModelId, recency, maxResults, context, toolKey, surface, internalEngineCall, requestedConn }) {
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

    const ev = observeToolResult({ result, platform, targetConn, toolKey, adapter });

    const failure = searchEvidenceError({ ev, source, query, url, targetConn, result, adapter, maxResults, toolKey, surface, internalEngineCall });
    if (failure) return failure;

    return successfulSearch({ ev, maxResults, source, query, url, targetConn, result, adapter });
  } catch (error) {
    return failedSearch({ isFreshBinding, error, source, query, url, targetConn, targetModelId, adapter, requestedConn, toolKey, internalEngineCall, surface, platform });
  }
}

function isolatedPayload({ payload, serverTools, payloadPatch, adapter, isDeepSeekCompletions }) {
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
}
