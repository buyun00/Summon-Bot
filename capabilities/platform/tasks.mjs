import { randomUUID } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';

export const taskRecords = 'room-tasks';

const TASK_STATUSES = new Set(['active', 'pending_verify', 'waiting', 'completed', 'cancelled']);
const TASK_INTENTS = new Set(['inquiry', 'execute']);
const STEP_STATUSES = new Set(['pending', 'in_progress', 'pending_verify', 'waiting', 'awaiting_user', 'done', 'blocked', 'skipped']);
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'awaiting_input', 'needs_input', 'stopping']);
const WORK_QUIET_THRESHOLD_MS = 120_000;
const TASK_AUDIT_IDLE_MS = 120_000;
const TASK_AUDIT_REPEAT_MS = 180_000;
const MAX_TASK_AUDITS = 2;
const COMPLETED_CLEAR_MS = 20_000;
const REPLIED_AWAITING_CLEAR_MS = 6_000;
const MAX_MILESTONES = 12;

function normalizeIntent(value, fallback = 'inquiry') {
  return TASK_INTENTS.has(value) ? value : fallback;
}

function cleanText(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanDisplayText(value, maxLen = 90) {
  if (typeof value !== 'string') return '';
  const stripped = value
    .replace(/\[([^\]\r\n]+)\]\([^)\r\n]*\)/g, '$1')
    .replace(/\[([^\]\r\n]{1,40})$/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|\s)[-*•]\s+/g, ' ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, maxLen);
}

function cleanErrorSummary(value, maxLen = 80) {
  if (typeof value !== 'string') return '';
  let text = value;
  if (text.includes('#< CLIXML') || text.includes('<Objs ')) {
    const errParts = [...text.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)]
      .map(m => m[1].replace(/_x000D__x000A_/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim())
      .filter(Boolean);
    text = errParts.length
      ? errParts.join(' ')
      : text.replace(/#< CLIXML[\s\S]*/g, '').replace(/<[^>]+>/g, ' ');
  }
  return cleanText(text, maxLen) || '命令执行异常';
}

function normalizeOwner(owner, roomMembers, memberNameMap = null) {
  if (owner == null || owner === '') return null;
  let resolved = typeof owner === 'string'
    ? (owner.trim() === 'user' ? 'user' : owner.trim())
    : owner?.kind === 'user'
      ? 'user'
      : owner?.kind === 'bot' && typeof owner.id === 'string'
        ? owner.id.trim()
        : null;
  if (!resolved) return null;
  if (Array.isArray(roomMembers) && roomMembers.length && !roomMembers.includes(resolved)) {
    const key = resolved.replace(/^@+/, '').trim().toLowerCase();
    const mapped = memberNameMap?.get(key) || null;
    if (mapped && roomMembers.includes(mapped)) {
      resolved = mapped;
    } else {
      return null;
    }
  }
  return resolved;
}

function normalizeStep(raw, index, roomMembers, nowIso, priorStep = null, memberNameMap = null) {
  const id = cleanText(raw?.id || priorStep?.id || `s${index + 1}`, 48) || `s${index + 1}`;
  const title = cleanText(raw?.title ?? priorStep?.title ?? '', 140);
  if (!title) reject('invalid_task', `Step ${id} requires a non-empty title`);
  const status = raw?.status ?? priorStep?.status ?? 'pending';
  if (!STEP_STATUSES.has(status)) reject('invalid_task', `Invalid step status: ${status}`);
  const owner = raw?.owner !== undefined
    ? normalizeOwner(raw.owner, roomMembers, memberNameMap)
    : (priorStep?.owner ?? null);
  const note = raw?.note !== undefined
    ? cleanText(raw.note, 260)
    : (priorStep?.note ?? '');
  const changed = !priorStep || priorStep.status !== status || priorStep.title !== title || priorStep.owner !== owner || priorStep.note !== note;
  return {
    id,
    title,
    owner,
    status,
    ...(note ? { note } : {}),
    updated_at: changed ? nowIso : (priorStep?.updated_at || nowIso),
  };
}

function normalizeGate(raw, prior = null) {
  if (raw === null) return null;
  if (raw === undefined) return prior || null;
  if (typeof raw !== 'object' || Array.isArray(raw)) reject('invalid_task', 'Invalid gate specification');
  const total = Number.isSafeInteger(raw.total) && raw.total > 0 ? raw.total : (prior?.total ?? null);
  const current = Number.isSafeInteger(raw.current) && raw.current >= 0 ? raw.current : (prior?.current ?? 0);
  const every_n = Number.isSafeInteger(raw.every_n) && raw.every_n > 0 ? raw.every_n : (prior?.every_n ?? null);
  let next_at = Number.isSafeInteger(raw.next_at) && raw.next_at > 0 ? raw.next_at : (prior?.next_at ?? null);
  if (next_at == null && every_n != null) {
    next_at = Math.floor(current / every_n) * every_n + every_n;
  }
  const label = raw.label !== undefined ? cleanText(raw.label, 48) : (prior?.label || '');
  const reason = raw.reason !== undefined ? cleanText(raw.reason, 180) : (prior?.reason || '');
  const locked = raw.locked !== undefined ? Boolean(raw.locked) : Boolean(prior?.locked);
  return {
    kind: 'user_approval',
    ...(total != null ? { total } : {}),
    current,
    ...(every_n != null ? { every_n } : {}),
    ...(next_at != null ? { next_at } : {}),
    ...(label ? { label } : {}),
    ...(reason ? { reason } : {}),
    locked,
    ...(locked ? {
      locked_at: prior?.locked ? (prior.locked_at || new Date().toISOString()) : new Date().toISOString(),
      ...(prior?.locked && prior.user_replied_at ? { user_replied_at: prior.user_replied_at } : {}),
    } : {}),
    counted_children: Array.isArray(prior?.counted_children) ? [...prior.counted_children] : [],
  };
}

function normalizeBusinessStatusInput(rawStatus, rawLabel, rawReason, existing = null) {
  const explicitLabel = rawLabel !== undefined ? cleanText(rawLabel, 24) : undefined;
  const explicitReason = rawReason !== undefined ? cleanText(rawReason, 260) : undefined;
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    const implicitStatus = explicitReason && (!existing || !['completed', 'cancelled'].includes(existing.status))
      ? 'waiting'
      : undefined;
    return { status: implicitStatus, status_label: explicitLabel, waiting_reason: explicitReason };
  }
  const text = String(rawStatus).trim();
  const lower = text.toLowerCase();
  if (lower === 'stopped') {
    return { status: 'cancelled', status_label: explicitLabel, waiting_reason: explicitReason };
  }
  if (TASK_STATUSES.has(lower)) {
    return { status: lower, status_label: explicitLabel, waiting_reason: explicitReason };
  }
  if (lower === 'awaiting_user') {
    return { status: 'waiting', status_label: explicitLabel || '等你确认', waiting_reason: explicitReason };
  }
  if (lower === 'cooling_down') {
    return {
      status: 'waiting',
      status_label: explicitLabel || (explicitReason ? cleanText(explicitReason, 20) : '等待中'),
      waiting_reason: explicitReason,
    };
  }
  return {
    status: 'waiting',
    status_label: explicitLabel || cleanText(text, 24),
    waiting_reason: explicitReason,
  };
}

function deriveStatus(explicitStatus, steps, existingStatus = null, stepsChangedToActive = false) {
  if (explicitStatus === 'cancelled') return 'cancelled';
  if (explicitStatus === 'completed') return 'completed';
  if (explicitStatus === 'pending_verify') return 'pending_verify';
  if (explicitStatus === 'waiting') return 'waiting';
  const hasActionable = steps.some(s => s.status === 'in_progress' || s.status === 'pending');
  const hasVerify = steps.some(s => s.status === 'pending_verify');
  const hasWaiting = steps.some(s => s.status === 'waiting' || s.status === 'awaiting_user' || s.status === 'blocked');
  const allClosed = steps.length > 0 && steps.every(s => s.status === 'done' || s.status === 'skipped');
  if (allClosed) return 'completed';
  if (explicitStatus === 'active') {
    if (!hasActionable) return hasVerify ? 'pending_verify' : hasWaiting ? 'waiting' : 'completed';
    return 'active';
  }
  if (existingStatus === 'waiting' && !stepsChangedToActive) return 'waiting';
  if (hasVerify && !hasActionable) return 'pending_verify';
  if (hasWaiting && !steps.some(s => s.status === 'in_progress')) return 'waiting';
  if (hasActionable) return 'active';
  return hasWaiting ? 'waiting' : 'completed';
}

function currentActionableStep(steps = []) {
  return steps.find(s => s.status === 'in_progress')
    || steps.find(s => s.status === 'pending_verify')
    || steps.find(s => s.status === 'pending')
    || steps.find(s => s.status === 'waiting' || s.status === 'awaiting_user')
    || steps.find(s => s.status === 'blocked')
    || null;
}

function taskPriority(task) {
  if (task.gate?.locked || (task.status === 'waiting' && task.has_prompt && !task.user_replied_at) || task.stalled) return 0;
  if (task.status === 'active' && !task.runtime_status) return 1;
  if (task.status === 'pending_verify') return 2;
  if (task.status === 'active' && task.runtime_status) return 3;
  if (task.status === 'waiting') return 4;
  return 5;
}

