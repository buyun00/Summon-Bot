import { botRef, executionRef, now, recordKey, runtimeFailure, sessionRef } from '../storage/runtime-records.mjs';
import { describeToolActivity } from './tool-activity.mjs';
import * as runContext from '../context/run-context.mjs';
import { readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { bindModel, boundModel } from '../agent/model.mjs';
import { roomIdForConversation } from './room-activity.mjs';
import { stageInput } from './session-input.mjs';

export class RunJobFactory {
  constructor({ platform, model, dataRoot, gate, controls, ledger, presence, inspection, inboxes, deepTrack = null }) {
    this.platform = platform;
    this.model = model;
    this.dataRoot = dataRoot;
    this.gate = gate;
    this.controls = controls;
    this.ledger = ledger;
    this.presence = presence;
    this.deepTrack = deepTrack;
    // Context projection has its own, smaller set of read and settlement operations.
    this.boundary = {
      platform, inboxes, stageInput, sessionHistory: runContext.sessionHistory,
      canReadPiInput: (event, session) => runContext.canReadPiInput({ platform }, event, session),
      collectSelfClones: (inbox, conversation, room, origin) => inspection.collectSelfClones(inbox, conversation, room, origin),
      routeReady: (inbox, route) => ledger.routeReady(inbox, route),
      discard: (inbox, routes, status) => ledger.discard(inbox, routes, status),
      readFor: (job, ref) => this.readFor(job, ref),
    };
  }

  binding(bot, conversation, run = null) {
    if (conversation.binding) return conversation.binding;
    const isDeep = conversation.kind === 'room' && !conversation.session_id && (run?.elevated_deep === true || conversation.track === 'deep');
    if (isDeep) {
      const roomId = conversation.space?.kind === 'room' ? conversation.space.id : null;
      const sticky = roomId ? this.deepTrack?.get?.(roomId, Date.now(), bot.id) : null;
      const stickyTarget = sticky?.lead_bot_id === bot.id && sticky?.backend === 'chat'
        ? sticky.target_snapshot
        : null;
      const stickyValid = Boolean(
        stickyTarget &&
        this.platform.models?.canReuseStickyDeepTarget?.(stickyTarget, { roomId }) &&
        !this.platform.modelAccessBlocker(botRef(bot.id), stickyTarget.connection_id)
      );
      const lockedTarget = stickyValid
        ? stickyTarget
        : this.platform.models.resolveDeepTrack?.(bot, { roomId, allowEngine: false });
      const chatTarget = lockedTarget?.mode === 'chat'
        ? lockedTarget
        : (lockedTarget?.fallback?.mode === 'chat' ? lockedTarget.fallback : null);
      if (chatTarget && !this.platform.modelAccessBlocker(botRef(bot.id), chatTarget.connection_id)) {
        try {
          const selection = {
            connection_id: chatTarget.connection_id,
            id: chatTarget.model_id,
            thinking_level: run?.requested_effort || chatTarget.thinking_level || null,
          };
          const beforePct = chatTarget.tank_id ? this.platform.models.tankPercentFor?.(chatTarget.tank_id) : null;
          return {
            name: bot.name,
            instructions: readBotInstructions(this.dataRoot, bot),
            public_duty: bot.public_duty || '',
            revision: bot.revision,
            built_in_role: bot.built_in_role ?? null,
            model: bindModel(this.model, selection, 'deep_discuss'),
            deep_meta: {
              candidate_key: chatTarget.candidate_key || null,
              tank_id: chatTarget.tank_id || null,
              before_tank_pct: beforePct,
            },
          };
        } catch {
          // Fall back gracefully to the normal conversation binding if the deep target became unavailable.
        }
      }
    }
    const purpose = conversation.kind === 'fast_read' ? 'fast_read' : 'conversation';
    const resolved = this.platform.models.resolveForBot(bot, purpose);
    const blocker = this.platform.modelAccessBlocker(botRef(bot.id), resolved?.connection_id);
    if (blocker) throw runtimeFailure('connection_forbidden', blocker.message, 403);
    const effectiveSelection = run?.requested_effort && resolved
      ? { ...resolved, thinking_level: run.requested_effort }
      : resolved;
    return { name: bot.name, instructions: readBotInstructions(this.dataRoot, bot), public_duty: bot.public_duty || '', revision: bot.revision,
      built_in_role: bot.built_in_role ?? null, model: bindModel(this.model, effectiveSelection, purpose) };
  }

  async readFor(job, ref) {
    try { return await this.platform.invoke('read', { ref }, job.context()); }
    catch (error) { if (error.status === 404 || error.status === 403) return null; throw error; }
  }

  authorizationView(context, conversation, inbox, run) {
    return runContext.authorizationView(this.boundary, context, conversation, inbox, run);
  }

  canHotReopenRun(inbox, bot, conversation, run, { maxWindowMs = 25 * 60_000 } = {}) {
    if (!inbox || !bot || !conversation || !run) return false;
    if (run.state !== 'completed' || run.receipt_group) return false;
    const liveControl = this.controls.registered(conversation)?.control || conversation.control;
    if (liveControl?.state !== 'active' || run.control_version !== liveControl.control_version) return false;
    if (conversation.kind === 'room' && !conversation.session_id && run.binding?.deep_meta) return false;
    const lastCallAt = conversation.last_model_call_at || Date.parse(run.updated_at || '') || 0;
    if (!lastCallAt || (Date.now() - lastCallAt) > maxWindowMs) return false;
    // Strictly require live unarchived hot transcript entries; never fall back to cold archive reads.
    if (!inbox.hasHotTranscript?.(run.id)) return false;

    let liveBinding;
    let liveModel;
    try {
      liveBinding = this.binding(bot, conversation, { id: run.id });
      if (!liveBinding?.model) return false;
      liveModel = boundModel(this.model, liveBinding.model);
    } catch {
      return false;
    }

    if (run.binding) {
      const prevB = run.binding;
      const prevM = prevB.model;
      const liveM = liveBinding.model;
      if (!prevM || prevM.connection_id !== liveM.connection_id || prevM.model_id !== liveM.model_id ||
          (prevM.thinking_level ?? 'off') !== (liveM.thinking_level ?? 'off')) {
        return false;
      }
      if ((prevB.revision ?? null) !== (liveBinding.revision ?? null) ||
          (prevB.name ?? '') !== (liveBinding.name ?? '') ||
          (prevB.public_duty ?? '') !== (liveBinding.public_duty ?? '') ||
          (prevB.instructions ?? '') !== (liveBinding.instructions ?? '') ||
          (prevB.built_in_role?.id ?? null) !== (liveBinding.built_in_role?.id ?? null)) {
        return false;
      }
    }

    const ctxWindow = Number(liveModel?.contextWindow) || Number(liveBinding.model?.context_window) || 250_000;
    const effectiveCap = (conversation.kind === 'room' && !conversation.session_id)
      ? Math.min(250_000, Math.floor(ctxWindow * 0.85))
      : Math.floor(ctxWindow * 0.85);
    const dynamicReopenCap = Math.max(16_000, Math.floor(effectiveCap * 0.90));
    if ((conversation.last_input_tokens ?? 0) >= dynamicReopenCap) return false;

    if (run.view_revision) {
      try {
        const target = executionRef(conversation.id);
        const session = conversation.session_id ? sessionRef(conversation.session_id) : null;
        const authority = this.platform.executions.record(session || target);
        const actor = botRef(bot.id);
        const controls = [
          { target: botRef(bot.id), control_version: bot.control?.control_version },
          { target, control_version: liveControl.control_version },
          ...(session ? [{ target: session, control_version: authority?.control?.control_version }] : []),
        ];
        const ctx = {
          actor,
          execution_actor: actor,
          controls,
          submitted_by: run.submitted_by || actor,
          input_refs: [],
          origin: {
            bot_id: bot.id,
            conversation_id: conversation.id,
            run_id: run.id,
            event_ids: run.injected_event_ids || [],
            control_version: liveControl.control_version,
            session_id: conversation.session_id || null,
          },
        };
        const liveView = this.authorizationView(ctx, conversation, inbox, run);
        if (!runContext.canRetainAuthorizationView(run.view_revision, liveView.view_revision)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  async contextBoundary(job) {
    return runContext.contextBoundary(this.boundary, job);
  }

  activityCallbacks(bot, roomId, conversation, activityRef) {
    const isDeep = conversation.kind === 'room' && !conversation.session_id && conversation.track === 'deep';
    return {
      onModelStep: ({ toolCount, lastTool, hasReceipt }) => {
        let text;
        if (toolCount === 0) {
          if (hasReceipt) {
            text = '正在核验执行结果';
          } else {
            const existing = roomId && this.presence.liveActivities.get(recordKey(roomId, bot.id));
            text = existing?.phase === 'planned' && existing.text ? existing.text : (isDeep ? '正在深度推演方案' : '正在分析需求');
          }
        } else if (lastTool === 'open_session') {
          const existing = roomId && this.presence.liveActivities.get(recordKey(roomId, bot.id));
          text = existing?.text || '正在推进执行任务';
        } else if (lastTool === 'send') {
          text = '正在收尾';
        } else {
          text = isDeep ? '正在综合线索深度推演方案' : '正在分析结果，整理结论';
        }
        this.presence.setLiveActivity(bot.id, roomId, {
          phase: 'thinking',
          text,
          execution_ref: activityRef,
          conversation_id: conversation.id,
        });
      },
      onThinkingHeartbeat: () => {
        this.presence.touchLiveActivity?.(bot.id, roomId, conversation.id);
      },
      onToolActivity: (name, args) => {
        const text = describeToolActivity(name, args, this.platform);
        this.presence.setLiveActivity(bot.id, roomId, {
          phase: 'tool',
          text,
          execution_ref: activityRef,
          conversation_id: conversation.id,
        });
      },
    };
  }

  createAccessCheck({ controller, bot, botVersion, conversation, control, actor, binding, session, authority, context }) {
    return () => {
      controller.signal.throwIfAborted();
      if (this.gate.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
      if (this.gate.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
      const currentBot = this.platform.getBot(bot.id);
      if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
        throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
      const current = this.controls.registered(conversation)?.control || conversation.control;
      if (current.state !== 'active' || current.control_version !== control.control_version)
        throw runtimeFailure('execution_paused', 'The conversation control version changed', 409);
      if (!this.platform.canUseModel(actor, binding.model.connection_id)) throw runtimeFailure('connection_forbidden', 'The model connection is no longer authorized', 403);
      const currentSession = session && this.platform.executions.record(session);
      if (session && (currentSession?.control?.state !== 'active' || currentSession.control.control_version !== authority?.control?.control_version))
        throw runtimeFailure('execution_paused', 'The Session control version changed', 409);
      this.platform.assertRunAllowed?.(context());
    };
  }

  job(inbox, conversation, run, bot, binding, controller) {
    const target = executionRef(conversation.id);
    const record = () => this.controls.registered(conversation);
    const authority = this.platform.executions.record(conversation.session_id ? sessionRef(conversation.session_id) : target);
    const control = record()?.control || conversation.control;
    const actor = botRef(bot.id);
    const session = conversation.session_id ? sessionRef(conversation.session_id) : null;
    const botVersion = bot.control?.control_version;
    const controls = [{ target: botRef(bot.id), control_version: botVersion }, { target, control_version: control.control_version }];
    if (session) controls.push({ target: session, control_version: authority?.control?.control_version });
    const context = () => {
      const latest = inbox.run(run.id);
      const cycleIds = Array.isArray(job.currentCycleEventIds) && job.currentCycleEventIds.length
        ? job.currentCycleEventIds
        : null;
      const event_ids = cycleIds || latest.injected_event_ids;
      const cycleEvents = event_ids.map(id => inbox.event(id)).filter(Boolean);
      const source = cycleEvents.find(event => event?.author?.kind === 'user');
      const isPrivateBotSpace = conversation.space?.kind === 'bot';
      // Determine trusted provenance strictly from THIS cycle's triggering events (and receipt parent
      // sessions/calls), never from stale historical user messages on a 25-minute hot-reopened run.
      const cycleAllFieldActivate = cycleEvents.length > 0 && cycleEvents.every(event => event?.type === 'field.activate');
      const cycleAllReceipts = cycleEvents.length > 0 && cycleEvents.every(event => event?.type === 'call.receipt');
      let receiptsAllAutonomous = false;
      const triggerRoomSet = new Set();
      const collectRoomFromEvent = ev => {
        if (!ev) return;
        if (ev.roomId) triggerRoomSet.add(ev.roomId);
        if (ev.space?.kind === 'room' && ev.space.id) triggerRoomSet.add(ev.space.id);
        if (ev.origin_room?.id) triggerRoomSet.add(ev.origin_room.id);
        if (ev.tension_id) {
          const t = this.platform.field?.getTension?.(ev.tension_id);
          if (t?.room_id) triggerRoomSet.add(t.room_id);
        }
      };
      for (const ev of cycleEvents) collectRoomFromEvent(ev);
      if (cycleAllReceipts) {
        let sawReceiptOrigin = false;
        let allAuto = true;
        for (const ev of cycleEvents) {
          const callRec = ev.call_id ? this.platform.store?.get?.('platform-calls', ev.call_id) : null;
          const sessId = callRec?.session_id || (callRec?.target?.kind === 'session' ? callRec.target.id : null) || ev.session_id || null;
          const sessRec = sessId ? this.platform.store?.get?.('platform-sessions', sessId) : null;
          if (callRec?.origin?.trigger_room_id) triggerRoomSet.add(callRec.origin.trigger_room_id);
          if (sessRec?.trigger_room_id) triggerRoomSet.add(sessRec.trigger_room_id);
          if (sessRec?.origin_room?.id) triggerRoomSet.add(sessRec.origin_room.id);
          const isAutoReceipt = Boolean(
            callRec?.origin?.execution_provenance === 'autonomous'
            || sessRec?.source_kind === 'autonomous'
            || sessRec?.source_kind === 'mandate',
          );
          if (callRec || sessRec) sawReceiptOrigin = true;
          if (!isAutoReceipt) allAuto = false;
        }
        receiptsAllAutonomous = sawReceiptOrigin && allAuto;
      }
      // In private Bot space, if a follow-up receipt cycle didn't carry room metadata directly,
      // inherit trigger room(s) from the run's originating field.activate event(s).
      if (isPrivateBotSpace && triggerRoomSet.size === 0 && Array.isArray(latest.injected_event_ids)) {
        for (const id of latest.injected_event_ids) {
          const ev = inbox.event(id);
          if (ev?.type === 'field.activate') collectRoomFromEvent(ev);
        }
      }
      const execution_provenance = (isPrivateBotSpace || cycleAllFieldActivate || receiptsAllAutonomous)
        ? 'autonomous'
        : 'user';
      const triggerRoomIds = [...triggerRoomSet];
      return { actor, execution_actor: actor, controls, submitted_by: source?.author || (execution_provenance === 'autonomous' ? actor : (latest.submitted_by || actor)),
        input_refs: [], signal: controller.signal, origin: { bot_id: bot.id, conversation_id: conversation.id, run_id: run.id,
          event_ids, control_version: control.control_version, session_id: conversation.session_id || null,
          execution_provenance,
          ...(triggerRoomIds.length === 1 ? { trigger_room_id: triggerRoomIds[0] } : {}),
          ...(triggerRoomIds.length ? { trigger_room_ids: triggerRoomIds } : {}),
          ...(Number.isSafeInteger(job.seenRoomSequence) ? { seen_room_sequence: job.seenRoomSequence } : {}),
          ...(Number.isSafeInteger(job.seenRoomActivitySeq) ? { seen_room_activity_seq: job.seenRoomActivitySeq } : {}),
          own_run_send_call_ids: job.ownRunSendCallIds,
          own_run_activity_call_ids: job.ownRunActivityCallIds } };
    };
    const check = this.createAccessCheck({
      controller, bot, botVersion, conversation, control, actor, binding, session, authority, context,
    });
    const roomId = roomIdForConversation(this.platform, conversation);
    const activityRef = conversation.session_id ? sessionRef(conversation.session_id) : target;
    const isRoomConv = conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id;
    if (isRoomConv && roomId && Array.isArray(run.injected_event_ids)) {
      for (const eventId of run.injected_event_ids) {
        this.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
      }
    }
    const initialActivitySeq = isRoomConv && this.platform.currentRoomActivitySeq
      ? this.platform.currentRoomActivitySeq(conversation.space.id) : null;
    const job = { inbox, conversation, botId: bot.id, runId: run.id, binding, controller, signal: controller.signal, context, check, accepting: true,
      startedAt: run.first_started_at || now(),
      seenRoomSequence: null,
      roomActivityStartSeq: initialActivitySeq,
      seenRoomActivitySeq: initialActivitySeq,
      ownRunSendCallIds: new Set(),
      ownRunActivityCallIds: new Set(),
      activeStream: null,
      inToolCall: false,
      lastPreemptedSeq: initialActivitySeq ?? 0,
      preemptCount: 0,
      preemptedForActivity: false,
      fastReadInterrupted: false,
      pendingFastReadNotices: [],
      toolCallCount: 0,
      lastToolName: null,
      currentCycleEventIds: [],
      cycleOpenedSession: false,
      canRetainAuthorizationView: runContext.canRetainAuthorizationView,
      ...this.activityCallbacks(bot, roomId, conversation, activityRef),
      view: () => {
        const view = this.authorizationView(context(), conversation, inbox, inbox.run(run.id));
        inbox.attachReturnWaits(conversation.id, run.id, view.pending_return_waits);
        return view;
      },
      refresh: window => this.contextBoundary(job, window),
      canReadReference: ref => this.platform.canReadReference(ref, this.platform.context(context())),
      checkInstallation: () => this.gate.checkInstallation(),
      hasNewInput: ids => inbox.pending().some(route => route.run_id === run.id && !ids.includes(route.event_id) && this.ledger.routeReady(inbox, route)),
      finishInput() { job.accepting = false; },
    };
    return job;
  }
}
