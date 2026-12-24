import { sessionRecords } from './executions.mjs';
import { cleanDisplayText, quantizeSilentMs, WORK_QUIET_THRESHOLD_MS } from './task-display.mjs';

const HEAVY_EXEC_THRESHOLD_MS = 6_000;

// Priority strictly favors user-blocking gates, then live working tasks, then active, then waiting/stalled last.
function taskPriority(task) {
  if (task.gate?.locked) return 0;
  if (task.status === 'active' && task.liveness?.state === 'working') return 1;
  if (task.status === 'active' && !task.stalled) return 2;
  if (task.status === 'active' && task.stalled) return 3;
  if (task.status === 'waiting') return 4;
  return 5;
}

export function compareTaskPriority(a, b) {
  const priority = taskPriority(a) - taskPriority(b);
  return priority || String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
}

export function isHeavySession(session, nowMs = Date.now()) {
  if (!session) return false;
  const engine = String(session.engine || '').toLowerCase();
  if (engine && engine !== 'exec') return true;
  if (session.access === 'write') return true;
  const startedMs = Date.parse(session.created_at || 0) || nowMs;
  return (nowMs - startedMs) >= HEAVY_EXEC_THRESHOLD_MS;
}

export function sessionViews(store, sessionIds, liveForTask) {
  const recentIds = sessionIds.length > 24 ? sessionIds.slice(-24) : sessionIds;
  const sessionMap = new Map();
  for (const s of liveForTask) sessionMap.set(s.id, s);
  for (const sid of recentIds) {
    if (sessionMap.has(sid)) continue;
    const s = store.get(sessionRecords, sid);
    if (s) sessionMap.set(s.id, s);
  }
  const orderedIds = [...new Set([...liveForTask.map(s => s.id), ...recentIds])];
  const nowMs = Date.now();
  return orderedIds
    .map(sid => sessionMap.get(sid))
    .filter(Boolean)
    .map(s => ({
      id: s.id,
      engine: s.engine,
      status: s.status,
      is_heavy: isHeavySession(s, nowMs),
      can_continue: Boolean(s.can_continue && !s.authority_revoked && s.control?.state === 'active'),
      workspace: s.workspace?.path || null,
      work_summary: s.work_summary || null,
      exclusive_resource: s.exclusive_resource || null,
      live_progress: s.live_progress || null,
      waiting_reason: s.waiting_reason || null,
      bot_id: s.execution_actor?.id || s.bot_id || null,
      created_at: s.created_at || null,
      updated_at: s.updated_at || s.created_at || null,
    }));
}

function dialogueActivities(task, roomActivities, activeTasks) {
  const stepOwners = new Set((task.steps || []).filter(s => s.status === 'in_progress' && s.owner && s.owner !== 'user').map(s => s.owner));
  const taskActorIds = new Set([
    ...stepOwners,
    ...(task.owner_bot_id ? [task.owner_bot_id] : []),
  ]);
  const activeCount = Array.isArray(activeTasks) ? activeTasks.length : 1;
  // Exclude session-projected phases and background read-only deep-research presence so they never spoof main-task liveness!
  const nonDialoguePhases = new Set(['fast_read', 'session', 'waiting_input', 'planned']);
  return (roomActivities || []).filter(act =>
    !act.internal_deep_discuss && !nonDialoguePhases.has(act.phase) && (
      (act.task_id && act.task_id === task.id)
      || (!act.task_id && act.bot_id && (taskActorIds.has(act.bot_id) || activeCount <= 1))
    ));
}

// A Pi session may stay quiet while a child is producing output.
function sessionSignal(platform, s, nowMs) {
  const silence = platform.exec?.liveSilenceInfo?.(s.id) || null;
  const updatedMs = Date.parse(s.updated_at || s.created_at || 0) || nowMs;
  const createdMs = Date.parse(s.created_at || 0) || nowMs;
  let silentMs = silence ? silence.silentMs : Math.max(0, nowMs - updatedMs);
  let childProg = '';
  if (s.engine === 'pi') {
    const children = platform.executions?.openChildren?.(s.id) || [];
    for (const child of children) {
      const childSilence = platform.exec?.liveSilenceInfo?.(child.id) || null;
      const childUpdatedMs = Date.parse(child.updated_at || child.created_at || 0) || nowMs;
      const childSilentMs = childSilence ? childSilence.silentMs : Math.max(0, nowMs - childUpdatedMs);
      if (childSilentMs < silentMs) {
        silentMs = childSilentMs;
        childProg = cleanDisplayText(child.live_progress || childSilence?.lastActivity || child.work_summary || '', 110);
      } else if (!childProg) {
        childProg = cleanDisplayText(child.live_progress || childSilence?.lastActivity || child.work_summary || '', 110);
      }
    }
  }
  const botId = s.execution_actor?.id || s.owner?.id || s.bot_id || null;
  const workSummary = cleanDisplayText(s.work_summary || '', 90);
  const liveProg = cleanDisplayText(s.live_progress || silence?.lastActivity || childProg || '', 110);
  // Prioritize Bot's clean work_summary over raw cut-off live_progress!
  const displayText = workSummary || liveProg || '运行中';
  const heavy = isHeavySession(s, nowMs);
  const isWorkingSess = !['needs_input', 'awaiting_input'].includes(s.status);
  return {
    silentMs, createdMs, isWorkingSess,
    summary: {
      id: s.id,
      engine: s.engine,
      status: s.status,
      bot_id: botId,
      work_summary: workSummary || null,
      live_progress: liveProg || null,
      display_text: displayText,
      is_heavy: heavy,
      silent_ms: quantizeSilentMs(silentMs),
      started_at: s.created_at || null,
    },
  };
}

