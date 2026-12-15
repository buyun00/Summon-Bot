import { Agent } from '@earendil-works/pi-agent-core';
import { toToolDeclaration } from '@earendil-works/pi-ai';
import { randomUUID } from 'node:crypto';
import { collectBotContextBundle } from '../../../capabilities/bot-management/folders.mjs';
import { eggbotRole } from '../../../capabilities/bot-management/roles.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { buildSystemSections } from './system-prompt.mjs';
import { collectPromptContext } from '../context/prompt-context.mjs';
import { auxiliaryOutputBudget, boundModel, lowestThinkingLevel } from './model.mjs';
import { ModelProvider } from './provider.mjs';
import { contextTokens, eventInput, projectRoomInputs, repairRun, roomChatMessage, textMessage, toolObservation, toolObservationLimitFor } from '../context/projection.mjs';
import { compactResumedTranscript, fitRoomHistory, pruneOversizedTranscript, splitOversizedCompressionRecord, supersededGroupedFactChars, SYNC_ROOM_HISTORY_CAP_TOKENS } from '../context/room-history.mjs';
import { now, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';
import { createTurnTools, getPiWatch } from './turn-tools.mjs';

const readTools = new Set(['find', 'read']);
const asError = error => ({ code: error.code || 'operation_failed', message: error.message, status: error.status, details: error.details });

function slimLocalCallArgs(tool, args) {
  if (!args || typeof args !== 'object') return args;
  if (readTools.has(tool)) return args;
  const slim = {};
  for (const key of ['to', 'target', 'engine', 'room', 'task_id', 'path', 'space', 'kind', 'scope', 'bot', 'action']) {
    if (args[key] !== undefined) slim[key] = args[key];
  }
  if (typeof args.text === 'string' && args.text) slim.text = args.text.slice(0, 500);
  if (typeof args.work_summary === 'string' && args.work_summary) slim.work_summary = args.work_summary.slice(0, 300);
  if (typeof args.input === 'string' && args.input) {
    slim.input = args.input.slice(0, 1500);
  } else if (args.input && typeof args.input === 'object') {
    const compact = {};
    for (const k of ['engine', 'shell', 'script', 'command', 'text', 'node']) {
      if (typeof args.input[k] === 'string' && args.input[k]) compact[k] = args.input[k].slice(0, 1000);
    }
    if (Object.keys(compact).length) slim.input = compact;
  }
  return slim;
}

function slimLocalCallResult(tool, id, result) {
  if (readTools.has(tool)) return result;
  if (!result || typeof result !== 'object') return { call_id_ref: id };
  return {
    call_id_ref: id,
    ...(result.sent !== undefined ? { sent: result.sent } : {}),
    ...(result.executed !== undefined ? { executed: result.executed } : {}),
    ...(result.message?.id ? { message: { id: result.message.id, ...(result.message.sequence !== undefined ? { sequence: result.message.sequence } : {}) } } : {}),
    ...(result.target ? { target: result.target } : {}),
    ...(result.execution_ref ? { execution_ref: result.execution_ref } : {}),
    ...(result.status ? { status: result.status } : {}),
    ...(result.code ? { code: result.code } : {}),
    ...(result.error ? { error: String(result.error).slice(0, 600) } : {}),
  };
}
const SUPERSEDED_FACT_COMPACT_THRESHOLD_CHARS = 24_000;
const LONG_IDLE_COMPACT_MS = 30 * 60_000;
const COMPACT_HIGH_WATERMARK_RATIO = 0.65;

function buildSystemMessage(base, sectionArgs) {
  const { shared, identity } = buildSystemSections(sectionArgs);
  const sections = [shared, identity].filter(Boolean);
  return { ...base, content: sections.join('\n\n'), systemSections: sections };
}

function transcriptSliceFingerprint(messages, len) {
  const count = Math.min(len, messages.length);
  if (count <= 0) return '0';
  const parts = [String(count)];
  for (let i = 0; i < count; i++) {
    const m = messages[i];
    const text = Array.isArray(m?.content)
      ? m.content.map(c => (c?.type === 'text' ? String(c.text || '').length : c?.type || '')).join(',')
      : typeof m?.content === 'string'
        ? String(m.content.length)
        : '';
    parts.push(`${m?.role || ''}:${m?.timestamp ?? ''}:${m?.toolCallId ?? ''}:${text}`);
  }
  return parts.join('|');
}

function compactUpdateTaskModelResult(result) {
  if (!result || typeof result !== 'object') return result;
  if (result.staged === true) {
    return {
      staged: true,
      room_id: result.room_id,
      proposal_id: result.proposal_id,
      ...(result.task_id ? { task_id: result.task_id } : {}),
      message: result.message,
    };
  }
  if (result.cleared === true || result.cancelled === true) {
    return {
      room_id: result.room_id,
      ...(result.cleared ? { cleared: true } : { cancelled: true }),
      ...(result.task_id ? { task_id: result.task_id } : {}),
      ...(result.cleared_count !== undefined ? { cleared_count: result.cleared_count } : {}),
      ...(Array.isArray(result.remaining_waiting_tasks) && result.remaining_waiting_tasks.length ? { remaining_waiting_tasks: result.remaining_waiting_tasks } : {}),
    };
  }
  if (result.kind !== 'task' || !result.id) return result;
  return {
    kind: 'task',
    id: result.id,
    title: result.title,
    intent: result.intent,
    ...(result.done_criteria ? { done_criteria: String(result.done_criteria).slice(0, 220) } : {}),
    status: result.status,
    ...(result.runtime_status ? { runtime_status: result.runtime_status } : {}),
    ...(result.waiting_reason ? { waiting_reason: result.waiting_reason } : {}),
    ...(result.gate ? { gate: result.gate } : {}),
    owner_bot_id: result.owner_bot_id,
    revision: result.revision,
    progress: result.progress,
    ...(Array.isArray(result.steps) ? {
      steps: result.steps.map(step => ({
        id: step.id,
        title: typeof step.title === 'string' ? step.title.slice(0, 80) : step.title,
        status: step.status,
        ...(step.owner ? { owner: step.owner } : {}),
        ...(step.gate_hint ? { gate_hint: step.gate_hint } : {}),
        ...(typeof step.note === 'string' && step.note && step.status !== 'done' && step.status !== 'skipped'
          ? { note: step.note.slice(0, 120) }
          : {}),
      })),
    } : {}),
    ...(result.alert && !result.alert.resolved ? { alert: result.alert } : {}),
    ...(Array.isArray(result.remaining_waiting_tasks) && result.remaining_waiting_tasks.length ? { remaining_waiting_tasks: result.remaining_waiting_tasks } : {}),
    ...(result.steward_note ? { steward_note: result.steward_note } : {}),
    ...(result.prompt_warning ? { prompt_warning: result.prompt_warning } : {}),
  };
}

function findLocalReadCall(inbox, runId, rawId) {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  const exact = inbox.store.getRecord(R.call, trimmed);
  if (exact && exact.run_id === runId && readTools.has(exact.tool) && Object.hasOwn(exact, 'result')) return exact;
  if (trimmed.length < 6) return null;
  const inRun = inbox.calls(runId).filter(c => c.run_id === runId && readTools.has(c.tool) && Object.hasOwn(c, 'result') && c.id.startsWith(trimmed));
  return inRun.length === 1 ? inRun[0] : null;
}

function canRestoreLocalReadCall(platform, inbox, job, context, localCall, currentViewRevision) {
  if (!localCall || localCall.run_id !== job.runId) return false;
  if (localCall.view_revision != null && currentViewRevision != null &&
      typeof job.canRetainAuthorizationView === 'function' &&
      !job.canRetainAuthorizationView(localCall.view_revision, currentViewRevision)) {
    return false;
  }
  const origRef = localCall.args?.ref;
  if (!origRef || typeof origRef !== 'object') return true;
  const resolvedRef = localCall.result?.execution_ref
    || localCall.result?.ref
    || (origRef.kind && typeof localCall.result?.id === 'string' ? { kind: origRef.kind, id: localCall.result.id } : origRef);
  if (resolvedRef?.kind === 'conversation' && resolvedRef.id) {
    const cloneConv = inbox.conversation(resolvedRef.id);
    if (cloneConv && cloneConv.bot_id === job.conversation.bot_id) {
      return !cloneConv.space || cloneConv.space.kind !== 'room' || platform.canReadSpace(context.actor, cloneConv.space, context);
    }
  }
  if (typeof platform.canReadReference === 'function' && resolvedRef?.kind && resolvedRef?.id) {
    return platform.canReadReference(resolvedRef, context);
  }
  return true;
}

const NON_ROOM_SUMMARY_PROMPT = [
  'Summarize these authorized historical records for a later model request.',
  'Structure the summary into four sections:',
  '1) Active decisions, user constraints, and corrections (note any superseded terms);',
  '2) Open or in-flight work and actual call/session status;',
  '3) Completed outputs, files, and source references;',
  '4) Pending questions or blockers.',
].join(' ');

export class BotEngine {
  constructor({ model, platform, usage, toolSpecs, emit, clean, reportUsageError }) {
    Object.assign(this, { model, platform, toolSpecs, emit, clean });
    this.provider = new ModelProvider({ ...model, redact: clean, recordUsage: record => usage?.save(record),
      reportUsageError,
      onVisionUnsupported: info => this.platform?.models?.handleRuntimeVisionFailure?.(info) });
    this.piSessionWatch = new Map();
  }

  getPiWatch(sessionId) {
    return getPiWatch(this.piSessionWatch, sessionId);
  }

  async execute(job) {
    const { inbox, conversation, binding, runId, signal, refresh, check } = job;
    const model = boundModel(this.model, binding.model);
    const isPiSession = Boolean(conversation.session_id);
    const isRoomConversation = conversation.kind === 'room' && !conversation.session_id;
    const isEggBot = (binding.built_in_role?.id || 'default') === eggbotRole;
    const { tools, refreshToolProgress, isPiToolsExhausted } = createTurnTools(this, job, model, { isPiSession, isRoomConversation, isEggBot });
    const folderBundle = collectBotContextBundle(this.platform.dataRoot, conversation.bot_id);
    const systemBase = buildSystemMessage(
      { role: 'system', timestamp: Date.parse(conversation.created_at), toolsAdded: tools.map(toToolDeclaration) },
      { isRoomConversation, binding, duty: '', botId: conversation.bot_id, folderBundle },
    );
    const outputReserve = Math.max(128, Math.min(model.maxTokens, 65536, Math.floor(model.contextWindow * 0.15)));
    const outputTokens = outputReserve;
    const inputBudget = Math.max(1024, Math.min(
      Math.floor(model.contextWindow * 0.85),
      model.contextWindow - outputReserve - 512,
    ));
    let calibrationRatio = inbox.conversation(conversation.id)?.token_calibration_ratio ?? 1;
    let lastRawEstimate = 0;
    let lastReportedInputTokens = inbox.conversation(conversation.id)?.last_input_tokens ?? 0;
    let last, boundary, failure, modelEventIds = [], authorizedView, roomCache, appendAtFetch = [];
    let outcome;
    let terminalOutputCompleted = false;
    let currentCycleKey = null;
    let cycleSentMessage = false;
    let cycleClosedTask = false;
    let cycleDispatchedWork = false;
    let nudgedUnsentCycleKey = null;
    let pendingUnsentCheckMessage = null;
    let compactPlan = null;
    let resumeCompactCheckedForStart = 0;
    const savedCompacted = isRoomConversation ? inbox.compactedPrefix(runId) : null;
    if (savedCompacted && Array.isArray(savedCompacted.messages) && Number.isSafeInteger(savedCompacted.prefixLen)) {
      compactPlan = {
        prefixLen: savedCompacted.prefixLen,
        fingerprint: savedCompacted.fingerprint || '',
        authorizedView: savedCompacted.authorizedView || null,
        prefixMessages: savedCompacted.messages,
        resumeStartCount: savedCompacted.resumeStartCount ?? 0,
        persisted: true,
      };
      resumeCompactCheckedForStart = savedCompacted.resumeStartCount ?? 0;
    }
    const completedEvents = new Set();
    const inject = () => {
      inbox.store.transaction(() => {
        if (boundary.publicRoom) {
          const patch = {};
          if (!boundary.publicRoom.locked) {
            patch.public_prefix_end = boundary.publicRoom.end;
            patch.public_prefix_summary = boundary.publicRoom.usedSummary ?? null;
          } else if (boundary.publicRoom.usedSummary &&
              boundary.publicRoom.usedSummary.through !== boundary.publicRoom.summary?.through) {
            patch.public_prefix_summary = boundary.publicRoom.usedSummary;
          }
          if (Object.keys(patch).length) inbox.putRun({ id: runId, ...patch });
        }
        for (const message of appendAtFetch) inbox.append(runId, message);
        if (compactPlan && !compactPlan.persisted) {
          inbox.putCompactedPrefix(runId, {
            prefixLen: compactPlan.prefixLen,
            fingerprint: compactPlan.fingerprint,
            authorizedView: compactPlan.authorizedView,
            resumeStartCount: compactPlan.resumeStartCount,
            messages: compactPlan.prefixMessages,
          });
          compactPlan.persisted = true;
        }
        inbox.recordInjection(runId, modelEventIds);
      });
      appendAtFetch = [];
    };
    const requestPurpose = conversation.kind === 'fast_read' ? 'fast_read'
      : conversation.session_id ? 'pi_session' : 'conversation';
    const onBeforeFetchError = error => { failure = error; };
    const streamFn = (selected, context, options) => this.stream(job, selected, context,
      {
        ...options,
        roomCache,
        inject,
        neededView: authorizedView,
        onBeforeFetchError,
        currentInboundEvents: requestPurpose === 'conversation' || requestPurpose === 'pi_session' ? (boundary?.current || []) : [],
      }, outputTokens, requestPurpose)
      .catch(error => { failure = error; throw error; });
    const compressReasoning = lowestThinkingLevel(model);
    const compressMaxTokens = auxiliaryOutputBudget(model, {
      targetOutputTokens: 8192,
      reasoningHeadroom: 16384,
      cap: Math.max(24576, outputReserve),
    });
    const compress = async messages => {
      const response = await this.stream(
        job,
        model,
        { messages },
        { neededView: authorizedView, onBeforeFetchError, reasoning: compressReasoning },
        compressMaxTokens,
        'compression',
      );
      const answer = await response.result();
      if (failure) throw failure;
      if (answer?.providerFault?.code) {
        throw runtimeFailure(
          answer.providerFault.code,
          answer.errorMessage || 'Model authentication or quota error',
          answer.providerFault.http_status || (answer.providerFault.code === 'quota_exhausted' ? 402 : 401),
          { connection_id: answer.providerFault.connection_id, http_status: answer.providerFault.http_status },
        );
      }
      if (answer?.transportFailure?.retryable) {
        throw runtimeFailure(
          'model_transport_interrupted',
          answer.errorMessage || 'Model connection was interrupted during compression',
          503,
          { phase: answer.transportFailure.phase },
        );
      }
      return answer;
    };
    const agent = new Agent({ initialState: { messages: [systemBase], model, tools, thinkingLevel: binding.model.thinking_level ?? 'off' },
      streamFn, sessionId: conversation.id, toolExecution: 'sequential' });
    const unsub = agent.subscribe(event => {
      if (event.type === 'message_end' && event.message.role !== 'system' && event.message.role !== 'user') {
        const message = this.clean(event.message);
        if (message.role === 'assistant' && message.stopReason === 'aborted' && (job.preemptedForActivity || job.fastReadInterrupted)) {
          last = message;
          return;
        }
        inbox.append(runId, { ...message, view_revision: authorizedView });
        if (message.role === 'assistant') {
          const reportedInput = message.generationBudget?.input;
          const convPatch = {};
          if (Number.isSafeInteger(reportedInput) && reportedInput > 0) {
            lastReportedInputTokens = reportedInput;
            const prevPeak = inbox.conversation(conversation.id)?.peak_input_tokens ?? 0;
            convPatch.last_input_tokens = reportedInput;
            if (reportedInput > prevPeak) convPatch.peak_input_tokens = reportedInput;
            if (lastRawEstimate > 0) {
              const observedRatio = reportedInput / lastRawEstimate;
              if (observedRatio >= 0.6 && observedRatio <= 2.5) {
                calibrationRatio = Number((calibrationRatio * 0.3 + observedRatio * 0.7).toFixed(3));
                convPatch.token_calibration_ratio = calibrationRatio;
              }
            }
          }
          if (message.roomCacheThroughMessageId && isRoomConversation) {
            convPatch.room_cache_through_message_id = message.roomCacheThroughMessageId;
          }
          convPatch.last_model_call_at = Date.now();
          if (Object.keys(convPatch).length) {
            inbox.putConversation({ id: conversation.id, ...convPatch });
          }
          last = message;
          if (['stop', 'toolUse'].includes(message.stopReason)) for (const id of modelEventIds) completedEvents.add(id);
          if (message.stopReason === 'stop') {
            outcome = responseResult(message, completedEvents);
            if (!job.hasNewInput(boundary.current.map(event => event.id)))
              inbox.putRun({ id: runId, model_outcome: outcome, model_outcome_uses_view: authorizedView });
          }
        }
      }
    });
    agent.prepareRequest = async request => {
      try {
        await job.checkInstallation();
        check();
        boundary = await refresh();
        check();
        const nextCycleIds = (boundary.current || []).map(event => event.id);
        job.currentCycleEventIds = nextCycleIds;
        const nextCycleKey = [...nextCycleIds].sort().join('|');
        if (nextCycleKey !== currentCycleKey) {
          currentCycleKey = nextCycleKey;
          cycleSentMessage = false;
          cycleClosedTask = false;
          cycleDispatchedWork = false;
          job.cycleOpenedSession = false;
        }
        authorizedView = boundary.view_revision;
        if (inbox.run(runId).view_revision !== authorizedView) inbox.putRun({ id: runId, view_revision: authorizedView });
        const rawTranscript = inbox.transcript(runId);
        const original = rawTranscript.filter(message =>
          message.view_revision == null || job.canRetainAuthorizationView(message.view_revision, authorizedView));
        const currentIds = new Set(boundary.current.map(event => event.id));
        const priorInputs = original.filter(message => message.origin_event_ids?.length).flatMap(message => message.origin_event_ids);
        const originalIds = new Set([...currentIds, ...priorInputs]);
        const asHistory = boundary.publicRoom ? [] : boundary.history.filter(event => !originalIds.has(event.id));
        const history = asHistory.map(event => ({ ...textMessage(eventInput(event, false), Date.parse(event.time || event.createdAt) || 0),
          public_event_id: event.id }));
        const isPublicEvent = event => boundary.publicRoom && event?.type === 'message' && event.space?.id === conversation.space.id;
        const localMessages = original.filter(message =>
          !(boundary.publicRoom && !message.fork_public_event && !message.room_input_pointer &&
            message.origin_event_ids?.every(id => isPublicEvent(inbox.event(id)))));
        const runCalls = inbox.calls(runId);
        const callByModelId = new Map(runCalls.map(call => [call.model_call_id, call]));
        const sameRun = repairRun(localMessages, runCalls);
        const seen = new Set(sameRun.flatMap(message => message.origin_event_ids || []));
        const sentForkPublicIds = new Set(sameRun.filter(message => message.fork_public_event).map(message => message.public_event_id));
        const sameRunToolCallIds = new Set(sameRun.filter(message => message.role === 'toolResult').map(message => message.toolCallId));
        const sentOwnCallIds = new Set(runCalls
          .filter(call => call.tool === 'send' && sameRunToolCallIds.has(call.model_call_id))
          .map(call => call.id));
        const currentUserName = userDisplayName(this.platform.dataRoot);
        const forkPublicTail = boundary.publicRoom
          ? boundary.publicRoom.tailMessages
              .filter(({ event, callId }) => !sentForkPublicIds.has(event.id) && (!callId || !sentOwnCallIds.has(callId)))
              .map(({ event }) => ({
                ...roomChatMessage(event, currentUserName),
                public_event_id: event.id,
                fork_public_event: true,
                view_revision: authorizedView,
              }))
          : [];
        const unseenActiveRoomEvents = boundary.publicRoom
          ? boundary.current.filter(event => isPublicEvent(event) && !seen.has(event.id))
          : [];
        const roomInputs = unseenActiveRoomEvents.length
          ? projectRoomInputs({
              events: unseenActiveRoomEvents, roomId: conversation.space.id, userName: currentUserName,
              store: this.platform.store, boundary, viewRevision: authorizedView,
            })
          : [];
        const callResultIds = new Set();
        for (const msg of boundary.facts) {
          const text = msg.content?.[0]?.text;
          if (typeof text === 'string' && text.startsWith('{"type":"call_result"')) {
            try { const parsed = JSON.parse(text); if (parsed.call_id) callResultIds.add(parsed.call_id); } catch {}
          }
        }
        const freshEvents = boundary.current.filter(event => !seen.has(event.id) && !isPublicEvent(event));
        refreshToolProgress({ current: boundary.current, seen, freshEvents, sameRun, callByModelId });
        const fresh = freshEvents.map(event => {
          const compactEvent = event.type === 'call.receipt' && event.call_id && callResultIds.has(event.call_id)
            ? {
                id: event.id,
                kind: 'event',
                type: 'call.receipt',
                call_id: event.call_id,
                status: event.status,
                target: event.target,
                result_position: event.result_position,
                see_fact: 'call_result',
              }
            : event;
          return {
            ...textMessage(eventInput(compactEvent), Date.parse(event.time || event.createdAt) || Date.now()),
            origin_event_ids: [event.id],
            view_revision: authorizedView,
          };
        });
        const { newFacts, duty, currentFolderBundle } = collectPromptContext(this.platform, job, {
          boundaryFacts: boundary.facts, authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, isEggBot,
        });
        const unsentReminder = pendingUnsentCheckMessage;
        pendingUnsentCheckMessage = null;
        const piToolsExhausted = isPiSession && isPiToolsExhausted();
        const requestTools = piToolsExhausted ? [] : tools;
        const tail = [
          ...newFacts,
          ...forkPublicTail,
          ...roomInputs,
          ...fresh,
          ...(unsentReminder ? [unsentReminder] : []),
          ...(piToolsExhausted ? [{
            ...textMessage({
              type: 'pi_step_limit_reached',
              note: '已达到轻量 Pi 会话单轮最大工具步数上限（16 步），工具调用已禁用。请立即基于已有证据按四段结构纯文本汇总交卷返回主对话：① 已核实事实与证据；② 盲区与已排除死胡同；③ 当前产出与状态；④ 明确说明是否建议主对话升级外部工作引擎。',
            }),
            view_revision: authorizedView,
          }] : []),
        ];
        const system = buildSystemMessage(
          piToolsExhausted ? { ...systemBase, toolsAdded: [] } : systemBase,
          { isRoomConversation, binding, duty, botId: conversation.bot_id, folderBundle: currentFolderBundle },
        );
        let promptTranscript = sameRun;
        if (isRoomConversation && sameRun.length) {
          const effectiveBudget = Math.min(inputBudget, SYNC_ROOM_HISTORY_CAP_TOKENS);
          const lastModelCallAt = inbox.conversation(conversation.id)?.last_model_call_at ?? 0;
          const isLongIdle = !lastModelCallAt || (Date.now() - lastModelCallAt) >= LONG_IDLE_COMPACT_MS;
          const planValid = Boolean(
            compactPlan &&
            compactPlan.authorizedView === authorizedView &&
            sameRun.length >= compactPlan.prefixLen &&
            transcriptSliceFingerprint(sameRun, compactPlan.prefixLen) === compactPlan.fingerprint,
          );
          if (compactPlan && !planValid) {
            compactPlan = null;
          }
          const currentEffectiveTranscript = planValid
            ? [...compactPlan.prefixMessages, ...sameRun.slice(compactPlan.prefixLen)]
            : sameRun;
          const publicPreview = boundary.publicRoom
            ? [
                ...(boundary.publicRoom.summary?.summary ? [textMessage({ type: 'derived_history', text: boundary.publicRoom.summary.summary })] : []),
                ...boundary.history.filter(ev => ev.sequence > (boundary.publicRoom.summary?.sequence ?? 0)).map(ev => roomChatMessage(ev, currentUserName)),
              ]
            : [];
          const estimatedPromptTokens = contextTokens([system, ...publicPreview, ...currentEffectiveTranscript, ...tail], calibrationRatio);
          const isHighWatermark = estimatedPromptTokens >= Math.floor(effectiveBudget * COMPACT_HIGH_WATERMARK_RATIO);
          const runStartCount = inbox.run(runId)?.start_count ?? 1;
          const needsResumeCompact = runStartCount > 1 && resumeCompactCheckedForStart < runStartCount;
          const activeSuffix = planValid ? sameRun.slice(compactPlan.prefixLen) : sameRun;
          const needsBloatCompact = !needsResumeCompact && supersededGroupedFactChars(activeSuffix, tail) >= SUPERSEDED_FACT_COMPACT_THRESHOLD_CHARS;
          if ((isHighWatermark || isLongIdle) && (needsResumeCompact || needsBloatCompact)) {
            if (needsResumeCompact) resumeCompactCheckedForStart = runStartCount;
            const compacted = compactResumedTranscript(currentEffectiveTranscript, tail, { callByModelId, keepRecentReads: 3 });
            const changed = compacted.removedFacts > 0 || compacted.foldedReads > 0;
            if (changed) {
              compactPlan = {
                prefixLen: sameRun.length,
                fingerprint: transcriptSliceFingerprint(sameRun, sameRun.length),
                authorizedView,
                prefixMessages: compacted.messages,
                resumeStartCount: Math.max(resumeCompactCheckedForStart, runStartCount),
                persisted: false,
              };
            }
          }
          if (compactPlan && compactPlan.authorizedView === authorizedView && sameRun.length >= compactPlan.prefixLen &&
              transcriptSliceFingerprint(sameRun, compactPlan.prefixLen) === compactPlan.fingerprint) {
            promptTranscript = [...compactPlan.prefixMessages, ...sameRun.slice(compactPlan.prefixLen)];
          }
        }
        let prompt = boundary.publicRoom
          ? await fitRoomHistory(job, compress, system, promptTranscript, tail, inputBudget, boundary, calibrationRatio, currentUserName, callByModelId)
          : await this.fit(job, compress, system, history, promptTranscript, tail, inputBudget, boundary, calibrationRatio, callByModelId);
        lastRawEstimate = contextTokens(prompt, 1);
        check();
        const sharedPrefix = isRoomConversation ? prompt.filter(message => message.public_event_id && !message.fork_public_event) : [];
        const cachePoint = sharedPrefix.at(-1);
        const previousCacheId = inbox.conversation(conversation.id)?.room_cache_through_message_id ??
          original.findLast(message => message.roomCacheThroughMessageId)?.roomCacheThroughMessageId;
        roomCache = cachePoint ? { current: cachePoint.content[0].text, throughMessageId: cachePoint.public_event_id,
          previous: sharedPrefix.find(message => message.public_event_id === previousCacheId)?.content[0].text } : undefined;
        modelEventIds = [...new Set(prompt.flatMap(message => message.origin_event_ids || []).filter(id => currentIds.has(id)))];
        appendAtFetch = tail.filter(message => prompt.includes(message));
        const hasReceipt = boundary.current.some(event => event?.type === 'call.receipt' || event?.type === 'work.tool');
        job.onModelStep?.({
          toolCount: job.toolCallCount || 0,
          lastTool: job.lastToolName || null,
          hasReceipt,
        });
        this.emit('engine.request', { bot_id: conversation.bot_id, conversation_id: conversation.id, run_id: runId, model: model.id,
          thinking_level: binding.model.thinking_level, tool_count: requestTools.length, event_ids: modelEventIds });
        return { context: { ...request.context, messages: prompt, tools: requestTools } };
      } catch (error) { failure = error; throw error; }
    };
    agent.beforeToolCall = async () => {
      try {
        await job.checkInstallation();
        check();
        const view = await job.view();
        if (view.view_revision !== authorizedView) throw runtimeFailure('access_changed', 'Execution authorization changed before tool submission', 409);
        check();
      } catch (error) { failure = error; throw error; }
    };
    agent.finishTurn = async ({ message, toolResults }) => {
      if (signal.aborted || failure || ['error', 'aborted', 'length'].includes(message.stopReason)) return { action: 'end' };
      if (message.stopReason === 'stop' && job.hasNewInput(boundary.current.map(event => event.id))) return { action: 'continue' };
      if (message.stopReason === 'stop') {
        const isPublicRoomSpace = isRoomConversation && conversation.space?.kind === 'room';
        if (isPublicRoomSpace && nudgedUnsentCycleKey !== currentCycleKey && !cycleSentMessage) {
          const plainText = (message.content || [])
            .filter(part => part.type === 'text' && typeof part.text === 'string')
            .map(part => part.text)
            .join('')
            .trim();
          const looksIntentionalSilence = !plainText || /^(?:静默|保持静默|无需发言|无需回复|不打扰|已处理|跳过|silent|no reply)[\s。！.!]*$/i.test(plainText);
          const hasOpenWaits = inbox.hasOpenWaits(runId);
          const claimsAsyncWaitWithoutWait = !hasOpenWaits && Boolean(plainText) && /(?:等待.{0,12}(?:回执|完成|跑完|结果)|已启动.{0,12}(?:后台|会话|执行)|waiting for.{0,20}(?:receipt|session|result))/i.test(plainText);
          const wokenByUser = (boundary?.current || []).some(event => event?.type === 'message' && event.author?.kind === 'user');
          const wokenByUserOrReceipt = wokenByUser || (boundary?.current || []).some(event => event?.type === 'call.receipt' && event.status === 'completed');
          if (claimsAsyncWaitWithoutWait) {
            nudgedUnsentCycleKey = currentCycleKey;
            pendingUnsentCheckMessage = {
              ...textMessage({
                type: 'empty_wait_check',
                note: '你刚才提到正在等待后台会话/回执，但平台核查到你当前并没有任何在途异步等待（open_waits = 0）。若遗漏了派工请立即调用 open_session 启动，若任务已结束请直接通过 send 汇报结果或结束。',
              }),
              view_revision: authorizedView,
              unsent_check: true,
            };
            return { action: 'continue' };
          }
          const needsUnsentNudge = (!hasOpenWaits && (cycleClosedTask || (wokenByUserOrReceipt && plainText.length >= 40)))
            || (hasOpenWaits && wokenByUser && !cycleDispatchedWork && plainText.length >= 40);
          if (!looksIntentionalSilence && needsUnsentNudge) {
            nudgedUnsentCycleKey = currentCycleKey;
            pendingUnsentCheckMessage = {
              ...textMessage({
                type: 'unsent_text_check',
                note: '你刚才输出了一段总结文本，但未调用 send，群里用户看不到。若这是要给用户的回复或任务交付汇报，请立即调用 send（省略 to 默认发本群，带 end_turn:true）发出；若你本意就是保持静默不打扰，请直接回复“静默”结束。',
              }),
              view_revision: authorizedView,
              unsent_check: true,
            };
            return { action: 'continue' };
          }
        }
        job.finishInput();
      }
      if (isRoomConversation && message.stopReason === 'toolUse') {
        const toolCalls = (message.content || []).filter(part => part.type === 'toolCall');
        const callRecordsByModelId = new Map(inbox.calls(runId).map(call => [call.model_call_id, call]));
        for (const part of toolCalls) {
          const rec = callRecordsByModelId.get(part.id);
          if (part.name === 'send' && rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id)) {
            cycleSentMessage = true;
          }
          if (part.name === 'update_task' && rec?.state === 'completed') {
            const nextStatus = rec.result?.status || part.arguments?.status;
            if (nextStatus === 'completed' || nextStatus === 'waiting' || nextStatus === 'awaiting_user') cycleClosedTask = true;
          }
          if ((part.name === 'open_session' || part.name === 'send_input' || part.name === 'stop_session') &&
              ['completed', 'submitted'].includes(rec?.state) && rec?.result?.executed !== false) {
            cycleDispatchedWork = true;
            if (part.name === 'open_session') job.cycleOpenedSession = true;
          }
        }
        if (!job.hasNewInput(boundary.current.map(event => event.id))) {
          const allowedEndTools = new Set(['send', 'open_session', 'send_input', 'update_task']);
          if (toolCalls.length > 0 && toolCalls.every(part => allowedEndTools.has(part.name))) {
            const hasToolError = Array.isArray(toolResults) && toolResults.some(res => res?.isError);
            if (!hasToolError) {
              const sendCalls = toolCalls.filter(part => part.name === 'send');
              const dispatchCalls = toolCalls.filter(part => part.name === 'open_session' || part.name === 'send_input');
              const endTurnCandidates = [...sendCalls, ...dispatchCalls];
              const requestedEndTurn = endTurnCandidates.some(part => part.arguments?.message?.end_turn === true || part.arguments?.end_turn === true);
              const allSendsDelivered = sendCalls.every(part => {
                const rec = callRecordsByModelId.get(part.id);
                return rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id);
              });
              const allDispatchesAccepted = dispatchCalls.every(part => {
                const rec = callRecordsByModelId.get(part.id);
                return ['completed', 'submitted'].includes(rec?.state) && rec.result?.executed !== false && rec.result?.status !== 'room_activity_changed';
              });
              const emptyWaitClaim = dispatchCalls.length === 0 && !inbox.hasOpenWaits(runId) && sendCalls.some(part => {
                const txt = String(part.arguments?.message?.text || part.arguments?.text || '');
                return /(?:等待.{0,12}(?:回执|完成|跑完|结果)|已启动.{0,12}(?:后台|会话|执行)|waiting for.{0,20}(?:receipt|session|result))/i.test(txt);
              });
              if (endTurnCandidates.length > 0 && requestedEndTurn && allSendsDelivered && allDispatchesAccepted && !emptyWaitClaim) {
                outcome = responseResult(message, completedEvents);
                inbox.putRun({ id: runId, model_outcome: outcome, model_outcome_uses_view: authorizedView });
                job.finishInput();
                terminalOutputCompleted = true;
                return { action: 'end' };
              }
            }
          }
        }
      }
    };
    const abort = () => agent.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (true) {
        check();
        job.preemptedForActivity = false;
        job.fastReadInterrupted = false;
        failure = null;
        last = null;
        terminalOutputCompleted = false;
        try {
          await agent.prompt(textMessage({ type: 'execution_boundary', run_id: runId }));
        } catch (promptError) {
          if ((job.preemptedForActivity || job.fastReadInterrupted) && !signal.aborted) continue;
          throw promptError;
        }
        if (signal.aborted) signal.throwIfAborted();
        if ((job.preemptedForActivity || job.fastReadInterrupted) &&
            ((last?.stopReason !== 'stop' && !terminalOutputCompleted) || failure?.code === 'room_activity_preempted' || failure?.code === 'fast_read_interrupted')) {
          continue;
        }
        break;
      }
      if (failure) throw failure;
      if (last?.stopReason !== 'stop' && !terminalOutputCompleted) {
        if (last?.providerFault?.code) {
          throw runtimeFailure(last.providerFault.code, last.errorMessage || 'Model authentication or quota error',
            last.providerFault.http_status || (last.providerFault.code === 'quota_exhausted' ? 402 : 401),
            { connection_id: last.providerFault.connection_id, http_status: last.providerFault.http_status });
        }
        if (last?.transportFailure?.retryable)
          throw runtimeFailure('model_transport_interrupted', last.errorMessage || 'Model connection was interrupted before output', 503,
            { phase: last.transportFailure.phase });
        throw runtimeFailure('model_response_incomplete', last?.errorMessage || 'The model did not complete the turn', 409);
      }
      return outcome;
    } finally { signal.removeEventListener('abort', abort); unsub(); }
  }

  async stream(job, model, context, { inject, neededView, onBeforeFetchError, currentInboundEvents = [], ...options }, maxTokens, purpose) {
    await job.checkInstallation();
    job.check();
    const origin = job.context().origin;
    const view = await job.view();
    if (neededView && neededView !== view.view_revision)
      throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
    const estimate = contextTokens(context.messages || []);
    const images = [];
    const platformCtx = this.platform.context(job.context());
    const resizeOpts = model.inputLimits?.images?.resize || {};
    const liveBound = boundModel(this.model, job.binding.model);
    if ((purpose === 'conversation' || purpose === 'pi_session') && liveBound.visionStatus === 'unsupported') {
      throw runtimeFailure(
        'vision_unsupported_for_chat',
        `当前${purpose === 'pi_session' ? ' Pi 工作会话' : '主聊天'}模型「${liveBound.id}」已确认不支持看图，拒绝继续纯文本盲跑，请在模型设置中更换支持多模态的模型。`,
        422,
      );
    }
    const allowImageInput = Array.isArray(liveBound.input) && liveBound.input.includes('image');

    let workingMessages = context.messages || [];

    // 1. Auto-inject image attachments on current-Run inbound messages (max 4/message, max 6 total)
    const MAX_INBOUND_PER_MSG = 4;
    const MAX_INBOUND_TOTAL = 6;
    if (allowImageInput && (purpose === 'conversation' || purpose === 'pi_session') && Array.isArray(currentInboundEvents) && currentInboundEvents.length) {
      const inboundById = new Map();
      for (const ev of currentInboundEvents) {
        if (!ev || ev.type !== 'message' || !ev.id) continue;
        const atts = Array.isArray(ev.attachments) && ev.attachments.length
          ? ev.attachments
          : (this.platform.store?.get?.('messages', ev.id)?.attachments || []);
        const imgAtts = atts.filter(att => {
          if (!att || typeof att !== 'object' || !att.id) return false;
          if (att.previewUrl) return true;
          if (typeof att.mimeType === 'string' && att.mimeType.toLowerCase().startsWith('image/')) return true;
          return /\.(?:png|jpe?g|webp|gif)$/i.test(String(att.name || ''));
        });
        if (imgAtts.length) inboundById.set(ev.id, imgAtts);
      }
      if (inboundById.size) {
        let totalInboundInjected = 0;
        const injectedEvents = new Set();
        const nextMessages = [];
        for (const msg of workingMessages) {
          if (msg.role !== 'user' || msg.room_input_pointer || !Array.isArray(msg.content)) {
            nextMessages.push(msg);
            continue;
          }
          const matchedEventId = (msg.public_event_id && inboundById.has(msg.public_event_id) && msg.public_event_id)
            || (Array.isArray(msg.origin_event_ids) && msg.origin_event_ids.find(id => inboundById.has(id)))
            || null;
          if (!matchedEventId || injectedEvents.has(matchedEventId)) {
            nextMessages.push(msg);
            continue;
          }
          injectedEvents.add(matchedEventId);
          const imgAtts = inboundById.get(matchedEventId);
          const loadedBlocks = [];
          const skippedIds = [];
          const failedIds = [];
          let perMsgCount = 0;
          for (const att of imgAtts) {
            if (perMsgCount >= MAX_INBOUND_PER_MSG || totalInboundInjected >= MAX_INBOUND_TOTAL) {
              skippedIds.push(att.id);
              continue;
            }
            const loaded = await this.platform.files.loadAttachmentImage(att.id, platformCtx, resizeOpts);
            if (loaded?.image) {
              loadedBlocks.push(loaded.image);
              images.push(loaded.refRecord);
              perMsgCount++;
              totalInboundInjected++;
            } else {
              failedIds.push(att.id);
            }
          }
          if (loadedBlocks.length || skippedIds.length || failedIds.length) {
            // Prepend images & status notes BEFORE original msg.content so content.at(-1)
            // stays the exact text string used by OpenAI explicit prompt cache breakpoints.
            const prefix = [...loadedBlocks];
            if (skippedIds.length) {
              prefix.push({
                type: 'text',
                text: `[本消息其余 ${skippedIds.length} 张图片因达到本轮自动直注配额上限未附带，如需查看请调 read: ${skippedIds.map(id => `file:${id}`).join(', ')}]`,
              });
            }
            if (failedIds.length) {
              prefix.push({
                type: 'text',
                text: `[警告：本消息有 ${failedIds.length} 张图片附件未能自动加载（${failedIds.map(id => `file:${id}`).join(', ')}），严禁凭文件名猜测画面；请尝试调 read 查看或告知用户图片读取失败]`,
              });
            }
            nextMessages.push({ ...msg, content: [...prefix, ...msg.content] });
          } else {
            nextMessages.push(msg);
          }
        }
        workingMessages = nextMessages;
      }
    }

    // 2. Dynamically attach read(file / workspace / workspace_file) toolResult images (retain most recent 6 per Run)
    const MAX_RECENT_READ_IMAGES = 6;
    if (workingMessages.some(msg => msg.role === 'toolResult' && msg.details?.content_status === 'image')) {
      const calls = new Map(job.inbox.calls(job.runId).filter(call => call.tool === 'read' && call.state === 'completed' &&
        call.result?.content_status === 'image')
        .map(call => [call.model_call_id, call.result]));
      const imageResultIndices = [];
      for (let i = 0; i < workingMessages.length; i++) {
        const msg = workingMessages[i];
        if (msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.has(msg.toolCallId)) {
          imageResultIndices.push(i);
        }
      }
      const keepIndices = new Set(imageResultIndices.slice(-MAX_RECENT_READ_IMAGES));
      const nextMessages = [];
      for (let i = 0; i < workingMessages.length; i++) {
        const msg = workingMessages[i];
        const result = msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.get(msg.toolCallId);
        if (!result) { nextMessages.push(msg); continue; }
        if (!keepIndices.has(i)) {
          nextMessages.push({
            ...msg,
            content: [...msg.content, { type: 'text', text: '[此前已查看的图片已折叠以控制上下文预算，如需重看请再次 read]' }],
          });
          continue;
        }
        try {
          const image = await this.platform.files.modelImage(result, platformCtx, resizeOpts);
          images.push(result);
          nextMessages.push({ ...msg, content: [...msg.content, image] });
        } catch (error) {
          if (![403, 404, 409, 413].includes(error.status)) throw error;
          nextMessages.push({ ...msg, ...toolObservation(null, { content_status: 'unavailable', message: '原图当前不可读、体积超限或版本已更改。' }, true) });
        }
      }
      workingMessages = nextMessages;
    }

    if (workingMessages !== context.messages) {
      context = { ...context, messages: workingMessages };
    }
    const lease = this.platform.acquireModel(job.context(), { reserve_tokens: estimate + maxTokens });
    const inboundRoomId = () => {
      const candidates = Array.isArray(currentInboundEvents) && currentInboundEvents.length
        ? currentInboundEvents
        : (() => {
            const runRec = job.inbox.run(job.runId);
            const ids = [...new Set([...(runRec?.injected_event_ids || []), ...(runRec?.pending_event_ids || [])])];
            return ids.map(id => job.inbox.event(id)).filter(Boolean);
          })();
      for (const ev of candidates) {
        if (typeof ev?.roomId === 'string' && ev.roomId) return ev.roomId;
        if (ev?.space?.kind === 'room' && typeof ev.space.id === 'string' && ev.space.id) return ev.space.id;
        if (typeof ev?.origin_room?.id === 'string' && ev.origin_room.id) return ev.origin_room.id;
      }
      return null;
    };
    const usageRoomId = job.conversation.space?.kind === 'room'
      ? job.conversation.space.id
      : (job.conversation.origin_room?.id
        || (job.conversation.session_id
          ? this.platform.executions.record({ kind: 'session', id: job.conversation.session_id })?.origin_room?.id
          : null)
        || inboundRoomId()
        || null);
    const streamController = purpose === 'conversation' ? new AbortController() : null;
    const streamSignal = streamController ? AbortSignal.any([job.signal, streamController.signal]) : job.signal;
    if (streamController) job.activeStream = { controller: streamController };
    const clearActiveStream = () => {
      if (streamController && job.activeStream?.controller === streamController) job.activeStream = null;
    };
    try {
      const result = this.provider.stream(model, context, { ...options, signal: streamSignal, maxTokens,
        reasoning: options.reasoning !== undefined ? options.reasoning : job.binding.model.thinking_level,
        usageContext: { purpose, botId: origin.bot_id, roomId: usageRoomId,
          sessionId: origin.session_id || origin.conversation_id, runId: origin.run_id, parentCallId: job.conversation.open_call_id,
          chargeAccount: 'host', hostUsageId: lease.id, submittedBy: job.context().submitted_by },
        beforeFetch: async () => {
          try {
            streamSignal.throwIfAborted();
            await job.checkInstallation();
            job.check();
            if ((await job.view()).view_revision !== view.view_revision)
              throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
            job.check();
            streamSignal.throwIfAborted();
            const currentModel = boundModel(this.model, job.binding.model);
            if (images.length) {
              const current = this.platform.context(job.context());
              if (!currentModel.input.includes('image')) {
                throw runtimeFailure('access_changed', 'The image input capability changed before model transport', 409);
              }
              for (const imgResult of images) {
                const stillValid = await this.platform.files.verifyModelImage(imgResult, current);
                if (!stillValid) {
                  throw runtimeFailure('access_changed', 'The image input or File revision changed before model transport', 409);
                }
              }
            }
            inject?.();
          } catch (error) {
            onBeforeFetchError?.(error);
            throw error;
          }
        },
      });
      void result.result().then(message => {
        lease.finish({ tokens: message.generationBudget?.input == null || message.generationBudget?.output == null ? undefined :
          message.generationBudget.input + message.generationBudget.output, outcome: message.stopReason });
      },
      () => lease.finish({ outcome: 'unknown' })).finally(() => {
        clearActiveStream();
      }).catch(error => this.emit('engine.storage_error', this.clean.error(asError(error))));
      return result;
    } catch (error) { clearActiveStream(); lease.finish({ outcome: 'failed' }); throw error; }
  }

  async invoke(job, name, modelCallId, args, signal, model) {
    const { inbox, runId } = job;
    job.check();
    signal?.throwIfAborted();
    const context = job.context();
    const currentViewRevision = job.view?.()?.view_revision ?? null;
    const id = randomUUID();
    const storedArgs = slimLocalCallArgs(name, this.clean(args));
    const original = { id, model_call_id: modelCallId, tool: name, run_id: runId, conversation_id: context.origin.conversation_id,
      submitted_by: context.actor, execution_actor: context.execution_actor, source_event_ids: context.origin.event_ids,
      controls: context.controls, view_revision: currentViewRevision, state: 'prepared', args: storedArgs, prepared_at: now() };
    inbox.store.putRecord(R.call, original);
    try {
      job.inToolCall = true;
      job.check();
      const persisted = { ...original, state: 'submitting' };
      inbox.store.putRecord(R.call, persisted);
      job.toolCallCount = (job.toolCallCount || 0) + 1;
      job.lastToolName = name;
      job.onToolActivity?.(name, args);
      if (job.conversation?.session_id && this.platform.executions?.appendProgress) {
        const piStep = name === 'open_session'
          ? `子任务[${args.engine || 'exec'}]: ${args.work_summary || (typeof args.input === 'string' ? args.input : args.input?.shell || args.input?.script || '')}`
          : name === 'read'
            ? `读取[${args.ref?.kind || ''}]: ${args.path || args.ref?.id || ''}`
            : name === 'find'
              ? `检索[${args.kind || ''}]: ${args.query || '列表'}`
              : `${name}`;
        this.platform.executions.appendProgress(job.conversation.session_id, piStep);
      }
      // Intra-Bot direct path: reading any clone/conversation belonging to this same Bot
      // goes straight through this Bot's own local inbox without crossing platform boundaries.
      const selfCloneConv = name === 'read' && args.ref?.kind === 'conversation' && inbox.conversation(args.ref.id);
      if (selfCloneConv && selfCloneConv.bot_id === job.conversation.bot_id && this.platform.runtime?.inspectCloneInternal) {
        const directResult = this.clean(this.platform.runtime.inspectCloneInternal(inbox, selfCloneConv, args));
        inbox.store.putRecord(R.call, { ...persisted, state: 'completed', result: directResult, finished_at: now() });
        return toolObservation(id, directResult, false, toolObservationLimitFor(model?.contextWindow));
      }
      if (name === 'read' && args.ref?.kind === 'call' && typeof args.ref.id === 'string') {
        const localReadCall = findLocalReadCall(inbox, runId, args.ref.id);
        if (localReadCall && canRestoreLocalReadCall(this.platform, inbox, job, context, localReadCall, currentViewRevision)) {
          const directResult = this.clean({
            kind: 'call',
            id: localReadCall.id,
            tool: localReadCall.tool,
            state: localReadCall.state,
            ...(localReadCall.args ? { args: localReadCall.args } : {}),
            result: localReadCall.result,
          });
          inbox.store.putRecord(R.call, { ...persisted, state: 'completed', result: directResult, finished_at: now() });
          return toolObservation(id, directResult, false, toolObservationLimitFor(model?.contextWindow));
        }
      }
      const imageInput = name === 'read' && ['file', 'workspace', 'workspace_file'].includes(args.ref?.kind) && {
        supported: model.input.includes('image'),
        maxBytes: model.inputLimits?.images?.resize?.maxBytes,
        resize: model.inputLimits?.images?.resize,
      };
      const result = this.clean(await this.platform.invoke(name, args, { ...context, call_id: id, signal: job.signal, imageInput }));
      if (result?.executed === false && result?.status === 'room_activity_changed' && Number.isSafeInteger(result.latest_activity_seq)) {
        job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, result.latest_activity_seq);
      } else if (job.conversation?.kind === 'room' && job.conversation?.space?.kind === 'room' && !job.conversation?.session_id &&
          (name === 'open_session' || name === 'create_bot' || name === 'create_room' || name === 'configure_room' || name === 'send')) {
        job.ownRunActivityCallIds?.add(id);
        const latestAct = this.platform.currentRoomActivitySeq?.(job.conversation.space.id);
        if (Number.isSafeInteger(latestAct)) job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, latestAct);
      }
      if (name === 'send' && result) {
        if (result.sent === false && result.status === 'room_sequence_changed' && Number.isSafeInteger(result.latest_sequence)) {
          job.seenRoomSequence = Math.max(job.seenRoomSequence ?? 0, result.latest_sequence);
        } else if (result.message?.id) {
          job.ownRunSendCallIds?.add(id);
          if (Number.isSafeInteger(result.message.sequence)) {
            job.seenRoomSequence = Math.max(job.seenRoomSequence ?? 0, result.message.sequence);
          }
        }
      }
      const returnWaits = !readTools.has(name) && result?.call_id === id
        ? (result.wait_refs ?? []).filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)) : [];
      const storedResult = slimLocalCallResult(name, id, result);
      inbox.store.transaction(() => {
        inbox.store.putRecord(R.call, { ...persisted, state: returnWaits.length ? 'submitted' : 'completed', result: storedResult, finished_at: now() });
        inbox.attachReturnWaits(context.origin.conversation_id, runId, returnWaits);
      });
      let modelResult = result;
      if (name === 'send' && result?.message?.id) {
        modelResult = {
          sent: true,
          message_id: result.message.id,
          sequence: result.message.sequence,
          ...(result.prompt_id ? { prompt_id: result.prompt_id } : {}),
        };
      } else if (name === 'open_session' && result?.kind === 'session' && result?.id) {
        modelResult = {
          kind: 'session',
          id: result.id,
          execution_ref: result.execution_ref,
          engine: result.engine,
          status: result.status,
          ...(result.work_summary ? { work_summary: result.work_summary } : {}),
          input_revision: result.input_revision,
          can_steer: result.can_steer,
          ...(result.steer_mode ? { steer_mode: result.steer_mode } : {}),
          can_continue: result.can_continue,
          ...(result.wait_guidance ? { wait_guidance: result.wait_guidance } : {}),
          ...(result.workspace_occupancy_notice ? { workspace_occupancy_notice: result.workspace_occupancy_notice } : {}),
          ...(result.next_step ? { next_step: result.next_step } : {}),
          ...(result.output !== undefined ? { output: result.output } : {}),
          ...(result.error ? { error: result.error } : {}),
        };
      } else if (name === 'update_task' && result && typeof result === 'object') {
        modelResult = compactUpdateTaskModelResult(result);
      }
      return toolObservation(id, modelResult, false, toolObservationLimitFor(model?.contextWindow));
    } catch (error) {
      const code = error.status && error.status < 500 ? 'failed' : 'unknown';
      const result = { ...this.clean.error(asError(error)), state: code, result_ref: { kind: 'call', id } };
      inbox.store.putRecord(R.call, { ...original, state: code, result, finished_at: now() });
      return toolObservation(id, result, true, toolObservationLimitFor(model?.contextWindow));
    } finally {
      job.inToolCall = false;
    }
  }

  async fit(job, compress, system, history, transcript, tail, budget, boundary, calibrationRatio = 1, callByModelId = null) {
    const currentTime = Date.now();
    let currentTranscript = transcript;
    let current = [...currentTranscript, ...tail];
    const baseKey = job.conversation.id;
    const rawStored = job.inbox.store.getRecord(R.checkpoint, baseKey);
    const stored = rawStored && job.canRetainAuthorizationView(rawStored.view_revision, boundary.view_revision)
      ? rawStored
      : null;
    const prefix = value => value ? [textMessage({ type: 'derived_history', covered_through: value.through, text: value.summary }, value.time)] : [];
    const historyIds = history.map(message => message.public_event_id);
    let covered = stored ? historyIds.indexOf(stored.through) + 1 : 0;
    let summary = covered ? stored : null;
    let prior = history.slice(covered);
    let messages = [system, ...prefix(summary), ...prior, ...current];
    if (contextTokens(messages, calibrationRatio) <= budget) return messages;

    // 1) Iterative ~50% chunk compression of prior history (never silently drop messages with prior.slice(1) and never strip long-term rules first).
    while (prior.length && contextTokens(messages, calibrationRatio) > budget) {
      const fixedTokens = contextTokens([system, ...current], calibrationRatio);
      const keepTokens = Math.min(Math.floor(budget * 0.45), Math.max(0, budget - fixedTokens - 4000));
      let keep = prior.length, used = 0;
      while (keep > 0) {
        const cost = contextTokens([prior[keep - 1]], calibrationRatio);
        if (used + cost > keepTokens) break;
        used += cost;
        keep--;
      }
      if (keep === 0) break;
      const summarySystem = { role: 'system', content: NON_ROOM_SUMMARY_PROMPT, timestamp: currentTime };
      const compressBaseTokens = contextTokens([summarySystem, textMessage({ previous: summary?.summary, history: [] })], calibrationRatio) + 128;
      const compressAvailable = Math.max(512, budget - compressBaseTokens);
      const chunkBudget = Math.min(Math.floor(budget * 0.55), compressAvailable);
      const chunk = [];
      let tokens = 0;
      for (const message of prior.slice(0, keep)) {
        const cost = contextTokens([message], calibrationRatio);
        if (cost > compressAvailable && chunk.length === 0) break;
        if (chunk.length && tokens + cost > chunkBudget) break;
        tokens += cost;
        chunk.push(message);
      }
      if (chunk.length) {
        const checkpointPrompt = textMessage({ previous: summary?.summary, history: chunk.map(message => JSON.parse(message.content[0].text)) });
        const answer = await compress([summarySystem, checkpointPrompt]);
        job.check();
        const text = answer?.stopReason === 'stop' && answer.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim();
        if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
        covered += chunk.length;
        summary = { id: baseKey, through: historyIds[covered - 1], summary: text, time: currentTime, view_revision: boundary.view_revision };
        job.inbox.store.putRecord(R.checkpoint, summary);
        prior = prior.slice(chunk.length);
        messages = [system, ...prefix(summary), ...prior, ...current];
        continue;
      }

      // 1b) Single oversized history record exceeds compressAvailable: fold it in bounded sequential segments so compress() stays within the model window.
      let parsedRecord;
      try { parsedRecord = JSON.parse(prior[0].content[0].text); } catch { parsedRecord = { text: prior[0].content[0].text }; }
      const partBudget = Math.max(256, Math.min(Math.floor(budget * 0.45), compressAvailable));
      const parts = splitOversizedCompressionRecord(parsedRecord, partBudget, calibrationRatio);
      let runningSummary = summary?.summary;
      for (const part of parts) {
        const answer = await compress([
          summarySystem,
          textMessage({ previous: runningSummary, history: [part] }),
        ]);
        job.check();
        const text = answer?.stopReason === 'stop' && answer.content.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
        if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
        runningSummary = text;
      }
      covered += 1;
      summary = { id: baseKey, through: historyIds[covered - 1], summary: runningSummary, time: currentTime, view_revision: boundary.view_revision };
      job.inbox.store.putRecord(R.checkpoint, summary);
      prior = prior.slice(1);
      messages = [system, ...prefix(summary), ...prior, ...current];
    }

    if (contextTokens(messages, calibrationRatio) <= budget) return messages;

    // 2) Only if prior history is fully compacted and the active turn's transcript still exceeds the physical ceiling,
    // progressively deduplicate superseded runtime_fact snapshots, fold oversized tool/call outputs, and finally collapse.
    let pruneStage = 0;
    while (currentTranscript.length && pruneStage <= 3 && contextTokens(messages, calibrationRatio) > budget) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, tail, pruneStage, callByModelId);
      pruneStage = pruned.nextStage;
      currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
      current = pruned.privateTurn;
      messages = [system, ...prefix(summary), ...prior, ...current];
    }

    if (contextTokens(messages, calibrationRatio) <= budget) return messages;
    throw runtimeFailure('context_limit', 'The active turn exceeds the model context window', 413);
  }

  stop() { this.provider.stop(); }
}

function responseResult(message, events) {
  return { eventIds: [...events], text: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
    model: message.model, response_id: message.responseId };
}
