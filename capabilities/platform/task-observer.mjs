import { randomUUID } from 'node:crypto';
import { keyOf } from './contract.mjs';
import { sessionRecords } from './executions.mjs';
import { cleanText } from './task-display.mjs';
import { MAX_STAGES, normalizeIntent } from './task-plan.mjs';
import { taskRecords } from './task-records.mjs';
import { notifyTaskState } from './task-events.mjs';

export function proposeTaskChange(manager, roomId, existing, args, actor) {
  const liveRoomTasks = manager.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status));
  if (!existing && liveRoomTasks.length === 1) existing = liveRoomTasks[0];
  const proposal = {
    id: randomUUID().slice(0, 8),
    room_id: roomId,
    bot_id: actor.id,
    bot_name: manager.platform.actorLabel?.(actor.id) || actor.id,
    task_id: existing?.id || null,
    task_title: existing?.title || cleanText(args.title || '', 100) || null,
    requested_status: typeof args.status === 'string' ? cleanText(args.status, 32) : null,
    intent: typeof args.intent === 'string' ? cleanText(args.intent, 32) : null,
    owner: typeof args.owner === 'string' ? cleanText(args.owner, 64) : null,
    title: args.title ? cleanText(args.title, 100) : null,
    done_criteria: args.done_criteria ? cleanText(args.done_criteria, 240) : null,
    waiting_reason: args.waiting_reason ? cleanText(args.waiting_reason, 200) : null,
    waiting_on: ['user', 'team', 'external'].includes(String(args.waiting_on || '').trim().toLowerCase())
      ? String(args.waiting_on).trim().toLowerCase()
      : null,
    live_summary: args.live_summary ? cleanText(args.live_summary, 140) : null,
    steps: Array.isArray(args.steps) ? args.steps : null,
    step_updates: Array.isArray(args.step_updates) ? args.step_updates : null,
    remove_step_ids: Array.isArray(args.remove_step_ids)
      ? args.remove_step_ids.map(v => String(v || '').trim()).filter(Boolean)
      : null,
    replace_steps: args.replace_steps === true,
    gate: args.gate !== undefined ? args.gate : undefined,
    clear: args.clear === true,
    at: new Date().toISOString(),
  };
  manager.stageProposal(roomId, proposal);
  return {
    staged: true,
    room_id: roomId,
    proposal_id: proposal.id,
    task_id: existing?.id || null,
    message: '已持久化登记你的任务进展与变更建议，并同步进入任务管理与监制待看队列。',
  };
}

// Display-only patch: TaskObserver updates live_summary and milestones only, never formal steps or task status.
// Reject stale revisions so late observer runs never overwrite newer direction.
export function observerPatch(manager, task, { live_summary, milestone, expected_revision }) {
  const revisionStale = expected_revision !== null && expected_revision !== undefined && (task.revision ?? 0) !== expected_revision;
  if (revisionStale) return null;
  const nowIso = new Date().toISOString();
  const cleanedSummary = cleanText(live_summary, 140);
  const cleanedMilestone = cleanText(milestone, 120);
  const patch = { id: task.id };
  let changed = false;

  if (cleanedSummary && cleanedSummary !== task.live_summary) {
    patch.live_summary = cleanedSummary;
    patch.live_summary_scope = 'task';
    patch.live_summary_updated_at = nowIso;
    changed = true;
  }
  if (cleanedMilestone) {
    const nextMilestones = manager.appendMilestone(task, cleanedMilestone, 'progress');
    if (nextMilestones.length !== (task.milestones || []).length || nextMilestones.at(-1)?.text !== (task.milestones || []).at(-1)?.text) {
      patch.milestones = nextMilestones;
      changed = true;
    }
  }

  if (!changed) return null;
  patch.last_progress_at = nowIso;
  patch.updated_at = nowIso;
  return patch;
}

function alertRecipient(manager, task, room, sessionId, watchdogSilence) {
  const { platform } = manager;
  const resolveActiveBot = botId => {
    if (!botId || botId === 'user' || !room.members.includes(botId)) return null;
    const bot = platform.store.get('platform-bots', botId);
    return bot && bot.enabled !== false && !bot.archivedAt ? bot : null;
  };
  if (watchdogSilence) {
    // A silence report identifies one running session. Never substitute a sibling.
    const s = sessionId && platform.store.get(sessionRecords, sessionId);
    if (!s || s.id !== sessionId || s.authority_revoked || s.control?.state !== 'active'
      || s.status !== 'running') return {};
    const rooms = [s.origin_room?.id, s.space?.kind === 'room' && s.space.id].filter(Boolean);
    if (!rooms.length || rooms.some(id => id !== room.id)) return {};
    if (s.task_id ? s.task_id !== task.id : !task.session_ids?.includes(sessionId)) return {};
    if (manager.rawForRoom(room.id).some(t => t.id !== task.id && t.session_ids?.includes(sessionId))) return {};
    return { ownerBot: resolveActiveBot(s.execution_actor?.id || s.owner?.id), resolvedSessionId: sessionId };
  }
  let resolvedSessionId = null;
  let ownerBot = null;
  if (sessionId) {
    const flagged = platform.store.get(sessionRecords, sessionId);
    const belongsToTask = Boolean(flagged && (
      flagged.task_id === task.id
      || (Array.isArray(task.session_ids) && task.session_ids.includes(flagged.id))
    ));
    if (belongsToTask) {
      const actorBot = resolveActiveBot(flagged.execution_actor?.id || flagged.owner?.id);
      if (actorBot) {
        ownerBot = actorBot;
        resolvedSessionId = flagged.id;
      }
    }
  }
  if (!ownerBot) {
    const taskLive = manager.liveSessionsForTask(task);
    for (let i = taskLive.length - 1; i >= 0; i--) {
      const cand = taskLive[i];
      const actorBot = resolveActiveBot(cand.execution_actor?.id || cand.owner?.id);
      if (actorBot) {
        ownerBot = actorBot;
        resolvedSessionId = cand.id;
        break;
      }
    }
  }
  if (!ownerBot) ownerBot = manager.resolveTargetBot(room, task, null);
  return { ownerBot, resolvedSessionId };
}

