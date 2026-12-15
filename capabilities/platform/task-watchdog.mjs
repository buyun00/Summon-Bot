import { keyOf } from './contract.mjs';
import { currentActionableStep } from './task-plan.mjs';
import { taskRecords } from './task-records.mjs';
import { notifyTaskState } from './task-events.mjs';

const TASK_AUDIT_IDLE_MS = 120_000;
const TASK_AUDIT_REPEAT_MS = 180_000;
const STALE_WAITING_AUDIT_MS = 15 * 60_000;
const MAX_TASK_AUDITS = 2;
const COMPLETED_CLEAR_MS = 20_000;

export function pendingTimeWakeup(deliveries, roomId, task, nowMs) {
  const wakeups = deliveries?.listRoomTimeWakeups?.(roomId) || [];
  for (const w of wakeups) {
    if (w.next_due <= nowMs) continue;
    if (w.task_id && w.task_id === task.id) return true;
    if (!w.interval_ms) return true;
  }
  return false;
}

export function latestSessionFinish(query, task) {
  let latest = 0;
  for (const session of query.all(task.id, JSON.stringify(task.session_ids || []))) {
    const ts = Date.parse(session.updated || session.created || 0) || 0;
    if (ts > latest) latest = ts;
  }
  return latest;
}

export function pendingTaskDelivery(query, roomId, task) {
  const sessionSet = new Set(task.session_ids || []);
  const pendingRows = query.all(roomId);
  for (const row of pendingRows) {
    const item = JSON.parse(row.data);
    if (item.room_id !== roomId) continue;
    if (item.task_id === task.id || item.parent_task_id === task.id) return true;
    if (item.target?.kind === 'session' && sessionSet.has(item.target.id)) return true;
    if (item.session_id && sessionSet.has(item.session_id)) return true;
  }
  return false;
}

function cleanupCompleted(manager, room, task, nowMs) {
  const lastMs = Math.max(
    Date.parse(task.updated_at || 0) || 0,
    manager.latestTaskSessionFinishMs(task),
  );
  if (nowMs - lastMs >= COMPLETED_CLEAR_MS && !manager.taskHasLiveSessions(task)) {
    manager.remove(room.id, task.id);
  }
}

function auditWaiting(manager, room, task, activeInRoom, nowMs, nowIso) {
  const { platform } = manager;
  if (activeInRoom.length > 0) return;
  if (manager.taskHasLiveSessions(task) || manager.taskHasPendingDeliveries(room.id, task) || manager.roomHasPendingTimeWakeup(room.id, task, nowMs)) return;
  const lastMs = Math.max(
    Date.parse(task.last_progress_at || 0) || 0,
    Date.parse(task.updated_at || 0) || 0,
    Date.parse(task.last_audit_at || 0) || 0,
  );
  if ((task.audit_count || 0) >= 1 || nowMs - lastMs < STALE_WAITING_AUDIT_MS) return;
  const stewardId = manager.stewardBotId(room, task);
  if (!stewardId) return;
  platform.store.save(taskRecords, { id: task.id, audit_count: 1, last_audit_at: nowIso, updated_at: nowIso });
  manager.enqueueStewardEvent(room, stewardId, {
    id: keyOf('task.audit', task.id, task.revision, 'waiting', nowMs),
    type: 'task.audit',
    task_id: task.id,
    task_title: task.title,
    revision: task.revision,
    guidance: `搁置目标收口提醒：本群已无其他活跃任务，但目标「${task.title}」（task_id: ${task.id.slice(0, 8)}）已搁置在 waiting 超过 15 分钟且无未答确认卡。若已收官或不再需要，请调用 update_task(task_id:"${task.id.slice(0, 8)}", clear:true) 清理；若仍需继续请推进或告知用户。`,
  });
  notifyTaskState(platform, room.id, task.id);
}

