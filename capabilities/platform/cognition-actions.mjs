import { randomUUID } from 'node:crypto';
import { cleanShort, redactText } from './cognition-evidence.mjs';
import { keyOf, reject } from './contract.mjs';

export const followUpActionRecords = 'cognition-actions';
export const cursorRecords = 'cognition-cursors';
export const discoverySignalRecords = 'discovery-signals';

export const FOLLOW_UP_ACTION_KINDS = Object.freeze([
  'investigate',
  'handoff_main',
  'propose_idea',
  'wait',
  'update_claim',
  'autonomous_experiment',
  'reflect_escalate',
]);

export const FOLLOW_UP_ACTION_STATUSES = Object.freeze([
  'pending',
  'claimed',
  'running',
  'waiting_receipt',
  'completed',
  'superseded',
  'cancelled',
  'failed_retryable',
  'abandoned',
]);

const TERMINAL_ACTION_STATUSES = new Set(['completed', 'superseded', 'cancelled', 'abandoned']);
const RETRYABLE_ACTION_STATUSES = new Set(['pending', 'failed_retryable']);

export function upsertFollowUpAction(cognition, input = {}) {
  const actionKind = FOLLOW_UP_ACTION_KINDS.includes(input.action_kind)
    ? input.action_kind
    : reject('invalid_action', `Unsupported follow-up action_kind: ${input.action_kind}`);
  const nowMs = Number.isFinite(Number(input.now_ms)) ? Number(input.now_ms) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim()
    : (input.idempotency_key
      ? keyOf('act', String(input.idempotency_key).trim())
      : `act_${randomUUID().slice(0, 12)}`);

  return cognition.store.transaction(() => {
    const existing = cognition.store.get(followUpActionRecords, id);
    if (existing) {
      // Never resurrect an already-terminal action under the same idempotency key!
      if (TERMINAL_ACTION_STATUSES.has(existing.status) && input.allow_reopen !== true) {
        return existing;
      }
      const summaryText = input.summary !== undefined
        ? cleanShort(redactText(String(input.summary || '')), 500)
        : (input.payload?.summary || input.payload?.objective
          ? cleanShort(redactText(String(input.payload.summary || input.payload.objective)), 500)
          : undefined);
      return cognition.store.save(followUpActionRecords, {
        id: existing.id,
        ...(summaryText !== undefined ? { summary: summaryText } : {}),
        ...(input.status && FOLLOW_UP_ACTION_STATUSES.includes(input.status) ? { status: input.status } : {}),
        ...(input.owner_bot_id !== undefined ? { owner_bot_id: input.owner_bot_id || null } : {}),
        ...(input.shadow !== undefined ? { shadow: Boolean(input.shadow) } : {}),
        ...(input.mandate_id !== undefined ? { mandate_id: input.mandate_id || null } : {}),
        ...(input.mandate_version !== undefined ? { mandate_version: input.mandate_version } : {}),
        ...(input.next_run_at !== undefined ? { next_run_at: input.next_run_at } : {}),
        ...(input.retry_reason !== undefined ? { retry_reason: input.retry_reason ? cleanShort(input.retry_reason) : null } : {}),
        ...(input.last_error !== undefined ? { last_error: input.last_error ? redactText(String(input.last_error)) : null } : {}),
        ...(input.receipt_ref !== undefined ? { receipt_ref: input.receipt_ref } : {}),
        ...(input.outcome_summary !== undefined ? { outcome_summary: input.outcome_summary ? redactText(String(input.outcome_summary)) : null } : {}),
        ...(input.payload && typeof input.payload === 'object' ? { payload: { ...(existing.payload || {}), ...input.payload } } : {}),
        revision: (existing.revision || 1) + 1,
        updated_at: nowIso,
      });
    }

    const summaryText = cleanShort(redactText(String(
      input.summary || input.payload?.summary || input.payload?.objective || input.payload?.question_to_verify || '',
    )), 500) || null;
    const saved = cognition.store.save(followUpActionRecords, {
      id,
      action_kind: actionKind,
      status: input.status && FOLLOW_UP_ACTION_STATUSES.includes(input.status) ? input.status : 'pending',
      ...(summaryText ? { summary: summaryText } : {}),
      decision_id: input.decision_id || null,
      parent_decision_id: input.parent_decision_id || null,
      batch_id: input.batch_id || null,
      target_kind: input.target_kind || 'open_question',
      target_id: input.target_id || null,
      room_id: input.room_id || null,
      goal_id: input.goal_id || null,
      goal_revision: Number.isSafeInteger(Number(input.goal_revision)) ? Number(input.goal_revision) : null,
      evidence_version: Number.isSafeInteger(Number(input.evidence_version)) ? Number(input.evidence_version) : 1,
      target_version: Number.isSafeInteger(Number(input.target_version)) ? Number(input.target_version) : null,
      owner_bot_id: input.owner_bot_id || null,
      shadow: Boolean(input.shadow),
      mandate_id: input.mandate_id || null,
      mandate_version: Number.isSafeInteger(Number(input.mandate_version)) ? Number(input.mandate_version) : null,
      stop_epoch: Number.isSafeInteger(Number(input.stop_epoch)) ? Number(input.stop_epoch) : 0,
      payload: input.payload && typeof input.payload === 'object' ? input.payload : {},
      lease_owner: null,
      lease_until: null,
      next_run_at: input.next_run_at || nowIso,
      retry_count: 0,
      retry_reason: input.retry_reason ? cleanShort(input.retry_reason) : null,
      last_error: null,
      receipt_ref: input.receipt_ref || null,
      outcome_summary: null,
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
    });
    cognition.emit('cognition', { action: 'follow_up_action_created', id: saved.id, action_kind: saved.action_kind });
    return saved;
  });
}

