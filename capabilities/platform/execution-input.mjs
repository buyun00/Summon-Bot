import { reject } from './contract.mjs';
import { sessionRecords } from './execution-records.mjs';

export function authorizeInput(executions, args, context, { target, kind, current, release_message_id }) {
  // Unified pre-materialization authorization check across ALL kinds (next, steer, reply) BEFORE staging any files!
  const sessionRoomId = target.kind === 'session'
    ? (current.origin_room?.id || (current.space?.kind === 'room' ? current.space.id : null))
    : null;

  let capturedGoalRevision = current.goal_revision ?? 1;
  let lockedGateAtPrep = null;
  if (target.kind === 'session') {
    if (current.mandate_id) {
      const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(current.mandate_id, {
        action: 'local_experiment',
        expectedVersion: current.mandate_version ?? null,
        engineId: current.work_engine?.id || current.engine,
        roomId: sessionRoomId,
        workspacePath: current.workspace?.path || null,
        experimentId: current.experiment_id || null,
      });
      if (mAuth && !mAuth.allowed) {
        reject(mAuth.code || 'mandate_denied', `关联委托已不可用（${mAuth.reason}），禁止继续向会话提交输入。`, 403);
      }
    }
    const linkedTask = current.task_id ? executions.platform.tasks?.get?.(current.task_id) : null;
    if (linkedTask && Number.isSafeInteger(current.goal_revision) && (linkedTask.goal_revision || 1) > current.goal_revision && kind !== 'steer' && !args.acknowledge_goal_revision) {
      reject('goal_revision_stale', `目标「${linkedTask.title}」已更新到版本 g${linkedTask.goal_revision}（当前会话绑定 g${current.goal_revision}），请先按新目标改道或中断重开。`, 409, {
        current_goal_revision: linkedTask.goal_revision,
        session_goal_revision: current.goal_revision,
      });
    }
    // Lock the expected goal revision BEFORE async resource materialization so a mid-flight goal change is caught at commit!
    capturedGoalRevision = (kind === 'steer' || args.acknowledge_goal_revision)
      ? (linkedTask?.goal_revision ?? current.goal_revision ?? 1)
      : (current.goal_revision ?? linkedTask?.goal_revision ?? 1);
    if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && current.access !== 'read') {
      const lockedGate = executions.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, current.task_id || null);
      if (lockedGate && !release_message_id) {
        reject('gate_locked', `目标「${lockedGate.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可继续写型执行或改道（如用户已在群内明确放行，请附带 release_message_id）。`, 409, {
          gate_id: lockedGate.gate?.gate_id,
        });
      }
      if (lockedGate) lockedGateAtPrep = lockedGate;
    }
  }
  return { sessionRoomId, capturedGoalRevision, lockedGateAtPrep };
}

export function bindInput(executions, call, { target, current, sessionRoomId, capturedGoalRevision }) {
  const callStopEpoch = sessionRoomId ? (executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0) : 0;
  const callGoalRevision = capturedGoalRevision;
  executions.calls.bind(call.id, {
    target,
    execution_actor: current.execution_actor || { kind: 'bot', id: current.bot_id },
    ...(sessionRoomId ? { stop_epoch: callStopEpoch } : {}),
    ...(target.kind === 'session' ? { goal_revision: callGoalRevision } : {}),
  });
  return { callStopEpoch, callGoalRevision };
}

function assertCurrentSession(executions, latest, { sessionRoomId, callStopEpoch, callGoalRevision, kind, args }) {
  if (sessionRoomId) {
    const liveEpoch = executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0;
    if (liveEpoch > callStopEpoch) {
      reject('stop_epoch_stale', 'Room was stopped before input could be submitted', 409);
    }
  }
  const liveTask = latest.task_id ? executions.platform.tasks?.get?.(latest.task_id) : null;
  if (liveTask && (liveTask.goal_revision || 1) > callGoalRevision && kind !== 'steer' && !args.acknowledge_goal_revision) {
    reject('goal_revision_stale', `目标「${liveTask.title}」在备料期间已更新至 g${liveTask.goal_revision}（当前输入针对 g${callGoalRevision}），提交已拦截。`, 409, {
      current_goal_revision: liveTask.goal_revision,
      call_goal_revision: callGoalRevision,
    });
  }
  if (latest.mandate_id) {
    const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(latest.mandate_id, {
      action: 'local_experiment',
      expectedVersion: latest.mandate_version ?? null,
      engineId: latest.work_engine?.id || latest.engine,
      roomId: sessionRoomId,
      workspacePath: latest.workspace?.path || null,
      experimentId: latest.experiment_id || null,
    });
    if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
  }
}

