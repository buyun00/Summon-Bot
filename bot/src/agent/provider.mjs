import { prepareWireModel, prepareWireHooks, createOnPayload } from './provider-wire.mjs';
import { createUsageObserver, startUsageRecord } from './provider-usage.mjs';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai';
import { prepareProviderTools } from './provider-tools.mjs';
import { connectionWaitMs } from './provider-settings.mjs';
import { prepareStreamAttempt, createOnProviderStreamEvent, shouldRetrySearch, shouldRetryEncryptedReasoning, shouldRetryRateLimit, stripOpaqueReasoningSignatures, commitTerminalEvent } from './provider-events.mjs';
import { createFetch, handleStreamFailure, createStreamLifecycle, isQuotaExhaustedErrorText } from './provider-transport.mjs';
import { ConnectionRateQueue, MAX_INLINE_RETRY_AFTER_MS, priorityForPurpose } from './provider-queue.mjs';

function contextHasImages(context) {
  return Boolean(Array.isArray(context?.messages) && context.messages.some(msg =>
    Array.isArray(msg?.content) && msg.content.some(part =>
      part?.type === 'image' || part?.type === 'input_image' || part?.type === 'image_url')));
}

async function runProviderStream({ provider, model, context, options, output, controller, signal, deadline, requestSignal, onPayload,
  onProviderStreamEvent, roomCache, cacheSessionId, requestedReasoning, usageContext, beforeFetch,
  nativeSearch, resolveInferenceSpeed, streamOptions, started, secrets, state, waitFor, cleanError,
  decorateError, recordFailure, persist }) {
  try {
    const { connection, unsupportedLevel, effectiveRequestedReasoning, deepseekThinking, openCodeGo, responses, codex,
      responsesProtocol, completions, thinking, effort, wireModel, runtime, cacheRoomHistory, reasoning,
      firstProgressWaitMs, streamIdleWaitMs, validateReasoning } = prepareWireModel({ provider, model, roomCache, requestedReasoning, streamOptions, state });
    const observeUsage = createUsageObserver({ provider, model, secrets, state, codex, responsesProtocol });
    const maxTokens = Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0
      ? Math.min(options.maxTokens, model.outputTokenLimit ?? model.maxTokens ?? options.maxTokens)
      : undefined;
    const wire = prepareProviderTools(context);
    const { customToolCount } = wire;
    context = wire.context;
    startUsageRecord({ provider, model, context, requestedReasoning, usageContext, started, state, cleanError, connection,
      unsupportedLevel, thinking, maxTokens, customToolCount });
    persist();
    const { recordSentWire, hasCustomTools, mergeNativeSearchPayload } = prepareWireHooks({ model, context, cacheSessionId, nativeSearch, state, persist, responsesProtocol, validateReasoning,
      customToolCount });

    const queuePriority = priorityForPurpose(usageContext?.purpose);
    let retriedSearch = false;
    let retriedEncryptedReasoning = false;
    let retriedRateLimit = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const releaseSlot = await provider.rateQueue.acquire(connection.id, { priority: queuePriority, signal });
      let retryStream = false;
      try {
        waitFor('connection', connectionWaitMs);
        const searchCollectors = prepareStreamAttempt(nativeSearch, resolveInferenceSpeed, state, attempt);

        const codexTransport = (usageContext?.purpose === 'visual_inspect' || contextHasImages(context)) ? 'sse' : 'auto';
        const isLongLivedPurpose = usageContext?.purpose === 'conversation' || usageContext?.purpose === 'deep_discuss' || usageContext?.purpose === 'pi_session';
        const effectiveBaseUrl = (wireModel.baseUrl || model.baseUrl || '').replace(/\/+$/, '');
        const directOpenAIResponses = connection.kind === 'api' && connection.provider === 'openai' && responses
          && effectiveBaseUrl === 'https://api.openai.com/v1';
        const directAnthropicOfficial = connection.kind === 'api' && connection.provider === 'anthropic'
          && (!effectiveBaseUrl || effectiveBaseUrl === 'https://api.anthropic.com');
        const effectiveCacheRetention = streamOptions.cacheRetention !== undefined
          ? streamOptions.cacheRetention
          : (isLongLivedPurpose && directOpenAIResponses
              ? 'long'
              : (directAnthropicOfficial && usageContext?.longLivedActiveTaskRoom === true ? 'long' : undefined));
        const stream = runtime.models.streamSimple(wireModel, context, { ...streamOptions,
          ...(effectiveCacheRetention !== undefined ? { cacheRetention: effectiveCacheRetention } : {}),
          reasoning, ...(maxTokens !== undefined ? { maxTokens } : {}), signal: requestSignal,
          ...(state.activeSpeed?.wireParam === 'service_tier' && state.activeSpeed.wireValue ? { serviceTier: state.activeSpeed.wireValue } : {}),
          // The SDK uses this for its HTTP header wait. Stream lifetime is
          // governed separately by meaningful deltas and the caller's stop.
          timeoutMs: connectionWaitMs + 1000,
          onResponse: (response, responseModel) => {
            state.record.httpStatus = response.status;
            return streamOptions.onResponse?.(response, responseModel);
          },
          sessionId: cacheSessionId || usageContext?.sessionId || options.sessionId || `summon-${connection.id}`, maxRetries: 0,
          ...(connection.kind === 'codex' ? { transport: codexTransport } : {}),
          onProviderStreamEvent: createOnProviderStreamEvent({ onProviderStreamEvent, state, waitFor, codex, firstProgressWaitMs, streamIdleWaitMs, observeUsage,
            searchCollectors }),
          onPayload: createOnPayload({ context, onPayload, roomCache, beforeFetch, state, effectiveRequestedReasoning, deepseekThinking, openCodeGo,
            codex, responsesProtocol, completions, thinking, effort, cacheRoomHistory, recordSentWire,
            mergeNativeSearchPayload }),
          fetch: createFetch({ beforeFetch, nativeSearch, secrets, state, waitFor, responses, codex, firstProgressWaitMs, observeUsage,
            recordSentWire }) });

        for await (const event of stream) {
          if (event.type.startsWith('toolcall_') || event.type.endsWith('_delta') && event.delta?.length) state.outputStarted = true;
          if (deadline.signal.aborted) throw deadline.signal.reason;
          if (signal.aborted && event.type !== 'error') signal.throwIfAborted();
          if (event.type.endsWith('_delta') && event.delta?.length) {
            state.record.lastProgressAt = new Date().toISOString();
            state.record.firstProgressAt ||= state.record.lastProgressAt;
            waitFor('stream-idle', streamIdleWaitMs);
          }
          if (shouldRetrySearch({ model, signal, nativeSearch, state, connection, hasCustomTools, alreadyRetried: retriedSearch, attempt, event })) {
            retriedSearch = true;
            retryStream = true;
            break;
          }
          if (shouldRetryEncryptedReasoning({ signal, state, alreadyRetried: retriedEncryptedReasoning, attempt, event })) {
            const stripped = stripOpaqueReasoningSignatures(context);
            if (stripped.stripped) {
              context = stripped.context;
              retriedEncryptedReasoning = true;
              retryStream = true;
              break;
            }
          }
          if (shouldRetryRateLimit({ signal, state, retriedRateLimit, event })) {
            provider.rateQueue.noteRateLimit(connection.id, state.retryAfterMs);
            retriedRateLimit += 1;
            retryStream = true;
            break;
          }
          if (event.type === 'done' || event.type === 'error') {
            if (event.type === 'done') provider.rateQueue.noteSuccess(connection.id);
            else if (state.record.httpStatus === 429 && !isQuotaExhaustedErrorText([state.fetchErrorText, event.error?.errorMessage].filter(Boolean).join('\n'))) {
              provider.rateQueue.noteRateLimit(connection.id, state.retryAfterMs);
            }
            commitTerminalEvent({ model, signal, nativeSearch, started, state, cleanError, decorateError, recordFailure, persist, connection,
              codex, maxTokens, hasCustomTools, searchCollectors, event });
          }
          output.push(wire.restoreEvent(event));
        }
      } catch (attemptError) {
        const status = state.record.httpStatus ?? attemptError?.status;
        const errText = [state.fetchErrorText, attemptError?.message].filter(Boolean).join('\n');
        if (!state.outputStarted && !signal.aborted && status === 429 && !isQuotaExhaustedErrorText(errText)) {
          provider.rateQueue.noteRateLimit(connection.id, state.retryAfterMs);
          const withinInlineWait = !Number.isFinite(state.retryAfterMs) || state.retryAfterMs <= MAX_INLINE_RETRY_AFTER_MS;
          if (retriedRateLimit < 2 && withinInlineWait) {
            retriedRateLimit += 1;
            retryStream = true;
          } else {
            throw attemptError;
          }
        } else {
          throw attemptError;
        }
      } finally {
        clearTimeout(state.stageTimer);
        releaseSlot();
      }
      if (retryStream) continue;
      break;
    }
    if (!state.ended) throw deadline.signal.reason || new Error('模型连接在完整响应前结束');
  } catch (error) {
    handleStreamFailure({ model, output, signal, started, state, cleanError, decorateError, recordFailure, persist, error });
  } finally {
    if (state.inFlightSettingId && state.record?.id) {
      try { provider.config.onSpeedInFlight?.(state.inFlightSettingId, state.record.id, false); } catch {}
    }
    clearTimeout(state.stageTimer); provider.controllers.delete(controller); output.end();
  }
}

