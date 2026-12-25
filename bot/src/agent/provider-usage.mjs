import { reportedUsage, referenceCost } from './usage.mjs';
import { codexTerminalEvents } from './provider-settings.mjs';
import { modelError } from './connections.mjs';
import { randomUUID } from 'node:crypto';

export function providerUsage(usage, api) {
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

export function recordGenerationUsage({ model, signal, started, state, connection, codex, maxTokens, event }) {
  let usage = providerUsage(state.wireUsage, model.api);
  if (codex && !reportedUsage(usage).usageReported) {
    const fallback = mergeCodexFinalUsage(state.wireUsage, codexFinalUsage(state.received));
    if (fallback) {
      usage = fallback;
      state.usageSource = state.wireUsage ? 'sdk_provider_event_and_final_usage' : 'sdk_final_usage';
    }
  }
  if (usage) {
    Object.assign(state.record, reportedUsage(usage), { usageSource: state.usageSource });
    state.record.cost = connection.kind === 'api' ? referenceCost(state.record, model.id,
      connection.provider === 'deepseek' && new URL(model.baseUrl).hostname === 'api.deepseek.com') : null;
    if (!state.record.cost && connection.kind === 'api' && state.received.usage.cost?.total > 0) state.record.cost = {
      min: state.received.usage.cost.total, max: state.received.usage.cost.total, currency: 'USD', pricingSource: 'Pi model catalog' };
  }
  const pricingKnown = Boolean(state.record.cost) || connection.kind !== 'api' || model.pricingKnown === true;
  const resolvedCostUsd = state.record.cost
    ? state.record.cost.max
    : (pricingKnown ? 0 : null);
  state.received.generationBudget = { requested: maxTokens ?? null, sent: state.record.maxOutputTokens, contextWindow: model.contextWindow,
    input: state.record.inputTokens, output: state.record.outputTokens, reasoning: state.record.reasoningTokens, httpStatus: state.record.httpStatus || null,
    costUsd: resolvedCostUsd, pricingKnown };
  const turnKind = state.received.stopReason === 'toolUse' ? 'tool_use'
    : state.received.stopReason === 'stop' ? 'final_answer'
    : 'other';
  const reasoningStatus = state.record.effortDowngraded ? 'downgraded_unsupported'
    : state.record.requestedEffort === 'off' || state.record.sentReasoningEffort === 'disabled' || state.record.sentReasoningEffort === 'none' ? 'explicit_off'
    : state.record.requestedEffort === null && !state.record.sentReasoningEffort ? 'provider_default'
    : state.record.reasoningTokens === null ? 'active_unreported'
    : state.record.reasoningTokens > 0 ? 'active_reported'
    : 'active_reported_zero';
  Object.assign(state.record, { finishReason: state.received.stopReason, responseId: state.received.responseId || null,
    turnKind, reasoningStatus,
    status: event.type === 'done' ? 'succeeded' : signal.aborted ? 'cancelled' : 'failed',
    finishedAt: new Date().toISOString(), latencyMs: Date.now() - started });
}

export function createUsageObserver({ provider, model, secrets, state, codex, responsesProtocol }) {
  const observeUsage = (event, source) => {
    const usage = codex ? (codexTerminalEvents.has(event.type) ? event.response?.usage : null) :
      event?.usage || event?.response?.usage || event?.message?.usage;
    if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
      state.wireUsage = { ...state.wireUsage, ...usage };
      state.usageSource = source;
    }
    const responseModel = responsesProtocol ? event?.response?.model : event?.model;
    if (typeof responseModel === 'string' && responseModel !== state.record.responseModel && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(responseModel) &&
        !model.baseUrl?.includes(responseModel) && ![...secrets].some(secret => secret && responseModel.includes(secret)) &&
        modelError(responseModel) === responseModel && provider.config.redact(responseModel) === responseModel) state.record.responseModel = responseModel;
    const reportedTier = event?.response?.service_tier
      ?? event?.service_tier
      ?? event?.usage?.speed
      ?? event?.message?.usage?.speed
      ?? event?.delta?.usage?.speed
      ?? null;
    if (typeof reportedTier === 'string' && reportedTier.trim()) {
      const rawTier = reportedTier.trim().toLowerCase();
      const sentTier = String(state.record.sentSpeed || state.activeSpeed?.wireValue || '').trim().toLowerCase();
      state.record.rawReportedSpeed = rawTier;
      // ChatGPT/Codex subscription backend always echoes service_tier:"default" even when honoring priority/flex.
      state.record.reportedSpeed = (codex && rawTier === 'default' && (sentTier === 'priority' || sentTier === 'flex'))
        ? sentTier
        : rawTier;
    }
  };
  return observeUsage;
}

export function startUsageRecord({ provider, model, context, requestedReasoning, usageContext, started, state, cleanError, connection,
  unsupportedLevel, thinking, maxTokens, customToolCount }) {
  state.record = { id: randomUUID(), botId: provider.config.botId, ...usageContext,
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
    requestedSpeed: state.activeSpeed?.requestedSpeed || null,
    sentSpeed: null,
    reportedSpeed: null,
    rawReportedSpeed: null,
    speedReason: null,
    api: model.api, contextWindow: model.contextWindow, requestedOutputTokens: maxTokens ?? null,
    messageCount: context.messages?.length || 0, toolCount: customToolCount, maxOutputTokens: null };
  if (state.activeSpeed?.settingId) {
    state.inFlightSettingId = state.activeSpeed.settingId;
    try { provider.config.onSpeedInFlight?.(state.inFlightSettingId, state.record.id, true); } catch {}
  }
  state.reportSpeedOutcome = (rawErr = '') => {
    if (state.speedReported || !state.activeSpeed?.settingId || !state.record) return;
    state.speedReported = true;
    const safeErr = rawErr ? cleanError(rawErr) : '';
    if (state.record.requestedSpeed && !state.record.reportedSpeed && !safeErr) {
      state.record.speedReason = 'unreported';
    } else if (state.record.requestedSpeed && state.record.reportedSpeed) {
      state.record.speedReason = `reported:${state.record.reportedSpeed}`;
    } else if (safeErr) {
      state.record.speedReason = String(safeErr).slice(0, 220);
    }
    try {
      provider.config.onSpeedResult?.({
        roomId: usageContext?.roomId || null,
        settingId: state.activeSpeed.settingId,
        settingsRevision: state.activeSpeed.revision,
        connectionId: state.record.connectionId || null,
        protocol: model.api,
        modelId: model.id,
        purpose: usageContext?.purpose || 'conversation',
        requestedSpeed: state.activeSpeed.requestedSpeed,
        sentWireValue: state.record.sentSpeed || state.activeSpeed.wireValue || null,
        reportedWireValue: state.record.reportedSpeed || null,
        rawReportedWireValue: state.record.rawReportedSpeed || null,
        httpStatus: state.record.httpStatus || null,
        errorText: safeErr,
      });
    } catch {}
  };
}
