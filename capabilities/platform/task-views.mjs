import { isHeavySession } from './task-activity.mjs';
import { normalizeIntent } from './task-plan.mjs';

export function taskView(task, { sessionIds, sessions, liveness, steps, done, total, active, activeIndex }, { prompts, listHandoffs }) {
  const status_label = task.gate?.locked ? '等你确认' : null;
  const openPrompts = prompts();
  const has_prompt = openPrompts.some(p => p?.task_id === task.id);
  const awaiting_user = Boolean(
    task.gate?.locked
    || has_prompt
    || task.status === 'awaiting_user'
    || (task.status === 'waiting' && task.waiting_on === 'user')
    || steps.some(s => s?.status === 'awaiting_user'),
  );
  return {
    ...task,
    kind: 'task',
    gate: task.gate ?? null,
    waiting_on: task.waiting_on ?? null,
    intent: normalizeIntent(task.intent),
    status_label,
    has_prompt,
    awaiting_user,
    liveness,
    session_ids: sessionIds,
    sessions,
    handoffs: listHandoffs(task.id, task.room_id),
    milestones: Array.isArray(task.milestones) ? task.milestones : [],
    live_summary: task.live_summary || '',
    live_summary_scope: task.live_summary_scope || (task.live_summary ? 'task' : null),
    live_summary_updated_at: task.live_summary_updated_at || null,
    alert: task.alert || null,
    waiting_reason: task.gate?.locked ? (task.gate.reason || task.waiting_reason || '已到达阶段确认点') : (task.waiting_reason || null),
    progress: {
      done,
      total,
      current_step_id: active?.id || null,
      current_step_index: active ? activeIndex : total,
      current_step_title: active?.title || null,
      current_step_owner: active?.owner || task.owner_bot_id || null,
      current_step_status: active?.status || task.status,
    },
  };
}

export function roomWorkItems(platform, roomId, context, shared) {
  const nowMs = Date.now();
  const rawExecs = platform.executions?.roomLiveViews?.({ kind: 'room', id: roomId }, context, shared) || [];
  const live_executions = rawExecs.map(e => ({
    ...e,
    is_heavy: e.execution_ref?.kind === 'session' ? isHeavySession(e, nowMs) : false,
  }));

  const rawOpenPrompts = shared?.openPromptsByRoom?.has(roomId)
    ? shared.openPromptsByRoom.get(roomId)
    : (platform.room?.listOpenPrompts?.(roomId) || []);
  const open_prompts = (rawOpenPrompts || []).map(p => ({
    message_id: p.message_id,
    kind: p.kind,
    sender_id: p.sender_id,
    sender_name: p.sender_name,
    title: p.title,
    preview: p.preview,
    ...(p.task_id ? { task_id: p.task_id } : {}),
  }));

  const active_wakeups = (platform.deliveries?.listRoomTimeWakeups?.(roomId) || []).map(w => ({
    ...w,
    bot_name: platform.actorLabel?.(w.bot_id) || w.bot_id,
  }));

  const roomDispatchBlocks = shared?.dispatchBlocksByRoom
    ? (shared.dispatchBlocksByRoom.get(roomId) || [])
    : (platform.store.list('dispatch-blocks') || []).filter(b => b?.room_id === roomId && ['blocked_by_update', 'ready_to_resume'].includes(b.status));
  const blocked_dispatches = roomDispatchBlocks
    .slice(-8)
    .map(b => ({
      id: b.id,
      status: b.status,
      last_confirmed_state: b.last_confirmed_state,
      reason: b.reason,
      next_action: b.next_action,
      engine: b.engine || null,
      work_summary: b.work_summary || null,
      task_id: b.task_id || null,
      blocked_at: b.blocked_at || null,
    }));

  return { live_executions, open_prompts, active_wakeups, blocked_dispatches };
}