function formatShortQuiet(ms) {
  const min = Math.max(1, Math.floor(ms / 60_000));
  if (min < 60) return `${min} 分钟没动静`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分没动静` : `${h} 小时没动静`;
}

function quantizeSilentMs(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return 0;
  return Math.floor(ms / 60_000) * 60_000;
}

export class TaskManager {
  constructor(platform) {
    this.platform = platform;
    this.migrated = false;
    const pendingRoom = `CASE WHEN json_extract(data,'$.event.space.kind')='room' THEN json_extract(data,'$.event.space.id')
      ELSE json_extract(data,'$.event.roomId') END`;
    platform.store.db.exec(`CREATE INDEX IF NOT EXISTS room_tasks_room ON records(json_extract(data,'$.room_id'),created_at) WHERE kind='room-tasks';
      CREATE INDEX IF NOT EXISTS task_session ON records(json_extract(data,'$.task_id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS task_room_delivery ON records((${pendingRoom})) WHERE kind='platform-deliveries'
        AND json_extract(data,'$.status') IN ('pending','received','unknown');
      CREATE INDEX IF NOT EXISTS task_handoffs ON records(json_extract(data,'$.taskId'),json_extract(data,'$.roomId'),created_at)
        WHERE kind='messages' AND json_extract(data,'$.taskId') IS NOT NULL`);
    this.pendingDelivery = platform.store.db.prepare(`SELECT 1 FROM records INDEXED BY task_room_delivery WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','received','unknown') AND (${pendingRoom})=? LIMIT 1`);
    this.roomPendingDeliveries = platform.store.db.prepare(`SELECT data FROM records INDEXED BY task_room_delivery
      WHERE kind='platform-deliveries' AND json_extract(data,'$.status') IN ('pending','received','unknown') AND (${pendingRoom})=?`);
    this.coolingSessions = platform.store.db.prepare(`SELECT id FROM records INDEXED BY session_status
      WHERE kind='platform-sessions' AND json_extract(data,'$.status')='cooling_down'`);
    const times = "json_extract(data,'$.updated_at') AS updated,json_extract(data,'$.created_at') AS created";
    this.taskSessionTimes = platform.store.db.prepare(`SELECT ${times} FROM records
      WHERE kind='platform-sessions' AND json_extract(data,'$.task_id')=?
      UNION ALL SELECT ${times} FROM json_each(?) AS linked JOIN records ON records.kind='platform-sessions' AND records.id=linked.value`);
    this.watchdogTasks = platform.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND (json_extract(data,'$.status') IN ('active','pending_verify','completed','cancelled') OR json_extract(data,'$.stalled')
        OR (json_extract(data,'$.status')='waiting' AND json_extract(data,'$.has_prompt') AND json_extract(data,'$.user_replied_at') IS NOT NULL))
      ORDER BY created_at,rowid`);
  }

  ensureMigrated() {
    if (this.migrated || !this.platform?.store) return;
    this.migrated = true;
    try {
      const nowIso = new Date().toISOString();
      for (const task of this.platform.store.list(taskRecords)) {
        if (task.status === 'stopped' || task.status === 'cancelled' || task.auto_created === true) {
          this.platform.store.remove(taskRecords, task.id);
          continue;
        }
        const patch = { id: task.id };
        let dirty = false;
        if (task.status === 'awaiting_user') {
          patch.status = 'waiting';
          patch.status_label = task.status_label || '等你确认';
          patch.steps = (task.steps || []).map(s => (s.status === 'awaiting_user' ? { ...s, status: 'waiting' } : s));
          dirty = true;
        } else if (task.status === 'cooling_down') {
          patch.status = 'active';
          dirty = true;
        } else if (task.status === 'completed' && Array.isArray(task.steps) && task.steps.some(s => ['in_progress', 'pending', 'pending_verify'].includes(s.status))) {
          patch.steps = task.steps.map(s => (['in_progress', 'pending', 'pending_verify'].includes(s.status) ? { ...s, status: 'done', updated_at: nowIso } : s));
          dirty = true;
        }
        if (task.parent_id === undefined) { patch.parent_id = null; dirty = true; }
        if (task.gate === undefined) { patch.gate = null; dirty = true; }
        if (dirty) this.platform.store.save(taskRecords, patch);
      }
    } catch {}
  }

  stewardBotId(room, task = null) {
    if (room?.lead_bot_id && room.members?.includes(room.lead_bot_id)) return room.lead_bot_id;
    return task?.owner_bot_id || null;
  }

  isStewardActor(room, actor, task = null) {
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (actor.kind !== 'bot') return false;
    const steward = this.stewardBotId(room, task);
    if (!steward) return true;
    return actor.id === steward;
  }

  get(taskId) {
    this.ensureMigrated();
    if (!taskId) return null;
    return this.platform.store.get(taskRecords, taskId) || null;
  }

  rawForRoom(roomId) {
    this.ensureMigrated();
    if (!roomId) return [];
    return this.platform.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND json_extract(data,'$.room_id')=? ORDER BY created_at,rowid`).all(roomId).map(row => JSON.parse(row.data));
  }

  descendantIds(roomId, rootId) {
    const all = this.rawForRoom(roomId);
    const byParent = new Map();
    for (const item of all) {
      if (!item.parent_id) continue;
      const list = byParent.get(item.parent_id) || [];
      list.push(item.id);
      byParent.set(item.parent_id, list);
    }
    const result = [rootId];
    const visited = new Set(result);
    for (let i = 0; i < result.length; i++) {
      for (const childId of byParent.get(result[i]) || []) {
        if (visited.has(childId)) continue;
        visited.add(childId);
        result.push(childId);
      }
    }
    return result;
  }

  liveSessionsForTask(task, activeSessions = null) {
    const linked = Array.isArray(task.session_ids) ? task.session_ids : [];
    if (Array.isArray(activeSessions)) {
      const linkedSet = linked.length ? new Set(linked) : null;
      const seen = new Set();
      const out = [];
      for (const s of activeSessions) {
        if (!s || seen.has(s.id)) continue;
        if (!LIVE_SESSION_STATUSES.has(s.status) || s.authority_revoked || s.control?.state !== 'active') continue;
        if (s.task_id !== task.id && !(linkedSet && linkedSet.has(s.id))) continue;
        seen.add(s.id);
        out.push(s);
      }
      return out;
    }
    const rows = this.platform.store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
      AND json_extract(data,'$.status') IN (${[...LIVE_SESSION_STATUSES].map(() => '?').join(',')})
      AND NOT COALESCE(json_extract(data,'$.authority_revoked'),0) AND json_extract(data,'$.control.state')='active'
      AND (json_extract(data,'$.task_id')=? OR id IN (SELECT value FROM json_each(?)))`)
      .all(...LIVE_SESSION_STATUSES, task.id, JSON.stringify(linked));
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const s = JSON.parse(row.data);
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }

  memberNameMapForRoom(room) {
    const map = new Map();
    for (const memberId of room?.members || []) {
      if (!memberId || memberId === 'user') continue;
      const label = this.platform.actorLabel?.(memberId);
      if (label && typeof label === 'string') {
        const key = label.trim().toLowerCase();
        if (key && !map.has(key)) map.set(key, memberId);
      }
      const shortKey = memberId.slice(0, 8).toLowerCase();
      if (!map.has(shortKey)) map.set(shortKey, memberId);
    }
    return map;
  }

  computeTaskLiveness(task, roomActivities = [], activeLeafTasks = null, precomputedLive = null) {
    const nowMs = Date.now();
    const liveSessions = Array.isArray(precomputedLive) ? precomputedLive : this.liveSessionsForTask(task);
    const room = this.platform.store.get('rooms', task.room_id);
    const stewardId = this.stewardBotId(room, task);
    const hasPendingVerify = task.status === 'pending_verify' || (task.steps || []).some(s => s.status === 'pending_verify');
    const stepOwners = new Set((task.steps || []).filter(s => s.status === 'in_progress' && s.owner && s.owner !== 'user').map(s => s.owner));
    const taskActorIds = new Set([
      ...stepOwners,
      ...(task.owner_bot_id ? [task.owner_bot_id] : []),
      ...(hasPendingVerify && stewardId ? [stewardId] : []),
    ]);
    const botTaskCount = new Map();
    if (Array.isArray(activeLeafTasks)) {
      for (const t of activeLeafTasks) {
        const ids = new Set([
          ...(t.owner_bot_id && t.owner_bot_id !== 'user' ? [t.owner_bot_id] : []),
          ...(t.steps || []).filter(s => s.status === 'in_progress' && s.owner && s.owner !== 'user').map(s => s.owner),
        ]);
        for (const id of ids) botTaskCount.set(id, (botTaskCount.get(id) || 0) + 1);
      }
    }
    const activeBotActivities = (roomActivities || []).filter(act =>
      act.phase !== 'fast_read' && (
        (act.task_id && act.task_id === task.id)
        || (!act.task_id && act.bot_id && taskActorIds.has(act.bot_id) && (botTaskCount.get(act.bot_id) || 1) <= 1)
      ));

    let bestSilentMs = Infinity;
    let bestActivityText = '';
    let bestActorId = null;
    const sessionSummaries = liveSessions.map(s => {
      const silence = this.platform.exec?.liveSilenceInfo?.(s.id) || null;
      const updatedMs = Date.parse(s.updated_at || s.created_at || 0) || nowMs;
      const silentMs = silence ? silence.silentMs : Math.max(0, nowMs - updatedMs);
      const botId = s.execution_actor?.id || s.owner?.id || s.bot_id || null;
      if (silentMs < bestSilentMs) {
        bestSilentMs = silentMs;
        bestActivityText = cleanDisplayText(s.live_progress || silence?.lastActivity || s.work_summary || '', 110);
        bestActorId = botId;
      }
      return {
        id: s.id,
        engine: s.engine,
        status: s.status,
        bot_id: botId,
        work_summary: s.work_summary || null,
        live_progress: cleanDisplayText(s.live_progress || silence?.lastActivity || '', 110) || null,
        silent_ms: quantizeSilentMs(silentMs),
        started_at: s.created_at || null,
      };
    });

    const hasCooling = liveSessions.some(s => s.status === 'cooling_down');
    const hasNeedsInput = liveSessions.some(s => ['needs_input', 'awaiting_input'].includes(s.status));
    const hasLiveProcess = liveSessions.length > 0;
    const hasLiveBot = activeBotActivities.length > 0;
    const hasLiveWork = hasLiveProcess || hasLiveBot;

    if (!hasLiveProcess && hasLiveBot) {
      bestSilentMs = 0;
      const preferredAct = (hasPendingVerify && stewardId
        ? activeBotActivities.find(a => a.bot_id === stewardId)
        : null) || activeBotActivities[0];
      bestActivityText = cleanDisplayText(preferredAct?.text || '', 110);
      bestActorId = preferredAct?.bot_id || null;
    }
    const lastProgressMs = Date.parse(task.last_progress_at || task.updated_at || task.created_at || 0) || nowMs;
    const silentMs = Number.isFinite(bestSilentMs) ? bestSilentMs : Math.max(0, nowMs - lastProgressMs);

    let state = 'working';
    if (task.status === 'completed') state = 'done';
    else if (task.status === 'cancelled') state = 'cancelled';
    else if (task.gate?.locked || task.status === 'waiting' || hasCooling || hasNeedsInput) state = 'waiting';
    else if (task.status === 'pending_verify') state = hasLiveWork ? 'working' : 'waiting';
    else if (hasLiveWork) state = silentMs >= WORK_QUIET_THRESHOLD_MS ? 'quiet' : 'working';
    else state = (task.stalled || silentMs >= WORK_QUIET_THRESHOLD_MS) ? 'stalled' : 'idle';

    return {
      state,
      has_live_work: hasLiveWork,
      live_session_count: liveSessions.length,
      silent_ms: quantizeSilentMs(silentMs),
      activity_text: bestActivityText || cleanDisplayText(task.live_summary || '', 110),
      active_bot_id: bestActorId,
      live_sessions: sessionSummaries,
      active_bot_ids: [...new Set([
        ...sessionSummaries.map(s => s.bot_id).filter(Boolean),
        ...activeBotActivities.map(a => a.bot_id).filter(Boolean),
      ])],
    };
  }

  listForRoom(roomId) {
    const raw = this.rawForRoom(roomId);
    if (!raw.length) return [];
    const activities = this.platform.runtime?.roomActivities?.(roomId) || [];
    const activeLeaves = this.activeLeafTasksOf(raw);
    return raw
      .map(task => this.view(task, activities, activeLeaves))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = taskPriority(a);
        const pb = taskPriority(b);
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      });
  }

  activeLeafTasksOf(rawTasks) {
    const active = (rawTasks || []).filter(t => ['active', 'pending_verify'].includes(t.status));
    const parentIds = new Set(active.map(t => t.parent_id).filter(Boolean));
    const leaves = active.filter(t => !parentIds.has(t.id));
    return leaves.length ? leaves : active;
  }

  view(taskOrId, roomActivities = null, activeLeafTasks = null, activeSessions = null) {
    const task = typeof taskOrId === 'string' ? this.get(taskOrId) : taskOrId;
    if (!task) return null;
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const total = steps.length;
    const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length;
    const active = currentActionableStep(steps);
    const activeIndex = active ? steps.findIndex(s => s.id === active.id) + 1 : total;
    const sessionIds = Array.isArray(task.session_ids) ? task.session_ids : [];
    const liveForTask = this.liveSessionsForTask(task, activeSessions);
    const recentIds = sessionIds.length > 24 ? sessionIds.slice(-24) : sessionIds;
    const sessionMap = new Map();
    for (const s of liveForTask) sessionMap.set(s.id, s);
    for (const sid of recentIds) {
      if (sessionMap.has(sid)) continue;
      const s = this.platform.store.get(sessionRecords, sid);
      if (s) sessionMap.set(s.id, s);
    }
    const orderedIds = [...new Set([...liveForTask.map(s => s.id), ...recentIds])];
    const sessions = orderedIds
      .map(sid => sessionMap.get(sid))
      .filter(Boolean)
      .map(s => ({
        id: s.id,
        engine: s.engine,
        status: s.status,
        can_continue: Boolean(s.can_continue && !s.authority_revoked && s.control?.state === 'active'),
        workspace: s.workspace?.path || null,
        work_summary: s.work_summary || null,
        live_progress: s.live_progress || null,
        cooldown_until: s.cooldown_until || null,
        waiting_reason: s.waiting_reason || null,
        bot_id: s.execution_actor?.id || s.bot_id || null,
        updated_at: s.updated_at || s.created_at || null,
      }));
    const liveCooling = sessions.find(s => s.status === 'cooling_down') || null;
    const runtime_status = liveCooling ? 'cooling_down' : null;
    const cooldown_until = liveCooling?.cooldown_until || null;
    const runtime_reason = liveCooling?.waiting_reason || null;
    const activities = roomActivities ?? (this.platform.runtime?.roomActivities?.(task.room_id, activeSessions) || []);
    const liveness = this.computeTaskLiveness(task, activities, activeLeafTasks, liveForTask);
    const status_label = task.gate?.locked
      ? '等你确认'
      : task.status === 'pending_verify'
        ? '待核实'
        : (task.status_label || (task.status === 'waiting' && task.has_prompt ? '等你确认' : null));
    return {
      ...task,
      kind: 'task',
      parent_id: task.parent_id ?? null,
      gate: task.gate ?? null,
      intent: normalizeIntent(task.intent),
      status_label,
      runtime_status,
      runtime_reason,
      liveness,
      session_ids: sessionIds,
      sessions,
      handoffs: this.listHandoffs(task.id, task.room_id),
      milestones: Array.isArray(task.milestones) ? task.milestones : [],
      live_summary: task.live_summary || '',
      alert: task.alert || null,
      cooldown_until,
      waiting_reason: task.gate?.locked ? (task.gate.reason || task.waiting_reason || '已到达阶段确认点') : (task.waiting_reason || runtime_reason || null),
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

  buildWorkState(roomId, context = { actor: { kind: 'user', id: 'user' } }, shared = null) {
    const room = this.platform.store.get('rooms', roomId);
    const stop_epoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (!room || room.archivedAt) {
      return { stop_epoch, tasks: [], live_executions: [], active_wakeups: [], summary: { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null } };
    }
    const activeSessions = shared?.activeSessions || null;
    const activities = shared?.activities || this.platform.runtime?.roomActivities?.(roomId, activeSessions) || [];
    const raw = this.rawForRoom(roomId).filter(t => t.status !== 'cancelled');
    const activeLeaves = this.activeLeafTasksOf(raw);
    const tasks = raw
      .map(t => this.view(t, activities, activeLeaves, activeSessions))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = taskPriority(a);
        const pb = taskPriority(b);
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      });

    const live_executions = this.platform.executions?.roomLiveViews?.({ kind: 'room', id: roomId }, context, shared) || [];
    const active_wakeups = (this.platform.deliveries?.listRoomTimeWakeups?.(roomId) || []).map(w => ({
      ...w,
      bot_name: this.platform.actorLabel?.(w.bot_id) || w.bot_id,
    }));

    const summary = this.deriveWorkSummary(room, tasks, live_executions, activities);
    return {
      stop_epoch,
      tasks,
      live_executions,
      active_wakeups,
      summary,
    };
  }

  deriveWorkSummary(room, tasks, liveExecutions, activities) {
    const visibleTasks = tasks.filter(t => !(t.status === 'waiting' && t.has_prompt && t.user_replied_at));
    const substantiveActs = (activities || []).filter(a => a.phase !== 'fast_read');
    if (!visibleTasks.length && !liveExecutions.length && !substantiveActs.length) {
      return { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null };
    }

    if (!visibleTasks.length) {
      const sessionExecs = liveExecutions.filter(e => e.execution_ref?.kind === 'session');
      const primaryExec = sessionExecs[0] || liveExecutions[0] || null;
      const primaryAct = substantiveActs[0] || null;
      const botId = primaryExec?.execution_actor?.id || primaryExec?.bot_id || primaryAct?.bot_id || null;
      const botName = botId ? (this.platform.actorLabel?.(botId) || botId) : '执行中';
      const silence = primaryExec?.execution_ref?.id ? this.platform.exec?.liveSilenceInfo?.(primaryExec.execution_ref.id) : null;
      const silentMs = silence?.silentMs ?? 0;
      const isQuiet = Boolean(primaryExec && silentMs >= WORK_QUIET_THRESHOLD_MS);
      const isWaiting = Boolean(primaryExec && ['cooling_down', 'needs_input', 'awaiting_input'].includes(primaryExec.status));
      const detail = isWaiting
        ? (primaryExec.waiting_reason || '等待处理')
        : isQuiet
          ? formatShortQuiet(silentMs)
          : (primaryExec?.live_progress || primaryExec?.work_summary || primaryAct?.text || '处理中');
      const startedAt = Date.parse(primaryExec?.created_at || primaryAct?.started_at || 0) || Date.now();
      return {
        visible: true,
        tone: (isWaiting || isQuiet) ? 'warn' : 'ok',
        live: !isWaiting && !isQuiet,
        title: liveExecutions.length > 1 ? `${liveExecutions.length} 项进行中` : botName,
        progress: '',
        detail: cleanDisplayText(detail, 80),
        started_at: startedAt,
        silent_ms: quantizeSilentMs(silentMs),
        rail_pct: null,
      };
    }

    const parentIds = new Set(visibleTasks.map(t => t.parent_id).filter(Boolean));
    const roots = visibleTasks.filter(t => !t.parent_id);
    const leaves = visibleTasks.filter(t => !parentIds.has(t.id));
    const displayLeaves = leaves.length ? leaves : visibleTasks;
    const lockedParent = roots.find(r => r.gate?.locked) || visibleTasks.find(t => t.gate?.locked) || null;
    const primaryLeaf = displayLeaves[0];
    const primaryParent = primaryLeaf?.parent_id ? visibleTasks.find(t => t.id === primaryLeaf.parent_id) : (roots.length === 1 ? roots[0] : null);

    if (lockedParent) {
      const g = lockedParent.gate;
      const prog = g?.total ? `${g.current ?? 0}/${g.total}` : '';
      const pct = g?.total ? Math.min(100, Math.round(((g.current ?? 0) / g.total) * 100)) : null;
      return {
        visible: true,
        tone: 'warn',
        live: false,
        title: lockedParent.title,
        progress: prog,
        detail: cleanText(g.reason || lockedParent.waiting_reason || '已完成当前阶段，等你确认', 80),
        started_at: null,
        silent_ms: 0,
        rail_pct: pct,
      };
    }

    const boundSessionIds = new Set(displayLeaves.flatMap(t => t.session_ids || []));
    const unboundLiveSessionWorking = liveExecutions.some(e => {
      if (e.execution_ref?.kind !== 'session') return false;
      if (e.task_id || boundSessionIds.has(e.execution_ref.id)) return false;
      if (['cooling_down', 'needs_input', 'awaiting_input'].includes(e.status)) return false;
      const silence = this.platform.exec?.liveSilenceInfo?.(e.execution_ref.id);
      return !silence || silence.silentMs < WORK_QUIET_THRESHOLD_MS;
    });
    const anyLive = displayLeaves.some(t => t.liveness?.state === 'working') || unboundLiveSessionWorking;
    const anyWaiting = displayLeaves.some(t => t.liveness?.state === 'waiting' || t.status === 'waiting' || t.status === 'pending_verify');
    const anyQuietOrStalled = displayLeaves.some(t => ['quiet', 'stalled'].includes(t.liveness?.state));
    const tone = anyLive ? 'ok' : (anyWaiting || anyQuietOrStalled) ? 'warn' : (primaryLeaf?.status === 'completed' ? 'ok' : 'warn');

    let title = primaryParent ? primaryParent.title : primaryLeaf.title;
    let progress = '';
    let railPct = null;
    if (primaryParent?.gate?.total) {
      const cur = Math.min(primaryParent.gate.total, (primaryParent.gate.current ?? 0) + (primaryLeaf && primaryLeaf.id !== primaryParent.id && primaryLeaf.status !== 'completed' ? 1 : 0));
      progress = `${cur}/${primaryParent.gate.total}`;
      railPct = Math.max(6, Math.round((cur / primaryParent.gate.total) * 100));
    } else if (displayLeaves.length > 1 && !primaryParent) {
      title = `${displayLeaves.length} 项进行中`;
    } else if (primaryLeaf?.progress?.total > 1) {
      progress = `${primaryLeaf.progress.done}/${primaryLeaf.progress.total}`;
      railPct = primaryLeaf.status === 'completed' ? 100 : Math.max(8, Math.round((primaryLeaf.progress.done / primaryLeaf.progress.total) * 100));
    }

    let detail = '';
    if (displayLeaves.length > 1 && !primaryParent) {
      detail = displayLeaves.slice(0, 3).map(t => t.title).join(' · ');
    } else if (primaryLeaf.status === 'completed') {
      detail = '已完成';
      railPct = 100;
    } else if (primaryLeaf.status === 'pending_verify') {
      detail = `${primaryLeaf.title} · 待核实`;
    } else if (primaryLeaf.status === 'waiting') {
      detail = primaryLeaf.waiting_reason || primaryLeaf.status_label || '等待中';
    } else if (primaryLeaf.liveness?.state === 'stalled' || primaryLeaf.liveness?.state === 'quiet') {
      const quietText = formatShortQuiet(primaryLeaf.liveness.silent_ms || WORK_QUIET_THRESHOLD_MS);
      detail = primaryLeaf.audit_count > 0 ? `${quietText} · 核实中` : quietText;
    } else {
      const currentStepPendingVerify = primaryLeaf.progress?.current_step_status === 'pending_verify';
      const ownerId = primaryLeaf.liveness?.active_bot_id
        || (currentStepPendingVerify ? this.stewardBotId(room, primaryLeaf) : null)
        || primaryLeaf.progress?.current_step_owner
        || primaryLeaf.owner_bot_id;
      const ownerName = ownerId && ownerId !== 'user' ? this.platform.actorLabel?.(ownerId) : '';
      const rawAct = primaryLeaf.liveness?.activity_text || primaryLeaf.live_summary || primaryLeaf.progress?.current_step_title || primaryLeaf.title;
      const act = cleanDisplayText(rawAct, 80);
      detail = ownerName && !act.startsWith(ownerName) ? `${ownerName} · ${act}` : act;
    }

    const startedMs = Date.parse(primaryLeaf.created_at || 0) || null;
    const minSilentMs = Math.min(...displayLeaves.map(t => t.liveness?.silent_ms ?? 0));
    return {
      visible: true,
      tone,
      live: anyLive,
      title: cleanText(title, 60),
      progress,
      detail: cleanDisplayText(detail, 90),
      started_at: anyLive ? startedMs : null,
      silent_ms: Number.isFinite(minSilentMs) ? minSilentMs : 0,
      rail_pct: railPct,
    };
  }

  listHandoffs(taskId, roomId) {
    if (!taskId || !roomId) return [];
    const rows = this.platform.store.db.prepare(`
      SELECT data FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.taskId')=?
        AND COALESCE(TRIM(json_extract(data,'$.content')), '') = ''
        AND COALESCE(TRIM(json_extract(data,'$.details')), '') != ''
        AND json_array_length(COALESCE(json_extract(data,'$.attachments'), '[]')) = 0
        AND json_extract(data,'$.prompt') IS NULL
        AND json_extract(data,'$.promptResponse') IS NULL
      ORDER BY created_at DESC, rowid DESC LIMIT 30
    `).all(roomId, taskId);
    return rows.reverse().map(row => {
      const m = JSON.parse(row.data);
      const bot = m.senderId && m.senderId !== 'user' && m.senderId !== 'system'
        ? this.platform.store.get('platform-bots', m.senderId)
        : null;
      return {
        id: m.id,
        sender_id: m.senderId,
        sender_name: m.senderName || bot?.name || m.senderId,
        details: m.details,
        mentions: Array.isArray(m.mentions) ? m.mentions : [],
        created_at: m.createdAt || null,
      };
    });
  }

  findBySession(sessionId) {
    if (!sessionId) return null;
    const session = this.platform.store.get(sessionRecords, sessionId);
    if (session?.task_id) {
      const direct = this.get(session.task_id);
      if (direct) return direct;
    }
    return this.platform.store.list(taskRecords).find(task =>
      Array.isArray(task.session_ids) && task.session_ids.includes(sessionId),
    ) || null;
  }

  findLockedGateForRoom(roomId, taskId = null) {
    if (!roomId) return null;
    const all = this.rawForRoom(roomId);
    if (!all.length) return null;
    if (taskId) {
      const byId = new Map(all.map(t => [t.id, t]));
      let cur = byId.get(taskId) || null;
      const seen = new Set();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.gate?.locked) return cur;
        cur = cur.parent_id ? byId.get(cur.parent_id) : null;
      }
      return null;
    }
    return all.find(t => t.gate?.locked) || null;
  }

  appendMilestone(task, text, kind = 'progress') {
    const cleaned = cleanText(text, 120);
    if (!cleaned) return Array.isArray(task.milestones) ? task.milestones : [];
    const list = Array.isArray(task.milestones) ? [...task.milestones] : [];
    if (list.at(-1)?.text === cleaned) return list;
    list.push({ id: randomUUID().slice(0, 8), text: cleaned, kind, at: new Date().toISOString() });
    if (list.length > MAX_MILESTONES) list.splice(0, list.length - MAX_MILESTONES);
    return list;
  }

  enqueueStewardEvent(room, stewardId, payload) {
    if (!room || !stewardId) return null;
    const bot = this.platform.store.get('platform-bots', stewardId);
    if (!bot || bot.enabled === false || bot.archivedAt) return null;
    const nowIso = new Date().toISOString();
    const event = this.platform.store.save('platform-events', {
      ...payload,
      kind: 'event',
      author: { kind: 'platform', id: 'platform' },
      bot_id: stewardId,
      space: { kind: 'room', id: room.id },
      roomId: room.id,
      time: nowIso,
    });
    this.platform.deliveries.enqueue(
      stewardId,
      event,
      [{ id: keyOf('task_steward', payload.task_id || room.id, payload.type), revision: payload.revision || 1, kind: payload.type }],
      [],
    );
    return event;
  }

  update(args, context) {
    const roomId = idOf(args.room, 'room');
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    if (room.archivedAt) reject('room_archived', 'Cannot update tasks in an archived Room', 409);
    if (context.actor.kind === 'bot' && !room.members.includes(context.actor.id)) {
      reject('room_forbidden', 'Room membership is required to update Room tasks', 403);
    }

    const explicitId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
    let existing = explicitId ? this.get(explicitId) : null;
    if (explicitId && (!existing || existing.room_id !== roomId)) {
      reject('task_not_found', `Task not found in this Room: ${explicitId}`, 404);
    }

    const isSteward = this.isStewardActor(room, context.actor, existing);

    if (args.clear === true) {
      if (!isSteward) {
        reject('task_clear_forbidden', '仅群主（任务树总控）或用户可清除任务；若你已完成负责部分，请调用 update_task(task_id, status:"pending_verify") 提交交差由群主核实结案。', 403);
      }
      if (existing) {
        if (context.actor.kind === 'bot' && this.taskHasLiveSessions(existing)) {
          reject('task_has_live_sessions', 'Cannot clear a task that still has live running sessions.', 409);
        }
        const ids = this.descendantIds(roomId, existing.id);
        for (const id of ids) this.remove(roomId, id);
        return { room_id: roomId, task_id: existing.id, cleared: true, task: null };
      }
      const clearable = this.rawForRoom(roomId).filter(t => (['completed', 'cancelled', 'waiting'].includes(t.status) || t.stalled) && !this.taskHasLiveSessions(t));
      for (const item of clearable) this.remove(roomId, item.id);
      return { room_id: roomId, cleared: true, cleared_count: clearable.length, task: null };
    }

    if (!existing && context.actor.kind === 'bot') {
      const liveStatuses = new Set(['active', 'pending_verify', 'waiting']);
      const liveRoomTasks = this.rawForRoom(roomId).filter(t => liveStatuses.has(t.status));
      const reqOriginId = args.origin_message_id ? idOf(args.origin_message_id, 'event') : null;
      const normTitle = args.title ? cleanText(args.title, 100).toLowerCase() : '';
      if (normTitle) {
        existing = liveRoomTasks.find(t => t.title.toLowerCase() === normTitle)
          || (reqOriginId ? liveRoomTasks.find(t => t.origin_message_id === reqOriginId && (isSteward || t.owner_bot_id === context.actor.id)) : null)
          || null;
      } else {
        const owned = liveRoomTasks.filter(t => t.owner_bot_id === context.actor.id);
        const byStep = liveRoomTasks.filter(t => (t.steps || []).some(s => s.owner === context.actor.id && !['done', 'skipped'].includes(s.status)));
        existing = (owned.length === 1 ? owned[0] : null)
          || (byStep.length === 1 ? byStep[0] : null)
          || (liveRoomTasks.length === 1 ? liveRoomTasks[0] : null)
          || null;
      }
    }

    const nowIso = new Date().toISOString();
    const isCreating = !existing;
    if (isCreating && !args.title) {
      reject('invalid_task', 'Creating a Room task requires a non-empty title');
    }

    // Validate optional parent_id
    let parent_id = existing?.parent_id ?? null;
    if (args.parent_id !== undefined) {
      if (args.parent_id === null || args.parent_id === '') {
        if (isSteward || isCreating) parent_id = null;
      } else {
        const parentTask = this.get(args.parent_id);
        if (!parentTask || parentTask.room_id !== roomId) reject('task_not_found', `Parent task not found in this Room: ${args.parent_id}`, 404);
        if (existing && (parentTask.id === existing.id || this.descendantIds(roomId, existing.id).includes(parentTask.id))) {
          reject('invalid_task', 'Circular parent_id is not allowed');
        }
        if (isSteward || isCreating) parent_id = parentTask.id;
      }
    }

    // Physical gate enforcement when creating a new execute subtask under a locked gate
    if (isCreating && context.actor.kind === 'bot' && args.intent !== 'inquiry') {
      const locked = this.findLockedGateForRoom(roomId, parent_id);
      if (locked) {
        reject('gate_locked', `父目标「${locked.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可开启下一阶段执行任务。`, 409);
      }
    }

    const canEditHeader = isSteward || isCreating;
    const title = (canEditHeader && args.title !== undefined)
      ? cleanText(args.title, 100)
      : (existing?.title || '');
    if (!title) reject('invalid_task', 'Task title cannot be empty');

    const done_criteria = (canEditHeader && args.done_criteria !== undefined)
      ? cleanText(args.done_criteria, 400)
      : (existing?.done_criteria || '');

    const memberNameMap = this.memberNameMapForRoom(room);
    const owner_bot_id = (canEditHeader && args.owner !== undefined)
      ? (normalizeOwner(args.owner, room.members, memberNameMap) || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null))
      : (existing?.owner_bot_id || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null));

    const origin_message_id = args.origin_message_id !== undefined
      ? (args.origin_message_id ? idOf(args.origin_message_id, 'event') : null)
      : (existing?.origin_message_id ?? null);

    let gate = existing?.gate ?? null;
    const userRepliedAfterLock = Boolean(
      existing?.gate?.locked &&
      existing.gate.user_replied_at &&
      (!existing.gate.locked_at || existing.gate.user_replied_at >= existing.gate.locked_at)
    );
    const gateNewlyLocked = Boolean(isSteward && args.gate && typeof args.gate === 'object' && args.gate.locked === true && !existing?.gate?.locked);
    if (isSteward && args.gate !== undefined) {
      // Locked user gates can ONLY be unlocked by the User (via approveGate) OR by Steward strictly after a verified User reply/prompt selection since lock.
      if (existing?.gate?.locked && context.actor.kind === 'bot' && (args.gate === null || args.gate?.locked === false) && !userRepliedAfterLock) {
        reject('gate_locked', `目标「${existing.title}」的阶段门禁已锁定，仅可由用户点「继续下一阶段」或在群内答复/选卡确认后由群主解锁，Bot 不可在用户回复前自行解锁。`, 403);
      }
      gate = normalizeGate(args.gate, existing?.gate ?? null);
    }

    let steps;
    if (Array.isArray(args.steps) && canEditHeader) {
      if (!args.steps.length || args.steps.length > 10) {
        reject('invalid_task', 'Task steps must contain 1 to 10 items');
      }
      const priorById = new Map((existing?.steps || []).map(s => [s.id, s]));
      const seenIds = new Set();
      steps = args.steps.map((raw, idx) => {
        const step = normalizeStep(raw, idx, room.members, nowIso, raw?.id ? priorById.get(raw.id) : null, memberNameMap);
        if (seenIds.has(step.id)) step.id = `${step.id}-${idx + 1}`;
        seenIds.add(step.id);
        return step;
      });
    } else if (existing?.steps?.length) {
      steps = existing.steps.map(s => ({ ...s }));
    } else {
      steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null, memberNameMap)];
    }

    let stepSubmittedVerify = false;
    const verifiedBotIds = new Set();
    if (Array.isArray(args.step_updates) && args.step_updates.length) {
      const byId = new Map(steps.map((s, idx) => [s.id, idx]));
      for (const patch of args.step_updates) {
        const idx = byId.get(patch.id);
        if (idx === undefined) {
          if (patch.title && steps.length < 10) {
            const added = normalizeStep({ ...patch, owner: patch.owner ?? (context.actor.kind === 'bot' ? context.actor.id : null) }, steps.length, room.members, nowIso, null, memberNameMap);
            byId.set(added.id, steps.length);
            steps.push(added);
            if (added.status === 'pending_verify') stepSubmittedVerify = true;
            continue;
          }
          reject('invalid_task', `Step not found: ${patch.id}`, 404);
        }
        const prev = steps[idx];
        // Non-stewards may only update steps assigned to themselves or unassigned
        if (!isSteward && prev.owner && context.actor.kind === 'bot' && prev.owner !== context.actor.id) {
          continue;
        }
        const effectivePatch = (!isSteward && patch.status === 'done')
          ? { ...patch, status: 'pending_verify' }
          : patch;
        const nextStep = normalizeStep(effectivePatch, idx, room.members, nowIso, prev, memberNameMap);
        if (nextStep.status === 'pending_verify' && prev.status !== 'pending_verify') {
          stepSubmittedVerify = true;
        }
        if (isSteward && ['done', 'skipped'].includes(nextStep.status) && !['done', 'skipped'].includes(prev.status)) {
          const stepBot = nextStep.owner || prev.owner;
          if (stepBot && stepBot !== 'user') verifiedBotIds.add(stepBot);
        }
        steps[idx] = nextStep;
      }
    }

    if (args.intent !== undefined && !TASK_INTENTS.has(args.intent)) {
      reject('invalid_task', `Invalid task intent: ${args.intent}`);
    }
    const intent = (canEditHeader && args.intent !== undefined)
      ? args.intent
      : normalizeIntent(existing?.intent, 'inquiry');

    const normalizedInput = normalizeBusinessStatusInput(args.status, args.status_label, args.waiting_reason, existing);
    let verificationRequested = stepSubmittedVerify;
    let effectiveExplicitStatus = normalizedInput.status;

    // Strict-out: Non-steward cannot formally close or cancel a task; convert to pending_verify & notify Steward!
    if (!isSteward && (effectiveExplicitStatus === 'completed' || effectiveExplicitStatus === 'cancelled')) {
      effectiveExplicitStatus = 'pending_verify';
      verificationRequested = true;
      steps = steps.map(s => (
        context.actor.kind === 'bot' && (!s.owner || s.owner === context.actor.id) && ['in_progress', 'pending'].includes(s.status)
          ? { ...s, status: 'pending_verify', updated_at: nowIso }
          : s
      ));
    }

    const priorByIdMap = new Map((existing?.steps || []).map(s => [s.id, s]));
    const stepsChangedToActive = Boolean(existing?.steps) && (
      steps.some(step => {
        const prev = priorByIdMap.get(step.id);
        return step.status === 'in_progress' && (!prev || prev.status !== 'in_progress');
      }) || (existing?.status === 'waiting' && effectiveExplicitStatus === undefined && this.taskHasLiveSessions(existing) && steps.some(s => s.status === 'in_progress'))
    );

    if (isSteward && args.gate === undefined && existing?.gate?.locked && userRepliedAfterLock && effectiveExplicitStatus === 'completed') {
      gate = normalizeGate({ ...existing.gate, locked: false }, existing.gate);
    }
    const gateNewlyUnlocked = Boolean(existing?.gate?.locked && !gate?.locked);
    let status = deriveStatus(effectiveExplicitStatus, steps, existing?.status ?? null, stepsChangedToActive);
    if (gateNewlyUnlocked && effectiveExplicitStatus === undefined && status === 'waiting') {
      status = 'active';
    }
    if (gate?.locked && status !== 'cancelled') {
      status = 'waiting';
    }
    if (!isSteward && status === 'completed') {
      status = 'pending_verify';
      verificationRequested = true;
    }
    if (status === 'pending_verify' && existing?.status !== 'pending_verify') {
      verificationRequested = true;
    }

    // Strict step closure on completed (BUG-08 root fix)
    if (status === 'completed') {
      steps = steps.map(s => (['in_progress', 'pending', 'pending_verify', 'waiting', 'awaiting_user'].includes(s.status)
        ? { ...s, status: 'done', updated_at: nowIso }
        : s));
    }

    // Steward/User explicit cancel triggers full async termination (sessions + bots + deliveries)
    if (status === 'cancelled' && existing) {
      void this.cancel(roomId, existing.id, context.actor).catch(() => {});
      return { room_id: roomId, task_id: existing.id, cancelled: true, task: null };
    }

    const status_label = status === 'waiting'
      ? (normalizedInput.status_label !== undefined ? (normalizedInput.status_label || null) : (gateNewlyLocked ? '等你确认' : (existing?.status_label || null)))
      : status === 'pending_verify'
        ? '待核实'
        : (normalizedInput.status_label !== undefined
            ? (normalizedInput.status_label || null)
            : (status === 'active' ? (existing?.status === 'active' ? (existing?.status_label || null) : null) : null));
    const waiting_reason = status === 'waiting'
      ? (normalizedInput.waiting_reason !== undefined ? (normalizedInput.waiting_reason || null) : (gateNewlyLocked ? (gate?.reason || '已到达阶段确认点，等待你的确认') : (existing?.waiting_reason || null)))
      : null;
    const live_summary = args.live_summary !== undefined
      ? cleanText(args.live_summary, 140)
      : (existing?.live_summary || '');
    const substantiveChange = isCreating
      || existing.status !== status
      || existing.status_label !== status_label
      || normalizeIntent(existing.intent) !== intent
      || existing.title !== title
      || existing.owner_bot_id !== owner_bot_id
      || (existing.steps?.length || 0) !== steps.length
      || steps.some((step, idx) => {
        const prev = existing.steps?.[idx];
        return !prev || prev.id !== step.id || prev.status !== step.status || prev.owner !== step.owner || prev.title !== step.title;
      });

    const taskId = existing?.id || randomUUID();
    const milestones = status === 'completed' && existing?.status !== 'completed'
      ? this.appendMilestone(existing || {}, `已完成：${title}`, 'done')
      : (existing?.milestones || []);

    const saved = this.platform.store.save(taskRecords, {
      id: taskId,
      room_id: roomId,
      parent_id,
      title,
      intent,
      done_criteria,
      status,
      status_label,
      gate,
      auto_created: false,
      owner_bot_id,
      origin_message_id,
      session_ids: existing?.session_ids || [],
      steps,
      live_summary,
      milestones,
      alert: status === 'completed'
        ? null
        : (existing?.alert && !existing.alert.resolved
            ? { ...existing.alert, resolved: true, resolved_at: nowIso }
            : (existing?.alert ?? null)),
      cooldown_until: null,
      waiting_reason,
      audit_count: substantiveChange ? 0 : (existing?.audit_count ?? 0),
      last_audit_at: substantiveChange ? null : (existing?.last_audit_at ?? null),
      stalled: substantiveChange ? false : (existing?.stalled ?? false),
      stall_reason: substantiveChange ? null : (existing?.stall_reason ?? null),
      last_progress_at: substantiveChange ? nowIso : (existing?.last_progress_at || nowIso),
      user_replied_at: null,
      has_prompt: status === 'waiting'
        ? Boolean(!isCreating && existing?.status === 'waiting' && existing?.has_prompt)
        : false,
      revision: (existing?.revision ?? 0) + 1,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
      updated_by: context.actor,
    });

    if (status === 'completed') {
      if (saved.owner_bot_id && saved.owner_bot_id !== 'user') verifiedBotIds.add(saved.owner_bot_id);
      for (const s of steps) {
        if (s.owner && s.owner !== 'user') verifiedBotIds.add(s.owner);
      }
      this.platform.runtime?.taskObserver?.destroyTrack?.(taskId);
      try { this.platform.room?.closeTaskPrompts?.(roomId, taskId, { reason: '任务已完成' }); } catch {}
      if (existing?.status !== 'completed') {
        try { this.platform.nerves?.noteTaskDelivered?.(saved); } catch {}
        this.onChildCompletedCheckParentGate(room, saved, nowIso);
      }
    }

    if (isSteward && verifiedBotIds.size) {
      for (const botId of verifiedBotIds) {
        void this.platform.runtime?.dismissSuspendedRuns?.(roomId, { botId }).catch(() => {});
      }
    }

    // Wake Steward deterministically when a specialist submits pending_verify
    if (verificationRequested && context.actor.kind === 'bot') {
      const stewardId = this.stewardBotId(room, saved);
      if (stewardId && stewardId !== context.actor.id) {
        const actorName = this.platform.actorLabel?.(context.actor.id) || context.actor.id;
        this.enqueueStewardEvent(room, stewardId, {
          id: keyOf('task.verify_request', saved.id, saved.revision),
          type: 'task.verify_request',
          task_id: saved.id,
          parent_task_id: saved.parent_id,
          task_title: saved.title,
          submitted_by: context.actor.id,
          revision: saved.revision,
          guidance: `${actorName} 已提交任务「${saved.title}」（task_id: ${saved.id.slice(0, 8)}）的完成交差（pending_verify）。请核对交付质量、验收标准及是否命中阶段确认门禁：达标则调 update_task(task_id:"${saved.id.slice(0, 8)}", status:"completed") 正式结案（并按需开启下一项）；未达标则打回继续推进。`,
        });
      }
    }

    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: taskId });
    const view = this.view(saved);
    if (verificationRequested && !isSteward) {
      return {
        ...view,
        verification_requested: true,
        steward_note: '已提交交差（pending_verify），已通知群主核实并正式结案。',
      };
    }
    if (!canEditHeader && (args.title !== undefined || args.done_criteria !== undefined || args.gate !== undefined)) {
      return {
        ...view,
        steward_note: '仅群主可修改总目标标题、验收标准或门禁；你的步骤进展已正常保存。',
      };
    }
    return view;
  }

  onChildCompletedCheckParentGate(room, childTask, nowIso) {
    if (!childTask?.parent_id) return;
    const parent = this.get(childTask.parent_id);
    if (!parent || !parent.gate || ['completed', 'cancelled'].includes(parent.status)) return;
    const counted = Array.isArray(parent.gate.counted_children) ? [...parent.gate.counted_children] : [];
    if (counted.includes(childTask.id)) return;
    counted.push(childTask.id);
    const nextCurrent = (parent.gate.current ?? 0) + 1;
    const hitGate = Boolean(parent.gate.next_at && nextCurrent >= parent.gate.next_at);
    const nextGate = {
      ...parent.gate,
      current: nextCurrent,
      counted_children: counted.slice(-100),
      ...(hitGate ? {
        locked: true,
        locked_at: nowIso,
        reason: parent.gate.label
          ? `已达成「${parent.gate.label}」（${nextCurrent}${parent.gate.total ? `/${parent.gate.total}` : ''}），等你确认后继续`
          : `已完成第 ${nextCurrent}${parent.gate.total ? `/${parent.gate.total}` : ''} 阶段，等你验收确认后继续`,
      } : {}),
    };
    const savedParent = this.platform.store.save(taskRecords, {
      id: parent.id,
      gate: nextGate,
      ...(hitGate ? {
        status: 'waiting',
        status_label: '等你确认',
        waiting_reason: nextGate.reason,
      } : {}),
      last_progress_at: nowIso,
      updated_at: nowIso,
      revision: (parent.revision ?? 0) + 1,
    });
    if (hitGate) {
      const stewardId = this.stewardBotId(room, savedParent);
      if (stewardId) {
        this.enqueueStewardEvent(room, stewardId, {
          id: keyOf('goal.gate_reached', savedParent.id, nextCurrent),
          type: 'goal.gate_reached',
          task_id: savedParent.id,
          child_task_id: childTask.id,
          task_title: savedParent.title,
          gate: nextGate,
          revision: savedParent.revision,
          guidance: `目标「${savedParent.title}」已达成第 ${nextCurrent}${nextGate.total ? `/${nextGate.total}` : ''} 阶段门禁，平台内核已物理锁定下一阶段写操作。请立刻向用户发一条简洁验收汇报（说明刚完成的内容与体验入口），并等用户在面板点击继续或明确答复放行后再开启下一阶段。`,
        });
      }
    }
  }

  approveGate(roomId, taskId, actor = { kind: 'user', id: 'user' }) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const task = taskId ? this.get(taskId) : this.rawForRoom(roomId).find(t => t.gate?.locked);
    if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
    if (!task.gate) reject('invalid_task', 'Task does not have an active gate', 409);
    const nowIso = new Date().toISOString();
    const cur = task.gate.current ?? 0;
    const nextAt = task.gate.every_n
      ? (task.gate.total ? Math.min(task.gate.total, cur + task.gate.every_n) : cur + task.gate.every_n)
      : null;
    const nextGate = {
      ...task.gate,
      locked: false,
      locked_at: null,
      next_at: nextAt,
      reason: '',
    };
    const saved = this.platform.store.save(taskRecords, {
      id: task.id,
      status: 'active',
      status_label: null,
      waiting_reason: null,
      gate: nextGate,
      stalled: false,
      stall_reason: null,
      audit_count: 0,
      last_audit_at: null,
      last_progress_at: nowIso,
      updated_at: nowIso,
      updated_by: actor,
      revision: (task.revision ?? 0) + 1,
    });
    try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '用户已批准放行下一阶段' }); } catch {}
    const stewardId = this.stewardBotId(room, saved);
    if (stewardId) {
      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('goal.gate_approved', saved.id, saved.revision),
        type: 'goal.gate_approved',
        task_id: saved.id,
        task_title: saved.title,
        gate: nextGate,
        revision: saved.revision,
        guidance: `用户已在面板批准放行目标「${saved.title}」的阶段门禁（当前进度 ${cur}${nextGate.total ? `/${nextGate.total}` : ''}${nextAt ? `，下次确认点 ${nextAt}` : ''}）。请立即规划并推进下一阶段工作。`,
      });
      this.platform.runtime?.wake?.();
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: saved.id });
    return {
      room_id: roomId,
      task: this.view(saved),
      work_state: this.buildWorkState(roomId, { actor }),
    };
  }

  bindSession(session, explicitTaskId = null) {
    if (!session?.id) return null;
    const roomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
    if (!roomId) return null;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group') return null;

    let task = explicitTaskId ? this.get(explicitTaskId) : null;
    if (task && task.room_id !== roomId) task = null;

    if (!task) {
      // Only consider active / pending_verify tasks — waiting tasks never block binding!
      const activeTasks = this.rawForRoom(roomId).filter(t => ['active', 'pending_verify'].includes(t.status));
      const parentIds = new Set(activeTasks.map(t => t.parent_id).filter(Boolean));
      const leafTasks = activeTasks.filter(t => !parentIds.has(t.id));
      const pool = leafTasks.length ? leafTasks : activeTasks;

      if (session.origin_message_id) {
        task = pool.find(t => t.origin_message_id === session.origin_message_id) || null;
      }
      if (!task && session.owner?.kind === 'bot') {
        const owned = pool.filter(t => t.owner_bot_id === session.owner.id);
        if (owned.length === 1) task = owned[0];
      }
      if (!task && session.owner?.kind === 'bot') {
        const byStep = pool.filter(t => (t.steps || []).some(s => s.owner === session.owner.id && !['done', 'skipped'].includes(s.status)));
        if (byStep.length === 1) task = byStep[0];
      }
      if (!task && pool.length === 1) {
        task = pool[0];
      }
    }

    // Never auto-create phantom "后台任务" cards!
    if (!task) return null;

    const nowIso = new Date().toISOString();
    const sessionIds = Array.isArray(task.session_ids) ? [...task.session_ids] : [];
    if (!sessionIds.includes(session.id)) sessionIds.push(session.id);
    this.platform.store.save(taskRecords, {
      id: task.id,
      session_ids: sessionIds,
      audit_count: 0,
      last_audit_at: null,
      stalled: false,
      stall_reason: null,
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    return task.id;
  }

  resolveMessageTask(roomId, botId, { explicitTaskId = null, originMessageId = null, mentions = [] } = {}) {
    if (!roomId) return null;
    if (explicitTaskId) {
      const direct = this.get(explicitTaskId);
      if (direct && direct.room_id === roomId) return direct.id;
    }
    const byLatest = (a, b) => (Date.parse(b.updated_at || b.created_at || 0) || 0) - (Date.parse(a.updated_at || a.created_at || 0) || 0);
    const liveTasks = this.rawForRoom(roomId).filter(t => ['active', 'pending_verify', 'waiting'].includes(t.status)).sort(byLatest);
    const parentIds = new Set(liveTasks.map(t => t.parent_id).filter(Boolean));
    const leafTasks = liveTasks.filter(t => !parentIds.has(t.id));
    const pool = leafTasks.length ? leafTasks : liveTasks;
    const mentionSet = new Set((Array.isArray(mentions) ? mentions : []).filter(Boolean));

    if (originMessageId) {
      const byOrigin = pool.find(t => t.origin_message_id === originMessageId);
      if (byOrigin) return byOrigin.id;
    }
    if (botId) {
      const owned = pool.filter(t => t.owner_bot_id === botId);
      if (owned.length === 1) return owned[0].id;
    }
    if (pool.length === 1) return pool[0].id;
    if (pool.length > 1) {
      if (mentionSet.size) {
        const byMentionOwner = pool.find(t => mentionSet.has(t.owner_bot_id));
        if (byMentionOwner) return byMentionOwner.id;
        const byMentionStep = pool.find(t => (t.steps || []).some(s => mentionSet.has(s.owner?.id || s.owner) && !['done', 'skipped'].includes(s.status)));
        if (byMentionStep) return byMentionStep.id;
      }
      if (botId) {
        const byStepOwner = pool.find(t => (t.steps || []).some(s => (s.owner?.id || s.owner) === botId && !['done', 'skipped'].includes(s.status)));
        if (byStepOwner) return byStepOwner.id;
        const byOwnerLatest = pool.find(t => t.owner_bot_id === botId);
        if (byOwnerLatest) return byOwnerLatest.id;
      }
    }
    // Never auto-create phantom "团队内部协作" cards!
    return null;
  }

  recordHandoffActivity(taskId, message) {
    const task = this.get(taskId);
    if (!task) return;
    if (['completed', 'cancelled'].includes(task.status)) {
      this.platform.emit('room', { id: task.room_id });
      return;
    }
    const nowIso = new Date().toISOString();
    this.platform.store.save(taskRecords, {
      id: task.id,
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    this.platform.runtime?.taskObserver?.onHandoff?.(task.id, message);
    this.platform.emit('room', { id: task.room_id });
    this.platform.emit('execution', { room_id: task.room_id, task_id: task.id });
  }

  onSessionStateChange(sessionId, status, meta = {}) {
    const task = this.findBySession(sessionId);
    if (!task) return;
    if (['completed', 'cancelled'].includes(task.status)) return;
    const nowIso = new Date().toISOString();
    const patch = {
      id: task.id,
      last_progress_at: nowIso,
      updated_at: nowIso,
    };

    if (status === 'cooling_down') {
      const summary = cleanText(meta.live_progress || '引擎配额冷却中，到点自动续跑', 140);
      if (task.status === 'active') patch.live_summary = summary;
      patch.milestones = this.appendMilestone(task, summary, 'cooldown');
    } else if (status === 'running') {
      if (task.status === 'active') {
        patch.audit_count = 0;
        patch.last_audit_at = null;
        patch.stalled = false;
        patch.stall_reason = null;
      }
    } else if (status === 'completed' || status === 'failed' || status === 'stopped') {
      const siblingSessions = (task.session_ids || [])
        .filter(id => id !== sessionId)
        .map(id => this.platform.store.get(sessionRecords, id))
        .filter(Boolean);
      if (status === 'failed' && meta.error) {
        patch.milestones = this.appendMilestone(task, `会话异常结束：${cleanErrorSummary(meta.error, 80)}`, 'alert');
      }
      if (task.alert && !task.alert.resolved) {
        const alertMatchesSession = !task.alert.target_session_id || task.alert.target_session_id === sessionId;
        const anySiblingLive = siblingSessions.some(s => LIVE_SESSION_STATUSES.has(s.status));
        if (alertMatchesSession || !anySiblingLive) {
          patch.alert = { ...task.alert, resolved: true, resolved_at: nowIso };
        }
      }
    }

    this.platform.store.save(taskRecords, patch);
    this.platform.emit('room', { id: task.room_id });
    this.platform.emit('execution', { room_id: task.room_id, task_id: task.id });
  }

  recordObserverPanel(taskId, { live_summary = null, milestone = null } = {}) {
    const task = this.get(taskId);
    if (!task || ['completed', 'cancelled'].includes(task.status)) return null;
    const nowIso = new Date().toISOString();
    const cleanedSummary = cleanText(live_summary, 140);
    const cleanedMilestone = cleanText(milestone, 120);
    if (!cleanedSummary && !cleanedMilestone) return task;
    const patch = {
      id: task.id,
      last_progress_at: nowIso,
      updated_at: nowIso,
    };
    if (cleanedSummary) patch.live_summary = cleanedSummary;
    if (cleanedMilestone) patch.milestones = this.appendMilestone(task, cleanedMilestone, 'progress');
    const saved = this.platform.store.save(taskRecords, patch);
    this.platform.emit('room', { id: task.room_id });
    this.platform.emit('execution', { room_id: task.room_id, task_id: task.id });
    return saved;
  }

  deliverTaskAlert(taskId, alert, { sessionId = null } = {}) {
    const task = this.get(taskId);
    if (!task || ['completed', 'cancelled'].includes(task.status)) return null;
    const room = this.platform.store.get('rooms', task.room_id);
    if (!room || room.archivedAt) return null;
    const nowIso = new Date().toISOString();
    const summary = cleanText(alert?.summary || '', 260);
    if (!summary) return null;
    const severity = alert?.severity === 'critical' ? 'critical' : 'warn';
    const kind = cleanText(alert?.kind || 'drift', 32) || 'drift';
    const suggestedAction = cleanText(alert?.suggested_action || 'inspect', 32) || 'inspect';
    const resolveActiveBot = botId => {
      if (!botId || botId === 'user' || !room.members.includes(botId)) return null;
      const bot = this.platform.store.get('platform-bots', botId);
      return bot && bot.enabled !== false && !bot.archivedAt ? bot : null;
    };
    let resolvedSessionId = null;
    let ownerBot = null;
    if (sessionId) {
      const flagged = this.platform.store.get(sessionRecords, sessionId);
      const actorBot = resolveActiveBot(flagged?.execution_actor?.id || flagged?.owner?.id);
      if (actorBot) {
        ownerBot = actorBot;
        resolvedSessionId = flagged.id;
      }
    }
    if (!ownerBot) ownerBot = this.resolveTargetBot(room, task, null);
    const alertRecord = {
      id: randomUUID().slice(0, 8),
      severity,
      kind,
      summary,
      suggested_action: suggestedAction,
      ...(resolvedSessionId ? { target_session_id: resolvedSessionId } : {}),
      at: nowIso,
      resolved: false,
    };
    const milestones = this.appendMilestone(task, `观察提示：${summary.slice(0, 80)}`, 'alert');
    this.platform.store.save(taskRecords, {
      id: task.id,
      alert: alertRecord,
      milestones,
      updated_at: nowIso,
    });
    if (ownerBot) {
      const sessionHint = resolvedSessionId ? `（目标会话 session:${resolvedSessionId}）` : '';
      const event = this.platform.store.save('platform-events', {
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
        guidance: `平台监控在任务「${task.title}」${sessionHint}中发现异常（${kind}/${severity}）：${summary}。此警报仅私下投递给你。请核实该会话最新进展后自行裁决：误报则忽略；轻偏航用 send_input(kind:"steer") 纠偏；确凿死循环或跑偏用 send_input(kind:"steer", interrupt:true) 或 stop_session 止损。`,
      });
      this.platform.deliveries.enqueue(
        ownerBot.id,
        event,
        [{ id: keyOf('task_observer', task.id), revision: task.revision || 1, kind: 'task_alert' }],
        [],
      );
    }
    this.platform.emit('room', { id: room.id });
    this.platform.emit('execution', { room_id: room.id, task_id: task.id });
    return alertRecord;
  }

  resolveAlert(taskId) {
    const task = this.get(taskId);
    if (!task?.alert || task.alert.resolved) return;
    this.platform.store.save(taskRecords, {
      id: task.id,
      alert: { ...task.alert, resolved: true },
      updated_at: new Date().toISOString(),
    });
    this.platform.emit('room', { id: task.room_id });
    this.platform.emit('execution', { room_id: task.room_id, task_id: task.id });
  }

  onUserMessage(roomId, taskId = null) {
    const nowIso = new Date().toISOString();
    const roomTasks = this.rawForRoom(roomId);
    if (!roomTasks.length) return;
    const isUserWaitingTask = task => {
      if (!task || task.status !== 'waiting' || task.user_replied_at || task.gate?.locked) return false;
      if (task.has_prompt) return true;
      if (Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user')) return true;
      return /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|意见|决定)/i.test(`${task.status_label || ''} ${task.waiting_reason || ''}`);
    };
    if (taskId) {
      const target = roomTasks.find(t => t.id === taskId);
      if (target) {
        const markReplied = target.status === 'waiting' && !target.gate?.locked;
        const nextGate = target.gate?.locked ? { ...target.gate, user_replied_at: nowIso } : undefined;
        this.platform.store.save(taskRecords, {
          id: target.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          ...(target.alert ? { alert: { ...target.alert, resolved: true } } : {}),
          ...(markReplied ? { user_replied_at: nowIso, status_label: '已收到回复' } : {}),
          ...(nextGate ? { gate: nextGate } : {}),
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        for (const other of roomTasks) {
          if (other.id !== target.id && other.gate?.locked) {
            this.platform.store.save(taskRecords, {
              id: other.id,
              gate: { ...other.gate, user_replied_at: nowIso },
              updated_at: nowIso,
            });
          }
        }
        this.platform.emit('room', { id: roomId });
        this.platform.emit('execution', { room_id: roomId, task_id: target.id });
        return;
      }
    }

    let changed = false;
    const waitingUserTasks = roomTasks.filter(isUserWaitingTask);
    for (const task of roomTasks) {
      if (task.status === 'completed' || task.status === 'cancelled') {
        this.remove(roomId, task.id);
        changed = true;
        continue;
      }
      if (task.gate?.locked) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          gate: { ...task.gate, user_replied_at: nowIso },
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        changed = true;
      } else if (isUserWaitingTask(task) && waitingUserTasks.length === 1) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          user_replied_at: nowIso,
          status_label: '已收到回复',
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        changed = true;
      } else if (task.stalled) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        changed = true;
      }
    }
    if (changed) {
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId });
    }
  }

  onAwaitingUser(roomId, reason = '', { hasPrompt = false, taskId = null } = {}) {
    const roomTasks = this.rawForRoom(roomId).filter(t => ['active', 'waiting', 'pending_verify'].includes(t.status));
    const parentIds = new Set(roomTasks.map(t => t.parent_id).filter(Boolean));
    const leaves = roomTasks.filter(t => !parentIds.has(t.id));
    const pool = leaves.length ? leaves : roomTasks;
    const task = taskId
      ? roomTasks.find(t => t.id === taskId)
      : (pool.length === 1 ? pool[0] : null);
    if (!task || task.gate?.locked) return;
    const nowIso = new Date().toISOString();
    const steps = (task.steps || []).map(s => ({ ...s }));
    const active = steps.find(s => s.status === 'in_progress')
      || steps.find(s => s.status === 'pending')
      || steps.find(s => s.status === 'waiting' || s.status === 'awaiting_user');
    const hasLiveWork = this.taskHasLiveSessions(task) || steps.filter(s => s.status === 'in_progress').length > 1;
    const note = cleanText(reason, 260);
    if (hasLiveWork) {
      this.platform.store.save(taskRecords, {
        id: task.id,
        waiting_reason: note || task.waiting_reason || null,
        audit_count: 0,
        last_audit_at: null,
        stalled: false,
        stall_reason: null,
        user_replied_at: null,
        has_prompt: Boolean(hasPrompt),
        last_progress_at: nowIso,
        updated_at: nowIso,
      });
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId, task_id: task.id });
      return;
    }
    if (active) {
      active.status = 'waiting';
      if (note) active.note = note;
      active.updated_at = nowIso;
    }
    this.platform.store.save(taskRecords, {
      id: task.id,
      status: 'waiting',
      status_label: hasPrompt ? '等你确认' : '等待回复',
      waiting_reason: note || task.waiting_reason || null,
      steps,
      live_summary: note ? `等你确认：${note.slice(0, 120)}` : task.live_summary,
      audit_count: 0,
      last_audit_at: null,
      stalled: false,
      stall_reason: null,
      user_replied_at: null,
      has_prompt: Boolean(hasPrompt),
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
  }

  onRoomActivity(roomId, kind = 'activity', taskId = null) {
    const nowIso = new Date().toISOString();
    const targets = taskId
      ? [this.get(taskId)].filter(t => t && t.room_id === roomId && t.status === 'active')
      : this.rawForRoom(roomId).filter(t => t.status === 'active');
    for (const task of targets) {
      const patch = { id: task.id, last_progress_at: nowIso };
      if (kind === 'session') {
        patch.audit_count = 0;
        patch.last_audit_at = null;
        patch.stalled = false;
        patch.stall_reason = null;
      }
      this.platform.store.save(taskRecords, patch);
    }
  }

  // Synchronous phase of cancel: immediately deletes subtree tasks, closes prompts, destroys observer,
  // purges task deliveries & pauses task-bound wakeups, and returns the live sessions/bots to terminate in parallel.
  cancelSyncSubtree(roomId, taskId = null, _actor = { kind: 'user', id: 'user' }, { pauseWakeups = true, includeAllRoomSessions = false } = {}) {
    const all = this.rawForRoom(roomId);
    const targetIds = taskId ? this.descendantIds(roomId, taskId) : all.map(t => t.id);
    const targetSet = new Set(targetIds);
    const targets = all.filter(t => targetSet.has(t.id));
    if (!targets.length) {
      return { cancelledIds: [], sessionIds: [], affectedBotIds: [], roomNowEmptyOfActiveTasks: all.every(t => ['completed', 'cancelled'].includes(t.status)) };
    }

    const sessionIdSet = new Set();
    const affectedBotSet = new Set();
    for (const task of targets) {
      if (task.owner_bot_id && task.owner_bot_id !== 'user') affectedBotSet.add(task.owner_bot_id);
      for (const s of task.steps || []) {
        if (s.owner && s.owner !== 'user' && !['done', 'skipped'].includes(s.status)) affectedBotSet.add(s.owner);
      }
      for (const sid of task.session_ids || []) sessionIdSet.add(sid);
      for (const sess of this.liveSessionsForTask(task)) sessionIdSet.add(sess.id);
    }

    const remainingActive = all.filter(t => !targetSet.has(t.id) && !['completed', 'cancelled'].includes(t.status));
    const roomNowEmptyOfActiveTasks = remainingActive.length === 0;
    // Only whole-room stop sweeps unbound room sessions; single-task cancel strictly scopes to this subtree's owned sessions.
    if (includeAllRoomSessions) {
      for (const sess of this.platform.activeSessionRecords?.() || []) {
        if (sess.authority_revoked) continue;
        if (sess.origin_room?.id === roomId || (sess.space?.kind === 'room' && sess.space.id === roomId)) {
          sessionIdSet.add(sess.id);
        }
      }
    }

    // Bots that still own or work on ANOTHER remaining active task (or an unbound live session) stay alive
    const busyElsewhereBots = new Set();
    for (const rem of remainingActive) {
      if (rem.owner_bot_id && rem.owner_bot_id !== 'user') busyElsewhereBots.add(rem.owner_bot_id);
      for (const s of rem.steps || []) {
        if (s.owner && s.owner !== 'user' && !['done', 'skipped'].includes(s.status)) busyElsewhereBots.add(s.owner);
      }
    }
    if (!includeAllRoomSessions) {
      for (const sess of this.platform.activeSessionRecords?.() || []) {
        if (sess.authority_revoked || sessionIdSet.has(sess.id)) continue;
        const inRoom = sess.origin_room?.id === roomId || (sess.space?.kind === 'room' && sess.space.id === roomId);
        if (!inRoom) continue;
        const botId = sess.execution_actor?.id || sess.owner?.id || sess.bot_id;
        if (botId) busyElsewhereBots.add(botId);
      }
    }
    const stopBotIds = [...affectedBotSet].filter(id => !busyElsewhereBots.has(id));

    for (const task of targets) {
      this.platform.runtime?.taskObserver?.destroyTrack?.(task.id);
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '任务已取消' }); } catch {}
      this.platform.store.remove(taskRecords, task.id);
    }
    this.platform.deliveries?.purgeTaskDeliveries?.(roomId, targetIds, [...sessionIdSet]);
    if (pauseWakeups) {
      this.platform.deliveries?.pauseRoomTimeWakeups?.(roomId, { taskIds: targetIds, reason: 'task_cancelled' });
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });

    return {
      cancelledIds: targetIds,
      sessionIds: [...sessionIdSet],
      affectedBotIds: stopBotIds,
      roomNowEmptyOfActiveTasks,
    };
  }

  cancelAllForRoomSync(roomId, actor = { kind: 'user', id: 'user' }, options = {}) {
    return this.cancelSyncSubtree(roomId, null, actor, {
      pauseWakeups: options.pauseWakeups !== false,
      includeAllRoomSessions: true,
    });
  }

  async cancel(roomId, taskId = null, actor = { kind: 'user', id: 'user' }) {
    const syncResult = this.cancelSyncSubtree(roomId, taskId, actor);
    const liveSessionsToStop = syncResult.sessionIds
      .map(sid => this.platform.store.get(sessionRecords, sid))
      .filter(s => s && !s.authority_revoked && this.platform.isActiveSession(s));

    const stopPromises = liveSessionsToStop.map(async session => {
      const target = { kind: 'session', id: session.id };
      const { record } = this.platform.calls.begin('stop_session', { actor });
      try {
        await this.platform.executions.stop(
          { target, scope: 'target_and_owned_calls' },
          { actor },
          record,
          { suppressReceipt: true, suppressWake: true },
        );
      } catch (error) {
        this.platform.calls.fail(record.id, error);
      }
    });

    if (syncResult.affectedBotIds.length && this.platform.runtime?.stopRoomBots) {
      stopPromises.push(this.platform.runtime.stopRoomBots(roomId, syncResult.affectedBotIds).catch(() => {}));
    }

    await Promise.allSettled(stopPromises);
    // Final sweep & forced reconciliation so no zombie running session survives
    this.platform.deliveries?.purgeTaskDeliveries?.(roomId, syncResult.cancelledIds, syncResult.sessionIds);
    this.platform.executions?.forceStopStaleRoomSessions?.(roomId, syncResult.sessionIds);
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });
    return {
      room_id: roomId,
      cancelled_task_ids: syncResult.cancelledIds,
      stopped_sessions: liveSessionsToStop.length,
      work_state: this.buildWorkState(roomId, { actor }),
    };
  }

  async stop(roomId, taskId = null, actor = { kind: 'user', id: 'user' }) {
    return this.cancel(roomId, taskId, actor);
  }

  resume(roomId, taskId, actor = { kind: 'user', id: 'user' }) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
    if (task.gate?.locked) {
      return this.approveGate(roomId, taskId, actor);
    }
    const nowIso = new Date().toISOString();
    const steps = (task.steps || []).map(step => (
      ['waiting', 'awaiting_user', 'blocked'].includes(step.status)
        ? { ...step, status: 'in_progress', updated_at: nowIso }
        : step
    ));
    const saved = this.platform.store.save(taskRecords, {
      id: task.id,
      status: 'active',
      status_label: null,
      steps,
      alert: null,
      cooldown_until: null,
      waiting_reason: null,
      audit_count: 0,
      last_audit_at: null,
      stalled: false,
      stall_reason: null,
      user_replied_at: null,
      has_prompt: false,
      last_progress_at: nowIso,
      updated_at: nowIso,
      updated_by: actor,
      revision: (task.revision ?? 0) + 1,
    });
    const stewardId = this.stewardBotId(room, saved);
    if (stewardId) {
      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('task.resume', saved.id, saved.revision),
        type: 'task.audit',
        task_id: saved.id,
        task_title: saved.title,
        revision: saved.revision,
        guidance: `用户点击了继续推进任务「${saved.title}」（task_id: ${saved.id.slice(0, 8)}），请立即恢复推进或分配对应成员继续执行。`,
      });
      this.platform.runtime?.wake?.();
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    return { task: this.view(saved), work_state: this.buildWorkState(roomId, { actor }) };
  }

  remove(roomId, taskId = null) {
    const targets = taskId
      ? [this.get(taskId)].filter(t => t && t.room_id === roomId)
      : this.rawForRoom(roomId);
    if (!targets.length) return;
    for (const task of targets) {
      this.platform.runtime?.taskObserver?.destroyTrack?.(task.id);
      this.platform.store.remove(taskRecords, task.id);
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId });
  }

  dismissWaiting(roomId, taskId = null) {
    const nowIso = new Date().toISOString();
    const isWaitingForUser = task => {
      // Locked milestone gates must never be silently dismissed/unlocked by dismissing an ordinary waiting reply!
      if (!task || task.status !== 'waiting' || task.user_replied_at || task.runtime_status || task.gate?.locked) return false;
      const hasAwaitingStep = Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user');
      const text = `${task.status_label || ''} ${task.waiting_reason || ''}`;
      return Boolean(task.has_prompt || hasAwaitingStep || /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|决定|意见)/i.test(text));
    };
    const all = this.rawForRoom(roomId);
    const targets = taskId
      ? all.filter(task => task.id === taskId && task.status === 'waiting' && !task.gate?.locked)
      : all.filter(isWaitingForUser);
    const botIds = new Set();
    const removedTaskIds = [];
    let mutated = false;
    for (const task of targets) {
      if (task.owner_bot_id) botIds.add(task.owner_bot_id);
      if (!this.taskHasLiveSessions(task)) {
        this.remove(roomId, task.id);
        removedTaskIds.push(task.id);
      } else {
        const nextSteps = Array.isArray(task.steps)
          ? task.steps.map(s => (s.status === 'awaiting_user' || s.status === 'waiting' ? { ...s, status: 'pending', updated_at: nowIso } : s))
          : task.steps;
        this.platform.store.save(taskRecords, {
          id: task.id,
          status: 'active',
          status_label: null,
          waiting_reason: null,
          has_prompt: false,
          user_replied_at: nowIso,
          steps: nextSteps,
          updated_at: nowIso,
        });
        mutated = true;
      }
    }
    if (mutated) {
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId });
    }
    return { count: targets.length, botIds: [...botIds], removedTaskIds };
  }

  taskHasLiveSessions(task) {
    return this.liveSessionsForTask(task).length > 0;
  }

  roomHasPendingDeliveries(roomId) {
    return Boolean(this.pendingDelivery.get(roomId));
  }

  roomHasPendingTimeWakeup(roomId, task, nowMs) {
    const wakeups = this.platform.deliveries?.listRoomTimeWakeups?.(roomId) || [];
    for (const w of wakeups) {
      if (w.next_due <= nowMs) continue;
      if (w.task_id && w.task_id === task.id) return true;
      if (!w.interval_ms) return true;
    }
    return false;
  }

  latestTaskSessionFinishMs(task) {
    let latest = 0;
    for (const session of this.taskSessionTimes.all(task.id, JSON.stringify(task.session_ids || []))) {
      const ts = Date.parse(session.updated || session.created || 0) || 0;
      if (ts > latest) latest = ts;
    }
    return latest;
  }

  resolveTargetBot(room, task, step) {
    const candidates = [step?.owner, task.owner_bot_id, room.lead_bot_id];
    for (const id of candidates) {
      if (!id || id === 'user' || !room.members.includes(id)) continue;
      const bot = this.platform.store.get('platform-bots', id);
      if (bot && bot.enabled !== false && !bot.archivedAt) return bot;
    }
    return null;
  }

  taskHasPendingDeliveries(roomId, task) {
    const sessionSet = new Set(task.session_ids || []);
    const pendingRows = this.roomPendingDeliveries.all(roomId);
    for (const row of pendingRows) {
      const item = JSON.parse(row.data);
      const ev = item.event;
      const evRoom = ev?.space?.kind === 'room' ? ev.space.id : ev?.roomId;
      if (evRoom !== roomId) continue;
      if (ev?.task_id === task.id || ev?.parent_task_id === task.id) return true;
      if (ev?.target?.kind === 'session' && sessionSet.has(ev.target.id)) return true;
      if (ev?.session_id && sessionSet.has(ev.session_id)) return true;
    }
    return false;
  }

  tick() {
    if (this.platform.draining || !this.platform.runtime) return;
    this.ensureMigrated();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const rows = this.watchdogTasks.all().map(r => JSON.parse(r.data));
    if (!rows.length) return;
    const coolingSet = new Set(this.coolingSessions.all().map(r => r.id));
    const activeParentIds = new Set(rows.filter(t => ['active', 'pending_verify'].includes(t.status) && t.parent_id).map(t => t.parent_id));
    const roomActivitiesCache = new Map();
    const roomTasksCache = new Map();

    for (const task of rows) {
      const room = this.platform.store.get('rooms', task.room_id);
      if (!room || room.mode !== 'group' || room.archivedAt) continue;

      // Clean out cancelled tasks immediately and completed tasks after 20s
      if (task.status === 'cancelled') {
        this.remove(room.id, task.id);
        continue;
      }
      if (task.status === 'completed' || (task.status === 'waiting' && !task.gate?.locked && task.has_prompt && task.user_replied_at)) {
        const clearAfterMs = task.status === 'completed' ? COMPLETED_CLEAR_MS : REPLIED_AWAITING_CLEAR_MS;
        const lastMs = Math.max(
          Date.parse(task.user_replied_at || 0) || 0,
          Date.parse(task.updated_at || 0) || 0,
          this.latestTaskSessionFinishMs(task),
        );
        if (nowMs - lastMs >= clearAfterMs && !this.taskHasLiveSessions(task)) {
          this.remove(room.id, task.id);
        }
        continue;
      }

      if (task.stalled || task.status === 'waiting' || task.gate?.locked) continue;
      // Skip parent container if an active child task is currently running under it
      if (activeParentIds.has(task.id)) continue;
      if (this.platform.deliveries.roomChainState(room.id)?.paused) continue;
      if (coolingSet.size && (task.session_ids || []).some(id => coolingSet.has(id))) continue;

      // Per-task scoped liveness check so parallel work in the same room never indefinitely defers auditing an abandoned sibling card!
      if (!roomActivitiesCache.has(room.id)) roomActivitiesCache.set(room.id, this.platform.runtime.roomActivities?.(room.id) || []);
      if (!roomTasksCache.has(room.id)) roomTasksCache.set(room.id, this.activeLeafTasksOf(this.rawForRoom(room.id)));
      const liveness = this.computeTaskLiveness(task, roomActivitiesCache.get(room.id), roomTasksCache.get(room.id));
      if (liveness.has_live_work) continue;
      if (this.taskHasPendingDeliveries(room.id, task)) continue;
      if (this.roomHasPendingTimeWakeup(room.id, task, nowMs)) continue;

      const lastAuditMs = Date.parse(task.last_audit_at || 0) || 0;
      const lastActivityMs = Math.max(
        Date.parse(task.last_progress_at || 0) || 0,
        Date.parse(task.updated_at || 0) || 0,
        this.latestTaskSessionFinishMs(task),
      );
      const auditCount = task.audit_count || 0;
      const requiredGapMs = auditCount === 0 ? TASK_AUDIT_IDLE_MS : TASK_AUDIT_REPEAT_MS;
      if (nowMs - Math.max(lastActivityMs, lastAuditMs) < requiredGapMs) continue;

      const stewardId = this.stewardBotId(room, task);
      if (!stewardId) continue;

      const steps = Array.isArray(task.steps) ? task.steps : [];
      const currentStep = currentActionableStep(steps);
      const assigneeId = currentStep?.owner || task.owner_bot_id || null;
      const assigneeName = assigneeId && assigneeId !== 'user' ? (this.platform.actorLabel?.(assigneeId) || assigneeId) : '相关成员';

      if (auditCount >= MAX_TASK_AUDITS) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          stalled: true,
          stall_reason: '无运行进程且长时间未更新',
          updated_at: nowIso,
        });
        this.platform.emit('room', { id: room.id });
        this.platform.emit('execution', { room_id: room.id, task_id: task.id });
        continue;
      }

      const nextAudit = auditCount + 1;
      const silentMin = Math.max(1, Math.round((nowMs - lastActivityMs) / 60_000));
      this.platform.store.save(taskRecords, {
        id: task.id,
        audit_count: nextAudit,
        last_audit_at: nowIso,
        updated_at: nowIso,
      });

      const guidance = task.status === 'pending_verify'
        ? `任务「${task.title}」（task_id: ${task.id.slice(0, 8)}）处于待核实（pending_verify）状态已 ${silentMin} 分钟。请核查交付结果：达标请调 update_task(task_id:"${task.id.slice(0, 8)}", status:"completed") 正式结案；未达标请打回 ${assigneeName} 继续完成。`
        : `定时活性巡检（${nextAudit}/${MAX_TASK_AUDITS}）：任务「${task.title}」（task_id: ${task.id.slice(0, 8)}，当前负责：${assigneeName}）名下已无任何活进程且静默 ${silentMin} 分钟。请核实进展：若尚未完成请 @${assigneeName} 确认是否遇到卡点或推进执行；若已实际完成请核实后调 update_task(task_id:"${task.id.slice(0, 8)}", status:"completed") 结案；若需等待用户/外部条件请标 status:"waiting"。`;

      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('task.audit', task.id, task.revision, nextAudit, nowMs),
        type: 'task.audit',
        task_id: task.id,
        parent_task_id: task.parent_id,
        task_title: task.title,
        assignee_id: assigneeId,
        audit_attempt: nextAudit,
        max_audits: MAX_TASK_AUDITS,
        revision: task.revision,
        guidance,
      });
      this.platform.emit('room', { id: room.id });
      this.platform.emit('execution', { room_id: room.id, task_id: task.id });
    }
  }
}
