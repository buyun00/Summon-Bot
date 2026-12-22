import { AssistantMessageEventStream, getCurrentTools, normalizeContext } from '@earendil-works/pi-ai';
import { randomUUID } from 'node:crypto';
import { zstdDecompressSync } from 'node:zlib';
import { modelConnection, connectionRuntime, modelError, officialDeepSeekCompletions, supportsOpenAIRoomCache, isOpenCodeGoConnection } from './connections.mjs';
import { reportedUsage, referenceCost } from './usage.mjs';
import { isVisionUnsupportedError } from '../../../capabilities/shared/vision-probe.mjs';
import { classifySearchError, createSearchEvidenceCollector, normalizeServerSideSearchResponsesEvent } from '../../../capabilities/services/web-search-protocols.mjs';

const connectionWaitMs = 180000;
const CODEX_STATIC_INSTRUCTIONS = 'Follow the developer and user instructions in this conversation.';
const wireReasoningEffort = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(value) ? value : null;
const budgetThinkingLevels = new Set(['minimal', 'low', 'medium', 'high']);
const codexTerminalEvents = new Set(['response.done', 'response.completed', 'response.incomplete', 'response.failed']);
const timeoutError = phase => Object.assign(new Error(`Model request timed out during ${phase}`), { code: 'MODEL_DEADLINE' });
const transientNetworkCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH',
  'EHOSTUNREACH', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED']);

function serializedReasoning(payload) {
  const fields = [['reasoning.effort', payload?.reasoning?.effort], ['reasoning_effort', payload?.reasoning_effort],
    ['output_config.effort', payload?.output_config?.effort], ['thinking', typeof payload?.thinking === 'string' ? payload.thinking : undefined]];
  const [source, topLevel] = fields.find(([, value]) => value !== undefined) || [];
  if (payload?.thinking?.type === 'disabled') return { effort: 'disabled', topLevel, source: 'thinking.type' };
  if (topLevel === undefined) {
    const toggles = [['enable_thinking', payload?.enable_thinking], ['reasoning.enabled', payload?.reasoning?.enabled],
      ['chat_template_kwargs.enable_thinking', payload?.chat_template_kwargs?.enable_thinking],
      ['chat_template_args.enable_thinking', payload?.chat_template_args?.enable_thinking]];
    const disabled = toggles.find(([, value]) => value === false);
    if (disabled) return { effort: 'disabled', topLevel, source: disabled[0] };
  }
  return { effort: topLevel, topLevel, source };
}

function hasReasoningDialect(payload) {
  return ['reasoning', 'reasoning_effort', 'thinking', 'enable_thinking', 'chat_template_kwargs', 'chat_template_args'].some(key => Object.hasOwn(payload, key));
}

function providerDefaults(payload) {
  const { reasoning, reasoning_effort, thinking, enable_thinking, output_config, ...body } = payload;
  if (output_config) {
    const { effort, ...config } = output_config;
    if (Object.keys(config).length) body.output_config = config;
  }
  for (const key of ['chat_template_kwargs', 'chat_template_args']) {
    if (body[key] && Object.hasOwn(body[key], 'enable_thinking')) {
      const { enable_thinking, ...settings } = body[key];
      body[key] = settings;
    }
  }
  return body;
}

function readWirePayload(body, headers) {
  const compressed = headers.get('content-encoding')?.trim().toLowerCase() === 'zstd';
  if (compressed && !(body instanceof Uint8Array)) throw new Error('Expected bytes for the zstd model request');
  if (!compressed && typeof body !== 'string') return undefined;
  try {
    return JSON.parse(compressed ? zstdDecompressSync(body).toString('utf8') : body);
  } catch {
    if (compressed) throw new Error('Could not decode the zstd model request as JSON');
    return undefined;
  }
}

function countWireImages(parts) {
  if (!Array.isArray(parts)) return 0;
  let count = 0;
  for (const part of parts) {
    if (['input_image', 'image_url', 'image'].includes(part?.type)) count++;
    else count += countWireImages(part?.content) + countWireImages(part?.output);
  }
  return count;
}

function roomCacheRequest(payload, roomCache) {
  if (!Array.isArray(payload?.input) || payload.prompt_cache_options?.mode === 'explicit') return null;
  const remaining = new Set([roomCache.current, roomCache.previous].filter(Boolean));
  let changed = false;
  const input = payload.input.map(message => {
    if (message?.role !== 'user' || !Array.isArray(message.content)) return message;
    const last = message.content.at(-1);
    if (last?.type !== 'input_text' || !remaining.has(last.text)) return message;
    remaining.delete(last.text);
    if (last.prompt_cache_breakpoint) return message;
    changed = true;
    return { ...message, content: [...message.content.slice(0, -1), { ...last, prompt_cache_breakpoint: { mode: 'explicit', ttl: '30m' } }] };
  });
  return {
    payload: changed ? { ...payload, input } : payload,
    throughMessageId: remaining.has(roomCache.current) ? undefined : roomCache.throughMessageId,
  };
}

