import { isIP } from 'node:net';
import { redactText } from '../shared/redaction.mjs';

export const BASIC_FALLBACK_PROVIDER = 'parallel_mcp';
export const BASIC_FALLBACK_ENDPOINT = 'https://mcp.parallel.ai/mcp';
const MCP_PROTOCOL_VERSION = '2025-06-18';
const FALLBACK_TIMEOUT_MS = 30_000;

const PRIVATE_HOST_RE = /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|metadata\.google\.internal)$/i;
const SENSITIVE_QUERY_PARAM_RE = /^(?:sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|token|access_token|id_token|refresh_token|auth|authorization|apikey|api_key|key|secret|password|passwd|pwd|session|session_id|jwt|bearer|sas|sv|se|sp)$/i;
const EMBEDDED_URI_RE = /(?:https?|file|ftp):\/\/[^\s)\]"'<>]+/gi;
const BARE_IPV4_RE = /(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/g;
const BARE_LOCALHOST_RE = /(?:^|[\s"'`(@])localhost(?::\d+)?(?:\/|[\s"'`),;!?]|$)/i;
const BARE_IPV6_LOOPBACK_RE = /\[::1\](?::\d+)?/;
const LOCAL_FS_PATH_RE = /(?:^|[\s"'`(])(?:[A-Za-z]:\\[^\s"'`)]+|(?:\/Users\/|\/home\/|\/etc\/|\/var\/|\/private\/|\/root\/)[^\s"'`)]+)/;

function isPrivateOrLocalIp(rawHost) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').toLowerCase();
  const ver = isIP(host);
  if (ver === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (ver === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    if (host.startsWith('::ffff:')) return isPrivateOrLocalIp(host.slice(7));
    return false;
  }
  return false;
}

export function validatePublicFallbackUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'empty_url', message: 'URL 不能为空' };
  }
  let parsed;
  try { parsed = new URL(rawUrl.trim()); }
  catch { return { ok: false, reason: 'invalid_url', message: 'URL 格式无效' }; }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'non_http_url', message: '基础联网仅允许公开 HTTP(S) 链接' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'url_has_credentials', message: '拒绝向第三方搜索服务发送带鉴权凭据的链接' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host) || isPrivateOrLocalIp(host)) {
    return { ok: false, reason: 'private_or_local_url', message: '拒绝向第三方搜索服务发送本机或内网地址' };
  }
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
      return { ok: false, reason: 'signed_or_private_url', message: `拒绝向第三方搜索服务发送可能带签名或令牌的参数（${key}）` };
    }
  }
  return { ok: true, url: parsed.toString() };
}

export function sanitizePublicFallbackQuery(rawQuery) {
  const clean = String(rawQuery || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return {
      ok: false,
      reason: 'empty_query',
      message: '查询词不能为空。',
    };
  }
  const redacted = redactText(clean);
  if (!redacted || redacted !== clean) {
    return {
      ok: false,
      reason: 'query_contains_sensitive_material',
      message: '查询词包含疑似凭据或敏感令牌，已拒绝发送到第三方基础搜索服务。',
    };
  }
  for (const m of clean.matchAll(EMBEDDED_URI_RE)) {
    const candidate = m[0].replace(/[.,;:!?。，；！？]+$/, '');
    const check = validatePublicFallbackUrl(candidate);
    if (!check.ok) {
      return {
        ok: false,
        reason: check.reason,
        message: `查询词包含受限链接（${check.message}），已拒绝发送到第三方基础搜索服务。`,
      };
    }
  }
  if (BARE_LOCALHOST_RE.test(clean) || BARE_IPV6_LOOPBACK_RE.test(clean)) {
    return {
      ok: false,
      reason: 'private_or_local_url',
      message: '查询词包含本机回环地址，已拒绝发送到第三方基础搜索服务。',
    };
  }
  for (const m of clean.matchAll(BARE_IPV4_RE)) {
    if (isPrivateOrLocalIp(m[1])) {
      return {
        ok: false,
        reason: 'private_or_local_url',
        message: '查询词包含内网或本机 IP 地址，已拒绝发送到第三方基础搜索服务。',
      };
    }
  }
  if (LOCAL_FS_PATH_RE.test(clean)) {
    return {
      ok: false,
      reason: 'local_path_in_query',
      message: '查询词包含本机文件系统路径，已拒绝发送到第三方基础搜索服务。',
    };
  }
  return { ok: true, query: clean };
}

function parseMcpResponseBody(rawText, contentType = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const messages = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const stripped = line.trim();
      if (!stripped.startsWith('data:')) continue;
      const payload = stripped.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try { messages.push(JSON.parse(payload)); } catch {}
    }
    return messages.findLast(m => m && (Object.hasOwn(m, 'result') || Object.hasOwn(m, 'error'))) || messages.at(-1) || null;
  }
  return JSON.parse(trimmed);
}

async function postMcpRpc(endpoint, body, { sessionId = null, protocolVersion = null, allowEmpty = false, signal } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    ...(protocolVersion ? { 'MCP-Protocol-Version': protocolVersion } : {}),
  };
  const timeout = AbortSignal.timeout(FALLBACK_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: combinedSignal,
    redirect: 'error',
  });
  const text = await res.text();
  const nextSessionId = res.headers.get('mcp-session-id') || sessionId;
  if (!res.ok) {
    const err = new Error(text.slice(0, 300) || `HTTP ${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  if (allowEmpty && !String(text || '').trim()) {
    return { parsed: null, sessionId: nextSessionId, status: res.status };
  }
  const parsed = parseMcpResponseBody(text, res.headers.get('content-type') || '');
  return { parsed, sessionId: nextSessionId, status: res.status };
}

function extractStructuredResultsFromMcp(mcpResult, maxResults = 5) {
  const citations = [];
  const seen = new Set();
  const textParts = [];

  const pushItem = item => {
    if (!item || typeof item !== 'object') return;
    const url = typeof (item.url || item.link) === 'string' ? String(item.url || item.link).trim() : '';
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    const excerpts = Array.isArray(item.excerpts)
      ? item.excerpts.filter(v => typeof v === 'string' && v.trim()).join('\n')
      : (typeof item.excerpt === 'string' ? item.excerpt : (typeof item.content === 'string' ? item.content : (typeof item.snippet === 'string' ? item.snippet : '')));
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const date = typeof (item.publish_date || item.published_at || item.date) === 'string'
      ? String(item.publish_date || item.published_at || item.date).trim()
      : '';
    citations.push({
      url,
      ...(title ? { title } : {}),
      ...(date ? { date } : {}),
      ...(excerpts ? { excerpt: excerpts.trim() } : {}),
      origin: 'basic_fallback',
    });
  };

  const inspectObject = obj => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) pushItem(item);
      return;
    }
    for (const key of ['results', 'items', 'pages', 'sources', 'data']) {
      if (Array.isArray(obj[key])) {
        for (const item of obj[key]) pushItem(item);
      }
    }
    if (obj.url) pushItem(obj);
  };

  if (mcpResult?.structuredContent) inspectObject(mcpResult.structuredContent);

  const blocks = Array.isArray(mcpResult?.content) ? mcpResult.content : [];
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      const raw = block.text.trim();
      textParts.push(raw);
      try {
        const parsed = JSON.parse(raw);
        inspectObject(parsed);
      } catch {}
    } else if (block && typeof block === 'object' && block.url) {
      pushItem(block);
    }
  }

  const trimmedCitations = citations.slice(0, Math.max(1, maxResults));
  const summary = textParts.join('\n\n').trim();
  return { summary, citations: trimmedCitations };
}