function releaseInputGate(executions, latest, { kind, context, sessionRoomId, release_message_id, lockedGateAtPrep }) {
  if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && latest.access !== 'read') {
    const liveLocked = executions.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, latest.task_id || null);
    if (liveLocked) {
      if (release_message_id && lockedGateAtPrep && lockedGateAtPrep.id === liveLocked.id) {
        const consumed = executions.platform.tasks.consumeAndUnlockGateInTx({
          roomId: sessionRoomId,
          task: liveLocked,
          releaseMessageId: release_message_id,
          actor: context.actor,
        });
        if (!consumed.approved) {
          reject('gate_locked', `目标「${liveLocked.title}」提交前门禁复核未通过：${consumed.reason}`, 409, { gate_id: liveLocked.gate?.gate_id, reason_code: consumed.code });
        }
        if (!consumed.idempotent) return liveLocked.id;
      } else {
        reject('gate_locked', `目标「${liveLocked.title}」处于阶段门禁锁定状态，提交前复核拒绝执行。`, 409, { gate_id: liveLocked.gate?.gate_id });
      }
    }
  }
  return null;
}

export function submissionGuard(executions, state) {
  const { target, context, sessionRoomId, kind, callStopEpoch, callGoalRevision, call } = state;
  let unlockedInSubmitTaskId = null;
  return () => {
    executions.store.transaction(() => {
      const latest = executions.require(target, context);
      executions.active(latest);
      executions.checkSubmitResources(target, latest, context);
      executions.platform.assertRunAllowed(context, { allowUser: true });
      if (target.kind === 'session') {
        assertCurrentSession(executions, latest, state);
        const unlockedId = releaseInputGate(executions, latest, state);
        if (unlockedId !== null) unlockedInSubmitTaskId = unlockedId;
      }
      if (target.kind === 'session' && kind === 'next' && !executions.platform.isActiveSession(latest)) {
        executions.store.save(sessionRecords, { id: target.id, status: 'submitted', latest_call_id: call.id, stop_epoch: callStopEpoch, goal_revision: callGoalRevision });
      } else if (target.kind === 'session' && sessionRoomId && ((latest.stop_epoch ?? 0) < callStopEpoch || (latest.goal_revision ?? 1) < callGoalRevision)) {
        executions.store.save(sessionRecords, { id: target.id, stop_epoch: Math.max(latest.stop_epoch ?? 0, callStopEpoch), goal_revision: callGoalRevision });
      }
      executions.bindSubmission(call.id, target.kind === 'session' ? latest : null, context);
    });
    if (unlockedInSubmitTaskId && sessionRoomId) {
      try { executions.platform.room?.closeTaskPrompts?.(sessionRoomId, unlockedInSubmitTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
      executions.platform.emit('room', { id: sessionRoomId });
      executions.platform.emit('execution', { room_id: sessionRoomId, task_id: unlockedInSubmitTaskId });
    }
  };
}

export function effectiveInput(executions, current, {
  target, kind, input, resource_refs, context, callGoalRevision, sessionRoomId, callStopEpoch,
}) {
  let effectiveInput = input;
  // Re-issue a fresh short-lived cognition query token on `kind: 'next'` since ended turns revoke prior tokens
  if (target.kind === 'session' && kind === 'next' && current.engine !== 'pi' && executions.platform.cognitionResolver) {
    try {
      const issued = executions.platform.cognitionResolver.issueSessionQueryToken({
        session: current,
        actor: context.actor,
        goalId: current.task_id || null,
        goalRevision: callGoalRevision,
        roomId: sessionRoomId,
        stopEpoch: callStopEpoch,
      });
      if (issued?.token) {
        effectiveInput = typeof effectiveInput === 'string'
          ? { text: effectiveInput, cognition_query_token: issued.token }
          : (effectiveInput && typeof effectiveInput === 'object' && !Array.isArray(effectiveInput)
            ? { ...effectiveInput, cognition_query_token: issued.token }
            : { text: String(effectiveInput ?? ''), cognition_query_token: issued.token });
      }
    } catch {}
  }
  if (target.kind === 'session' && current.engine === 'pi' && Array.isArray(resource_refs) && resource_refs.length) {
    const refLines = resource_refs.map(r => r.kind === 'workspace_file'
      ? `- workspace_file ${r.workspace_id}:${r.path}`
      : `- ${r.kind}:${r.id}`).join('\n');
    const note = `\n\n[随本轮追加附带的资源引用（请直接调 read 查看）]\n${refLines}`;
    effectiveInput = typeof input === 'string'
      ? `${input}${note}`
      : (input && typeof input === 'object' && !Array.isArray(input) ? { ...input, text: `${input.text || ''}${note}` } : input);
  }
  return effectiveInput;
}
