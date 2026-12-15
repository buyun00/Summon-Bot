import { botRef, executionRef, now, recordKey, runtimeFailure, sessionRef } from '../storage/runtime-records.mjs';
import { describeToolActivity } from './tool-activity.mjs';
import * as runContext from '../context/run-context.mjs';

function activityCallbacks(runtime, bot, roomId, conversation, activityRef) {
  return {
    onModelStep: ({ toolCount, lastTool, hasReceipt }) => {
      let text;
      if (toolCount === 0) {
        if (hasReceipt) {
          text = '正在核验执行结果';
        } else {
          const existing = roomId && runtime.liveActivities.get(recordKey(roomId, bot.id));
          text = existing?.phase === 'planned' && existing.text ? existing.text : '正在分析需求';
        }
      } else if (lastTool === 'open_session') {
        const existing = roomId && runtime.liveActivities.get(recordKey(roomId, bot.id));
        text = existing?.text || '正在推进执行任务';
      } else if (lastTool === 'send') {
        text = '正在收尾';
      } else {
        text = '正在分析结果，整理结论';
      }
      runtime.setLiveActivity(bot.id, roomId, {
        phase: 'thinking',
        text,
        execution_ref: activityRef,
        conversation_id: conversation.id,
      });
    },
    onToolActivity: (name, args) => {
      const text = describeToolActivity(name, args, runtime.platform);
      runtime.setLiveActivity(bot.id, roomId, {
        phase: 'tool',
        text,
        execution_ref: activityRef,
        conversation_id: conversation.id,
      });
    },
  };
}

function createAccessCheck(runtime, { controller, bot, botVersion, conversation, control, actor, binding, session, authority, context }) {
  return () => {
    controller.signal.throwIfAborted();
    if (runtime.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
    if (runtime.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
    const currentBot = runtime.platform.getBot(bot.id);
    if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
      throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
    const current = runtime.registered(conversation)?.control || conversation.control;
    if (current.state !== 'active' || current.control_version !== control.control_version)
      throw runtimeFailure('execution_paused', 'The conversation control version changed', 409);
    if (!runtime.platform.canUseModel(actor, binding.model.connection_id)) throw runtimeFailure('connection_forbidden', 'The model connection is no longer authorized', 403);
    const currentSession = session && runtime.platform.executions.record(session);
    if (session && (currentSession?.control?.state !== 'active' || currentSession.control.control_version !== authority?.control?.control_version))
      throw runtimeFailure('execution_paused', 'The Session control version changed', 409);
    runtime.platform.assertRunAllowed?.(context());
  };
}

export function createRunJob(runtime, inbox, conversation, run, bot, binding, controller) {
  const target = executionRef(conversation.id);
  const record = () => runtime.registered(conversation);
  const authority = runtime.platform.executions.record(conversation.session_id ? sessionRef(conversation.session_id) : target);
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
  const check = createAccessCheck(runtime, {
    controller, bot, botVersion, conversation, control, actor, binding, session, authority, context,
  });
  const roomId = runtime.roomIdForConversation(conversation);
  const activityRef = conversation.session_id ? sessionRef(conversation.session_id) : target;
  const isRoomConv = conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id;
  if (isRoomConv && roomId && Array.isArray(run.injected_event_ids)) {
    for (const eventId of run.injected_event_ids) {
      runtime.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
    }
  }
  const initialActivitySeq = isRoomConv && runtime.platform.currentRoomActivitySeq
    ? runtime.platform.currentRoomActivitySeq(conversation.space.id) : null;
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
    ...activityCallbacks(runtime, bot, roomId, conversation, activityRef),
    view: () => {
      const view = runtime.authorizationView(context(), conversation, inbox, inbox.run(run.id));
      inbox.attachReturnWaits(conversation.id, run.id, view.pending_return_waits);
      return view;
    },
    refresh: window => runtime.contextBoundary(job, window),
    canReadReference: ref => runtime.platform.canReadReference(ref, runtime.platform.context(context())),
    checkInstallation: () => runtime.checkInstallation(),
    hasNewInput: ids => inbox.pending().some(route => route.run_id === run.id && !ids.includes(route.event_id) && runtime.routeReady(inbox, route)),
    finishInput() { job.accepting = false; },
  };
  return job;
}