function enqueueAlert(platform, task, room, ownerBot, alertRecord) {
  const { at: nowIso, target_session_id: resolvedSessionId, severity, kind, summary } = alertRecord;
  const sessionHint = resolvedSessionId ? `（目标会话 session:${resolvedSessionId}）` : '';
  const event = platform.store.save('platform-events', {
    id: keyOf('task.alert', task.id, alertRecord.id),
    kind: 'event',
    type: 'task.alert',
    author: { kind: 'platform', id: 'platform' },
    bot_id: ownerBot.id,
    space: { kind: 'room', id: room.id },
    roomId: room.id,
    time: nowIso,
    task_id: task.id,
    task_title: task.title,
    task_intent: normalizeIntent(task.intent),
    ...(resolvedSessionId ? { target_session_id: resolvedSessionId } : {}),
    session_count: Array.isArray(task.session_ids) ? task.session_ids.length : 0,
    alert: alertRecord,
    guidance: `平台监控在任务「${task.title}」${sessionHint}中发现异常（${kind}/${severity}）：${summary}。此警报仅私下投递给你。请核实该会话最新进展后自行裁决：误报则忽略；轻偏航用 summon_send_input(kind:"steer") 纠偏；确凿死循环或跑偏用 summon_send_input(kind:"steer", interrupt:true) 或 stop_session 止损。`,
  });
  platform.deliveries.enqueue(
    ownerBot.id,
    event,
    [{ id: keyOf('task_observer', task.id), revision: task.revision || 1, kind: 'task_alert' }],
    [],
  );
}

export function publishAlert(manager, task, room, alert, sessionId) {
  const { platform } = manager;
  const nowIso = new Date().toISOString();
  const summary = cleanText(alert?.summary || '', 260);
  if (!summary) return null;
  const severity = alert?.severity === 'critical' ? 'critical' : 'warn';
  const kind = cleanText(alert?.kind || 'drift', 32) || 'drift';
  const source = cleanText(alert?.source || '', 32) || null;
  const suggestedAction = cleanText(alert?.suggested_action || 'inspect', 32) || 'inspect';
  const watchdogSilence = kind === 'stall' && source === 'watchdog_silence';
  const { ownerBot, resolvedSessionId } = alertRecipient(manager, task, room, sessionId, watchdogSilence);
  if (watchdogSilence && !ownerBot) {
    // The raw summary may contain another room's activity. Only disclose the local goal.
    const note = { task_id: task.id, summary: `任务「${task.title}」的停滞告警归属待核查，请先核实会话和负责人。` };
    const lead = room.lead_bot_id;
    if (!lead || lead === 'user' || !room.members.includes(lead)
      || !manager.escalateToSteward(room.id, { ...note, kind: 'stall_review', guidance: note.summary })) {
      // Only proposals are visible to the room's pending governance reader.
      manager.enqueueGovernanceNotice(room.id, { ...note, kind: 'task_proposal' });
    }
    return null;
  }
  const openQuestionId = typeof alert?.open_question_id === 'string' && alert.open_question_id.trim()
    ? alert.open_question_id.trim()
    : null;
  const alertRecord = {
    id: randomUUID().slice(0, 8),
    severity,
    kind,
    ...(source ? { source } : {}),
    summary,
    suggested_action: suggestedAction,
    ...(resolvedSessionId ? { target_session_id: resolvedSessionId } : {}),
    ...(openQuestionId ? { open_question_id: openQuestionId } : {}),
    at: nowIso,
    resolved: false,
  };
  const prevActiveAlerts = Array.isArray(task.active_alerts)
    ? task.active_alerts.filter(a => a && !a.resolved)
    : (task.alert && !task.alert.resolved ? [task.alert] : []);
  const slotKey = resolvedSessionId || '__task__';
  const nextActiveAlerts = [
    ...prevActiveAlerts.filter(a => (a.target_session_id || '__task__') !== slotKey),
    alertRecord,
  ].slice(-12);
  const trackedOqs = [...new Set([
    ...(Array.isArray(task.alert_open_question_ids) ? task.alert_open_question_ids : []),
    ...(task.alert?.open_question_id ? [task.alert.open_question_id] : []),
    ...prevActiveAlerts.map(a => a.open_question_id).filter(Boolean),
    ...(openQuestionId ? [openQuestionId] : []),
  ])].slice(-12);
  const milestones = manager.appendMilestone(task, `观察提示：${summary.slice(0, 80)}`, 'alert');
  platform.store.save(taskRecords, {
    id: task.id,
    alert: alertRecord,
    active_alerts: nextActiveAlerts,
    ...(trackedOqs.length ? { alert_open_question_ids: trackedOqs } : {}),
    milestones,
    updated_at: nowIso,
  });
  if (ownerBot) enqueueAlert(platform, task, room, ownerBot, alertRecord);
  notifyTaskState(platform, room.id, task.id);
  return alertRecord;
}
