import { sessionRecords } from './executions.mjs';
import { normalizeGate } from './task-plan.mjs';

export const taskRecords = 'room-tasks';
export const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'awaiting_input', 'needs_input', 'stopping']);

export function createTaskQueries(db) {
  const pendingRoom = "json_extract(data,'$.room_id')";
  db.exec(`CREATE INDEX IF NOT EXISTS room_tasks_room ON records(json_extract(data,'$.room_id'),created_at) WHERE kind='room-tasks';
    CREATE INDEX IF NOT EXISTS task_session ON records(json_extract(data,'$.task_id')) WHERE kind='platform-sessions';
    CREATE INDEX IF NOT EXISTS task_room_delivery_v2 ON records(${pendingRoom}) WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','received','unknown');
    CREATE INDEX IF NOT EXISTS task_handoffs ON records(json_extract(data,'$.taskId'),json_extract(data,'$.roomId'),created_at)
      WHERE kind='messages' AND json_extract(data,'$.taskId') IS NOT NULL`);
  const pendingDelivery = db.prepare(`SELECT 1 FROM records INDEXED BY task_room_delivery_v2 WHERE kind='platform-deliveries'
    AND json_extract(data,'$.status') IN ('pending','received','unknown') AND ${pendingRoom}=? LIMIT 1`);
  const roomPendingDeliveries = db.prepare(`SELECT data FROM records INDEXED BY task_room_delivery_v2
    WHERE kind='platform-deliveries' AND json_extract(data,'$.status') IN ('pending','received','unknown') AND ${pendingRoom}=?`);
  const times = "json_extract(data,'$.updated_at') AS updated,json_extract(data,'$.created_at') AS created";
  const taskSessionTimes = db.prepare(`SELECT ${times} FROM records
    WHERE kind='platform-sessions' AND json_extract(data,'$.task_id')=?
    UNION ALL SELECT ${times} FROM json_each(?) AS linked JOIN records ON records.kind='platform-sessions' AND records.id=linked.value`);
  const watchdogTasks = db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
    AND json_extract(data,'$.status') IN ('active','waiting','completed','cancelled')
    ORDER BY created_at,rowid`);
  return { pendingDelivery, roomPendingDeliveries, taskSessionTimes, watchdogTasks };
}

// Collapse nested tasks first so normalization only sees surviving goals.
export function migrateTaskRecords(store, hasLiveSessions) {
  const nowIso = new Date().toISOString();
  const all = store.list(taskRecords);
  const byId = new Map(all.map(t => [t.id, t]));

  for (const task of all) {
    if (task.status === 'stopped' || task.status === 'cancelled' || task.auto_created === true) {
      store.remove(taskRecords, task.id);
      byId.delete(task.id);
      continue;
    }
    if (task.parent_id) {
      const parent = byId.get(task.parent_id);
      if (task.status === 'completed') {
        store.remove(taskRecords, task.id);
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
        store.save(taskRecords, { id: parent.id, session_ids: mergedSids, updated_at: nowIso });
        parent.session_ids = mergedSids;
        for (const sid of childSids) {
          const sess = store.get(sessionRecords, sid);
          if (sess && sess.task_id === task.id) {
            store.save(sessionRecords, { id: sess.id, task_id: parent.id });
          }
        }
        store.remove(taskRecords, task.id);
        byId.delete(task.id);
        continue;
      }
      // Orphan child whose parent is gone: remove idle ungated orphans, promote truly live or gated work
      if (!task.gate?.locked && !hasLiveSessions(task)) {
        store.remove(taskRecords, task.id);
        byId.delete(task.id);
        continue;
      }
    }
  }
  for (const task of byId.values()) normalizeStoredTask(store, task, nowIso);
}

function normalizeStoredTask(store, task, nowIso) {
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
  if (dirty) store.save(taskRecords, patch);
}

export function queryLiveSessions(store, task, activeSessions) {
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
  const rows = store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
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

export function taskHandoffs(store, taskId, roomId) {
  if (!taskId || !roomId) return [];
  const rows = store.db.prepare(`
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
      ? store.get('platform-bots', m.senderId)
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
