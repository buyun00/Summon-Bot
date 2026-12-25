import { toToolDeclaration } from '@earendil-works/pi-ai';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { buildSystemSections } from './system-prompt.mjs';
import { resolveDynamicRequestTools } from './turn-tools.mjs';
import { collectPromptContext } from '../context/prompt-context.mjs';
import {
  contextTokens, eventInput, projectRoomInputs, repairRun, roomChatMessage, textMessage,
} from '../context/projection.mjs';
import {
  SYNC_ROOM_HISTORY_CAP_TOKENS, compactResumedTranscript, fitRoomHistory,
  supersededGroupedFactChars,
} from '../context/room-history.mjs';

const COLD_SUPERSEDED_FACT_COMPACT_THRESHOLD_CHARS = 24_000;
const LONG_IDLE_COMPACT_MS = 30 * 60_000;

export function buildSystemMessage(base, sectionArgs) {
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

export async function prepareRequest(turn, request, compress) {
  const { job, check, refresh, inbox, runId, inputBudget, engine, isRoomConversation, conversation, model, binding } = turn;
  try {
    await job.checkInstallation();
    check();
    turn.boundary = await refresh();
    check();
    const nextCycleIds = (turn.boundary.current || []).map(event => event.id);
    job.currentCycleEventIds = nextCycleIds;
    const nextCycleKey = [...nextCycleIds].sort().join('|');
    if (nextCycleKey !== turn.currentCycleKey || turn.authorizedView !== turn.boundary.view_revision) {
      job.replyCitations = [];
    }
    if (nextCycleKey !== turn.currentCycleKey) {
      turn.currentCycleKey = nextCycleKey;
      turn.cycleSentMessage = false;
      turn.cycleClosedTask = false;
      turn.cycleDispatchedWork = false;
      job.cycleOpenedSession = false;
      job.cycleEnteredExecution = false;
    }
    turn.authorizedView = turn.boundary.view_revision;
    if (inbox.run(runId).view_revision !== turn.authorizedView) inbox.putRun({ id: runId, view_revision: turn.authorizedView });
    const inputs = collectRequestInputs(turn);
    const { original, currentIds, history, callByModelId, sameRun, seen, currentUserName } = inputs;
    const { requestTools, system, tail } = buildRequestTail(turn, inputs);
    const promptTranscript = selectPromptTranscript(turn, inputs, system, tail);
    const prompt = turn.boundary.publicRoom
      ? await fitRoomHistory(job, compress, system, promptTranscript, tail, inputBudget, turn.boundary, turn.calibrationRatio, currentUserName, callByModelId)
      : await engine.fit(job, compress, system, history, promptTranscript, tail, inputBudget, turn.boundary, turn.calibrationRatio, callByModelId);
    // Freeze & persist any transcript-level compaction (Stages 0..4, including pruned_turn_ledger) at sameRun.length
    // so subsequent turns stay strictly append-only and keep server-side Prompt Cache hot until the next ceiling hit.
    if (isRoomConversation && Array.isArray(job.lastCompactedTranscript)) {
      const runStartCount = inbox.run(runId)?.start_count ?? 1;
      turn.compactPlan = {
        prefixLen: sameRun.length,
        fingerprint: transcriptSliceFingerprint(sameRun, sameRun.length),
        authorizedView: turn.authorizedView,
        prefixMessages: job.lastCompactedTranscript,
        resumeStartCount: Math.max(turn.resumeCompactCheckedForStart, runStartCount),
        persisted: false,
      };
      job.lastCompactedTranscript = null;
    }
    turn.lastRawEstimate = contextTokens(prompt, 1);
    turn.lastPruneMeta = job.lastPruneMeta || null;
    check();
    const sharedPrefix = isRoomConversation ? prompt.filter(message => message.public_event_id && !message.fork_public_event) : [];
    const cachePoint = sharedPrefix.at(-1);
    const previousCacheId = inbox.conversation(conversation.id)?.room_cache_through_message_id ??
      original.findLast(message => message.roomCacheThroughMessageId)?.roomCacheThroughMessageId;
    turn.roomCache = cachePoint ? { current: cachePoint.content[0].text, throughMessageId: cachePoint.public_event_id,
      previous: sharedPrefix.find(message => message.public_event_id === previousCacheId)?.content[0].text } : undefined;
    const promptOriginIds = prompt.flatMap(message => message.origin_event_ids || []);
    const seenCurrentIds = [...currentIds].filter(id => seen.has(id));
    turn.modelEventIds = [...new Set([...promptOriginIds, ...seenCurrentIds].filter(id => currentIds.has(id)))];
    turn.appendAtFetch = tail.filter(message => prompt.includes(message));
    const hasReceipt = turn.boundary.current.some(event => event?.type === 'call.receipt' || event?.type === 'work.tool');
    job.onModelStep?.({
      toolCount: job.toolCallCount || 0,
      lastTool: job.lastToolName || null,
      hasReceipt,
    });
    engine.emit('engine.request', { bot_id: conversation.bot_id, conversation_id: conversation.id, run_id: runId, model: model.id,
      thinking_level: binding.model.thinking_level, tool_count: requestTools.length, event_ids: turn.modelEventIds,
      ...(turn.lastPruneMeta ? { prune_meta: turn.lastPruneMeta } : {}) });
    return { context: { ...request.context, messages: prompt, tools: requestTools } };
  } catch (error) { turn.failure = error; throw error; }
}

function isTranscriptReadRevoked(job, call) {
  if (!call || !['read', 'inspect_visual', 'find'].includes(call.tool) || typeof job?.canReadReference !== 'function') return false;
  // Failed read/find calls (such as 404 object_not_found for an invalid #sequence ref) returned no content;
  // never overwrite their real diagnostic error with a misleading "revoked" notice.
  // Check outer call.state first so a successful read of an unrelated failed operation record still gets revocation-checked.
  if (call.state === 'failed' || call.state === 'unknown') return false;
  if (
    !Array.isArray(call.resolved_refs)
    && call.result?.result_ref?.kind === 'call'
    && (call.result?.state === 'failed' || call.result?.status === 404 || call.result?.code === 'object_not_found')
  ) {
    return false;
  }
  const refs = [];
  if (Array.isArray(call.resolved_refs)) {
    for (const r of call.resolved_refs) {
      if (r && typeof r === 'object' && r.kind && r.kind !== 'conversation') refs.push(r);
    }
    if (!refs.length && call.local_call_rehydrated === true) return false;
  } else if (call.local_call_rehydrated === true) {
    return false;
  } else {
    let hasCanonical = false;
    const res = call.result;
    const origRef = call.args?.ref;
    if (res && typeof res === 'object') {
      if (res.execution_ref && res.execution_ref.kind !== 'conversation') { refs.push(res.execution_ref); hasCanonical = true; }
      if (res.ref && typeof res.ref === 'object' && res.ref.kind !== 'conversation') {
        if (res.ref.kind === 'workspace' && res.ref.id && (res.path || call.args?.path)) {
          refs.push({ kind: 'workspace_file', workspace_id: res.ref.id, path: String(res.path || call.args.path).trim() });
        } else if (res.ref.kind === 'user' && res.ref.id === 'user' && (res.path || call.args?.path)) {
          refs.push({ kind: 'user', id: 'user', path: String(res.path || call.args.path).trim() });
        } else {
          refs.push(res.ref);
        }
        hasCanonical = true;
      }
      if (!hasCanonical && origRef?.kind && typeof res.id === 'string' && res.id && origRef.kind !== 'workspace' && origRef.kind !== 'conversation') {
        refs.push({ kind: origRef.kind, id: res.id });
        hasCanonical = true;
      }
      if (Array.isArray(res.targets) && res.targets.length) {
        for (const t of res.targets) {
          const inner = t?.ref || t;
          if (inner && typeof inner === 'object' && inner.kind) refs.push(inner);
        }
        hasCanonical = true;
      }
      if (Array.isArray(res.source_refs)) {
        for (const s of res.source_refs) refs.push(s);
      }
      if (Array.isArray(res.items)) {
        for (const item of res.items) {
          if (item?.ref && typeof item.ref === 'object' && item.ref.kind !== 'conversation') refs.push(item.ref);
          if (Array.isArray(item?.target_refs)) {
            for (const tr of item.target_refs) refs.push(tr);
          }
        }
      }
    }
    if (!hasCanonical && origRef && typeof origRef === 'object') {
      if (origRef.kind === 'workspace' && origRef.id && typeof call.args?.path === 'string' && call.args.path.trim()) {
        refs.push({ kind: 'workspace_file', workspace_id: origRef.id, path: call.args.path.trim() });
      } else if (origRef.kind === 'user' && origRef.id === 'user' && typeof call.args?.path === 'string' && call.args.path.trim()) {
        refs.push({ kind: 'user', id: 'user', path: call.args.path.trim() });
      } else if (origRef.kind && origRef.id && origRef.kind !== 'conversation') {
        refs.push(origRef);
      }
    }
    if (!hasCanonical && Array.isArray(call.args?.targets)) {
      for (const t of call.args.targets) {
        const inner = t?.ref || t;
        if (inner && typeof inner === 'object' && inner.kind) refs.push(inner);
      }
    }
  }
  for (const ref of refs) {
    try {
      if (!job.canReadReference(ref)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function collectRequestInputs(turn) {
  const { inbox, runId, job, conversation, engine, refreshToolProgress } = turn;
  const rawTranscript = inbox.transcript(runId);
  const original = rawTranscript.filter(message =>
    message.view_revision == null || job.canRetainAuthorizationView(message.view_revision, turn.authorizedView));
  const currentIds = new Set(turn.boundary.current.map(event => event.id));
  const priorInputs = original.filter(message => message.origin_event_ids?.length).flatMap(message => message.origin_event_ids);
  const originalIds = new Set([...currentIds, ...priorInputs]);
  const asHistory = turn.boundary.publicRoom ? [] : turn.boundary.history.filter(event => !originalIds.has(event.id));
  const history = asHistory.map(event => ({ ...textMessage(eventInput(event, false), Date.parse(event.time || event.createdAt) || 0),
    public_event_id: event.id }));
  const isPublicEvent = event => turn.boundary.publicRoom && event?.type === 'message' && event.space?.id === conversation.space.id;
  const localMessages = original.filter(message =>
    !(turn.boundary.publicRoom && !message.fork_public_event && !message.room_input_pointer &&
      message.origin_event_ids?.every(id => isPublicEvent(inbox.event(id)))));
  const runCalls = inbox.calls(runId);
  const callByModelId = new Map(runCalls.map(call => [call.model_call_id, call]));
  const repairedRun = repairRun(localMessages, runCalls);
  // Live revocation sweep on retained toolResult messages (even when view_revision did not change!):
  const sameRun = repairedRun.map(msg => {
    if (msg?.role !== 'toolResult' || !msg.toolCallId) return msg;
    const matchedCall = callByModelId.get(msg.toolCallId);
    if (!isTranscriptReadRevoked(job, matchedCall)) return msg;
    return {
      ...msg,
      content: [{ type: 'text', text: JSON.stringify({ result_access: 'revoked', note: '此资源读权已撤回，原内容不再提供。' }) }],
    };
  });
  const seen = new Set(sameRun.flatMap(message => message.origin_event_ids || []));
  const sentForkPublicIds = new Set(sameRun.filter(message => message.fork_public_event).map(message => message.public_event_id));
  const sameRunToolCallIds = new Set(sameRun.filter(message => message.role === 'toolResult').map(message => message.toolCallId));
  const sentOwnCallIds = new Set(runCalls
    .filter(call => call.tool === 'send' && sameRunToolCallIds.has(call.model_call_id))
    .map(call => call.id));
  const currentUserName = userDisplayName(engine.platform.dataRoot);
  const forkPublicTail = turn.boundary.publicRoom
    ? turn.boundary.publicRoom.tailMessages
        .filter(({ event, callId }) => !sentForkPublicIds.has(event.id) && (!callId || !sentOwnCallIds.has(callId)))
        .map(({ event }) => ({
          ...roomChatMessage(event, currentUserName),
          public_event_id: event.id,
          ...(Number.isSafeInteger(event.sequence) ? { public_event_sequence: event.sequence } : {}),
          fork_public_event: true,
          view_revision: turn.authorizedView,
        }))
    : [];
  const unseenActiveRoomEvents = turn.boundary.publicRoom
    ? turn.boundary.current.filter(event => isPublicEvent(event) && !seen.has(event.id))
    : [];
  const roomInputs = unseenActiveRoomEvents.length
    ? projectRoomInputs({
        events: unseenActiveRoomEvents, roomId: conversation.space.id, userName: currentUserName,
        store: engine.platform.store, boundary: turn.boundary, viewRevision: turn.authorizedView,
        platform: engine.platform,
        actor: conversation.bot_id ? { kind: 'bot', id: conversation.bot_id } : null,
        conversation,
      })
    : [];
  const callResultIds = new Set();
  for (const msg of turn.boundary.facts) {
    const text = msg.content?.[0]?.text;
    if (typeof text === 'string' && text.startsWith('{"type":"call_result"')) {
      try { const parsed = JSON.parse(text); if (parsed.call_id) callResultIds.add(parsed.call_id); } catch {}
    }
  }
  const freshEvents = turn.boundary.current.filter(event => !seen.has(event.id) && !isPublicEvent(event));
  refreshToolProgress({ current: turn.boundary.current, seen, freshEvents, sameRun, callByModelId });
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
      view_revision: turn.authorizedView,
    };
  });
  return { original, currentIds, history, callByModelId, sameRun, seen, currentUserName, forkPublicTail, roomInputs, fresh };
}

function buildRequestTail(turn, { sameRun, currentUserName, forkPublicTail, roomInputs, fresh }) {
  const { engine, job, isRoomConversation, isDeepDiscuss, isPiSession, isEggBot, isPiToolsExhausted, tools, systemBase, binding, conversation } = turn;
  const { newFacts, duty, currentFolderBundle } = collectPromptContext(engine.platform, job, {
    boundaryFacts: turn.boundary.facts, authorizedView: turn.authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, isEggBot,
  });
  const unsentReminder = turn.pendingUnsentCheckMessage;
  turn.pendingUnsentCheckMessage = null;
  const pendingSearchEvidence = turn.pendingNativeSearchEvidence;
  turn.pendingNativeSearchEvidence = null;
  const searchEvidenceFacts = Array.isArray(pendingSearchEvidence) && pendingSearchEvidence.length
    ? [{
        ...textMessage({
          type: 'native_search_evidence',
          items: pendingSearchEvidence,
          note: '上一步随聊天请求执行原生搜索观测到的执行状态与结构化来源。仅 structured_citations 属于协议结构化引用；text_urls 为正文未核实链接；若无结构化来源、搜索未完成或返回工具错误，请如实说明或直接派发工作引擎进一步核查。',
        }),
        runtime_fact: true,
        view_revision: turn.authorizedView,
      }]
    : [];
  const savedContinuation = turn.inbox?.run?.(turn.runId)?.continuation_state || null;
  const hasContinuationInPrefix = Boolean(
    sameRun.some(m => m?.content?.[0]?.text?.includes('"context_continuation_state"')) ||
    turn.compactPlan?.prefixMessages?.some(m => m?.content?.[0]?.text?.includes('"context_continuation_state"')),
  );
  const continuationFacts = savedContinuation && !hasContinuationInPrefix
    ? [{
        ...textMessage(savedContinuation),
        runtime_fact: true,
        view_revision: turn.authorizedView,
      }]
    : [];
  const requestTools = resolveDynamicRequestTools(engine, job, turn.model, tools, { isPiSession });
  const tail = [
    ...continuationFacts,
    ...searchEvidenceFacts,
    ...newFacts,
    ...forkPublicTail,
    ...roomInputs,
    ...fresh,
    ...(unsentReminder ? [unsentReminder] : []),
  ];
  const roomIdForScope = conversation.space?.kind === 'room' ? conversation.space.id : null;
  const roomRecForScope = roomIdForScope ? engine.platform.store?.get?.('rooms', roomIdForScope) : null;
  const roomWsForScope = roomIdForScope ? (engine.platform.roomWorkspaces?.(roomIdForScope) || null) : null;
  const roomAttention = roomRecForScope?.room_lifecycle === 'focus'
    ? (engine.platform.attentionSurface?.projectRoomAttention?.(roomRecForScope) || null)
    : null;
  const roomScope = roomRecForScope ? {
    roomId: roomRecForScope.id,
    roomName: roomRecForScope.name || '',
    roomLifecycle: roomRecForScope.room_lifecycle || 'project',
    promoteSuggested: Boolean(roomAttention?.promote_suggested),
    workspaceNames: (roomWsForScope?.attachedWorkspaces || []).map(w => w?.name).filter(Boolean),
    workspacePaths: (roomWsForScope?.attachedWorkspaces || []).map(w => w?.path).filter(Boolean),
  } : null;
  const system = buildSystemMessage(
    { ...systemBase, toolsAdded: requestTools.map(toToolDeclaration) },
    { isRoomConversation, isDeepDiscuss, binding, duty, botId: conversation.bot_id, folderBundle: currentFolderBundle, roomScope },
  );
  return { requestTools, system, tail };
}

function selectPromptTranscript(turn, { sameRun, callByModelId }, _system, tail) {
  const { isRoomConversation, inbox, conversation, runId } = turn;
  let promptTranscript = sameRun;
  if (isRoomConversation && sameRun.length) {
    const lastModelCallAt = inbox.conversation(conversation.id)?.last_model_call_at ?? 0;
    const isLongIdle = !lastModelCallAt || (Date.now() - lastModelCallAt) >= LONG_IDLE_COMPACT_MS;
    const planValid = Boolean(
      turn.compactPlan &&
      turn.compactPlan.authorizedView === turn.authorizedView &&
      sameRun.length >= turn.compactPlan.prefixLen &&
      transcriptSliceFingerprint(sameRun, turn.compactPlan.prefixLen) === turn.compactPlan.fingerprint,
    );
    if (turn.compactPlan && !planValid) {
      turn.compactPlan = null;
    }
    const currentEffectiveTranscript = planValid
      ? [...turn.compactPlan.prefixMessages, ...sameRun.slice(turn.compactPlan.prefixLen)]
      : sameRun;
    const runStartCount = inbox.run(runId)?.start_count ?? 1;
    const needsResumeCompact = runStartCount > 1 && turn.resumeCompactCheckedForStart < runStartCount;
    const activeSuffix = planValid ? sameRun.slice(turn.compactPlan.prefixLen) : sameRun;
    const needsBloatCompact = !needsResumeCompact && supersededGroupedFactChars(activeSuffix, tail) >= COLD_SUPERSEDED_FACT_COMPACT_THRESHOLD_CHARS;
    // Only proactively rewrite the transcript prefix when the provider KV Cache is already cold (long idle).
    // During hot wakeups (seconds later), keep the prefix strictly append-only until fitRoomHistory hits the cap.
    if (isLongIdle && (needsResumeCompact || needsBloatCompact)) {
      if (needsResumeCompact) turn.resumeCompactCheckedForStart = runStartCount;
      const compacted = compactResumedTranscript(currentEffectiveTranscript, tail, { callByModelId, keepRecentReads: 3 });
      const changed = compacted.removedFacts > 0 || compacted.foldedReads > 0;
      if (changed) {
        turn.compactPlan = {
          prefixLen: sameRun.length,
          fingerprint: transcriptSliceFingerprint(sameRun, sameRun.length),
          authorizedView: turn.authorizedView,
          prefixMessages: compacted.messages,
          resumeStartCount: Math.max(turn.resumeCompactCheckedForStart, runStartCount),
          persisted: false,
        };
      }
    } else if (needsResumeCompact) {
      turn.resumeCompactCheckedForStart = runStartCount;
    }
    if (turn.compactPlan && turn.compactPlan.authorizedView === turn.authorizedView && sameRun.length >= turn.compactPlan.prefixLen &&
        transcriptSliceFingerprint(sameRun, turn.compactPlan.prefixLen) === turn.compactPlan.fingerprint) {
      promptTranscript = [...turn.compactPlan.prefixMessages, ...sameRun.slice(turn.compactPlan.prefixLen)];
    } else if (turn.boundary.publicRoom?.end != null) {
      // Fallback dedup if compactPlan was invalidated after a prior public_prefix_end rollover:
      // strip fork_public_event items already covered by World A so they never duplicate.
      const prefixEnd = turn.boundary.publicRoom.end;
      const sequenceOf = turn.boundary.publicRoom.sequenceOf;
      promptTranscript = sameRun.filter(msg => {
        if (!msg?.fork_public_event) return true;
        const seq = Number.isSafeInteger(msg.public_event_sequence)
          ? msg.public_event_sequence
          : (sequenceOf?.(msg.public_event_id) ?? null);
        return !(Number.isSafeInteger(seq) && seq <= prefixEnd);
      });
    }
  }
  return promptTranscript;
}

export function recordInjection(turn) {
  const { inbox, runId } = turn;
  inbox.store.transaction(() => {
    if (turn.boundary.publicRoom) {
      const patch = {};
      if (!turn.boundary.publicRoom.locked || turn.boundary.publicRoom.prefixAdvanced) {
        patch.public_prefix_end = turn.boundary.publicRoom.end;
        patch.public_prefix_summary = turn.boundary.publicRoom.usedSummary ?? null;
      } else if (turn.boundary.publicRoom.usedSummary &&
          turn.boundary.publicRoom.usedSummary.through !== turn.boundary.publicRoom.summary?.through) {
        patch.public_prefix_summary = turn.boundary.publicRoom.usedSummary;
      }
      if (Object.keys(patch).length) inbox.putRun({ id: runId, ...patch });
      const usedSummary = turn.boundary.publicRoom.usedSummary ?? null;
      const conv = inbox.conversation(turn.conversation.id);
      const prevThrough = conv?.last_public_prefix_summary?.through ?? null;
      const nextThrough = usedSummary?.through ?? null;
      if (!Object.hasOwn(conv || {}, 'last_public_prefix_summary') || prevThrough !== nextThrough) {
        inbox.putConversation({
          id: turn.conversation.id,
          last_public_prefix_summary: usedSummary,
          last_public_prefix_at: Date.now(),
        });
      }
    }
    for (const message of turn.appendAtFetch) inbox.append(runId, message);
    if (turn.compactPlan && !turn.compactPlan.persisted) {
      inbox.putCompactedPrefix(runId, {
        prefixLen: turn.compactPlan.prefixLen,
        fingerprint: turn.compactPlan.fingerprint,
        authorizedView: turn.compactPlan.authorizedView,
        resumeStartCount: turn.compactPlan.resumeStartCount,
        messages: turn.compactPlan.prefixMessages,
      });
      turn.compactPlan.persisted = true;
    }
    inbox.recordInjection(runId, turn.modelEventIds);
  });
  turn.appendAtFetch = [];
}
