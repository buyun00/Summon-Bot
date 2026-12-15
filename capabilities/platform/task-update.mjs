import { randomUUID } from 'node:crypto';
import { idOf, reject } from './contract.mjs';
import { cleanText } from './task-display.mjs';
import { normalizeGate, normalizeIntent, normalizeOwner } from './task-plan.mjs';

export function matchExistingGoal(args, roomTasks) {
  const liveRoomTasks = roomTasks.filter(t => ['active', 'waiting'].includes(t.status));
  const reqOriginId = args.origin_message_id ? idOf(args.origin_message_id, 'event') : null;
  const normTitle = args.title ? cleanText(args.title, 100).toLowerCase() : '';
  if (!normTitle) return liveRoomTasks.length === 1 ? liveRoomTasks[0] : null;
  return liveRoomTasks.find(t => t.title.toLowerCase() === normTitle)
    || (reqOriginId ? liveRoomTasks.find(t => t.origin_message_id === reqOriginId) : null)
    || null;
}

export function clearTasks(manager, roomId, existing, actor) {
  if (existing) {
    if (actor.kind === 'bot' && manager.taskHasLiveSessions(existing)) {
      reject('task_has_live_sessions', 'Cannot clear a task that still has live running sessions.', 409);
    }
    manager.remove(roomId, existing.id);
    const remainingWaiting = manager.findIdleWaitingTasks(roomId);
    return {
      room_id: roomId,
      task_id: existing.id,
      cleared: true,
      task: null,
      ...(remainingWaiting.length ? { remaining_waiting_tasks: remainingWaiting } : {}),
    };
  }
  const clearable = manager.rawForRoom(roomId).filter(t => !t.gate?.locked && (['completed', 'cancelled', 'waiting'].includes(t.status) || t.stalled) && !manager.taskHasLiveSessions(t));
  for (const item of clearable) manager.remove(roomId, item.id);
  return { room_id: roomId, cleared: true, cleared_count: clearable.length, task: null };
}

// Both paths run inside the tool's transaction. A later validation failure must undo consumption.
export function releasePriorGate(manager, args, roomId, actor) {
  if (actor.kind !== 'bot' || args.intent === 'inquiry') return null;
  const locked = manager.findLockedGateForRoom(roomId);
  if (!locked) return null;
  if (!args.release_message_id) {
    reject('gate_locked', `目标「${locked.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可开启下一阶段执行任务（如用户已在群内明确放行，请附带 release_message_id）。`, 409, { gate_id: locked.gate?.gate_id });
  }
  const check = manager.consumeAndUnlockGateInTx({ roomId, task: locked, releaseMessageId: args.release_message_id, actor });
  if (!check.approved) {
    reject('gate_locked', `目标「${locked.title}」的阶段门禁核验未通过（${check.reason}），暂不可开启下一阶段执行任务。`, 409, { gate_id: locked.gate?.gate_id, reason_code: check.code });
  }
  return check.idempotent ? null : locked.id;
}

export function releaseExistingGate(manager, args, roomId, existing, actor) {
  const check = manager.consumeAndUnlockGateInTx({ roomId, task: existing, releaseMessageId: args.release_message_id, actor });
  if (!check.approved) {
    reject('gate_locked', `目标「${existing.title}」的阶段门禁放行核验未通过：${check.reason}`, 409, {
      gate_id: existing.gate.gate_id,
      goal_revision: existing.goal_revision || 1,
      reason_code: check.code,
    });
  }
  return check.idempotent ? null : existing.id;
}

export function taskDetails(manager, args, room, actor, existing) {
  const title = args.title !== undefined ? cleanText(args.title, 100) : (existing?.title || '');
  if (!title) reject('invalid_task', 'Task title cannot be empty');

  const done_criteria = args.done_criteria !== undefined
    ? cleanText(args.done_criteria, 400)
    : (existing?.done_criteria || '');

  const memberNameMap = manager.memberNameMapForRoom(room);
  const owner_bot_id = args.owner !== undefined
    ? (normalizeOwner(args.owner, room.members, memberNameMap) || (actor.kind === 'bot' ? actor.id : room.lead_bot_id || null))
    : (existing?.owner_bot_id || (actor.kind === 'bot' ? actor.id : room.lead_bot_id || null));

  const origin_message_id = args.origin_message_id !== undefined
    ? (args.origin_message_id ? idOf(args.origin_message_id, 'event') : null)
    : (existing?.origin_message_id ?? null);
  return { title, done_criteria, owner_bot_id, origin_message_id, memberNameMap };
}