function providerUsage(usage, api) {
  if (!usage) return null;
  if (api === 'anthropic-messages') return {
    prompt_tokens: Number.isFinite(usage.input_tokens) ? usage.input_tokens + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) : undefined,
    completion_tokens: usage.output_tokens, prompt_cache_hit_tokens: usage.cache_read_input_tokens,
  };
  return { ...usage, prompt_tokens: usage.prompt_tokens ?? usage.input_tokens, completion_tokens: usage.completion_tokens ?? usage.output_tokens,
    prompt_tokens_details: usage.prompt_tokens_details ?? usage.input_tokens_details,
    completion_tokens_details: usage.completion_tokens_details ?? usage.output_tokens_details };
}

function codexFinalUsage(message) {
  const usage = message?.usage;
  if (typeof message?.responseId !== 'string' || !message.responseId || !usage ||
      !Number.isSafeInteger(usage.totalTokens) || usage.totalTokens <= 0) return null;
  const inputs = [usage.input, usage.cacheRead, usage.cacheWrite];
  if (![...inputs, usage.output].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  const input = inputs.reduce((total, value) => total + value, 0);
  if (input + usage.output !== usage.totalTokens) return null;
  return {
    input_tokens: input, output_tokens: usage.output, total_tokens: usage.totalTokens,
    ...(usage.cacheRead > 0 ? { input_tokens_details: { cached_tokens: usage.cacheRead } } : {}),
    ...(Number.isSafeInteger(usage.reasoning) && usage.reasoning > 0 && usage.reasoning <= usage.output
      ? { output_tokens_details: { reasoning_tokens: usage.reasoning } } : {}),
  };
}

function mergeCodexFinalUsage(wireUsage, finalUsage) {
  if (!finalUsage) return null;
  const wire = providerUsage(wireUsage, 'openai-codex-responses');
  const sdk = providerUsage(finalUsage, 'openai-codex-responses');
  const existing = reportedUsage(wire);
  const fallback = reportedUsage(sdk);
  // A partial raw receipt can identify the same result. A conflicting count cannot.
  if (['inputTokens', 'outputTokens', 'totalTokens'].some(key => existing[key] !== null && existing[key] !== fallback[key])) return null;
  return {
    ...sdk, ...wire,
    prompt_tokens: wire?.prompt_tokens ?? sdk.prompt_tokens,
    completion_tokens: wire?.completion_tokens ?? sdk.completion_tokens,
    total_tokens: wire?.total_tokens ?? sdk.total_tokens,
    prompt_tokens_details: { ...sdk.prompt_tokens_details, ...wire?.prompt_tokens_details },
    completion_tokens_details: { ...sdk.completion_tokens_details, ...wire?.completion_tokens_details },
  };
}

/** Pi owns serialization, streaming and the tool loop for every configured source. */
export class ModelProvider {
  constructor(config) {
    this.config = { redact: value => value, ...config };
    this.controllers = new Set();
  }
  stream(model, context, options = {}) {
    const output = new AssistantMessageEventStream(), controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const deadline = new AbortController(), requestSignal = AbortSignal.any([signal, deadline.signal]);
    const { timeoutMs: _ignoredTimeoutMs, onPayload, onProviderStreamEvent, roomCache, cacheSessionId, reasoning: requestedReasoning = null,
      usageContext, beforeFetch, nativeSearch = null, inferenceSpeed = null, resolveInferenceSpeed = null, ...streamOptions } = options;
    this.controllers.add(controller);
    const started = Date.now(), secrets = new Set();
    let record, received, ended = false, wireUsage, usageSource, stageTimer, speedReported = false;
    let activeSpeed = inferenceSpeed;
    let inFlightSettingId = null;
    let reportSpeedOutcome = () => {};
    let transportFault, fetchErrorText = '', outputStarted = false;
    let failureTag = `${model.provider}/${model.id}${requestedReasoning !== null ? ` · effort=${requestedReasoning}` : ''}`;
    const waitFor = (phase, ms) => {
      clearTimeout(stageTimer);
      stageTimer = setTimeout(() => {
        if (record) record.timeoutPhase = phase;
        deadline.abort(timeoutError(phase));
      }, ms);
    };
    const cleanError = error => {
      let message = String(error?.message || error);
      for (const secret of secrets) if (secret) message = message.split(secret).join('[redacted]');
      return (this.config.redact.error || this.config.redact)({ message: modelError(message) }).message;
    };
    const decorateError = message => !message || signal.aborted || message.includes(model.id) ? message : `${message} [${failureTag}]`;
    const classifyProviderFault = (http, text) => {
      const lower = String(text || '').toLowerCase();
      const quotaPattern = /insufficient_quota|quota[_\s-]?exceeded|billing|credit[s]?\s*(exhausted|insufficient|limit)|balance\s*(is\s*)?(insufficient|low|zero)|usage[_\s-]?limit|limit[_\s-]?reached|spending[_\s-]?limit|plan[_\s-]?limit|额度|余额不足/;
      const authPattern = /invalid[_\s-]?api[_\s-]?key|unauthorized|authentication|token.*(expired|invalid|revoked)|(expired|invalid|revoked)[\s_-]+(?:access[\s_-]+|refresh[\s_-]+|auth[\s_-]+|session[\s_-]+)?token|session[\s_-]+expired|re-?authenticate|重新登录|登录已过期|登录刷新失败|请先配置 api key|尚未.*登录/;
      if (http === 402 || (http === 429 && quotaPattern.test(lower)) || (!http && quotaPattern.test(lower))) {
        return { code: 'quota_exhausted', http_status: http || null, connection_id: record?.connectionId || null };
      }
      if (http === 401 || http === 403 || (!http && authPattern.test(lower))) {
        return { code: 'auth_expired', http_status: http || null, connection_id: record?.connectionId || null };
      }
      return null;
    };
    const recordFailure = (message, rawErrorText = '') => {
      if (!record || signal.aborted) return;
      const http = record.httpStatus;
      const errText = [rawErrorText, fetchErrorText, message?.errorMessage, record.error].filter(Boolean).join('\n');
      if (record.sentImageCount > 0 && isVisionUnsupportedError(http, errText)) {
        try {
          this.config.onVisionUnsupported?.({
            connectionId: record.connectionId || null,
            modelId: model.id,
            api: model.api,
            baseUrl: model.baseUrl,
            httpStatus: http || null,
            error: errText.slice(0, 240),
          });
        } catch {}
      }
      const providerFault = classifyProviderFault(http, errText);
      if (providerFault) {
        record.providerFault = message.providerFault = providerFault;
        record.transportFailure = message.transportFailure = { phase: providerFault.code, before_output: !outputStarted, retryable: false };
        return;
      }
      const phase = record.timeoutPhase ?? transportFault ?? (http === 429 ? 'rate-limited' : http >= 500 ? 'provider-unavailable' : undefined);
      if (!phase) return;
      const visibleOutput = message.content?.some(part => part.type === 'toolCall' || part.type === 'image' || part.text);
      const partial = outputStarted || record.firstProgressAt || record.outputTokens > 0 ||
        visibleOutput || message.content?.some(part => part.thinking);
      const httpRetryable = !(http >= 400 && http < 500 && http !== 429);
      const retryableStreamIdle = phase === 'stream-idle' && !visibleOutput && httpRetryable;
      const failure = { phase, before_output: retryableStreamIdle ? true : !partial,
        retryable: retryableStreamIdle || !partial && httpRetryable &&
          ['connection', 'first-progress', 'network-before-headers', 'rate-limited', 'provider-unavailable'].includes(phase) };
      record.transportFailure = message.transportFailure = failure;
    };
    const persist = () => {
      if (!record) return;
      try { this.config.recordUsage?.(record); }
      catch {
        if (record.usageWriteFailed) return;
        record.usageWriteFailed = true;
        this.config.reportUsageError?.();
      }
    };
    void (async () => {
      try {
        const connection = modelConnection(this.config, this.config.connectionStore ? model.provider : undefined);
        const unsupportedLevel = requestedReasoning !== null && model.thinkingLevelMap
          && Object.hasOwn(model.thinkingLevelMap, requestedReasoning)
          && model.thinkingLevelMap[requestedReasoning] === null;
        const effectiveRequestedReasoning = unsupportedLevel ? null : requestedReasoning;
        failureTag = `${connection.name || connection.id} · ${model.id}${effectiveRequestedReasoning !== null ? ` · effort=${effectiveRequestedReasoning}` : ''}`;
        const deepseek = officialDeepSeekCompletions({ ...connection, model: model.id }, model.api, model.baseUrl);
        const deepseekThinking = deepseek || (model.api === 'openai-completions' && model.compat?.thinkingFormat === 'deepseek');
        const openCodeGo = isOpenCodeGoConnection(connection, model.baseUrl);
        const responses = model.api === 'openai-responses';
        const codex = model.api === 'openai-codex-responses';
        const responsesProtocol = responses || codex;
        const anthropic = model.api === 'anthropic-messages';
        const completions = model.api === 'openai-completions';
        const thinking = effectiveRequestedReasoning !== null && effectiveRequestedReasoning !== 'off';
        const useThinkingBudget = anthropic && !model.compat?.forceAdaptiveThinking && budgetThinkingLevels.has(effectiveRequestedReasoning);
        const effort = model.thinkingLevelMap?.[effectiveRequestedReasoning] ?? (effectiveRequestedReasoning === 'off' ? 'none'
          : anthropic && effectiveRequestedReasoning === 'minimal' ? 'low' : effectiveRequestedReasoning);
        // Pass named efforts through the SDK without rounding new provider levels.
        const wireModel = { ...model, reasoning: effectiveRequestedReasoning !== null || model.reasoning,
          compat: { ...model.compat, ...(responses || anthropic ? { supportsMidConvoEffort: false } : {}),
            ...(anthropic && thinking && !useThinkingBudget ? { forceAdaptiveThinking: true } : {}) },
          thinkingLevelMap: { ...model.thinkingLevelMap, low: effort, ...(effectiveRequestedReasoning === 'off' ? { off: effort } : {}) } };
        const runtime = connectionRuntime(connection, undefined, wireModel);
        const cacheRoomHistory = roomCache?.current && streamOptions.cacheRetention !== 'none' && supportsOpenAIRoomCache(connection, model);
        let roomCacheThroughMessageId;
        const reasoning = thinking ? (useThinkingBudget ? effectiveRequestedReasoning : 'low') : undefined;
        const firstProgressWaitMs = effectiveRequestedReasoning === 'off' ? 180000 : 300000;
        const streamIdleWaitMs = 120000;
        const explicitEffort = effectiveRequestedReasoning !== null && !useThinkingBudget;
        const validateReasoning = payload => {
          const result = serializedReasoning(payload);
          const disabled = effectiveRequestedReasoning === 'off' && result.effort === 'disabled';
          if (explicitEffort && result.effort !== effort && !disabled ||
              useThinkingBudget && (payload?.thinking?.type !== 'enabled' || !Number.isSafeInteger(payload.thinking.budget_tokens)))
            throw new Error(`Model ${model.id} did not serialize the configured reasoning effort ${effectiveRequestedReasoning}`);
          return result;
        };
        const observeUsage = (event, source) => {
          const usage = codex ? (codexTerminalEvents.has(event.type) ? event.response?.usage : null) :
            event?.usage || event?.response?.usage || event?.message?.usage;
          if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
            wireUsage = { ...wireUsage, ...usage };
            usageSource = source;
          }
          const responseModel = responsesProtocol ? event?.response?.model : event?.model;
          if (typeof responseModel === 'string' && responseModel !== record.responseModel && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(responseModel) &&
              !model.baseUrl?.includes(responseModel) && ![...secrets].some(secret => secret && responseModel.includes(secret)) &&
              modelError(responseModel) === responseModel && this.config.redact(responseModel) === responseModel) record.responseModel = responseModel;
          const reportedTier = event?.response?.service_tier
            ?? event?.service_tier
            ?? event?.usage?.speed
            ?? event?.message?.usage?.speed
            ?? event?.delta?.usage?.speed
            ?? null;
          if (typeof reportedTier === 'string' && reportedTier.trim()) {
            const rawTier = reportedTier.trim().toLowerCase();
            const sentTier = String(record.sentSpeed || activeSpeed?.wireValue || '').trim().toLowerCase();
            record.rawReportedSpeed = rawTier;
            // ChatGPT/Codex subscription backend always echoes service_tier:"default" even when honoring priority/flex.
            record.reportedSpeed = (codex && rawTier === 'default' && (sentTier === 'priority' || sentTier === 'flex'))
              ? sentTier
              : rawTier;
          }
        };
        const maxTokens = Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0
          ? Math.min(options.maxTokens, model.outputTokenLimit ?? model.maxTokens ?? options.maxTokens)
          : undefined;
        const customToolCount = getCurrentTools(normalizeContext(context).messages).length;
        record = { id: randomUUID(), botId: this.config.botId, ...usageContext,
          purpose: usageContext?.purpose || 'other', provider: connection.kind === 'api' ? connection.provider : connection.kind,
          connectionId: connection.id, billingMode: connection.kind === 'api' ? 'api' : 'subscription',
          model: model.id, requestedModel: model.id, sentModel: null, responseModel: null, startedAt: new Date(started).toISOString(), status: 'pending', ...reportedUsage(null),
          thinking, thinkingLevel: requestedReasoning,
          requestedEffort: requestedReasoning,
          policyEffort: usageContext?.policyEffort ?? requestedReasoning,
          userRequestedEffort: usageContext?.userRequestedEffort ?? null,
          supportedEfforts: model.thinkingLevelMap ? Object.keys(model.thinkingLevelMap).filter(k => model.thinkingLevelMap[k] !== null) : null,
          effortDowngraded: Boolean(unsupportedLevel),
          sentReasoningEffort: null, sentReasoningEffortSource: null, sentTopLevelReasoningEffort: null,
          reasoningStatus: unsupportedLevel ? 'downgraded_unsupported' : (requestedReasoning === 'off' ? 'explicit_off' : requestedReasoning === null ? 'provider_default' : 'pending'),
          turnKind: null,
          pruneStage: usageContext?.pruneStage ?? null,
          requestedSpeed: activeSpeed?.requestedSpeed || null,
          sentSpeed: null,
          reportedSpeed: null,
          rawReportedSpeed: null,
          speedReason: null,
          api: model.api, contextWindow: model.contextWindow, requestedOutputTokens: maxTokens ?? null,
          messageCount: context.messages?.length || 0, toolCount: customToolCount, maxOutputTokens: null };
        if (activeSpeed?.settingId) {
          inFlightSettingId = activeSpeed.settingId;
          try { this.config.onSpeedInFlight?.(inFlightSettingId, record.id, true); } catch {}
        }
        reportSpeedOutcome = (rawErr = '') => {
          if (speedReported || !activeSpeed?.settingId || !record) return;
          speedReported = true;
          const safeErr = rawErr ? cleanError(rawErr) : '';
          if (record.requestedSpeed && !record.reportedSpeed && !safeErr) {
            record.speedReason = 'unreported';
          } else if (record.requestedSpeed && record.reportedSpeed) {
            record.speedReason = `reported:${record.reportedSpeed}`;
          } else if (safeErr) {
            record.speedReason = String(safeErr).slice(0, 220);
          }
          try {
            this.config.onSpeedResult?.({
              roomId: usageContext?.roomId || null,
              settingId: activeSpeed.settingId,
              settingsRevision: activeSpeed.revision,
              connectionId: record.connectionId || null,
              protocol: model.api,
              modelId: model.id,
              purpose: usageContext?.purpose || 'conversation',
              requestedSpeed: activeSpeed.requestedSpeed,
              sentWireValue: record.sentSpeed || activeSpeed.wireValue || null,
              reportedWireValue: record.reportedSpeed || null,
              rawReportedWireValue: record.rawReportedSpeed || null,
              httpStatus: record.httpStatus || null,
              errorText: safeErr,
            });
          } catch {}
        };
        persist();
        waitFor('connection', connectionWaitMs);
        let beforeFetchDone = false;
        const recordSentWire = wire => {
          if (!wire) return;
          if (typeof wire.model === 'string' && wire.model !== model.id)
            throw new Error(`The provider serialized a different model for ${model.id}`);
          const efforts = validateReasoning(wire);
          if (context.messages?.some(msg => (msg.role === 'toolResult' || msg.role === 'user') && Array.isArray(msg.content) && msg.content.some(part => part?.type === 'image')))
            record.sentImageCount = countWireImages(wire.input ?? wire.messages);
          if (cacheSessionId || responsesProtocol) {
            record.sentPromptCacheKey = wire.prompt_cache_key ?? null;
            record.sentExplicitCacheBreakpoint = Array.isArray(wire.input) && wire.input.some(item =>
              Array.isArray(item?.content) && item.content.some(part => part?.prompt_cache_breakpoint?.mode === 'explicit'));
          }
          if (typeof wire.model === 'string') record.sentModel = wire.model;
          if (Array.isArray(wire.tools)) {
            record.toolNames = wire.tools.map(tool => tool.name ?? tool.function?.name ?? tool.type).filter(Boolean);
            record.toolCount = record.toolNames.length;
          }
          const limit = wire.max_tokens ?? wire.max_completion_tokens ?? wire.max_output_tokens;
          record.maxOutputTokens = Number.isSafeInteger(limit) ? limit : null;
          record.sentReasoningEffort = wireReasoningEffort(efforts.effort);
          record.sentReasoningEffortSource = record.sentReasoningEffort === null ? null : efforts.source;
          record.sentTopLevelReasoningEffort = wireReasoningEffort(efforts.topLevel);
          if (typeof wire.service_tier === 'string' && wire.service_tier) record.sentSpeed = wire.service_tier;
          else if (typeof wire.speed === 'string' && wire.speed) record.sentSpeed = wire.speed;
          else if (wire.provider?.sort === 'throughput') record.sentSpeed = 'throughput';
          persist();
        };
        let nativeSearchActive = Boolean(nativeSearch && Array.isArray(nativeSearch.tools) && nativeSearch.tools.length);
        const hasCustomTools = (Array.isArray(context?.tools) && context.tools.length > 0) || customToolCount > 0;
        const mergeNativeSearchPayload = sent => {
          if (!nativeSearchActive || !sent || typeof sent !== 'object') return sent;
          const existing = Array.isArray(sent.tools) ? [...sent.tools] : [];
          const hasTool = candidate => existing.some(item =>
            item && item.type === candidate.type && (candidate.name ? item.name === candidate.name : !item.name));
          for (const entry of nativeSearch.tools) {
            if (entry?.tool && !hasTool(entry.tool)) existing.push(entry.tool);
          }
          const next = { ...sent, tools: existing };
          if (Array.isArray(nativeSearch.include) && nativeSearch.include.length) {
            const curInc = Array.isArray(sent.include) ? sent.include : [];
            next.include = [...new Set([...curInc, ...nativeSearch.include])];
          }
          return next;
        };

        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt > 0 && typeof resolveInferenceSpeed === 'function') {
            try {
              activeSpeed = resolveInferenceSpeed() || null;
              record.requestedSpeed = activeSpeed?.requestedSpeed || null;
              record.sentSpeed = null;
              record.reportedSpeed = null;
            } catch {}
          }
          received = undefined;
          wireUsage = undefined;
          usageSource = undefined;
          fetchErrorText = '';
          transportFault = undefined;
          outputStarted = false;
          record.httpStatus = undefined;
          const searchCollectors = nativeSearchActive
            ? nativeSearch.tools.map(entry => ({
                entry,
                collector: createSearchEvidenceCollector({
                  protocol: entry.adapter?.evidenceProtocol || 'responses',
                  source: entry.source || 'web',
                }),
              }))
            : [];
          let retryWithoutNativeSearch = false;

          const stream = runtime.models.streamSimple(wireModel, context, { ...streamOptions, reasoning, ...(maxTokens !== undefined ? { maxTokens } : {}), signal: requestSignal,
            ...(activeSpeed?.wireParam === 'service_tier' && activeSpeed.wireValue ? { serviceTier: activeSpeed.wireValue } : {}),
            // The SDK uses this for its HTTP header wait. Stream lifetime is
            // governed separately by meaningful deltas and the caller's stop.
            timeoutMs: connectionWaitMs + 1000,
            sessionId: cacheSessionId || usageContext?.sessionId || options.sessionId || `summon-${connection.id}`, maxRetries: 0,
            ...(connection.kind === 'codex' ? { transport: 'auto' } : {}),
            onProviderStreamEvent: async (event, model) => {
              if (event?.type === 'response.created') waitFor('first-progress', firstProgressWaitMs);
              if (event?.type === 'response.output_item.added' && event.item?.type && !['message', 'reasoning'].includes(event.item.type))
                outputStarted = true;
              if (codex && event?.response && (event.type === 'response.created' || codexTerminalEvents.has(event.type))) {
                try { observeUsage(event, 'sdk_provider_event'); } catch {}
              }
              if (searchCollectors.length) {
                let sawSearch = false;
                for (const { collector } of searchCollectors) {
                  try { if (collector.observeStreamEvent(event)) sawSearch = true; } catch {}
                }
                if (sawSearch) {
                  record.lastProgressAt = new Date().toISOString();
                  record.firstProgressAt ||= record.lastProgressAt;
                  waitFor('stream-idle', streamIdleWaitMs);
                }
              }
              await onProviderStreamEvent?.(event, model);
            },
            onPayload: async (payload, model) => {
              const replacement = await onPayload?.(payload, model);
              const original = replacement ?? payload;
              let withReasoning = original;
              if (effectiveRequestedReasoning === null) withReasoning = providerDefaults(original);
              else if (responsesProtocol) withReasoning = { ...original, reasoning: { ...original.reasoning, effort } };
              else if (deepseekThinking) {
                const { reasoning_effort, ...body } = original;
                withReasoning = { ...body, thinking: { ...body.thinking, type: thinking ? 'enabled' : 'disabled' },
                  ...(thinking ? { reasoning_effort: effort } : {}) };
              } else if (completions && !hasReasoningDialect(original)) withReasoning = { ...original, reasoning_effort: effort };
              const cached = cacheRoomHistory ? roomCacheRequest(withReasoning, roomCache) : null;
              let sent = cached?.payload ?? withReasoning;
              if (codex && Array.isArray(sent?.input) && typeof sent.instructions === 'string' &&
                  sent.instructions.trim() && sent.instructions !== CODEX_STATIC_INSTRUCTIONS) {
                const leadingSystem = Array.isArray(context?.messages)
                  ? context.messages.find(msg => msg?.role === 'system')
                  : null;
                const rawSections = Array.isArray(leadingSystem?.systemSections)
                  ? leadingSystem.systemSections.filter(part => typeof part === 'string' && part.trim())
                  : [];
                const sanitize = text => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
                const devTexts = rawSections.length
                  ? rawSections.map(sanitize)
                  : [sent.instructions];
                const devMessages = devTexts.map(text => ({
                  role: 'developer',
                  content: [{ type: 'input_text', text }],
                }));
                sent = {
                  ...sent,
                  instructions: CODEX_STATIC_INSTRUCTIONS,
                  input: [...devMessages, ...sent.input],
                };
              }
              if (openCodeGo && completions && Array.isArray(sent?.messages)) {
                let rewritten = false;
                const messages = sent.messages.map(msg => {
                  if (msg?.role === 'assistant' && typeof msg.reasoning === 'string' && msg.reasoning.length > 0 && !msg.reasoning_content) {
                    rewritten = true;
                    const { reasoning: rawReasoning, ...rest } = msg;
                    return { ...rest, reasoning_content: rawReasoning };
                  }
                  return msg;
                });
                if (rewritten) sent = { ...sent, messages };
              }
              if (nativeSearchActive) {
                sent = mergeNativeSearchPayload(sent);
              }
              if (activeSpeed?.wireParam === 'service_tier' && activeSpeed.wireValue) {
                sent = { ...sent, service_tier: activeSpeed.wireValue };
              } else if (activeSpeed?.wireParam === 'speed' && activeSpeed.wireValue) {
                sent = { ...sent, speed: activeSpeed.wireValue };
              } else if (activeSpeed?.wireParam === 'openrouter_throughput') {
                sent = { ...sent, provider: { ...(sent.provider || {}), sort: 'throughput' } };
              } else if (sent && typeof sent === 'object') {
                if (Object.hasOwn(sent, 'service_tier') && !activeSpeed) {
                  const { service_tier: _dropTier, ...rest } = sent;
                  sent = rest;
                }
                if (Object.hasOwn(sent, 'speed') && !activeSpeed) {
                  const { speed: _dropSpeed, ...rest } = sent;
                  sent = rest;
                }
              }
              roomCacheThroughMessageId = cached?.throughMessageId;
              if (codex && !beforeFetchDone) {
                await beforeFetch?.();
                beforeFetchDone = true;
              }
              recordSentWire(sent);
              return sent !== original ? sent : replacement;
            },
            fetch: async (input, init) => {
              const headers = new Headers(init?.headers);
              const bearer = headers.get('authorization'); if (bearer) secrets.add(bearer.replace(/^Bearer\s+/i, ''));
              if (headers.get('x-api-key')) secrets.add(headers.get('x-api-key'));
              const wire = readWirePayload(init?.body, headers);
              if (!beforeFetchDone) {
                await beforeFetch?.();
                beforeFetchDone = true;
              }
              recordSentWire(wire);
              let response;
              try { response = await fetch(input, { ...init, redirect: 'error' }); }
              catch (error) {
                const causes = [error, error.cause, error.cause?.cause, ...(error.cause instanceof AggregateError ? error.cause.errors : [])];
                const parts = [];
                for (const cause of causes) {
                  if (!cause) continue;
                  const label = [cause.code, cause.message].filter(Boolean).join(': ');
                  if (label && !parts.includes(label)) parts.push(label);
                }
                fetchErrorText = parts.join(' | ');
                if (causes.some(cause => transientNetworkCodes.has(cause?.code))) transportFault = 'network-before-headers';
                throw error;
              }
              record.httpStatus = response.status;
              waitFor('first-progress', firstProgressWaitMs);
              if (codex || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
              const hasInlineWeb = nativeSearchActive && nativeSearch.tools.some(t => t?.source === 'web');
              const hasInlineX = nativeSearchActive && nativeSearch.tools.some(t => t?.source === 'x');
              const rewriteServerSearchSse = responses && nativeSearchActive && (hasInlineWeb || hasInlineX);
              let tail = ''; const decoder = new TextDecoder();
              // Observe billing fields while forwarding bytes; when Responses inline search is active,
              // normalize provider server-side `custom_tool_call` search items (e.g. Grok x_keyword_search)
              // before Pi SDK parses them so they are not misclassified as local client tools.
              const body = rewriteServerSearchSse
                ? (() => {
                    const encoder = new TextEncoder();
                    return response.body.pipeThrough(new TransformStream({
                      transform(chunk, destination) {
                        tail += decoder.decode(chunk, { stream: true });
                        let split;
                        while ((split = tail.indexOf('\n')) >= 0) {
                          const rawLine = tail.slice(0, split + 1);
                          tail = tail.slice(split + 1);
                          const trimmed = rawLine.trim();
                          if (!trimmed.startsWith('data:')) {
                            destination.enqueue(encoder.encode(rawLine));
                            continue;
                          }
                          let outLine = rawLine;
                          try {
                            const parsed = JSON.parse(trimmed.slice(5));
                            observeUsage(parsed, 'sse');
                            const rewritten = normalizeServerSideSearchResponsesEvent(parsed, { hasWeb: hasInlineWeb, hasX: hasInlineX });
                            if (rewritten) {
                              const eol = rawLine.endsWith('\r\n') ? '\r\n' : '\n';
                              outLine = `data: ${JSON.stringify(rewritten)}${eol}`;
                            }
                          } catch {}
                          destination.enqueue(encoder.encode(outLine));
                        }
                        if (tail.length > 2 * 1024 * 1024) {
                          destination.enqueue(encoder.encode(tail));
                          tail = '';
                        }
                      },
                      flush(destination) {
                        tail += decoder.decode();
                        if (!tail) return;
                        const trimmed = tail.trim();
                        let outLine = tail;
                        if (trimmed.startsWith('data:')) {
                          try {
                            const parsed = JSON.parse(trimmed.slice(5));
                            observeUsage(parsed, 'sse');
                            const rewritten = normalizeServerSideSearchResponsesEvent(parsed, { hasWeb: hasInlineWeb, hasX: hasInlineX });
                            if (rewritten) outLine = `data: ${JSON.stringify(rewritten)}`;
                          } catch {}
                        }
                        destination.enqueue(encoder.encode(outLine));
                        tail = '';
                      },
                    }));
                  })()
                : response.body.pipeThrough(new TransformStream({ transform(chunk, destination) {
                    destination.enqueue(chunk); tail += decoder.decode(chunk, { stream: true });
                    let split;
                    while ((split = tail.indexOf('\n')) >= 0) {
                      const line = tail.slice(0, split).trim(); tail = tail.slice(split + 1);
                      if (!line.startsWith('data:')) continue;
                      try { observeUsage(JSON.parse(line.slice(5)), 'sse'); } catch {}
                    }
                    if (tail.length > 2 * 1024 * 1024) tail = '';
                  } }));
              return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
            } });

          for await (const event of stream) {
            if (event.type.startsWith('toolcall_') || event.type.endsWith('_delta') && event.delta?.length) outputStarted = true;
            if (deadline.signal.aborted) throw deadline.signal.reason;
            if (signal.aborted && event.type !== 'error') signal.throwIfAborted();
            if (event.type.endsWith('_delta') && event.delta?.length) {
              record.lastProgressAt = new Date().toISOString();
              record.firstProgressAt ||= record.lastProgressAt;
              waitFor('stream-idle', streamIdleWaitMs);
            }
            if (event.type === 'error' && attempt === 0 && nativeSearchActive && !outputStarted && !signal.aborted) {
              const rawErr = [fetchErrorText, event.error?.errorMessage].filter(Boolean).join('\n');
              const classification = classifySearchError(record.httpStatus || 0, rawErr);
              if (['mixed_tools_requires_thinking', 'mixed_tools_unsupported', 'tool_unsupported'].includes(classification.kind)) {
                const searchBindingFresh = !nativeSearch.isFresh || nativeSearch.isFresh(connection.id);
                if (searchBindingFresh) {
                  try {
                    nativeSearch.onRejected?.({
                      connectionId: connection.id,
                      modelId: model.id,
                      api: model.api,
                      baseUrl: model.baseUrl,
                      tools: nativeSearch.tools,
                      hasCustomTools,
                      status: record.httpStatus || 0,
                      error: rawErr.slice(0, 300),
                      classification,
                    });
                  } catch {}
                }
                nativeSearchActive = false;
                retryWithoutNativeSearch = true;
                break;
              }
            }
            if (event.type === 'done' || event.type === 'error') {
              received = event.type === 'done' ? event.message : event.error;
              if (event.type === 'done' && roomCacheThroughMessageId) received.roomCacheThroughMessageId = roomCacheThroughMessageId;
              if (event.type === 'done' && searchCollectors.length) {
                const searchBindingFresh = !nativeSearch?.isFresh || nativeSearch.isFresh(connection.id);
                if (searchBindingFresh) {
                  const finalText = (received?.content || [])
                    .filter(part => part?.type === 'text' && typeof part.text === 'string')
                    .map(part => part.text)
                    .join('\n');
                  const observedList = [];
                  for (const { entry, collector } of searchCollectors) {
                    const ev = collector.finalize(finalText);
                    // A response may carry URL annotations without a search status
                    // event. Keep those URLs without claiming execution or support.
                    if (ev.tool_observed || ev.tool_executed || ev.tool_error ||
                        (searchCollectors.length === 1 && ev.structured_citations.length)) {
                      observedList.push({ source: entry.source, toolKey: entry.toolKey, adapter: entry.adapter?.id || null, ...ev });
                    }
                    if (ev.tool_execution_status === 'completed' || ev.tool_execution_status === 'error') {
                      try {
                        nativeSearch.onObserved?.({
                          connectionId: connection.id,
                          modelId: model.id,
                          api: model.api,
                          baseUrl: model.baseUrl,
                          source: entry.source,
                          toolKey: entry.toolKey,
                          adapter: entry.adapter?.id || null,
                          hasCustomTools,
                          evidence: ev,
                        });
                      } catch {}
                    }
                  }
                  if (observedList.length) received.nativeSearchEvidence = observedList;
                }
              }
              let usage = providerUsage(wireUsage, model.api);
              if (codex && !reportedUsage(usage).usageReported) {
                const fallback = mergeCodexFinalUsage(wireUsage, codexFinalUsage(received));
                if (fallback) {
                  usage = fallback;
                  usageSource = wireUsage ? 'sdk_provider_event_and_final_usage' : 'sdk_final_usage';
                }
              }
              if (usage) {
                Object.assign(record, reportedUsage(usage), { usageSource });
                record.cost = connection.kind === 'api' ? referenceCost(record, model.id,
                  connection.provider === 'deepseek' && new URL(model.baseUrl).hostname === 'api.deepseek.com') : null;
                if (!record.cost && connection.kind === 'api' && received.usage.cost?.total > 0) record.cost = {
                  min: received.usage.cost.total, max: received.usage.cost.total, currency: 'USD', pricingSource: 'Pi model catalog' };
              }
              received.generationBudget = { requested: maxTokens ?? null, sent: record.maxOutputTokens, contextWindow: model.contextWindow,
                input: record.inputTokens, output: record.outputTokens, reasoning: record.reasoningTokens, httpStatus: record.httpStatus || null };
              const turnKind = received.stopReason === 'toolUse' ? 'tool_use'
                : received.stopReason === 'stop' ? 'final_answer'
                : 'other';
              const reasoningStatus = record.effortDowngraded ? 'downgraded_unsupported'
                : record.requestedEffort === 'off' || record.sentReasoningEffort === 'disabled' || record.sentReasoningEffort === 'none' ? 'explicit_off'
                : record.requestedEffort === null && !record.sentReasoningEffort ? 'provider_default'
                : record.reasoningTokens === null ? 'active_unreported'
                : record.reasoningTokens > 0 ? 'active_reported'
                : 'active_reported_zero';
              Object.assign(record, { finishReason: received.stopReason, responseId: received.responseId || null,
                turnKind, reasoningStatus,
                status: event.type === 'done' ? 'succeeded' : signal.aborted ? 'cancelled' : 'failed',
                finishedAt: new Date().toISOString(), latencyMs: Date.now() - started });
              if (event.type === 'error') {
                const baseMsg = received.errorMessage || '模型调用失败';
                const rawMsg = fetchErrorText && fetchErrorText !== baseMsg && !baseMsg.includes(fetchErrorText)
                  ? `${baseMsg} (${fetchErrorText})`
                  : baseMsg;
                received.errorMessage = decorateError(cleanError(rawMsg)); record.error = received.errorMessage;
                recordFailure(received, rawMsg);
                if (!signal.aborted) reportSpeedOutcome(rawMsg);
              } else {
                reportSpeedOutcome('');
              }
              persist(); ended = true;
            }
            output.push(event);
          }
          if (retryWithoutNativeSearch) continue;
          break;
        }
        if (!ended) throw deadline.signal.reason || new Error('模型连接在完整响应前结束');
      } catch (error) {
        if (!ended) {
          const message = decorateError(cleanError(error)), cancelled = signal.aborted;
          if (record) {
            if (wireUsage) Object.assign(record, reportedUsage(providerUsage(wireUsage, model.api)), { usageSource });
            Object.assign(record, { status: cancelled ? 'cancelled' : 'failed', finishReason: cancelled ? 'aborted' : 'error',
              error: message, finishedAt: new Date().toISOString(), latencyMs: Date.now() - started });
          }
          const failure = received || { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() };
          failure.stopReason = cancelled ? 'aborted' : 'error'; failure.errorMessage = message;
          recordFailure(failure, String(error?.message || ''));
          if (!cancelled) reportSpeedOutcome(String(error?.message || ''));
          persist();
          output.push({ type: 'error', reason: failure.stopReason, error: failure });
        }
      } finally {
        if (inFlightSettingId && record?.id) {
          try { this.config.onSpeedInFlight?.(inFlightSettingId, record.id, false); } catch {}
        }
        clearTimeout(stageTimer); this.controllers.delete(controller); output.end();
      }
    })();
    return output;
  }
  stop() { for (const controller of this.controllers) controller.abort(); }
}
