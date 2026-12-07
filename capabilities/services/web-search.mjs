import { readHostExperience } from '../bot-management/folders.mjs';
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

export function supportsSearchSource(conn, source) {
  const kind = String(conn?.kind || '').toLowerCase();
  const provider = String(conn?.provider || '').toLowerCase();
  const api = String(conn?.api || '').toLowerCase();
  const baseUrl = String(conn?.baseUrl || '').toLowerCase();
  const isGrok = kind === 'grok' || provider === 'xai' || /grok\.com|api\.x\.ai/.test(baseUrl);
  const isOpenAIResponses = kind === 'api' && api === 'openai-responses';
  const isAnthropic = provider === 'anthropic' || api === 'anthropic-messages';

  if (source === 'x') return isGrok;
  return isGrok || isOpenAIResponses || isAnthropic;
}

function evaluateExperiencePreference(conn, source, expText) {
  if (!expText) return { score: 0, forbidden: false };
  const lower = expText.toLowerCase();
  const specificTerms = [conn.id, conn.name]
    .filter(Boolean)
    .map(v => String(v).trim().toLowerCase())
    .filter(v => v.length >= 2);
  const broadTerms = [conn.provider, conn.kind]
    .filter(Boolean)
    .map(v => String(v).trim().toLowerCase())
    .filter(v => v.length >= 2 && !specificTerms.includes(v));
  let score = 0;
  let forbidden = false;
  for (const line of lower.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const mentionsSearch = source === 'x'
      ? /(?:x|twitter|推特|原帖|搜\s*x)/.test(trimmed)
      : /(?:web_search|联网|搜索|检索)/.test(trimmed);
    const hasHardBanAnywhere = /(?:禁止|严禁|绝不用|不要用|不得使用|forbidden|never use)/.test(trimmed);
    if (!mentionsSearch && !hasHardBanAnywhere) continue;
    const clauses = trimmed.split(/[，,;；。.!！]+/).map(c => c.trim()).filter(Boolean);
    for (const clause of clauses) {
      const hitSpecific = specificTerms.some(t => clause.includes(t));
      const hitBroad = !hitSpecific && mentionsSearch && broadTerms.some(t => clause.includes(t));
      if (!hitSpecific && !hitBroad) continue;
      if (/(?:禁止|严禁|绝不用|不要用|不得使用|forbidden|never use)/.test(clause) && !/(?:除非|除了|except)/.test(clause)) {
        if (hitSpecific || (hitBroad && mentionsSearch)) forbidden = true;
        score -= 4;
      } else if (/(?:别用|不用|避免|省着|少用|avoid|skip)/.test(clause)) {
        score -= 2;
      } else if (/(?:优先|首选|先用|prefer|use)/.test(clause)) {
        score += 2;
      }
    }
  }
  return { score, forbidden };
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
  const requestedConn = typeof (args.connection ?? args.connection_id) === 'string'
    ? String(args.connection ?? args.connection_id).trim()
    : '';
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
  const configured = (catalog.connections || []).filter(conn => platform.models.isConfigured(conn));

  let candidates;
  if (requestedConn) {
    let pinned = configured.find(c => c.id === requestedConn) || null;
    if (!pinned) {
      const nameMatches = configured.filter(c => c.name?.toLowerCase() === requestedConn.toLowerCase());
      if (nameMatches.length > 1) {
        return {
          ok: false,
          source,
          query,
          requested_connection: requestedConn,
          degraded: true,
          code: 'ambiguous_connection',
          message: `存在多个同名连接「${requestedConn}」，为避免误扣错账号已停止调用，请改用精确的 connection ID。`,
          matched_connections: nameMatches.map(c => ({ id: c.id, name: c.name, kind: c.kind, model: c.model })),
        };
      }
      pinned = nameMatches[0] || null;
    }
    if (!pinned) {
      return {
        ok: false,
        source,
        query,
        requested_connection: requestedConn,
        degraded: true,
        code: 'connection_not_found',
        message: `未找到已配置的模型连接「${requestedConn}」，已按要求直接返回、未自动切换其他账号。`,
        available_connections: configured.filter(c => supportsSearchSource(c, source)).map(c => ({ id: c.id, name: c.name, kind: c.kind })),
      };
    }
    if (!supportsSearchSource(pinned, source)) {
      return {
        ok: false,
        source,
        query,
        provider_connection_id: pinned.id,
        provider_connection_name: pinned.name,
        degraded: true,
        code: 'connection_unsupported',
        message: `指定连接「${pinned.name}」（${pinned.id}）不支持原生 ${toolKey}，已直接返回、未静默切换到其他账号。`,
      };
    }
    candidates = [pinned];
  } else {
    const expText = readHostExperience(platform.dataRoot).content || '';
    const eligible = configured
      .filter(conn => supportsSearchSource(conn, source))
      .filter(conn => {
        const cached = profile.connections?.[conn.id]?.native_tools?.[toolKey];
        if (!cached || cached.status !== 'unsupported') return true;
        if (cached.model && conn.model && cached.model !== conn.model) return true;
        return false;
      });
    const evaluated = eligible.map((conn, idx) => {
      const cached = profile.connections?.[conn.id]?.native_tools?.[toolKey];
      const verifiedBoost = cached?.status === 'supported' ? 1 : 0;
      const pref = evaluateExperiencePreference(conn, source, expText);
      return { conn, score: pref.score + verifiedBoost, forbidden: pref.forbidden, idx };
    });
    const allowed = evaluated.filter(item => !item.forbidden);
    if (eligible.length > 0 && allowed.length === 0) {
      return {
        ok: false,
        source,
        query,
        degraded: true,
        code: 'blocked_by_host_experience',
        message: `本机活经验（host-experience.md）明确禁止自动使用当前可用的 ${toolKey} 连接，已停止调用以避免误花额度；如本次确需使用，请显式指定 connection ID 或征询用户确认。`,
        blocked_connections: evaluated.map(item => ({ id: item.conn.id, name: item.conn.name, kind: item.conn.kind })),
      };
    }
    candidates = allowed
      .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
      .map(item => item.conn);
  }

  const credStore = new ModelCredentialStore(platform.models.path);
  const attempts = [];

  for (const conn of candidates) {
    let token;
    try { token = await resolveBearerToken(credStore, conn); }
    catch {
      if (requestedConn) {
        return {
          ok: false,
          source,
          query,
          provider_connection_id: conn.id,
          provider_connection_name: conn.name,
          degraded: true,
          code: 'credential_unavailable',
          message: `指定连接「${conn.name}」（${conn.id}）凭据不可用，已直接返回、未切换其他账号。`,
        };
      }
      continue;
    }
    if (!token) {
      if (requestedConn) {
        return {
          ok: false,
          source,
          query,
          provider_connection_id: conn.id,
          provider_connection_name: conn.name,
          degraded: true,
          code: 'credential_missing',
          message: `指定连接「${conn.name}」（${conn.id}）未登录或缺少凭据，已直接返回、未切换其他账号。`,
        };
      }
      continue;
    }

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
          warning = '本次 X 检索未返回明确的 x.com/twitter.com 原帖链接，结果可能仅为泛泛概括；如需精确原帖可改用支持 X 检索的工具进一步核实。';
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
        provider_connection_name: conn.name,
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
      attempts.push({ connection_id: conn.id, name: conn.name, status, error: msg });
      if (isToolUnsupportedError(status, msg)) {
        platform.capabilityProfile?.markConnectionNativeTool?.(conn.id, toolKey, {
          status: 'unsupported',
          model: conn.model,
          error_code: status ? `http_${status}` : 'unsupported',
        });
        platform.nerves?.onCapabilityFailure?.('native_tool', `${conn.id}:${toolKey}`, status || 'unsupported', msg);
      }
      // If caller pinned a specific connection, NEVER silently spend another account's quota!
      if (requestedConn) {
        return {
          ok: false,
          source,
          query,
          provider_connection_id: conn.id,
          provider_connection_name: conn.name,
          degraded: true,
          code: 'pinned_connection_failed',
          message: `指定连接「${conn.name}」（${conn.id}）调用失败（${msg}）；已直接返回，未静默切换其他账号。`,
          attempts,
        };
      }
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
