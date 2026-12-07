import { randomUUID } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';

export const taskRecords = 'room-tasks';

const TASK_STATUSES = new Set(['active', 'waiting', 'completed', 'stopped']);
const TASK_INTENTS = new Set(['inquiry', 'execute']);
const STEP_STATUSES = new Set(['pending', 'in_progress', 'waiting', 'awaiting_user', 'done', 'blocked', 'skipped']);
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'awaiting_input', 'needs_input', 'stopping']);
const TASK_IDLE_DEBOUNCE_MS = 12_000;
const DEFAULT_MAX_CONTINUATIONS = 3;
const COMPLETED_CLEAR_MS = 5 * 60_000;
const REPLIED_AWAITING_CLEAR_MS = 8_000;
const STALLED_CLEAR_MS = 15 * 60_000;
const MAX_MILESTONES = 12;

function normalizeIntent(value, fallback = 'inquiry') {
  return TASK_INTENTS.has(value) ? value : fallback;
}

function cleanText(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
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

function normalizeOwner(owner, roomMembers) {
  if (owner == null || owner === '') return null;
  const resolved = typeof owner === 'string'
    ? (owner.trim() === 'user' ? 'user' : owner.trim())
    : owner?.kind === 'user'
      ? 'user'
      : owner?.kind === 'bot' && typeof owner.id === 'string'
        ? owner.id.trim()
        : null;
  if (!resolved) return null;
  if (Array.isArray(roomMembers) && roomMembers.length && !roomMembers.includes(resolved)) {
    return null;
  }
  return resolved;
}

function normalizeStep(raw, index, roomMembers, nowIso, priorStep = null) {
  const id = cleanText(raw?.id || priorStep?.id || `s${index + 1}`, 48) || `s${index + 1}`;
  const title = cleanText(raw?.title ?? priorStep?.title ?? '', 140);
  if (!title) reject('invalid_task', `Step ${id} requires a non-empty title`);
  const status = raw?.status ?? priorStep?.status ?? 'pending';
  if (!STEP_STATUSES.has(status)) reject('invalid_task', `Invalid step status: ${status}`);
  const owner = raw?.owner !== undefined
    ? normalizeOwner(raw.owner, roomMembers)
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

function normalizeBusinessStatusInput(rawStatus, rawLabel, rawReason, existing = null) {
  let explicitLabel = rawLabel !== undefined ? cleanText(rawLabel, 24) : undefined;
  let explicitReason = rawReason !== undefined ? cleanText(rawReason, 260) : undefined;
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    // Explicit waiting_reason with no status pushes into waiting; otherwise preserve existing status on metadata-only edits
    const implicitStatus = explicitReason && (!existing || existing.status !== 'completed' && existing.status !== 'stopped')
      ? 'waiting'
      : undefined;
    return { status: implicitStatus, status_label: explicitLabel, waiting_reason: explicitReason };
  }
  const text = String(rawStatus).trim();
  const lower = text.toLowerCase();
  if (TASK_STATUSES.has(lower)) {
    return { status: lower, status_label: explicitLabel, waiting_reason: explicitReason };
  }
  if (lower === 'awaiting_user') {
    return {
      status: 'waiting',
      status_label: explicitLabel || '等待确认',
      waiting_reason: explicitReason,
    };
  }
  // Kernel-only runtime token (cooling_down) cannot be forged manually:
  // gracefully park as ordinary business waiting instead of hard-failing or faking engine cooldown.
  if (lower === 'cooling_down') {
    return {
      status: 'waiting',
      status_label: explicitLabel || (explicitReason ? cleanText(explicitReason, 20) : '等待条件满足'),
      waiting_reason: explicitReason,
    };
  }
  // Any free-form waiting phrase (e.g. "待实车验证", "等发版完成") is welcomed as waiting + status_label!
  return {
    status: 'waiting',
    status_label: explicitLabel || cleanText(text, 24),
    waiting_reason: explicitReason,
  };
}

function deriveStatus(explicitStatus, steps, existingStatus = null, stepsChangedToActive = false) {
  if (explicitStatus === 'stopped') return 'stopped';
  if (explicitStatus === 'completed') return 'completed';
  if (explicitStatus === 'waiting') return 'waiting';
  const hasActionable = steps.some(s => s.status === 'in_progress' || s.status === 'pending');
  const hasWaiting = steps.some(s => s.status === 'waiting' || s.status === 'awaiting_user' || s.status === 'blocked');
  const allClosed = steps.length > 0 && steps.every(s => s.status === 'done' || s.status === 'skipped');
  if (allClosed) return 'completed';
  if (explicitStatus === 'active') {
    if (!hasActionable) return hasWaiting ? 'waiting' : 'completed';
    return 'active';
  }
  if (existingStatus === 'waiting' && !stepsChangedToActive) {
    return 'waiting';
  }
  if (hasWaiting && !steps.some(s => s.status === 'in_progress')) return 'waiting';
  if (hasActionable) return 'active';
  return hasWaiting ? 'waiting' : 'completed';
}

function currentActionableStep(steps = []) {
  return steps.find(s => s.status === 'in_progress')
    || steps.find(s => s.status === 'pending')
    || steps.find(s => s.status === 'waiting' || s.status === 'awaiting_user')
    || steps.find(s => s.status === 'blocked')
    || null;
}

function taskPriority(task) {
  const hasAlert = Boolean(task.alert && !task.alert.resolved);
  if ((task.status === 'waiting' && task.has_prompt && !task.user_replied_at) || task.stalled || hasAlert) return 0;
  if (task.status === 'active' && !task.runtime_status) return 1;
  if (task.status === 'active' && task.runtime_status) return 2;
  if (task.status === 'waiting') return 3;
  return 4; // completed / stopped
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
    this.pendingDelivery = platform.store.db.prepare(`SELECT 1 FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','received','unknown') AND (${pendingRoom})=? LIMIT 1`);
    const times = "json_extract(data,'$.updated_at') AS updated,json_extract(data,'$.created_at') AS created";
    this.taskSessionTimes = platform.store.db.prepare(`SELECT ${times} FROM records
      WHERE kind='platform-sessions' AND json_extract(data,'$.task_id')=?
      UNION ALL SELECT ${times} FROM json_each(?) AS linked JOIN records ON records.kind='platform-sessions' AND records.id=linked.value`);
    this.watchdogTasks = platform.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND (json_extract(data,'$.status') IN ('active','completed','stopped') OR json_extract(data,'$.stalled')
        OR (json_extract(data,'$.status')='waiting' AND json_extract(data,'$.has_prompt') AND json_extract(data,'$.user_replied_at') IS NOT NULL))
      ORDER BY created_at,rowid`);
  }

  ensureMigrated() {
    if (this.migrated || !this.platform?.store) return;
    this.migrated = true;
    try {
      const nowIso = new Date().toISOString();
      for (const task of this.platform.store.list(taskRecords)) {
        if (task.status === 'awaiting_user') {
          const steps = (task.steps || []).map(s => (s.status === 'awaiting_user' ? { ...s, status: 'waiting' } : s));
          this.platform.store.save(taskRecords, {
            id: task.id,
            status: 'waiting',
            status_label: task.status_label || (task.has_prompt ? '待你确认' : '等待回复'),
            steps,
            updated_at: task.updated_at || nowIso,
          });
        } else if (task.status === 'cooling_down') {
          const linked = (task.session_ids || [])
            .map(sid => this.platform.store.get(sessionRecords, sid))
            .filter(Boolean);
          const hasRealRuntimeWait = linked.some(s =>
            !s.authority_revoked && s.control?.state === 'active' &&
            s.status === 'cooling_down');
          if (hasRealRuntimeWait) {
            this.platform.store.save(taskRecords, {
              id: task.id,
              status: 'active',
              updated_at: task.updated_at || nowIso,
            });
          } else {
            this.platform.store.save(taskRecords, {
              id: task.id,
              status: 'waiting',
              status_label: task.status_label || cleanText(task.waiting_reason || '', 20) || '等待条件满足',
              cooldown_until: null,
              updated_at: task.updated_at || nowIso,
            });
          }
        }
      }
    } catch {}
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

  listForRoom(roomId) {
    return this.rawForRoom(roomId)
      .map(task => this.view(task))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = taskPriority(a);
        const pb = taskPriority(b);
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      });
  }

  view(taskOrId) {
    const task = typeof taskOrId === 'string' ? this.get(taskOrId) : taskOrId;
    if (!task) return null;
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const total = steps.length;
    const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length;
    const active = currentActionableStep(steps);
    const activeIndex = active ? steps.findIndex(s => s.id === active.id) + 1 : total;
    const sessionIds = Array.isArray(task.session_ids) ? task.session_ids : [];
    const sessions = sessionIds
      .map(sid => this.platform.store.get(sessionRecords, sid))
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
    const status_label = task.status_label || (task.status === 'waiting' && task.has_prompt ? '待你确认' : null);
    return {
      ...task,
      kind: 'task',
      intent: normalizeIntent(task.intent),
      status_label,
      runtime_status,
      runtime_reason,
      session_ids: sessionIds,
      sessions,
      handoffs: this.listHandoffs(task.id, task.room_id),
      milestones: Array.isArray(task.milestones) ? task.milestones : [],
      live_summary: task.live_summary || '',
      alert: task.alert || null,
      cooldown_until,
      waiting_reason: task.waiting_reason || runtime_reason || null,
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

  appendMilestone(task, text, kind = 'progress') {
    const cleaned = cleanText(text, 120);
    if (!cleaned) return Array.isArray(task.milestones) ? task.milestones : [];
    const list = Array.isArray(task.milestones) ? [...task.milestones] : [];
    if (list.at(-1)?.text === cleaned) return list;
    list.push({ id: randomUUID().slice(0, 8), text: cleaned, kind, at: new Date().toISOString() });
    if (list.length > MAX_MILESTONES) list.splice(0, list.length - MAX_MILESTONES);
    return list;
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

    if (args.clear === true) {
      if (existing) {
        if (context.actor.kind === 'bot' && this.taskHasLiveSessions(existing)) {
          reject('task_has_live_sessions', 'Cannot clear a task that still has live running sessions; update or reuse this task_id instead.', 409);
        }
        this.remove(roomId, existing.id);
        return { room_id: roomId, task_id: existing.id, cleared: true, task: null };
      }
      const clearable = this.rawForRoom(roomId).filter(t => (['completed', 'stopped', 'waiting'].includes(t.status) || t.stalled) && !this.taskHasLiveSessions(t));
      for (const item of clearable) this.remove(roomId, item.id);
      return { room_id: roomId, cleared: true, cleared_count: clearable.length, task: null };
    }

    // Prevent simultaneous duplicate task cards (or upgrade an auto-created task seamlessly)
    if (!existing && context.actor.kind === 'bot') {
      const liveStatuses = new Set(['active', 'waiting']);
      const liveRoomTasks = this.rawForRoom(roomId).filter(t => liveStatuses.has(t.status));
      const reqOriginId = args.origin_message_id ? idOf(args.origin_message_id, 'event') : null;
      const nowMs = Date.now();
      const newRequest = Boolean(reqOriginId && args.title);
      existing = (reqOriginId && liveRoomTasks.find(t => t.origin_message_id === reqOriginId))
        || liveRoomTasks.find(t => t.auto_created && (!newRequest || !t.origin_message_id) && t.owner_bot_id === context.actor.id)
        || liveRoomTasks.find(t => t.auto_created && (!newRequest || !t.origin_message_id) && liveRoomTasks.length === 1)
        || (!newRequest && liveRoomTasks.find(t => (nowMs - (Date.parse(t.created_at || 0) || 0)) < 30_000))
        || (!args.title && liveRoomTasks.length === 1 ? liveRoomTasks[0] : null)
        || (!args.title ? liveRoomTasks.find(t => t.owner_bot_id === context.actor.id) : null)
        || null;
    }

    const nowIso = new Date().toISOString();
    const isCreating = !existing;
    if (isCreating && !args.title) {
      reject('invalid_task', 'Creating a Room task requires a non-empty title');
    }

    const title = args.title !== undefined ? cleanText(args.title, 100) : (existing?.title || '');
    if (!title) reject('invalid_task', 'Task title cannot be empty');

    const done_criteria = args.done_criteria !== undefined
      ? cleanText(args.done_criteria, 400)
      : (existing?.done_criteria || '');

    const owner_bot_id = args.owner !== undefined
      ? (normalizeOwner(args.owner, room.members) || room.lead_bot_id || (context.actor.kind === 'bot' ? context.actor.id : null))
      : (existing?.owner_bot_id || room.lead_bot_id || (context.actor.kind === 'bot' ? context.actor.id : null));

    const origin_message_id = args.origin_message_id !== undefined
      ? (args.origin_message_id ? idOf(args.origin_message_id, 'event') : null)
      : (existing?.origin_message_id ?? null);

    let steps;
    if (Array.isArray(args.steps)) {
      if (!args.steps.length || args.steps.length > 10) {
        reject('invalid_task', 'Task steps must contain 1 to 10 items');
      }
      const priorById = new Map((existing?.steps || []).map(s => [s.id, s]));
      const seenIds = new Set();
      steps = args.steps.map((raw, idx) => {
        const step = normalizeStep(raw, idx, room.members, nowIso, raw?.id ? priorById.get(raw.id) : null);
        if (seenIds.has(step.id)) step.id = `${step.id}-${idx + 1}`;
        seenIds.add(step.id);
        return step;
      });
    } else if (existing?.steps?.length) {
      steps = existing.steps.map(s => ({ ...s }));
    } else {
      steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null)];
    }

    if (Array.isArray(args.step_updates) && args.step_updates.length) {
      const byId = new Map(steps.map((s, idx) => [s.id, idx]));
      for (const patch of args.step_updates) {
        const idx = byId.get(patch.id);
        if (idx === undefined) {
          if (patch.title && steps.length < 10) {
            const added = normalizeStep(patch, steps.length, room.members, nowIso, null);
            byId.set(added.id, steps.length);
            steps.push(added);
            continue;
          }
          reject('invalid_task', `Step not found: ${patch.id}`, 404);
        }
        steps[idx] = normalizeStep(patch, idx, room.members, nowIso, steps[idx]);
      }
    }

    if (args.intent !== undefined && !TASK_INTENTS.has(args.intent)) {
      reject('invalid_task', `Invalid task intent: ${args.intent}`);
    }
    const intent = args.intent !== undefined
      ? args.intent
      : normalizeIntent(existing?.intent, 'inquiry');

    const normalizedInput = normalizeBusinessStatusInput(args.status, args.status_label, args.waiting_reason, existing);
    const priorByIdMap = new Map((existing?.steps || []).map(s => [s.id, s]));
    const stepsChangedToActive = Boolean(existing?.steps) && (
      steps.some(step => {
        const prev = priorByIdMap.get(step.id);
        return step.status === 'in_progress' && (!prev || prev.status !== 'in_progress');
      }) || (existing?.status === 'waiting' && normalizedInput.status === undefined && this.taskHasLiveSessions(existing) && steps.some(s => s.status === 'in_progress'))
    );
    const status = deriveStatus(normalizedInput.status, steps, existing?.status ?? null, stepsChangedToActive);
    const status_label = status === 'waiting'
      ? (normalizedInput.status_label !== undefined
          ? (normalizedInput.status_label || null)
          : (existing?.status_label || null))
      : (normalizedInput.status_label !== undefined
          ? (normalizedInput.status_label || null)
          : (status === 'active' ? (existing?.status === 'active' ? (existing?.status_label || null) : null) : null));
    const waiting_reason = status === 'waiting'
      ? (normalizedInput.waiting_reason !== undefined
          ? (normalizedInput.waiting_reason || null)
          : (existing?.waiting_reason || null))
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
      title,
      intent,
      done_criteria,
      status,
      status_label,
      auto_created: false,
      owner_bot_id,
      origin_message_id,
      session_ids: existing?.session_ids || [],
      steps,
      live_summary,
      milestones,
      alert: (status === 'completed' || status === 'stopped')
        ? null
        : (existing?.alert && !existing.alert.resolved
            ? { ...existing.alert, resolved: true, resolved_at: nowIso }
            : (existing?.alert ?? null)),
      cooldown_until: null,
      waiting_reason,
      continuation_count: substantiveChange ? 0 : (existing?.continuation_count ?? 0),
      max_continuations: existing?.max_continuations ?? DEFAULT_MAX_CONTINUATIONS,
      stalled: substantiveChange ? false : (existing?.stalled ?? false),
      stall_reason: substantiveChange ? null : (existing?.stall_reason ?? null),
      last_progress_at: substantiveChange ? nowIso : (existing?.last_progress_at || nowIso),
      last_continued_at: substantiveChange ? null : (existing?.last_continued_at ?? null),
      user_replied_at: null,
      has_prompt: status === 'waiting'
        ? Boolean(!isCreating && existing?.status === 'waiting' && existing?.has_prompt)
        : false,
      revision: (existing?.revision ?? 0) + 1,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
      updated_by: context.actor,
    });

    if (status === 'completed' || status === 'stopped') {
      this.platform.runtime?.taskObserver?.destroyTrack?.(taskId);
      try {
        this.platform.room?.closeTaskPrompts?.(roomId, taskId, {
          reason: status === 'completed' ? '任务已完成' : '任务已停止',
        });
      } catch {}
    }
    if (status === 'completed' && existing?.status !== 'completed') {
      try { this.platform.nerves?.noteTaskDelivered?.(saved); } catch {}
    }

    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: taskId });
    return this.view(saved);
  }

  bindSession(session, explicitTaskId = null) {
    if (!session?.id) return null;
    const roomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
    if (!roomId) return null;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group') return null;

    let task = explicitTaskId ? this.get(explicitTaskId) : null;
    if (task && task.room_id !== roomId) task = null;

    const liveStatuses = new Set(['active', 'waiting']);
    if (!task) {
      const roomTasks = this.rawForRoom(roomId).filter(t => liveStatuses.has(t.status));
      if (session.origin_message_id) {
        task = roomTasks.find(t => t.origin_message_id === session.origin_message_id) || null;
      }
      if (!task && session.owner?.kind === 'bot') {
        const owned = roomTasks.filter(t => t.owner_bot_id === session.owner.id);
        if (owned.length === 1) task = owned[0];
      }
      if (!task && roomTasks.length === 1) {
        const sole = roomTasks[0];
        if (!session.work_engine || sole.owner_bot_id === session.owner?.id || (Date.now() - (Date.parse(sole.created_at || 0) || 0)) < 120_000) {
          task = sole;
        }
      }
    }

    const nowIso = new Date().toISOString();
    if (!task && session.work_engine) {
      const taskId = randomUUID();
      const title = cleanText(session.work_summary || `${session.work_engine.id} 后台任务`, 100);
      const ownerId = session.owner?.kind === 'bot' ? session.owner.id : (room.lead_bot_id || null);
      task = this.platform.store.save(taskRecords, {
        id: taskId,
        room_id: roomId,
        title,
        intent: session.access === 'read' ? 'inquiry' : 'execute',
        done_criteria: '',
        status: 'active',
        auto_created: true,
        owner_bot_id: ownerId,
        origin_message_id: session.origin_message_id || null,
        session_ids: [session.id],
        steps: [normalizeStep({ id: 's1', title, owner: ownerId, status: 'in_progress' }, 0, room.members, nowIso, null)],
        live_summary: cleanText(session.work_summary || '正在启动工作引擎…', 140),
        milestones: [],
        alert: null,
        cooldown_until: null,
        waiting_reason: null,
        continuation_count: 0,
        max_continuations: DEFAULT_MAX_CONTINUATIONS,
        stalled: false,
        stall_reason: null,
        last_progress_at: nowIso,
        last_continued_at: null,
        user_replied_at: null,
        has_prompt: false,
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: session.owner || { kind: 'platform', id: 'platform' },
      });
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId, task_id: taskId });
      return task.id;
    }

    if (!task) return null;
    const sessionIds = Array.isArray(task.session_ids) ? [...task.session_ids] : [];
    if (!sessionIds.includes(session.id)) sessionIds.push(session.id);
    this.platform.store.save(taskRecords, {
      id: task.id,
      session_ids: sessionIds,
      continuation_count: 0,
      stalled: false,
      stall_reason: null,
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    return task.id;
  }

  resolveMessageTask(roomId, botId, { explicitTaskId = null, isInternalOnly = false, originMessageId = null, details = '', mentions = [] } = {}) {
    if (!roomId) return null;
    if (explicitTaskId) {
      const direct = this.get(explicitTaskId);
      if (direct && direct.room_id === roomId) return direct.id;
    }
    const byLatest = (a, b) => (Date.parse(b.updated_at || b.created_at || 0) || 0) - (Date.parse(a.updated_at || a.created_at || 0) || 0);
    const liveStatuses = new Set(['active', 'waiting']);
    const liveTasks = this.rawForRoom(roomId).filter(t => liveStatuses.has(t.status)).sort(byLatest);
    const mentionSet = new Set((Array.isArray(mentions) ? mentions : []).filter(Boolean));
    if (originMessageId) {
      const byOrigin = liveTasks.find(t => t.origin_message_id === originMessageId);
      if (byOrigin) return byOrigin.id;
    }
    if (botId) {
      const owned = liveTasks.filter(t => t.owner_bot_id === botId);
      if (owned.length === 1) return owned[0].id;
    }
    if (liveTasks.length === 1) return liveTasks[0].id;
    if (liveTasks.length > 1) {
      if (mentionSet.size) {
        const byMentionOwner = liveTasks.find(t => mentionSet.has(t.owner_bot_id));
        if (byMentionOwner) return byMentionOwner.id;
        const byMentionStep = liveTasks.find(t => (t.steps || []).some(s => mentionSet.has(s.owner?.id || s.owner) && !['done', 'skipped'].includes(s.status)));
        if (byMentionStep) return byMentionStep.id;
      }
      if (botId) {
        const byStepOwner = liveTasks.find(t => (t.steps || []).some(s => (s.owner?.id || s.owner) === botId && !['done', 'skipped'].includes(s.status)));
        if (byStepOwner) return byStepOwner.id;
        const byOwnerLatest = liveTasks.find(t => t.owner_bot_id === botId);
        if (byOwnerLatest) return byOwnerLatest.id;
      }
      if (isInternalOnly) return liveTasks[0].id;
    }

    const recentWindowMs = isInternalOnly ? 600_000 : 180_000;
    const recentDone = this.rawForRoom(roomId)
      .filter(t => ['completed', 'stopped'].includes(t.status) && (Date.now() - (Date.parse(t.updated_at || 0) || 0)) < recentWindowMs)
      .filter(t => !(originMessageId && t.origin_message_id && t.origin_message_id !== originMessageId))
      .sort(byLatest);
    if (originMessageId) {
      const byOriginDone = recentDone.find(t => t.origin_message_id === originMessageId);
      if (byOriginDone) return byOriginDone.id;
    }
    if (mentionSet.size) {
      const byMentionDone = recentDone.find(t => mentionSet.has(t.owner_bot_id));
      if (byMentionDone) return byMentionDone.id;
    }
    if (botId) {
      const ownedDone = recentDone.find(t => t.owner_bot_id === botId);
      if (ownedDone) return ownedDone.id;
    }
    if (recentDone.length === 1 || (isInternalOnly && recentDone.length > 0)) return recentDone[0].id;
    if (!isInternalOnly) return null;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group') return null;
    const nowIso = new Date().toISOString();
    const taskId = randomUUID();
    const firstLine = String(details || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
    const title = cleanText(firstLine.replace(/^[#*\-\s]+/, ''), 48) || '团队内部协作';
    const ownerId = botId || room.lead_bot_id || null;
    this.platform.store.save(taskRecords, {
      id: taskId,
      room_id: roomId,
      title,
      intent: 'inquiry',
      done_criteria: '',
      status: 'active',
      auto_created: true,
      owner_bot_id: ownerId,
      origin_message_id: originMessageId || null,
      session_ids: [],
      steps: [normalizeStep({ id: 's1', title, owner: ownerId, status: 'in_progress' }, 0, room.members, nowIso, null)],
      live_summary: cleanText(`正在协作：${title}`, 140),
      milestones: [],
      alert: null,
      cooldown_until: null,
      waiting_reason: null,
      continuation_count: 0,
      max_continuations: DEFAULT_MAX_CONTINUATIONS,
      stalled: false,
      stall_reason: null,
      last_progress_at: nowIso,
      last_continued_at: null,
      user_replied_at: null,
      has_prompt: false,
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: botId ? { kind: 'bot', id: botId } : { kind: 'platform', id: 'platform' },
    });
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: taskId });
    return taskId;
  }

  recordHandoffActivity(taskId, message) {
    const task = this.get(taskId);
    if (!task) return;
    if (task.status === 'completed' || task.status === 'stopped') {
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
    if (task.status === 'completed' || task.status === 'stopped') return;
    const nowIso = new Date().toISOString();
    const patch = {
      id: task.id,
      last_progress_at: nowIso,
      updated_at: nowIso,
    };

    // Session runtime transitions NEVER overwrite business task.status (e.g. a read-only exec
    // reporting 'running' must never resurrect a 'waiting' task back to 'active').
    // Runtime indicator (cooling_down) is derived live in view().
    if (status === 'cooling_down') {
      const summary = cleanText(meta.live_progress || '引擎配额冷却中，到点自动续跑', 140);
      if (task.status === 'active') patch.live_summary = summary;
      patch.milestones = this.appendMilestone(task, summary, 'cooldown');
    } else if (status === 'running') {
      if (task.status === 'active') {
        patch.continuation_count = 0;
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
    if (!task || task.status === 'completed' || task.status === 'stopped') return null;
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
    // Pure UI update via SSE: never generates a chat message and never wakes any Bot.
    this.platform.emit('room', { id: task.room_id });
    this.platform.emit('execution', { room_id: task.room_id, task_id: task.id });
    return saved;
  }

  deliverTaskAlert(taskId, alert, { sessionId = null } = {}) {
    const task = this.get(taskId);
    if (!task || task.status === 'completed' || task.status === 'stopped') return null;
    const room = this.platform.store.get('rooms', task.room_id);
    if (!room || room.archivedAt) return null;
    const nowIso = new Date().toISOString();
    const summary = cleanText(alert?.summary || '', 260);
    if (!summary) return null;
    const severity = alert?.severity === 'critical' ? 'critical' : 'warn';
    const kind = cleanText(alert?.kind || 'drift', 32) || 'drift';
    const suggestedAction = cleanText(alert?.suggested_action || 'inspect', 32) || 'inspect';
    const liveStatuses = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'needs_input', 'awaiting_input']);
    const resolveActiveBot = botId => {
      if (!botId || botId === 'user' || !room.members.includes(botId)) return null;
      const bot = this.platform.store.get('platform-bots', botId);
      return bot && bot.enabled !== false && !bot.archivedAt ? bot : null;
    };
    let resolvedSessionId = null;
    let ownerBot = null;
    if (sessionId) {
      const flagged = this.platform.store.get('platform-sessions', sessionId);
      const actorBot = resolveActiveBot(flagged?.execution_actor?.id || flagged?.owner?.id);
      if (actorBot) {
        ownerBot = actorBot;
        resolvedSessionId = flagged.id;
      }
    }
    if (!ownerBot && Array.isArray(task.session_ids) && task.session_ids.length) {
      for (const sid of [...task.session_ids].reverse()) {
        const sess = this.platform.store.get('platform-sessions', sid);
        if (!sess || sess.authority_revoked || !liveStatuses.has(sess.status)) continue;
        const actorBot = resolveActiveBot(sess.execution_actor?.id || sess.owner?.id);
        if (actorBot) {
          ownerBot = actorBot;
          resolvedSessionId = sess.id;
          break;
        }
      }
    }
    if (!ownerBot) {
      ownerBot = this.resolveTargetBot(room, task, null);
    }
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
      const flaggedSession = resolvedSessionId ? this.platform.store.get('platform-sessions', resolvedSessionId) : null;
      const isPiTarget = flaggedSession?.engine === 'pi' || suggestedAction === 'upgrade_engine';
      const sessionHint = resolvedSessionId ? `（目标会话 session:${resolvedSessionId}）` : '';
      const upgradeHint = isPiTarget && resolvedSessionId
        ? `；若确凿超出轻量 Pi 能力圈或陷入死胡同/调用风暴，直接 stop_session(target:"${resolvedSessionId.slice(0, 8)}") 停掉 Pi 并把已探明线索整包交给工作台中对口的可用工具继续推进`
        : '';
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
        session_ids: task.session_ids || [],
        alert: alertRecord,
        guidance: `平台 Task Observer 在监控任务「${task.title}」${sessionHint}时发现异常（${kind} / ${severity}）：${summary}。此警报仅私下投递给你（群聊不可见）。请先核实该会话最新进展，再自行裁决：1) 属正常试错或误报则直接忽略；2) 轻偏航或需补充约束则用 send_input(kind:"steer") 轮内软引导（默认不打断当前轮次），把要求一次说准；3) 确凿原地打转、硬跑偏或触红线需立刻止损时才用 send_input(kind:"steer", interrupt:true) 原地硬中断改道${upgradeHint}；4) 若需用户做范围/取舍拍板，用 send（带 task_id:"${task.id}"）询问用户并更新 update_task。`,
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
      if (!task || task.status !== 'waiting' || task.user_replied_at) return false;
      if (task.has_prompt) return true;
      if (Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user')) return true;
      return /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|意见|决定)/i.test(`${task.status_label || ''} ${task.waiting_reason || ''}`);
    };
    if (taskId) {
      const target = roomTasks.find(t => t.id === taskId);
      if (!target) return;
      const markReplied = target.status === 'waiting';
      this.platform.store.save(taskRecords, {
        id: target.id,
        continuation_count: 0,
        stalled: false,
        stall_reason: null,
        ...(target.alert ? { alert: { ...target.alert, resolved: true } } : {}),
        ...(markReplied ? { user_replied_at: nowIso, status_label: '已收到回复' } : {}),
        last_progress_at: nowIso,
        updated_at: nowIso,
      });
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId, task_id: target.id });
      return;
    }

    let changed = false;
    const waitingUserTasks = roomTasks.filter(isUserWaitingTask);
    for (const task of roomTasks) {
      if (task.status === 'completed' || task.status === 'stopped') {
        const ageMs = Date.now() - (Date.parse(task.updated_at || 0) || 0);
        if (ageMs >= 30_000) {
          this.remove(roomId, task.id);
          changed = true;
        }
        continue;
      }
      if (isUserWaitingTask(task) && waitingUserTasks.length === 1) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          continuation_count: 0,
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
          continuation_count: 0,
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
    const roomTasks = this.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status));
    const task = taskId
      ? roomTasks.find(t => t.id === taskId)
      : (roomTasks.length === 1 ? roomTasks[0] : null);
    if (!task) return;
    const nowIso = new Date().toISOString();
    const steps = (task.steps || []).map(s => ({ ...s }));
    const active = steps.find(s => s.status === 'in_progress')
      || steps.find(s => s.status === 'pending')
      || steps.find(s => s.status === 'waiting' || s.status === 'awaiting_user');
    const hasLiveWork = this.taskHasLiveSessions(task) || steps.filter(s => s.status === 'in_progress').length > 1;
    const note = cleanText(reason, 260);
    if (hasLiveWork) {
      // Non-blocking prompt: keep active work moving while surfacing the user prompt!
      this.platform.store.save(taskRecords, {
        id: task.id,
        waiting_reason: note || task.waiting_reason || null,
        continuation_count: 0,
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
      status_label: hasPrompt ? '待你确认' : '等待回复',
      waiting_reason: note || task.waiting_reason || null,
      steps,
      live_summary: note ? `等待确认：${note.slice(0, 120)}` : task.live_summary,
      continuation_count: 0,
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
        patch.continuation_count = 0;
        patch.stalled = false;
        patch.stall_reason = null;
      }
      this.platform.store.save(taskRecords, patch);
    }
  }

  async stop(roomId, taskId = null, actor = { kind: 'user', id: 'user' }) {
    const targets = taskId
      ? [this.get(taskId)].filter(t => t && t.room_id === roomId)
      : this.rawForRoom(roomId);
    const nowIso = new Date().toISOString();
    for (const task of targets) {
      if (!['active', 'waiting'].includes(task.status)) continue;
      // Stop linked live sessions for this task only when stopping a specific task
      if (taskId) {
        for (const sid of task.session_ids || []) {
          const session = this.platform.store.get(sessionRecords, sid);
          if (!session || session.authority_revoked || !this.platform.isActiveSession(session)) continue;
          const target = { kind: 'session', id: sid };
          const { record } = this.platform.calls.begin('stop_session', { actor });
          try {
            await this.platform.executions.stop(
              { target, scope: 'target_and_owned_calls' },
              { actor },
              record,
              actor?.kind === 'user' ? { suppressReceipt: true, suppressWake: true } : {},
            );
          } catch (error) {
            this.platform.calls.fail(record.id, error);
          }
        }
      }
      this.platform.store.save(taskRecords, {
        id: task.id,
        status: 'stopped',
        status_label: null,
        cooldown_until: null,
        waiting_reason: null,
        alert: null,
        stalled: false,
        stall_reason: null,
        updated_at: nowIso,
        updated_by: actor,
        revision: (task.revision ?? 0) + 1,
      });
      this.platform.runtime?.taskObserver?.destroyTrack?.(task.id);
      try {
        this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '任务已停止' });
      } catch {}
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });
    return taskId ? this.view(taskId) : this.listForRoom(roomId);
  }

  resume(roomId, taskId, actor = { kind: 'user', id: 'user' }) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
    const nowIso = new Date().toISOString();
    const steps = (task.steps || []).map(step => (
      ['waiting', 'awaiting_user', 'blocked'].includes(step.status)
        ? { ...step, status: 'in_progress', updated_at: nowIso }
        : step
    ));
    const hasActionable = steps.some(s => s.status === 'in_progress' || s.status === 'pending');
    if (!hasActionable) reject('task_completed', 'All steps in this task are already complete', 409);
    const saved = this.platform.store.save(taskRecords, {
      id: task.id,
      status: 'active',
      status_label: null,
      steps,
      alert: null,
      cooldown_until: null,
      waiting_reason: null,
      continuation_count: 0,
      stalled: false,
      stall_reason: null,
      user_replied_at: null,
      has_prompt: false,
      last_progress_at: new Date(Date.now() - TASK_IDLE_DEBOUNCE_MS).toISOString(),
      last_continued_at: null,
      updated_at: nowIso,
      updated_by: actor,
      revision: (task.revision ?? 0) + 1,
    });
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    this.tick();
    return this.view(saved);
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
      if (!task || !['waiting', 'awaiting_user'].includes(task.status) || task.user_replied_at || task.runtime_status) return false;
      const hasAwaitingStep = Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user');
      const text = `${task.status_label || ''} ${task.waiting_reason || ''}`;
      return Boolean(task.status === 'awaiting_user' || task.has_prompt || hasAwaitingStep || /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|决定|意见)/i.test(text));
    };
    const all = this.rawForRoom(roomId);
    const targets = all.filter(task => (taskId && task.id === taskId && ['waiting', 'awaiting_user'].includes(task.status)) || isWaitingForUser(task));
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
    const linked = task.session_ids || [];
    return Boolean(this.platform.store.db.prepare(`SELECT 1 FROM records INDEXED BY session_status WHERE kind='platform-sessions'
      AND json_extract(data,'$.status') IN (${[...LIVE_SESSION_STATUSES].map(() => '?').join(',')})
      AND NOT COALESCE(json_extract(data,'$.authority_revoked'),0) AND json_extract(data,'$.control.state')='active'
      AND (json_extract(data,'$.task_id')=? OR id IN (SELECT value FROM json_each(?))
        OR (? AND json_extract(data,'$.origin_room.id')=? AND (json_extract(data,'$.owner.id')=? OR json_extract(data,'$.execution_actor.id')=?)))
      LIMIT 1`).get(...LIVE_SESSION_STATUSES, task.id, JSON.stringify(linked), !linked.length && task.owner_bot_id ? 1 : 0,
      task.room_id, task.owner_bot_id ?? null, task.owner_bot_id ?? null));
  }

  roomHasPendingDeliveries(roomId) {
    return Boolean(this.pendingDelivery.get(roomId));
  }

  roomHasPendingTimeWakeup(roomId, task, nowMs) {
    const taskCreatedMs = Date.parse(task.created_at || 0) || 0;
    const room = this.platform.store.get('rooms', roomId);
    const members = new Set(room?.members || []);
    const wakeups = this.platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
      AND json_extract(data,'$.rule.kind')='time' AND json_extract(data,'$.enabled')
      AND json_extract(data,'$.archived') IS NOT 1 AND json_extract(data,'$.member_active') IS NOT 0
      AND CAST(json_extract(data,'$.next_due') AS REAL)>?`).all(nowMs);
    for (const row of wakeups) {
      const wakeup = JSON.parse(row.data);
      const nextDue = Number(wakeup.next_due);
      if (!Number.isFinite(nextDue) || nextDue <= nowMs) continue;
      const scopeRoom = wakeup.rule.room || (wakeup.rule.scope?.kind === 'room' ? wakeup.rule.scope.id : null);
      if (scopeRoom && scopeRoom !== roomId) continue;
      if (!scopeRoom && !members.has(wakeup.bot_id)) continue;
      const isOneShot = !wakeup.rule.interval_ms;
      const createdMs = Date.parse(wakeup.createdAt || wakeup.created_at || 0) || 0;
      const updatedMs = Date.parse(wakeup.updatedAt || wakeup.updated_at || 0) || 0;
      const awaitingFirstRun = !wakeup.last_event_id && Math.max(createdMs, updatedMs) >= taskCreatedMs;
      if (isOneShot || awaitingFirstRun) return true;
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

  tick() {
    if (this.platform.draining || !this.platform.runtime) return;
    this.ensureMigrated();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    for (const row of this.watchdogTasks.all()) {
      const task = JSON.parse(row.data);
      const room = this.platform.store.get('rooms', task.room_id);
      if (!room || room.mode !== 'group' || room.archivedAt) continue;

      if (task.status !== 'active' || task.stalled) {
        const clearAfterMs = task.status === 'waiting' && task.has_prompt && task.user_replied_at ? REPLIED_AWAITING_CLEAR_MS
          : ['completed','stopped'].includes(task.status) ? COMPLETED_CLEAR_MS : task.stalled ? STALLED_CLEAR_MS : null;
        if (clearAfterMs == null || nowMs - (Date.parse(task.updated_at || 0) || 0) < clearAfterMs) continue;
        if (this.taskHasLiveSessions(task)) continue;
        if (this.roomHasPendingDeliveries(room.id)) continue;
        if (this.platform.runtime.roomHasActiveWork?.(room.id)) continue;
        const lastActivityMs = Math.max(
          Date.parse(task.user_replied_at || 0) || 0,
          Date.parse(task.last_progress_at || 0) || 0,
          Date.parse(task.updated_at || 0) || 0,
          this.latestTaskSessionFinishMs(task),
        );
        // General 'waiting' tasks stay alive until satisfied or closed (never 10-min auto-purged).
        // Only interactive prompt cards already answered by the user settle cleanly after 8s.
        if (nowMs - lastActivityMs >= clearAfterMs) {
          this.remove(room.id, task.id);
        }
        continue;
      }
      if (this.platform.deliveries.roomChainState(room.id)?.paused) continue;

      // Skip continuation watchdog when an attached live session is kernel-parked (cooling_down)
      if ((task.session_ids || []).some(id => this.platform.store.get(sessionRecords, id)?.status === 'cooling_down')) {
        continue;
      }

      const steps = Array.isArray(task.steps) ? task.steps : [];
      const currentStep = steps.find(s => s.status === 'in_progress') || steps.find(s => s.status === 'pending');
      if (!currentStep) {
        const hasWaitingStep = steps.some(s => ['waiting', 'awaiting_user', 'blocked'].includes(s.status));
        const nextStatus = hasWaitingStep ? 'waiting' : 'completed';
        this.platform.store.save(taskRecords, {
          id: task.id,
          status: nextStatus,
          ...(hasWaitingStep && !task.status_label ? { status_label: '等待条件满足' } : {}),
          updated_at: nowIso,
        });
        if (nextStatus === 'completed') {
          this.platform.runtime?.taskObserver?.destroyTrack?.(task.id);
          try {
            this.platform.room?.closeTaskPrompts?.(room.id, task.id, { reason: '任务已完成' });
          } catch {}
        }
        this.platform.emit('room', { id: room.id });
        this.platform.emit('execution', { room_id: room.id, task_id: task.id });
        continue;
      }

      if (this.taskHasLiveSessions(task)) continue;
      if (this.roomHasPendingDeliveries(room.id)) continue;
      if (this.platform.runtime.roomHasActiveWork?.(room.id)) continue;
      if (this.roomHasPendingTimeWakeup(room.id, task, nowMs)) continue;

      const latestMsg = this.platform.room.latestMessage.get(room.id);
      const latestMsgMs = latestMsg ? (Date.parse(JSON.parse(latestMsg.data).createdAt || 0) || 0) : 0;
      const lastActivityMs = Math.max(
        Date.parse(task.last_progress_at || 0) || 0,
        Date.parse(task.last_continued_at || 0) || 0,
        Date.parse(task.updated_at || 0) || 0,
        latestMsgMs,
        this.latestTaskSessionFinishMs(task),
      );
      if (nowMs - lastActivityMs < TASK_IDLE_DEBOUNCE_MS) continue;

      // Auto-created implicit tasks cleanly auto-complete once all sessions and deliveries settle
      if (task.auto_created) {
        const doneSteps = steps.map(s => (['in_progress', 'pending'].includes(s.status) ? { ...s, status: 'done', updated_at: nowIso } : s));
        this.platform.store.save(taskRecords, {
          id: task.id,
          status: 'completed',
          steps: doneSteps,
          updated_at: nowIso,
        });
        this.platform.runtime?.taskObserver?.destroyTrack?.(task.id);
        try {
          this.platform.room?.closeTaskPrompts?.(room.id, task.id, { reason: '任务已完成' });
        } catch {}
        this.platform.emit('room', { id: room.id });
        this.platform.emit('execution', { room_id: room.id, task_id: task.id });
        continue;
      }

      const taskIntent = normalizeIntent(task.intent);
      const maxAttempts = Number.isSafeInteger(task.max_continuations) && task.max_continuations > 0
        ? task.max_continuations
        : DEFAULT_MAX_CONTINUATIONS;
      const nextCount = (task.continuation_count || 0) + 1;

      if (nextCount > maxAttempts) {
        const targetBot = this.resolveTargetBot(room, task, null);
        this.platform.store.save(taskRecords, {
          id: task.id,
          stalled: true,
          stall_reason: `步骤「${currentStep.title}」连续 ${maxAttempts} 次自动续推后仍无实际进展，已暂停等待处理`,
          continuation_count: maxAttempts,
          last_continued_at: nowIso,
          updated_at: nowIso,
        });
        if (targetBot) {
          const event = this.platform.store.save('platform-events', {
            id: keyOf('task.stalled', task.id, task.revision, nowMs),
            kind: 'event',
            type: 'task.stalled',
            author: { kind: 'platform', id: 'platform' },
            bot_id: targetBot.id,
            space: { kind: 'room', id: room.id },
            roomId: room.id,
            time: nowIso,
            task_id: task.id,
            task_title: task.title,
            task_intent: taskIntent,
            done_criteria: task.done_criteria || '',
            current_step: currentStep,
            steps,
            guidance: `任务「${task.title}」（task_id: ${task.id.slice(0, 8)}）在连续自动续推后仍无实际工具进展，已触发防空转熔断。请向用户坦诚复盘当前真实卡点并调用 update_task(task_id:"${task.id.slice(0, 8)}") 标记 waiting（附 status_label）/ completed / stopped。`,
          });
          this.platform.deliveries.enqueue(
            targetBot.id,
            event,
            [{ id: keyOf('task_loop', task.id), revision: task.revision, kind: 'task_loop' }],
            [],
          );
        }
        this.platform.emit('room', { id: room.id });
        this.platform.emit('execution', { room_id: room.id, task_id: task.id });
        continue;
      }

      const targetBot = this.resolveTargetBot(room, task, currentStep);
      if (!targetBot) continue;

      this.platform.store.save(taskRecords, {
        id: task.id,
        continuation_count: nextCount,
        last_continued_at: nowIso,
        updated_at: nowIso,
      });

      const continueGuidance = taskIntent === 'inquiry'
        ? `任务「${task.title}」（task_id: ${task.id.slice(0, 8)}，调研探讨 inquiry）步骤 [${currentStep.id}]「${currentStep.title}」尚未完结但关联工作会话已空闲（自动续推 ${nextCount}/${maxAttempts}）。严禁改线上或设周期提醒：若需继续只读查证请立刻调工具；若已查清需等待用户或外部条件，调 update_task(task_id:"${task.id.slice(0, 8)}", status:"waiting", status_label:"等待确认")；若已答复完结，标 completed。`
        : `任务「${task.title}」（task_id: ${task.id.slice(0, 8)}，施工执行 execute）步骤 [${currentStep.id}]「${currentStep.title}」尚未完结但关联工作会话已空闲（自动续推 ${nextCount}/${maxAttempts}）。请按已授权范围调工具/续跑原会话推进；若需等待外部条件或用户拍板请标 waiting（附自由 status_label 与 waiting_reason）或 stopped；若全部完成请标 completed 并向用户交付。`;

      const event = this.platform.store.save('platform-events', {
        id: keyOf('task.continue', task.id, task.revision, nextCount, nowMs),
        kind: 'event',
        type: 'task.continue',
        author: { kind: 'platform', id: 'platform' },
        bot_id: targetBot.id,
        space: { kind: 'room', id: room.id },
        roomId: room.id,
        time: nowIso,
        task_id: task.id,
        task_title: task.title,
        task_intent: taskIntent,
        done_criteria: task.done_criteria || '',
        current_step: currentStep,
        steps,
        attempt: nextCount,
        max_attempts: maxAttempts,
        guidance: continueGuidance,
      });
      this.platform.deliveries.enqueue(
        targetBot.id,
        event,
        [{ id: keyOf('task_loop', task.id), revision: task.revision, kind: 'task_loop' }],
        [],
      );
      this.platform.emit('room', { id: room.id });
      this.platform.emit('execution', { room_id: room.id, task_id: task.id });
    }
  }
}
