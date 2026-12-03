import { grokProxyHeaders, ModelCredentialStore, modelError, readConnectionCatalog } from '../../bot/src/agent/connections.mjs';
import { reject } from '../platform/contract.mjs';

const SEARCH_TIMEOUT_MS = 35_000;
const X_POST_URL_RE = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;
const GENERIC_URL_RE = /https?:\/\/[^\s)\]"'<>]+/gi;

function cleanQuery(raw) {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > 500) reject('invalid_arguments', 'web_search query must be 1–500 characters');
  return s;
}

function extractUrls(text, re = GENERIC_URL_RE) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(re)) {
    const clean = m[0].replace(/[.,;:!?。，；！？]+$/, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function extractResponsesOutput(data) {
  const textParts = [];
  const citations = [];
  const seenUrl = new Set();
  const pushCitation = (url, title = '') => {
    const clean = typeof url === 'string' ? url.trim() : '';
    if (!clean || !/^https?:\/\//i.test(clean) || seenUrl.has(clean)) return;
    seenUrl.add(clean);
    citations.push({ url: clean, ...(title ? { title: String(title).trim().slice(0, 140) } : {}) });
  };

  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    textParts.push(data.output_text.trim());
  }
  for (const item of (Array.isArray(data?.output) ? data.output : [])) {
    if (item?.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (typeof part?.text === 'string' && part.text.trim()) {
          textParts.push(part.text.trim());
        }
        for (const ann of (Array.isArray(part?.annotations) ? part.annotations : [])) {
          if (ann?.url) pushCitation(ann.url, ann.title || ann.text || '');
          if (ann?.url_citation?.url) pushCitation(ann.url_citation.url, ann.url_citation.title || '');
        }
      }
    }
    if (Array.isArray(item?.citations)) {
      for (const c of item.citations) {
        if (typeof c === 'string') pushCitation(c);
        else if (c?.url) pushCitation(c.url, c.title || '');
      }
    }
  }
  if (Array.isArray(data?.citations)) {
    for (const c of data.citations) {
      if (typeof c === 'string') pushCitation(c);
      else if (c?.url) pushCitation(c.url, c.title || '');
    }
  }
  const uniqueText = [...new Set(textParts)].join('\n\n').trim();
  for (const url of extractUrls(uniqueText)) pushCitation(url);
  return { text: uniqueText, citations };
}

function extractAnthropicOutput(data) {
  const textParts = [];
  const citations = [];
  const seenUrl = new Set();
  const pushCitation = (url, title = '') => {
    const clean = typeof url === 'string' ? url.trim() : '';
    if (!clean || !/^https?:\/\//i.test(clean) || seenUrl.has(clean)) return;
    seenUrl.add(clean);
    citations.push({ url: clean, ...(title ? { title: String(title).trim().slice(0, 140) } : {}) });
  };

  for (const block of (Array.isArray(data?.content) ? data.content : [])) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text.trim());
      for (const c of (Array.isArray(block.citations) ? block.citations : [])) {
        if (c?.url) pushCitation(c.url, c.title || '');
      }
    } else if (block?.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const item of block.content) {
        if (item?.url) pushCitation(item.url, item.title || '');
      }
    }
  }
  const text = textParts.filter(Boolean).join('\n\n').trim();
  for (const url of extractUrls(text)) pushCitation(url);
  return { text, citations };
}

function isToolUnsupportedError(status, errText) {
  const msg = String(errText || '');
  if (!/(?:invalid|unknown|unsupported|unrecognized)\s+(?:tool|search|web_search|x_search|function)|(?:tool|tools|search|web_search|x_search)[^.\n]{0,60}(?:not supported|not allowed|unsupported|not available|unrecognized)|does not support[^.\n]{0,40}(?:tool|search|web_search|x_search)/i.test(msg)) {
    return false;
  }
  return status === 0 || [400, 404, 422].includes(status);
}

