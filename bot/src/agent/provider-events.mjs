import { codexTerminalEvents } from './provider-settings.mjs';
import { recordGenerationUsage } from './provider-usage.mjs';
import { isQuotaExhaustedErrorText } from './provider-transport.mjs';
import { MAX_INLINE_RETRY_AFTER_MS } from './provider-queue.mjs';
import { classifySearchError, createSearchEvidenceCollector } from '../../../capabilities/services/web-search-protocols.mjs';

export function createOnProviderStreamEvent({ onProviderStreamEvent, state, waitFor, codex, firstProgressWaitMs, streamIdleWaitMs, observeUsage,
  searchCollectors }) {
  return async (event, model) => {
    if (event?.type === 'response.created') waitFor('first-progress', firstProgressWaitMs);
    if (event?.type === 'response.output_item.added' && event.item?.type && !['message', 'reasoning'].includes(event.item.type))
      state.outputStarted = true;
    if (codex && event?.response && (event.type === 'response.created' || codexTerminalEvents.has(event.type))) {
      try { observeUsage(event, 'sdk_provider_event'); } catch {}
    }
    if (searchCollectors.length) {
      let sawSearch = false;
      for (const { collector } of searchCollectors) {
        try { if (collector.observeStreamEvent(event)) sawSearch = true; } catch {}
      }
      if (sawSearch) {
        state.record.lastProgressAt = new Date().toISOString();
        state.record.firstProgressAt ||= state.record.lastProgressAt;
        waitFor('stream-idle', streamIdleWaitMs);
      }
    }
    await onProviderStreamEvent?.(event, model);
  };
}

function finalizeSearchEvidence({ model, nativeSearch, state, connection, hasCustomTools, searchCollectors, event }) {
  if (event.type === 'done' && searchCollectors.length) {
    const searchBindingFresh = !nativeSearch?.isFresh || nativeSearch.isFresh(connection.id);
    if (searchBindingFresh) {
      const finalText = (state.received?.content || [])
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
      if (observedList.length) state.received.nativeSearchEvidence = observedList;
    }
  }
}

export function commitTerminalEvent({ model, signal, nativeSearch, started, state, cleanError, decorateError, recordFailure, persist, connection,
  codex, maxTokens, hasCustomTools, searchCollectors, event }) {
  state.received = event.type === 'done' ? event.message : event.error;
  if (event.type === 'done' && state.roomCacheThroughMessageId) state.received.roomCacheThroughMessageId = state.roomCacheThroughMessageId;
  finalizeSearchEvidence({ model, nativeSearch, state, connection, hasCustomTools, searchCollectors, event });
  recordGenerationUsage({ model, signal, started, state, connection, codex, maxTokens, event });
  if (event.type === 'error') {
    const baseMsg = state.received.errorMessage || '模型调用失败';
    const rawMsg = state.fetchErrorText && state.fetchErrorText !== baseMsg && !baseMsg.includes(state.fetchErrorText)
      ? `${baseMsg} (${state.fetchErrorText})`
      : baseMsg;
    state.received.errorMessage = decorateError(cleanError(rawMsg)); state.record.error = state.received.errorMessage;
    recordFailure(state.received, rawMsg);
    if (!signal.aborted) state.reportSpeedOutcome(rawMsg);
  } else {
    state.reportSpeedOutcome('');
  }
  persist(); state.ended = true;
}

const ENCRYPTED_REASONING_REJECTED_RE = /encrypted\s+content.*could\s+not\s+be\s+(?:verified|decrypted|parsed)|invalid.*thinking.*signature/i;

export function stripOpaqueReasoningSignatures(context) {
  if (!context || !Array.isArray(context.messages)) return { context, stripped: false };
  let stripped = false;
  const messages = context.messages.map(message => {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return message;
    let msgChanged = false;
    const content = message.content.map(part => {
      if (!part || part.type !== 'thinking') return part;
      if (!part.thinkingSignature && !part.signature && !part.encrypted_content) return part;
      msgChanged = true;
      stripped = true;
      const cleaned = { ...part };
      delete cleaned.thinkingSignature;
      delete cleaned.signature;
      delete cleaned.encrypted_content;
      return cleaned;
    });
    return msgChanged ? { ...message, content } : message;
  });
  return stripped ? { context: { ...context, messages }, stripped: true } : { context, stripped: false };
}

export function shouldRetryEncryptedReasoning({ signal, state, alreadyRetried = false, attempt = 0, event }) {
  if (event.type !== 'error' || alreadyRetried || state.outputStarted || signal.aborted) return false;
  if (state.record?.httpStatus && state.record.httpStatus !== 400) return false;
  const rawErr = [state.fetchErrorText, event.error?.errorMessage].filter(Boolean).join('\n');
  return ENCRYPTED_REASONING_REJECTED_RE.test(rawErr);
}

export function shouldRetrySearch({ model, signal, nativeSearch, state, connection, hasCustomTools, alreadyRetried = false, attempt = 0, event }) {
  if (event.type === 'error' && !alreadyRetried && state.nativeSearchActive && !state.outputStarted && !signal.aborted) {
    const rawErr = [state.fetchErrorText, event.error?.errorMessage].filter(Boolean).join('\n');
    const classification = classifySearchError(state.record.httpStatus || 0, rawErr);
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
            status: state.record.httpStatus || 0,
            error: rawErr.slice(0, 300),
            classification,
          });
        } catch {}
      }
      state.nativeSearchActive = false;
      return true;

    }
  }
}

export function shouldRetryRateLimit({ signal, state, retriedRateLimit = 0, event }) {
  if (event.type !== 'error' || retriedRateLimit >= 2 || state.outputStarted || signal.aborted) return false;
  if (state.record?.httpStatus !== 429) return false;
  // If upstream asks us to wait longer than MAX_INLINE_RETRY_AFTER_MS (60s), record cooldown
  // and hand the 429 back to the outer scheduler instead of blocking this stream inline.
  if (Number.isFinite(state.retryAfterMs) && state.retryAfterMs > MAX_INLINE_RETRY_AFTER_MS) return false;
  const rawErr = [state.fetchErrorText, event.error?.errorMessage].filter(Boolean).join('\n');
  if (isQuotaExhaustedErrorText(rawErr)) return false;
  return true;
}

export function prepareStreamAttempt(nativeSearch, resolveInferenceSpeed, state, attempt) {
  if (attempt > 0 && typeof resolveInferenceSpeed === 'function') {
    try {
      state.activeSpeed = resolveInferenceSpeed() || null;
      state.record.requestedSpeed = state.activeSpeed?.requestedSpeed || null;
      state.record.sentSpeed = null;
      state.record.reportedSpeed = null;
    } catch {}
  }
  state.beforeFetchDone = false;
  state.received = undefined;
  state.wireUsage = undefined;
  state.usageSource = undefined;
  state.fetchErrorText = '';
  state.transportFault = undefined;
  state.retryAfterMs = null;
  state.outputStarted = false;
  state.record.httpStatus = undefined;
  const searchCollectors = state.nativeSearchActive
    ? nativeSearch.tools.map(entry => ({
        entry,
        collector: createSearchEvidenceCollector({
          protocol: entry.adapter?.evidenceProtocol || 'responses',
          source: entry.source || 'web',
        }),
      }))
    : [];
  return searchCollectors;
}
