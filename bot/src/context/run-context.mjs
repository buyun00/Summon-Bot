import { workGroup } from '../../../capabilities/platform/session-work.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { eventOrder, recordKey, runtimeRecords as R, sameRef, terminalCallStates, botRef, sessionRef, liveSessionStatuses } from '../storage/runtime-records.mjs';
import { buildRoomMembers, textMessage } from './projection.mjs';
import { roomWorkFacts } from './room-work-facts.mjs';

const sortedIds = values => [...new Set(values || [])].sort();

const scopeGrants = access => [sortedIds(access?.model_ids), sortedIds(access?.workspace_ids)];

export function canRetainAuthorizationView(previous, current) {
  if (previous === current) return true;
  // Added rooms or resources keep earlier receipts usable. Removed access still
  // invalidates context produced under the broader authorization.
  try {
    const before = JSON.parse(previous);
    const after = JSON.parse(current);
    if (!Array.isArray(before) || !Array.isArray(after) || !sameRef(before[0], after[0])) return false;
    const earlierDetails = before.slice(4);
    const currentDetails = after.slice(4);
    const grants = [[before[1], after[1]], [before[2], after[2]],
      [before[3][0], after[3][0]], [before[3][1], after[3][1]]];
    const retained = grants.every(([earlier, authorized]) => {
      const allowed = new Set(authorized.map(value => recordKey(value)));
      return earlier.every(value => allowed.has(recordKey(value)));
    });
    return retained && recordKey(...earlierDetails) === recordKey(...currentDetails);
  } catch { return false; }
}

const protectedEvents = new Set(['work.tool']);

export const protectedEvent = event => protectedEvents.has(event.type);

const roomEvent = message => ({
  id: message.id, kind: 'event', type: 'message', space: { kind: 'room', id: message.roomId },
  sequence: message.sequence, time: message.createdAt,
  author: message.author || (message.senderId === 'user' ? { kind: 'user', id: 'user' } :
    message.senderId === 'system' ? { kind: 'platform', id: 'platform' } : botRef(message.senderId)),
  ...(message.senderName ? { sender_name: message.senderName } : {}),
  text: message.content,
  ...(message.details ? { details: message.details } : {}),
  ...(message.internalOnly ? { internal_only: true } : {}),
  attachments: message.attachments, references: message.references, mentions: message.mentions, reply_to: message.replyTo,
  ...(message.forSessionId ? { for_session_id: message.forSessionId } : {}),
  ...(message.originMessageId ? { origin_message_id: message.originMessageId } : {}),
  ...(message.taskId ? { task_id: message.taskId } : {}),
  ...(message.roomKickoff ? { room_kickoff: true } : {}),
  ...(message.handoffSourceRoomId ? { handoff_source_room_id: message.handoffSourceRoomId } : {}),
  ...(message.prompt ? { prompt: message.prompt } : {}),
  ...(message.promptResponse ? { prompt_response: message.promptResponse } : {}),
  ...(message.promptAnswer ? { prompt_answer: message.promptAnswer } : {}),
  ...(message.card ? { card: message.card } : {}),
  ...(message.delegatedBy ? { delegated_by: message.delegatedBy } : {}),
});

const wRoomOf = work => work?.origin_room || (work?.space?.kind === 'room' ? work.space : null);

