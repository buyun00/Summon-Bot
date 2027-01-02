import { reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';
import { taskRecords } from './task-records.mjs';
import { notifyTaskState } from './task-events.mjs';

function* roomSessions(platform, roomId) {
  for (const session of platform.activeSessionRecords?.() || []) {
    if (session.authority_revoked) continue;
    if (session.origin_room?.id === roomId || (session.space?.kind === 'room' && session.space.id === roomId)) {
      yield session;
    }
  }
}

function collectAssignees(ids, task) {
  if (task.owner_bot_id && task.owner_bot_id !== 'user') ids.add(task.owner_bot_id);
  for (const step of task.steps || []) {
    if (step.owner && step.owner !== 'user' && !['done', 'skipped'].includes(step.status)) ids.add(step.owner);
  }
}

export function clearRoomTrack(manager, roomId) {
  manager.clearRoomGovernanceQueue?.(roomId);
  manager.platform.runtime?.taskObserver?.destroyRoomTrack?.(roomId);
}

export function cancelWithoutGoals(manager, roomId, taskId, all, pauseWakeups, includeAllRoomSessions) {
  const { platform } = manager;
  const roomNowEmptyOfActiveTasks = all.every(t => ['completed', 'cancelled'].includes(t.status));
  if (taskId) return { cancelledIds: [], sessionIds: [], affectedBotIds: [], roomNowEmptyOfActiveTasks };

  // A room may have a staging pool and running sessions before its first goal is created.
  clearRoomTrack(manager, roomId);
  const sessionIds = includeAllRoomSessions ? Array.from(roomSessions(platform, roomId), s => s.id) : [];
  if (sessionIds.length) platform.deliveries?.purgeTaskDeliveries?.(roomId, [], sessionIds);
  if (pauseWakeups) platform.deliveries?.pauseRoomTimeWakeups?.(roomId, { taskIds: [], reason: 'task_cancelled' });
  notifyTaskState(platform, roomId);
  return { cancelledIds: [], sessionIds, affectedBotIds: [], roomNowEmptyOfActiveTasks };
}

// Keep bots needed by another goal or a loose session in the room.
export function cancellationScope(manager, roomId, all, targets, includeAllRoomSessions) {
  const targetIds = targets.map(t => t.id);
  const targetSet = new Set(targetIds);
  const sessions = new Set();
  const affected = new Set();
  for (const task of targets) {
    collectAssignees(affected, task);
    for (const sid of task.session_ids || []) sessions.add(sid);
    for (const s of manager.liveSessionsForTask(task)) sessions.add(s.id);
  }
  const remaining = all.filter(t => !targetSet.has(t.id) && !['completed', 'cancelled'].includes(t.status));
  const busy = new Set();
  for (const task of remaining) collectAssignees(busy, task);
  for (const session of roomSessions(manager.platform, roomId)) {
    if (includeAllRoomSessions) sessions.add(session.id);
    else if (!sessions.has(session.id)) {
      const botId = session.execution_actor?.id || session.owner?.id || session.bot_id;
      if (botId) busy.add(botId);
    }
  }
  return {
    cancelledIds: targetIds,
    sessionIds: [...sessions],
    affectedBotIds: [...affected].filter(id => !busy.has(id)),
    roomNowEmptyOfActiveTasks: remaining.length === 0,
  };
}

export function beginSessionStops(platform, roomId, actor, syncResult) {
  const liveSessionsToStop = syncResult.sessionIds
    .map(sid => platform.store.get(sessionRecords, sid))
    .filter(s => s && !s.authority_revoked && platform.isActiveSession(s));

  const stopPromises = liveSessionsToStop.map(async session => {
    const target = { kind: 'session', id: session.id };
    const { record } = platform.calls.begin('stop_session', { actor });
    try {
      await platform.executions.stop(
        { target, scope: 'target_and_owned_calls' },
        { actor },
        record,
        { suppressReceipt: true, suppressWake: true },
      );
    } catch (error) {
      platform.calls.fail(record.id, error);
    }
  });

  const botsToStop = actor?.kind === 'bot'
    ? syncResult.affectedBotIds.filter(id => id !== actor.id)
    : syncResult.affectedBotIds;
  if (botsToStop.length && platform.runtime?.stopRoomBots) {
    stopPromises.push(platform.runtime.stopRoomBots(roomId, botsToStop).catch(() => {}));
  }

  return { stopPromises, stoppedSessions: liveSessionsToStop.length };
}

export function resumeTask(platform, task, actor, goal_revision, revision) {
  if (goal_revision !== null && goal_revision !== undefined && Number(goal_revision) !== (task.goal_revision || 1)) {
    reject('goal_stale', 'Goal revision changed; refresh before resuming', 409, { expected_goal_revision: task.goal_revision || 1 });
  }
  if (revision !== null && revision !== undefined && Number(revision) !== (task.revision ?? 0)) {
    reject('task_stale', 'Task revision changed; refresh before resuming', 409, { expected_revision: task.revision ?? 0 });
  }
  if (task.mandate_id) {
    const check = platform.cognitionStore?.checkMandateAuthority?.(task.mandate_id, {
      action: null,
      expectedVersion: task.mandate_version ?? null,
      roomId: task.room_id || null,
    });
    if (check && !check.allowed) {
      reject(check.code || 'mandate_inactive', `关联委托已不可用（${check.reason}），无法恢复执行。`, 409);
    }
  }
  const nowIso = new Date().toISOString();
  const nextGate = task.gate?.locked
    ? { ...task.gate, locked: false, locked_at: null, released_at: nowIso, released_by: actor || { kind: 'user', id: 'user' } }
    : (task.gate ?? null);
  const steps = (task.steps || []).map(step => (
    ['waiting', 'blocked'].includes(step.status)
      ? { ...step, status: 'in_progress', status_changed_at: nowIso, updated_at: nowIso }
      : step
  ));
  return platform.store.save(taskRecords, {
    ...(nextGate !== task.gate ? { gate: nextGate } : {}),
    id: task.id,
    status: 'active',
    status_label: null,
    terminal_at: null,
    panel_hidden_at: null,
    steps,
    alert: null,
    waiting_reason: null,
    waiting_on: null,
    audit_count: 0,
    last_audit_at: null,
    stalled: false,
    stall_reason: null,
    last_progress_at: nowIso,
    updated_at: nowIso,
    updated_by: actor,
    revision: (task.revision ?? 0) + 1,
  });
}

export function dismissWaitingTasks(manager, roomId, taskId) {
  const { platform } = manager;
  if (!taskId) {
    return { count: 0, botIds: [], removedTaskIds: [] };
  }
  const all = manager.rawForRoom(roomId);
  const targets = all.filter(task => task.id === taskId && task.status === 'waiting' && !task.gate?.locked);
  const botIds = new Set();
  const removedTaskIds = [];
  let mutated = false;
  const nowIso = new Date().toISOString();
  for (const task of targets) {
    if (task.owner_bot_id) botIds.add(task.owner_bot_id);
    if (!manager.taskHasLiveSessions(task)) {
      manager.remove(roomId, task.id);
      removedTaskIds.push(task.id);
    } else {
      const nextSteps = Array.isArray(task.steps)
        ? task.steps.map(s => (s.status === 'waiting' ? { ...s, status: 'pending', status_changed_at: nowIso, updated_at: nowIso } : s))
        : task.steps;
      platform.store.save(taskRecords, {
        id: task.id,
        status: 'active',
        status_label: null,
        waiting_reason: null,
        steps: nextSteps,
        updated_at: nowIso,
      });
      mutated = true;
    }
  }
  if (mutated) {
    notifyTaskState(platform, roomId);
  }
  return { count: targets.length, botIds: [...botIds], removedTaskIds };
}
