import { connectionModel, isOpenCodeConnection } from '../../bot/src/agent/connections.mjs';
import { collectCitationRefs, resolveCitationSpans } from './search-citations.mjs';

export const X_POST_URL_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;
const X_POST_URL_INLINE_RE = /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;
const GENERIC_URL_RE = /https?:\/\/[^\s)\]"'<>]+/gi;

export function hostOf(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try { return new URL(rawUrl).hostname.toLowerCase(); }
  catch { return ''; }
}

export function isXPostUrl(url) {
  return typeof url === 'string' && X_POST_URL_RE.test(url.trim());
}

export function containsXPostUrl(text) {
  return typeof text === 'string' && X_POST_URL_INLINE_RE.test(text);
}

export function extractPlainTextUrls(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(GENERIC_URL_RE)) {
    const clean = m[0].replace(/[.,;:!?。，；！？]+$/, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function resolveEffectiveConnectionEndpoint(conn, modelId = null) {
  const effectiveModelId = typeof modelId === 'string' && modelId.trim()
    ? modelId.trim()
    : (typeof conn?.model === 'string' ? conn.model.trim() : '');
  let api = String(conn?.api || '').toLowerCase();
  let baseUrl = String(conn?.baseUrl || '').trim();
  if (conn) {
    try {
      const resolved = connectionModel({ ...conn, model: effectiveModelId || conn.model || 'unknown' }, { visionStatus: null });
      api = String(resolved.api || api).toLowerCase();
      baseUrl = String(resolved.baseUrl || baseUrl).trim();
    } catch {
      if (conn.kind === 'codex') {
        api = 'openai-codex-responses';
        baseUrl ||= 'https://chatgpt.com/backend-api';
      } else if (conn.kind === 'grok') {
        api = 'openai-responses';
        baseUrl = 'https://cli-chat-proxy.grok.com/v1';
      }
    }
  }
  return {
    modelId: effectiveModelId,
    api,
    baseUrl,
    host: hostOf(baseUrl),
    kind: String(conn?.kind || '').toLowerCase(),
    provider: String(conn?.provider || '').toLowerCase(),
  };
}

function isDeepSeekWebToolModel(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  return id === 'deepseek-flash' || /^deepseek-v4(?:\.\d+)?-flash$/.test(id);
}

/**
 * Resolve the official native search protocol adapter for a concrete
 * (connection, endpoint, protocol, model, source) tuple.
 *
 * Strictly follows bundled-skills/settings/references/web-search.md:
 * - Never assumes arbitrary openai-completions gateways support search.
 * - Never conflates OpenCode Go with DeepSeek direct.
 * - Keeps X search strictly scoped to Grok / xAI Responses.
 */
export function isVerifiedNativeToolRecord(rec) {
  return Boolean(rec && rec.status === 'supported' && (rec.evidence === 'provider_metadata' || rec.evidence === 'tool_execution'));
}

export function resolveNativeSearchAdapter(conn, modelId = null, source = 'web', { verifiedSupported = false, metadataSupported = false } = {}) {
  if (!conn) return null;
  const allowVerifiedCompat = Boolean(verifiedSupported || metadataSupported);
  const eff = resolveEffectiveConnectionEndpoint(conn, modelId);
  const { kind, provider, api, baseUrl, host, modelId: effModel } = eff;
  const isGrokOrXai = kind === 'grok'
    || host === 'api.x.ai'
    || host === 'grok.com'
    || host.endsWith('.grok.com')
    || (!host && provider === 'xai');

  if (source === 'x') {
    if (isGrokOrXai && (api === 'openai-responses' || kind === 'grok')) {
      return {
        id: 'xai_responses_x_search',
        source: 'x',
        toolKey: 'x_search',
        mode: 'inline_or_isolated',
        evidenceProtocol: 'responses',
        serverTools: () => [{ type: 'x_search' }],
      };
    }
    return null;
  }

  // OpenCode Go / Zen gateways: chat native search is unconfirmed; do not assume DeepSeek direct rules.
  if (isOpenCodeConnection(conn, baseUrl)) {
    return null;
  }

  // 1. ChatGPT / Codex subscription (verified 2026-12-21 on openai-codex-responses)
  if (kind === 'codex' || api === 'openai-codex-responses') {
    return {
      id: 'codex_responses_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: 'responses',
      serverTools: ({ live = false } = {}) => [
        live ? { type: 'web_search', external_web_access: true } : { type: 'web_search' },
      ],
    };
  }

  // 2. Grok subscription / xAI Responses
  if (isGrokOrXai && (api === 'openai-responses' || kind === 'grok')) {
    return {
      id: 'xai_responses_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: 'responses',
      serverTools: () => [{ type: 'web_search' }],
    };
  }

  // 3. DeepSeek official direct endpoint (only documented web-tool models, e.g. deepseek-flash)
  if (host === 'api.deepseek.com') {
    if (!isDeepSeekWebToolModel(effModel)) return null;
    if (api === 'openai-completions') {
      return {
        id: 'deepseek_completions_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        requiresThinkingForInlineWithTools: true,
        supportsReadUrl: true,
        evidenceProtocol: 'deepseek_completions',
        serverTools: ({ includeReadUrl = false } = {}) => (
          includeReadUrl
            ? [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]
            : [{ type: 'deepseek_web_search' }]
        ),
      };
    }
    if (api === 'openai-responses') {
      return {
        id: 'deepseek_responses_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        supportsReadUrl: true,
        evidenceProtocol: 'responses',
        serverTools: ({ includeReadUrl = false } = {}) => (
          includeReadUrl
            ? [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]
            : [{ type: 'deepseek_web_search' }]
        ),
      };
    }
    if (api === 'anthropic-messages') {
      return {
        id: 'deepseek_messages_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        supportsReadUrl: true,
        evidenceProtocol: 'anthropic',
        serverTools: ({ includeReadUrl = false } = {}) => (
          includeReadUrl
            ? [
                { type: 'deepseek_web_search', name: 'deepseek_web_search' },
                { type: 'deepseek_read_url', name: 'deepseek_read_url' },
              ]
            : [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]
        ),
      };
    }
    return null;
  }

  // 4. Volcengine Ark / Doubao (Responses, Chat Completions, or Messages)
  const isDoubao = host === 'volces.com'
    || host.endsWith('.volces.com')
    || (!host && ['doubao', 'ark', 'volcengine'].includes(provider));
  if (isDoubao) {
    if (api === 'openai-responses') {
      return {
        id: 'doubao_responses_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        evidenceProtocol: 'responses',
        serverTools: () => [{ type: 'web_search', sources: ['doubao'] }],
      };
    }
    if (api === 'openai-completions') {
      return {
        id: 'doubao_completions_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'isolated_only',
        evidenceProtocol: 'openai_completions',
        payloadPatch: () => ({ web_search_options: {} }),
      };
    }
    if (api === 'anthropic-messages') {
      return {
        id: 'anthropic_messages_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        evidenceProtocol: 'anthropic',
        serverTools: ({ maxUses = 5 } = {}) => [
          { type: 'web_search_20250305', name: 'web_search', max_uses: maxUses },
        ],
      };
    }
    return null;
  }

  // 5. Alibaba Cloud Bailian / DashScope / Qwen (Responses, Chat Completions, or Messages)
  const isBailian = host === 'dashscope.aliyuncs.com'
    || host === 'dashscope-intl.aliyuncs.com'
    || (!host && ['qwen', 'dashscope', 'bailian'].includes(provider));
  if (isBailian) {
    if (api === 'openai-responses') {
      return {
        id: 'bailian_responses_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        evidenceProtocol: 'responses',
        serverTools: () => [{ type: 'web_search' }],
      };
    }
    if (api === 'openai-completions') {
      return {
        id: 'bailian_completions_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'isolated_only',
        evidenceProtocol: 'bailian_completions',
        payloadPatch: () => ({
          enable_search: true,
          search_options: { search_strategy: 'max', enable_source: true },
          include_tool_usage: true,
        }),
      };
    }
    if (api === 'anthropic-messages') {
      return {
        id: 'anthropic_messages_web_search',
        source: 'web',
        toolKey: 'web_search',
        mode: 'inline_or_isolated',
        evidenceProtocol: 'anthropic',
        serverTools: ({ maxUses = 5 } = {}) => [
          { type: 'web_search_20250305', name: 'web_search', max_uses: maxUses },
        ],
      };
    }
    return null;
  }

  // 6. Anthropic official Messages API (or compatible endpoint explicitly verified via metadata or live tool execution)
  const isAnthropicOfficial = host === 'api.anthropic.com' || (!host && provider === 'anthropic');
  if (api === 'anthropic-messages' && (isAnthropicOfficial || allowVerifiedCompat)) {
    return {
      id: 'anthropic_messages_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: 'anthropic',
      serverTools: ({ maxUses = 5 } = {}) => [
        { type: 'web_search_20250305', name: 'web_search', max_uses: maxUses },
      ],
    };
  }

  // 7. Kimi Responses
  const isKimi = host === 'api.moonshot.cn'
    || host === 'api.moonshot.ai'
    || host === 'api.kimi.com'
    || (!host && provider === 'kimi');
  if (isKimi && api === 'openai-responses') {
    return {
      id: 'kimi_responses_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: 'responses',
      serverTools: () => [{ type: 'web_search' }],
      include: ['web_search_call.action.sources'],
    };
  }

  // 8. OpenRouter
  const isOpenRouter = host === 'openrouter.ai'
    || host.endsWith('.openrouter.ai')
    || (!host && provider === 'openrouter');
  if (isOpenRouter && (api === 'openai-completions' || api === 'openai-responses')) {
    return {
      id: 'openrouter_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: api === 'openai-responses' ? 'responses' : 'openrouter_completions',
      serverTools: () => [{ type: 'openrouter:web_search' }],
    };
  }

  // 9. Zhipu / Z.AI Chat Completions
  const isZhipu = host === 'open.bigmodel.cn'
    || host === 'api.z.ai'
    || (!host && ['zhipu', 'zai', 'bigmodel'].includes(provider));
  if (isZhipu && api === 'openai-completions') {
    const isIntl = host === 'api.z.ai' || (!host && provider === 'zai');
    return {
      id: 'zhipu_completions_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'isolated_only',
      evidenceProtocol: 'zhipu_completions',
      serverTools: () => [{
        type: 'web_search',
        web_search: {
          enable: true,
          search_result: true,
          search_engine: isIntl ? 'search-prime' : 'search_pro',
        },
      }],
    };
  }

  // 10. OpenAI / Azure OpenAI official Responses API (or endpoint explicitly verified via metadata or live tool execution)
  const isOpenAiOrAzure = host === 'api.openai.com'
    || host.endsWith('.openai.azure.com')
    || host.endsWith('.services.ai.azure.com')
    || (!host && provider === 'openai');
  if (api === 'openai-responses' && (isOpenAiOrAzure || allowVerifiedCompat)) {
    return {
      id: 'openai_responses_web_search',
      source: 'web',
      toolKey: 'web_search',
      mode: 'inline_or_isolated',
      evidenceProtocol: 'responses',
      serverTools: () => [{ type: 'web_search' }],
      ...(host === 'api.openai.com' ? { include: ['web_search_call.action.sources'] } : {}),
    };
  }

  // 11. OpenAI Chat Completions search-dedicated models only (e.g. gpt-5-search-api)
  if (api === 'openai-completions' && host === 'api.openai.com' && /(?:^|-)search-(?:api|preview)/i.test(effModel)) {
    return {
      id: 'openai_completions_search_model',
      source: 'web',
      toolKey: 'web_search',
      mode: 'isolated_only',
      evidenceProtocol: 'openai_completions',
      payloadPatch: () => ({ web_search_options: {} }),
    };
  }

  return null;
}

/**
 * Classify HTTP / protocol errors cleanly into capability rejection vs mixed-tool restriction vs transient availability.
 */
export function classifySearchError(status = 0, errText = '', error = null) {
  const code = String(error?.code || '');
  const msg = String(errText || error?.message || '');
  const lower = msg.toLowerCase();

  if (code === 'MODEL_DEADLINE' || error?.name === 'TimeoutError' || /timed?\s*out|timeout|deadline/i.test(lower)) {
    return { kind: 'timeout', availability: 'timeout', capabilityStatus: null };
  }
  if (status === 401 || status === 403 || /invalid[_\s-]?api[_\s-]?key|unauthorized|authentication|token.*(expired|invalid|revoked)|session[_\s-]+expired/i.test(lower)) {
    return { kind: 'auth_failed', availability: 'auth_failed', capabilityStatus: null };
  }
  if (status === 402 || /insufficient_quota|quota[_\s-]?exceeded|billing|credit[s]?\s*(exhausted|insufficient|limit)|balance\s*(is\s*)?(insufficient|low|zero)|plan[_\s-]?limit|usage[_\s-]?limit/i.test(lower)) {
    return { kind: 'quota_exhausted', availability: 'quota_exhausted', capabilityStatus: null };
  }
  if (status === 429 || /rate[_\s-]?limit|too many requests/i.test(lower)) {
    return { kind: 'rate_limited', availability: 'rate_limited', capabilityStatus: null };
  }
  if (status === 0 || status >= 500 || /econnreset|econnrefused|etimedout|eai_again|fetch failed|network|socket|und_err/i.test(lower)) {
    return { kind: 'network_error', availability: 'network_error', capabilityStatus: null };
  }
  if ([400, 422].includes(status)) {
    if (/client tools? can only be used together with[\s\S]{0,80}thinking|thinking mode[\s\S]{0,80}(?:deepseek_web_search|web_search|client tools?)/i.test(lower)) {
      return { kind: 'mixed_tools_requires_thinking', availability: null, capabilityStatus: null, inlineRestriction: 'requires_thinking' };
    }
    if (/(?:cannot|can't|not allowed|unsupported|incompatible)[\s\S]{0,60}(?:mix|combine|together with|alongside)[\s\S]{0,60}(?:tool|function|web_search|x_search|deepseek_web_search)|duplicate tool name|tools must have unique names/i.test(lower)) {
      return { kind: 'mixed_tools_unsupported', availability: null, capabilityStatus: null, inlineRestriction: 'unsupported' };
    }
    if (/(?:invalid|unknown|unsupported|unrecognized|not supported|not allowed|not available)[\s\S]{0,60}(?:tool|tools|search|web_search|x_search|deepseek_web_search|deepseek_read_url|openrouter:web_search|web_search_options|enable_search)|(?:tool|tools|search|web_search|x_search|deepseek_web_search|web_search_options|enable_search)[\s\S]{0,60}(?:invalid|unknown|not supported|not allowed|unsupported|not available|unrecognized)|does not support[\s\S]{0,40}(?:tool|search|web_search|x_search|deepseek_web_search)/i.test(lower)) {
      return { kind: 'tool_unsupported', availability: null, capabilityStatus: 'unsupported' };
    }
  }
  if (status === 404 && /(?:tool|search|web_search|x_search|deepseek_web_search|model)/i.test(lower)) {
    return { kind: 'tool_unsupported', availability: null, capabilityStatus: 'unsupported' };
  }
  return { kind: 'request_error', availability: 'unknown', capabilityStatus: null };
}

function cleanStr(val, maxLen = 0) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  return maxLen > 0 && trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

/**
 * Protocol-aware evidence collector shared by provider.mjs (inline turns)
 * and web-search.mjs (isolated native search calls).
 *
 * Strictly separates:
 * 1. Verifiable server-side search execution events (`tool_executed`, `tool_calls`)
 * 2. Protocol-structured citations (`structured_citations`)
 * 3. Unverified plain-text URLs (`text_urls`)
 */
export const WEB_SEARCH_TOOL_NAMES = new Set([
  'web_search',
  'web_search_with_snippets',
  'browse_page',
  'deepseek_web_search',
  'deepseek_read_url',
  'openrouter:web_search',
]);
export const X_SEARCH_TOOL_NAMES = new Set([
  'x_search',
  'x_keyword_search',
  'x_semantic_search',
  'x_user_search',
  'x_thread_fetch',
]);

/**
 * Rewrite provider server-side search `custom_tool_call` items (such as xAI/Grok's
 * `x_keyword_search` / `x_semantic_search` / `x_user_search` / `x_thread_fetch`) into
 * `x_search_call` / `web_search_call` before Pi SDK's Responses parser handles them,
 * so Pi SDK does not misclassify completed server-side calls as local client tools while
 * preserving full item fields for `onProviderStreamEvent` evidence collection.
 */
export function normalizeServerSideSearchResponsesEvent(payload, { hasWeb = false, hasX = false } = {}) {
  if (!payload || typeof payload !== 'object' || (!hasWeb && !hasX)) return null;
  const rewriteItem = item => {
    if (!item || typeof item !== 'object' || item.type !== 'custom_tool_call') return null;
    const name = String(item.name || '').trim().toLowerCase();
    if (hasX && X_SEARCH_TOOL_NAMES.has(name)) return { ...item, type: 'x_search_call' };
    if (hasWeb && WEB_SEARCH_TOOL_NAMES.has(name)) return { ...item, type: 'web_search_call' };
    return null;
  };
  const evType = typeof payload.type === 'string' ? payload.type : '';
  if ((evType === 'response.output_item.added' || evType === 'response.output_item.done') && payload.item) {
    const nextItem = rewriteItem(payload.item);
    return nextItem ? { ...payload, item: nextItem } : null;
  }
  if ((evType === 'response.completed' || evType === 'response.done' || evType === 'response.incomplete') && Array.isArray(payload.response?.output)) {
    let changed = false;
    const nextOutput = payload.response.output.map(item => {
      const nextItem = rewriteItem(item);
      if (nextItem) {
        changed = true;
        return nextItem;
      }
      return item;
    });
    return changed ? { ...payload, response: { ...payload.response, output: nextOutput } } : null;
  }
  return null;
}

function extractQueryFromToolInput(rawInput) {
  if (typeof rawInput !== 'string' || !rawInput.trim()) return '';
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return cleanStr(parsed.query || parsed.q || parsed.username || parsed.handle || parsed.post_id || parsed.url || '');
      }
    } catch {}
  }
  return cleanStr(trimmed);
}

