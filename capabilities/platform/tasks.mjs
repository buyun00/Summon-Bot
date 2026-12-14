import { randomUUID } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';
import { gateVerificationCacheRecords } from './cognition-store.mjs';

export const taskRecords = 'room-tasks';

const TASK_STATUSES = new Set(['active', 'waiting', 'completed', 'cancelled']);
const TASK_INTENTS = new Set(['inquiry', 'execute']);
const STEP_STATUSES = new Set(['pending', 'in_progress', 'waiting', 'done', 'blocked', 'skipped']);
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'awaiting_input', 'needs_input', 'stopping']);
const WORK_QUIET_THRESHOLD_MS = 120_000;
const HEAVY_EXEC_THRESHOLD_MS = 6_000;
const TASK_AUDIT_IDLE_MS = 120_000;
const TASK_AUDIT_REPEAT_MS = 180_000;
const STALE_WAITING_AUDIT_MS = 15 * 60_000;
const MAX_TASK_AUDITS = 2;
const COMPLETED_CLEAR_MS = 20_000;
const MAX_MILESTONES = 12;
const MAX_STAGES = 12;
const MAX_STAGED_PER_ROOM = 32;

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

function normalizeStepStatus(raw, fallback = 'pending') {
  if (raw == null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (STEP_STATUSES.has(s)) return s;
  if (s === 'pending_verify') return 'in_progress';
  if (s === 'awaiting_user') return 'waiting';
  reject('invalid_task', `Invalid step status: ${raw}`);
}

function normalizeStep(raw, index, roomMembers, nowIso, priorStep = null, memberNameMap = null) {
  const id = cleanText(raw?.id || priorStep?.id || `s${index + 1}`, 48) || `s${index + 1}`;
  const title = cleanText(raw?.title ?? priorStep?.title ?? '', 140);
  if (!title) reject('invalid_task', `Step ${id} requires a non-empty title`);
  const status = raw?.status !== undefined
    ? normalizeStepStatus(raw.status, priorStep?.status ?? 'pending')
    : (priorStep?.status ?? 'pending');
  const owner = raw?.owner !== undefined
    ? normalizeOwner(raw.owner, roomMembers, memberNameMap)
    : (priorStep?.owner ?? null);
  const gate_hint = raw?.gate_hint !== undefined
    ? cleanText(raw.gate_hint, 32)
    : (priorStep?.gate_hint ?? '');
  const note = raw?.note !== undefined
    ? cleanText(raw.note, 260)
    : (priorStep?.note ?? '');
  const changed = !priorStep
    || priorStep.status !== status
    || priorStep.title !== title
    || priorStep.owner !== owner
    || (priorStep.gate_hint ?? '') !== gate_hint
    || (priorStep.note ?? '') !== note;
  return {
    id,
    title,
    owner,
    status,
    ...(gate_hint ? { gate_hint } : {}),
    ...(note ? { note } : {}),
    updated_at: changed ? nowIso : (priorStep?.updated_at || nowIso),
  };
}

function upsertSteps(existingSteps, incomingSteps, roomMembers, nowIso, memberNameMap, { replace = false, removeIds = [] } = {}) {
  const priorList = Array.isArray(existingSteps) ? existingSteps : [];
  const priorById = new Map(priorList.map(s => [s.id, s]));
  let next;

  if (replace) {
    if (!incomingSteps.length || incomingSteps.length > MAX_STAGES) {
      reject('invalid_task', `Task steps must contain 1 to ${MAX_STAGES} items`);
    }
    const seen = new Set();
    next = incomingSteps.map((raw, idx) => {
      const step = normalizeStep(raw, idx, roomMembers, nowIso, raw?.id ? priorById.get(raw.id) : null, memberNameMap);
      if (seen.has(step.id)) step.id = `${step.id}-${idx + 1}`;
      seen.add(step.id);
      return step;
    });
  } else {
    next = priorList.map(s => ({ ...s }));
    for (const raw of incomingSteps) {
      if (!raw || typeof raw !== 'object') continue;
      const matchIdx = raw.id ? next.findIndex(s => s.id === raw.id) : -1;
      if (matchIdx >= 0) {
        next[matchIdx] = normalizeStep(raw, matchIdx, roomMembers, nowIso, next[matchIdx], memberNameMap);
        continue;
      }
      if (next.length >= MAX_STAGES) {
        reject('invalid_task', `Task cannot exceed ${MAX_STAGES} macro stages`);
      }
      const existingIds = new Set(next.map(s => s.id));
      const added = normalizeStep(raw, next.length, roomMembers, nowIso, null, memberNameMap);
      while (existingIds.has(added.id)) added.id = `${added.id}-${next.length + 1}`;
      const insertBeforeId = typeof raw.insert_before === 'string' ? raw.insert_before.trim() : '';
      const insertIdx = insertBeforeId ? next.findIndex(s => s.id === insertBeforeId) : -1;
      if (insertIdx >= 0) next.splice(insertIdx, 0, added);
      else next.push(added);
    }
  }

  if (Array.isArray(removeIds) && removeIds.length) {
    const drop = new Set(removeIds.map(v => String(v || '').trim()).filter(Boolean));
    next = next.filter(s => !drop.has(s.id));
  }
  return next;
}

function normalizeGate(raw, prior = null, { goalRevision = 1, stageId = null, forceRotate = false } = {}) {
  if (raw === null) return null;
  if (raw === undefined) return prior || null;
  if (typeof raw !== 'object' || Array.isArray(raw)) reject('invalid_task', 'Invalid gate specification');
  const total = Number.isSafeInteger(raw.total) && raw.total > 0 ? raw.total : (prior?.total ?? null);
  const current = Number.isSafeInteger(raw.current) && raw.current >= 0 ? raw.current : (prior?.current ?? 0);
  const label = raw.label !== undefined ? cleanText(raw.label, 48) : (prior?.label || '');
  const reason = raw.reason !== undefined ? cleanText(raw.reason, 180) : (prior?.reason || '');
  const locked = raw.locked !== undefined ? Boolean(raw.locked) : Boolean(prior?.locked);
  const resolvedStageId = typeof raw.stage_id === 'string' && raw.stage_id.trim()
    ? raw.stage_id.trim().slice(0, 48)
    : (stageId || prior?.stage_id || null);
  const newlyLocked = locked && !prior?.locked;
  const stageChangedWhileLocked = Boolean(
    locked && prior?.locked && (
      forceRotate
      || (prior.locked_goal_revision != null && prior.locked_goal_revision !== goalRevision)
      || (resolvedStageId && prior.stage_id && resolvedStageId !== prior.stage_id)
      || (current !== (prior.current ?? 0))
    )
  );
  const rotateGate = newlyLocked || stageChangedWhileLocked;
  const gateId = rotateGate
    ? `gate_${randomUUID().slice(0, 12)}`
    : (prior?.gate_id || `gate_${randomUUID().slice(0, 12)}`);
  const gateRevision = rotateGate
    ? ((prior?.gate_revision || 0) + 1)
    : (prior?.gate_revision || 1);
  return {
    kind: 'user_approval',
    gate_id: gateId,
    gate_revision: gateRevision,
    ...(resolvedStageId ? { stage_id: resolvedStageId } : {}),
    ...(total != null ? { total } : {}),
    current,
    ...(label ? { label } : {}),
    ...(reason ? { reason } : {}),
    locked,
    ...(locked ? {
      locked_at: rotateGate ? new Date().toISOString() : (prior?.locked_at || new Date().toISOString()),
      locked_goal_revision: goalRevision,
    } : {
      ...(prior?.released_by ? { released_by: prior.released_by } : {}),
      ...(prior?.released_at ? { released_at: prior.released_at } : {}),
      ...(prior?.released_evidence_id ? { released_evidence_id: prior.released_evidence_id } : {}),
    }),
    ...(Array.isArray(prior?.consumed_evidence_ids) && prior.consumed_evidence_ids.length
      ? { consumed_evidence_ids: prior.consumed_evidence_ids.slice(-20) }
      : {}),
  };
}

const GATE_NEGATIVE_OR_QUESTION_RE = /(不同意|不批准|不通过|不放行|暂不|先不|别急|别动|别做|拒绝|否决|反对|退回|打回|不是|不要|不行|不对|先别|别继续|先停|暂停|取消|算了|改一下|重新|修改|调整|再议|稍后|缓一缓|等等|进度如何|怎么样了|到哪一步|我先看看|先看看|先等等|等一下|\bno\b|\bnot\b|\bnope\b|\breject|\bdeny|\bdecline|\brefuse|\bdon'?t\b|\bdo not\b|\bhold\b|\bwait\b|\bstop\b|\bcancel\b|\bpause\b|status\?|[？?]\s*$)/iu;
const GATE_CLEAR_AFFIRMATIVE_RE = /^(?:(?:好|好的|可以|没问题|同意|批准|放行|通过|确认|继续|继续吧|继续下一阶段|推进下一阶段|进入下一阶段|按这个做|就这么做|开始下一阶段|ok|okay|lgtm|approved|approve|proceed|go ahead|continue|looks good)[！!。.,，\s]*)+$/iu;

function normalizeBusinessStatusInput(rawStatus, rawReason, existing = null) {
  const explicitReason = rawReason !== undefined ? cleanText(rawReason, 260) : undefined;
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    const implicitStatus = explicitReason && (!existing || !['completed', 'cancelled'].includes(existing.status))
      ? 'waiting'
      : undefined;
    return { status: implicitStatus, waiting_reason: explicitReason };
  }
  const text = String(rawStatus).trim();
  const lower = text.toLowerCase();
  if (lower === 'stopped') return { status: 'cancelled', waiting_reason: explicitReason };
  if (TASK_STATUSES.has(lower)) return { status: lower, waiting_reason: explicitReason };
  if (lower === 'pending_verify') return { status: 'active', waiting_reason: explicitReason };
  if (lower === 'awaiting_user') return { status: 'waiting', waiting_reason: explicitReason || '等你确认' };
  return { status: 'waiting', waiting_reason: explicitReason || cleanText(text, 120) };
}

function deriveStatus(explicitStatus, steps, existingStatus = null, stepsChangedToActive = false) {
  if (explicitStatus === 'cancelled') return 'cancelled';
  if (explicitStatus === 'completed') return 'completed';
  if (explicitStatus === 'waiting') return 'waiting';
  const hasActionable = steps.some(s => s.status === 'in_progress' || s.status === 'pending');
  const hasWaiting = steps.some(s => s.status === 'waiting' || s.status === 'blocked');
  const allClosed = steps.length > 0 && steps.every(s => s.status === 'done' || s.status === 'skipped');
  if (allClosed) return 'completed';
  if (explicitStatus === 'active') {
    if (!hasActionable) return hasWaiting ? 'waiting' : 'completed';
    return 'active';
  }
  if (existingStatus === 'waiting' && !stepsChangedToActive) return 'waiting';
  if (hasWaiting && !steps.some(s => s.status === 'in_progress')) return 'waiting';
  if (hasActionable) return 'active';
  return hasWaiting ? 'waiting' : 'completed';
}

function currentActionableStep(steps = []) {
  return steps.find(s => s.status === 'in_progress')
    || steps.find(s => s.status === 'pending')
    || steps.find(s => s.status === 'waiting')
    || steps.find(s => s.status === 'blocked')
    || null;
}

// Priority strictly favors user-blocking gates, then live working tasks, then active, then waiting/stalled last.
function taskPriority(task) {
  if (task.gate?.locked) return 0;
  if (task.status === 'active' && task.liveness?.state === 'working') return 1;
  if (task.status === 'active' && !task.stalled) return 2;
  if (task.status === 'active' && task.stalled) return 3;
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

function isHeavySession(session, nowMs = Date.now()) {
  if (!session) return false;
  const engine = String(session.engine || '').toLowerCase();
  if (engine && engine !== 'exec') return true;
  if (session.access === 'write') return true;
  const startedMs = Date.parse(session.created_at || 0) || nowMs;
  return (nowMs - startedMs) >= HEAVY_EXEC_THRESHOLD_MS;
}

export class TaskManager {
  constructor(platform) {
    this.platform = platform;
    this.migrated = false;
    this.stagedByRoom = new Map(); // roomId -> Proposal[]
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
    const times = "json_extract(data,'$.updated_at') AS updated,json_extract(data,'$.created_at') AS created";
    this.taskSessionTimes = platform.store.db.prepare(`SELECT ${times} FROM records
      WHERE kind='platform-sessions' AND json_extract(data,'$.task_id')=?
      UNION ALL SELECT ${times} FROM json_each(?) AS linked JOIN records ON records.kind='platform-sessions' AND records.id=linked.value`);
    this.watchdogTasks = platform.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND json_extract(data,'$.status') IN ('active','waiting','completed','cancelled')
      ORDER BY created_at,rowid`);
  }

  ensureMigrated() {
    if (this.migrated || !this.platform?.store) return;
    this.migrated = true;
    try {
      const nowIso = new Date().toISOString();
      const all = this.platform.store.list(taskRecords);
      const byId = new Map(all.map(t => [t.id, t]));

      // Pass 1: Collapse legacy parent_id child tasks cleanly (zero legacy compat layer)
      for (const task of all) {
        if (task.status === 'stopped' || task.status === 'cancelled' || task.auto_created === true) {
          this.platform.store.remove(taskRecords, task.id);
          byId.delete(task.id);
          continue;
        }
        if (task.parent_id) {
          const parent = byId.get(task.parent_id);
          if (task.status === 'completed') {
            this.platform.store.remove(taskRecords, task.id);
            byId.delete(task.id);
            continue;
          }
          if (parent && !['completed', 'cancelled', 'stopped'].includes(parent.status)) {
            if (task.gate?.locked) {
              // Keep locked gated child as an independent top-level goal so user approval isn't lost
              continue;
            }
            const childSids = Array.isArray(task.session_ids) ? task.session_ids : [];
            const mergedSids = [...new Set([...(parent.session_ids || []), ...childSids])];
            this.platform.store.save(taskRecords, { id: parent.id, session_ids: mergedSids, updated_at: nowIso });
            parent.session_ids = mergedSids;
            for (const sid of childSids) {
              const sess = this.platform.store.get(sessionRecords, sid);
              if (sess && sess.task_id === task.id) {
                this.platform.store.save(sessionRecords, { id: sess.id, task_id: parent.id });
              }
            }
            this.platform.store.remove(taskRecords, task.id);
            byId.delete(task.id);
            continue;
          }
          // Orphan child whose parent is gone: remove idle ungated orphans, promote truly live or gated work
          if (!task.gate?.locked && !this.taskHasLiveSessions(task)) {
            this.platform.store.remove(taskRecords, task.id);
            byId.delete(task.id);
            continue;
          }
        }
      }

      // Pass 2: Normalize remaining top-level goals & steps
      for (const task of [...byId.values()]) {
        const patch = { id: task.id };
        let dirty = false;
        if (task.parent_id !== undefined) { patch.parent_id = undefined; dirty = true; }
        if (task.has_prompt !== undefined) { patch.has_prompt = undefined; dirty = true; }
        if (task.user_replied_at !== undefined) { patch.user_replied_at = undefined; dirty = true; }

        let nextStatus = task.status;
        if (nextStatus === 'awaiting_user') { nextStatus = 'waiting'; patch.status = 'waiting'; dirty = true; }
        else if (nextStatus === 'cooling_down' || nextStatus === 'pending_verify') { nextStatus = 'active'; patch.status = 'active'; dirty = true; }

        if (nextStatus === 'active' && task.status_label) {
          patch.status_label = null;
          dirty = true;
        }

        if (Array.isArray(task.steps) && task.steps.length) {
          let stepsDirty = false;
          const lastAdvancedIdx = task.steps.reduce((acc, s, idx) => (['done', 'in_progress'].includes(s.status) ? idx : acc), -1);
          const cleanedSteps = task.steps.map((s, idx) => {
            if (nextStatus === 'completed' && !['done', 'skipped'].includes(s.status)) {
              stepsDirty = true;
              return { ...s, status: 'done', updated_at: nowIso };
            }
            if (s.status === 'pending_verify') {
              stepsDirty = true;
              return { ...s, status: idx < lastAdvancedIdx ? 'done' : 'in_progress', updated_at: nowIso };
            }
            if (s.status === 'awaiting_user') {
              stepsDirty = true;
              return { ...s, status: 'waiting', updated_at: nowIso };
            }
            return s;
          });
          if (stepsDirty) { patch.steps = cleanedSteps; dirty = true; }
        }

        if (task.gate && typeof task.gate === 'object') {
          if ('every_n' in task.gate || 'next_at' in task.gate || 'counted_children' in task.gate || 'user_replied_at' in task.gate || !task.gate.gate_id) {
            patch.gate = normalizeGate(task.gate, null, { goalRevision: task.goal_revision || 1 });
            dirty = true;
          }
        }
        if (!Number.isSafeInteger(task.goal_revision) || task.goal_revision < 1) {
          patch.goal_revision = 1;
          dirty = true;
        }
        if (dirty) this.platform.store.save(taskRecords, patch);
      }
    } catch {}
  }

  stewardBotId(room, task = null) {
    if (room?.lead_bot_id && room.members?.includes(room.lead_bot_id)) return room.lead_bot_id;
    const botMembers = (room?.members || []).filter(m => m && m !== 'user');
    if (botMembers.length === 1) return botMembers[0];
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

  listStagedProposals(roomId) {
    return this.stagedByRoom.get(roomId) || [];
  }

  stageProposal(roomId, proposal) {
    if (!roomId || !proposal) return proposal;
    const list = this.stagedByRoom.get(roomId) || [];
    list.push(proposal);
    if (list.length > MAX_STAGED_PER_ROOM) list.splice(0, list.length - MAX_STAGED_PER_ROOM);
    this.stagedByRoom.set(roomId, list);

    const observer = this.platform.runtime?.taskObserver;
    const hasObserverModel = Boolean(this.platform.models?.resolveTaskObserver?.()?.id);
    if (observer?.onStagedProposal && hasObserverModel) {
      observer.onStagedProposal(roomId, proposal);
    } else if (proposal.requested_status === 'completed' || proposal.clear || proposal.title) {
      // Fallback when no TaskObserver model is configured: escalate major proposals directly to Steward
      this.escalateToSteward(roomId, {
        kind: proposal.requested_status === 'completed' ? 'stage_ready' : 'scope_change',
        task_id: proposal.task_id || null,
        summary: `${proposal.bot_name} 暂存了任务变更请求（${proposal.task_title || proposal.title || '当前目标'}：${proposal.requested_status || '更新'}）`,
      });
    }
    return proposal;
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

  computeTaskLiveness(task, roomActivities = [], activeTasks = null, precomputedLive = null) {
    const nowMs = Date.now();
    const liveSessions = Array.isArray(precomputedLive) ? precomputedLive : this.liveSessionsForTask(task);
    const stepOwners = new Set((task.steps || []).filter(s => s.status === 'in_progress' && s.owner && s.owner !== 'user').map(s => s.owner));
    const taskActorIds = new Set([
      ...stepOwners,
      ...(task.owner_bot_id ? [task.owner_bot_id] : []),
    ]);
    const activeCount = Array.isArray(activeTasks) ? activeTasks.length : 1;
    // Exclude session-projected phases (already measured with liveSilenceInfo above) so cooling/silent sessions never spoof green liveness!
    const nonDialoguePhases = new Set(['fast_read', 'session', 'waiting_input', 'planned']);
    const activeBotActivities = (roomActivities || []).filter(act =>
      !nonDialoguePhases.has(act.phase) && (
        (act.task_id && act.task_id === task.id)
        || (!act.task_id && act.bot_id && (taskActorIds.has(act.bot_id) || activeCount <= 1))
      ));

    let bestSilentMs = Infinity;
    let bestActivityText = '';
    let bestActorId = null;
    let bestSessionCreatedAt = 0;

    const sessionSummaries = liveSessions.map(s => {
      const silence = this.platform.exec?.liveSilenceInfo?.(s.id) || null;
      const updatedMs = Date.parse(s.updated_at || s.created_at || 0) || nowMs;
      const createdMs = Date.parse(s.created_at || 0) || nowMs;
      let silentMs = silence ? silence.silentMs : Math.max(0, nowMs - updatedMs);
      let childProg = '';
      if (s.engine === 'pi') {
        const children = this.platform.executions?.openChildren?.(s.id) || [];
        for (const child of children) {
          const childSilence = this.platform.exec?.liveSilenceInfo?.(child.id) || null;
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
      if (isWorkingSess && (silentMs < bestSilentMs || (heavy && bestSilentMs >= WORK_QUIET_THRESHOLD_MS && silentMs < WORK_QUIET_THRESHOLD_MS))) {
        bestSilentMs = silentMs;
        bestActivityText = displayText;
        bestActorId = botId;
        bestSessionCreatedAt = createdMs;
      }
      return {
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
      };
    });

    // BUG-LT-01 root fix: Active thinking/tool bots ALWAYS refresh task liveness even when a quiet pi session exists!
    const hasLiveBot = activeBotActivities.length > 0;
    if (hasLiveBot) {
      const preferredAct = activeBotActivities[0];
      if (!Number.isFinite(bestSilentMs) || bestSilentMs >= WORK_QUIET_THRESHOLD_MS) {
        bestSilentMs = 0;
        if (!bestActivityText || bestSilentMs === 0) {
          const actText = cleanDisplayText(preferredAct?.text || '', 90);
          if (actText) {
            bestActivityText = actText;
            bestActorId = preferredAct?.bot_id || null;
          }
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

  listForRoom(roomId) {
    const raw = this.rawForRoom(roomId);
    if (!raw.length) return [];
    const activities = this.platform.runtime?.roomActivities?.(roomId) || [];
    const activeTasks = raw.filter(t => t.status === 'active');
    return raw
      .map(task => this.view(task, activities, activeTasks))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = taskPriority(a);
        const pb = taskPriority(b);
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      });
  }

  view(taskOrId, roomActivities = null, activeTasks = null, activeSessions = null) {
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
    const nowMs = Date.now();
    const sessions = orderedIds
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
        live_progress: s.live_progress || null,
        waiting_reason: s.waiting_reason || null,
        bot_id: s.execution_actor?.id || s.bot_id || null,
        created_at: s.created_at || null,
        updated_at: s.updated_at || s.created_at || null,
      }));
    const activities = roomActivities ?? (this.platform.runtime?.roomActivities?.(task.room_id, activeSessions) || []);
    const liveness = this.computeTaskLiveness(task, activities, activeTasks, liveForTask);
    const status_label = task.gate?.locked ? '等你确认' : null;
    return {
      ...task,
      kind: 'task',
      gate: task.gate ?? null,
      intent: normalizeIntent(task.intent),
      status_label,
      liveness,
      session_ids: sessionIds,
      sessions,
      handoffs: this.listHandoffs(task.id, task.room_id),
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

  buildWorkState(roomId, context = { actor: { kind: 'user', id: 'user' } }, shared = null) {
    const room = this.platform.store.get('rooms', roomId);
    const stop_epoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (!room || room.archivedAt) {
      return { stop_epoch, tasks: [], open_prompts: [], live_executions: [], active_wakeups: [], summary: { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null } };
    }
    const activeSessions = shared?.activeSessions || null;
    const activities = shared?.activities || this.platform.runtime?.roomActivities?.(roomId, activeSessions) || [];
    const raw = this.rawForRoom(roomId).filter(t => t.status !== 'cancelled');
    const activeTasks = raw.filter(t => t.status === 'active');
    const tasks = raw
      .map(t => this.view(t, activities, activeTasks, activeSessions))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = taskPriority(a);
        const pb = taskPriority(b);
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      });

    const nowMs = Date.now();
    const rawExecs = this.platform.executions?.roomLiveViews?.({ kind: 'room', id: roomId }, context, shared) || [];
    const live_executions = rawExecs.map(e => ({
      ...e,
      is_heavy: e.execution_ref?.kind === 'session' ? isHeavySession(e, nowMs) : false,
    }));

    const open_prompts = (this.platform.room?.listOpenPrompts?.(roomId) || []).map(p => ({
      message_id: p.message_id,
      kind: p.kind,
      sender_id: p.sender_id,
      sender_name: p.sender_name,
      title: p.title,
      preview: p.preview,
      ...(p.task_id ? { task_id: p.task_id } : {}),
    }));

    const active_wakeups = (this.platform.deliveries?.listRoomTimeWakeups?.(roomId) || []).map(w => ({
      ...w,
      bot_name: this.platform.actorLabel?.(w.bot_id) || w.bot_id,
    }));

    const summary = this.deriveWorkSummary(room, tasks, live_executions, activities, open_prompts);
    return {
      stop_epoch,
      tasks,
      open_prompts,
      live_executions,
      active_wakeups,
      summary,
    };
  }

  deriveWorkSummary(room, tasks, liveExecutions, activities, openPrompts = []) {
    const visibleTasks = tasks.filter(t => t && t.status !== 'cancelled');
    const substantiveActs = (activities || []).filter(a => a.phase !== 'fast_read');
    const sessionExecs = (liveExecutions || []).filter(e => e.execution_ref?.kind === 'session');
    const heavyOrAllSessions = sessionExecs.filter(e => e.is_heavy);
    const displayExecs = heavyOrAllSessions.length ? heavyOrAllSessions : sessionExecs;

    if (!visibleTasks.length && !sessionExecs.length && !substantiveActs.length && !openPrompts.length) {
      return { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null };
    }

    const activeGoals = visibleTasks.filter(t => t.status === 'active');
    const lockedGoal = visibleTasks.find(t => t.gate?.locked) || null;

    const goalProgressOf = goal => {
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
    };

    // Priority 1: Room-level open user prompt (completely decoupled from task lifecycle!)
    if (openPrompts.length && !lockedGoal) {
      const primary = activeGoals[0] || visibleTasks[0] || null;
      const gp = activeGoals.length <= 1 ? goalProgressOf(primary) : { progress: '', railPct: null };
      const p0 = openPrompts[0];
      return {
        visible: true,
        tone: 'warn',
        live: false,
        title: cleanText(activeGoals.length > 1 ? `${activeGoals.length} 条主线进行中` : (primary?.title || p0.sender_name || '等你确认'), 60),
        progress: gp.progress,
        detail: cleanDisplayText(p0.title || p0.preview || '等你确认', 90),
        started_at: null,
        silent_ms: 0,
        rail_pct: gp.railPct,
      };
    }

    // Priority 2: Platform-locked milestone gate
    if (lockedGoal) {
      const gp = goalProgressOf(lockedGoal);
      return {
        visible: true,
        tone: 'warn',
        live: false,
        title: cleanText(lockedGoal.title, 60),
        progress: gp.progress,
        detail: cleanDisplayText(lockedGoal.gate.reason || lockedGoal.waiting_reason || '已完成当前阶段，等你确认', 90),
        started_at: null,
        silent_ms: 0,
        rail_pct: gp.railPct,
      };
    }

    // Pure live execution fallback when no formal Goal exists (quick ad-hoc solo work!)
    if (!visibleTasks.length) {
      const primaryExec = displayExecs[0] || liveExecutions[0] || null;
      const primaryAct = substantiveActs[0] || null;
      const botId = primaryExec?.execution_actor?.id || primaryExec?.bot_id || primaryAct?.bot_id || null;
      const botName = botId ? (this.platform.actorLabel?.(botId) || botId) : '执行中';
      const silence = primaryExec?.execution_ref?.id ? this.platform.exec?.liveSilenceInfo?.(primaryExec.execution_ref.id) : null;
      const silentMs = silence?.silentMs ?? 0;
      const isQuiet = Boolean(primaryExec && silentMs >= WORK_QUIET_THRESHOLD_MS && !substantiveActs.length);
      const isWaiting = Boolean(primaryExec && ['needs_input', 'awaiting_input'].includes(primaryExec.status));
      const detail = isWaiting
        ? (primaryExec.waiting_reason || '等待处理')
        : isQuiet
          ? formatShortQuiet(silentMs)
          : (primaryExec?.work_summary || primaryExec?.live_progress || primaryAct?.text || '处理中');
      const startedAt = Date.parse(primaryExec?.created_at || primaryAct?.started_at || 0) || Date.now();
      return {
        visible: true,
        tone: (isWaiting || isQuiet) ? 'warn' : 'ok',
        live: !isWaiting && !isQuiet,
        title: cleanText(displayExecs.length > 1 ? `${displayExecs.length} 项进行中` : botName, 60),
        progress: '',
        detail: cleanDisplayText(detail, 90),
        started_at: (!isWaiting && !isQuiet) ? startedAt : null,
        silent_ms: quantizeSilentMs(silentMs),
        rail_pct: null,
      };
    }

    // Priority 3: Union of ALL live working tasks, sessions, and thinking bots (BUG-LT-17 + BUG-LT-01 root fix!)
    const workingExecs = displayExecs.filter(e => {
      if (['needs_input', 'awaiting_input'].includes(e.status)) return false;
      const silence = this.platform.exec?.liveSilenceInfo?.(e.execution_ref?.id);
      return !silence || silence.silentMs < WORK_QUIET_THRESHOLD_MS;
    });
    const workingTasks = visibleTasks.filter(t => t.liveness?.state === 'working');
    const anyLive = workingTasks.length > 0 || workingExecs.length > 0 || substantiveActs.length > 0;

    if (anyLive) {
      const primary = workingTasks[0] || activeGoals[0] || visibleTasks[0];
      const multiActive = activeGoals.length > 1;
      const gp = multiActive ? { progress: '', railPct: null } : goalProgressOf(primary);
      const title = multiActive ? `${activeGoals.length} 条主线并行` : primary.title;

      // Atomic detail selection (BUG-LT-08 root fix: never stitch unrelated owner & summary!)
      let detail = '';
      const obsUpdatedMs = Date.parse(primary.live_summary_updated_at || 0) || 0;
      const latestSessMs = primary.liveness?.latest_session_started_ms || 0;
      const observerSummaryFresh = Boolean(primary.live_summary && primary.live_summary_scope === 'task' && obsUpdatedMs >= latestSessMs);
      const multiLiveOnPrimary = (primary.liveness?.live_sessions || []).filter(s => s.is_heavy).length > 1;

      if ((observerSummaryFresh || multiLiveOnPrimary) && primary.live_summary) {
        // Whole-task synthesis from TaskObserver: display directly without prepending a single bot name!
        detail = primary.live_summary;
      } else if (primary.liveness?.active_bot_id && primary.liveness?.activity_text) {
        const actorName = primary.liveness.active_bot_id !== 'user' ? (this.platform.actorLabel?.(primary.liveness.active_bot_id) || '') : '';
        const text = primary.liveness.activity_text;
        detail = actorName && !text.startsWith(actorName) ? `${actorName} · ${text}` : text;
      } else if (workingExecs[0]) {
        const ex = workingExecs[0];
        const bid = ex.execution_actor?.id || ex.bot_id;
        const actorName = bid ? (this.platform.actorLabel?.(bid) || '') : '';
        const text = cleanDisplayText(ex.work_summary || ex.live_progress || '运行中', 80);
        detail = actorName && !text.startsWith(actorName) ? `${actorName} · ${text}` : text;
      } else if (primary.live_summary) {
        detail = primary.live_summary;
      } else if (substantiveActs[0]) {
        const act = substantiveActs[0];
        const actorName = act.bot_id ? (this.platform.actorLabel?.(act.bot_id) || '') : '';
        const text = cleanDisplayText(act.text || '处理中', 80);
        detail = actorName && !text.startsWith(actorName) ? `${actorName} · ${text}` : text;
      } else {
        detail = primary.progress?.current_step_title || '推进中';
      }

      const activeStarted = Date.parse(
        workingExecs[0]?.created_at
        || primary.liveness?.live_sessions?.[0]?.started_at
        || primary.created_at
        || 0,
      ) || null;
      return {
        visible: true,
        tone: 'ok',
        live: true,
        title: cleanText(title, 60),
        progress: gp.progress,
        detail: cleanDisplayText(detail, 90),
        started_at: activeStarted,
        silent_ms: 0,
        rail_pct: gp.railPct,
      };
    }

    // Priority 4: All work idle — completed / waiting / cooling / truly stalled
    const primary = visibleTasks[0];
    const gp = visibleTasks.length > 1 && activeGoals.length > 1
      ? { progress: '', railPct: null }
      : goalProgressOf(primary);

    if (primary.status === 'completed') {
      return {
        visible: true,
        tone: 'ok',
        live: false,
        title: cleanText(primary.title, 60),
        progress: gp.progress,
        detail: '已完成',
        started_at: null,
        silent_ms: 0,
        rail_pct: 100,
      };
    }

    if (primary.status === 'waiting') {
      return {
        visible: true,
        tone: 'warn',
        live: false,
        title: cleanText(primary.title, 60),
        progress: gp.progress,
        detail: cleanDisplayText(primary.waiting_reason || '等待中', 90),
        started_at: null,
        silent_ms: 0,
        rail_pct: gp.railPct,
      };
    }

    const quietMs = primary.liveness?.silent_ms || WORK_QUIET_THRESHOLD_MS;
    const quietText = formatShortQuiet(quietMs);
    return {
      visible: true,
      tone: 'warn',
      live: false,
      title: cleanText(primary.title, 60),
      progress: gp.progress,
      detail: primary.audit_count > 0 ? `${quietText} · 核实中` : quietText,
      started_at: null,
      silent_ms: quantizeSilentMs(quietMs),
      rail_pct: gp.railPct,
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

  archiveTaskCase(task, { reason = 'snapshot', terminalStatus = null } = {}) {
    if (!task?.id || !this.platform?.cognitionStore) return null;
    try {
      const originMsg = task.origin_message_id ? this.platform.room?.getMessage?.(task.origin_message_id) : null;
      const sessions = (task.session_ids || [])
        .map(sid => this.platform.store.get(sessionRecords, sid))
        .filter(Boolean);
      return this.platform.cognitionStore.archiveWorkCase(task, {
        reason,
        terminalStatus,
        originMessage: originMsg,
        sessions,
      });
    } catch {
      return null;
    }
  }

  /**
   * Read-only phase of lazy natural-language release verification (Section 4.3 / R04):
   * validates message authority, timestamp, unambiguity, prompt-card correlation, and
   * evaluates/caches the verdict WITHOUT unlocking the gate or consuming evidence.
   */
  evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    if (!roomId || !task?.gate?.locked) return { approved: false, code: 'gate_not_locked', reason: 'Gate is not locked' };
    const cleanMsgId = typeof releaseMessageId === 'string' ? releaseMessageId.trim() : '';
    if (!cleanMsgId) return { approved: false, code: 'release_message_required', reason: 'A user confirmation or release_message_id is required to unlock this stage gate' };

    const msg = this.platform.room?.getMessage?.(cleanMsgId);
    if (!msg || msg.roomId !== roomId) {
      return { approved: false, code: 'release_message_not_found', reason: 'Release message not found in this Room' };
    }
    if (msg.senderId !== 'user') {
      return { approved: false, code: 'release_unauthorized_sender', reason: 'Only the user can release a stage gate' };
    }
    const lockMs = Date.parse(task.gate.locked_at || 0) || 0;
    const msgMs = Date.parse(msg.createdAt || 0) || 0;
    if (lockMs > 0 && msgMs < lockMs) {
      return { approved: false, code: 'release_message_predates_lock', reason: 'Release message predates the current stage lock' };
    }

    // Check if this message was already consumed for another gate or another goal revision
    const consumedKey = keyOf('gate-evidence', cleanMsgId);
    const consumedRec = this.platform.store.get('gate-consumed-evidence', consumedKey);
    if (consumedRec) {
      if (consumedRec.task_id === task.id && consumedRec.gate_id === task.gate.gate_id) {
        return { approved: true, idempotent: true, task, consumed_key: consumedKey, msg_version: msg.updatedAt || msg.createdAt || 'v1' };
      }
      return { approved: false, code: 'release_message_consumed', reason: 'This user message was already consumed by another stage gate' };
    }

    const text = String(msg.content || '').trim();
    if (!text && !msg.promptResponse) {
      return { approved: false, code: 'release_empty_message', reason: 'Release message contains no text' };
    }

    // Prompt-card responses MUST correlate to this task and must not be skipped
    if (msg.promptResponse) {
      const pr = msg.promptResponse;
      if (pr.skipped === true) {
        return { approved: false, code: 'release_prompt_skipped', reason: 'Skipped prompt card cannot release a stage gate' };
      }
      const repliedId = msg.replyTo || pr.promptMessageId || pr.messageId || null;
      const repliedMsg = repliedId ? this.platform.room?.getMessage?.(repliedId) : null;
      if (repliedMsg?.prompt?.kind === 'secret') {
        return { approved: false, code: 'release_wrong_prompt', reason: 'Secret credential card cannot release a stage gate' };
      }
      const promptTaskId = pr.taskId || pr.task_id || repliedMsg?.taskId || repliedMsg?.prompt?.task_id || null;
      if (promptTaskId && promptTaskId !== task.id) {
        return { approved: false, code: 'release_wrong_prompt', reason: 'Prompt response targets a different task' };
      }
      if (!promptTaskId && !repliedMsg?.prompt) {
        return { approved: false, code: 'release_unverified_prompt', reason: 'Prompt response is not bound to this stage gate' };
      }
    }

    // Target match check: if message explicitly targets another task (or multiple locked tasks exist), require unique match
    const lockedTasks = this.rawForRoom(roomId).filter(t => t.gate?.locked);
    if (msg.taskId && msg.taskId !== task.id) {
      return { approved: false, code: 'release_wrong_target', reason: 'Message is bound to a different task' };
    }
    if (lockedTasks.length > 1) {
      const lower = text.toLowerCase();
      const matchesTask = t => {
        if (msg.taskId && msg.taskId === t.id) return true;
        if (msg.promptResponse && msg.replyTo) {
          const replied = this.platform.room?.getMessage?.(msg.replyTo);
          if (replied?.taskId === t.id) return true;
        }
        const shortId = t.id.slice(0, 8).toLowerCase();
        if (lower.includes(shortId)) return true;
        const titleClean = String(t.title || '').trim().toLowerCase();
        if (titleClean.length >= 2 && lower.includes(titleClean)) return true;
        if (t.gate?.label && lower.includes(String(t.gate.label).trim().toLowerCase())) return true;
        return false;
      };
      const matched = lockedTasks.filter(matchesTask);
      if (matched.length !== 1 || matched[0].id !== task.id) {
        return { approved: false, code: 'release_ambiguous_target', reason: 'Multiple locked stage gates exist; message does not uniquely identify this target' };
      }
    }

    // Check cached judgment for (message_id, msg_version, gate_id, goal_revision)
    const msgVersion = msg.updatedAt || msg.createdAt || 'v1';
    const cacheKey = keyOf('gate-judge', cleanMsgId, msgVersion, task.gate.gate_id, task.goal_revision || 1);
    const cached = this.platform.store.get(gateVerificationCacheRecords, cacheKey);

    let verdict = cached?.verdict || null;
    if (!verdict) {
      if (msg.promptResponse) {
        const pr = msg.promptResponse;
        const answerParts = [];
        if (Array.isArray(pr.answers)) {
          for (const a of pr.answers) {
            if (typeof a === 'string') answerParts.push(a);
            else if (a && typeof a === 'object') {
              if (a.label) answerParts.push(String(a.label));
              if (a.value) answerParts.push(String(a.value));
              if (a.text) answerParts.push(String(a.text));
              if (Array.isArray(a.selected)) answerParts.push(...a.selected.map(String));
            }
          }
        }
        for (const k of ['choice', 'option', 'label', 'value', 'text', 'action']) {
          if (typeof pr[k] === 'string' && pr[k].trim()) answerParts.push(pr[k].trim());
        }
        if (text) answerParts.push(text);
        const answerStr = answerParts.join(' ').trim();
        if (!answerStr) {
          verdict = 'reject';
        } else if (GATE_NEGATIVE_OR_QUESTION_RE.test(answerStr)) {
          verdict = 'reject';
        } else if (pr.approved === true || pr.action === 'approve' || GATE_CLEAR_AFFIRMATIVE_RE.test(answerStr)) {
          verdict = 'approve';
        } else if (semanticDecision === 'approve' || semanticDecision === 'reject') {
          verdict = semanticDecision;
        } else {
          return {
            approved: false,
            needs_disambiguation: true,
            code: 'release_needs_disambiguation',
            cache_key: cacheKey,
            message: { ...msg, content: answerStr },
            reason: 'Prompt response wording requires lightweight semantic disambiguation before unlocking the gate',
          };
        }
      } else if (GATE_NEGATIVE_OR_QUESTION_RE.test(text)) {
        verdict = 'reject';
      } else if (GATE_CLEAR_AFFIRMATIVE_RE.test(text)) {
        verdict = 'approve';
      } else if (semanticDecision === 'approve' || semanticDecision === 'reject') {
        verdict = semanticDecision;
      } else {
        return {
          approved: false,
          needs_disambiguation: true,
          code: 'release_needs_disambiguation',
          cache_key: cacheKey,
          message: msg,
          reason: 'User message wording requires lightweight semantic disambiguation before unlocking the gate',
        };
      }
      this.platform.store.save(gateVerificationCacheRecords, {
        id: cacheKey,
        message_id: cleanMsgId,
        msg_version: msgVersion,
        task_id: task.id,
        gate_id: task.gate.gate_id,
        goal_revision: task.goal_revision || 1,
        verdict,
        decided_at: new Date().toISOString(),
      });
    }

    if (verdict !== 'approve') {
      return { approved: false, code: 'release_not_approved', reason: 'User message does not clearly approve releasing the locked stage gate' };
    }

    return {
      approved: true,
      cache_key: cacheKey,
      consumed_key: consumedKey,
      msg_version: msgVersion,
      task,
    };
  }

  /**
   * Async pre-check that runs optional lightweight model disambiguation STRICTLY OUTSIDE
   * any SQLite transaction and caches the verdict ONLY (never unlocks or consumes evidence).
   */
  async prepareNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor = null } = {}) {
    const first = this.evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor });
    if (!first.needs_disambiguation) return first;

    let semanticDecision = 'reject';
    try {
      const disambiguator = this.platform.runtime?.disambiguateGateRelease;
      if (typeof disambiguator === 'function') {
        semanticDecision = await disambiguator({
          roomId,
          task,
          message: first.message,
        });
      }
    } catch {
      semanticDecision = 'reject';
    }
    return this.evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor, semanticDecision });
  }

  /**
   * Atomic consumption + gate unlock executed INSIDE the caller's SQLite transaction AFTER
   * role/permission & parameter validation. If the outer transaction throws, both evidence
   * consumption and gate unlock roll back atomically!
   */
  consumeAndUnlockGateInTx({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    const liveTask = task?.id ? this.get(task.id) : null;
    if (!liveTask || liveTask.room_id !== roomId || !liveTask.gate?.locked) {
      return { approved: false, code: 'gate_not_locked', reason: 'Gate is no longer locked' };
    }
    if (task.gate?.gate_id && liveTask.gate.gate_id !== task.gate.gate_id) {
      return { approved: false, code: 'gate_stale', reason: 'Stage gate version changed during verification' };
    }
    if (task.goal_revision && (liveTask.goal_revision || 1) !== (task.goal_revision || 1)) {
      return { approved: false, code: 'gate_stale', reason: 'Goal revision changed during verification' };
    }
    const evaluated = this.evaluateNaturalLanguageRelease({ roomId, task: liveTask, releaseMessageId, actor, semanticDecision });
    if (!evaluated.approved) return evaluated;
    if (evaluated.idempotent) return { approved: true, idempotent: true, task: liveTask };

    const cleanMsgId = String(releaseMessageId).trim();
    const consumedKey = evaluated.consumed_key || keyOf('gate-evidence', cleanMsgId);
    const already = this.platform.store.get('gate-consumed-evidence', consumedKey);
    if (already) {
      if (already.task_id === liveTask.id && already.gate_id === liveTask.gate.gate_id) {
        return { approved: true, idempotent: true, task: liveTask };
      }
      return { approved: false, code: 'release_message_consumed', reason: 'Release message was already consumed' };
    }

    const nowIso = new Date().toISOString();
    this.platform.store.save('gate-consumed-evidence', {
      id: consumedKey,
      message_id: cleanMsgId,
      task_id: liveTask.id,
      gate_id: liveTask.gate.gate_id,
      goal_revision: liveTask.goal_revision || 1,
      consumed_at: nowIso,
    });
    const consumedList = [...new Set([...(liveTask.gate.consumed_evidence_ids || []), cleanMsgId])].slice(-20);
    const unlockedGate = {
      ...liveTask.gate,
      locked: false,
      locked_at: null,
      reason: '',
      released_by: { kind: 'user', id: 'user', via_message_id: cleanMsgId, requested_by: actor?.id || null },
      released_at: nowIso,
      released_evidence_id: cleanMsgId,
      consumed_evidence_ids: consumedList,
    };
    const saved = this.platform.store.save(taskRecords, {
      id: liveTask.id,
      status: 'active',
      status_label: null,
      waiting_reason: null,
      gate: unlockedGate,
      stalled: false,
      stall_reason: null,
      last_progress_at: nowIso,
      updated_at: nowIso,
      updated_by: { kind: 'user', id: 'user' },
      revision: (liveTask.revision ?? 0) + 1,
    });
    return { approved: true, task: saved };
  }

  /**
   * Standalone transactional wrapper (kept for direct callers).
   */
  verifyNaturalLanguageRelease({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    const released = this.platform.store.transaction(() => this.consumeAndUnlockGateInTx({
      roomId,
      task,
      releaseMessageId,
      actor,
      semanticDecision,
    }));
    if (released.approved && !released.idempotent) {
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '用户已在对话中确认放行' }); } catch {}
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    }
    return released;
  }

  async verifyNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor = null } = {}) {
    const prep = await this.prepareNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor });
    if (!prep.approved) return prep;
    return this.verifyNaturalLanguageRelease({ roomId, task, releaseMessageId, actor });
  }

  findLockedGateForRoom(roomId, taskId = null) {
    if (!roomId) return null;
    const all = this.rawForRoom(roomId);
    if (!all.length) return null;
    if (taskId) {
      const exact = all.find(t => t.id === taskId && t.gate?.locked);
      if (exact) return exact;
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

  escalateToSteward(roomId, { kind = 'scope_change', task_id = null, summary = '', guidance = '' } = {}) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return null;
    const task = task_id ? this.get(task_id) : null;
    const stewardId = this.stewardBotId(room, task);
    if (!stewardId) return null;
    const cleanSummary = cleanText(summary, 280);
    if (!cleanSummary) return null;
    const defaultGuidance = `任务专属快读升级了一项需要群主裁决的大变更（${kind}）：${cleanSummary}。请核对全群上下文后决定是否调用 update_task 新建/调整顶层目标、增量更新宏观阶段、锁定/解锁门控或统一收官结案。`;
    const ev = this.enqueueStewardEvent(room, stewardId, {
      id: keyOf('task.escalation', roomId, task?.id || 'room', kind, Date.now()),
      type: 'task.escalation',
      escalation_kind: kind,
      ...(task ? { task_id: task.id, task_title: task.title } : {}),
      summary: cleanSummary,
      revision: (task?.revision ?? 0) + 1,
      guidance: cleanText(guidance || defaultGuidance, 420),
    });
    if (ev) this.platform.runtime?.wake?.();
    return ev;
  }

  // Whitelisted minor updates applied directly by TaskObserver (never edits title, never wipes stages, never touches gate)
  recordObserverUpdate(roomId, taskId, { live_summary = null, milestone = null, step_updates = null, complete_solo_task = false, expected_revision = null } = {}) {
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId || ['completed', 'cancelled'].includes(task.status)) return null;
    const nowIso = new Date().toISOString();
    const revisionStale = expected_revision !== null && expected_revision !== undefined && (task.revision ?? 0) !== expected_revision;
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
      const nextMilestones = this.appendMilestone(task, cleanedMilestone, 'progress');
      if (nextMilestones.length !== (task.milestones || []).length || nextMilestones.at(-1)?.text !== (task.milestones || []).at(-1)?.text) {
        patch.milestones = nextMilestones;
        changed = true;
      }
    }

    if (!revisionStale && Array.isArray(step_updates) && step_updates.length && Array.isArray(task.steps) && task.steps.length) {
      const nextSteps = task.steps.map(s => ({ ...s }));
      let stepsChanged = false;
      for (const upd of step_updates) {
        if (!upd?.id) continue;
        const idx = nextSteps.findIndex(s => s.id === upd.id);
        if (idx < 0) continue;
        const prev = nextSteps[idx];
        const nextNote = upd.note !== undefined ? cleanText(upd.note, 200) : (prev.note || '');
        // Monotonic forward-only transitions: Observer NEVER reopens done/skipped stages!
        let allowedStatus = prev.status;
        if (!task.gate?.locked && !['done', 'skipped'].includes(prev.status) && upd.status && ['in_progress', 'done'].includes(upd.status)) {
          if (prev.status === 'in_progress') {
            allowedStatus = upd.status === 'done' ? 'done' : 'in_progress';
          } else {
            allowedStatus = upd.status;
          }
        }
        if (allowedStatus !== prev.status || nextNote !== (prev.note || '')) {
          nextSteps[idx] = {
            ...prev,
            status: allowedStatus,
            ...(nextNote ? { note: nextNote } : {}),
            updated_at: nowIso,
          };
          stepsChanged = true;
        }
      }
      if (stepsChanged) {
        patch.steps = nextSteps;
        changed = true;
      }
    }

    // Only allow observer to auto-close a single-step, ungated solo task with 0 live sessions when revision is current
    if (!revisionStale && complete_solo_task === true && !task.gate && (task.steps || []).length <= 1 && !this.taskHasLiveSessions(task)) {
      patch.status = 'completed';
      patch.steps = (patch.steps || task.steps || []).map(s => ({ ...s, status: 'done', updated_at: nowIso }));
      patch.milestones = this.appendMilestone({ milestones: patch.milestones || task.milestones }, `已完成：${task.title}`, 'done');
      changed = true;
    }

    if (!changed) return task;
    patch.last_progress_at = nowIso;
    patch.updated_at = nowIso;
    const saved = this.platform.store.save(taskRecords, patch);
    if (saved.status === 'completed') {
      this.archiveTaskCase(saved, { reason: 'observer_completed', terminalStatus: 'completed' });
      try { this.platform.room?.closeTaskPrompts?.(roomId, saved.id, { reason: '任务已完成' }); } catch {}
      try { this.platform.nerves?.noteTaskDelivered?.(saved); } catch {}
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: task.id });
    return saved;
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

    // Non-steward specialists ALWAYS route through the Room Task Staging Pool -> TaskObserver fast-read!
    if (!isSteward && context.actor.kind === 'bot') {
      const liveRoomTasks = this.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status));
      if (!existing && liveRoomTasks.length === 1) existing = liveRoomTasks[0];
      const proposal = {
        id: randomUUID().slice(0, 8),
        room_id: roomId,
        bot_id: context.actor.id,
        bot_name: this.platform.actorLabel?.(context.actor.id) || context.actor.id,
        task_id: existing?.id || null,
        task_title: existing?.title || cleanText(args.title || '', 100) || null,
        requested_status: typeof args.status === 'string' ? cleanText(args.status, 32) : null,
        intent: typeof args.intent === 'string' ? cleanText(args.intent, 32) : null,
        owner: typeof args.owner === 'string' ? cleanText(args.owner, 64) : null,
        title: args.title ? cleanText(args.title, 100) : null,
        done_criteria: args.done_criteria ? cleanText(args.done_criteria, 240) : null,
        waiting_reason: args.waiting_reason ? cleanText(args.waiting_reason, 200) : null,
        live_summary: args.live_summary ? cleanText(args.live_summary, 140) : null,
        steps: Array.isArray(args.steps) ? args.steps.slice(0, MAX_STAGES) : null,
        step_updates: Array.isArray(args.step_updates) ? args.step_updates.slice(0, MAX_STAGES) : null,
        remove_step_ids: Array.isArray(args.remove_step_ids)
          ? args.remove_step_ids.slice(0, MAX_STAGES).map(v => String(v || '').trim()).filter(Boolean)
          : null,
        replace_steps: args.replace_steps === true,
        gate: args.gate !== undefined ? args.gate : undefined,
        clear: args.clear === true,
        at: new Date().toISOString(),
      };
      this.stageProposal(roomId, proposal);
      return {
        staged: true,
        room_id: roomId,
        proposal_id: proposal.id,
        task_id: existing?.id || null,
        message: '已暂存你的任务进展与变更建议，任务专属快读将自动汇总小状态或升级重大变更给群主裁决。',
      };
    }

    if (args.clear === true) {
      if (existing) {
        if (context.actor.kind === 'bot' && this.taskHasLiveSessions(existing)) {
          reject('task_has_live_sessions', 'Cannot clear a task that still has live running sessions.', 409);
        }
        this.remove(roomId, existing.id);
        const remainingWaiting = this.findIdleWaitingTasks(roomId);
        return {
          room_id: roomId,
          task_id: existing.id,
          cleared: true,
          task: null,
          ...(remainingWaiting.length ? { remaining_waiting_tasks: remainingWaiting } : {}),
        };
      }
      const clearable = this.rawForRoom(roomId).filter(t => !t.gate?.locked && (['completed', 'cancelled', 'waiting'].includes(t.status) || t.stalled) && !this.taskHasLiveSessions(t));
      for (const item of clearable) this.remove(roomId, item.id);
      return { room_id: roomId, cleared: true, cleared_count: clearable.length, task: null };
    }

    if (!existing && context.actor.kind === 'bot') {
      const liveRoomTasks = this.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status));
      const reqOriginId = args.origin_message_id ? idOf(args.origin_message_id, 'event') : null;
      const normTitle = args.title ? cleanText(args.title, 100).toLowerCase() : '';
      if (normTitle) {
        existing = liveRoomTasks.find(t => t.title.toLowerCase() === normTitle)
          || (reqOriginId ? liveRoomTasks.find(t => t.origin_message_id === reqOriginId) : null)
          || null;
      } else if (liveRoomTasks.length === 1) {
        existing = liveRoomTasks[0];
      }
    }

    const nowIso = new Date().toISOString();
    const isCreating = !existing;
    if (isCreating && !args.title) {
      reject('invalid_task', 'Creating a Room task requires a non-empty title');
    }

    // Physical gate enforcement when creating a new execute goal while a locked gate awaits approval
    // Runs inside caller's SQLite transaction so any later validation error rolls back evidence consumption atomically!
    let unlockedPriorGateTaskId = null;
    if (isCreating && context.actor.kind === 'bot' && args.intent !== 'inquiry') {
      const locked = this.findLockedGateForRoom(roomId);
      if (locked) {
        if (args.release_message_id) {
          const check = this.consumeAndUnlockGateInTx({
            roomId,
            task: locked,
            releaseMessageId: args.release_message_id,
            actor: context.actor,
          });
          if (!check.approved) {
            reject('gate_locked', `目标「${locked.title}」的阶段门禁核验未通过（${check.reason}），暂不可开启下一阶段执行任务。`, 409, { gate_id: locked.gate?.gate_id, reason_code: check.code });
          }
          if (!check.idempotent) unlockedPriorGateTaskId = locked.id;
        } else {
          reject('gate_locked', `目标「${locked.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可开启下一阶段执行任务（如用户已在群内明确放行，请附带 release_message_id）。`, 409, { gate_id: locked.gate?.gate_id });
        }
      }
    }

    const title = args.title !== undefined ? cleanText(args.title, 100) : (existing?.title || '');
    if (!title) reject('invalid_task', 'Task title cannot be empty');

    const done_criteria = args.done_criteria !== undefined
      ? cleanText(args.done_criteria, 400)
      : (existing?.done_criteria || '');

    const memberNameMap = this.memberNameMapForRoom(room);
    const owner_bot_id = args.owner !== undefined
      ? (normalizeOwner(args.owner, room.members, memberNameMap) || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null))
      : (existing?.owner_bot_id || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null));

    const origin_message_id = args.origin_message_id !== undefined
      ? (args.origin_message_id ? idOf(args.origin_message_id, 'event') : null)
      : (existing?.origin_message_id ?? null);

    // If existing task has a locked gate and a Bot passes release_message_id, atomically consume & unlock inside THIS transaction!
    if (existing?.gate?.locked && context.actor.kind === 'bot' && args.release_message_id) {
      const check = this.consumeAndUnlockGateInTx({
        roomId,
        task: existing,
        releaseMessageId: args.release_message_id,
        actor: context.actor,
      });
      if (!check.approved) {
        reject('gate_locked', `目标「${existing.title}」的阶段门禁放行核验未通过：${check.reason}`, 409, {
          gate_id: existing.gate.gate_id,
          goal_revision: existing.goal_revision || 1,
          reason_code: check.code,
        });
      }
      if (!check.idempotent) unlockedPriorGateTaskId = existing.id;
      existing = this.get(existing.id) || existing;
    }

    const prevGoalRevision = existing?.goal_revision || 1;
    let gate = existing?.gate ?? null;
    const gateNewlyLocked = Boolean(args.gate && typeof args.gate === 'object' && args.gate.locked === true && !existing?.gate?.locked);
    if (args.gate !== undefined) {
      if (existing?.gate?.locked && context.actor.kind === 'bot' && (args.gate === null || args.gate?.locked === false)) {
        reject('gate_locked', `目标「${existing.title}」的阶段门禁已锁定，仅可由用户点击版本化确认卡，或由群主在调用中附带用户明确放行的 release_message_id 经平台核验后解锁。`, 403, {
          gate_id: existing.gate.gate_id,
          goal_revision: prevGoalRevision,
        });
      }
      gate = normalizeGate(args.gate, existing?.gate ?? null, { goalRevision: prevGoalRevision });
    }

    // BUG-LT-09 root fix: steps merge/upsert by id by default; never silently wipe prior/future stages!
    let steps;
    if (Array.isArray(args.steps)) {
      steps = upsertSteps(existing?.steps || [], args.steps, room.members, nowIso, memberNameMap, {
        replace: args.replace_steps === true,
        removeIds: args.remove_step_ids || [],
      });
    } else if (existing?.steps?.length) {
      steps = existing.steps.map(s => ({ ...s }));
      if (Array.isArray(args.remove_step_ids) && args.remove_step_ids.length) {
        const drop = new Set(args.remove_step_ids.map(v => String(v || '').trim()).filter(Boolean));
        steps = steps.filter(s => !drop.has(s.id));
      }
    } else {
      steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null, memberNameMap)];
    }

    if (Array.isArray(args.step_updates) && args.step_updates.length) {
      steps = upsertSteps(steps, args.step_updates, room.members, nowIso, memberNameMap, { replace: false });
    }
    if (!steps.length) {
      steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null, memberNameMap)];
    }

    if (args.intent !== undefined && !TASK_INTENTS.has(args.intent)) {
      reject('invalid_task', `Invalid task intent: ${args.intent}`);
    }
    const intent = args.intent !== undefined
      ? args.intent
      : normalizeIntent(existing?.intent, 'inquiry');

    const normalizedInput = normalizeBusinessStatusInput(args.status, args.waiting_reason, existing);
    const effectiveExplicitStatus = normalizedInput.status;

    const priorByIdMap = new Map((existing?.steps || []).map(s => [s.id, s]));
    const stepsChangedToActive = Boolean(existing?.steps) && (
      steps.some(step => {
        const prev = priorByIdMap.get(step.id);
        return step.status === 'in_progress' && (!prev || prev.status !== 'in_progress');
      }) || (existing?.status === 'waiting' && effectiveExplicitStatus === undefined && this.taskHasLiveSessions(existing) && steps.some(s => s.status === 'in_progress'))
    );

    // Strictly prohibit implicit auto-unlock from user_replied_at! Locked gates stay locked unless explicitly verified.
    if (existing?.gate?.locked && gate?.locked && context.actor.kind === 'bot' && (effectiveExplicitStatus === 'completed' || stepsChangedToActive)) {
      reject('gate_locked', `目标「${existing.title}」处于阶段门禁锁定状态，推进下一阶段或结案须用户明确确认（或附带 release_message_id）。`, 409, {
        gate_id: existing.gate.gate_id,
        goal_revision: prevGoalRevision,
      });
    }
    const gateNewlyUnlocked = Boolean(existing?.gate?.locked && !gate?.locked);
    let status = deriveStatus(effectiveExplicitStatus, steps, existing?.status ?? null, stepsChangedToActive);
    if (gateNewlyUnlocked && effectiveExplicitStatus === undefined && status === 'waiting') {
      status = 'active';
    }
    if (gate?.locked && status !== 'cancelled') {
      status = 'waiting';
    }

    if (status === 'completed') {
      steps = steps.map(s => (['in_progress', 'pending', 'waiting', 'blocked'].includes(s.status)
        ? { ...s, status: 'done', updated_at: nowIso }
        : s));
    }

    if (status === 'cancelled' && existing) {
      void this.cancel(roomId, existing.id, context.actor).catch(() => {});
      return { room_id: roomId, task_id: existing.id, cancelled: true, task: null };
    }

    const waiting_reason = status === 'waiting'
      ? (normalizedInput.waiting_reason !== undefined
          ? (normalizedInput.waiting_reason || null)
          : (gateNewlyLocked ? (gate?.reason || '已到达阶段确认点，等待你的确认') : (existing?.waiting_reason || null)))
      : null;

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
    // Rotate locked gate_id whenever goalScopeChanged occurs while locked so stale pre-revision confirmations cannot unlock it!
    if (goalScopeChanged && gate?.locked) {
      gate = normalizeGate(gate, gate, { goalRevision: goal_revision, forceRotate: true });
    }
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
          by: context.actor?.id || 'user',
          title,
          done_criteria,
        }].slice(-20)
      : (existing?.constraint_changes || []);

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
      updated_by: context.actor,
    });

    if (isCreating || goalScopeChanged || status === 'completed') {
      this.archiveTaskCase(saved, {
        reason: isCreating ? 'created' : (status === 'completed' ? 'completed' : 'goal_revised'),
        terminalStatus: status === 'completed' ? 'completed' : null,
      });
    }
    if (unlockedPriorGateTaskId) {
      try { this.platform.room?.closeTaskPrompts?.(roomId, unlockedPriorGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
    }
    if (goalScopeChanged) {
      // Immediately invalidate stale session query tokens AND stop active write sessions bound to older goal_revision (R01 / R15)
      try { this.platform.cognitionResolver?.revokeTokensForGoal?.(saved.id, goal_revision); } catch {}
      try { this.interruptStaleWriteSessions(saved, goal_revision); } catch {}
    }
    if (status === 'completed' && existing?.status !== 'completed') {
      // Task completion confirms delivery only (usability_status: 'delivered'), not automatic user adoption
      try {
        this.platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
          aspect: 'quality',
          polarity: 'unknown',
          summary: `任务「${saved.title}」已执行完结`,
          source_kind: 'engine_receipt',
          source_id: `task_done:${saved.id}:r${saved.revision}`,
          usability_status: 'delivered',
        });
      } catch {}
    } else if (goalScopeChanged && existing && !isCreating) {
      // Record substantive scope revision signal on the work case for the learning loop
      try {
        this.platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
          aspect: 'scope',
          polarity: 'correction',
          summary: `目标范围调整至 g${goal_revision}：${saved.title}`,
          source_kind: 'user_action',
          source_id: `goal_rev:${saved.id}:g${goal_revision}`,
        });
      } catch {}
    }

    if (status === 'completed') {
      const clearBots = new Set();
      if (saved.owner_bot_id && saved.owner_bot_id !== 'user') clearBots.add(saved.owner_bot_id);
      for (const s of steps) {
        if (s.owner && s.owner !== 'user') clearBots.add(s.owner);
      }
      for (const botId of clearBots) {
        void this.platform.runtime?.dismissSuspendedRuns?.(roomId, { botId }).catch(() => {});
      }
      try { this.platform.room?.closeTaskPrompts?.(roomId, taskId, { reason: '任务已完成' }); } catch {}
      if (existing?.status !== 'completed') {
        try { this.platform.nerves?.noteTaskDelivered?.(saved); } catch {}
      }
    }

    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, task_id: taskId });
    const view = this.view(saved);

    // BUG-LT-24 guard: When closing the last active task, remind Steward about any stale idle waiting cards
    if (status === 'completed') {
      const otherActive = this.rawForRoom(roomId).some(t => t.id !== taskId && t.status === 'active');
      if (!otherActive) {
        const remainingWaiting = this.findIdleWaitingTasks(roomId, taskId);
        if (remainingWaiting.length) {
          return {
            ...view,
            remaining_waiting_tasks: remainingWaiting,
            steward_note: `本群已无其他活跃目标，但还残留 ${remainingWaiting.length} 项搁置中的 waiting 目标（${remainingWaiting.map(w => `${w.id}:${w.title}`).join('、')}）。如已全部收官请按 task_id 逐一调用 update_task(task_id:"...", clear:true) 或标 completed 清理。`,
          };
        }
      }
    }
    return view;
  }

  interruptStaleWriteSessions(task, nextGoalRevision) {
    if (!task?.id || !Number.isSafeInteger(nextGoalRevision)) return;
    const sessionIds = Array.isArray(task.session_ids) ? task.session_ids : [];
    const active = this.platform.activeSessionRecords?.() || [];
    const staleSessions = active.filter(s =>
      (s.task_id === task.id || sessionIds.includes(s.id))
      && s.access !== 'read'
      && Number.isSafeInteger(s.goal_revision)
      && s.goal_revision < nextGoalRevision
    );
    for (const sess of staleSessions) {
      void this.platform.executions?.stopStaleSession?.(sess.id, {
        reason: 'goal_revision_changed',
        goalRevision: nextGoalRevision,
      })?.catch?.(() => {});
    }
  }

  findIdleWaitingTasks(roomId, excludeTaskId = null) {
    return this.rawForRoom(roomId)
      .filter(t => t.id !== excludeTaskId && t.status === 'waiting' && !t.gate?.locked && !this.taskHasLiveSessions(t))
      .map(t => ({ id: t.id.slice(0, 8), title: t.title, waiting_reason: t.waiting_reason || null }));
  }

  approveGate(roomId, taskId, actor = { kind: 'user', id: 'user' }, {
    gate_id = null,
    goal_revision = null,
    revision = null,
    stage_id = null,
    source_message_id = null,
  } = {}) {
    if (!actor || actor.kind !== 'user') {
      reject('gate_approval_forbidden', 'Only the user can directly approve a stage gate', 403);
    }
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const nowIso = new Date().toISOString();
    const { saved, cur, nextGate } = this.platform.store.transaction(() => {
      const task = taskId ? this.get(taskId) : this.rawForRoom(roomId).find(t => t.gate?.locked);
      if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
      if (!task.gate) reject('invalid_task', 'Task does not have an active gate', 409);
      if (!task.gate.locked) {
        reject('gate_already_unlocked', 'Stage gate has already been unlocked or consumed', 409, {
          gate_id: task.gate.gate_id,
          goal_revision: task.goal_revision || 1,
          revision: task.revision,
        });
      }
      if (task.gate.gate_id && !gate_id && (revision === null || revision === undefined) && (goal_revision === null || goal_revision === undefined)) {
        reject('gate_version_required', 'Approving a stage gate requires gate_id, goal_revision, or task revision', 409, {
          expected_gate_id: task.gate.gate_id,
          expected_goal_revision: task.goal_revision || 1,
          expected_revision: task.revision ?? 0,
        });
      }
      if (gate_id && task.gate.gate_id && gate_id !== task.gate.gate_id) {
        reject('gate_stale', 'Stage gate version has changed; refresh before approving', 409, {
          expected_gate_id: task.gate.gate_id,
          goal_revision: task.goal_revision || 1,
          revision: task.revision,
        });
      }
      if (goal_revision !== null && goal_revision !== undefined && Number(goal_revision) !== (task.goal_revision || 1)) {
        reject('gate_stale', 'Goal has been revised since this confirmation was shown; confirm the latest goal instead', 409, {
          expected_goal_revision: task.goal_revision || 1,
          gate_id: task.gate.gate_id,
          revision: task.revision,
        });
      }
      if (revision !== null && revision !== undefined && Number(revision) !== (task.revision ?? 0)) {
        reject('gate_stale', 'Task revision changed since this confirmation was shown', 409, {
          expected_revision: task.revision ?? 0,
          gate_id: task.gate.gate_id,
        });
      }
      if (stage_id && task.gate.stage_id && stage_id !== task.gate.stage_id) {
        reject('gate_stale', 'Confirmation targets a different stage than the current locked gate', 409, {
          expected_stage_id: task.gate.stage_id,
        });
      }
      const evidenceId = source_message_id || `panel:${task.gate.gate_id}:r${task.revision ?? 0}`;
      const consumedList = [...new Set([...(task.gate.consumed_evidence_ids || []), evidenceId])].slice(-20);
      const curVal = task.gate.current ?? 0;
      const unlocked = {
        ...task.gate,
        locked: false,
        locked_at: null,
        reason: '',
        released_by: { kind: actor.kind, id: actor.id },
        released_at: nowIso,
        released_evidence_id: evidenceId,
        consumed_evidence_ids: consumedList,
      };
      const updatedTask = this.platform.store.save(taskRecords, {
        id: task.id,
        status: 'active',
        status_label: null,
        waiting_reason: null,
        gate: unlocked,
        stalled: false,
        stall_reason: null,
        audit_count: 0,
        last_audit_at: null,
        last_progress_at: nowIso,
        updated_at: nowIso,
        updated_by: actor,
        revision: (task.revision ?? 0) + 1,
      });
      return { saved: updatedTask, cur: curVal, nextGate: unlocked };
    });
    try { this.platform.room?.closeTaskPrompts?.(roomId, saved.id, { reason: '用户已批准放行下一阶段' }); } catch {}
    const stewardId = this.stewardBotId(room, saved);
    if (stewardId) {
      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('goal.gate_approved', saved.id, saved.revision),
        type: 'goal.gate_approved',
        task_id: saved.id,
        task_title: saved.title,
        goal_revision: saved.goal_revision || 1,
        gate: nextGate,
        revision: saved.revision,
        guidance: `用户已在面板批准放行目标「${saved.title}」的阶段门禁${nextGate.total ? `（当前进度 ${cur}/${nextGate.total}）` : ''}。请立即推进下一阶段工作。`,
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
      const activeTasks = this.rawForRoom(roomId).filter(t => t.status === 'active');
      if (session.origin_message_id) {
        task = activeTasks.find(t => t.origin_message_id === session.origin_message_id) || null;
      }
      if (!task && session.owner?.kind === 'bot') {
        const owned = activeTasks.filter(t => t.owner_bot_id === session.owner.id);
        if (owned.length === 1) task = owned[0];
      }
      if (!task && session.owner?.kind === 'bot') {
        const byStep = activeTasks.filter(t => (t.steps || []).some(s => s.owner === session.owner.id && !['done', 'skipped'].includes(s.status)));
        if (byStep.length === 1) task = byStep[0];
      }
      if (!task && activeTasks.length === 1) {
        task = activeTasks[0];
      }
    }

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
    const pool = this.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status)).sort(byLatest);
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
    this.platform.runtime?.taskObserver?.onHandoff?.(task.room_id, task.id, message);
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

    if (status === 'running') {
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
    if (!task) return null;
    return this.recordObserverUpdate(task.room_id, task.id, { live_summary, milestone });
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
      const taskLive = this.liveSessionsForTask(task);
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

  // User reply records observational fact only (NEVER auto-unlocks locked stage gates!)
  // Archives completed/cancelled tasks into WorkCase BEFORE removal.
  onUserMessage(roomId, taskId = null, { isPromptResponse = false, messageId = null } = {}) {
    const nowIso = new Date().toISOString();
    const roomTasks = this.rawForRoom(roomId);
    if (!roomTasks.length) {
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId });
      return;
    }
    const explicitTarget = taskId ? this.get(taskId) : null;
    const lockedTasks = roomTasks.filter(t => t.gate?.locked);
    let changed = false;
    for (const task of roomTasks) {
      if (task.status === 'completed' || task.status === 'cancelled') {
        this.archiveTaskCase(task, { reason: 'cleanup_on_user_message', terminalStatus: task.status });
        this.remove(roomId, task.id);
        changed = true;
        continue;
      }
      if (task.gate?.locked) {
        const matchesGate = explicitTarget
          ? task.id === explicitTarget.id
          : (!isPromptResponse && lockedTasks.length === 1);
        if (matchesGate) {
          this.platform.store.save(taskRecords, {
            id: task.id,
            audit_count: 0,
            last_audit_at: null,
            stalled: false,
            stall_reason: null,
            last_user_reply_at: nowIso,
            ...(messageId ? { last_user_reply_message_id: messageId } : {}),
            last_progress_at: nowIso,
            updated_at: nowIso,
          });
          changed = true;
        }
      } else if (task.stalled || (explicitTarget && task.id === explicitTarget.id && task.alert && !task.alert.resolved)) {
        this.platform.store.save(taskRecords, {
          id: task.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          ...(task.alert && !task.alert.resolved ? { alert: { ...task.alert, resolved: true } } : {}),
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        changed = true;
      }
    }
    // Always emit so independent work_state.open_prompts refreshes immediately when user answers a prompt!
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });
    return changed;
  }

  // BUG-LT-21 root fix: Prompts are conversation-level overlays (work_state.open_prompts), NEVER mutate goal status to disposable waiting!
  onAwaitingUser(roomId, _reason = '', { taskId = null } = {}) {
    if (!roomId) return;
    const nowIso = new Date().toISOString();
    const target = taskId ? this.get(taskId) : null;
    if (target && target.room_id === roomId && target.status === 'active') {
      this.platform.store.save(taskRecords, {
        id: target.id,
        audit_count: 0,
        last_audit_at: null,
        stalled: false,
        stall_reason: null,
        last_progress_at: nowIso,
        updated_at: nowIso,
      });
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });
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

  cancelSyncSubtree(roomId, taskId = null, _actor = { kind: 'user', id: 'user' }, { pauseWakeups = true, includeAllRoomSessions = false } = {}) {
    const all = this.rawForRoom(roomId);
    const targets = taskId ? all.filter(t => t.id === taskId) : all;
    const targetIds = targets.map(t => t.id);
    const targetSet = new Set(targetIds);
    if (!targets.length) {
      const roomNowEmptyOfActiveTasks = all.every(t => ['completed', 'cancelled'].includes(t.status));
      if (!taskId) {
        // Whole-room stop must clear staging pool and destroy room Observer even before any formal goal exists!
        this.stagedByRoom.delete(roomId);
        this.platform.runtime?.taskObserver?.destroyRoomTrack?.(roomId);
        const looseSessionIds = [];
        if (includeAllRoomSessions) {
          for (const sess of this.platform.activeSessionRecords?.() || []) {
            if (sess.authority_revoked) continue;
            if (sess.origin_room?.id === roomId || (sess.space?.kind === 'room' && sess.space.id === roomId)) {
              looseSessionIds.push(sess.id);
            }
          }
        }
        if (looseSessionIds.length) {
          this.platform.deliveries?.purgeTaskDeliveries?.(roomId, [], looseSessionIds);
        }
        if (pauseWakeups) {
          this.platform.deliveries?.pauseRoomTimeWakeups?.(roomId, { taskIds: [], reason: 'task_cancelled' });
        }
        this.platform.emit('room', { id: roomId });
        this.platform.emit('execution', { room_id: roomId });
        return { cancelledIds: [], sessionIds: looseSessionIds, affectedBotIds: [], roomNowEmptyOfActiveTasks };
      }
      return { cancelledIds: [], sessionIds: [], affectedBotIds: [], roomNowEmptyOfActiveTasks };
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
    if (includeAllRoomSessions) {
      for (const sess of this.platform.activeSessionRecords?.() || []) {
        if (sess.authority_revoked) continue;
        if (sess.origin_room?.id === roomId || (sess.space?.kind === 'room' && sess.space.id === roomId)) {
          sessionIdSet.add(sess.id);
        }
      }
    }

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
      this.archiveTaskCase(task, { reason: 'cancelled', terminalStatus: 'cancelled' });
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '任务已取消' }); } catch {}
      this.platform.store.remove(taskRecords, task.id);
    }
    if (roomNowEmptyOfActiveTasks) {
      this.stagedByRoom.delete(roomId);
      this.platform.runtime?.taskObserver?.destroyRoomTrack?.(roomId);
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

  resume(roomId, taskId, actor = { kind: 'user', id: 'user' }, { goal_revision = null, revision = null } = {}) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
    // Strict separation (Section 4.3 / R15): ordinary resume NEVER unlocks a locked stage gate!
    if (task.gate?.locked) {
      reject('gate_locked', `目标「${task.title}」处于阶段确认门禁锁定状态，普通恢复不可解锁，请使用阶段放行确认操作。`, 409, {
        gate_id: task.gate.gate_id,
        goal_revision: task.goal_revision || 1,
        revision: task.revision ?? 0,
      });
    }
    if (goal_revision !== null && goal_revision !== undefined && Number(goal_revision) !== (task.goal_revision || 1)) {
      reject('goal_stale', 'Goal revision changed; refresh before resuming', 409, { expected_goal_revision: task.goal_revision || 1 });
    }
    if (revision !== null && revision !== undefined && Number(revision) !== (task.revision ?? 0)) {
      reject('task_stale', 'Task revision changed; refresh before resuming', 409, { expected_revision: task.revision ?? 0 });
    }
    if (task.mandate_id) {
      const check = this.platform.cognitionStore?.checkMandateAuthority?.(task.mandate_id, {
        action: 'local_experiment',
        expectedVersion: task.mandate_version ?? null,
      });
      if (check && !check.allowed) {
        reject(check.code || 'mandate_inactive', `关联委托已不可用（${check.reason}），无法恢复执行。`, 409);
      }
    }
    const nowIso = new Date().toISOString();
    const steps = (task.steps || []).map(step => (
      ['waiting', 'blocked'].includes(step.status)
        ? { ...step, status: 'in_progress', updated_at: nowIso }
        : step
    ));
    const saved = this.platform.store.save(taskRecords, {
      id: task.id,
      status: 'active',
      status_label: null,
      steps,
      alert: null,
      waiting_reason: null,
      audit_count: 0,
      last_audit_at: null,
      stalled: false,
      stall_reason: null,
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
    this.platform.store.transaction(() => {
      for (const task of targets) {
        this.archiveTaskCase(task, {
          reason: 'removed',
          terminalStatus: ['completed', 'cancelled'].includes(task.status) ? task.status : 'removed',
        });
        this.platform.store.remove(taskRecords, task.id);
      }
    });
    if (!this.rawForRoom(roomId).length) {
      this.stagedByRoom.delete(roomId);
      this.platform.runtime?.taskObserver?.destroyRoomTrack?.(roomId);
    }
    this.platform.emit('room', { id: roomId });
    this.platform.emit('execution', { room_id: roomId });
  }

  dismissWaiting(roomId, taskId = null) {
    if (!taskId) {
      return { count: 0, botIds: [], removedTaskIds: [] };
    }
    const all = this.rawForRoom(roomId);
    const targets = all.filter(task => task.id === taskId && task.status === 'waiting' && !task.gate?.locked);
    const botIds = new Set();
    const removedTaskIds = [];
    let mutated = false;
    const nowIso = new Date().toISOString();
    for (const task of targets) {
      if (task.owner_bot_id) botIds.add(task.owner_bot_id);
      if (!this.taskHasLiveSessions(task)) {
        this.remove(roomId, task.id);
        removedTaskIds.push(task.id);
      } else {
        const nextSteps = Array.isArray(task.steps)
          ? task.steps.map(s => (s.status === 'waiting' ? { ...s, status: 'pending', updated_at: nowIso } : s))
          : task.steps;
        this.platform.store.save(taskRecords, {
          id: task.id,
          status: 'active',
          status_label: null,
          waiting_reason: null,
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
      if (ev?.task_id === task.id) return true;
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
    const roomActivitiesCache = new Map();
    const roomTasksCache = new Map();
    const roomOpenPromptsCache = new Map();

    for (const task of rows) {
      const room = this.platform.store.get('rooms', task.room_id);
      if (!room || room.mode !== 'group' || room.archivedAt) continue;

      if (task.status === 'cancelled') {
        this.remove(room.id, task.id);
        continue;
      }
      if (task.status === 'completed') {
        const lastMs = Math.max(
          Date.parse(task.updated_at || 0) || 0,
          this.latestTaskSessionFinishMs(task),
        );
        if (nowMs - lastMs >= COMPLETED_CLEAR_MS && !this.taskHasLiveSessions(task)) {
          this.remove(room.id, task.id);
        }
        continue;
      }

      // Locked gates wait patiently for the user; never auto-delete any waiting/active task (BUG-LT-21)!
      if (task.gate?.locked || task.stalled) continue;
      if (this.platform.deliveries.roomChainState(room.id)?.paused) continue;

      if (!roomOpenPromptsCache.has(room.id)) {
        roomOpenPromptsCache.set(room.id, this.platform.room?.listOpenPrompts?.(room.id) || []);
      }
      // If the room has an unanswered user prompt, wait patiently for the user instead of auditing
      if (roomOpenPromptsCache.get(room.id).length > 0) continue;

      if (!roomActivitiesCache.has(room.id)) roomActivitiesCache.set(room.id, this.platform.runtime.roomActivities?.(room.id) || []);
      if (!roomTasksCache.has(room.id)) roomTasksCache.set(room.id, this.rawForRoom(room.id));
      const allInRoom = roomTasksCache.get(room.id);
      const activeInRoom = allInRoom.filter(t => t.status === 'active');

      // BUG-LT-24 zombie guard: stale idle waiting task when no other active work is running gets a gentle Steward audit (never silent immortal zombie!)
      if (task.status === 'waiting') {
        if (activeInRoom.length > 0) continue;
        if (this.taskHasLiveSessions(task) || this.taskHasPendingDeliveries(room.id, task) || this.roomHasPendingTimeWakeup(room.id, task, nowMs)) continue;
        const lastMs = Math.max(
          Date.parse(task.last_progress_at || 0) || 0,
          Date.parse(task.updated_at || 0) || 0,
          Date.parse(task.last_audit_at || 0) || 0,
        );
        if ((task.audit_count || 0) >= 1 || nowMs - lastMs < STALE_WAITING_AUDIT_MS) continue;
        const stewardId = this.stewardBotId(room, task);
        if (!stewardId) continue;
        this.platform.store.save(taskRecords, { id: task.id, audit_count: 1, last_audit_at: nowIso, updated_at: nowIso });
        this.enqueueStewardEvent(room, stewardId, {
          id: keyOf('task.audit', task.id, task.revision, 'waiting', nowMs),
          type: 'task.audit',
          task_id: task.id,
          task_title: task.title,
          revision: task.revision,
          guidance: `搁置目标收口提醒：本群已无其他活跃任务，但目标「${task.title}」（task_id: ${task.id.slice(0, 8)}）已搁置在 waiting 超过 15 分钟且无未答确认卡。若已收官或不再需要，请调用 update_task(task_id:"${task.id.slice(0, 8)}", clear:true) 清理；若仍需继续请推进或告知用户。`,
        });
        this.platform.emit('room', { id: room.id });
        this.platform.emit('execution', { room_id: room.id, task_id: task.id });
        continue;
      }

      const liveness = this.computeTaskLiveness(task, roomActivitiesCache.get(room.id), activeInRoom);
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

      const guidance = `定时活性巡检（${nextAudit}/${MAX_TASK_AUDITS}）：目标「${task.title}」（task_id: ${task.id.slice(0, 8)}，当前负责：${assigneeName}）名下已无任何活进程且静默 ${silentMin} 分钟。请核实进展：若尚未完成请 @${assigneeName} 确认是否遇到卡点或推进执行；若已实际完成请调 update_task(task_id:"${task.id.slice(0, 8)}", status:"completed") 结案；若需暂停等待外部条件请标 status:"waiting"。`;

      this.enqueueStewardEvent(room, stewardId, {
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
      this.platform.emit('room', { id: room.id });
      this.platform.emit('execution', { room_id: room.id, task_id: task.id });
    }
  }
}
