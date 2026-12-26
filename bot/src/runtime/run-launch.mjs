import { executionRef, now, runtimeRecords as R, sessionRef } from '../storage/runtime-records.mjs';
import * as runContext from '../context/run-context.mjs';
import { roomIdForConversation } from './room-activity.mjs';
import { isSupersededSuspendedRun } from './room-presence.mjs';

export class RunLauncher {
  constructor({ platform, gate, jobs, factory, recovery, presence, ledger, receipts, failures, engine, taskObserver, deepTrack = null, emit }) {
    this.platform = platform;
    this.gate = gate;
    this.jobs = jobs;
    this.factory = factory;
    this.recovery = recovery;
    this.presence = presence;
    this.ledger = ledger;
    this.receipts = receipts;
    this.failures = failures;
    this.engine = engine;
    this.taskObserver = taskObserver;
    this.deepTrack = deepTrack;
    this.emit = emit;
  }

  advanceObservation({ inbox, bot, conversation, run, job }, result) {
    if (conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id) {
      const roomId = conversation.space.id;
      if (this.platform.deliveries.roomObservation(bot.id, roomId)) {
        const latestMsg = this.platform.room.lastSavedMessage?.get(roomId);
        const maxSeq = job.seenRoomSequence ?? latestMsg?.sequence ?? 0;
        const throughId = inbox.run(run.id).history_read_through ?? latestMsg?.id ?? null;
        const throughPos = maxSeq > 0 && throughId
          ? { id: throughId, sequence: maxSeq }
          : (latestMsg ? { id: latestMsg.id, sequence: latestMsg.sequence } : null);
        this.platform.deliveries.advanceObservationQuiet(bot.id, roomId, throughPos, result.eventIds);
        const base = this.platform.store.get('platform-wakeups', JSON.stringify(['room_base', bot.id, roomId]));
        if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
          this.platform.deliveries.queueDueObservation(base);
        }
      }
    }
  }

  completeRun(attempt, pendingForRun, canProcess, result) {
    const { inbox, conversation, run, bot, job, piSessionId, piStartedAtMs, refs } = attempt;
    job.check();
    const view = job.view();
    const cancelledProgress = [];
    this.advanceObservation(attempt, result);
    const cancelledPriorIds = [];
    const state = inbox.store.transaction(() => {
      inbox.complete(run.id, 'running', result.eventIds, { result: { text: result.text, model: result.model, response_id: result.response_id } },
        canProcess, view.canReadEvent);
      const outstanding = inbox.hasOpenWaits(run.id);
      const settledProgress = pendingForRun().filter(route => this.ledger.settledProgress(inbox, route));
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
          if (!isSupersededSuspendedRun(this.platform, inbox, convRuns, prior)) continue;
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
      if (next === 'completed' || next === 'waiting') this.receipts.stageInputs(inbox, conversation, run.id, next, result);
      return next;
    });
    this.receipts.flushInputs(inbox);
    this.ledger.consumeDeliveries(inbox, [...result.eventIds, ...cancelledProgress]);
    for (const priorId of cancelledPriorIds) inbox.cleanupTerminalRun(conversation.id, priorId);
    if (state === 'completed') inbox.cleanupTerminalRun(conversation.id, run.id);
    if (piSessionId && state === 'completed') {
      this.taskObserver()?.onSignal(piSessionId, {
        type: 'finished',
        engine: 'pi',
        status: 'completed',
        duration_ms: Date.now() - piStartedAtMs,
        resultPreview: typeof result?.text === 'string' ? result.text.slice(0, 260) : '',
      });
    }
    // #6: Deliver completed chat-mode `research` work-conversation findings back to THIS Bot's core main conversation!
    if (conversation.kind === 'room' && conversation.work_kind === 'research' && conversation.space?.kind === 'room' && state === 'completed') {
      const findingText = typeof result?.text === 'string' ? result.text.trim() : '';
      if (findingText && this.platform.tasks?.enqueueStewardEvent) {
        try {
          const roomRec = this.platform.store?.get?.('rooms', conversation.space.id);
          if (roomRec && !roomRec.archivedAt) {
            this.platform.tasks.enqueueStewardEvent(roomRec, bot.id, {
              id: `research_findings:${run.id}`,
              type: 'research.findings',
              matter_key: conversation.matter_key || 'default',
              summary: findingText.slice(0, 600),
              ...(findingText.length > 600 ? { details: findingText.slice(0, 4000) } : {}),
              guidance: '专项只读研究工作对话已完成并传回结论；请由你的核心主对话结合群状态与用户原话决定是否公开发言、提出异议或调整工程方向。',
              revision: 1,
            });
            this.platform.runtime?.wake?.();
          }
        } catch {}
      }
    }
    if (conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id && job.binding?.deep_meta && this.deepTrack) {
      const roomId = conversation.space.id;
      const meta = job.binding.deep_meta;
      if (meta?.tank_id && Number.isFinite(meta.before_tank_pct)) {
        const afterPct = this.platform.models?.tankPercentFor?.(meta.tank_id);
        if (Number.isFinite(afterPct)) {
          this.platform.models?.recordDeepBurn?.(meta.tank_id, meta.before_tank_pct, afterPct);
        }
      }
      if (job.cycleEnteredExecution) {
        this.deepTrack.exit(roomId, 'entered_execution', { onlyIfBotId: bot.id });
      } else {
        this.deepTrack.touch(roomId, Date.now(), bot.id);
      }
    }
    this.emit('engine.finished', { ...refs, state, model: result.model });
  }

  async launchAttempt(inbox, conversation, run, bot) {
    if (this.gate.draining || this.gate.closed || this.platform.draining) return;
    const deepCfgMode = run.binding?.deep_meta
      ? String(this.platform.models?.catalog?.()?.deepDiscuss?.mode || 'auto').trim().toLowerCase()
      : null;
    const staleDeepBinding = Boolean(
      run.binding?.deep_meta && (
        run.state === 'retry' ||
        deepCfgMode === 'off' ||
        deepCfgMode === 'engine' ||
        (run.binding.deep_meta.candidate_key && this.platform.models?.isDeepCoolingDown?.(run.binding.deep_meta.candidate_key))
      )
    );
    const binding = (run.binding && !staleDeepBinding) ? run.binding : this.factory.binding(bot, conversation, run);
    const controller = new AbortController();
    const refs = { conversation_id: conversation.id, bot_id: bot.id, run_id: run.id };
    const job = this.factory.job(inbox, conversation, run, bot, binding, controller);
    let settle;
    job.done = new Promise(resolveDone => { settle = resolveDone; });
    this.jobs.active.set(conversation.id, job);
    const piSessionId = conversation.session_id || null;
    const piStartedAtMs = piSessionId ? Date.now() : 0;
    const attempt = { inbox, conversation, run, bot, job, controller, piSessionId, piStartedAtMs, refs };
    try {
      job.check();
      inbox.putRun({ id: run.id, state: 'running', binding, retry_at: null, error: null, view_revision: run.view_revision,
        first_started_at: run.first_started_at ?? now(), start_count: (run.start_count ?? 0) + 1 });
      this.emit('engine.started', refs);
      if (piSessionId) {
        const piRecord = this.platform.executions.record(sessionRef(piSessionId));
        this.platform.tasks?.onSessionStateChange?.(piSessionId, 'running', { engine_id: 'pi' });
        this.taskObserver()?.onSignal(piSessionId, {
          type: 'started',
          engine: 'pi',
          program: piRecord?.work_summary || 'pi',
        });
      }
      await this.recovery.recoverCalls(job);
      const storedOutcome = inbox.run(run.id).model_outcome;
      const pendingForRun = () => inbox.pending().filter(route => route.run_id === run.id);
      const canProcess = route => this.ledger.routeReady(inbox, route);
      const pendingNow = pendingForRun().filter(canProcess);
      // Never wake the model with zero resolvable ready events on a resumed waiting run
      // (defense-in-depth against empty-input spin loops if all routes were cancelled/dangling).
      if (!pendingNow.length && !storedOutcome && run.state === 'waiting') {
        const liveRun = inbox.run(run.id);
        const nextState = inbox.hasOpenWaits(run.id) ? 'waiting' : (liveRun?.result ? 'completed' : 'stopped');
        inbox.putRun({ id: run.id, state: nextState });
        if (nextState === 'completed' || nextState === 'stopped') {
          inbox.cleanupTerminalRun(conversation.id, run.id);
        }
        return;
      }
      const startView = job.view();
      const restored = storedOutcome && pendingNow.every(route => storedOutcome.eventIds.includes(route.event_id)) &&
        runContext.canRetainAuthorizationView(inbox.run(run.id).model_outcome_uses_view, startView.view_revision) ? storedOutcome : null;
      const result = restored || await this.engine().execute(job);
      this.completeRun(attempt, pendingForRun, canProcess, result);
    } catch (error) {
      this.failures.handleRunFailure(attempt, error);
    } finally {
      this.jobs.active.delete(conversation.id);
      const roomId = roomIdForConversation(this.platform, conversation);
      this.presence.clearLiveActivity(bot.id, roomId, ['thinking', 'tool', 'planned'], conversation.id);
      try {
        for (const target of [executionRef(conversation.id), ...(conversation.session_id ? [sessionRef(conversation.session_id)] : [])]) {
          const latest = this.platform.executions.record(target);
          if (latest?.control?.state === 'paused' && latest.control.stop_status === 'pending')
            this.platform.executions.saveControl(target, { ...latest.control, stop_status: 'stopped' });
        }
      } finally { settle(); }
    }
  }

  launch(inbox, conversation, run, bot) {
    const starting = Promise.resolve()
      .then(() => this.launchAttempt(inbox, conversation, run, bot))
      .catch(error => this.failures.handleLaunchFailure(inbox, conversation, run, bot, error))
      .finally(() => { this.jobs.starting.delete(conversation.id); });
    this.jobs.starting.set(conversation.id, starting);
  }
}