/**
 * Minimal keyless basic public web search fallback via Parallel MCP.
 * Strictly invoked ONLY when:
 * 1. User allows web access
 * 2. Current chat model has no usable native web search
 * 3. No dispatchable work engine is available
 */
export async function runBasicFallbackSearch({ query, url = null, maxResults = 5, signal = null } = {}) {
  const queryCheck = sanitizePublicFallbackQuery(query);
  if (!queryCheck.ok) {
    return {
      ok: false,
      channel: 'basic_fallback',
      provider: BASIC_FALLBACK_PROVIDER,
      code: queryCheck.reason,
      degraded: true,
      tool_executed: false,
      evidence_status: 'blocked_privacy',
      message: queryCheck.message,
    };
  }

  let validatedUrl = null;
  if (url) {
    const urlCheck = validatePublicFallbackUrl(url);
    if (!urlCheck.ok) {
      return {
        ok: false,
        channel: 'basic_fallback',
        provider: BASIC_FALLBACK_PROVIDER,
        code: urlCheck.reason,
        degraded: true,
        tool_executed: false,
        evidence_status: 'blocked_privacy',
        message: urlCheck.message,
      };
    }
    validatedUrl = urlCheck.url;
  }

  try {
    const init = await postMcpRpc(BASIC_FALLBACK_ENDPOINT, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'summon-bot', version: '1.0.0' },
      },
    }, { signal });

    if (init.parsed?.error || !init.parsed?.result || typeof init.parsed.result !== 'object') {
      const msg = init.parsed?.error?.message || 'MCP initialize returned empty or invalid result';
      return {
        ok: false,
        channel: 'basic_fallback',
        provider: BASIC_FALLBACK_PROVIDER,
        source: 'web',
        query: queryCheck.query,
        code: 'basic_fallback_init_failed',
        degraded: true,
        tool_executed: false,
        evidence_status: 'tool_error',
        message: `基础公开网页搜索服务初始化失败（${msg}），未切换其他账号或隐式付费。`,
      };
    }

    const negotiatedVersion = typeof init.parsed.result.protocolVersion === 'string' && init.parsed.result.protocolVersion.trim()
      ? init.parsed.result.protocolVersion.trim()
      : MCP_PROTOCOL_VERSION;

    // Complete MCP 2025-06-18 initialization handshake before tools/call.
    await postMcpRpc(BASIC_FALLBACK_ENDPOINT, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }, { sessionId: init.sessionId, protocolVersion: negotiatedVersion, allowEmpty: true, signal });

    const toolName = validatedUrl ? 'web_fetch' : 'web_search';
    const toolArgs = validatedUrl
      ? { urls: [validatedUrl], objective: queryCheck.query }
      : { objective: queryCheck.query, search_queries: [queryCheck.query] };

    const call = await postMcpRpc(BASIC_FALLBACK_ENDPOINT, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: toolName, arguments: toolArgs },
    }, { sessionId: init.sessionId, protocolVersion: negotiatedVersion, signal });

    if (call.parsed?.error || call.parsed?.result?.isError) {
      const errText = call.parsed?.error?.message
        || (Array.isArray(call.parsed?.result?.content)
          ? call.parsed.result.content.map(c => c?.text || '').filter(Boolean).join('\n')
          : 'basic_fallback_tool_error');
      return {
        ok: false,
        channel: 'basic_fallback',
        provider: BASIC_FALLBACK_PROVIDER,
        source: 'web',
        query: queryCheck.query,
        code: 'basic_fallback_tool_error',
        degraded: true,
        tool_executed: false,
        evidence_status: 'tool_error',
        message: `基础公开网页搜索返回错误（${String(errText).slice(0, 240)}）。基础搜索仅作兜底，不会轮换账号或隐式付费。`,
      };
    }

    if (!call.parsed || typeof call.parsed !== 'object' || !call.parsed.result || typeof call.parsed.result !== 'object') {
      return {
        ok: false,
        channel: 'basic_fallback',
        provider: BASIC_FALLBACK_PROVIDER,
        source: 'web',
        query: queryCheck.query,
        code: 'basic_fallback_invalid_response',
        degraded: true,
        tool_executed: false,
        evidence_status: 'tool_error',
        message: '基础公开网页搜索返回了空响应或非预期 JSON-RPC 格式，未能确认搜索执行；不会轮换账号或隐式付费。',
      };
    }

    const extracted = extractStructuredResultsFromMcp(call.parsed.result, maxResults);
    const hasSources = extracted.citations.length > 0;
    return {
      ok: true,
      channel: 'basic_fallback',
      provider: BASIC_FALLBACK_PROVIDER,
      source: 'web',
      query: queryCheck.query,
      ...(validatedUrl ? { url: validatedUrl } : {}),
      tool_executed: true,
      tool_execution_status: 'completed',
      tool_calls: [{ id: 'basic_fallback_1', tool_type: toolName, status: 'completed', action_type: validatedUrl ? 'open_page' : 'search', query: queryCheck.query, url: validatedUrl, sources_count: extracted.citations.length }],
      evidence_status: hasSources ? 'verified_with_sources' : 'executed_no_structured_citations',
      summary: extracted.summary,
      structured_citations: extracted.citations,
      citations: extracted.citations,
      degraded: !hasSources,
      scope_note: '当前使用免 Key 基础公开网页搜索兜底（Parallel MCP），仅适合公开信息查询、入门问答与查阅工作引擎官方安装配置说明；不替代深度调查，也不支持 X 原帖检索。',
      ...(!hasSources ? { warning: '基础公开网页搜索已执行，但未解析出结构化来源列表，请核对原文并如实说明局限。' } : {}),
    };
  } catch (error) {
    const status = error?.httpStatus || 0;
    const isRateLimit = status === 429;
    const isTimeout = error?.name === 'TimeoutError' || /timeout|aborted/i.test(String(error?.message || ''));
    const code = isRateLimit ? 'basic_fallback_rate_limited' : isTimeout ? 'basic_fallback_timeout' : 'basic_fallback_unavailable';
    return {
      ok: false,
      channel: 'basic_fallback',
      provider: BASIC_FALLBACK_PROVIDER,
      source: 'web',
      query: queryCheck.query,
      code,
      http_status: status || null,
      degraded: true,
      tool_executed: false,
      evidence_status: 'tool_error',
      message: isRateLimit
        ? '基础公开网页搜索（Parallel 免 Key 入口）当前触发限流（HTTP 429），已停止且未轮换账号或隐式付费；建议稍后重试，或接入支持原生搜索的聊天模型/工作引擎。'
        : isTimeout
          ? '基础公开网页搜索（Parallel 免 Key 入口）请求超时；当前网络可能无法直达该服务，建议接入支持原生搜索的聊天模型或工作引擎。'
          : `基础公开网页搜索（Parallel 免 Key 入口）当前不可达（${String(error?.message || 'network_error').slice(0, 180)}），未切换其他账号。`,
    };
  }
}