export function createSearchEvidenceCollector({ protocol = 'responses', source = 'web' } = {}) {
  const isX = source === 'x';
  let toolObserved = false;
  let toolCompleted = false;
  let searchUsageCount = 0;
  let toolError = null;
  const callsByKey = new Map();
  const citationsByUrl = new Map();
  const citationParts = new Map();
  const observedEventTypes = new Set();

  const matchesToolName = name => {
    const clean = String(name || '').trim().toLowerCase();
    return isX ? X_SEARCH_TOOL_NAMES.has(clean) : WEB_SEARCH_TOOL_NAMES.has(clean);
  };

  const matchesResponsesItem = item => {
    const itemType = String(item?.type || '');
    if (isX) {
      return itemType === 'x_search_call'
        || ((itemType === 'custom_tool_call' || itemType === 'server_tool_call')
          && matchesToolName(item.name || item.tool_name));
    }
    return itemType === 'web_search_call'
      || ((itemType === 'custom_tool_call' || itemType === 'server_tool_call')
        && matchesToolName(item.name || item.tool_name));
  };

  const recordCall = (key, patch) => {
    const k = String(key || `call_${callsByKey.size + 1}`);
    const prev = callsByKey.get(k) || {
      id: k,
      tool_type: isX ? 'x_search' : 'web_search',
      status: 'in_progress',
      action_type: null,
      query: null,
      url: null,
      sources_count: 0,
    };
    const next = {
      ...prev,
      ...(patch.tool_type ? { tool_type: patch.tool_type } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.action_type ? { action_type: patch.action_type } : {}),
      ...(patch.query ? { query: patch.query } : {}),
      ...(patch.url ? { url: patch.url } : {}),
      ...(Number.isFinite(patch.sources_count) && patch.sources_count > prev.sources_count ? { sources_count: patch.sources_count } : {}),
      ...(patch.error ? { error: patch.error } : {}),
    };
    callsByKey.set(k, next);
  };

  const pushCitation = ({ url, title = '', date = '', excerpt = '', origin = 'structured' } = {}) => {
    const cleanUrl = cleanStr(url);
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return;
    const cleanTitle = cleanStr(title);
    const cleanDate = cleanStr(date);
    const cleanExcerpt = cleanStr(excerpt);
    const existing = citationsByUrl.get(cleanUrl);
    if (existing) {
      if (!existing.title && cleanTitle) existing.title = cleanTitle;
      if (!existing.date && cleanDate) existing.date = cleanDate;
      if (!existing.excerpt && cleanExcerpt) existing.excerpt = cleanExcerpt;
      return existing;
    }
    const citation = {
      url: cleanUrl,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      ...(cleanDate ? { date: cleanDate } : {}),
      ...(cleanExcerpt ? { excerpt: cleanExcerpt } : {}),
      origin,
    };
    citationsByUrl.set(cleanUrl, citation);
    return citation;
  };

  const observeAnnotation = (ann, origin = 'annotation', part) => {
    if (!ann || typeof ann !== 'object') return;
    const target = ann.url_citation && typeof ann.url_citation === 'object' ? ann.url_citation : ann;
    if (target.url) {
      const citation = pushCitation({
        url: target.url,
        title: target.title || target.site_name || target.text || '',
        date: target.published_at || target.publish_date || target.date || '',
        excerpt: target.cited_text || target.snippet || target.content || '',
        origin,
      });
      collectCitationRefs(citation, target, part);
      if (target !== ann) collectCitationRefs(citation, ann, part);
    }
  };

  const observeSourcesList = (sources, origin = 'tool_source') => {
    if (!Array.isArray(sources)) return 0;
    let count = 0;
    for (const s of sources) {
      if (typeof s === 'string') {
        pushCitation({ url: s, origin });
        count++;
      } else if (s && typeof s === 'object') {
        const u = s.url || s.link || s.href || '';
        if (u) {
          const citation = pushCitation({
            url: u,
            title: s.title || s.name || s.site_name || '',
            date: s.published_at || s.publish_date || s.date || s.page_age || '',
            excerpt: s.snippet || s.excerpt || s.content || s.cited_text || '',
            origin,
          });
          collectCitationRefs(citation, s);
          count++;
        }
      }
    }
    return count;
  };

  const observeResponsesItem = (item, { isDone = false } = {}) => {
    if (!item || typeof item !== 'object') return false;
    const itemType = String(item.type || '');
    if (matchesResponsesItem(item)) {
      toolObserved = true;
      const action = item.action && typeof item.action === 'object' ? item.action : null;
      const sourcesCount = observeSourcesList(action?.sources || item.sources, 'search_action_source');
      if (action?.url) {
        const citation = pushCitation({ url: action.url, title: action.title || '', origin: 'search_action_url' });
        collectCitationRefs(citation, action);
      }
      const query = cleanStr(
        action?.query
        || (Array.isArray(action?.queries) ? action.queries.join(' | ') : '')
        || item.query
        || extractQueryFromToolInput(item.input)
        || '',
      );
      const rawStatus = String(item.status || '').toLowerCase();
      const failed = rawStatus === 'failed' || rawStatus === 'error' || Boolean(item.error);
      const completed = !failed && (rawStatus === 'completed' || (isDone && !rawStatus));
      const normalizedStatus = failed ? 'failed' : (completed ? 'completed' : (rawStatus || 'in_progress'));
      if (failed) {
        toolError ||= typeof item.error === 'string' ? item.error : (item.error?.message || 'search_call_failed');
      } else if (completed) {
        toolCompleted = true;
      }
      recordCall(item.id || item.call_id, {
        tool_type: item.name || item.tool_name || itemType,
        status: normalizedStatus,
        action_type: action?.type || item.kind || null,
        query: query || null,
        url: cleanStr(action?.url) || null,
        sources_count: sourcesCount,
        ...(item.error ? { error: typeof item.error === 'string' ? item.error : JSON.stringify(item.error) } : {}),
      });
      return true;
    }
    if (itemType === 'message' && Array.isArray(item.content)) {
      for (const [index, part] of item.content.entries()) {
        const key = rememberPart(item.id, index, part?.text);
        if (Array.isArray(part?.annotations)) {
          for (const ann of part.annotations) observeAnnotation(ann, 'message_annotation', key);
        }
      }
    }
    if (itemType === 'function_call' && item.name === 'send') rememberSend(item.id, item.arguments);
    if (Array.isArray(item.citations)) {
      observeSourcesList(item.citations, 'item_citation');
    }
    return false;
  };

  const observeDeepSeekServerToolCalls = list => {
    if (isX) return false;
    const items = Array.isArray(list) ? list : (list && typeof list === 'object' ? [list] : []);
    let matched = false;
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue;
      const nestedCalls = Array.isArray(entry.calls) ? entry.calls : [entry];
      for (const call of nestedCalls) {
        if (!call || typeof call !== 'object') continue;
        const callType = String(call.type || entry.type || '');
        if (!callType && !call.sources && !call.status && !call.action) continue;
        if (callType && !matchesToolName(callType) && !callType.toLowerCase().includes('search') && !callType.toLowerCase().includes('read_url')) {
          continue;
        }
        matched = true;
        toolObserved = true;
        const sourcesCount = observeSourcesList(call.sources || call.results, 'deepseek_source');
        if (call.url) {
          const citation = pushCitation({ url: call.url, title: call.title || '', origin: 'deepseek_url' });
          collectCitationRefs(citation, call);
        }
        const rawStatus = String(call.status || entry.status || '').toLowerCase();
        const errObj = call.error || entry.error;
        const failed = rawStatus === 'failed' || rawStatus === 'error' || Boolean(errObj);
        const completed = !failed && (rawStatus === 'completed' || (!rawStatus && sourcesCount > 0));
        const normalizedStatus = failed ? 'failed' : (completed ? 'completed' : (rawStatus || 'in_progress'));
        if (failed) {
          toolError ||= typeof errObj === 'string' ? errObj : (errObj?.message || 'deepseek_search_call_failed');
        } else if (completed) {
          toolCompleted = true;
        }
        recordCall(call.id || entry.id || `${callType || 'deepseek'}_${callsByKey.size + 1}`, {
          tool_type: callType || 'deepseek_web_search',
          status: normalizedStatus,
          action_type: call.action?.type || call.action || call.kind || null,
          query: cleanStr(call.query || call.action?.query || '') || null,
          url: cleanStr(call.url || call.action?.url || '') || null,
          sources_count: sourcesCount,
          ...(errObj ? { error: typeof errObj === 'string' ? errObj : JSON.stringify(errObj) } : {}),
        });
      }
    }
    return matched;
  };

  const observeUsageObject = usage => {
    if (!usage || typeof usage !== 'object') return false;
    let sawConfirmed = false;
    const stu = usage.server_tool_use;
    if (stu && typeof stu === 'object') {
      const n = isX
        ? Number(stu.x_search_requests || 0)
        : Number(stu.tool_search || 0) + Number(stu.tool_fetch || 0) + Number(stu.web_search_requests || 0);
      if (n > 0) {
        toolObserved = true;
        toolCompleted = true;
        searchUsageCount = Math.max(searchUsageCount, n);
        sawConfirmed = true;
      }
    }
    const stud = usage.server_tool_use_details;
    if (stud && typeof stud === 'object') {
      const n = isX ? Number(stud.x_search_requests || 0) : Number(stud.web_search_requests || 0);
      if (n > 0) {
        toolObserved = true;
        toolCompleted = true;
        searchUsageCount = Math.max(searchUsageCount, n);
        sawConfirmed = true;
      }
    }
    const tu = usage.tool_usage;
    if (tu && typeof tu === 'object') {
      const n = isX ? Number(tu.x_search || 0) : Number(tu.web_search || 0);
      if (n > 0) {
        toolObserved = true;
        toolCompleted = true;
        searchUsageCount = Math.max(searchUsageCount, n);
        sawConfirmed = true;
      }
    }
    const sstud = usage.server_side_tool_usage_details;
    if (sstud && typeof sstud === 'object') {
      const xCalls = Number(sstud.x_search_calls || 0);
      const xItems = Number(sstud.x_posts_fetched || 0) + Number(sstud.x_users_fetched || 0);
      const n = isX ? (xCalls + xItems) : Number(sstud.web_search_calls || 0);
      if (n > 0) {
        toolObserved = true;
        toolCompleted = true;
        searchUsageCount = Math.max(searchUsageCount, isX ? (xCalls || xItems) : n);
        sawConfirmed = true;
      }
    }
    const sstu = usage.server_side_tool_usage;
    if (sstu && typeof sstu === 'object') {
      const n = isX
        ? Number(sstu.SERVER_SIDE_TOOL_X_SEARCH || sstu.x_search || 0)
        : Number(sstu.SERVER_SIDE_TOOL_WEB_SEARCH || sstu.web_search || 0);
      if (n > 0) {
        toolObserved = true;
        toolCompleted = true;
        searchUsageCount = Math.max(searchUsageCount, n);
        sawConfirmed = true;
      }
    }
    if (!isX) {
      const xToolsCount = Number(usage.x_tools?.search?.count || 0);
      if (xToolsCount > 0) {
        // Per Bailian docs, usage.x_tools.search.count may reflect intent detection alone;
        // keep diagnostic count only and require search_info.search_results or citations to confirm execution.
        searchUsageCount = Math.max(searchUsageCount, xToolsCount);
      }
    }
    return sawConfirmed;
  };

  const observeAnthropicBlock = block => {
    if (!block || typeof block !== 'object' || isX) return false;
    if (block.type === 'server_tool_use') {
      if (!matchesToolName(block.name)) return false;
      toolObserved = true;
      recordCall(block.id, {
        tool_type: block.name || 'web_search',
        status: 'in_progress',
        action_type: 'search',
        query: cleanStr(block.input?.query || '') || null,
      });
      return true;
    }
    if (block.type === 'web_search_tool_result') {
      toolObserved = true;
      const content = block.content;
      if (content && !Array.isArray(content) && content.type === 'web_search_tool_result_error') {
        const errCode = content.error_code || 'web_search_tool_result_error';
        toolError ||= String(errCode);
        recordCall(block.tool_use_id, { status: 'failed', error: String(errCode) });
      } else if (Array.isArray(content)) {
        toolCompleted = true;
        const sourcesCount = observeSourcesList(content, 'anthropic_tool_result');
        recordCall(block.tool_use_id, { status: 'completed', sources_count: sourcesCount });
      }
      return true;
    }
    if (block.type === 'text' && Array.isArray(block.citations)) {
      for (const c of block.citations) observeAnnotation(c, 'anthropic_citation');
    }
    return false;
  };

  function rememberPart(itemId, index, text) {
    if (!itemId) return undefined;
    const key = itemId + ':' + (index ?? 0);
    if (typeof text === 'string' && text.includes('\uE200cite')) {
      if (!citationParts.has(key)) citationParts.set(key, new Set());
      citationParts.get(key).add(text);
    }
    return key;
  }

  function rememberSend(itemId, args) {
    // An annotation on a function call may use offsets into the wire JSON
    // or into the decoded message. Keep both scoped to that output item.
    rememberPart(itemId, 0, args);
    if (typeof args !== 'string') return;
    try {
      const parsed = JSON.parse(args);
      const message = parsed?.message ?? parsed;
      rememberPart(itemId, 0, message?.text);
      rememberPart(itemId, 0, message?.details);
    } catch {}
  }

  function observeStreamEvent(event) {
    if (!event || typeof event !== 'object') return false;
    let sawSearchSignal = false;
    const evType = typeof event.type === 'string' ? event.type : '';
    if (evType) observedEventTypes.add(evType);

    // 1. OpenAI / Codex / xAI / Kimi / Bailian Responses SSE events (strictly isolated by source)
    const matchesResponsesPhase = isX
      ? evType.startsWith('response.x_search_call.')
      : evType.startsWith('response.web_search_call.');
    if (matchesResponsesPhase) {
      toolObserved = true;
      sawSearchSignal = true;
      const phase = evType.split('.').at(-1) || 'in_progress';
      if (phase === 'completed') toolCompleted = true;
      else if (phase === 'failed') toolError ||= 'search_call_failed';
      recordCall(event.item_id || event.id, {
        tool_type: isX ? 'x_search_call' : 'web_search_call',
        status: phase === 'completed' ? 'completed' : (phase === 'failed' ? 'failed' : 'in_progress'),
      });
    }
    if ((evType === 'response.output_item.added' || evType === 'response.output_item.done') && event.item) {
      if (observeResponsesItem(event.item, { isDone: evType === 'response.output_item.done' })) {
        sawSearchSignal = true;
      }
    }
    if (evType === 'response.output_text.done') rememberPart(event.item_id, event.content_index, event.text);
    if (evType === 'response.function_call_arguments.done' && event.name === 'send') rememberSend(event.item_id, event.arguments);
    if (evType === 'response.output_text.annotation.added' && event.annotation) {
      observeAnnotation(event.annotation, 'response_annotation', rememberPart(event.item_id, event.content_index));
      sawSearchSignal = true;
    }
    if ((evType === 'response.completed' || evType === 'response.done' || evType === 'response.incomplete') && event.response) {
      observeResponse(event.response);
    }

    // 2. Anthropic Messages SSE events (web search only)
    if (!isX) {
      if (evType === 'content_block_start' && event.content_block) {
        if (observeAnthropicBlock(event.content_block)) sawSearchSignal = true;
      }
      if (evType === 'content_block_delta' && event.delta?.type === 'citations_delta' && event.delta.citation) {
        observeAnnotation(event.delta.citation, 'anthropic_citation');
        sawSearchSignal = true;
      }
      if ((evType === 'message_start' && event.message?.usage) || (evType === 'message_delta' && event.usage)) {
        if (observeUsageObject(event.message?.usage || event.usage)) sawSearchSignal = true;
      }
    }

    // 3. Chat Completions chunks (DeepSeek, OpenRouter, Bailian/Qwen, Doubao, Zhipu, OpenAI search-api; web search only)
    if (!isX && Array.isArray(event.choices)) {
      for (const choice of event.choices) {
        const delta = choice?.delta || choice?.message;
        if (!delta || typeof delta !== 'object') continue;
        if (delta.server_tool_calls && observeDeepSeekServerToolCalls(delta.server_tool_calls)) {
          sawSearchSignal = true;
        }
        if (Array.isArray(delta.annotations)) {
          for (const ann of delta.annotations) observeAnnotation(ann, 'chat_annotation');
          if (delta.annotations.length) {
            if (protocol === 'openai_completions' || protocol === 'openrouter_completions' || protocol === 'bailian_completions') {
              toolObserved = true;
              toolCompleted = true;
            }
            sawSearchSignal = true;
          }
        }
        if (Array.isArray(delta.search_results) && delta.search_results.length) {
          toolObserved = true;
          toolCompleted = true;
          observeSourcesList(delta.search_results, 'chat_search_results');
          sawSearchSignal = true;
        }
      }
    }
    if (!isX && Array.isArray(event.web_search) && event.web_search.length) {
      toolObserved = true;
      toolCompleted = true;
      observeSourcesList(event.web_search, 'zhipu_web_search');
      sawSearchSignal = true;
    }
    if (!isX && Array.isArray(event.search_info?.search_results) && event.search_info.search_results.length) {
      toolObserved = true;
      toolCompleted = true;
      observeSourcesList(event.search_info.search_results, 'bailian_search_info');
      sawSearchSignal = true;
    }
    if (Array.isArray(event.citations) && event.citations.length) {
      observeSourcesList(event.citations, 'top_level_citation');
      sawSearchSignal = true;
    }
    if (event.usage) {
      if (observeUsageObject(event.usage)) sawSearchSignal = true;
    }
    if (event.server_side_tool_usage) {
      if (observeUsageObject({ server_side_tool_usage: event.server_side_tool_usage })) sawSearchSignal = true;
    }

    return sawSearchSignal;
  }

  function observeResponse(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.output)) {
      for (const item of data.output) observeResponsesItem(item, { isDone: true });
    }
    if (!isX && Array.isArray(data.content)) {
      for (const block of data.content) observeAnthropicBlock(block);
    }
    if (!isX && Array.isArray(data.choices)) {
      observeStreamEvent({ choices: data.choices, usage: data.usage });
    }
    if (!isX && Array.isArray(data.web_search) && data.web_search.length) {
      toolObserved = true;
      toolCompleted = true;
      observeSourcesList(data.web_search, 'zhipu_web_search');
    }
    if (!isX && Array.isArray(data.search_info?.search_results) && data.search_info.search_results.length) {
      toolObserved = true;
      toolCompleted = true;
      observeSourcesList(data.search_info.search_results, 'bailian_search_info');
    }
    if (Array.isArray(data.citations)) {
      observeSourcesList(data.citations, 'top_level_citation');
    }
    if (data.usage) observeUsageObject(data.usage);
    if (data.server_side_tool_usage) observeUsageObject({ server_side_tool_usage: data.server_side_tool_usage });
  }

  function finalize(finalText = '') {
    const text = typeof finalText === 'string' ? finalText.trim() : '';
    const textUrls = extractPlainTextUrls(text).filter(url => !citationsByUrl.has(url));
    const structuredCitations = [...citationsByUrl.values()];
    for (const citation of structuredCitations) resolveCitationSpans(citation, citationParts, finalText);
    const toolCalls = [...callsByKey.values()];
    const hasRealXPostCitation = structuredCitations.some(c => isXPostUrl(c.url));
    const toolExecuted = Boolean(toolCompleted && !toolError);

    let toolExecutionStatus = 'not_observed';
    if (toolError) toolExecutionStatus = 'error';
    else if (toolCompleted) toolExecutionStatus = 'completed';
    else if (toolObserved) toolExecutionStatus = 'in_progress';

    let evidenceStatus;
    if (toolError) {
      evidenceStatus = 'tool_error';
    } else if (!toolCompleted) {
      evidenceStatus = toolObserved ? 'tool_incomplete' : 'unverified_text_only';
    } else if (isX) {
      evidenceStatus = hasRealXPostCitation ? 'verified_with_sources' : 'executed_no_x_post_citations';
    } else {
      evidenceStatus = structuredCitations.length > 0 ? 'verified_with_sources' : 'executed_no_structured_citations';
    }

    return {
      tool_observed: toolObserved,
      tool_executed: toolExecuted,
      tool_execution_status: toolExecutionStatus,
      tool_calls: toolCalls,
      search_usage_count: searchUsageCount,
      structured_citations: structuredCitations,
      text_urls: textUrls,
      evidence_status: evidenceStatus,
      ...(toolError ? { tool_error: toolError } : {}),
    };
  }

  return {
    observeStreamEvent,
    observeResponse,
    finalize,
    hasExecuted: () => Boolean(toolCompleted && !toolError),
  };
}
