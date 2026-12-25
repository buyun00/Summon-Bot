import { keyOf, reject } from './contract.mjs';
import { callRecords, errorResult, mayAdvanceReceipt } from './calls.mjs';
import { operationRecords } from '../services/exec-runner.mjs';
import { sessionRecords, terminal, settledStop, compactPendingInput, extractSessionError } from './execution-records.mjs';

function unconfirmedPiSubmission(call) {
  if (call.status === 'submitted') return !call.result_ref;
  if (call.status !== 'unknown') return false;
  return call.result?.code === 'pi_submission_unconfirmed' ||
    call.result_ref?.id === keyOf('call', call.id, keyOf('submission', call.id, 'unknown'));
}

export function bindSubmission(executions, callId, session, context) {
  if (!session || session.engine === 'pi') {
    executions.calls.bind(callId, { status: 'submitted', pi_writer_pid: process.pid });
    return;
  }
  executions.store.transaction(() => {
    executions.calls.reserveExternal(callId);
    const priority = (session.source_kind === 'autonomous' || session.source_kind === 'mandate' || session.experiment_id) ? 'autonomous' : 'foreground';
    const resource = executions.resources.acquire('external', executions.platform.resourceSource(context, session), {
      id: callId,
      call_id: callId,
      session_id: session.id,
      priority,
      purpose: session.experiment_id ? 'autonomous_experiment' : (session.source_kind === 'mandate' ? 'mandate_execution' : 'execution'),
      goal_id: session.task_id || null,
      mandate_id: session.mandate_id || null,
      experiment_id: session.experiment_id || null,
      engine_id: session.work_engine?.id || session.engine || null,
    });
    executions.calls.bind(callId, { lease_id: resource.id });
  });
}

export function pendingPiSubmissions(executions) {
  return executions.store.db.prepare(`SELECT data FROM records INDEXED BY platform_unfinished_calls WHERE kind='platform-calls'
    AND json_extract(data,'$.status') IN ('prepared','submitted','unknown') AND json_extract(data,'$.tool') IN ('open_session','send_input')
    ORDER BY created_at,rowid`).all().flatMap(row => {
    const call = JSON.parse(row.data);
    if (!call.target || !unconfirmedPiSubmission(call) || !['open_session', 'send_input'].includes(call.tool)) return [];
    const target = executions.record(call.target);
    if (!target) return [];
    if (call.target.kind === 'session' && target.engine === 'pi' && target.execution_actor?.id) {
      return [{ call_id: call.id, writer_pid: call.pi_writer_pid, bot_id: target.execution_actor.id, session_id: target.id, conversation_id: target.conversation_id || target.id }];
    }
    if (call.target.kind === 'conversation' && target.bot_id) {
      return [{ call_id: call.id, writer_pid: call.pi_writer_pid, bot_id: target.bot_id, conversation_id: target.id }];
    }
    return [];
  });
}

export function reconcilePiSubmission(executions, submission, outcome, facts) {
  return executions.store.transaction(() => {
    const call = executions.calls.get(submission.call_id);
    if (!unconfirmedPiSubmission(call)) return true;
    if (outcome === 'unknown') {
      if (!call.result_ref) executions.calls.bind(call.id, { status: 'unknown', result: { status: 'unknown', code: 'pi_submission_unconfirmed' }, result_ref: { kind: 'call', id: call.id } });
      return false;
    }
    const session = submission.session_id && executions.record(call.target);
    if (outcome === 'not_submitted') {
      const receipt = { status: outcome, position: keyOf('pi', call.id, outcome), safe_to_disconnect: true };
      if (session?.latest_call_id === call.id) executions.saveFacts(session.id, call.id, receipt);
      executions.calls.recordReceipt(call.id, receipt, call.target);
    } else {
      if (call.status === 'unknown') executions.calls.bind(call.id, { status: 'submitted', result_ref: null });
      executions.applyResponse(session, call.id, { status: 'submitted', ...facts });
    }
    return true;
  });
}

