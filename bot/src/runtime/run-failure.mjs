import {
  botRef, cleanError, executionRef, recordKey, runtimeRecords as R, sessionRef,
  terminalCallStates,
} from '../storage/runtime-records.mjs';

function retrySchedule(inbox, run, controller, error, code, latestRun) {
  let transportRetry;
  if ((code === 'model_transport_interrupted' || code === 'model_response_incomplete') && !controller.signal.aborted) {
    const completed = inbox.transcript(run.id).findLast(message => message.role === 'toolResult' ||
      message.role === 'assistant' && ['stop', 'toolUse'].includes(message.stopReason));
    const position = recordKey(latestRun.input_revision, latestRun.injected_event_ids.at(-1), completed?.timestamp);
    const attempts = latestRun.transport_retry?.position === position ? latestRun.transport_retry.attempts + 1 : 1;
    transportRetry = { position, attempts };
  }
  const transientCodes = ['access_changed', 'connection_unavailable', 'updating', 'call_result_unknown'];
  let transientRetry;
  if (transientCodes.includes(code) && !controller.signal.aborted) {
    const attempts = latestRun.transient_retry?.code === code ? latestRun.transient_retry.attempts + 1 : 1;
    transientRetry = { code, attempts };
  }
  const isRateLimited = code === 'model_transport_interrupted' && (
    error.details?.phase === 'rate-limited' ||
    /\b429\b|overloaded|rate.?limit/i.test(String(error.message || ''))
  );
  const maxTransportAttempts = isRateLimited ? 5 : 4;
  const maxTransientAttempts = 5;
  const retry = !controller.signal.aborted &&
    (transportRetry?.attempts <= maxTransportAttempts || (transientRetry && transientRetry.attempts <= maxTransientAttempts));
  const rateLimitDelays = [5000, 15000, 30000, 60000, 120000];
  const transportDelays = [2000, 8000, 20000, 45000];
  const retryDelayMs = transportRetry
    ? (isRateLimited
        ? (rateLimitDelays[Math.min(rateLimitDelays.length - 1, Math.max(0, transportRetry.attempts - 1))])
        : (transportDelays[Math.min(transportDelays.length - 1, Math.max(0, transportRetry.attempts - 1))]))
    : transientRetry
      ? Math.min(160000, 10000 * (2 ** (transientRetry.attempts - 1)))
      : 10000;
  const retryAt = retry ? Date.now() + retryDelayMs : null;
  return { transportRetry, transientRetry, retry, retryAt };
}

export class RunFailures {
  constructor({ platform, ledger, controls, receipts, taskObserver, deepTrack = null, wake = null, emit, clean }) {
    this.platform = platform;
    this.ledger = ledger;
    this.controls = controls;
    this.receipts = receipts;
    this.taskObserver = taskObserver;
    this.deepTrack = deepTrack;
    this.wake = wake;
    this.emit = emit;
    this.clean = clean;
  }

  markFailedWakeups(inbox, bot, code, unprocessedIds) {
    for (const eventId of unprocessedIds) {
      this.platform.deliveries.recordWakeupOutcome(eventId, bot.id, { outcome: 'failed', error: code });
      const ev = inbox.event(eventId);
      if (ev?.type === 'call.receipt' && ev.target?.kind === 'session') {
        const sess = this.platform.executions.record(ev.target);
        if (sess && sess.origin_room) {
          this.platform.deliverResultToHost?.({
            reason: 'owner_run_suspended',
            session: sess,
            callId: ev.call_id,
            status: ev.status,
            receipt: { kind: 'event', id: ev.id },
          });
        }
      }
    }
  }