function candidateRank(conn, source) {
  const kind = String(conn.kind || '').toLowerCase();
  const provider = String(conn.provider || '').toLowerCase();
  const api = String(conn.api || '').toLowerCase();
  const baseUrl = String(conn.baseUrl || '').toLowerCase();
  const isGrok = kind === 'grok' || provider === 'xai' || /grok\.com|api\.x\.ai/.test(baseUrl);
  const isOpenAIResponses = kind === 'api' && provider === 'openai' && api === 'openai-responses';
  const isAnthropic = provider === 'anthropic' || api === 'anthropic-messages';

  if (source === 'x') {
    if (isGrok) return 0;
    return -1; // Only xAI / Grok supports native x_search
  }
  if (isOpenAIResponses) return 0;
  if (isGrok) return 1;
  if (isAnthropic) return 2;
  if (api === 'openai-responses' && kind === 'api') return 3;
  return -1;
}

async function resolveBearerToken(credStore, conn) {
  const cred = await credStore.read(conn.id);
  if (!cred) return null;
  if (cred.type === 'oauth' && cred.access) return cred.access;
  if (cred.type === 'api_key' && cred.key) return cred.key;
  return null;
}

async function callResponsesSearch(conn, token, { query, source, recency, maxResults }) {
  const isGrok = conn.kind === 'grok' || conn.provider === 'xai' || /grok\.com|api\.x\.ai/i.test(conn.baseUrl || '');
  const baseUrl = (conn.kind === 'grok' ? 'https://cli-chat-proxy.grok.com/v1' : (conn.baseUrl || 'https://api.openai.com/v1')).replace(/\/+$/, '');
  const url = `${baseUrl}/responses`;
  const toolType = source === 'x' ? 'x_search' : 'web_search';
  const recencyLine = recency ? `优先聚焦时间范围：${recency}。` : '';
  const limitLine = `最多整理 ${maxResults} 条最直接相关的结果，每条必须附真实来源 URL 与发布时间（若可得）。`;
  const prompt = source === 'x'
    ? `请使用 x_search 实时检索 X (Twitter) 原帖：${query}\n${recencyLine}${limitLine}严禁编造链接或凭记忆猜帖子；若未查到明确原帖请如实说明。`
    : `请使用 web_search 实时检索网页信息：${query}\n${recencyLine}${limitLine}严禁编造链接；每条关键结论保留来源 URL。`;

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    ...(conn.kind === 'grok' ? grokProxyHeaders(conn) : {}),
  };

  // Strictly isolated single-turn call: ZERO custom function tools!
  const body = {
    model: conn.model,
    input: prompt,
    tools: [{ type: toolType }],
    stream: false,
  };

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  const rawText = await res.text();
  if (!res.ok) {
    const err = new Error(modelError(rawText || `HTTP ${res.status}`));
    err.httpStatus = res.status;
    throw err;
  }
  const data = JSON.parse(rawText);
  return extractResponsesOutput(data);
}

