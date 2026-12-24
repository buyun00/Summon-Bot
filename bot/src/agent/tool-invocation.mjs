import { randomUUID } from 'node:crypto';
import { setToolSpillRoot, toolObservation, toolObservationLimitFor } from '../context/projection.mjs';
import { now, runtimeRecords as R } from '../storage/runtime-records.mjs';

const readTools = new Set(['find', 'read', 'inspect_visual']);
export const asError = error => ({ code: error.code || 'operation_failed', message: error.message, status: error.status, details: error.details });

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
    ...(result.id ? { id: result.id } : {}),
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
    ...(result.done_criteria ? { done_criteria: String(result.done_criteria) } : {}),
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
        title: step.title,
        status: step.status,
        ...(step.owner ? { owner: step.owner } : {}),
        ...(step.gate_hint ? { gate_hint: step.gate_hint } : {}),
        ...(typeof step.note === 'string' && step.note && step.status !== 'done' && step.status !== 'skipped'
          ? { note: step.note }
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

function extractReadRefs(args, result) {
  const refs = [];
  const seen = new Set();
  const push = ref => {
    if (!ref || typeof ref !== 'object' || !ref.kind) return;
    if (ref.kind === 'workspace_file' && ref.workspace_id && ref.path) {
      const k = `wf:${ref.workspace_id}:${ref.path}`;
      if (!seen.has(k)) { seen.add(k); refs.push({ kind: 'workspace_file', workspace_id: ref.workspace_id, path: ref.path }); }
      return;
    }
    if (ref.kind === 'user' && ref.id === 'user' && typeof ref.path === 'string' && ref.path.trim()) {
      const cleanPath = ref.path.trim();
      const k = `user:user:${cleanPath}`;
      if (!seen.has(k)) { seen.add(k); refs.push({ kind: 'user', id: 'user', path: cleanPath }); }
      return;
    }
    if (ref.id) {
      const k = `${ref.kind}:${ref.id}`;
      if (!seen.has(k)) { seen.add(k); refs.push({ kind: ref.kind, id: ref.id }); }
    }
  };

  const origRef = args?.ref;
  let canonicalPrimaryPushed = false;
  if (result && typeof result === 'object') {
    if (result.execution_ref) { push(result.execution_ref); canonicalPrimaryPushed = true; }
    if (result.ref && typeof result.ref === 'object') {
      if (result.ref.kind === 'workspace' && result.ref.id && typeof (result.path || args?.path) === 'string' && String(result.path || args.path).trim()) {
        push({ kind: 'workspace_file', workspace_id: result.ref.id, path: String(result.path || args.path).trim() });
      } else if (result.ref.kind === 'user' && result.ref.id === 'user' && typeof (result.path || args?.path) === 'string' && String(result.path || args.path).trim()) {
        push({ kind: 'user', id: 'user', path: String(result.path || args.path).trim() });
      } else {
        push(result.ref);
      }
      canonicalPrimaryPushed = true;
    }
    if (!canonicalPrimaryPushed && origRef?.kind === 'workspace') {
      const wsId = result.workspace?.id || result.workspace_id || origRef.id;
      const wsPath = typeof (result.path || args?.path) === 'string' ? String(result.path || args.path).trim() : '';
      if (wsId && wsPath) {
        push({ kind: 'workspace_file', workspace_id: wsId, path: wsPath });
        canonicalPrimaryPushed = true;
      }
    }
    if (!canonicalPrimaryPushed && origRef?.kind && typeof result.id === 'string' && result.id && origRef.kind !== 'workspace') {
      push({ kind: origRef.kind, id: result.id });
      canonicalPrimaryPushed = true;
    }
    if (Array.isArray(result.targets) && result.targets.length) {
      for (const t of result.targets) push(t?.ref || t);
      canonicalPrimaryPushed = true;
    }
    if (Array.isArray(result.source_refs)) {
      for (const s of result.source_refs) push(s);
    }
    if (Array.isArray(result.visual_notes)) {
      for (const note of result.visual_notes) {
        if (Array.isArray(note?.target_refs)) {
          for (const tr of note.target_refs) push(tr);
        }
      }
    }
    if (Array.isArray(result.items)) {
      for (const item of result.items) {
        if (!item || typeof item !== 'object') continue;
        if (item.ref && typeof item.ref === 'object') push(item.ref);
        else if (item.read_args?.ref && typeof item.read_args.ref === 'object') {
          if (item.read_args.ref.kind === 'workspace' && item.read_args.path) {
            push({ kind: 'workspace_file', workspace_id: item.read_args.ref.id, path: item.read_args.path });
          } else {
            push(item.read_args.ref);
          }
        }
        if (Array.isArray(item.target_refs)) {
          for (const tr of item.target_refs) push(tr);
        }
      }
    }
  }
  if (!canonicalPrimaryPushed && origRef && typeof origRef === 'object') {
    if (origRef.kind === 'workspace' && origRef.id && typeof args.path === 'string' && args.path.trim()) {
      push({ kind: 'workspace_file', workspace_id: origRef.id, path: args.path.trim() });
    } else if (origRef.kind === 'user' && origRef.id === 'user' && typeof args.path === 'string' && args.path.trim()) {
      push({ kind: 'user', id: 'user', path: args.path.trim() });
    } else {
      push(origRef);
    }
  }
  if (!canonicalPrimaryPushed && Array.isArray(args?.targets)) {
    for (const t of args.targets) push(t?.ref || t);
  }
  return refs;
}

function resolveRefAccess(platform, inbox, job, context, ref) {
  if (ref.kind === 'conversation' && ref.id) {
    const cloneConv = inbox.conversation(ref.id);
    if (cloneConv && cloneConv.bot_id === job.conversation.bot_id) {
      if (!cloneConv.space || cloneConv.space.kind !== 'room') return 'original';
      const canParticipate = platform.canParticipateInSpace
        ? platform.canParticipateInSpace(context.actor, cloneConv.space)
        : platform.canReadSpace(context.actor, cloneConv.space, context);
      return canParticipate ? 'original' : 'unavailable';
    }
  }
  if (typeof platform.resolveRead === 'function') {
    return platform.resolveRead(ref, context).access;
  }
  if (typeof platform.canReadReference === 'function') {
    return platform.canReadReference(ref, context) ? 'original' : 'unavailable';
  }
  return 'original';
}

function canRestoreLocalReadCall(platform, inbox, job, context, localCall, currentViewRevision) {
  if (!localCall || localCall.run_id !== job.runId) return false;
  if (localCall.view_revision != null && currentViewRevision != null &&
      typeof job.canRetainAuthorizationView === 'function' &&
      !job.canRetainAuthorizationView(localCall.view_revision, currentViewRevision)) {
    return false;
  }
  const refs = Array.isArray(localCall.resolved_refs) && localCall.resolved_refs.length
    ? localCall.resolved_refs
    : extractReadRefs(localCall.args, localCall.result);
  if (!refs.length) return localCall.tool === 'find' && (!Array.isArray(localCall.result?.items) || localCall.result.items.length === 0);
  for (const ref of refs) {
    const access = resolveRefAccess(platform, inbox, job, context, ref);
    if (access === 'unavailable') return false;
    // Prevent restoring an original-tier result if caller access was downgraded to view-only!
    if (localCall.access_tier === 'original' && access === 'view') return false;
  }
  return true;
}

function recordToolProgress(engine, job, name, args) {
  job.toolCallCount = (job.toolCallCount || 0) + 1;
  job.lastToolName = name;
  job.onToolActivity?.(name, args);
  if (job.conversation?.session_id && engine.platform.executions?.appendProgress) {
    const piStep = name === 'open_session'
      ? `子任务[${args.engine || 'exec'}]: ${args.work_summary || (typeof args.input === 'string' ? args.input : args.input?.shell || args.input?.script || '')}`
      : name === 'read'
        ? `读取[${args.ref?.kind || ''}]: ${args.path || args.ref?.id || ''}`
        : name === 'find'
          ? `检索[${args.kind || ''}]: ${args.query || '列表'}`
          : `${name}`;
    engine.platform.executions.appendProgress(job.conversation.session_id, piStep);
  }
}

function localObservation(engine, job, args, model, context, persisted) {
  const { inbox, runId } = job;
  const { tool: name, id, view_revision: currentViewRevision } = persisted;
  // Intra-Bot direct path: reading any clone/conversation belonging to this same Bot
  // goes straight through this Bot's own local inbox without crossing platform boundaries.
  const selfCloneConv = name === 'read' && args.ref?.kind === 'conversation' && inbox.conversation(args.ref.id);
  if (selfCloneConv && selfCloneConv.bot_id === job.conversation.bot_id && engine.platform.runtime?.inspectCloneInternal) {
    const allowedClone = !selfCloneConv.space || selfCloneConv.space.kind !== 'room' || (
      engine.platform.canParticipateInSpace
        ? engine.platform.canParticipateInSpace(context.actor, selfCloneConv.space)
        : engine.platform.canReadSpace(context.actor, selfCloneConv.space, context)
    );
    if (allowedClone) {
      const directResult = engine.clean(engine.platform.runtime.inspectCloneInternal(inbox, selfCloneConv, args));
      inbox.store.putRecord(R.call, {
        ...persisted,
        resolved_refs: [{ kind: 'conversation', id: selfCloneConv.id }],
        local_call_rehydrated: true,
        state: 'completed',
        result: directResult,
        finished_at: now(),
      });
      return toolObservation(id, directResult, false, toolObservationLimitFor(model?.contextWindow));
    }
  }
  if (name === 'read' && args.ref?.kind === 'call' && typeof args.ref.id === 'string') {
    const localReadCall = findLocalReadCall(inbox, runId, args.ref.id);
    if (localReadCall && canRestoreLocalReadCall(engine.platform, inbox, job, context, localReadCall, currentViewRevision)) {
      const inheritedRefs = Array.isArray(localReadCall.resolved_refs)
        ? localReadCall.resolved_refs
        : extractReadRefs(localReadCall.args, localReadCall.result);
      const directResult = engine.clean({
        kind: 'call',
        id: localReadCall.id,
        tool: localReadCall.tool,
        state: localReadCall.state,
        ...(localReadCall.args ? { args: localReadCall.args } : {}),
        result: localReadCall.result,
      });
      inbox.store.putRecord(R.call, {
        ...persisted,
        resolved_refs: inheritedRefs,
        ...(localReadCall.access_tier ? { access_tier: localReadCall.access_tier } : {}),
        local_call_rehydrated: true,
        state: 'completed',
        result: directResult,
        finished_at: now(),
      });
      return toolObservation(id, directResult, false, toolObservationLimitFor(model?.contextWindow));
    }
  }
}

function trackRoomActivity(engine, job, name, id, result) {
  if (result?.executed === false && result?.status === 'room_activity_changed' && Number.isSafeInteger(result.latest_activity_seq)) {
    job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, result.latest_activity_seq);
  } else if (job.conversation?.kind === 'room' && job.conversation?.space?.kind === 'room' && !job.conversation?.session_id &&
      (name === 'open_session' || name === 'create_bot' || name === 'create_room' || name === 'detach_to_focus' || name === 'promote_focus' || name === 'configure_room' || name === 'send')) {
    job.ownRunActivityCallIds?.add(id);
    const latestAct = engine.platform.currentRoomActivitySeq?.(job.conversation.space.id);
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
}

function modelObservation(id, name, result, model) {
  let modelResult = result;
  if (name === 'send' && result?.message?.id) {
    modelResult = {
      sent: true,
      message_id: result.message.id,
      sequence: result.message.sequence,
      ...(result.prompt_id ? { prompt_id: result.prompt_id } : {}),
      ...(result.deduplicated ? { deduplicated: true, note: result.note } : {}),
      ...(result.handoff_warning ? { handoff_warning: result.handoff_warning } : {}),
    };
  } else if (name === 'open_session' && result?.kind === 'session' && result?.id) {
    modelResult = {
      kind: 'session',
      id: result.id,
      execution_ref: result.execution_ref,
      engine: result.engine,
      status: result.status,
      ...(result.deduplicated ? { deduplicated: true, already_running: true, note: result.note } : {}),
      ...(result.work_summary ? { work_summary: result.work_summary } : {}),
      input_revision: result.input_revision,
      can_steer: result.can_steer,
      ...(result.steer_mode ? { steer_mode: result.steer_mode } : {}),
      can_continue: result.can_continue,
      ...(result.wait_guidance ? { wait_guidance: result.wait_guidance } : {}),
      ...(result.workspace_occupancy_notice ? { workspace_occupancy_notice: result.workspace_occupancy_notice } : {}),
      ...(Array.isArray(result.proposal_notices) && result.proposal_notices.length ? { proposal_notices: result.proposal_notices } : {}),
      ...(result.next_step ? { next_step: result.next_step } : {}),
      ...(result.output !== undefined ? { output: result.output } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
  } else if (name === 'update_task' && result && typeof result === 'object') {
    modelResult = compactUpdateTaskModelResult(result);
  }
  return toolObservation(id, modelResult, false, toolObservationLimitFor(model?.contextWindow));
}

function normalizeReadSignature(args) {
  if (!args || typeof args !== 'object') return '';
  const ref = args.ref && typeof args.ref === 'object'
    ? { kind: args.ref.kind || '', id: args.ref.id || '', ...(args.ref.workspace_id ? { workspace_id: args.ref.workspace_id } : {}), ...(args.ref.path ? { path: args.ref.path } : {}) }
    : (typeof args.ref === 'string' ? args.ref : null);
  return JSON.stringify({
    ref,
    path: args.path ?? null,
    directory: args.directory ?? null,
    revision: args.revision ?? null,
    cursor: args.cursor ?? null,
    limit: args.limit ?? null,
    lines: args.lines ?? null,
    stream: args.stream ?? null,
    offset: args.offset ?? null,
    start_line: args.start_line ?? null,
    end_line: args.end_line ?? null,
  });
}

function readResultVersion(args, result) {
  if (!result || typeof result !== 'object') return null;
  if (result.revision !== undefined && result.revision !== null) return `rev:${result.revision}`;
  if (result.input_revision !== undefined && result.input_revision !== null) return `irev:${result.input_revision}:${result.status || ''}:${result.updated_at || ''}`;
  if (result.sequence !== undefined && result.sequence !== null) return `seq:${result.sequence}:${result.updatedAt || result.updated_at || ''}`;
  if (Array.isArray(result.messages)) {
    const last = result.messages.at(-1);
    return `room:${result.messages.length}:${last?.id || ''}:${last?.sequence ?? ''}`;
  }
  if (result.updatedAt || result.updated_at) return `upd:${result.updatedAt || result.updated_at}`;
  if (result.mtime_ms !== undefined) return `mtime:${result.mtime_ms}:${result.size ?? ''}`;
  if (args?.ref?.kind === 'event' && result.id) return `ev:${result.id}:${result.updatedAt || ''}`;
  return null;
}

function liveReadVersion(platform, args) {
  const ref = args?.ref;
  if (!ref || typeof ref !== 'object' || !ref.kind || !ref.id) return null;
  try {
    if (ref.kind === 'event') {
      const msg = platform.store?.get?.('messages', ref.id);
      if (msg) return `seq:${msg.sequence ?? ''}:${msg.updatedAt || ''}`;
      const ev = platform.store?.get?.('platform-events', ref.id);
      if (ev) return `ev:${ev.id}:${ev.updatedAt || ''}`;
    } else if (ref.kind === 'file') {
      const file = platform.files?.get?.(ref.id);
      if (file) return `rev:${file.revision ?? file.updatedAt ?? ''}`;
    } else if (ref.kind === 'room') {
      const latest = platform.room?.latestMessage?.get?.(ref.id);
      if (latest) return `room_latest:${latest.sequence ?? latest.rowid ?? ''}:${latest.updated_at || ''}`;
    } else if (ref.kind === 'session') {
      const sess = platform.executions?.record?.(ref);
      // Only treat settled/idle sessions as statically cacheable; live running sessions produce growing logs without bumping updated_at.
      if (sess && ['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'not_submitted', 'idle'].includes(sess.status)) {
        return `irev:${sess.input_revision ?? 0}:${sess.status || ''}:${sess.updated_at || ''}`;
      }
      return null;
    }
  } catch {}
  return null;
}

function hasFreshUserOrWakeupInput(job) {
  const ids = Array.isArray(job.currentCycleEventIds) ? job.currentCycleEventIds : [];
  return [...ids].sort().join('|');
}

function checkDuplicateRead(engine, job, args, model, context, persisted) {
  if (persisted.tool !== 'read') return null;
  const sig = normalizeReadSignature(args);
  if (!sig) return null;
  const cache = job.readDedupState || (job.readDedupState = new Map());
  const entry = cache.get(sig);
  if (!entry) return null;
  const cycleKey = hasFreshUserOrWakeupInput(job);
  if (entry.cycleKey !== cycleKey) {
    // New user prompt / wakeup / inbound event arrived — allow fresh read cleanly.
    cache.delete(sig);
    return null;
  }
  // Live re-verification of read permission & tier BEFORE reusing cached read (even if file/task version is unchanged!).
  const refs = extractReadRefs(args, entry.result);
  for (const ref of refs) {
    const liveAccess = resolveRefAccess(engine.platform, job.inbox, job, context, ref);
    if (liveAccess === 'unavailable' || (entry.accessTier === 'original' && liveAccess === 'view')) {
      cache.delete(sig);
      return null;
    }
  }
  const liveVer = liveReadVersion(engine.platform, args);
  // Only reuse a cached read when BOTH stored and live versions are trustworthy (non-null) and identical.
  if (liveVer === null || entry.liveVersion === null || liveVer !== entry.liveVersion) {
    cache.delete(sig);
    return null;
  }
  entry.repeatCount = (entry.repeatCount || 1) + 1;
  entry.lastAt = now();
  const { inbox } = job;
  const reflectionMsg = entry.repeatCount >= 3
    ? `【强反思提醒】你已连续 ${entry.repeatCount} 次用完全相同的参数读取同一未变化对象（版本未变）。请停下来评估是否陷入原地空转——改换其他文件/工具/exec 排查或直接推进下一步。平台不会阻断你，已仍将完整内容返回给你。`
    : '该对象自上次读取以来内容与版本均未变化，已直接返回上次完整结果；请基于现有内容推进下一步。';
  const coalesced = (entry.result && typeof entry.result === 'object' && !Array.isArray(entry.result))
    ? {
        ...entry.result,
        duplicate_read_coalesced: true,
        repeat_count: entry.repeatCount,
        previous_call_id: entry.callId,
        version_unchanged: true,
        duplicate_read_reflection: reflectionMsg,
      }
    : {
        duplicate_read_coalesced: true,
        repeat_count: entry.repeatCount,
        previous_call_id: entry.callId,
        version_unchanged: true,
        duplicate_read_reflection: reflectionMsg,
        value: entry.result,
      };
  inbox.store.putRecord(R.call, { ...persisted, state: 'completed', result: coalesced, finished_at: now() });
  return toolObservation(persisted.id, coalesced, false, toolObservationLimitFor(model?.contextWindow));
}

function recordCompletedRead(engine, job, args, callId, result, model, context, persisted) {
  if (persisted.tool !== 'read') return null;
  const sig = normalizeReadSignature(args);
  if (!sig) return null;
  const cache = job.readDedupState || (job.readDedupState = new Map());
  const cycleKey = hasFreshUserOrWakeupInput(job);
  const resVer = readResultVersion(args, result);
  const liveVer = liveReadVersion(engine.platform, args);
  const primaryRefs = extractReadRefs(args, result);
  const accessTier = primaryRefs.length ? resolveRefAccess(engine.platform, job.inbox, job, context, primaryRefs[0]) : 'original';
  const prev = cache.get(sig);
  if (prev && prev.cycleKey === cycleKey && resVer !== null && prev.resultVersion === resVer) {
    prev.repeatCount = (prev.repeatCount || 1) + 1;
    prev.accessTier = accessTier;
    prev.lastAt = now();
    if (prev.repeatCount >= 3) {
      const reflected = (result && typeof result === 'object' && !Array.isArray(result))
        ? {
            ...result,
            repeat_count: prev.repeatCount,
            version_unchanged: true,
            duplicate_read_reflection: `【强反思提醒】你已连续 ${prev.repeatCount} 次读取到完全未变化的同一对象。请评估是否需要换一种查证手段或直接推进下一步（平台不硬阻断）。`,
          }
        : result;
      return toolObservation(callId, reflected, false, toolObservationLimitFor(model?.contextWindow));
    }
  } else {
    cache.set(sig, {
      callId,
      cycleKey,
      liveVersion: liveVer,
      resultVersion: resVer,
      accessTier,
      repeatCount: 1,
      result,
      lastAt: now(),
    });
    if (cache.size > 48) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) cache.delete(firstKey);
    }
  }
  return null;
}

export async function invokeTool(engine, job, name, modelCallId, args, signal, model) {
  if (engine.platform?.dataRoot) setToolSpillRoot(engine.platform.dataRoot);
  const { inbox, runId } = job;
  job.check();
  signal?.throwIfAborted();
  const context = job.context();
  const currentViewRevision = job.view?.()?.view_revision ?? null;
  const id = randomUUID();
  const storedArgs = slimLocalCallArgs(name, engine.clean(args));
  const original = { id, model_call_id: modelCallId, tool: name, run_id: runId, conversation_id: context.origin.conversation_id,
    submitted_by: context.actor, execution_actor: context.execution_actor, source_event_ids: context.origin.event_ids,
    controls: context.controls, view_revision: currentViewRevision, state: 'prepared', args: storedArgs, prepared_at: now() };
  inbox.store.putRecord(R.call, original);
  try {
    job.inToolCall = true;
    job.check();
    const persisted = { ...original, state: 'submitting' };
    inbox.store.putRecord(R.call, persisted);
    recordToolProgress(engine, job, name, args);
    const local = localObservation(engine, job, args, model, context, persisted);
    if (local) return local;
    const dedupRead = checkDuplicateRead(engine, job, args, model, context, persisted);
    if (dedupRead) return dedupRead;
    const result = engine.clean(await engine.platform.invoke(name, args, {
      ...context,
      call_id: id,
      signal: job.signal,
      ...(name === 'inspect_visual' ? { liveModel: model } : {}),
      ...(name === 'send' ? { replyCitations: job.replyCitations } : {}),
      ...((name === 'web_search' || name === 'find' || name === 'inspect_visual') && job.binding?.model ? { boundModel: job.binding.model } : {}),
    }));
    if (name === 'web_search' && Array.isArray(result?.structured_citations) && result.structured_citations.length) {
      job.replyCitations = [...(job.replyCitations || []), ...result.structured_citations];
    }
    trackRoomActivity(engine, job, name, id, result);
    const returnWaits = !readTools.has(name) && result?.call_id === id
      ? (result.wait_refs ?? []).filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)) : [];
    const storedResult = slimLocalCallResult(name, id, result);
    const completedRefs = readTools.has(name) ? extractReadRefs(args, result) : [];
    const accessTier = completedRefs.length ? resolveRefAccess(engine.platform, inbox, job, context, completedRefs[0]) : undefined;
    inbox.store.transaction(() => {
      inbox.store.putRecord(R.call, {
        ...persisted,
        ...(accessTier ? { access_tier: accessTier } : {}),
        ...(completedRefs.length ? { resolved_refs: completedRefs } : {}),
        state: returnWaits.length ? 'submitted' : 'completed',
        result: storedResult,
        finished_at: now(),
      });
      inbox.attachReturnWaits(context.origin.conversation_id, runId, returnWaits);
    });
    const loopBroken = recordCompletedRead(engine, job, args, id, result, model, context, persisted);
    if (loopBroken) return loopBroken;
    return modelObservation(id, name, result, model);
  } catch (error) {
    const code = error.status && error.status < 500 ? 'failed' : 'unknown';
    const result = { ...engine.clean.error(asError(error)), state: code, result_ref: { kind: 'call', id } };
    inbox.store.putRecord(R.call, { ...original, state: code, result, finished_at: now() });
    return toolObservation(id, result, true, toolObservationLimitFor(model?.contextWindow));
  } finally {
    job.inToolCall = false;
  }
}
