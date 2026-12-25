import { keyOf } from './contract.mjs';
import { currentActionableStep } from './task-plan.mjs';
import { taskRecords } from './task-records.mjs';
import { notifyTaskState } from './task-events.mjs';

const TASK_AUDIT_IDLE_MS = 120_000;
const TASK_AUDIT_UNREPORTED_FINISH_MS = 15_000;
const TASK_AUDIT_REPEAT_MS = 180_000;
const STALE_WAITING_AUDIT_MS = 15 * 60_000;
const MAX_TASK_AUDITS = 2;
const COMPLETED_CLEAR_MS = 20_000;
const SESSION_RECONCILE_GRACE_MS = 15_000;
const SILENT_RUNNING_ALERT_MS = 8 * 60_000;
const SILENT_RUNNING_COOLDOWN_MS = 10 * 60_000;
const TERMINAL_OP_STATUSES = new Set(['completed', 'failed', 'stopped', 'cancelled', 'not_submitted', 'unsupported']);
const lastSilentAlertAtMs = new Map(); // sessionId -> timestampMs

function auditSilentRunningSessions(manager, task, nowMs) {
  const { platform } = manager;
  const exec = platform.exec;
  if (!exec?.liveSilenceInfo) return;
  const liveSessions = manager.liveSessionsForTask(task);
  for (const session of liveSessions) {
    if (!session || session.status !== 'running') continue;
    if (Array.isArray(session.pending_input) && session.pending_input.length > 0) continue;
    const isHeavy = Boolean(session.engine && session.engine !== 'exec' && session.engine !== 'pi');
    if (!isHeavy) continue;
    const silence = exec.liveSilenceInfo(session.id);
    if (!silence) continue;
    if (silence.silentMs < SILENT_RUNNING_ALERT_MS) {
      const lastSignalMs = nowMs - silence.silentMs;
      const pool = Array.isArray(task.active_alerts) && task.active_alerts.length
        ? task.active_alerts
        : (task.alert ? [task.alert] : []);
      const hasStaleStall = pool.some(a =>
        a && !a.resolved && a.kind === 'stall' && a.source === 'watchdog_silence' && a.target_session_id === session.id
        && lastSignalMs > (Date.parse(a.at || '') || 0),
      );
      if (hasStaleStall) {
        try { manager.resolveAlert(task.id, { sessionId: session.id, kind: 'stall', source: 'watchdog_silence' }); } catch {}
        lastSilentAlertAtMs.delete(session.id);
      }
      continue;
    }
    const lastAlert = lastSilentAlertAtMs.get(session.id) || 0;
    if (nowMs - lastAlert < SILENT_RUNNING_COOLDOWN_MS) continue;
    lastSilentAlertAtMs.set(session.id, nowMs);
    const silentMin = Math.max(8, Math.round(silence.silentMs / 60_000));
    const tail = silence.lastActivity ? `（最后进展：${String(silence.lastActivity).slice(0, 60)}）` : '';
    try {
      manager.deliverTaskAlert(task.id, {
        severity: 'warn',
        kind: 'stall',
        source: 'watchdog_silence',
        suggested_action: 'inspect',
        summary: `重型会话 ${session.engine}(${session.id.slice(0, 8)}) 已连续 ${silentMin} 分钟无任何进展输出${tail}，可能遭遇上游断连或静默卡死，请检查日志或介入纠偏/重启。`,
      }, { sessionId: session.id });
    } catch {}
  }
  if (lastSilentAlertAtMs.size > 120) {
    for (const [sid, ts] of lastSilentAlertAtMs.entries()) {
      if (nowMs - ts > 60 * 60_000 && !exec.running?.has?.(sid)) lastSilentAlertAtMs.delete(sid);
    }
  }
}

function reconcileStaleRunningSessions(manager, task, nowMs) {
  const { platform } = manager;
  const exec = platform.exec;
  if (!exec?.running || typeof exec.operations !== 'function') return;
  const liveSessions = manager.liveSessionsForTask(task);
  let reconciled = false;
  for (const session of liveSessions) {
    if (!session || session.engine === 'pi') continue;
    const updatedMs = Date.parse(session.updated_at || session.created_at || 0) || nowMs;
    if (nowMs - updatedMs < SESSION_RECONCILE_GRACE_MS) continue;
    if (exec.running.has(session.id) || exec.starting?.has(session.id)) continue;
    const latestOp = exec.operations(session.id)?.at(-1);
    if (!latestOp || !TERMINAL_OP_STATUSES.has(latestOp.status)) continue;
    const facts = exec.factsFor(latestOp);
    try {
      platform.executions.receipt(session.id, latestOp.id, {
        ...facts,
        position: keyOf('reconcile', latestOp.id, latestOp.status),
      });
    } catch {}
    const refreshed = platform.store.get('platform-sessions', session.id);
    if (refreshed && !TERMINAL_OP_STATUSES.has(refreshed.status)) {
      try { platform.executions.saveFacts(session.id, latestOp.id, facts); } catch {}
    }
    reconciled = true;
  }
  if (reconciled) platform.runtime?.wake?.();
}

