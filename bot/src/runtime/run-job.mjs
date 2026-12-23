import { botRef, executionRef, now, recordKey, runtimeFailure, sessionRef } from '../storage/runtime-records.mjs';
import { describeToolActivity } from './tool-activity.mjs';
import * as runContext from '../context/run-context.mjs';
import { readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { bindModel } from '../agent/model.mjs';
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
      const deepCfgMode = String(this.platform.models?.catalog?.()?.deepDiscuss?.mode || 'auto').trim().toLowerCase();
      const stickyValid = Boolean(
        stickyTarget &&
        deepCfgMode !== 'off' &&
        deepCfgMode !== 'engine' &&
        !this.platform.models?.isDeepCoolingDown?.(stickyTarget.candidate_key) &&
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
      const source = event_ids.map(id => inbox.event(id)).find(event => event?.author?.kind === 'user');
      return { actor, execution_actor: actor, controls, submitted_by: latest.submitted_by || source?.author || actor,
        input_refs: [], signal: controller.signal, origin: { bot_id: bot.id, conversation_id: conversation.id, run_id: run.id,
          event_ids, control_version: control.control_version, session_id: conversation.session_id || null,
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