async function callAnthropicSearch(conn, token, { query, recency, maxResults }) {
  const baseUrl = (conn.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const url = baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`;
  const recencyLine = recency ? `优先聚焦时间范围：${recency}。` : '';
  const body = {
    model: conn.model,
    max_tokens: 1500,
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
    messages: [{
      role: 'user',
      content: `请检索以下信息并返回简洁事实摘要及最多 ${maxResults} 条带真实 URL 的来源引用：${query}。${recencyLine}`,
    }],
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': token,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  const rawText = await res.text();
  if (!res.ok) {
    const err = new Error(modelError(rawText || `HTTP ${res.status}`));
    err.httpStatus = res.status;
    throw err;
  }
  const data = JSON.parse(rawText);
  return extractAnthropicOutput(data);
}

export async function runWebSearch(platform, args = {}) {
  const query = cleanQuery(args.query);
  const source = args.source === 'x' ? 'x' : 'web';
  const recency = typeof args.recency === 'string' ? args.recency.trim().slice(0, 64) : '';
  const maxResults = Math.max(1, Math.min(10, Number.isSafeInteger(args.max_results) ? args.max_results : 5));
  const toolKey = source === 'x' ? 'x_search' : 'web_search';

  let catalog;
  try { catalog = readConnectionCatalog(platform.models.path); }
  catch {
    return {
      ok: false,
      source,
      query,
      degraded: true,
      code: 'no_model_catalog',
      message: '未读取到宿主机模型连接目录，无法发起直连搜索。',
    };
  }

  const profile = platform.capabilityProfile?.refreshConnections?.({ write: false }) || { connections: {} };
  const candidates = (catalog.connections || [])
    .filter(conn => platform.models.isConfigured(conn))
    .map(conn => ({ conn, rank: candidateRank(conn, source) }))
    .filter(item => item.rank >= 0)
    .filter(item => {
      const cached = profile.connections?.[item.conn.id]?.native_tools?.[toolKey];
      if (!cached || cached.status !== 'unsupported') return true;
      if (cached.model && item.conn.model && cached.model !== item.conn.model) return true;
      return false;
    })
    .sort((a, b) => a.rank - b.rank)
    .map(item => item.conn);

  const credStore = new ModelCredentialStore(platform.models.path);
  const attempts = [];

  for (const conn of candidates) {
    let token;
    try { token = await resolveBearerToken(credStore, conn); }
    catch { continue; }
    if (!token) continue;

    try {
      const isAnthropic = conn.provider === 'anthropic' || conn.api === 'anthropic-messages';
      const result = isAnthropic
        ? await callAnthropicSearch(conn, token, { query, recency, maxResults })
        : await callResponsesSearch(conn, token, { query, source, recency, maxResults });

      platform.capabilityProfile?.markConnectionNativeTool?.(conn.id, toolKey, { status: 'supported', model: conn.model });

      const citations = (result.citations || []).slice(0, maxResults);
      let degraded = false;
      let warning = null;
      if (source === 'x') {
        const hasRealXPost = citations.some(c => X_POST_URL_RE.test(c.url))
          || X_POST_URL_RE.test(result.text || '');
        if (!hasRealXPost) {
          degraded = true;
          warning = '本次 X 检索未返回明确的 x.com/twitter.com 原帖链接，结果可能仅为泛泛概括；如需精确原帖建议改用 open_session(engine:"grok-build") 进一步核实。';
        }
      } else if (!citations.length && (!result.text || result.text.length < 20)) {
        degraded = true;
        warning = '本次搜索未返回明确引用链接。';
      }

      return {
        ok: true,
        source,
        query,
        provider_connection_id: conn.id,
        provider: conn.provider || conn.kind,
        model: conn.model,
        summary: (result.text || '').slice(0, 6000),
        citations,
        degraded,
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      const status = error?.httpStatus || 0;
      const msg = modelError(error?.message || 'search_failed').slice(0, 200);
      attempts.push({ connection_id: conn.id, status, error: msg });
      if (isToolUnsupportedError(status, msg)) {
        platform.capabilityProfile?.markConnectionNativeTool?.(conn.id, toolKey, {
          status: 'unsupported',
          model: conn.model,
          error_code: status ? `http_${status}` : 'unsupported',
        });
        platform.nerves?.onCapabilityFailure?.('native_tool', `${conn.id}:${toolKey}`, status || 'unsupported', msg);
      }
      // Seamlessly fall through to next candidate connection
    }
  }

  const hasGrokEngine = (platform.workEngines?.() || []).some(e => e.id === 'grok-build');
  const fallbackHint = source === 'x' && hasGrokEngine
    ? '当前聊天模型连接均不支持直连 x_search；本机已启用 grok-build 工作引擎，建议直接 open_session({ engine: "grok-build", ... }) 执行 X 实时原帖检索。'
    : source === 'x'
      ? '当前未检测到支持原生 x_search 的 Grok/xAI 连接，请先接入 Grok 订阅或 xAI API，或由支持联网的工作引擎代查。'
      : '当前已配置的聊天模型连接均不支持原生 web_search（或返回 400 已负向缓存），可改用已启用的联网工作引擎（如 agy / grok-build）或 exec 抓取具体 URL。';

  return {
    ok: false,
    source,
    query,
    degraded: true,
    code: 'search_unavailable',
    message: fallbackHint,
    attempts,
  };
}