function auditActive(manager, room, task, activities, activeInRoom, nowMs, nowIso) {
  const { platform } = manager;
  const liveness = manager.computeTaskLiveness(task, activities, activeInRoom);
  if (liveness.has_live_work) return;
  if (manager.taskHasPendingDeliveries(room.id, task)) return;
  if (manager.roomHasPendingTimeWakeup(room.id, task, nowMs)) return;

  const lastAuditMs = Date.parse(task.last_audit_at || 0) || 0;
  const lastActivityMs = Math.max(
    Date.parse(task.last_progress_at || 0) || 0,
    Date.parse(task.updated_at || 0) || 0,
    manager.latestTaskSessionFinishMs(task),
  );
  const auditCount = task.audit_count || 0;
  const requiredGapMs = auditCount === 0 ? TASK_AUDIT_IDLE_MS : TASK_AUDIT_REPEAT_MS;
  if (nowMs - Math.max(lastActivityMs, lastAuditMs) < requiredGapMs) return;

  const stewardId = manager.stewardBotId(room, task);
  if (!stewardId) return;

  const steps = Array.isArray(task.steps) ? task.steps : [];
  const currentStep = currentActionableStep(steps);
  const assigneeId = currentStep?.owner || task.owner_bot_id || null;
  const assigneeName = assigneeId && assigneeId !== 'user' ? (platform.actorLabel?.(assigneeId) || assigneeId) : '相关成员';

  if (auditCount >= MAX_TASK_AUDITS) {
    platform.store.save(taskRecords, {
      id: task.id,
      stalled: true,
      stall_reason: '无运行进程且长时间未更新',
      updated_at: nowIso,
    });
    notifyTaskState(platform, room.id, task.id);
    return;
  }

  const nextAudit = auditCount + 1;
  const silentMin = Math.max(1, Math.round((nowMs - lastActivityMs) / 60_000));
  platform.store.save(taskRecords, {
    id: task.id,
    audit_count: nextAudit,
    last_audit_at: nowIso,
    updated_at: nowIso,
  });

  const guidance = `定时活性巡检（${nextAudit}/${MAX_TASK_AUDITS}）：目标「${task.title}」（task_id: ${task.id.slice(0, 8)}，当前负责：${assigneeName}）名下已无任何活进程且静默 ${silentMin} 分钟。请核实进展：若尚未完成请 @${assigneeName} 确认是否遇到卡点或推进执行；若已实际完成请调 update_task(task_id:"${task.id.slice(0, 8)}", status:"completed") 结案；若需暂停等待外部条件请标 status:"waiting"。`;

  manager.enqueueStewardEvent(room, stewardId, {
    id: keyOf('task.audit', task.id, task.revision, nextAudit, nowMs),
    type: 'task.audit',
    task_id: task.id,
    task_title: task.title,
    assignee_id: assigneeId,
    audit_attempt: nextAudit,
    max_audits: MAX_TASK_AUDITS,
    revision: task.revision,
    guidance,
  });
  notifyTaskState(platform, room.id, task.id);
}

export function checkTaskWatchdog(manager, rows, nowMs, nowIso) {
  const { platform } = manager;
  const roomActivitiesCache = new Map();
  const roomTasksCache = new Map();
  const roomOpenPromptsCache = new Map();

  for (const task of rows) {
    const room = platform.store.get('rooms', task.room_id);
    if (!room || room.mode !== 'group' || room.archivedAt) continue;

    if (task.status === 'cancelled') {
      manager.remove(room.id, task.id);
      continue;
    }
    if (task.status === 'completed') {
      cleanupCompleted(manager, room, task, nowMs);
      continue;
    }

    // Locked gates wait patiently for the user; never auto-delete any waiting/active task (BUG-LT-21)!
    if (task.gate?.locked || task.stalled) continue;
    if (platform.deliveries.roomChainState(room.id)?.paused) continue;

    if (!roomOpenPromptsCache.has(room.id)) {
      roomOpenPromptsCache.set(room.id, platform.room?.listOpenPrompts?.(room.id) || []);
    }
    // If the room has an unanswered user prompt, wait patiently for the user instead of auditing
    if (roomOpenPromptsCache.get(room.id).length > 0) continue;

    if (!roomActivitiesCache.has(room.id)) roomActivitiesCache.set(room.id, platform.runtime.roomActivities?.(room.id) || []);
    if (!roomTasksCache.has(room.id)) roomTasksCache.set(room.id, manager.rawForRoom(room.id));
    const allInRoom = roomTasksCache.get(room.id);
    const activeInRoom = allInRoom.filter(t => t.status === 'active');
    if (task.status === 'waiting') {
      auditWaiting(manager, room, task, activeInRoom, nowMs, nowIso);
    } else {
      auditActive(manager, room, task, roomActivitiesCache.get(room.id), activeInRoom, nowMs, nowIso);
    }
  }
}
