import { sessionRecords } from './executions.mjs';
import { supervisorRecords } from './tension-supervisor.mjs';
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
    AND (
      json_extract(data,'$.status') IN ('active','waiting')
      OR (json_extract(data,'$.status') IN ('completed','cancelled') AND json_extract(data,'$.panel_hidden_at') IS NULL)
    )
    ORDER BY created_at,rowid`);
  return { pendingDelivery, roomPendingDeliveries, taskSessionTimes, watchdogTasks };
}

// Collapse nested legacy tasks, preserve terminal goals (no physical deletion), and restore
// formal tasks previously deleted into work-cases as panel-hidden terminal records.
export function migrateTaskRecords(store, hasLiveSessions) {
  const nowIso = new Date().toISOString();
  const all = store.list(taskRecords);
  const byId = new Map(all.map(t => [t.id, t]));

  for (const task of all) {
    if (task.auto_created === true) {
      store.remove(taskRecords, task.id);
      byId.delete(task.id);
      continue;
    }
    if (task.status === 'stopped') {
      const terminalAt = task.terminal_at || task.updated_at || nowIso;
      const updated = store.save(taskRecords, {
        id: task.id,
        status: 'cancelled',
        terminal_at: terminalAt,
        panel_hidden_at: task.panel_hidden_at || terminalAt,
        updated_at: nowIso,
      });
      byId.set(task.id, updated);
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

  // One-time idempotent backfill: restore formal tasks that were previously deleted from room-tasks
  // on completion/cancellation, while leaving standalone session_* execution facts untouched.
  // Recover any surviving task-bound rejected_routes from TensionSupervisor ledgers as well as work-cases!
  const supervisorRejectedByTask = new Map();
  for (const supRec of (store.list(supervisorRecords) || [])) {
    const routes = Array.isArray(supRec?.ledger?.rejected_routes) ? supRec.ledger.rejected_routes : [];
    for (const r of routes) {
      if (!r || typeof r.route !== 'string' || !r.route.trim() || !r.task_id) continue;
      const tid = String(r.task_id).trim();
      let list = supervisorRejectedByTask.get(tid);
      if (!list) { list = []; supervisorRejectedByTask.set(tid, list); }
      list.push({
        route: r.route.trim(),
        scope: r.scope || null,
        reason: r.reason || null,
        reconsider_if: r.reconsider_if || null,
        recorded_by: 'tension_supervisor',
        updated_at: supRec.updated_at || nowIso,
      });
    }
  }

  const workCases = store.list('work-cases') || [];
  for (const wc of workCases) {
    if (!wc || wc.deleted) continue;
    const goalId = typeof wc.goal_id === 'string' ? wc.goal_id.trim() : '';
    if (!goalId || goalId.startsWith('session_') || byId.has(goalId)) continue;
    const roomId = wc.room_id || null;
    if (!roomId || !store.get('rooms', roomId)) continue;
    const terminalStatus = (wc.terminal_status === 'cancelled' || wc.terminal_status === 'stopped')
      ? 'cancelled'
      : 'completed';
    const terminalAt = wc.archived_at || wc.updated_at || wc.created_at || nowIso;
    const stepsSource = Array.isArray(wc.steps_snapshot) && wc.steps_snapshot.length
      ? wc.steps_snapshot
      : (Array.isArray(wc.steps) ? wc.steps : []);
    // Merge any recoverable rejected routes from the work-case itself and from TensionSupervisor ledger
    const recoveredRouteMap = new Map();
    const addRecoveredRoute = r => {
      if (!r || typeof r.route !== 'string' || !r.route.trim()) return;
      const key = `${r.route.trim().toLowerCase()}::${String(r.scope || '').trim().toLowerCase()}`;
      if (!recoveredRouteMap.has(key)) recoveredRouteMap.set(key, r);
    };
    for (const r of (Array.isArray(wc.rejected_routes) ? wc.rejected_routes : [])) addRecoveredRoute(r);
    for (const r of (supervisorRejectedByTask.get(goalId) || [])) addRecoveredRoute(r);
    for (const [tid, list] of supervisorRejectedByTask.entries()) {
      if (tid !== goalId && (goalId.startsWith(tid) || tid.startsWith(goalId)) && Math.min(tid.length, goalId.length) >= 8) {
        for (const r of list) addRecoveredRoute(r);
      }
    }
    const restored = store.save(taskRecords, {
      id: goalId,
      room_id: roomId,
      title: wc.title || 'Historical Goal',
      intent: wc.intent || 'execute',
      done_criteria: wc.done_criteria || '',
      goal_revision: wc.goal_revision || 1,
      source_kind: wc.source_kind || 'user',
      ...(wc.mandate_id ? { mandate_id: wc.mandate_id } : {}),
      ...(wc.mandate_version != null ? { mandate_version: wc.mandate_version } : {}),
      active_constraints: Array.isArray(wc.active_constraints) ? wc.active_constraints : [],
      execution_preferences: wc.execution_preferences && typeof wc.execution_preferences === 'object' ? wc.execution_preferences : null,
      rejected_routes: [...recoveredRouteMap.values()],
      ...(Array.isArray(wc.constraint_changes) && wc.constraint_changes.length ? { constraint_changes: wc.constraint_changes } : {}),
      status: terminalStatus,
      status_label: null,
      terminal_at: terminalAt,
      panel_hidden_at: terminalAt,
      gate: null,
      auto_created: false,
      owner_bot_id: wc.owner_bot_id || null,
      origin_message_id: wc.origin_message_id || wc.goal_origin_message_id || null,
      ...(wc.goal_origin_message_id ? { goal_origin_message_id: wc.goal_origin_message_id } : {}),
      ...(wc.trigger_message_id ? { trigger_message_id: wc.trigger_message_id } : {}),
      ...(wc.original_request_snapshot ? { original_request_snapshot: wc.original_request_snapshot } : {}),
      session_ids: Array.isArray(wc.session_ids) ? wc.session_ids : [],
      steps: stepsSource.map((s, idx) => ({
        id: s?.id || `s${idx + 1}`,
        title: s?.title || `Stage ${idx + 1}`,
        owner: s?.owner ?? null,
        status: terminalStatus === 'completed'
          ? (s?.status === 'skipped' ? 'skipped' : 'done')
          : (s?.status || 'pending'),
        updated_at: terminalAt,
      })),
      live_summary: '',
      milestones: [],
      alert: null,
      waiting_reason: null,
      revision: wc.revision || 1,
      created_at: wc.created_at || terminalAt,
      updated_at: wc.updated_at || terminalAt,
    });
    byId.set(goalId, restored);
  }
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
      if (s.status === 'pending_verify') {
        stepsDirty = true;
        return { ...s, status: idx < lastAdvancedIdx ? 'done' : 'in_progress', status_changed_at: nowIso, updated_at: nowIso };
      }
      if (s.status === 'awaiting_user') {
        stepsDirty = true;
        return { ...s, status: 'waiting', status_changed_at: nowIso, updated_at: nowIso };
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
  if (nextStatus === 'completed' || nextStatus === 'cancelled') {
    if (!task.terminal_at) {
      patch.terminal_at = task.updated_at || nowIso;
      dirty = true;
    }
    if (nextStatus === 'cancelled' && !task.panel_hidden_at) {
      patch.panel_hidden_at = task.terminal_at || task.updated_at || nowIso;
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
      if (s.internal_deep_discuss === true || s.delivery_mode === 'silent') continue;
      if (!LIVE_SESSION_STATUSES.has(s.status) || s.authority_revoked || s.control?.state !== 'active') continue;
      if (s.task_id !== task.id && !(linkedSet && linkedSet.has(s.id))) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }
  const rows = store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
    AND json_extract(data,'$.status') IN (${[...LIVE_SESSION_STATUSES].map(() => '?').join(',')})
    AND NOT COALESCE(json_extract(data,'$.authority_revoked'),0)
    AND NOT COALESCE(json_extract(data,'$.internal_deep_discuss'),0)
    AND COALESCE(json_extract(data,'$.delivery_mode'),'public') != 'silent'
    AND json_extract(data,'$.control.state')='active'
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
  const botNameById = new Map();
  return rows.reverse().map(row => {
    const m = JSON.parse(row.data);
    let senderName = m.senderName;
    if (!senderName && m.senderId && m.senderId !== 'user' && m.senderId !== 'system') {
      if (botNameById.has(m.senderId)) {
        senderName = botNameById.get(m.senderId);
      } else {
        const bot = store.get('platform-bots', m.senderId);
        senderName = bot?.name || m.senderId;
        botNameById.set(m.senderId, senderName);
      }
    }
    return {
      id: m.id,
      sender_id: m.senderId,
      sender_name: senderName || m.senderId,
      details: m.details,
      mentions: Array.isArray(m.mentions) ? m.mentions : [],
      created_at: m.createdAt || null,
    };
  });
}