export function applyResponse(executions, session, callId, result) {
  if (typeof result?.status !== 'string') throw new Error('Execution runner did not return a status');
  const facts = result;
  executions.store.transaction(() => {
    const call = executions.calls.get(callId);
    if (call.result_ref?.kind === 'event') return;
    if (session) executions.saveFacts(session.id, callId, facts);
    if (facts.status === 'unknown' && call.status === 'submitted') {
      executions.calls.recordReceipt(callId, { ...facts, position: keyOf('submission', callId, 'unknown') }, call.target);
      if (call.lease_id && facts.safe_to_disconnect === true) executions.resources.finish(call.lease_id, { outcome: 'unknown' });
      return;
    }
    if (terminal.has(facts.status)) {
      executions.calls.bind(callId, { safe_to_disconnect: facts.safe_to_disconnect });
      executions.calls.finish(callId, facts.status, facts);
      if (call.lease_id) executions.resources.finish(call.lease_id, { outcome: facts.status });
    } else {
      executions.calls.bind(callId, { result: facts, result_ref: { kind: 'call', id: callId } });
    }
  });
  return facts;
}

export function failedSubmission(executions, session, callId, error) {
  executions.store.transaction(() => {
    const call = executions.calls.get(callId);
    if (call.result_ref?.kind === 'event' && terminal.has(call.status)) return;
    const known = call.status === 'prepared' || error.beforeSubmit === true || error.definiteFailure === true;
    const status = known ? 'failed' : 'unknown';
    const current = session && call.target && executions.record(call.target);
    if (current?.latest_call_id === callId && call.result_ref?.kind !== 'event') {
      executions.saveFacts(session.id, callId, { status, safe_to_disconnect: known, code: error?.code, error: error?.message });
    }
    if (known) {
      executions.calls.bind(callId, { status: 'prepared', ...(call.result_ref?.kind !== 'event' && { submission_outcome: 'not_submitted' }) });
      executions.calls.fail(callId, error);
      if (current?.group_work && current.engine !== 'pi' && !executions.store.get(operationRecords, callId)) {
        executions.platform.roomWork.publish(current.id, callId, ['status', 'not_submitted'], { phase: 'execution', status: 'not_submitted', code: error.code, text: error.message?.slice(0, 2000) });
      }
    } else if (call.status === 'submitted') {
      executions.calls.recordReceipt(callId, { status: 'unknown', position: keyOf('submission', callId, 'unknown'), output: errorResult(error) }, call.target);
    }
    if (call.lease_id && known) executions.resources.finish(call.lease_id, { outcome: status });
  });
}

export function saveFacts(executions, sessionId, callId, facts) {
  const session = executions.record({ kind: 'session', id: sessionId });
  if (!session) return;
  if (Number.isSafeInteger(facts.input_revision) && facts.input_revision < session.input_revision) return session;
  const status = facts.session_status || facts.status;
  const ended = settledStop(status, session.engine === 'pi' || facts.safe_to_disconnect === true);
  const stop_status = ended ? 'stopped' : status === 'unknown' && session.control.stop_status === 'pending' ? 'unknown' : session.control.stop_status;
  const control = session.control.state === 'paused' ? { ...session.control, stop_status } : session.control;
  const call = callId ? executions.store.get(callRecords, callId) : null;
  const pendingInput = facts.pending_input !== undefined ? compactPendingInput(facts.pending_input) : (ended ? [] : session.pending_input || []);
  const nextError = extractSessionError(facts, status);
  const clearError = ['completed', 'running', 'submitted', 'idle'].includes(status) && !nextError;
  const isLiveInputReceipt = Boolean(facts.input_status && !ended && session.latest_call_id && callId && callId !== session.latest_call_id);
  const updated = executions.store.save(sessionRecords, {
    id: sessionId, status, control,
    submitted_by: isLiveInputReceipt
      ? (session.submitted_by ?? call?.submitted_by ?? null)
      : (call?.submitted_by ?? session.submitted_by ?? null),
    native: facts.native ? { ...session.native, ...facts.native } : session.native,
    pending_input: pendingInput,
    can_steer: facts.can_steer ?? (ended ? false : session.can_steer ?? false),
    ...(facts.steer_mode ? { steer_mode: facts.steer_mode } : {}),
    can_continue: facts.can_continue ?? session.can_continue ?? false,
    ...(facts.waiting_reason !== undefined ? { waiting_reason: facts.waiting_reason } : (ended || status === 'running' ? { waiting_reason: null } : {})),
    ...(Array.isArray(facts.recent_progress) && facts.recent_progress.length ? { recent_progress: facts.recent_progress } : {}),
    ...(Number.isSafeInteger(facts.delivered_goal_revision) ? { delivered_goal_revision: facts.delivered_goal_revision } : {}),
    ...(facts.feedback_delivery_status ? { feedback_delivery_status: facts.feedback_delivery_status } : {}),
    ...(ended ? { live_progress: null } : {}),
    ...(nextError ? { last_error: nextError } : clearError ? { last_error: null } : {}),
    safe_to_disconnect: facts.safe_to_disconnect,
    ...(session.authority_revoked && ended ? { revocation_stop: 'stopped' } : {}),
    updated_at: new Date().toISOString(),
    input_revision: facts.input_revision ?? session.input_revision,
    latest_call_id: isLiveInputReceipt ? session.latest_call_id : (callId || session.latest_call_id || null),
  });
  if (session.engine === 'pi' && status !== session.status && ['completed', 'failed', 'stopped'].includes(status)) {
    const errText = nextError?.message || (typeof facts.error === 'string' && facts.error ? facts.error : undefined);
    try {
      executions.platform.tasks?.onSessionStateChange?.(sessionId, status, {
        engine_id: 'pi',
        ...(errText ? { error: errText } : {}),
      });
    } catch {}
  }
  if (control.stop_status !== session.control.stop_status) executions.projectStop({ kind: 'session', id: sessionId }, control);
  if (ended && !updated.can_continue) executions.cleanupSessionResources(sessionId);
  return updated;
}