function formatDispatchedInput(rawInput, maxLen = 400) {
  if (rawInput == null) return null;
  let text = '';
  if (typeof rawInput === 'string') {
    text = rawInput;
  } else if (typeof rawInput === 'object') {
    if (typeof rawInput.text === 'string' && rawInput.text.trim()) text = rawInput.text;
    else if (typeof rawInput.prompt === 'string' && rawInput.prompt.trim()) text = rawInput.prompt;
    else if (typeof rawInput.shell === 'string' && rawInput.shell.trim()) text = `shell: ${rawInput.shell}`;
    else if (typeof rawInput.script === 'string' && rawInput.script.trim()) text = `script: ${rawInput.script}`;
    else {
      try { text = JSON.stringify(rawInput); } catch { text = ''; }
    }
  } else {
    text = String(rawInput);
  }
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function authorizationView(runtime, context, conversation, inbox, run) {
  const view = runtime.platform.executionView(context);
  const access = runtime.platform.accessFor(context.actor);
  const rooms = view.session ? [view.session.space].filter(space => space.kind === 'room') :
    runtime.platform.room.rooms(context.actor.id).map(room => room.ref).sort((left, right) => left.id.localeCompare(right.id));
  const scope = [conversation.space, rooms, view.resources ?? [], scopeGrants(access)];
  const projectRoom = runtime.platform.projectRoom(view);
  const roomWs = projectRoom ? runtime.platform.roomWorkspaces?.(projectRoom.id) : null;
  if (roomWs?.all?.length) {
    scope.push({
      project_room: projectRoom.id,
      workspaces: roomWs.all.map(item => ({ id: item.id, path: item.path, write: item.write, role: item.role })),
    });
  }
  const observation = conversation.kind === 'room' && conversation.space.kind === 'room' &&
    runtime.platform.deliveries.roomObservation(context.actor.id, conversation.space.id);
  if (observation) scope.push({ room_observation: observation.generation });
  if (view.revoked_return_waits?.length) scope.push(view.revoked_return_waits);
  const canReadPiInput = event => !view.session || runtime.canReadPiInput(event, view.session);
  const events = sortedIds([...run.pending_event_ids, ...run.injected_event_ids]).map(id => inbox.event(id)).filter(Boolean);
  const revokedInputs = events.filter(event => event.type === 'pi.input' && !canReadPiInput(event)).map(event => event.id);
  if (revokedInputs.length) scope.push({ revoked_inputs: revokedInputs });
  const revokedEvents = events.filter(event => protectedEvent(event) && !view.canReadEvent(event)).map(event => event.id);
  if (revokedEvents.length) scope.push({ revoked_events: revokedEvents });
  return { ...view, canReadPiInput, view_revision: recordKey(...scope) };
}

export function canReadPiInput(runtime, event, session) {
  const author = { actor: event.author, project_room: session.project_room };
  const target = sessionRef(session.id);
  if (!runtime.platform.executions.permission(target, session, author, 'input') ||
      !runtime.platform.canUseResources(author.actor, session.resource_refs, author)) return false;
  if (!event.initiating_principal || sameRef(event.initiating_principal, event.author)) return true;
  const initiating = { actor: event.initiating_principal, project_room: session.project_room };
  return runtime.platform.canUseResources(initiating.actor, session.resource_refs, initiating);
}

function collectAuthorizedEvents({ runtime, inbox, conversation, runId, view, run }) {
  const current = [];
  const ordered = run.pending_event_ids.map(id => inbox.event(id)).filter(Boolean).sort(eventOrder);
  for (const event of ordered) {
    const { id } = event;
    if (run.processed_event_ids.includes(id) && !inbox.list(R.route, 'event_id', id).some(route => route.run_id === runId && route.state === 'pending')) continue;
    const routes = inbox.list(R.route, 'event_id', id).filter(route => route.run_id === runId && route.state === 'pending');
    if (!routes.some(route => runtime.routeReady(inbox, route))) continue;
    const authorized = event.type === 'pi.input' ? view.canReadPiInput(event) : view.canReadEvent(event);
    if (authorized) current.push(event);
    else if (routes.some(route => route.wait_id)) current.push({ id: event.id, type: event.type, call_id: event.call_id, status: event.status,
      result_position: event.result_position, time: event.time, result_access: 'revoked', author: event.author });
    else if (event.type === 'pi.input') {
      inbox.store.transaction(() => {
        for (const route of routes) inbox.store.putRecord(R.route, { ...route, state: 'access_revoked' });
        const input = inbox.store.getRecord(R.input, event.call_id);
        if (input && !terminalCallStates.has(input.status)) runtime.stageInput(inbox, conversation, input, 'failed',
          { text: 'The submitter no longer has access to the Session resources' });
      });
    } else runtime.discard(inbox, routes, 'access_revoked');
  }
  return current;
}

function appendRoomOrigins(runtime, conversation, context, facts) {
  const roomRecord = conversation.kind === 'room' && conversation.space.kind === 'room'
    ? runtime.platform.store.get('rooms', conversation.space.id)
    : null;
  if (roomRecord) {
    if (Array.isArray(roomRecord.members) && roomRecord.members.length) {
      const userName = userDisplayName(runtime.platform.dataRoot);
      facts.push(textMessage({
        type: 'room_members',
        room: roomRecord.id,
        members: buildRoomMembers(roomRecord, userName, runtime.platform.store),
      }));
    }
    const rw = runtime.platform.roomWorkspaces?.(roomRecord.id) || { roomWorkspace: null, attachedWorkspaces: [] };
    if (rw.roomWorkspace || rw.attachedWorkspaces.length) {
      facts.push(textMessage({
        type: 'room_workspaces',
        room: conversation.space,
        ...(rw.roomWorkspace ? {
          room_workspace: {
            kind: 'workspace',
            id: rw.roomWorkspace.id,
            name: rw.roomWorkspace.name,
            path: rw.roomWorkspace.path,
            write: true,
          },
        } : {}),
        attached_workspaces: rw.attachedWorkspaces.map(w => ({
          kind: 'workspace',
          id: w.id,
          name: w.name,
          path: w.path,
          write: w.write !== false,
        })),
        note: '每个群自带群默认工作区（docs/、refs/、artifacts/）用于存放 Summon 协作文档、参考资料、截图与临时产出；附属项目工作区仅放干净的项目源码与工程资产。两者同时挂载并向 Pi 与所有工作引擎开放；open_session 不传 workspace 时，有附属工作区默认 cwd 为主附属工作区，否则为群默认工作区。',
      }));
    }
  }
  if (roomRecord?.origin_room?.id) {
    const originRoomRecord = runtime.platform.store.get('rooms', roomRecord.origin_room.id);
    facts.push(textMessage({
      type: 'room_origin',
      room: conversation.space,
      origin_room: {
        kind: 'room',
        id: roomRecord.origin_room.id,
        ...(originRoomRecord?.name ? { name: originRoomRecord.name } : {}),
        readable: runtime.platform.canReadRoomHistory(context.actor, roomRecord.origin_room),
      },
    }));
  }
  return roomRecord;
}

function appendWorkContext({ runtime, job, inbox, conversation, view, context, facts, roomRecord }) {
  const activeRoomId = conversation.kind === 'room' && conversation.space?.kind === 'room'
    ? conversation.space.id
    : (view.session?.origin_room?.id || null);
  const originRoomId = roomRecord?.origin_room?.id
    || (activeRoomId ? runtime.platform.store.get('rooms', activeRoomId)?.origin_room?.id : null)
    || null;
  const selfClones = runtime.collectSelfClones(inbox, conversation, activeRoomId, originRoomId);
  if (selfClones.length) {
    facts.push(textMessage({
      type: 'self_clones',
      note: '你（同一 Bot 本体）在其他群的分身状态与近期结论；同体内部数据可直接 summon_read({ref:{kind:"conversation",id}}) 查看完整对话、思考与回执，或用 send_input 内部联动，切勿在群聊里 @自己。',
      clones: selfClones,
    }));
  }
  facts.push(...roomWorkFacts(runtime.platform, {
    conversation, actor: context.actor, room: roomRecord, taskRoomId: activeRoomId,
    canReadReference: ref => job.canReadReference(ref),
    boundModel: job.binding?.model || null,
  }));
}

function readPublicWindow({ runtime, job, inbox, conversation, runId, context, run, current }) {
  let history = [];
  let publicRoom;
  let observation;
  const observing = conversation.kind === 'room' && conversation.space.kind === 'room' &&
    runtime.platform.deliveries.roomObservation(context.actor.id, conversation.space.id);
  if (observing) {
    observation = { from: observing.through, generation: observing.generation };
  }
  if (conversation.kind === 'room' && conversation.space.kind === 'room' && !conversation.session_id) {
    const roomId = conversation.space.id;
    const locked = run.public_prefix_end !== undefined && run.public_prefix_end !== null;
    const currentRoomSeqs = current
      .filter(event => event.type === 'message' && event.space?.id === roomId && Number.isSafeInteger(event.sequence))
      .map(event => event.sequence);
    const latestEnd = Math.max(runtime.platform.room.observationEnd(roomId, context.actor.id), ...currentRoomSeqs);
    const HOT_CACHE_WINDOW_MS = 25 * 60_000;
    let prefixEnd, prefixSummary, tailMessages = [];
    if (!locked) {
      const snapshot = runtime.platform.room.publicHistory(roomId, context.actor.id, latestEnd);
      const conv = inbox.conversation(conversation.id);
      const isHotCache = Boolean(conv?.last_model_call_at && (Date.now() - conv.last_model_call_at) < HOT_CACHE_WINDOW_MS);
      const hasStickySummary = Boolean(isHotCache && Object.hasOwn(conv || {}, 'last_public_prefix_summary'));
      const sticky = hasStickySummary ? conv.last_public_prefix_summary : undefined;
      const stickySeq = sticky ? (sticky.sequence ?? null) : 0;
      const dbSeq = snapshot.summary?.sequence ?? 0;
      // Preserve hot cross-run KV cache prefix when another Bot advanced the DB summary recently:
      // keep the prior summary anchor so [system, staticPrefix, prefix, suffix] stays byte-stable
      // and strictly append-only until cold (>=25m) or until compaction adopts the newer DB summary.
      const canReuseSticky = hasStickySummary
        && Number.isSafeInteger(stickySeq)
        && stickySeq >= 0
        && stickySeq <= latestEnd
        && stickySeq < dbSeq
        && (sticky === null || (sticky && typeof sticky.summary === 'string'));
      if (canReuseSticky) {
        prefixSummary = sticky;
        prefixEnd = latestEnd;
        history = runtime.platform.room.publicMessagesRange(roomId, context.actor.id, stickySeq, latestEnd).messages.map(roomEvent);
      } else {
        history = snapshot.messages.map(roomEvent);
        prefixSummary = snapshot.summary;
        prefixEnd = snapshot.end;
      }
    } else {
      prefixEnd = run.public_prefix_end;
      prefixSummary = run.public_prefix_summary ?? null;
      history = runtime.platform.room.publicMessagesRange(roomId, context.actor.id, prefixSummary?.sequence ?? 0, prefixEnd)
        .messages.map(roomEvent);
      if (latestEnd > prefixEnd) {
        tailMessages = runtime.platform.room.publicMessagesRange(roomId, context.actor.id, prefixEnd, latestEnd).messages
          .map(message => ({ event: roomEvent(message), callId: message.callId ?? null }));
      }
    }
    publicRoom = {
      room_id: roomId,
      summary: prefixSummary,
      end: prefixEnd,
      latestEnd,
      locked,
      prefixAdvanced: false,
      tailMessages,
      sequenceOf: eventId => {
        if (!eventId) return null;
        const row = runtime.platform.room.messageRow?.get(eventId);
        return Number.isSafeInteger(row?.sequence) ? row.sequence : null;
      },
      adoptStoredSummary: currentSummary => {
        const storedSummary = runtime.platform.store.get('room-public-history', roomId);
        if (!storedSummary || !Number.isSafeInteger(storedSummary.sequence)) return null;
        const curSeq = currentSummary?.sequence ?? 0;
        if (storedSummary.sequence <= curSeq || storedSummary.sequence > publicRoom.end) return null;
        const nextHistory = runtime.platform.room.publicMessagesRange(roomId, context.actor.id, storedSummary.sequence, publicRoom.end)
          .messages.map(roomEvent);
        publicRoom.onSummaryUpdated?.(storedSummary);
        return { history: nextHistory, summary: storedSummary };
      },
      advancePrefix: (nextEnd, currentSummary) => {
        const targetEnd = Math.min(latestEnd, Math.max(publicRoom.end, Number(nextEnd) || 0));
        if (targetEnd <= publicRoom.end) return null;
        const storedSummary = runtime.platform.store.get('room-public-history', roomId);
        let nextSummary = currentSummary ?? publicRoom.summary ?? null;
        if (storedSummary && Number.isSafeInteger(storedSummary.sequence) &&
            storedSummary.sequence <= targetEnd && storedSummary.sequence > (nextSummary?.sequence ?? 0)) {
          nextSummary = storedSummary;
        }
        const nextHistory = runtime.platform.room.publicMessagesRange(roomId, context.actor.id, nextSummary?.sequence ?? 0, targetEnd)
          .messages.map(roomEvent);
        publicRoom.end = targetEnd;
        publicRoom.summary = nextSummary;
        publicRoom.prefixAdvanced = true;
        return { history: nextHistory, summary: nextSummary, end: targetEnd };
      },
      save: (previous, through, summary) => runtime.platform.room.savePublicSummary(roomId, context.actor, previous, through, summary),
      onSummaryUpdated: nextSummary => {
        if ((locked || publicRoom.prefixAdvanced) && nextSummary) inbox.putRun({ id: runId, public_prefix_summary: nextSummary });
      },
    };
    job.seenRoomSequence = Math.max(job.seenRoomSequence ?? 0, latestEnd);
    inbox.putRun({ id: runId, history_read_through: tailMessages.at(-1)?.event.id ?? history.at(-1)?.id ?? prefixSummary?.through ?? null });
  }
  return { history, publicRoom, observation };
}

function appendSessionFacts({ runtime, inbox, conversation, runId, view, context, history, facts }) {
  if (view.session && (view.resources?.length || view.session.mounted_workspaces?.length)) {
    facts.push(textMessage({
      type: 'session_resources',
      references: view.resources ?? [],
      ...(view.session.workspace_ref ? { workspace: view.session.workspace_ref, cwd: view.session.workspace?.path, project_room: view.session.project_room } : {}),
      ...(view.session.room_workspace ? { room_workspace: view.session.room_workspace } : {}),
      ...(Array.isArray(view.session.attached_workspaces) && view.session.attached_workspaces.length ? { attached_workspaces: view.session.attached_workspaces } : {}),
      ...(Array.isArray(view.session.mounted_workspaces) && view.session.mounted_workspaces.length ? { mounted_workspaces: view.session.mounted_workspaces } : {}),
    }));
  }
  if (conversation.session_id) {
    history = runtime.sessionHistory(inbox, conversation, runId, view);
    const sources = runtime.platform.roomWork.readSources(runtime.platform.context(context));
    if (sources.length) facts.push(textMessage({ type: 'room_material_sources', sources }));
    const openChildren = runtime.platform.executions.openChildren(conversation.session_id);
    if (openChildren.length) {
      facts.push(textMessage({ type: 'open_children', sessions: openChildren.map(child => ({
        session_id: child.id, engine: child.engine, status: child.status, work_summary: child.work_summary,
        latest_call_id: child.latest_call_id })) }));
    }
  }
  const otherCalls = conversation.kind === 'room' ? inbox.list(R.conversation, 'space.id', conversation.space.id)
    .filter(other => other.id !== conversation.id && other.kind === 'room' && sameRef(other.space, conversation.space))
    .flatMap(other => runtime.platform.calls.unfinishedFor(other.id, context.actor)) : [];
  const unfinished = [...view.unfinished_calls, ...otherCalls];
  if (unfinished.length) facts.push(textMessage({ type: 'prior_call_facts', calls: unfinished }));
  return history;
}

function appendReceiptFact({ runtime, inbox, conversation, runId, context, facts, relevantGroups, event, observation }) {
  const target = observation.target;
  const session = target?.kind === 'session' && runtime.platform.executions.record(target);
  if (session && (session.owner_conversation_id === conversation.id || session.owner?.id === context.actor.id || session.execution_actor?.id === context.actor.id)) {
    relevantGroups.add(workGroup(session));
  }
  // The event names an immutable receipt position. A newer receipt may already exist on the call.
  const result = event.result ?? observation.result;
  const alreadyReadTerminal = inbox.calls(runId).some(call =>
    call.tool === 'read' && call.state === 'completed' &&
    call.result?.output_call_id === event.call_id && call.result?.in_progress === false &&
    Boolean(call.result?.output || call.result?.error));
  const effectiveResult = alreadyReadTerminal
    ? {
        already_read_in_run: true,
        status: event.status,
        note: '本 Run 此前 summon_read(session) 已获取该调用的完整终态输出，不再重复粘贴。',
        ...(result?.delivery_version ? { delivery_version: result.delivery_version } : {}),
        ...(result?.room_parallel_delta ? { room_parallel_delta: result.room_parallel_delta } : {}),
      }
    : result;
  const content = JSON.stringify(effectiveResult ?? null);
  const isRoomMainReceipt = !conversation.session_id && conversation.kind === 'room' && event.status === 'completed';
  const localCallRecord = inbox.store.getRecord(R.call, event.call_id)
    || (session?.id && session.id !== event.call_id ? inbox.store.getRecord(R.call, session.id) : null);
  const dispatchedInput = formatDispatchedInput(localCallRecord?.args?.input);
  let piHygieneHint = null;
  if (session?.engine === 'pi' && !conversation.session_id) {
    const piOwnerId = session.execution_actor?.id || session.bot_id || context.actor.id;
    const piConv = runtime.inboxes?.get?.(piOwnerId)?.conversation?.(session.conversation_id || session.id) || null;
    const piPeakInput = Math.max(piConv?.peak_input_tokens ?? 0, piConv?.last_input_tokens ?? 0);
    const piRev = session.input_revision ?? 0;
    if (piPeakInput >= 120_000 || piRev >= 4) {
      const reasons = [];
      if (piPeakInput >= 120_000) reasons.push(`单次调用上下文峰值已达 ${Math.round(piPeakInput / 1000)}K tokens（>= 120K）`);
      if (piRev >= 4) reasons.push(`已连续跨轮续跑第 ${piRev} 轮`);
      piHygieneHint = `轻量 Pi 会话卫生提醒：${reasons.join('，')}。建议本阶段直接收口；如需进入下一阶段任务，请新开干净 Pi 会话或升级至外部工作引擎（codex/agy），避免在单条超长 Pi 会话上继续堆叠上下文。`;
    }
  }
  facts.push(textMessage({ type: 'call_result', call_id: event.call_id, tool: observation.tool, status: event.status, target,
    ...(session ? {
      ...(session.engine ? { engine: session.engine } : {}),
      ...(session.effective_tier ? { effective_tier: session.effective_tier } : {}),
      ...(session.task_id ? { task_id: session.task_id } : {}),
      ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      ...(Array.isArray(session.recent_progress) && session.recent_progress.length ? { steps_taken: session.recent_progress } : {}),
      can_steer: Boolean(session.can_steer),
      can_continue: Boolean(session.can_continue),
    } : {}),
    ...(piHygieneHint ? { pi_hygiene_hint: piHygieneHint } : {}),
    ...(dispatchedInput ? { dispatched_input: dispatchedInput } : {}),
    ...(isRoomMainReceipt ? {
      desk_review_gate: '工位审卷（群里不可见）：对照用户目标与 host_profile 核查「功能是否真的完成、实现方式是否正确、实际运行效果与报错是否过关」——若功能未达标、只是纸面推演、实现走偏或存在真实缺陷，群里保持静默（勿调 send），直接用 send_input/open_session 打回修实；忽略引擎回执里的文件哈希/字节/mtime 或冗余探针自证套话，切勿为查施工痕迹反复直读磁盘或拉同伴对账。准备调 send 前对照群内刚发过的消息严格去重，不复读同伴结论。',
    } : {}),
    input_status: result?.input_status, session_status: result?.session_status,
    result_ref: { kind: 'event', id: event.id }, result_position: event.result_position,
    result: content.length <= 256_000 ? effectiveResult : { preview: content.slice(0, 256_000), characters: content.length, truncated: true } }));
}

function appendOwnedWork({ runtime, inbox, conversation, runId, context, run, publicRoom, facts, relevantGroups, requestIds }) {
  // Isolated pi_session workers track their own exec children via `open_children` and must never receive
  // the parent Bot's room-wide `origin_work_status` dashboard.
  if (conversation.session_id) return;
  const allBotOwned = runtime.platform.executions.botWork ? runtime.platform.executions.botWork(context.actor.id) : runtime.platform.executions.directWork(conversation.id);
  if (relevantGroups.size || requestIds.size || inbox.calls(runId).some(call => call.tool === 'open_session')) {
    const owned = allBotOwned;
    if (requestIds.size && conversation.kind === 'room' && !run.receipt_group) {
      const hasActiveOwned = owned.some(w => sameRef(w.origin_room, conversation.space) && !['completed', 'failed', 'stopped'].includes(w.status));
      if (hasActiveOwned || publicRoom?.summary) {
        const recent = new Map();
        for (const work of owned.slice().reverse()) {
          if (!sameRef(wRoomOf(work), conversation.space) || !work.origin_message_id || recent.has(work.origin_message_id)) continue;
          const question = runtime.platform.store.get('messages', work.origin_message_id);
          if (question?.roomId === conversation.space.id)
            recent.set(question.id, { origin_message_id: question.id, original_question: question.content.slice(0, 160) });
          if (recent.size === 3) break;
        }
        if (recent.size) facts.push(textMessage({ type: 'recent_delegated_questions', questions: [...recent.values()] }));
      }
    }
    for (const work of owned) {
      if (work.owner_run_id === runId || requestIds.has(work.origin_message_id) ||
          (sameRef(wRoomOf(work), conversation.space) && liveSessionStatuses.has(work.status))) {
        relevantGroups.add(workGroup(work));
      }
    }
    const groups = new Map();
    const childSessionsByParent = runtime.platform.executions.childSessionIndex?.() ?? null;
    for (const work of owned) {
      const key = workGroup(work);
      if (!relevantGroups.has(key)) continue;
      if (!groups.has(key)) {
        const question = work.origin_room && work.origin_message_id &&
          runtime.platform.canReadReference({ kind: 'event', id: work.origin_message_id }, context) &&
          runtime.platform.store.get('messages', work.origin_message_id);
        groups.set(key, { type: 'origin_work_status', origin_room: work.origin_room,
          origin_message_id: work.origin_message_id, ...(question && { original_question: question.content.slice(0, 200) }),
          sessions: [] });
      }
      const descendants = runtime.platform.executions.descendantSessions(work.id, childSessionsByParent);
      const isLiveWork = liveSessionStatuses.has(work.status);
      const isFinishedExec = !isLiveWork && work.engine === 'exec';
      const isFinishedNonExec = !isLiveWork && work.engine !== 'exec';
      groups.get(key).sessions.push(isFinishedExec ? {
        session_id: work.id.slice(0, 8),
        engine: 'exec',
        status: work.status,
        ...(work.work_summary ? { work_summary: work.work_summary } : {}),
        _finished_exec: true,
      } : isFinishedNonExec ? {
        session_id: work.id,
        engine: work.engine,
        status: work.status,
        ...(work.work_summary ? { work_summary: work.work_summary } : {}),
        ...(work.can_continue ? { can_continue: true } : {}),
        ...(work.latest_call_id ? { latest_call_id: work.latest_call_id } : {}),
        _finished_non_exec: true,
      } : {
        session_id: work.id, engine: work.engine, work_summary: work.work_summary,
        status: work.status,
        ...(work.live_progress ? { live_progress: work.live_progress } : {}),
        ...(Array.isArray(work.recent_progress) && work.recent_progress.length ? { recent_progress: work.recent_progress.slice(-2) } : {}),
        ...(work.can_steer ? { can_steer: true } : {}),
        steer_mode: work.engine === 'pi' ? 'live' : (work.steer_mode || (work.can_steer ? 'live' : 'none')),
        ...(work.can_continue ? { can_continue: true } : {}),
        latest_call_id: work.latest_call_id,
        ...(descendants.length ? { descendants: descendants.map(child => ({
          session_id: child.id, engine: child.engine, parent_session_id: child.origin_execution?.id ?? null,
          status: child.status,
        })) } : {}),
        ...(work.pending_input?.length ? { pending_requests: work.pending_input } : {}),
      });
    }
    for (const group of groups.values()) {
      const finishedExecs = group.sessions.filter(s => s._finished_exec);
      const keepFinishedExec = new Set(finishedExecs.slice(-3));
      const finishedNonExecs = group.sessions.filter(s => s._finished_non_exec && !s.can_continue);
      const keepFinishedNonExec = new Set(finishedNonExecs.slice(-3));
      group.sessions = group.sessions
        .filter(s => (!s._finished_exec || keepFinishedExec.has(s)) && (!s._finished_non_exec || s.can_continue || keepFinishedNonExec.has(s)))
        .map(({ _finished_exec, _finished_non_exec, ...rest }) => rest);
      facts.push(textMessage(group));
    }
  }
}

function appendContextPressure(job, inbox, conversation, facts) {
  const storedConv = inbox.conversation(conversation.id);
  const lastInputTokens = storedConv?.last_input_tokens ?? 0;
  const contextWindow = job.binding?.model?.context_window ?? 0;
  if (lastInputTokens > 0 && contextWindow > 0 && lastInputTokens / contextWindow >= 0.5) {
    facts.push(textMessage({
      type: 'context_status',
      used_tokens: lastInputTokens,
      context_window: contextWindow,
      usage_ratio: Number((lastInputTokens / contextWindow).toFixed(3)),
    }));
  }
}

export async function contextBoundary(runtime, job) {
  const { inbox, conversation, runId } = job;
  const view = await job.view();
  const context = job.context();
  const run = inbox.run(runId);
  const current = collectAuthorizedEvents({ runtime, inbox, conversation, runId, view, run });
  const facts = [];
  const roomRecord = appendRoomOrigins(runtime, conversation, context, facts);
  appendWorkContext({ runtime, job, inbox, conversation, view, context, facts, roomRecord });
  let { history, publicRoom, observation } = readPublicWindow({ runtime, job, inbox, conversation, runId, context, run, current });
  history = appendSessionFacts({ runtime, inbox, conversation, runId, view, context, history, facts });
  const relevantGroups = new Set();
  const requestIds = new Set();
  for (const event of current) {
    if (event.type === 'message') {
      requestIds.add(event.id);
      if (event.reply_to) requestIds.add(event.reply_to.id ?? event.reply_to);
      if (event.origin_message_id) requestIds.add(event.origin_message_id);
    }
    if (event.type !== 'call.receipt' || !event.call_id || event.result_access === 'revoked') continue;
    const observation = await runtime.readFor(job, { kind: 'call', id: event.call_id });
    if (!observation || observation.result_access === 'revoked') continue;
    appendReceiptFact({ runtime, inbox, conversation, runId, context, facts, relevantGroups, event, observation });
  }
  appendOwnedWork({ runtime, inbox, conversation, runId, context, run, publicRoom, facts, relevantGroups, requestIds });
  appendContextPressure(job, inbox, conversation, facts);
  return { ...view, current, history, facts, observation, publicRoom };
}

export function sessionHistory(inbox, conversation, runId, view) {
  const history_ref = sessionRef(conversation.session_id);
  const history = [];
  for (const past of inbox.runs(conversation.id)) {
    if (past.id === runId || !canRetainAuthorizationView(past.view_revision, view.view_revision) || past.state !== 'completed') continue;
    const inputs = past.processed_event_ids.map(id => inbox.event(id)).filter(event => event?.type === 'pi.input');
    if (inputs.some(event => !view.canReadPiInput(event))) continue;
    history.push(...inputs.map(event => ({ ...event, history_ref })));
    if (past.result?.text) history.push({ id: recordKey(past.id, 'response'), type: 'pi.result', history_ref, run_id: past.id,
      time: past.updated_at, author: botRef(inbox.botId), text: past.result.text });
  }
  return history;
}
