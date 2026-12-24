import { cleanDisplayText, cleanText, formatShortQuiet, quantizeSilentMs, WORK_QUIET_THRESHOLD_MS } from './task-display.mjs';

export function emptyWorkSummary() {
  return { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null };
}

function visibleSummary({ title, detail, tone = 'warn', live = false, startedAt = null, silentMs = 0, progress = '', railPct = null }) {
  return {
    visible: true,
    tone,
    live,
    title: cleanText(title, 60),
    progress,
    detail: cleanDisplayText(detail, 90),
    started_at: startedAt,
    silent_ms: quantizeSilentMs(silentMs),
    rail_pct: railPct,
  };
}

function goalProgressOf(goal) {
  if (!goal) return { progress: '', railPct: null };
  if (goal.gate?.total) {
    const cur = Math.min(goal.gate.total, goal.gate.current ?? 0);
    return {
      progress: `${cur}/${goal.gate.total}`,
      railPct: Math.max(6, Math.round((cur / goal.gate.total) * 100)),
    };
  }
  if (goal.progress?.total > 1) {
    const done = goal.progress.done ?? 0;
    const total = goal.progress.total;
    const idx = Math.min(total, goal.progress.current_step_index || (done + 1));
    const inProg = goal.progress.current_step_status === 'in_progress' ? 0.45 : 0;
    return {
      progress: goal.status === 'completed' ? `${total}/${total} 阶段` : `阶段 ${idx}/${total}`,
      railPct: goal.status === 'completed' ? 100 : Math.max(8, Math.min(96, Math.round(((done + inProg) / total) * 100))),
    };
  }
  return { progress: '', railPct: goal.status === 'completed' ? 100 : null };
}

function waitingForInput(execution) {
  return ['needs_input', 'awaiting_input'].includes(execution.status);
}

function untrackedSummary(displayed, liveExecutions, activities, actorLabel, liveSilenceInfo) {
  const execution = displayed[0] || liveExecutions[0] || null;
  const activity = activities[0] || null;
  const botId = execution?.execution_actor?.id || execution?.bot_id || activity?.bot_id || null;
  const botName = botId ? (actorLabel(botId) || botId) : '执行中';
  const silence = execution?.execution_ref?.id ? liveSilenceInfo(execution.execution_ref.id) : null;
  const silentMs = silence?.silentMs ?? 0;
  const quiet = execution && silentMs >= WORK_QUIET_THRESHOLD_MS && !activities.length;
  const waiting = execution && waitingForInput(execution);
  const live = !waiting && !quiet;
  const detail = waiting
    ? (execution.waiting_reason || '等待处理')
    : quiet
      ? formatShortQuiet(silentMs)
      : (execution?.work_summary || execution?.live_progress || activity?.text || '处理中');
  const startedAt = Date.parse(execution?.created_at || activity?.started_at || 0) || Date.now();
  return visibleSummary({
    title: displayed.length > 1 ? `${displayed.length} 项进行中` : botName,
    detail,
    tone: live ? 'ok' : 'warn',
    live,
    startedAt: live ? startedAt : null,
    silentMs,
  });
}

function actorDetail(actorLabel, botId, text) {
  const name = botId ? actorLabel(botId) : '';
  return name && !text.startsWith(name) ? `${name} · ${text}` : text;
}

function workingDetail(task, execution, activity, actorLabel) {
  const updated = Date.parse(task.live_summary_updated_at || 0) || 0;
  const latestSession = task.liveness?.latest_session_started_ms || 0;
  const fresh = task.live_summary_scope === 'task' && updated >= latestSession;
  const multipleSessions = (task.liveness?.live_sessions || []).filter(s => s.is_heavy).length > 1;

  // A task-wide synthesis must never be attributed to a single actor.
  if ((fresh || multipleSessions) && task.live_summary) return task.live_summary;
  if (task.liveness?.active_bot_id && task.liveness?.activity_text) {
    const { active_bot_id, activity_text } = task.liveness;
    return active_bot_id === 'user' ? activity_text : actorDetail(actorLabel, active_bot_id, activity_text);
  }
  if (execution) {
    const text = cleanDisplayText(execution.work_summary || execution.live_progress || '运行中', 80);
    return actorDetail(actorLabel, execution.execution_actor?.id || execution.bot_id, text);
  }
  if (task.live_summary) return task.live_summary;
  if (activity) return actorDetail(actorLabel, activity.bot_id, cleanDisplayText(activity.text || '处理中', 80));
  return task.progress?.current_step_title || '推进中';
}