export function forceStopStaleRoomSessions(executions, roomId, sessionIds = null) {
  if (!roomId) return 0;
  const filterSet = Array.isArray(sessionIds) ? new Set(sessionIds) : null;
  const nowIso = new Date().toISOString();
  let count = 0;
  for (const s of executions.liveSessions()) {
    if (filterSet && !filterSet.has(s.id)) continue;
    const inRoom = s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId);
    if (!inRoom) continue;
    if (terminal.has(s.status)) continue;
    executions.store.save(sessionRecords, {
      id: s.id,
      status: 'stopped',
      live_progress: null,
      pending_input: [],
      waiting_reason: null,
      can_steer: false,
      safe_to_disconnect: true,
      control: { ...(s.control || {}), stop_status: 'stopped' },
      updated_at: nowIso,
    });
    if (s.latest_call_id) {
      const c = executions.store.get(callRecords, s.latest_call_id);
      if (c && !terminal.has(c.status)) {
        executions.calls.settleSilently(c.id, 'stopped', { status: 'stopped', safe_to_disconnect: true });
        if (c.lease_id) executions.resources.finish(c.lease_id, { outcome: 'stopped' });
      }
    }
    executions.cleanupSessionResources(s.id);
    if (s.engine === 'pi') {
      try { executions.platform.tasks?.onSessionStateChange?.(s.id, 'stopped', { engine_id: 'pi' }); } catch {}
    }
    count++;
  }
  if (count) {
    executions.platform.emit('execution', { room_id: roomId });
    executions.platform.emit('room', { id: roomId });
  }
  return count;
}

