import { executionRef, now, runtimeRecords as R, sessionRef } from '../storage/runtime-records.mjs';
import * as runContext from '../context/run-context.mjs';
import * as roomPresence from './room-presence.mjs';
import { handleLaunchFailure, handleRunFailure } from './run-failure.mjs';

function advanceObservation(runtime, { inbox, bot, conversation, run, job }, result) {
  if (conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id) {
    const roomId = conversation.space.id;
    if (runtime.platform.deliveries.roomObservation(bot.id, roomId)) {
      const latestMsg = runtime.platform.room.lastSavedMessage?.get(roomId);
      const maxSeq = job.seenRoomSequence ?? latestMsg?.sequence ?? 0;
      const throughId = inbox.run(run.id).history_read_through ?? latestMsg?.id ?? null;
      const throughPos = maxSeq > 0 && throughId
        ? { id: throughId, sequence: maxSeq }
        : (latestMsg ? { id: latestMsg.id, sequence: latestMsg.sequence } : null);
      runtime.platform.deliveries.advanceObservationQuiet(bot.id, roomId, throughPos, result.eventIds);
      const base = runtime.platform.store.get('platform-wakeups', JSON.stringify(['room_base', bot.id, roomId]));
      if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
        runtime.platform.deliveries.queueDueObservation(base);
      }
    }
  }
}

function completeRun(runtime, attempt, pendingForRun, canProcess, result) {
  const { inbox, conversation, run, bot, job, piSessionId, piStartedAtMs, refs } = attempt;
  job.check();
  const view = job.view();
  const cancelledProgress = [];
  advanceObservation(runtime, attempt, result);
  const cancelledPriorIds = [];
  const state = inbox.store.transaction(() => {
    inbox.complete(run.id, 'running', result.eventIds, { result: { text: result.text, model: result.model, response_id: result.response_id } },
      canProcess, view.canReadEvent);
    const outstanding = inbox.hasOpenWaits(run.id);
    const settledProgress = pendingForRun().filter(route => runtime.settledProgress(inbox, route));
    for (const { event, ...route } of settledProgress) {
      inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
      cancelledProgress.push(route.event_id);
    }
    const pending = pendingForRun();
    const next = pending.some(canProcess) ? 'pending' : outstanding || pending.length ? 'waiting' : 'completed';
    inbox.putRun({ id: run.id, state: next, model_outcome: null, model_outcome_uses_view: null,
      ...(run.transport_retry && { transport_retry: null }),
      ...(run.transient_retry && { transient_retry: null }) });
    if (next === 'completed' && conversation.kind === 'room' && !conversation.session_id) {
      const convRuns = inbox.runs(conversation.id);
      const ts = now();
      for (const prior of convRuns) {
        if (!roomPresence.isSupersededSuspendedRun(runtime, inbox, convRuns, prior)) continue;
        inbox.putRun({ id: prior.id, state: 'cancelled', retry_at: null });
        for (const routeId of prior.route_ids || []) {
          const route = inbox.store.getRecord(R.route, routeId);
          if (route && route.state === 'pending') {
            inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts });
            inbox.settleWait(route, 'cancelled');
            cancelledProgress.push(route.event_id);
          }
        }
        cancelledPriorIds.push(prior.id);
      }
    }
    if (next === 'completed' || next === 'waiting') runtime.stageInputs(inbox, conversation, run.id, next, result);
    return next;
  });
  runtime.flushInputs(inbox);
  runtime.consumeDeliveries(inbox, [...result.eventIds, ...cancelledProgress]);
  for (const priorId of cancelledPriorIds) inbox.cleanupTerminalRun(conversation.id, priorId);
  if (state === 'completed') inbox.cleanupTerminalRun(conversation.id, run.id);
  if (piSessionId && state === 'completed') {
    runtime.taskObserver?.onSignal(piSessionId, {
      type: 'finished',
      engine: 'pi',
      status: 'completed',
      duration_ms: Date.now() - piStartedAtMs,
      resultPreview: typeof result?.text === 'string' ? result.text.slice(0, 260) : '',
    });
  }
  runtime.emit('engine.finished', { ...refs, state, model: result.model });
}

async function launchAttempt(runtime, inbox, conversation, run, bot) {
  if (runtime.draining || runtime.closed || runtime.platform.draining) return;
  const binding = run.binding || runtime.binding(bot, conversation);
  const controller = new AbortController();
  const refs = { conversation_id: conversation.id, bot_id: bot.id, run_id: run.id };
  const job = runtime.job(inbox, conversation, run, bot, binding, controller);
  let settle;
  job.done = new Promise(resolveDone => { settle = resolveDone; });
  runtime.active.set(conversation.id, job);
  const piSessionId = conversation.session_id || null;
  const piStartedAtMs = piSessionId ? Date.now() : 0;
  const attempt = { inbox, conversation, run, bot, job, controller, piSessionId, piStartedAtMs, refs };
  try {
    job.check();
    inbox.putRun({ id: run.id, state: 'running', binding, retry_at: null, error: null, view_revision: run.view_revision,
      first_started_at: run.first_started_at ?? now(), start_count: (run.start_count ?? 0) + 1 });
    runtime.emit('engine.started', refs);
    if (piSessionId) {
      const piRecord = runtime.platform.executions.record(sessionRef(piSessionId));
      runtime.taskObserver?.onSignal(piSessionId, {
        type: 'started',
        engine: 'pi',
        program: piRecord?.work_summary || 'pi',
      });
    }
    await runtime.recoverCalls(job);
    const storedOutcome = inbox.run(run.id).model_outcome;
    const pendingForRun = () => inbox.pending().filter(route => route.run_id === run.id);
    const canProcess = route => runtime.routeReady(inbox, route);
    const pendingNow = pendingForRun().filter(canProcess);
    const startView = job.view();
    const restored = storedOutcome && pendingNow.every(route => storedOutcome.eventIds.includes(route.event_id)) &&
      runContext.canRetainAuthorizationView(inbox.run(run.id).model_outcome_uses_view, startView.view_revision) ? storedOutcome : null;
    const result = restored || await runtime.engine.execute(job);
    completeRun(runtime, attempt, pendingForRun, canProcess, result);
  } catch (error) {
    handleRunFailure(runtime, attempt, error);
  } finally {
    runtime.active.delete(conversation.id);
    const roomId = runtime.roomIdForConversation(conversation);
    runtime.clearLiveActivity(bot.id, roomId, ['thinking', 'tool', 'planned'], conversation.id);
    try {
      for (const target of [executionRef(conversation.id), ...(conversation.session_id ? [sessionRef(conversation.session_id)] : [])]) {
        const latest = runtime.platform.executions.record(target);
        if (latest?.control?.state === 'paused' && latest.control.stop_status === 'pending')
          runtime.platform.executions.saveControl(target, { ...latest.control, stop_status: 'stopped' });
      }
    } finally { settle(); }
  }
}

export function launch(runtime, inbox, conversation, run, bot) {
  const starting = Promise.resolve()
    .then(() => launchAttempt(runtime, inbox, conversation, run, bot))
    .catch(error => handleLaunchFailure(runtime, inbox, conversation, run, bot, error))
    .finally(() => { runtime.starting.delete(conversation.id); });
  runtime.starting.set(conversation.id, starting);
}