function workingSummary(primary, activeCount, execution, activity, actorLabel) {
  const progress = activeCount > 1 ? {} : goalProgressOf(primary);
  const detail = workingDetail(primary, execution, activity, actorLabel);
  const startedAt = Date.parse(
    execution?.created_at || primary.liveness?.live_sessions?.[0]?.started_at || primary.created_at || 0,
  ) || null;
  return visibleSummary({
    title: activeCount > 1 ? `${activeCount} 条主线并行` : primary.title,
    detail, tone: 'ok', live: true, startedAt, ...progress,
  });
}

function idleTaskSummary(primary, activeCount) {
  const progress = activeCount > 1 ? {} : goalProgressOf(primary);
  const title = primary.title;
  if (primary.status === 'completed') {
    return visibleSummary({ title, detail: '已完成', tone: 'ok', ...progress, railPct: 100 });
  }
  if (primary.status === 'waiting') {
    return visibleSummary({ title, detail: primary.waiting_reason || '等待中', ...progress });
  }
  const silentMs = primary.liveness?.silent_ms || WORK_QUIET_THRESHOLD_MS;
  const quietText = formatShortQuiet(silentMs);
  const detail = primary.audit_count > 0 ? `${quietText} · 核实中` : quietText;
  return visibleSummary({ title, detail, silentMs, ...progress });
}

export function summarizeRoomWork({ tasks, liveExecutions, activities, openPrompts, actorLabel, liveSilenceInfo }) {
  const visibleTasks = tasks.filter(t => t && t.status !== 'cancelled');
  const substantiveActs = (activities || []).filter(a => a.phase !== 'fast_read');
  const sessions = (liveExecutions || []).filter(e => e.execution_ref?.kind === 'session');
  const heavy = sessions.filter(e => e.is_heavy);
  const displayed = heavy.length ? heavy : sessions;

  if (!visibleTasks.length && !sessions.length && !substantiveActs.length && !openPrompts.length) {
    return emptyWorkSummary();
  }

  const activeGoals = visibleTasks.filter(t => t.status === 'active');
  const locked = visibleTasks.find(t => t.gate?.locked);
  if (locked) {
    return visibleSummary({
      title: locked.title,
      detail: locked.gate.reason || locked.waiting_reason || '已完成当前阶段，等你确认',
      ...goalProgressOf(locked),
    });
  }
  if (openPrompts.length) {
    const primary = activeGoals[0] || visibleTasks[0];
    const prompt = openPrompts[0];
    const multiple = activeGoals.length > 1;
    return visibleSummary({
      title: multiple ? `${activeGoals.length} 条主线进行中` : (primary?.title || prompt.sender_name || '等你确认'),
      detail: prompt.title || prompt.preview || '等你确认',
      ...goalProgressOf(multiple ? null : primary),
    });
  }
  if (!visibleTasks.length) {
    return untrackedSummary(displayed, liveExecutions, substantiveActs, actorLabel, liveSilenceInfo);
  }

  const primaryDisplayed = displayed.filter(e => !e.internal_deep_discuss);
  const primaryActs = substantiveActs.filter(a => !a.internal_deep_discuss);
  const workingExecs = primaryDisplayed.filter(execution => {
    if (waitingForInput(execution)) return false;
    const silence = liveSilenceInfo(execution.execution_ref?.id);
    return !silence || silence.silentMs < WORK_QUIET_THRESHOLD_MS;
  });
  const workingTask = visibleTasks.find(t => t.liveness?.state === 'working');
  if (workingTask || workingExecs.length || primaryActs.length) {
    const primary = workingTask || activeGoals[0] || visibleTasks[0];
    return workingSummary(primary, activeGoals.length, workingExecs[0], primaryActs[0], actorLabel);
  }
  return idleTaskSummary(visibleTasks[0], activeGoals.length);
}
