import { reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';

export function archiveTaskCase(platform, task, reason, terminalStatus) {
  if (!task?.id || !platform?.cognitionStore) return null;
  try {
    const originMsg = task.origin_message_id ? platform.room?.getMessage?.(task.origin_message_id) : null;
    const sessions = (task.session_ids || [])
      .map(sid => platform.store.get(sessionRecords, sid))
      .filter(Boolean);
    return platform.cognitionStore.archiveWorkCase(task, {
      reason,
      terminalStatus,
      originMessage: originMsg,
      sessions,
    });
  } catch {
    return null;
  }
}

export function findArchivedTaskCase(cognition, roomId, explicitId) {
  if (!cognition || !roomId || !explicitId) return null;
  const raw = String(explicitId).trim();
  if (!raw) return null;
  const direct = cognition.getWorkCase(raw);
  if (direct && !direct.deleted && direct.room_id === roomId && (direct.archived_at || direct.terminal_status)) {
    return direct;
  }
  if (raw.length < 6) return null;
  const cases = cognition.listWorkCases({ room_id: roomId, limit: 100 });
  return cases.find(wc => (
    (wc.archived_at || wc.terminal_status)
    && (
      wc.goal_id === raw
      || wc.id === raw
      || wc.id === `wc_${raw}`
      || (typeof wc.goal_id === 'string' && wc.goal_id.startsWith(raw))
    )
  )) || null;
}

export function reopenArchivedTask(archivedCase, { roomId, explicitId, room, args, context, isReopeningWithFeedback }) {
  if (!archivedCase) {
    reject('task_not_found', `Task not found in this Room: ${explicitId}`, 404);
  }
  if (!isReopeningWithFeedback) {
    reject(
      'task_already_completed',
      `目标「${archivedCase.title || explicitId}」已结案归档，不再接受修改；若因用户否决某版需重开，请附带 reopen_reason / rejection_reason / rejected_artifact_version；若开启全新交付请不传旧 task_id。`,
      409,
      { archived_task_id: archivedCase.goal_id || explicitId, terminal_status: archivedCase.terminal_status || 'completed' },
    );
  }
  // #20: When the user rejects a recently completed deliverable on the very next turn (after recordUserReply archived+removed the completed task),
  // allow reopening the original task cleanly instead of rejecting with task_already_completed!
  const nowIsoReopen = new Date().toISOString();
  return {
    id: archivedCase.goal_id || explicitId,
    room_id: roomId,
    title: archivedCase.title || args.title || '重新打开的任务',
    intent: archivedCase.intent || 'execute',
    done_criteria: archivedCase.done_criteria || '',
    goal_revision: archivedCase.goal_revision || 1,
    source_kind: archivedCase.source_kind || 'user',
    active_constraints: Array.isArray(archivedCase.active_constraints) ? archivedCase.active_constraints : [],
    constraint_changes: Array.isArray(archivedCase.constraint_changes) ? archivedCase.constraint_changes : [],
    status: 'active',
    gate: null,
    owner_bot_id: archivedCase.owner_bot_id || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null),
    origin_message_id: archivedCase.origin_message_id || archivedCase.goal_origin_message_id || null,
    goal_origin_message_id: archivedCase.goal_origin_message_id || archivedCase.origin_message_id || null,
    original_request_snapshot: archivedCase.original_request_snapshot || null,
    session_ids: Array.isArray(archivedCase.session_ids) ? archivedCase.session_ids : [],
    // #11: Restore archived steps from `steps_snapshot` (the field saved by archiveWorkCase) so reopening preserves prior stages & ownership!
    steps: Array.isArray(archivedCase.steps_snapshot) && archivedCase.steps_snapshot.length
      ? archivedCase.steps_snapshot.map(s => ({ ...s }))
      : (Array.isArray(archivedCase.steps) ? archivedCase.steps.map(s => ({ ...s })) : []),
    milestones: Array.isArray(archivedCase.milestones) ? archivedCase.milestones : [],
    revision: (archivedCase.revision || 1),
    created_at: archivedCase.created_at || nowIsoReopen,
    updated_at: nowIsoReopen,
  };
}

export function checkTaskCompletion(platform, roomId, existing, actor) {
  // #20: Block Bots from closing a task while an active unresolved contested/user-objected proposal for this goal exists (ignoring superseded stop_epoch proposals).
  if (actor.kind === 'bot' && existing?.id && platform.cognitionStore?.listDecisions) {
    const liveStopEpoch = platform.deliveries?.roomStopEpoch?.(roomId);
    const contestedForTask = platform.cognitionStore.listDecisions({ room_id: roomId, goal_id: existing.id, limit: null })
      .find(d => {
        if (!d || d.decision_type !== 'proposal') return false;
        if (Number.isSafeInteger(liveStopEpoch) && Number.isSafeInteger(d.stop_epoch) && d.stop_epoch < liveStopEpoch) return false;
        const hasUnresolvedUserObj = (d.objections || []).some(o => !o.resolved && o.actor_kind === 'user');
        return d.proposal_status === 'contested' || hasUnresolvedUserObj;
      });
    if (contestedForTask) {
      reject(
        'proposal_contested',
        `目标「${existing.title}」仍存在未解决的方向异议（${contestedForTask.ai_introduced_choice}），暂不可直接结案；请先消解异议或取得用户拍板后再完成。`,
        409,
        { proposal_id: contestedForTask.id, objections: (contestedForTask.objections || []).filter(o => !o.resolved) },
      );
    }
  }
}
