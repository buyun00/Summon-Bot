import { rm } from 'node:fs/promises';
import { idOf, keyOf, reject, sameRef } from './contract.mjs';
import { callRecords } from './calls.mjs';
import { sessionResourcesDir } from './session-work.mjs';
import { sessionRecords, conversationRecords, terminal, slimStopControl } from './execution-records.mjs';

export function configure(executions, args, context, call) {
  const target = { kind: 'session', id: idOf(args.target, 'session') };
  executions.assertPiControlScope(target, context);
  const current = executions.require(target, context);
  const patch = { id: current.id };
  if (args.work_summary !== undefined) {
    const cleaned = args.work_summary.trim();
    if (!cleaned) reject('invalid_arguments', 'work_summary must be non-empty text');
    patch.work_summary = cleaned;
  }
  const saved = executions.store.save(sessionRecords, patch);
  executions.calls.bind(call.id, { target });
  return executions.baseView(target, saved, context);
}

export function saveControl(executions, target, control) {
  const record = executions.store.save(target.kind === 'session' ? sessionRecords : conversationRecords, { id: target.id, control });
  if (target.kind === 'conversation' && !executions.store.inTransaction) executions.platform.runtime.controlChanged(record);
  if (control.state === 'paused') executions.projectStop(target, control);
  return record;
}

export function projectStop(executions, target, control) {
  const call = control.stop_id && executions.store.get('platform-calls', control.stop_id);
  if (call?.tool !== 'stop_session' || !call.result?.targets?.some(item => sameRef(item.target, target))) return;
  const compact = slimStopControl(control);
  const targets = call.result.targets.map(item => sameRef(item.target, target) ? { ...item, control: compact } : item);
  const status = targets.every(item => item.control?.stop_status === 'stopped') ? 'stopped' : 'stop_requested';
  executions.calls.bind(call.id, { result: { ...call.result, status, targets } });
}

export function cleanupSessionResources(executions, sessionId) {
  if (!sessionId || !executions.platform?.dataRoot) return;
  const dir = sessionResourcesDir(executions.platform.dataRoot, sessionId);
  void rm(dir, { recursive: true, force: true }).catch(() => {});
}

export function collectOwnedDescendants(executions, rootTarget, context) {
  const rootKey = keyOf(rootTarget.kind, rootTarget.id);
  const rootConvId = rootTarget.kind === 'session' ? executions.record(rootTarget)?.conversation_id : null;
  const selected = [];
  for (const child of executions.platform.activeSessionRecords()) {
    if (child.sharing) continue;
    const childTarget = { kind: 'session', id: child.id };
    if (keyOf(childTarget.kind, childTarget.id) === rootKey) continue;
    if (!executions.canStop(childTarget, child, context)) continue;
    let cursor = child;
    let matched = false;
    const visited = new Set([child.id]);
    while (cursor?.origin_execution) {
      const parentRef = cursor.origin_execution;
      if (sameRef(parentRef, rootTarget) || (rootConvId && parentRef.kind === 'conversation' && parentRef.id === rootConvId)) {
        matched = true;
        break;
      }
      if (parentRef.kind !== 'session' || visited.has(parentRef.id)) break;
      visited.add(parentRef.id);
      const parent = executions.record(parentRef);
      // Never cross a shared session or an intermediate session the caller cannot stop.
      if (!parent || parent.sharing || !executions.canStop(parentRef, parent, context)) break;
      cursor = parent;
    }
    if (matched) {
      selected.push({ target: childTarget, record: child });
    }
  }
  return selected;
}

export function markStopping(executions, args, context, call) {
  return executions.store.transaction(() => {
    const record = executions.requireStoppable(args.target, context);
    const selected = [{ target: args.target, record }];
    if (args.scope === 'target_and_owned_calls') selected.push(...executions.collectOwnedDescendants(args.target, context));
    const targets = selected.map(item => item.target);
    for (const { target, record: selectedRecord } of selected) {
      const control = {
        state: 'active',
        control_version: selectedRecord.control.control_version + 1,
        stop_id: call.id,
        requested_by: context.actor,
        scope: args.scope || 'target',
        stop_status: 'pending',
        interrupted_at: new Date().toISOString(),
      };
      executions.saveControl(target, control);
    }
    executions.calls.bind(call.id, { target: args.target, status: 'submitted', result: { status: 'interrupting', targets: targets.map(t => ({ target: t, control: slimStopControl(executions.record(t).control) })) } });
    return selected;
  });
}

export function settleSession(executions, target, latest, call, suppressReceipt) {
  const latestCall = latest.latest_call_id ? executions.store.get(callRecords, latest.latest_call_id) : null;
  // BUG-14 root fix: unconditionally settle platform-sessions to 'stopped' whenever it is still non-terminal,
  // regardless of suppressReceipt or whether latestCall was already terminal.
  if (!terminal.has(latest.status)) {
    executions.saveFacts(latest.id, latest.latest_call_id || call.id, {
      status: 'stopped',
      session_status: 'stopped',
      code: 'interrupted_by_user',
      safe_to_disconnect: true,
      live_progress: null,
      pending_input: [],
    });
  }
  if (latestCall && !terminal.has(latestCall.status)) {
    if (suppressReceipt) {
      const stoppedResult = {
        status: 'stopped',
        session_status: 'stopped',
        code: 'interrupted_by_user',
        safe_to_disconnect: true,
        output: { status: 'interrupted_by_user', message: 'Interrupted by user.' },
      };
      executions.store.save(callRecords, {
        id: latest.latest_call_id,
        status: 'stopped',
        safe_to_disconnect: true,
        result: stoppedResult,
        result_ref: { kind: 'call', id: latest.latest_call_id },
      });
      if (latestCall.lease_id) executions.resources.finish(latestCall.lease_id, { outcome: 'stopped' });
    } else {
      executions.calls.recordReceipt(latest.latest_call_id, {
        position: keyOf('interrupted', call.id, latest.latest_call_id),
        status: 'stopped', session_status: 'stopped', code: 'interrupted_by_user',
        safe_to_disconnect: true, output: { status: 'interrupted_by_user', message: 'Interrupted by user.' },
      }, target);
    }
  }
  const roomId = latest.origin_room?.id || (latest.space?.kind === 'room' ? latest.space.id : null);
  executions.platform.emit('execution', { ...(roomId ? { room_id: roomId } : {}), session_id: latest.id });
  if (roomId) executions.platform.emit('room', { id: roomId });
  try { executions.platform.cognitionResolver?.revokeSessionQueryTokens?.(latest.id); } catch {}
  executions.cleanupSessionResources(latest.id);
}