function sessionActivity(platform, liveSessions, nowMs) {
  let bestSilentMs = Infinity;
  let bestActivityText = '';
  let bestActorId = null;
  let bestSessionCreatedAt = 0;

  const sessionSummaries = liveSessions.map(s => {
    const { silentMs, createdMs, isWorkingSess, summary } = sessionSignal(platform, s, nowMs);
    if (isWorkingSess && (silentMs < bestSilentMs || (summary.is_heavy && bestSilentMs >= WORK_QUIET_THRESHOLD_MS && silentMs < WORK_QUIET_THRESHOLD_MS))) {
      bestSilentMs = silentMs;
      bestActivityText = summary.display_text;
      bestActorId = summary.bot_id;
      bestSessionCreatedAt = createdMs;
    }
    return summary;
  });
  return { sessionSummaries, bestSilentMs, bestActivityText, bestActorId, bestSessionCreatedAt };
}

export function taskLiveness(platform, task, roomActivities, activeTasks, liveSessions, nowMs) {
  const activeBotActivities = dialogueActivities(task, roomActivities, activeTasks);
  let { sessionSummaries, bestSilentMs, bestActivityText, bestActorId, bestSessionCreatedAt } = sessionActivity(platform, liveSessions, nowMs);
  const hasLiveBot = activeBotActivities.length > 0;
  if (hasLiveBot) {
    const preferredAct = activeBotActivities[0];
    if (!Number.isFinite(bestSilentMs) || bestSilentMs >= WORK_QUIET_THRESHOLD_MS) {
      bestSilentMs = 0;
      const actText = cleanDisplayText(preferredAct?.text || '', 90);
      if (actText) {
        bestActivityText = actText;
        bestActorId = preferredAct?.bot_id || null;
      }
    } else {
      bestSilentMs = Math.min(bestSilentMs, 0);
    }
  }

  const hasNeedsInput = liveSessions.some(s => ['needs_input', 'awaiting_input'].includes(s.status));
  const hasWorkingSession = liveSessions.some(s => !['needs_input', 'awaiting_input'].includes(s.status));
  const hasLiveProcess = liveSessions.length > 0;
  const hasLiveWork = hasLiveProcess || hasLiveBot;

  const lastProgressMs = Date.parse(task.last_progress_at || task.updated_at || task.created_at || 0) || nowMs;
  const silentMs = Number.isFinite(bestSilentMs) ? bestSilentMs : Math.max(0, nowMs - lastProgressMs);

  let state = 'working';
  if (task.status === 'completed') state = 'done';
  else if (task.status === 'cancelled') state = 'cancelled';
  else if (task.gate?.locked) state = 'waiting';
  else if (hasWorkingSession || hasLiveBot) state = silentMs >= WORK_QUIET_THRESHOLD_MS ? 'quiet' : 'working';
  else if (task.status === 'waiting' || hasNeedsInput) state = 'waiting';
  else state = (task.stalled || silentMs >= WORK_QUIET_THRESHOLD_MS) ? 'stalled' : 'idle';

  return {
    state,
    has_live_work: hasLiveWork,
    live_session_count: liveSessions.length,
    silent_ms: quantizeSilentMs(silentMs),
    activity_text: bestActivityText || '',
    active_bot_id: bestActorId,
    latest_session_started_ms: bestSessionCreatedAt,
    live_sessions: sessionSummaries,
    active_bot_ids: [...new Set([
      ...sessionSummaries.map(s => s.bot_id).filter(Boolean),
      ...activeBotActivities.map(a => a.bot_id).filter(Boolean),
    ])],
  };
}