export class ModelProvider {
  constructor(config) {
    this.config = { redact: value => value, ...config };
    this.controllers = new Set();
    this.rateQueue = new ConnectionRateQueue();
  }
  stream(model, context, options = {}) {
    const output = new AssistantMessageEventStream(), controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const deadline = new AbortController(), requestSignal = AbortSignal.any([signal, deadline.signal]);
    const { timeoutMs: _ignoredTimeoutMs, onPayload, onProviderStreamEvent, roomCache, cacheSessionId, reasoning: requestedReasoning = null,
      usageContext, beforeFetch, nativeSearch = null, inferenceSpeed = null, resolveInferenceSpeed = null, ...streamOptions } = options;
    this.controllers.add(controller);
    const started = Date.now(), secrets = new Set();
    // Each in-flight stream owns its timers, usage and failure details across search retries.
    const state = {
      ended: false, speedReported: false, activeSpeed: inferenceSpeed, inFlightSettingId: null,
      reportSpeedOutcome: () => {}, fetchErrorText: '', outputStarted: false,
      failureTag: `${model.provider}/${model.id}${requestedReasoning !== null ? ` · effort=${requestedReasoning}` : ''}`,
    };
    const { waitFor, cleanError, decorateError, recordFailure, persist } = createStreamLifecycle({ provider: this, model, signal, deadline, secrets, state });

    void runProviderStream({ provider: this, model, context, options, output, controller, signal, deadline, requestSignal, onPayload,
      onProviderStreamEvent, roomCache, cacheSessionId, requestedReasoning, usageContext, beforeFetch,
      nativeSearch, resolveInferenceSpeed, streamOptions, started, secrets, state, waitFor, cleanError,
      decorateError, recordFailure, persist });

    return output;
  }
  stop() { for (const controller of this.controllers) controller.abort(); }
}