function goalRevision(args, existing, details, plan, actor, nowIso) {
  const isCreating = !existing;
  const { title, done_criteria } = details;
  const { intent, steps } = plan;
  const prevGoalRevision = existing?.goal_revision || 1;
  const normalizedNewConstraints = Array.isArray(args.active_constraints)
    ? args.active_constraints.map(c => (typeof c === 'string'
      ? { text: cleanText(c, 320), updated_at: nowIso }
      : { ...c, text: cleanText(c?.text || '', 320), updated_at: c?.updated_at || nowIso }
    )).filter(c => c.text).slice(0, 32)
    : null;
  const prevConstraintTexts = (existing?.active_constraints || []).map(c => cleanText(typeof c === 'string' ? c : (c?.text || ''), 320)).filter(Boolean);
  const nextConstraintTexts = normalizedNewConstraints ? normalizedNewConstraints.map(c => c.text) : prevConstraintTexts;
  const constraintsActuallyChanged = normalizedNewConstraints !== null && (
    prevConstraintTexts.length !== nextConstraintTexts.length
    || prevConstraintTexts.some((t, i) => t !== nextConstraintTexts[i])
  );
  const prevStepSig = (existing?.steps || []).map(s => `${s.id}|${s.title}|${s.owner || ''}`).join('\n');
  const nextStepSig = steps.map(s => `${s.id}|${s.title}|${s.owner || ''}`).join('\n');
  const stepsStructureActuallyChanged = Boolean(
    args.replace_steps === true && prevStepSig !== nextStepSig
  ) || Boolean(
    Array.isArray(args.remove_step_ids) && args.remove_step_ids.length > 0
    && (existing?.steps || []).some(s => args.remove_step_ids.includes(s.id))
  );

  const goalScopeChanged = !isCreating && (
    existing.title !== title
    || (existing.done_criteria || '') !== done_criteria
    || normalizeIntent(existing.intent) !== intent
    || stepsStructureActuallyChanged
    || constraintsActuallyChanged
  );
  const goal_revision = isCreating ? 1 : (goalScopeChanged ? (prevGoalRevision + 1) : prevGoalRevision);
  const gate = goalScopeChanged && plan.gate?.locked
    ? normalizeGate(plan.gate, plan.gate, { goalRevision: goal_revision, forceRotate: true })
    : plan.gate;
  const source_kind = args.source_kind && ['user', 'task', 'mandate', 'autonomous'].includes(args.source_kind)
    ? args.source_kind
    : (existing?.source_kind || 'user');
  const mandate_id = args.mandate_id !== undefined ? (args.mandate_id || null) : (existing?.mandate_id || null);
  const mandate_version = args.mandate_version !== undefined
    ? (Number.isSafeInteger(Number(args.mandate_version)) ? Number(args.mandate_version) : null)
    : (existing?.mandate_version ?? null);
  const active_constraints = normalizedNewConstraints !== null
    ? normalizedNewConstraints.map(c => ({ ...c, goal_revision: c.goal_revision ?? goal_revision }))
    : (existing?.active_constraints || []);
  const constraint_changes = goalScopeChanged
    ? [...(existing?.constraint_changes || []), {
        goal_revision,
        at: nowIso,
        by: actor?.id || 'user',
        title,
        done_criteria,
      }].slice(-20)
    : (existing?.constraint_changes || []);
  return { goalScopeChanged, gate, goal_revision, source_kind, mandate_id, mandate_version, active_constraints, constraint_changes };
}

export function taskChange({ args, existing, details, plan, actor, roomId, nowIso, appendMilestone }) {
  const isCreating = !existing;
  const { title, done_criteria, owner_bot_id, origin_message_id } = details;
  const { intent, steps, status, waiting_reason } = plan;
  const live_summary = args.live_summary !== undefined
    ? cleanText(args.live_summary, 140)
    : (existing?.live_summary || '');
  const live_summary_scope = args.live_summary !== undefined
    ? 'task'
    : (existing?.live_summary_scope || (live_summary ? 'task' : null));
  const live_summary_updated_at = args.live_summary !== undefined
    ? nowIso
    : (existing?.live_summary_updated_at || null);

  const substantiveChange = isCreating
    || existing.status !== status
    || normalizeIntent(existing.intent) !== intent
    || existing.title !== title
    || existing.owner_bot_id !== owner_bot_id
    || (existing.steps?.length || 0) !== steps.length
    || steps.some((step, idx) => {
      const prev = existing.steps?.[idx];
      return !prev || prev.id !== step.id || prev.status !== step.status || prev.owner !== step.owner || prev.title !== step.title;
    });

  const { goalScopeChanged, gate, goal_revision, source_kind, mandate_id, mandate_version, active_constraints, constraint_changes } =
    goalRevision(args, existing, details, plan, actor, nowIso);
  const taskId = existing?.id || randomUUID();
  const milestones = status === 'completed' && existing?.status !== 'completed'
    ? appendMilestone(existing || {}, `已完成：${title}`, 'done')
    : (existing?.milestones || []);

  const record = {
    id: taskId,
    room_id: roomId,
    title,
    intent,
    done_criteria,
    goal_revision,
    source_kind,
    ...(mandate_id ? { mandate_id } : {}),
    ...(mandate_version != null ? { mandate_version } : {}),
    // Always persist active_constraints (including []) so clearing constraints overwrites prior stored values!
    active_constraints,
    ...(constraint_changes.length ? { constraint_changes } : {}),
    status,
    status_label: null,
    gate,
    auto_created: false,
    owner_bot_id,
    origin_message_id,
    session_ids: existing?.session_ids || [],
    steps,
    live_summary,
    live_summary_scope,
    live_summary_updated_at,
    milestones,
    alert: status === 'completed'
      ? null
      : (existing?.alert && !existing.alert.resolved
          ? { ...existing.alert, resolved: true, resolved_at: nowIso }
          : (existing?.alert ?? null)),
    waiting_reason,
    audit_count: substantiveChange ? 0 : (existing?.audit_count ?? 0),
    last_audit_at: substantiveChange ? null : (existing?.last_audit_at ?? null),
    stalled: substantiveChange ? false : (existing?.stalled ?? false),
    stall_reason: substantiveChange ? null : (existing?.stall_reason ?? null),
    last_progress_at: substantiveChange ? nowIso : (existing?.last_progress_at || nowIso),
    revision: (existing?.revision ?? 0) + 1,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    updated_by: actor,
  };
  return { record, goalScopeChanged };
}

