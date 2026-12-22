import { connectionModel, isOpenCodeConnection } from '../../bot/src/agent/connections.mjs';
import { hostOf, X_SEARCH_TOOL_NAMES, WEB_SEARCH_TOOL_NAMES } from './search-sources.mjs';

export { X_POST_URL_RE, hostOf, isXPostUrl, containsXPostUrl, extractPlainTextUrls, WEB_SEARCH_TOOL_NAMES, X_SEARCH_TOOL_NAMES } from './search-sources.mjs';
export { createSearchEvidenceCollector } from './search-evidence.mjs';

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
    return deepSeekAdapter(effModel, api);
  }

  // 4. Volcengine Ark / Doubao (Responses, Chat Completions, or Messages)
  const isDoubao = host === 'volces.com'
    || host.endsWith('.volces.com')
    || (!host && ['doubao', 'ark', 'volcengine'].includes(provider));
  if (isDoubao) {
    return doubaoAdapter(api);
  }

  // 5. Alibaba Cloud Bailian / DashScope / Qwen (Responses, Chat Completions, or Messages)
  const isBailian = host === 'dashscope.aliyuncs.com'
    || host === 'dashscope-intl.aliyuncs.com'
    || (!host && ['qwen', 'dashscope', 'bailian'].includes(provider));
  if (isBailian) {
    return bailianAdapter(api);
  }

  // 6. Anthropic official Messages API (or compatible endpoint explicitly verified via metadata or live tool execution)
  return compatibleSearchAdapter({ host, provider, api, allowVerifiedCompat, effModel });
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

function deepSeekAdapter(effModel, api) {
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

function doubaoAdapter(api) {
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

function bailianAdapter(api) {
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

function compatibleSearchAdapter({ host, provider, api, allowVerifiedCompat, effModel }) {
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

  return openAiSearchAdapter({ host, provider, api, allowVerifiedCompat, effModel });
}

function openAiSearchAdapter({ host, provider, api, allowVerifiedCompat, effModel }) {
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
