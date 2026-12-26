import { zstdDecompressSync } from 'node:zlib';
import { normalizeServerSideSearchResponsesEvent } from '../../../capabilities/services/web-search-protocols.mjs';
import { transientNetworkCodes, timeoutError } from './provider-settings.mjs';
import { modelError } from './connections.mjs';
import { isVisionUnsupportedError } from '../../../capabilities/shared/vision-probe.mjs';
import { reportedUsage } from './usage.mjs';
import { providerUsage } from './provider-usage.mjs';
import { parseRetryAfterMs } from './provider-queue.mjs';

const QUOTA_ERROR_PATTERN = /insufficient_quota|quota[_\s-]?exceeded|billing|credit[s]?\s*(exhausted|insufficient|limit)|balance\s*(is\s*)?(insufficient|low|zero)|usage[_\s-]?limit|limit[_\s-]?reached|spending[_\s-]?limit|plan[_\s-]?limit|额度|余额不足/;

export function isQuotaExhaustedErrorText(text) {
  return QUOTA_ERROR_PATTERN.test(String(text || '').toLowerCase());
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

function observeResponseBody({ nativeSearch, state, responses, observeUsage, response }) {
  const hasInlineWeb = state.nativeSearchActive && nativeSearch.tools.some(t => t?.source === 'web');
  const hasInlineX = state.nativeSearchActive && nativeSearch.tools.some(t => t?.source === 'x');
  const rewriteServerSearchSse = responses && state.nativeSearchActive && (hasInlineWeb || hasInlineX);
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
}

export function createFetch({ beforeFetch, nativeSearch, secrets, state, waitFor, responses, codex, firstProgressWaitMs, observeUsage,
  recordSentWire }) {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const bearer = headers.get('authorization'); if (bearer) secrets.add(bearer.replace(/^Bearer\s+/i, ''));
    if (headers.get('x-api-key')) secrets.add(headers.get('x-api-key'));
    const wire = readWirePayload(init?.body, headers);
    if (!state.beforeFetchDone) {
      await beforeFetch?.();
      state.beforeFetchDone = true;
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
      state.fetchErrorText = parts.join(' | ');
      if (causes.some(cause => transientNetworkCodes.has(cause?.code))) state.transportFault = 'network-before-headers';
      throw error;
    }
    state.record.httpStatus = response.status;
    if (response.status === 429) {
      state.retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    }
    waitFor('first-progress', firstProgressWaitMs);
    if (codex || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
    return observeResponseBody({ nativeSearch, state, responses, observeUsage, response });
  };
}

export function createStreamLifecycle({ provider, model, signal, deadline, secrets, state }) {
  const waitFor = (phase, ms) => {
    clearTimeout(state.stageTimer);
    state.stageTimer = setTimeout(() => {
      if (state.record) state.record.timeoutPhase = phase;
      deadline.abort(timeoutError(phase));
    }, ms);
  };
  const cleanError = error => {
    let message = String(error?.message || error);
    for (const secret of secrets) if (secret) message = message.split(secret).join('[redacted]');
    return (provider.config.redact.error || provider.config.redact)({ message: modelError(message) }).message;
  };
  const decorateError = message => !message || signal.aborted || message.includes(model.id) ? message : `${message} [${state.failureTag}]`;
  const classifyProviderFault = (http, text) => {
    const lower = String(text || '').toLowerCase();
    const authPattern = /invalid[_\s-]?api[_\s-]?key|unauthorized|authentication|token.*(expired|invalid|revoked)|(expired|invalid|revoked)[\s_-]+(?:access[\s_-]+|refresh[\s_-]+|auth[\s_-]+|session[\s_-]+)?token|session[\s_-]+expired|re-?authenticate|重新登录|登录已过期|登录刷新失败|请先配置 api key|尚未.*登录/;
    if (http === 402 || (http === 429 && QUOTA_ERROR_PATTERN.test(lower)) || (!http && QUOTA_ERROR_PATTERN.test(lower))) {
      return { code: 'quota_exhausted', http_status: http || null, connection_id: state.record?.connectionId || null };
    }
    if (http === 401 || http === 403 || (!http && authPattern.test(lower))) {
      return { code: 'auth_expired', http_status: http || null, connection_id: state.record?.connectionId || null };
    }
    if (http === 400 || http === 404 || http === 422) {
      return { code: 'provider_request_rejected', http_status: http, connection_id: state.record?.connectionId || null };
    }
    return null;
  };
  const recordFailure = (message, rawErrorText = '') => {
    if (!state.record || signal.aborted) return;
    // Some SDKs throw before onResponse and expose only "400: {...}".
    // Only interpret a leading protocol status, never numbers in the body.
    const status = /^\s*(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?(400|404|422)(?=[:\s]|$)/i.exec(rawErrorText);
    if (!state.record.httpStatus && status) state.record.httpStatus = Number(status[1]);
    const http = state.record.httpStatus;
    const errText = [rawErrorText, state.fetchErrorText, message?.errorMessage, state.record.error].filter(Boolean).join('\n');
    if (state.record.sentImageCount > 0 && isVisionUnsupportedError(http, errText)) {
      try {
        provider.config.onVisionUnsupported?.({
          connectionId: state.record.connectionId || null,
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
      state.record.providerFault = message.providerFault = providerFault;
      state.record.transportFailure = message.transportFailure = { phase: providerFault.code, before_output: !state.outputStarted, retryable: false };
      return;
    }
    const phase = state.record.timeoutPhase ?? state.transportFault ?? (http === 429 ? 'rate-limited' : http >= 500 ? 'provider-unavailable' : undefined);
    if (!phase) return;
    const visibleOutput = message.content?.some(part => part.type === 'toolCall' || part.type === 'image' || part.text);
    const partial = state.outputStarted || state.record.firstProgressAt || state.record.outputTokens > 0 ||
      visibleOutput || message.content?.some(part => part.thinking);
    const httpRetryable = !(http >= 400 && http < 500 && http !== 429);
    const retryableStreamIdle = phase === 'stream-idle' && !visibleOutput && httpRetryable;
    const failure = { phase, before_output: retryableStreamIdle ? true : !partial,
      retryable: retryableStreamIdle || !partial && httpRetryable &&
        ['connection', 'first-progress', 'network-before-headers', 'rate-limited', 'provider-unavailable'].includes(phase) };
    state.record.transportFailure = message.transportFailure = failure;
  };
  const persist = () => {
    if (!state.record) return;
    try { provider.config.recordUsage?.(state.record); }
    catch {
      if (state.record.usageWriteFailed) return;
      state.record.usageWriteFailed = true;
      provider.config.reportUsageError?.();
    }
  };
  return { waitFor, cleanError, decorateError, recordFailure, persist };
}

export function handleStreamFailure({ model, output, signal, started, state, cleanError, decorateError, recordFailure, persist, error }) {
  if (!state.ended) {
    if (state.record && Number.isInteger(error?.status)) state.record.httpStatus ??= error.status;
    const message = decorateError(cleanError(error)), cancelled = signal.aborted;
    if (state.record) {
      if (state.wireUsage) Object.assign(state.record, reportedUsage(providerUsage(state.wireUsage, model.api)), { usageSource: state.usageSource });
      Object.assign(state.record, { status: cancelled ? 'cancelled' : 'failed', finishReason: cancelled ? 'aborted' : 'error',
        error: message, finishedAt: new Date().toISOString(), latencyMs: Date.now() - started });
    }
    const failure = state.received || { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() };
    failure.stopReason = cancelled ? 'aborted' : 'error'; failure.errorMessage = message;
    recordFailure(failure, String(error?.message || ''));
    if (!cancelled) state.reportSpeedOutcome(String(error?.message || ''));
    persist();
    output.push({ type: 'error', reason: failure.stopReason, error: failure });
  }
}