  handleRunFailure({ inbox, conversation, run, bot, job, controller, piSessionId, piStartedAtMs, refs }, error) {
    const code = error.code || 'runtime_error';
    const latestRun = inbox.run(run.id);
    const { transportRetry, transientRetry, retry, retryAt } = retrySchedule(inbox, run, controller, error, code, latestRun);
    const roomRevoked = code === 'execution_not_found' && conversation.kind === 'room' &&
      (this.platform.canParticipateInSpace
        ? !this.platform.canParticipateInSpace(botRef(bot.id), conversation.space, { requireUnarchived: true })
        : !this.platform.canReadSpace(botRef(bot.id), conversation.space));
    const explicitInterrupt = controller.signal.aborted && controller.signal.reason?.code === 'execution_interrupted';
    const suppressReceipt = Boolean(controller.signal.reason?.suppressReceipt);
    const controlStopped = controller.signal.aborted && ['execution_paused', 'bot_paused', 'execution_interrupted'].includes(controller.signal.reason?.code);
    const stopped = controller.signal.aborted || code === 'execution_paused' || code === 'bot_paused' || code === 'execution_interrupted';
    const diagnostic = this.clean.error(cleanError(error));
    const deepRecoverableCodes = new Set([
      'quota_exhausted',
      'auth_expired',
      'connection_forbidden',
      'model_binding_changed',
      'vision_unsupported_for_chat',
      'provider_request_rejected',
      'model_response_incomplete',
      'model_transport_interrupted',
      'runtime_error',
    ]);
    const isElevatedDeep = conversation.track === 'deep'
      || latestRun?.elevated_deep === true
      || run?.elevated_deep === true
      || Boolean(job.binding?.deep_meta);
    let deepFallbackFailedToRoute = false;
    if (!retry && !stopped && !roomRevoked && conversation.kind === 'room' && !conversation.session_id &&
        isElevatedDeep && deepRecoverableCodes.has(code)) {
      const roomId = conversation.space?.id || null;
      if (job.binding?.deep_meta?.candidate_key) {
        this.platform.models?.markDeepCooldown?.(job.binding.deep_meta.candidate_key, code);
      }
      if (roomId) this.deepTrack?.exit?.(roomId, `fallback_${code}`, { onlyIfBotId: bot.id });
      const pendingDeepRoutes = inbox.pending().filter(route => route.run_id === run.id && !route.wait_id);
      if (pendingDeepRoutes.length && !inbox.hasOpenWaits(run.id)) {
        inbox.store.transaction(() => {
          for (const route of pendingDeepRoutes) {
            const { event: _ev, ...stored } = route;
            inbox.store.putRecord(R.route, {
              ...stored,
              run_id: null,
              fast_read_decision: 'main',
              fast_read_track: 'normal',
              fast_read_deep_backend: null,
              elevated_deep: false,
              elevated_effort: null,
            });
          }
          inbox.putRun({ id: run.id, state: 'cancelled', retry_at: null, error: diagnostic });
        });
        inbox.cleanupTerminalRun(conversation.id, run.id);
        this.emit('engine.interrupted', { ...refs, ...diagnostic, deep_fallback: 'normal' });
        this.wake?.();
        return;
      }
      deepFallbackFailedToRoute = true;
    }
    const finalState = retry ? 'retry' : roomRevoked ? 'access_revoked' : explicitInterrupt ? 'stopped' : stopped ? 'interrupted' : 'suspended';
    inbox.putRun({ id: run.id, state: finalState,
      retry_at: retryAt ? new Date(retryAt).toISOString() : null,
      error: diagnostic,
      ...(deepFallbackFailedToRoute && run.binding?.deep_meta ? { binding: null, elevated_deep: false } : {}),
      ...(transportRetry && { transport_retry: transportRetry }),
      ...(transientRetry && { transient_retry: transientRetry }) });
    const processedSet = new Set(latestRun.processed_event_ids || []);
    const pendingRouteEventIds = inbox.pending()
      .filter(route => route.run_id === run.id)
      .map(route => route.event_id);
    const unprocessedIds = [...new Set([
      ...(Array.isArray(job.currentCycleEventIds) ? job.currentCycleEventIds : []),
      ...pendingRouteEventIds,
    ])].filter(id => !processedSet.has(id));
    if (finalState === 'suspended') this.markFailedWakeups(inbox, bot, code, unprocessedIds);
    if (roomRevoked) this.ledger.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'access_revoked');
    if (finalState === 'stopped' || finalState === 'access_revoked') inbox.cleanupTerminalRun(conversation.id, run.id);
    if (!retry && !stopped && conversation.kind === 'room' && conversation.space.kind === 'room')
      this.platform.deliveries.releaseSuspendedObservation(bot.id, conversation.space.id, unprocessedIds);
    if (suppressReceipt) {
      for (const input of inbox.list(R.input, 'run_id', run.id)) {
        if (!terminalCallStates.has(input.status)) {
          inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
        }
      }
    } else if ((!retry && !stopped) || explicitInterrupt || (controlStopped && (this.controls.targetPaused(executionRef(conversation.id)) ||
        conversation.session_id && this.controls.targetPaused(sessionRef(conversation.session_id))))) {
      const isSuspendedPi = Boolean(conversation.session_id && !controlStopped && !roomRevoked);
      const stageStatus = controlStopped ? 'stopped' : (roomRevoked || isSuspendedPi) ? 'failed' : 'unknown';
      const stageOptions = isSuspendedPi
        ? {
            safeToDisconnect: (this.platform.executions?.openChildren?.(conversation.session_id) || []).length === 0,
            error: diagnostic?.message || code,
          }
        : {};
      this.receipts.stageInputs(inbox, conversation, run.id, stageStatus, undefined, stageOptions);
      this.receipts.flushInputs(inbox);
    }
    if (piSessionId && !retry) {
      const piSignalStatus = (finalState === 'stopped' || finalState === 'interrupted') ? 'stopped' : 'failed';
      this.taskObserver()?.onSignal(piSessionId, {
        type: 'finished',
        engine: 'pi',
        status: piSignalStatus,
        duration_ms: Date.now() - piStartedAtMs,
        error: diagnostic?.message || code,
      });
    }
    this.emit('engine.interrupted', { ...refs, ...diagnostic });
  }

  handleLaunchFailure(inbox, conversation, run, bot, error) {
    const transient = error.status === 503;
    const latestRun = inbox.run(run.id);
    if (!transient && conversation.kind === 'room' && conversation.space.kind === 'room') {
      const processedSet = new Set(latestRun?.processed_event_ids || []);
      const pendingIds = inbox.pending().filter(route => route.run_id === run.id).map(route => route.event_id).filter(id => !processedSet.has(id));
      this.platform.deliveries.releaseSuspendedObservation(bot.id, conversation.space.id, pendingIds);
    }
    inbox.putRun({ id: run.id, state: transient ? 'retry' : 'suspended', retry_at: transient ? new Date(Date.now() + 30000).toISOString() : null,
      error: this.clean.error(cleanError(error)) });
    if (!transient && conversation.session_id) {
      const hasOpenChildren = (this.platform.executions?.openChildren?.(conversation.session_id) || []).length > 0;
      const errMsg = error?.message || error?.code || 'runtime_error';
      this.receipts.stageInputs(inbox, conversation, run.id, 'failed', undefined, {
        safeToDisconnect: !hasOpenChildren,
        error: errMsg,
      });
      this.receipts.flushInputs(inbox);
    }
    this.emit('engine.runtime_error', { bot_id: bot.id, run_id: run.id, ...this.clean.error(cleanError(error)) });
  }
}