export function receipt(executions, sessionId, callId, facts) {
  return executions.store.transaction(() => {
    const call = executions.calls.get(callId);
    const target = call.target;
    const source = sessionId ? { kind: 'session', id: sessionId } : target;
    if (!executions.sameOperationTarget(source, target, Boolean(facts.native?.run_id))) {
      reject('call_target_conflict', 'Execution result belongs to another call target', 409);
    }
    const eventId = keyOf('call', callId, facts.position ?? facts.id);
    const existing = executions.store.get('platform-events', eventId);
    if (existing) return existing;
    if (call.result_ref?.id === eventId) return executions.calls.synthesizeReceiptEvent(call, eventId);
    if (call.status === 'not_submitted' || call.status === 'stopped') {
      return executions.calls.saveReceiptEvent(call, facts, target, facts.position ?? facts.id);
    }
    // stop_epoch & goal_revision fences + WorkCase structured turn receipt persistence
    const currentSession = target?.kind === 'session' ? executions.record(target) : null;
    const sessionRoomId = currentSession?.origin_room?.id || (currentSession?.space?.kind === 'room' ? currentSession.space.id : null);
    if (currentSession && terminal.has(facts.status)) {
      try { executions.platform.cognitionStore?.recordEngineTurnReceipt?.(currentSession, callId, facts); } catch {}
      try { executions.platform.cognitionResolver?.revokeSessionQueryTokens?.(currentSession.id); } catch {}
    }
    const effectiveEpoch = Number.isSafeInteger(call.stop_epoch) ? call.stop_epoch : currentSession?.stop_epoch;
    if (currentSession && sessionRoomId && Number.isSafeInteger(effectiveEpoch)) {
      const roomEpoch = executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0;
      if (effectiveEpoch < roomEpoch) {
        if (!terminal.has(currentSession.status) && currentSession.latest_call_id === callId) {
          executions.saveFacts(currentSession.id, callId, { status: 'stopped', session_status: 'stopped', safe_to_disconnect: true, live_progress: null, pending_input: [] });
        }
        const staleFacts = { ...facts, status: 'stopped', stale_stop_epoch: true, safe_to_disconnect: true };
        const event = executions.calls.saveReceiptEvent(call, staleFacts, target, facts.position ?? facts.id);
        executions.calls.settleSilently(callId, 'stopped', { ...event.result, event: { kind: 'event', id: event.id } });
        if (call.lease_id) executions.resources.finish(call.lease_id, { outcome: 'stopped' });
        return event;
      }
    }
    // Late-receipt mandate revocation/pause fence (Section 5.3 / P3): revoked or paused mandate receipts cannot continue or deliver!
    if (currentSession?.mandate_id && executions.platform.cognitionStore?.getMandate) {
      const liveMandate = executions.platform.cognitionStore.getMandate(currentSession.mandate_id);
      const mandateExpired = liveMandate?.valid_until && Date.parse(liveMandate.valid_until) <= Date.now();
      const versionMismatch = currentSession.mandate_version != null
        && liveMandate
        && Number(liveMandate.version) !== Number(currentSession.mandate_version);
      const mandateInvalid = !liveMandate || liveMandate.status !== 'active' || mandateExpired || versionMismatch;
      if (mandateInvalid) {
        if (!terminal.has(currentSession.status) && currentSession.latest_call_id === callId) {
          executions.saveFacts(currentSession.id, callId, { status: 'stopped', session_status: 'stopped', safe_to_disconnect: true, live_progress: null, pending_input: [] });
        }
        const staleFacts = { ...facts, status: 'stopped', stale_mandate: true, safe_to_disconnect: true };
        const event = executions.calls.saveReceiptEvent(call, staleFacts, target, facts.position ?? facts.id);
        executions.calls.settleSilently(callId, 'stopped', { ...event.result, event: { kind: 'event', id: event.id } });
        if (call.lease_id) executions.resources.finish(call.lease_id, { outcome: 'stopped' });
        if (currentSession.experiment_id) {
          try { executions.platform.attentionScheduler?.onExperimentSessionSettled?.(currentSession, staleFacts); } catch {}
        }
        return event;
      }
    }
    if (sessionRoomId && ['completed', 'failed', 'needs_input', 'awaiting_input'].includes(facts.status)) {
      try {
        executions.platform.attentionSurface?.recordRoomEvidence?.(sessionRoomId, {
          kind: 'engine_receipt',
          evidenceId: eventId,
          energy: 0.85,
        });
      } catch {}
    }
    const effectiveGoalRev = Number.isSafeInteger(call.goal_revision) ? call.goal_revision : currentSession?.goal_revision;
    const liveTaskForFence = currentSession?.task_id ? executions.platform.tasks?.get?.(currentSession.task_id) : null;
    const goalChanged = currentSession && liveTaskForFence && Number.isSafeInteger(effectiveGoalRev) && (liveTaskForFence.goal_revision || 1) > effectiveGoalRev
      ? { from: effectiveGoalRev, to: liveTaskForFence.goal_revision }
      : null;
    // #19: Distinct delivery status — NEVER mark failed/unknown/not_submitted as 'delivered'!
    const feedback_delivery_status = facts.status === 'stopped' || facts.status === 'cancelled'
      ? 'stopped'
      : ['needs_input', 'awaiting_input'].includes(facts.status)
        ? 'waiting'
        : facts.status === 'completed'
          ? 'delivered'
          : (facts.status === 'failed' || facts.status === 'not_submitted')
            ? 'failed'
            : facts.status === 'unknown'
              ? 'unknown'
              : null;
    const advances = mayAdvanceReceipt(call, facts.status);
    let deliveryVersion = null;
    // #19: Only register delivery versions AFTER mayAdvanceReceipt, when status==='completed', not stale goalChanged, and REAL artifacts/files exist!
    // Register EACH independent artifact under its own canonical key (workspace_id + normalized relative path or file id)
    // so A/cover.png vs B/cover.png or cover.png vs final.mp4 NEVER overwrite or hide each other!
    if (advances && !goalChanged && currentSession && facts.status === 'completed' && sessionRoomId && executions.platform.cognitionStore?.registerDeliveryResult) {
      const artifactList = Array.isArray(facts.artifacts) && facts.artifacts.length
        ? facts.artifacts
        : (Array.isArray(facts.files) && facts.files.length ? facts.files : []);
      if (artifactList.length > 0) {
        const wsRootNorm = typeof currentSession.workspace?.path === 'string' && currentSession.workspace.path.trim()
          ? currentSession.workspace.path.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
          : '';
        const wsId = currentSession.workspace_ref?.id || currentSession.workspace?.id || '';
        const toDeliverableKey = (art, idx) => {
          const explicitKey = typeof art === 'object' && art
            ? (art.deliverable_id || art.artifact_key || '')
            : '';
          if (explicitKey) {
            return String(explicitKey).trim().toLowerCase().replace(/[^a-z0-9._:/\u4e00-\u9fff-]+/g, '_').slice(0, 96);
          }
          const rawPath = typeof art === 'string'
            ? art
            : (art?.path || art?.name || '');
          const artWsId = (typeof art === 'object' && art?.workspace_id) ? String(art.workspace_id).trim() : wsId;
          const artFileId = (typeof art === 'object' && art?.id) ? String(art.id).trim() : '';
          let normPath = String(rawPath || '').trim().replace(/\\/g, '/');
          if (wsRootNorm && normPath.toLowerCase().startsWith(`${wsRootNorm}/`)) {
            normPath = normPath.slice(wsRootNorm.length + 1);
          }
          normPath = normPath.replace(/^\/+/, '');
          if (normPath) {
            const scoped = artWsId ? `${artWsId}:${normPath}` : normPath;
            const cleaned = scoped.toLowerCase().replace(/[^a-z0-9._:/\u4e00-\u9fff-]+/g, '_');
            return cleaned.length <= 96
              ? cleaned
              : `${cleaned.slice(0, 32)}..${cleaned.slice(-60)}`;
          }
          if (artFileId) return `file_${artFileId.slice(0, 48)}`;
          return `s_${String(currentSession.id || callId).slice(0, 12)}_${idx}`;
        };
        const existingRoomDeliveries = (executions.store.list('delivery-results') || [])
          .filter(r => r && r.room_id === sessionRoomId);
        const seenKeys = new Set();
        const summaryText = typeof facts.summary === 'string'
          ? facts.summary.slice(0, 320)
          : (typeof facts.output === 'string' ? facts.output.slice(0, 320) : '');
        for (let idx = 0; idx < artifactList.length; idx++) {
          const art = artifactList[idx];
          if (!art) continue;
          try {
            const deliverableKey = toDeliverableKey(art, idx);
            if (seenKeys.has(deliverableKey)) continue;
            seenKeys.add(deliverableKey);
            const resultId = currentSession.task_id
              ? `task_artifact:${currentSession.task_id}:${deliverableKey}`
              : `session:${currentSession.id}:${deliverableKey}`;
            const existingForId = existingRoomDeliveries.filter(r => r.result_id === resultId);
            const nextRev = existingForId.reduce((max, r) => Math.max(max, Number(r.result_revision) || 0), 0) + 1;
            const artLabel = typeof art === 'string'
              ? art.replace(/\\/g, '/').split('/').pop()
              : (art.name || (art.path ? String(art.path).replace(/\\/g, '/').split('/').pop() : ''));
            const titleText = artLabel
              ? `${liveTaskForFence?.title || currentSession.work_summary || '产物'} · ${artLabel}`
              : (currentSession.work_summary || liveTaskForFence?.title || `${currentSession.work_engine?.id || currentSession.engine} 产物`);
            const reg = executions.platform.cognitionStore.registerDeliveryResult({
              room_id: sessionRoomId,
              task_id: currentSession.task_id || null,
              result_id: resultId,
              result_revision: nextRev,
              title: titleText,
              summary: summaryText,
              source_call_id: callId,
              source_session_id: currentSession.id,
              goal_revision: effectiveGoalRev || 1,
              artifacts: [art],
            });
            if (reg) {
              existingRoomDeliveries.push(reg);
              if (!deliveryVersion) deliveryVersion = { result_id: resultId, revision: nextRev };
              try {
                executions.platform.tensionSupervisor?.onArtifactVersionRegistered?.({
                  roomId: sessionRoomId,
                  taskId: currentSession.task_id || null,
                  goalRevision: effectiveGoalRev || 1,
                  resultId,
                  resultRevision: nextRev,
                  sessionId: currentSession.id,
                  callId,
                  title: titleText,
                  summary: summaryText,
                });
              } catch {}
            }
          } catch {}
        }
      }
    }
    // Attach live room parallelism snapshot on heavy terminal receipts so Room Lead sees idle teammates immediately!
    let roomParallelDelta = null;
    if (advances && sessionRoomId && currentSession && currentSession.engine !== 'exec' && terminal.has(facts.status)) {
      try {
        const roomRec = executions.store.get('rooms', sessionRoomId);
        const liveInRoom = (executions.liveSessions?.() || []).filter(s =>
          s.id !== currentSession.id && !s.authority_revoked && s.control?.state === 'active'
          && ['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input'].includes(s.status)
          && (s.origin_room?.id === sessionRoomId || (s.space?.kind === 'room' && s.space.id === sessionRoomId)),
        );
        const busyIds = new Set(liveInRoom.map(s => s.execution_actor?.id || s.owner?.id).filter(Boolean));
        const idle = (roomRec?.members || [])
          .filter(id => id && id !== 'user' && !busyIds.has(id))
          .map(id => {
            const b = executions.store.get('platform-bots', id);
            return (b && b.enabled !== false && !b.archivedAt) ? (b.name || id) : null;
          })
          .filter(Boolean);
        const locks = liveInRoom.filter(s => s.exclusive_resource).map(s => ({ resource: s.exclusive_resource, session_id: s.id.slice(0, 8) }));
        roomParallelDelta = {
          remaining_live_sessions: liveInRoom.length,
          idle_members: idle,
          ...(locks.length ? { exclusive_resources: locks } : {}),
        };
      } catch {}
    }
    const effectiveFacts = {
      ...facts,
      ...(goalChanged ? { goal_revision_changed: goalChanged } : {}),
      ...(feedback_delivery_status ? { feedback_delivery_status } : {}),
      ...(deliveryVersion ? { delivery_version: deliveryVersion } : {}),
      ...(roomParallelDelta ? { room_parallel_delta: roomParallelDelta } : {}),
    };
    const session = advances && target?.kind === 'session' ? executions.saveFacts(target.id, callId, effectiveFacts) : null;
    const event = executions.calls.recordReceipt(callId, effectiveFacts, target);
    try { executions.platform.cognitionStore?.indexReceiptEvent?.(event); } catch {}
    if (!advances) return event;
    if (session?.origin_room) executions.platform.deliveries.noteRoomActivity(session.origin_room.id, 'tool_progress');
    if (session && terminal.has(facts.status) && facts.status !== 'unknown' && session.origin_room && session.owner?.kind === 'bot') {
      const ownerBot = executions.platform.store.get('platform-bots', session.owner.id);
      const roomRec = executions.platform.store.get('rooms', session.origin_room.id);
      const canReachOrigin = executions.platform.canDeliverToOriginRoom(session.owner, session.origin_room);
      if (!canReachOrigin) {
        executions.platform.deliverResultToHost?.({
          reason: !roomRec ? 'origin_room_deleted' : (roomRec.archivedAt ? 'origin_room_archived' : (!ownerBot?.enabled || ownerBot.archivedAt ? 'owner_bot_paused' : 'origin_room_unavailable')),
          session, callId, status: facts.status, receipt: { kind: 'event', id: event.id },
        });
      }
    }
    if (call.lease_id && (terminal.has(facts.status) || ['needs_input', 'awaiting_input'].includes(facts.status))) {
      executions.resources.finish(call.lease_id, { outcome: facts.status });
    }
    if (currentSession?.experiment_id && terminal.has(facts.status)) {
      try { executions.platform.attentionScheduler?.onExperimentSessionSettled?.(currentSession, effectiveFacts); } catch {}
    }
    return event;
  });
}