function recordFeedback(platform, existing, saved, goalScopeChanged) {
  const { status, goal_revision } = saved;
  if (status === 'completed' && existing?.status !== 'completed') {
    // Task completion confirms delivery only (usability_status: 'delivered'), not automatic user adoption
    try {
      platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
        aspect: 'quality',
        polarity: 'unknown',
        summary: `任务「${saved.title}」已执行完结`,
        source_kind: 'engine_receipt',
        source_id: `task_done:${saved.id}:r${saved.revision}`,
        usability_status: 'delivered',
      });
    } catch {}
  } else if (goalScopeChanged && existing) {
    // Record substantive scope revision signal on the work case for the learning loop
    try {
      platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
        aspect: 'scope',
        polarity: 'correction',
        summary: `目标范围调整至 g${goal_revision}：${saved.title}`,
        source_kind: 'user_action',
        source_id: `goal_rev:${saved.id}:g${goal_revision}`,
      });
    } catch {}
  }
}

function completeTask(platform, saved, existing) {
  const { room_id: roomId, id: taskId, steps } = saved;
  const clearBots = new Set();
  if (saved.owner_bot_id && saved.owner_bot_id !== 'user') clearBots.add(saved.owner_bot_id);
  for (const s of steps) {
    if (s.owner && s.owner !== 'user') clearBots.add(s.owner);
  }
  for (const botId of clearBots) {
    void platform.runtime?.dismissSuspendedRuns?.(roomId, { botId }).catch(() => {});
  }
  try { platform.room?.closeTaskPrompts?.(roomId, taskId, { reason: '任务已完成' }); } catch {}
  if (existing?.status !== 'completed') {
    try { platform.nerves?.noteTaskDelivered?.(saved); } catch {}
  }
}

export function notifyTaskChange(manager, saved, existing, goalScopeChanged, unlockedPriorGateTaskId) {
  const { platform } = manager;
  const { room_id: roomId, status, goal_revision } = saved;
  const isCreating = !existing;
  if (isCreating || goalScopeChanged || status === 'completed') {
    manager.archiveTaskCase(saved, {
      reason: isCreating ? 'created' : (status === 'completed' ? 'completed' : 'goal_revised'),
      terminalStatus: status === 'completed' ? 'completed' : null,
    });
  }
  if (unlockedPriorGateTaskId) {
    try { platform.room?.closeTaskPrompts?.(roomId, unlockedPriorGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
  }
  if (goalScopeChanged) {
    // Immediately invalidate stale session query tokens AND stop active write sessions bound to older goal_revision (R01 / R15)
    try { platform.cognitionResolver?.revokeTokensForGoal?.(saved.id, goal_revision); } catch {}
    try { manager.interruptStaleWriteSessions(saved, goal_revision); } catch {}
  }
  recordFeedback(platform, existing, saved, goalScopeChanged);
  if (status === 'completed') completeTask(platform, saved, existing);
}

export function completionView(manager, roomId, taskId, view) {
  const otherActive = manager.rawForRoom(roomId).some(t => t.id !== taskId && t.status === 'active');
  if (!otherActive) {
    const remainingWaiting = manager.findIdleWaitingTasks(roomId, taskId);
    if (remainingWaiting.length) {
      return {
        ...view,
        remaining_waiting_tasks: remainingWaiting,
        steward_note: `本群已无其他活跃目标，但还残留 ${remainingWaiting.length} 项搁置中的 waiting 目标（${remainingWaiting.map(w => `${w.id}:${w.title}`).join('、')}）。如已全部收官请按 task_id 逐一调用 update_task(task_id:"...", clear:true) 或标 completed 清理。`,
      };
    }
  }
  return view;
}
