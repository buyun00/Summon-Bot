import { nameOf } from './identity.js';
import { botById, composerKey, isArchivedRoom, ui } from './state.js';

export const LIVE_EXEC_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);

function formatLiveStatusText(raw) {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[。！？!?,，；;…\.]+$/u, '');
  if (!cleaned) return '正在处理中';
  if (/^(正在|等待|准备|已)/.test(cleaned)) return cleaned;
  const sep = /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '';
  return `正在${sep}${cleaned}`;
}

export const WORK_QUIET_THRESHOLD_MS = 75000;
export const WORK_PHASE_RANK = { waiting_input: 5, session: 4, tool: 3, thinking: 2, planned: 1, fast_read: 0 };

export function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatElapsedClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatQuietDuration(ms) {
  const totalSec = Math.max(1, Math.floor((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

export function collectRoomActivityItems(room, members) {
  const seen = new Set(), items = [];
  for (const act of ui.roomActivities || []) {
    const botId = act.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    items.push({
      botId,
      name: nameOf(botId),
      text: act.text || '正在处理中',
      workSummary: act.work_summary || null,
      phase: act.phase || 'thinking',
      ref: act.execution_ref || null,
      startedAt: parseTimestampMs(act.started_at),
      updatedAt: parseTimestampMs(act.updated_at || act.started_at),
    });
  }
  for (const exec of ui.roomExecutions || []) {
    if (!LIVE_EXEC_STATUSES.has(exec.status)) continue;
    const botId = exec.execution_actor?.id || exec.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    const needsInput = ['needs_input', 'awaiting_input'].includes(exec.status);
    const text = needsInput
      ? (exec.pending_requests?.[0]?.question ? `等待输入：${exec.pending_requests[0].question}` : '等待你的输入')
      : formatLiveStatusText(exec.live_progress || exec.work_summary || '正在执行任务');
    items.push({
      botId,
      name: nameOf(botId),
      text,
      workSummary: exec.work_summary || null,
      phase: needsInput ? 'waiting_input' : 'session',
      ref: exec.execution_ref,
      startedAt: parseTimestampMs(exec.created_at),
      updatedAt: parseTimestampMs(exec.updated_at || exec.created_at),
    });
  }
  if (!items.length && room?.id) {
    const opt = ui.optimisticRoomWork?.[room.id];
    if (opt && Date.now() - opt.startedAt <= 12000 && botById(opt.botId)) {
      items.push({
        botId: opt.botId,
        name: nameOf(opt.botId),
        text: room.auto_title_pending ? '正在理解需求并命名群聊' : '正在工作',
        workSummary: null,
        phase: 'thinking',
        ref: null,
        startedAt: opt.startedAt,
        updatedAt: opt.startedAt,
      });
    }
  }
  return items;
}

function workBatchCounts(executions, startedAt) {
  const burstExecs = executions.filter(e => {
    if (LIVE_EXEC_STATUSES.has(e.status)) return true;
    const created = parseTimestampMs(e.created_at);
    const updated = parseTimestampMs(e.updated_at || e.created_at);
    return (created >= startedAt - 10000) || (updated >= startedAt);
  });
  const liveCount = burstExecs.filter(e => LIVE_EXEC_STATUSES.has(e.status)).length;
  const doneCount = burstExecs.filter(e => ['completed', 'failed', 'cancelled', 'stopped'].includes(e.status)).length;
  const totalCount = liveCount + doneCount;
  return { liveCount, doneCount, totalCount };
}

function updateRoomWorkEpoch(roomId, items) {
  const nowMs = Date.now();
  const prev = ui.roomWorkEpoch[roomId];
  const liveExecutions = (ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status));
  const candidateStarts = [
    prev?.startedAt || 0,
    ...items.map(it => it.startedAt),
    ...liveExecutions.map(e => parseTimestampMs(e.created_at)),
  ].filter(ts => ts > 0 && ts <= nowMs + 60000);
  const startedAt = candidateStarts.length ? Math.min(...candidateStarts) : nowMs;

  const signatureText = items.map(it => `${it.botId}:${it.phase}:${it.text}:${it.workSummary || ''}`).join('|');
  const candidateUpdates = [
    prev?.lastUpdateAt || 0,
    ...items.map(it => it.updatedAt),
    ...liveExecutions.map(e => parseTimestampMs(e.updated_at || e.created_at)),
  ].filter(ts => ts > 0 && ts <= nowMs + 60000);
  let lastUpdateAt = candidateUpdates.length ? Math.max(...candidateUpdates) : startedAt;
  if (!prev || prev.signatureText !== signatureText) {
    lastUpdateAt = Math.max(lastUpdateAt, nowMs);
  }

  const { liveCount, doneCount, totalCount } = workBatchCounts(ui.roomExecutions || [], startedAt);
  const prevTotal = prev?.totalCount || 0;
  const prevDone = prev?.doneCount || 0;
  if (totalCount !== prevTotal || doneCount !== prevDone) {
    lastUpdateAt = Math.max(lastUpdateAt, nowMs);
  }

  const hasWaitingInput = items.some(it => it.phase === 'waiting_input');
  const elapsedMs = Math.max(0, nowMs - startedAt);
  const quietMs = Math.max(0, nowMs - lastUpdateAt);
  const isQuiet = !hasWaitingInput && quietMs >= WORK_QUIET_THRESHOLD_MS;

  ui.roomWorkEpoch[roomId] = {
    startedAt,
    lastUpdateAt,
    signatureText,
    totalCount,
    doneCount,
    wasQuiet: isQuiet,
  };
  return { startedAt, lastUpdateAt, elapsedMs, quietMs, hasWaitingInput, isQuiet, liveCount, doneCount, totalCount };
}

export function summarizeRoomWork(room, items) {
  if (!room?.id) return null;
  if (!items.length) {
    delete ui.roomWorkEpoch[room.id];
    return null;
  }
  const { startedAt, lastUpdateAt, elapsedMs, quietMs, hasWaitingInput, isQuiet, liveCount, doneCount, totalCount } =
    updateRoomWorkEpoch(room.id, items);
  const ranked = [...items].sort((a, b) => (WORK_PHASE_RANK[b.phase] ?? 1) - (WORK_PHASE_RANK[a.phase] ?? 1));
  const primary = ranked[0];
  const substantive = ranked.filter(it => it.phase !== 'fast_read');
  const displayItems = substantive.length ? substantive : ranked;
  const actorLabel = displayItems.length > 1 ? `${primary.name} 等 ${displayItems.length} 位` : primary.name;
  const headerText = hasWaitingInput
    ? '等待你的输入'
    : isQuiet
      ? `${primary.name} 等待响应`
      : displayItems.length > 1
        ? `${displayItems.length} 位伙伴工作中`
        : `${primary.name} 工作中`;
  const batchText = totalCount >= 2
    ? (doneCount > 0 ? `${doneCount} / ${totalCount}` : `${liveCount} 项并行`)
    : '';
  const progressPct = totalCount >= 3 && doneCount > 0
    ? Math.max(6, Math.min(96, Math.round((doneCount / totalCount) * 100)))
    : null;

  return {
    primary,
    items: displayItems,
    startedAt,
    lastUpdateAt,
    elapsedMs,
    quietMs,
    hasWaitingInput,
    isQuiet,
    actorLabel,
    headerText,
    batchText,
    progressPct,
    liveCount,
    doneCount,
    totalCount,
  };
}

export function currentRoomWorkState(room) {
  if (!room?.id) return null;
  if (ui.roomId === room.id && ui.roomWorkState && ui.roomWorkState._roomId === room.id) return ui.roomWorkState;
  return room.work_state || null;
}

export function currentRoomTasks(room) {
  if (!room?.id) return [];
  const ws = currentRoomWorkState(room);
  if (ws && Array.isArray(ws.tasks)) {
    return ws.tasks.filter(task => task && task.status !== 'cancelled');
  }
  const raw = (ui.roomId === room.id && Array.isArray(ui.roomTasks))
    ? ui.roomTasks
    : (Array.isArray(room.tasks) ? room.tasks : []);
  return raw.filter(task => task && task.status !== 'cancelled');
}

export function selectedRoomTask(room) {
  const tasks = currentRoomTasks(room);
  if (!tasks.length) return null;
  const preferredId = ui.selectedTaskIdByRoom[composerKey(room.id)];
  if (preferredId) {
    const found = tasks.find(t => t.id === preferredId);
    if (found) return found;
  }
  return tasks[0];
}

export function roomLiveActivities(room) {
  if (!room?.id || isArchivedRoom(room)) return [];
  const hub = window.SummonHub;
  const activeNodeId = hub?.state?.activeNodeId || '';
  const sameNode = !room._nodeId || room._nodeId === activeNodeId;
  if (sameNode && room.id === ui.roomId && ui.view === 'chat' && !ui.creatingRoom) {
    const members = (room.members || []).filter(id => id !== 'user').map(botById).filter(Boolean);
    return collectRoomActivityItems(room, members);
  }
  const seen = new Set(), items = [];
  for (const act of room.activities || []) {
    const botId = act.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    items.push({
      botId,
      name: nameOf(botId),
      text: act.text || '正在处理中',
      workSummary: act.work_summary || null,
      phase: act.phase || 'thinking',
      ref: act.execution_ref || null,
      startedAt: parseTimestampMs(act.started_at),
      updatedAt: parseTimestampMs(act.updated_at || act.started_at),
    });
  }
  if (!items.length && sameNode) {
    const opt = ui.optimisticRoomWork?.[room.id];
    if (opt && Date.now() - opt.startedAt <= 12000 && botById(opt.botId)) {
      items.push({
        botId: opt.botId,
        name: nameOf(opt.botId),
        text: room.auto_title_pending ? '正在理解需求并命名群聊' : '正在工作',
        workSummary: null,
        phase: 'thinking',
        ref: null,
        startedAt: opt.startedAt,
        updatedAt: opt.startedAt,
      });
    }
  }
  return items;
}

export function roomWorkingBotIds(room) {
  const live = ui.streamConnected && !ui.connectionNotice;
  if (!live || !room?.id || isArchivedRoom(room)) return new Set();
  return new Set(roomLiveActivities(room).map(item => item.botId));
}
