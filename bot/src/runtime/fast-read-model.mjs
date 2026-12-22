import { runtimeFailure } from '../storage/runtime-records.mjs';
import { fastReadSessionKey } from './fast-read-batch.mjs';
import { contextTokens } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { lowestThinkingLevel, boundModel } from '../agent/model.mjs';
import { randomUUID } from 'node:crypto';
import { permissionFallback } from './fast-read-access.mjs';

const FAST_READ_RETRY_DELAY_MS = 1_500;
const FAST_READ_MAX_RETRIES = 1;
const NON_RETRYABLE_CODES = new Set([
  'access_revoked', 'room_forbidden', 'bot_paused', 'updating', 'runtime_closed', 'cancelled',
  'connection_forbidden', 'model_grant_required', 'model_binding_changed', 'context_limit',
  'auth_failed', 'quota_exhausted',
]);

function isRetryableFastReadFailure({ answer = null, error = null, signal = null } = {}) {
  if (signal?.aborted) return false;
  if (error) {
    if (NON_RETRYABLE_CODES.has(error.code)) return false;
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return false;
    if (error.code === 'MODEL_DEADLINE' || error.status === 408 || error.status === 429 || error.status >= 500) return true;
    return /timed?\s*out|timeout|econnreset|econnrefused|etimedout|fetch failed|socket|502|503|504|429/i.test(String(error.message || ''));
  }
  if (answer) {
    if (answer.stopReason === 'stop') return false;
    if (answer.providerFault?.code) return false;
    if (answer.transportFailure?.retryable) return true;
    const msg = String(answer.errorMessage || '');
    if (/400|401|403|404|422|bad.?request|invalid.?request|invalid.?api.?key|unauthorized|forbidden|context.?length|model.?not.?found|quota/i.test(msg)) return false;
    return true;
  }
  return false;
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolveWait, rejectAbort) => {
    if (signal?.aborted) {
      rejectAbort(signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      rejectAbort(signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolveWait();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export async function reserveFastReadCache({ reader, bot, roomId, controller, check }) {
  const cacheSessionId = fastReadSessionKey('fr', bot.id, roomId);
  // Serialize concurrent fast_read calls only for the SAME (bot, room) cacheSessionId.
  let releaseCacheSlot = null;
  if (cacheSessionId) {
    const prev = reader.cacheChains.get(cacheSessionId) || Promise.resolve();
    let doneSlot;
    const next = new Promise(r => { doneSlot = r; });
    const tailChain = prev.then(() => next);
    reader.cacheChains.set(cacheSessionId, tailChain);
    releaseCacheSlot = doneSlot;
    void tailChain.then(() => {
      if (reader.cacheChains.get(cacheSessionId) === tailChain) reader.cacheChains.delete(cacheSessionId);
    });
    try {
      await Promise.race([
        prev,
        new Promise((_, rejectAbort) => {
          if (controller.signal.aborted) rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
          else controller.signal.addEventListener('abort', () => rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409)), { once: true });
        }),
      ]);
      check();
    } catch (waitErr) {
      releaseCacheSlot();
      throw waitErr;
    }
  }
  return { cacheSessionId, releaseCacheSlot };
}

export async function requestFastRead({ reader, bot, roomId, controller, actor, fastReadRunId, context, check, modelSelection, model, messages,
  cacheSessionId, releaseCacheSlot }) {
  let beforeFetchError = null;
  let answer = null;
  let usedAttempt = 0;
  let toolCallsUsed = 0;
  try {
    const estimate = contextTokens(messages);

    for (let attempt = 0; attempt <= FAST_READ_MAX_RETRIES; attempt++) {
      usedAttempt = attempt;
      check();
      beforeFetchError = null;
      let lease = null;
      try {
        lease = reader.platform.acquireModel(context(), { reserve_tokens: Math.max(0, Math.floor(estimate)) });
        const auxRes = await runAuxModelWithTools({
          runtime: reader.runtime,
          model,
          messages,
          roomId,
          actor,
          allowReadOnlyEngine: true,
          streamOptions: {
            signal: controller.signal,
            // #12: Honor configured fast_read thinkingLevel instead of hard-locking to lowestThinkingLevel!
            reasoning: model.thinkingLevel || lowestThinkingLevel(model),
            cacheSessionId,
            usageContext: {
              purpose: 'fast_read',
              botId: bot.id,
              roomId,
              sessionId: cacheSessionId,
              runId: attempt === 0 ? fastReadRunId : randomUUID(),
              chargeAccount: 'host',
              hostUsageId: lease.id,
              submittedBy: actor,
            },
            beforeFetch: async () => {
              try {
                await reader.runtime.checkInstallation();
                check();
                if (!reader.platform.canUseModel(actor, modelSelection.connection_id)) {
                  throw runtimeFailure('connection_forbidden', 'The fast-read model connection is no longer authorized', 403,
                    permissionFallback('before_fetch', modelSelection.connection_id));
                }
                boundModel(reader.runtime.model, modelSelection);
              } catch (error) {
                beforeFetchError = error;
                throw error;
              }
            },
          },
        });
        answer = auxRes.message;
        toolCallsUsed = auxRes.toolCallsUsed || 0;
        lease.finish({ tokens: auxRes.totalTokens, outcome: answer?.stopReason || 'unknown' });
      } catch (error) {
        lease?.finish({ outcome: 'failed' });
        const effectiveErr = beforeFetchError || error;
        if (attempt < FAST_READ_MAX_RETRIES && !beforeFetchError && isRetryableFastReadFailure({ error: effectiveErr, signal: controller.signal })) {
          await sleepWithSignal(FAST_READ_RETRY_DELAY_MS, controller.signal);
          continue;
        }
        throw effectiveErr;
      }

      if (beforeFetchError) throw beforeFetchError;
      if (answer?.stopReason === 'stop') break;
      if (attempt < FAST_READ_MAX_RETRIES && isRetryableFastReadFailure({ answer, signal: controller.signal })) {
        await sleepWithSignal(FAST_READ_RETRY_DELAY_MS, controller.signal);
        continue;
      }
      break;
    }
  } finally {
    releaseCacheSlot?.();
  }
  return { beforeFetchError, answer, usedAttempt, toolCallsUsed };
}
