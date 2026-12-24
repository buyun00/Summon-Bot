import { join } from 'node:path';
import { reject } from '../platform/contract.mjs';
import { operationRecords, executionRecords, plain, validText } from './exec-records.mjs';

export async function waitForFirstCodexTurn(turn, signal) {
  if (!signal) return turn;
  signal.throwIfAborted();
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([turn, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function nextTurn(runner, session, call, latest, input, materialized_resources, beforeSubmit) {
  const runningLive = runner.running.get(session.id);
  if (runningLive) {
    const canSteerNow = Boolean(runningLive.launch.keepInput !== false && runningLive.launch.canSteer !== false && runningLive.child?.stdin?.writable);
    reject('execution_busy', 'Wait for the current turn to finish or send kind:"steer" instead', 409, {
      current_status: 'running',
      can_steer: canSteerNow,
      steer_mode: runningLive.launch?.steerMode || latest.steer_mode || 'none',
      can_continue: false,
    });
  }
  if (!latest.resumable || !latest.origin_exec_input || !latest.native_session_id) {
    reject('unsupported', 'This Session cannot be resumed with kind:"next" (one-shot exec or no native session_id)', 409, {
      current_status: latest.status,
      can_steer: false,
      can_continue: false,
    });
  }
  const nextPayload = plain(input) ? { ...input } : { text: String(input || '') };
  delete nextPayload.materialized_resources;
  delete nextPayload.session_resources_dir;
  delete nextPayload.tier;
  const explicitNextModel = typeof nextPayload.model === 'string' && nextPayload.model.trim() ? nextPayload.model.trim() : '';
  const explicitNextEffort = typeof nextPayload.effort === 'string' && nextPayload.effort.trim() ? nextPayload.effort.trim().toLowerCase() : '';
  if (!explicitNextModel && latest.origin_exec_input.model) nextPayload.model = latest.origin_exec_input.model;
  if (!explicitNextEffort && latest.origin_exec_input.effort) nextPayload.effort = latest.origin_exec_input.effort;
  else if (explicitNextEffort) nextPayload.effort = explicitNextEffort;
  const inheritedSandbox = latest.origin_exec_input.payload?.sandbox || session.sandbox || null;
  if (inheritedSandbox) nextPayload.sandbox = inheritedSandbox;
  const nextToken = (typeof nextPayload.cognition_query_token === 'string' && nextPayload.cognition_query_token)
    ? nextPayload.cognition_query_token
    : null;
  delete nextPayload.cognition_query_token;
  if (explicitNextModel || explicitNextEffort) {
    runner.store.save(executionRecords, {
      id: session.id,
      ...(explicitNextModel ? { effective_model: explicitNextModel } : {}),
      ...(explicitNextEffort ? { effective_effort: explicitNextEffort } : {}),
    });
  }
  if (Array.isArray(materialized_resources) && materialized_resources.length) {
    nextPayload.materialized_resources = [...materialized_resources];
  }
  nextPayload.session_resources_dir = join(runner.dataRoot, 'capabilities', 'session-resources', session.id);
  return runner.startRun(session, call, {
    ...latest.origin_exec_input,
    ...(nextToken ? { cognitionQueryToken: nextToken } : {}),
    payload: nextPayload,
  }, beforeSubmit, latest);
}

export function prepareLiveInput(runner, session, latest, kind, input) {
  const text = typeof input === 'string' ? input : (plain(input) && typeof input.text === 'string' ? input.text : String(input ?? ''));
  if (!validText(text, 32_768)) reject('invalid_input', 'Input must contain 1–32768 characters without NUL');

  const live = runner.running.get(session.id);
  if (!live || live.settled || live.nativeOutcome || !live.child?.stdin?.writable) {
    const canContinue = Boolean(latest.resumable && latest.origin_exec_input && latest.native_session_id && ['completed', 'failed', 'stopped'].includes(latest.status));
    const msg = kind === 'reply'
      ? `No active process waiting for a reply (status: ${latest.status}); kind:"reply" is only for answering pending_requests.${canContinue ? ' Use kind:"next" to resume this session.' : ''}`
      : `The process is no longer accepting live ${kind} input (status: ${latest.status}).${canContinue ? ' Use kind:"next" to continue this resumable session.' : ''}`;
    reject('input_closed', msg, 409, {
      current_status: latest.status,
      can_steer: false,
      can_continue: canContinue,
      pending_requests_count: 0,
    });
  }

  if (kind === 'steer' && (live.launch.keepInput === false || live.launch.canSteer === false)) {
    reject('unsupported', 'This execution does not accept live steer input', 409, {
      current_status: latest.status,
      can_steer: false,
      steer_mode: live.launch.steerMode || 'none',
    });
  }
  return { live, text };
}

export function pendingRequest(live, latest, kind, request_id) {
  let targetRequest = null;
  if (kind === 'reply') {
    targetRequest = request_id ? live.pending.find(p => p.id === request_id) : (live.pending.length === 1 ? live.pending[0] : null);
    if (!targetRequest) {
      reject('request_not_found', 'No matching pending_requests prompt to reply to; use kind:"steer" to guide an active session instead.', 409, {
        current_status: latest.status,
        can_steer: live.launch.keepInput !== false && live.launch.canSteer !== false && Boolean(live.child?.stdin?.writable),
        steer_mode: live.launch.steerMode || 'none',
        pending_requests_count: live.pending.length,
      });
    }
  }
  return targetRequest;
}

export function encodeInput(runner, live, text, { kind, call, targetRequest, interrupt, materialized_resources }) {
  // Never expand {{vault:...}} handles into plaintext for external LLM work engines (summon-jsonl).
  let resolvedText = live.protocol === 'summon-jsonl'
    ? text
    : runner.resolveVaultText(text, live.secrets, live.placeholderMap);
  if (Array.isArray(materialized_resources) && materialized_resources.length) {
    const lines = materialized_resources.map(r =>
      `- ${r.name} (${r.mimeType || 'binary'}${r.media_kind ? `, ${r.media_kind}` : ''}${r.size != null ? `, ${r.size} bytes` : ''}): ${r.host_path}`
    );
    resolvedText = `${resolvedText}\n\n[新增已挂载只读附件路径]\n${lines.join('\n')}`;
  }
  let redirectServiceTier;
  if (live.protocol === 'summon-jsonl' && kind === 'steer' && interrupt === true && live.engineId === 'codex' && typeof runner.resolveEngineSpeed === 'function') {
    const liveSpeed = runner.resolveEngineSpeed({
      roomId: live.launch?.engineSpeed?.roomId || null,
      taskId: live.launch?.engineSpeed?.taskId || null,
      sessionId: live.sessionId,
      engineId: 'codex',
      modelId: live.reportedModel || live.launch?.engineSpeed?.modelId || null,
    });
    redirectServiceTier = liveSpeed?.serviceTierForTurn || 'default';
  }
  return live.protocol === 'summon-jsonl'
    ? JSON.stringify({
        summonInput: {
          type: kind === 'reply' ? 'answer' : 'message',
          id: call.id,
          requestId: targetRequest?.id || null,
          text: resolvedText,
          ...(Array.isArray(materialized_resources) && materialized_resources.length ? { materialized_resources } : {}),
          ...(kind === 'steer' && interrupt === true ? { interrupt: true } : {}),
          ...(redirectServiceTier !== undefined ? { serviceTierForTurn: redirectServiceTier } : {}),
        },
      }) + '\n'
    : resolvedText + (resolvedText.endsWith('\n') ? '' : '\n');
}

export function inputReceipt(runner, live, latest, { targetRequest, kind, interrupt, ackTimedOut, callId = null }) {
  const currentOp = runner.store.get(operationRecords, live.opId) || latest;
  const opPatch = {};
  if (targetRequest) {
    live.pending = live.pending.filter(p => p.id !== targetRequest.id);
    opPatch.status = live.pending.length ? 'needs_input' : 'running';
    opPatch.pending = live.pending;
  }
  if (callId && callId !== live.opId) {
    const prevSteered = Array.isArray(currentOp?.steered_call_ids) ? currentOp.steered_call_ids : [];
    if (!prevSteered.includes(callId)) {
      opPatch.steered_call_ids = [...prevSteered, callId];
    }
  }
  if (Object.keys(opPatch).length) {
    runner.store.save(operationRecords, { id: live.opId, ...opPatch });
  }
  const facts = runner.factsFor(runner.store.get(operationRecords, live.opId) || currentOp);
  const isQueuedOnlySteer = kind === 'steer' && interrupt !== true && live.launch.steerMode === 'queued_or_interrupt';
  const inputStatus = ackTimedOut
    ? 'unconfirmed'
    : interrupt === true
      ? 'hard_redirected'
      : isQueuedOnlySteer
        ? 'queued_for_next_turn'
        : 'delivered';
  const steerNote = ackTimedOut
    ? '指令已写入引擎通道，但等待引擎确认超时，当前投递状态未确认，请通过 summon_read(session) 核实最新进展。'
    : isQueuedOnlySteer
      ? '该引擎当前轮次执行中，此纠偏已排队将在本轮结束后生效；若当前方向跑偏需立刻中断改道，请带 interrupt:true 再次调用 send_input。'
      : null;
  return {
    ...facts,
    status: 'completed',
    session_status: facts.status,
    input_status: inputStatus,
    ...(steerNote ? { steer_note: steerNote } : {}),
  };
}