function latestHeavySessionFinishMs(manager, task) {
  const { platform } = manager;
  const ids = Array.isArray(task.session_ids) ? task.session_ids : [];
  let latest = 0;
  for (const sid of ids) {
    const s = platform.store.get('platform-sessions', sid);
    if (!s || !['completed', 'failed'].includes(s.status)) continue;
    const isHeavy = (s.engine && s.engine !== 'exec') || s.access === 'write';
    if (!isHeavy) continue;
    const ts = Date.parse(s.updated_at || s.created_at || 0) || 0;
    if (ts > latest) latest = ts;
  }
  return latest;
}

function latestPublicBotMessageMs(store, roomId) {
  const row = store.db.prepare(`SELECT created_at FROM records WHERE kind='messages'
    AND json_extract(data,'$.roomId')=?
    AND json_extract(data,'$.senderId') != 'user'
    AND COALESCE(TRIM(json_extract(data,'$.content')), '') != ''
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(roomId);
  return row ? (Date.parse(row.created_at || 0) || 0) : 0;
}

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

export function pendingTaskDelivery(query, roomId, task, platform = null) {
  const sessionSet = new Set(task.session_ids || []);
  const pendingRows = query.all(roomId);
  for (const row of pendingRows) {
    const item = JSON.parse(row.data);
    if (item.room_id !== roomId) continue;
    // Decouple main-task watchdog from background read-only deep research routes!
    if (item.event_id && platform?.runtime?.deepEngineRunner?.ownsEvent?.(roomId, item.event_id)) continue;
    const targetSessionId = item.target?.kind === 'session' ? item.target.id : (item.session_id || null);
    if (targetSessionId) {
      const sess = platform?.store?.get?.('platform-sessions', targetSessionId);
      if (sess?.internal_deep_discuss === true || sess?.delivery_mode === 'silent') continue;
    }
    if (item.task_id === task.id || item.parent_task_id === task.id) return true;
    if (item.target?.kind === 'session' && sessionSet.has(item.target.id)) return true;
    if (item.session_id && sessionSet.has(item.session_id)) return true;
  }
  return false;
}

function cleanupCompleted(manager, room, task, nowMs) {
  if (task.panel_hidden_at) return;
  const lastMs = Math.max(
    Date.parse(task.terminal_at || task.updated_at || 0) || 0,
    manager.latestTaskSessionFinishMs(task),
  );
  if (nowMs - lastMs >= COMPLETED_CLEAR_MS && !manager.taskHasLiveSessions(task)) {
    manager.hideFromPanel(room.id, task.id);
  }
}

function auditWaiting(manager, room, task, activeInRoom, nowMs, nowIso) {
  const { platform } = manager;
  // Wait quietly when explicitly waiting on the user; when waiting on team/external, keep auditing even if another task is active!
  if (task.waiting_on === 'user') return;
  if (activeInRoom.length > 0 && task.waiting_on !== 'team' && task.waiting_on !== 'external') return;
  if ((task.audit_count || 0) >= 1) return;
  const lastMs = Math.max(
    Date.parse(task.last_progress_at || 0) || 0,
    Date.parse(task.updated_at || 0) || 0,
    Date.parse(task.last_audit_at || 0) || 0,
  );
  if (nowMs - lastMs < STALE_WAITING_AUDIT_MS) return;
  if (manager.taskHasLiveSessions(task) || manager.taskHasPendingDeliveries(room.id, task) || manager.roomHasPendingTimeWakeup(room.id, task, nowMs)) return;
  const stewardId = manager.stewardBotId(room, task);
  if (!stewardId) return;
  platform.store.save(taskRecords, { id: task.id, audit_count: 1, last_audit_at: nowIso, updated_at: nowIso });
  const waitHint = task.waiting_on === 'team'
    ? '处于等待同伴接手状态超过 15 分钟'
    : (task.waiting_on === 'external' ? '处于等待外部条件状态超过 15 分钟' : '已搁置在 waiting 超过 15 分钟且无未答确认卡');
  manager.enqueueStewardEvent(room, stewardId, {
    id: keyOf('task.audit', task.id, task.revision, 'waiting', nowMs),
    type: 'task.audit',
    task_id: task.id,
    task_title: task.title,
    revision: task.revision,
    guidance: `搁置目标收口提醒：目标「${task.title}」（task_id: ${task.id.slice(0, 8)}）${waitHint}。若已收官或不再需要，请调用 summon_update_task(task_id:"${task.id.slice(0, 8)}", clear:true) 清理；若仍需继续请推进或告知用户。`,
  });
  notifyTaskState(platform, room.id, task.id);
}

function auditActive(manager, room, task, activities, activeInRoom, nowMs, nowIso) {
  const { platform } = manager;
  reconcileStaleRunningSessions(manager, task, nowMs);
  const liveness = manager.computeTaskLiveness(task, activities, activeInRoom);
  if (liveness.has_live_work) return;
  if (manager.taskHasPendingDeliveries(room.id, task)) return;
  if (manager.roomHasPendingTimeWakeup(room.id, task, nowMs)) return;

  const lastAuditMs = Date.parse(task.last_audit_at || 0) || 0;
  const heavyFinishMs = latestHeavySessionFinishMs(manager, task);
  const lastPublicBotMs = heavyFinishMs > 0 ? latestPublicBotMessageMs(platform.store, room.id) : 0;
  const hasUnreportedHeavyFinish = heavyFinishMs > 0 && heavyFinishMs > lastPublicBotMs;
  const lastActivityMs = Math.max(
    Date.parse(task.last_progress_at || 0) || 0,
    Date.parse(task.updated_at || 0) || 0,
    manager.latestTaskSessionFinishMs(task),
  );
  const auditCount = task.audit_count || 0;
  const requiredGapMs = auditCount === 0
    ? (hasUnreportedHeavyFinish ? TASK_AUDIT_UNREPORTED_FINISH_MS : TASK_AUDIT_IDLE_MS)
    : TASK_AUDIT_REPEAT_MS;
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

  const guidance = hasUnreportedHeavyFinish
    ? `完工未汇报提醒（${nextAudit}/${MAX_TASK_AUDITS}）：目标「${task.title}」（task_id: ${task.id.slice(0, 8)}，当前负责：${assigneeName}）名下重型会话已到达终态且当前已无活跃进程，但群内尚未发出面向用户的新正文回复。请立即核实成果：如已达标直接向用户汇报并结案，如未完则立刻推进下一棒。`
    : `定时活性巡检（${nextAudit}/${MAX_TASK_AUDITS}）：目标「${task.title}」（task_id: ${task.id.slice(0, 8)}，当前负责：${assigneeName}）名下已无任何活进程且静默 ${silentMin} 分钟。请核实进展：若尚未完成请 @${assigneeName} 确认是否遇到卡点或推进执行；若已实际完成请调 summon_update_task(task_id:"${task.id.slice(0, 8)}", status:"completed") 结案；若需暂停等待外部条件请标 status:"waiting"。`;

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
      if (!task.panel_hidden_at) manager.hideFromPanel(room.id, task.id);
      continue;
    }
    if (task.status === 'completed') {
      cleanupCompleted(manager, room, task, nowMs);
      continue;
    }

    // Locked gates wait patiently for the user; never auto-delete any waiting/active task (BUG-LT-21)!
    if (task.gate?.locked || task.stalled) continue;
    if (platform.deliveries.roomChainState(room.id)?.paused) continue;

    // Even if another prompt is awaiting user reply in the room, still monitor live running heavy sessions for 8m silent hangs!
    if (task.status === 'active') {
      auditSilentRunningSessions(manager, task, nowMs);
    }

    // Short-circuit idle waiting tasks BEFORE hitting listOpenPrompts every 500ms!
    if (task.status === 'waiting') {
      if (task.waiting_on === 'user') continue;
      if ((task.audit_count || 0) >= 1) continue;
      const lastWaitingMs = Math.max(
        Date.parse(task.last_progress_at || 0) || 0,
        Date.parse(task.updated_at || 0) || 0,
        Date.parse(task.last_audit_at || 0) || 0,
      );
      if (nowMs - lastWaitingMs < STALE_WAITING_AUDIT_MS) continue;
    }

    if (!roomOpenPromptsCache.has(room.id)) {
      roomOpenPromptsCache.set(room.id, platform.room?.listOpenPrompts?.(room.id) || []);
    }
    // Match open user prompts scoped to this task (or room-wide unlinked prompts) so a prompt for Task A
    // never silences auditing for an independent Task B waiting on team/external!
    const blockingPrompts = roomOpenPromptsCache.get(room.id).filter(p => !p.task_id || p.task_id === task.id);
    if (blockingPrompts.length > 0) continue;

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