export function getFollowUpAction(cognition, id) {
  return id ? (cognition.store.get(followUpActionRecords, id) || null) : null;
}

export function listFollowUpActions(cognition, {
  status = null,
  action_kind = null,
  room_id = null,
  target_id = null,
  decision_id = null,
  mandate_id = null,
  dueOnly = false,
  nowMs = Date.now(),
  limit = null,
} = {}) {
  const allowedStatus = status ? new Set(Array.isArray(status) ? status : [status]) : null;
  const allowedKind = action_kind ? new Set(Array.isArray(action_kind) ? action_kind : [action_kind]) : null;
  const items = cognition.store.list(followUpActionRecords)
    .filter(a => {
      if (!a) return false;
      if (allowedStatus && !allowedStatus.has(a.status)) return false;
      if (allowedKind && !allowedKind.has(a.action_kind)) return false;
      if (room_id && a.room_id !== room_id) return false;
      if (target_id && a.target_id !== target_id) return false;
      if (decision_id && a.decision_id !== decision_id && a.parent_decision_id !== decision_id) return false;
      if (mandate_id && a.mandate_id !== mandate_id) return false;
      if (dueOnly) {
        if (RETRYABLE_ACTION_STATUSES.has(a.status)) {
          const due = a.next_run_at ? Date.parse(a.next_run_at) : 0;
          if (Number.isFinite(due) && due > nowMs) return false;
        } else if (a.status === 'claimed') {
          const exp = a.lease_until ? Date.parse(a.lease_until) : 0;
          if (!exp || exp > nowMs) return false;
        } else {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => String(a.next_run_at || a.created_at || '').localeCompare(String(b.next_run_at || b.created_at || '')));
  return Number.isFinite(limit) && limit > 0 ? items.slice(0, limit) : items;
}

export function claimFollowUpAction(cognition, id, ownerOrOpts = 'attention_scheduler', options = {}) {
  if (!id) return null;
  const isOptsObj = ownerOrOpts && typeof ownerOrOpts === 'object';
  const ownerId = isOptsObj ? (ownerOrOpts.owner || 'attention_scheduler') : (ownerOrOpts || 'attention_scheduler');
  const merged = isOptsObj ? ownerOrOpts : (options || {});
  const leaseMs = Number.isFinite(Number(merged.leaseMs)) ? Number(merged.leaseMs) : 10 * 60_000;
  const nowMs = Number.isFinite(Number(merged.nowMs)) ? Number(merged.nowMs) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntil = new Date(nowMs + Math.max(30_000, leaseMs)).toISOString();
  return cognition.store.transaction(() => {
    const current = cognition.store.get(followUpActionRecords, id);
    if (!current || TERMINAL_ACTION_STATUSES.has(current.status)) return null;
    if (current.status === 'running' || current.status === 'waiting_receipt') return null;
    if (current.status === 'claimed' && current.lease_until && Date.parse(current.lease_until) > nowMs && current.lease_owner !== ownerId) {
      return null;
    }
    return cognition.store.save(followUpActionRecords, {
      id: current.id,
      status: 'claimed',
      lease_owner: ownerId,
      lease_until: leaseUntil,
      revision: (current.revision || 1) + 1,
      updated_at: nowIso,
    });
  });
}

export function updateFollowUpAction(cognition, id, patch = {}) {
  if (!id) return null;
  const nowMs = Number.isFinite(Number(patch.now_ms)) ? Number(patch.now_ms) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const outcomeSummary = patch.outcome_summary !== undefined ? patch.outcome_summary : patch.result_summary;
  return cognition.store.transaction(() => {
    const current = cognition.store.get(followUpActionRecords, id);
    if (!current) return null;
    // Never overwrite a terminal status (e.g., user-cancelled action raced by background worker) unless explicitly reopened.
    if (TERMINAL_ACTION_STATUSES.has(current.status) && patch.allow_reopen !== true) {
      return current;
    }
    const nextStatus = patch.status && FOLLOW_UP_ACTION_STATUSES.includes(patch.status) ? patch.status : current.status;
    const isTerminal = TERMINAL_ACTION_STATUSES.has(nextStatus);
    const saved = cognition.store.save(followUpActionRecords, {
      id: current.id,
      status: nextStatus,
      ...(patch.owner_bot_id !== undefined ? { owner_bot_id: patch.owner_bot_id } : {}),
      ...(patch.next_run_at !== undefined ? { next_run_at: patch.next_run_at } : {}),
      ...(patch.retry_count !== undefined ? { retry_count: Number(patch.retry_count) || 0 } : {}),
      ...(patch.retry_reason !== undefined ? { retry_reason: patch.retry_reason ? cleanShort(patch.retry_reason) : null } : {}),
      ...(patch.last_error !== undefined ? { last_error: patch.last_error ? redactText(String(patch.last_error)) : null } : {}),
      ...(patch.receipt_ref !== undefined ? { receipt_ref: patch.receipt_ref } : {}),
      ...(outcomeSummary !== undefined ? { outcome_summary: outcomeSummary ? redactText(String(outcomeSummary)) : null } : {}),
      ...(patch.payload && typeof patch.payload === 'object' ? { payload: { ...(current.payload || {}), ...patch.payload } } : {}),
      ...(isTerminal || nextStatus === 'pending' || nextStatus === 'failed_retryable'
        ? { lease_owner: null, lease_until: null }
        : {}),
      ...(isTerminal ? { completed_at: current.completed_at || nowIso } : {}),
      revision: (current.revision || 1) + 1,
      updated_at: nowIso,
    });
    cognition.emit('cognition', { action: 'follow_up_action_updated', id: saved.id, status: saved.status });
    return saved;
  });
}

export function cancelFollowUpActionsFor(cognition, {
  target_id = null,
  room_id = null,
  mandate_id = null,
  goal_id = null,
  reason = 'cancelled',
  liveStopEpoch = null,
  liveGoalRevision = null,
  nowMs = Date.now(),
} = {}) {
  if (!target_id && !room_id && !mandate_id && !goal_id) return [];
  const nowIso = new Date(nowMs).toISOString();
  const cancelled = [];
  cognition.store.transaction(() => {
    for (const action of cognition.store.list(followUpActionRecords)) {
      if (!action || TERMINAL_ACTION_STATUSES.has(action.status)) continue;
      if (target_id && action.target_id !== target_id) continue;
      if (room_id && action.room_id !== room_id) continue;
      if (mandate_id && action.mandate_id !== mandate_id) continue;
      if (goal_id && action.goal_id !== goal_id) continue;
      if (Number.isSafeInteger(liveStopEpoch) && (action.stop_epoch ?? 0) >= liveStopEpoch) continue;
      if (Number.isSafeInteger(liveGoalRevision) && (action.goal_revision ?? 0) >= liveGoalRevision) continue;
      const saved = cognition.store.save(followUpActionRecords, {
        id: action.id,
        status: 'cancelled',
        lease_owner: null,
        lease_until: null,
        outcome_summary: cleanShort(reason),
        completed_at: nowIso,
        revision: (action.revision || 1) + 1,
        updated_at: nowIso,
      });
      cancelled.push(saved);
    }
  });
  return cancelled;
}

export function recoverFollowUpActionsOnStartup(cognition, {
  liveStopEpochForRoom = null,
  getMandate = null,
  isRoomArchived = null,
  nowMs = Date.now(),
} = {}) {
  const nowIso = new Date(nowMs).toISOString();
  const summary = { recovered_pending: 0, cancelled_stale: 0, preserved_waiting: 0 };
  cognition.store.transaction(() => {
    for (const action of cognition.store.list(followUpActionRecords)) {
      if (!action || TERMINAL_ACTION_STATUSES.has(action.status)) continue;
      const archived = action.room_id && isRoomArchived?.(action.room_id);
      const liveEpoch = action.room_id && liveStopEpochForRoom ? liveStopEpochForRoom(action.room_id) : 0;
      const epochStale = action.room_id && liveEpoch > (action.stop_epoch ?? 0);
      let mandateInvalid = false;
      if (action.mandate_id && getMandate) {
        const m = getMandate(action.mandate_id);
        if (!m || m.status !== 'active' || (action.mandate_version != null && m.version !== action.mandate_version)) {
          mandateInvalid = true;
        }
      }
      if (archived || epochStale || mandateInvalid) {
        cognition.store.save(followUpActionRecords, {
          id: action.id,
          status: 'cancelled',
          lease_owner: null,
          lease_until: null,
          outcome_summary: mandateInvalid
            ? '重启核对：关联常驻授权已暂停、撤销或变更，阻止旧动作恢复'
            : epochStale
              ? '重启核对：该群已触发更新的停止指令，取消旧待办动作'
              : '重启核对：目标群已归档，取消旧待办动作',
          completed_at: nowIso,
          revision: (action.revision || 1) + 1,
          updated_at: nowIso,
        });
        summary.cancelled_stale++;
        continue;
      }
      // Actions waiting for an external/session receipt: reconcile linked tension/experiment status instead of hanging forever
      if (action.status === 'waiting_receipt' && action.receipt_ref) {
        if (action.receipt_ref.kind === 'tension' && action.receipt_ref.id) {
          const linkedTension = cognition.store.get('attention-field', action.receipt_ref.id);
          if (!linkedTension || ['resolved', 'dismissed', 'expired'].includes(linkedTension.status)) {
            const settledStatus = linkedTension?.status === 'resolved' ? 'completed' : 'cancelled';
            cognition.store.save(followUpActionRecords, {
              id: action.id,
              status: settledStatus,
              lease_owner: null,
              lease_until: null,
              outcome_summary: linkedTension
                ? `重启核对：关联移交张力已 ${linkedTension.status}，自动收口`
                : '重启核对：关联移交张力不存在，自动取消',
              completed_at: nowIso,
              revision: (action.revision || 1) + 1,
              updated_at: nowIso,
            });
            summary.cancelled_stale++;
            continue;
          }
        }
        summary.preserved_waiting++;
        continue;
      }
      // Expired claim or interrupted in-process run without confirmed external receipt returns cleanly to pending
      if (action.status === 'claimed' || action.status === 'running') {
        cognition.store.save(followUpActionRecords, {
          id: action.id,
          status: 'pending',
          lease_owner: null,
          lease_until: null,
          retry_reason: 'recovered_after_restart',
          next_run_at: nowIso,
          revision: (action.revision || 1) + 1,
          updated_at: nowIso,
        });
        summary.recovered_pending++;
      }
    }
  });
  return summary;
}

// ==================== Persistent Discovery & Batch Cursors ====================

export function getCursor(cognition, key) {
  if (!key) return null;
  return cognition.store.get(cursorRecords, String(key)) || null;
}

export function saveCursor(cognition, key, patch = {}) {
  if (!key) return null;
  const nowIso = new Date().toISOString();
  const id = String(key);
  const existing = cognition.store.get(cursorRecords, id) || { id };
  return cognition.store.save(cursorRecords, {
    ...existing,
    ...patch,
    id,
    updated_at: nowIso,
  });
}

// ==================== Discovery Signal Feed (Events, Successes, Changes) ====================

export function noteDiscoverySignal(cognition, {
  source_kind = 'external_event',
  source_id,
  source_type = null,
  item_id = null,
  signal_type = 'event', // work_completed | user_correction | capability_change | subscription_change | webhook | engine_receipt | claim_updated | open_question
  room_id = null,
  visibility = null,
  subject = '',
  summary = '',
  capability_tags = [],
  object_ref = null,
  version = null,
  verification_stage = null,
  meta = null,
  observed_at = null,
  nowMs = Date.now(),
} = {}) {
  if (!source_id) return null;
  const nowIso = new Date(nowMs).toISOString();
  const cleanSourceId = String(source_id).trim();
  const cleanItemId = item_id != null && String(item_id).trim() ? String(item_id).trim() : '';
  const cleanRoomId = room_id ? String(room_id).trim() : '';
  const id = keyOf('sig', source_kind, cleanSourceId, cleanItemId, cleanRoomId);
  const existing = cognition.store.get(discoverySignalRecords, id);
  if (existing && (version == null || existing.version === version)) {
    return existing;
  }
  const isDirectRoom = Boolean(cleanRoomId && cognition.store.get('rooms', cleanRoomId)?.mode === 'direct');
  const resolvedVis = visibility || (isDirectRoom ? 'domain_private' : 'shared_signal');
  const saved = cognition.store.save(discoverySignalRecords, {
    id,
    source_kind,
    source_id: cleanSourceId,
    ...(source_type ? { source_type: cleanShort(String(source_type), 80) } : {}),
    ...(cleanItemId ? { item_id: cleanShort(cleanItemId, 160) } : {}),
    signal_type,
    room_id: cleanRoomId || null,
    visibility: resolvedVis,
    subject: cleanShort(subject || (cleanItemId ? `${cleanSourceId}:${cleanItemId}` : cleanSourceId)),
    summary: redactText(summary || ''),
    capability_tags: Array.isArray(capability_tags)
      ? [...new Set(capability_tags.map(t => cleanShort(String(t))).filter(Boolean))]
      : [],
    object_ref: object_ref || null,
    version: version ?? 1,
    ...(verification_stage ? { verification_stage: cleanShort(String(verification_stage), 64) } : {}),
    ...(meta && typeof meta === 'object' && !Array.isArray(meta) ? { meta } : {}),
    observed_at: observed_at || nowIso,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  });
  return saved;
}

export function listDiscoverySignals(cognition, { sinceIso = null, afterId = null, roomId = null, limit = 100 } = {}) {
  const cleanSince = typeof sinceIso === 'string' && sinceIso.trim() ? sinceIso.trim() : null;
  const cleanAfterId = typeof afterId === 'string' && afterId.trim() ? afterId.trim() : null;
  const list = cognition.store.list(discoverySignalRecords)
    .filter(s => {
      if (!s) return false;
      if (roomId && s.room_id && s.room_id !== roomId && s.visibility !== 'shared_signal') {
        const srcRoom = cognition.store.get('rooms', s.room_id);
        if (!srcRoom || srcRoom.mode === 'direct' || s.private_to_user === true || s.explicit_private === true) return false;
      }
      if (cleanSince) {
        const ts = String(s.updated_at || s.observed_at || '');
        const cmp = ts.localeCompare(cleanSince);
        if (cmp < 0) return false;
        if (cmp === 0 && (!cleanAfterId || String(s.id).localeCompare(cleanAfterId) <= 0)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const ta = String(a.updated_at || a.observed_at || '');
      const tb = String(b.updated_at || b.observed_at || '');
      return ta.localeCompare(tb) || String(a.id).localeCompare(String(b.id));
    });
  return Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
}
