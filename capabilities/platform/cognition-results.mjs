import { keyOf, reject } from './contract.mjs';
import { deliveryResultRecords, subscriptionRecords, cleanShort } from './cognition-evidence.mjs';

export function registerDeliveryResult(cognition, {
  user_id = 'user',
  result_id,
  result_revision = 1,
  room_id = null,
  task_id = null,
  goal_revision = null,
  decision_id = null,
  mandate_id = null,
  experiment_id = null,
  title = '',
  summary = '',
  evaluation_summary = null,
  applicable_conditions = null,
  known_limitations = null,
  unverified_items = undefined,
  bundled_results = null,
  channel = null,
  message_id = null,
  source_call_id = null,
  source_session_id = null,
  artifacts = null,
  status = 'generated', // generated | pending | delivered | failed
}) {
  if (!result_id) reject('invalid_delivery_result', 'result_id is required');
  const rev = Number.isSafeInteger(result_revision) && result_revision >= 1 ? result_revision : 1;
  const id = cognition.deliveryKey(user_id, result_id, rev);
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const existing = cognition.store.get(deliveryResultRecords, id);
    const deliveries = Array.isArray(existing?.deliveries) ? [...existing.deliveries] : [];
    if (channel && message_id) {
      const idx = deliveries.findIndex(d => d.channel === channel && d.message_id === message_id);
      const attempt = { channel, message_id, status: status === 'generated' ? 'delivered' : status, at: nowIso };
      if (idx >= 0) deliveries[idx] = attempt;
      else deliveries.push(attempt);
    }
    const cleanBundled = Array.isArray(bundled_results) && bundled_results.length
      ? bundled_results
          .filter(b => b && typeof b.result_id === 'string' && b.result_id.trim())
          .map(b => ({
            result_id: b.result_id.trim(),
            result_revision: Number.isSafeInteger(Number(b.result_revision)) && Number(b.result_revision) >= 1 ? Number(b.result_revision) : 1,
            room_id: b.room_id || null,
          }))
      : (existing?.bundled_results || []);
    return cognition.store.save(deliveryResultRecords, {
      id,
      user_id,
      result_id,
      result_revision: rev,
      room_id: room_id || existing?.room_id || null,
      task_id: task_id || existing?.task_id || null,
      goal_revision: goal_revision ?? existing?.goal_revision ?? null,
      ...(decision_id || existing?.decision_id ? { decision_id: decision_id || existing?.decision_id } : {}),
      ...(mandate_id || existing?.mandate_id ? { mandate_id: mandate_id || existing?.mandate_id } : {}),
      ...(experiment_id || existing?.experiment_id ? { experiment_id: experiment_id || existing?.experiment_id } : {}),
      title: cleanShort(title || existing?.title || '', 240),
      summary: String(summary || existing?.summary || '').trim(),
      ...(evaluation_summary || existing?.evaluation_summary ? { evaluation_summary: String(evaluation_summary || existing?.evaluation_summary).trim() } : {}),
      ...(applicable_conditions || existing?.applicable_conditions ? { applicable_conditions: String(applicable_conditions || existing?.applicable_conditions).trim() } : {}),
      ...(known_limitations || existing?.known_limitations ? { known_limitations: String(known_limitations || existing?.known_limitations).trim() } : {}),
      unverified_items: Array.isArray(unverified_items) ? unverified_items : (existing?.unverified_items || []),
      ...(cleanBundled.length ? { bundled_results: cleanBundled } : {}),
      ...(source_call_id || existing?.source_call_id ? { source_call_id: source_call_id || existing?.source_call_id } : {}),
      ...(source_session_id || existing?.source_session_id ? { source_session_id: source_session_id || existing?.source_session_id } : {}),
      ...(Array.isArray(artifacts) && artifacts.length ? { artifacts } : (existing?.artifacts ? { artifacts: existing.artifacts } : {})),
      deliveries,
      generated_at: existing?.generated_at || nowIso,
      delivered_at: ((status === 'delivered' || status === 'displayed') && deliveries.length > 0)
        ? (existing?.delivered_at || nowIso)
        : (existing?.delivered_at || null),
      displayed_at: (status === 'displayed' && deliveries.length > 0)
        ? (existing?.displayed_at || nowIso)
        : (existing?.displayed_at || null),
      displayed_devices: existing?.displayed_devices || [],
      read_at: existing?.read_at || null,
      confirmed_at: existing?.confirmed_at || null,
      adopted_state: existing?.adopted_state || 'unknown',
      updated_at: nowIso,
    });
  });
}

/**
 * Idempotent four-client visibility snapshot merge (Section 6.3 / R14).
 * Only advances the exact reported (result_id, result_revision); older snapshots NEVER overwrite newer revisions.
 */
export function recordClientVisibilitySnapshot(cognition, { user_id = 'user', device_id = 'web-default', room_id = null, last_read_seq = null, visible_results = [] } = {}) {
  const nowIso = new Date().toISOString();
  const updated = [];
  cognition.store.transaction(() => {
    if (room_id && Number.isSafeInteger(last_read_seq) && last_read_seq > 0) {
      const posKey = keyOf('room-read', user_id, room_id);
      const prev = cognition.store.get('client-read-positions', posKey);
      if (!prev || last_read_seq > (prev.last_read_seq || 0)) {
        cognition.store.save('client-read-positions', {
          id: posKey,
          user_id,
          room_id,
          last_read_seq,
          device_id,
          updated_at: nowIso,
        });
      }
    }
    if (Array.isArray(visible_results)) {
      for (const item of visible_results.slice(0, 64)) {
        const resultId = typeof item?.result_id === 'string' ? item.result_id.trim() : '';
        const resultRev = Number.isSafeInteger(Number(item?.result_revision)) ? Number(item.result_revision) : 1;
        if (!resultId) continue;
        const id = cognition.deliveryKey(user_id, resultId, resultRev);
        const existing = cognition.store.get(deliveryResultRecords, id);
        if (!existing) {
          const created = cognition.store.save(deliveryResultRecords, {
            id,
            user_id,
            result_id: resultId,
            result_revision: resultRev,
            room_id: item.room_id || room_id || null,
            deliveries: [],
            generated_at: nowIso,
            delivered_at: nowIso,
            displayed_at: nowIso,
            displayed_devices: [device_id],
            read_at: null,
            confirmed_at: null,
            adopted_state: 'unknown',
            updated_at: nowIso,
          });
          updated.push(created);
          continue;
        }
        const devices = [...new Set([...(existing.displayed_devices || []), device_id])].slice(-12);
        if (!existing.displayed_at || devices.length !== (existing.displayed_devices || []).length) {
          const saved = cognition.store.save(deliveryResultRecords, {
            id: existing.id,
            displayed_at: existing.displayed_at || nowIso,
            displayed_devices: devices,
            updated_at: nowIso,
          });
          updated.push(saved);
        }
        // Propagate displayed_at ONLY for dedicated digest wrapper cards (return_digest:* / digest*) — never infer
        // cross-artifact display from an individual artifact/task result_id (which could belong to an older standalone message)!
        const ridStr = String(existing.result_id || '');
        if ((ridStr.startsWith('return_digest:') || ridStr === 'digest' || ridStr.startsWith('digest:'))
          && Array.isArray(existing.bundled_results) && existing.bundled_results.length) {
          for (const sub of existing.bundled_results) {
            const subKey = cognition.deliveryKey(user_id, sub.result_id, sub.result_revision || 1);
            const subRec = cognition.store.get(deliveryResultRecords, subKey);
            if (!subRec) continue;
            const subDevices = [...new Set([...(subRec.displayed_devices || []), device_id])].slice(-12);
            if (!subRec.displayed_at || subDevices.length !== (subRec.displayed_devices || []).length) {
              cognition.store.save(deliveryResultRecords, {
                id: subRec.id,
                displayed_at: subRec.displayed_at || nowIso,
                displayed_devices: subDevices,
                updated_at: nowIso,
              });
            }
          }
        }
      }
    }
  });
  return { ok: true, updated_count: updated.length };
}

export function markResultConfirmed(cognition, {
  user_id = 'user',
  result_id,
  result_revision = 1,
  task_id = null,
  goal_revision = null,
  adopted_state = null,
  rejection_reason = null,
  chosen_direction = null,
  follow_up_change = null,
  user_message_id = null,
  confirmed_by_user = true,
  actor_id = null,
} = {}) {
  if (!result_id) return null;
  const id = cognition.deliveryKey(user_id, result_id, result_revision);
  const nowIso = new Date().toISOString();
  const existing = cognition.store.get(deliveryResultRecords, id);
  if (!existing) return null;
  const cleanState = ['adopted', 'rejected', 'needs_revision', 'pending'].includes(adopted_state) ? adopted_state : adopted_state;
  const resolvedTaskId = task_id || existing.task_id || null;
  const resolvedGoalRev = goal_revision ?? existing.goal_revision ?? null;
  const isUserAction = confirmed_by_user !== false;

  // Strictly separate machine/bot quality rework from genuine user confirmation!
  // Bot self-rework NEVER stamps read_at/confirmed_at (so unseen deliverables remain visible to user)
  // and NEVER fabricates polarity:'negative' or source_kind:'user_action'.
  if (!isUserAction) {
    const saved = cognition.store.save(deliveryResultRecords, {
      id: existing.id,
      ...(resolvedTaskId ? { task_id: resolvedTaskId } : {}),
      ...(resolvedGoalRev != null ? { goal_revision: resolvedGoalRev } : {}),
      machine_quality_state: cleanState || 'needs_revision',
      ...(rejection_reason ? { rework_reason: String(rejection_reason).slice(0, 400) } : {}),
      ...(actor_id ? { rework_actor_id: String(actor_id).slice(0, 80) } : {}),
      updated_at: nowIso,
    });
    return saved;
  }

  const saved = cognition.store.save(deliveryResultRecords, {
    id: existing.id,
    ...(resolvedTaskId ? { task_id: resolvedTaskId } : {}),
    ...(resolvedGoalRev != null ? { goal_revision: resolvedGoalRev } : {}),
    read_at: existing.read_at || nowIso,
    confirmed_at: existing.confirmed_at || nowIso,
    ...(cleanState ? { adopted_state: cleanState } : {}),
    ...(rejection_reason ? { rejection_reason: String(rejection_reason).slice(0, 400) } : {}),
    ...(chosen_direction ? { chosen_direction: String(chosen_direction).slice(0, 300) } : {}),
    ...(follow_up_change ? { follow_up_change: String(follow_up_change).slice(0, 300) } : {}),
    ...(user_message_id ? { user_message_id } : {}),
    updated_at: nowIso,
  });
  // Link artifact version feedback directly back to its WorkCase so rejected/adopted versions stay traceable (P1.4)
  if (resolvedTaskId && (cleanState === 'rejected' || cleanState === 'needs_revision' || cleanState === 'adopted' || rejection_reason)) {
    try {
      cognition.recordWorkCaseFeedback?.(resolvedTaskId, {
        aspect: 'quality',
        polarity: cleanState === 'adopted' ? 'positive' : (cleanState === 'rejected' || rejection_reason ? 'negative' : 'correction'),
        summary: rejection_reason || (cleanState === 'adopted' ? `用户确认采纳作品版本 v${result_revision}` : `作品版本 v${result_revision} 状态更新为 ${cleanState}`),
        source_kind: user_message_id ? 'user_message' : 'user_action',
        source_id: user_message_id || `${result_id}:v${result_revision}:${cleanState || 'feedback'}`,
        actor_id: 'user',
        usability_status: cleanState === 'adopted' ? 'adopted' : (cleanState === 'rejected' ? 'rejected' : null),
        artifact_version: `v${result_revision}`,
        result_id,
        result_revision,
        chosen_direction,
        rejection_reason,
        follow_up_change,
        user_message_id,
      });
    } catch {}
  }
  return saved;
}

export function hasDeliveredOrDisplayed(cognition, { user_id = 'user', result_id, result_revision = 1, channel = null } = {}) {
  if (!result_id) return false;
  const rec = cognition.store.get(deliveryResultRecords, cognition.deliveryKey(user_id, result_id, result_revision));
  if (!rec) return false;
  if (rec.displayed_at || rec.confirmed_at) return true;
  if (channel) return (rec.deliveries || []).some(d => d.channel === channel && d.status === 'delivered');
  return Boolean(rec.delivered_at);
}

export function listUndisplayedResults(cognition, { user_id = 'user', room_id = null } = {}) {
  const all = cognition.store.list(deliveryResultRecords)
    .filter(r => r.user_id === user_id && (!room_id || r.room_id === room_id));
  // Keep only the latest revision per result_id
  const latestById = new Map();
  for (const r of all) {
    const prev = latestById.get(r.result_id);
    if (!prev || (r.result_revision || 1) > (prev.result_revision || 1)) {
      latestById.set(r.result_id, r);
    }
  }
  const taskCache = new Map();
  const getTask = tid => {
    if (!tid) return null;
    if (!taskCache.has(tid)) taskCache.set(tid, cognition.store.get('room-tasks', tid) || null);
    return taskCache.get(tid);
  };
  return [...latestById.values()]
    .filter(r => {
      if (r.displayed_at || r.confirmed_at) return false;
      const rid = String(r.result_id || '');
      const isCompletionRecord = rid.startsWith('task_completion:')
        || (rid.startsWith('task:') && (!Array.isArray(r.artifacts) || !r.artifacts.length));
      if (isCompletionRecord && r.task_id) {
        const liveTask = getTask(r.task_id);
        if (liveTask) {
          if (liveTask.status === 'cancelled') return false;
          if (r.goal_revision != null && Number(liveTask.goal_revision || 1) > Number(r.goal_revision)) return false;
        }
      }
      return true;
    })
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

// ==================== 7. External Source Subscriptions (Zero-Token Diff) ====================

export function upsertSubscription(cognition, input = {}) {
  const sourceId = cleanShort(input.source_id || '', 160);
  if (!sourceId) reject('invalid_subscription', 'source_id is required');
  const nowIso = new Date().toISOString();
  const roomScope = typeof input.room_id === 'string' && input.room_id.trim() ? input.room_id.trim() : null;
  const id = input.id || (roomScope ? keyOf('sub', roomScope, sourceId) : keyOf('sub', sourceId));
  const existing = cognition.store.get(subscriptionRecords, id);
  return cognition.store.save(subscriptionRecords, {
    id,
    source_id: sourceId,
    source_type: input.source_type || existing?.source_type || 'model_catalog',
    room_id: input.room_id ?? existing?.room_id ?? null,
    source_room_id: input.source_room_id !== undefined ? input.source_room_id : (existing?.source_room_id ?? roomScope),
    notify_scope: input.notify_scope || existing?.notify_scope || (roomScope ? 'room' : 'global'),
    mandate_id: input.mandate_id ?? existing?.mandate_id ?? null,
    description: input.description !== undefined ? String(input.description || '').trim() : (existing?.description || null),
    watch_tags: Array.isArray(input.watch_tags)
      ? [...new Set(input.watch_tags.map(t => String(t || '').trim()).filter(Boolean))]
      : (existing?.watch_tags || []),
    cursor: input.cursor !== undefined ? input.cursor : (existing?.cursor ?? null),
    item_versions: input.item_versions && typeof input.item_versions === 'object'
      ? input.item_versions
      : (existing?.item_versions || {}),
    item_stages: input.item_stages && typeof input.item_stages === 'object'
      ? input.item_stages
      : (existing?.item_stages || {}),
    baseline_established: input.baseline_established ?? existing?.baseline_established ?? false,
    last_success_at: input.last_success_at ?? existing?.last_success_at ?? null,
    next_check_at: input.next_check_at ?? existing?.next_check_at ?? nowIso,
    interval_minutes: Number.isSafeInteger(input.interval_minutes) ? Math.max(5, Math.min(10080, input.interval_minutes)) : (existing?.interval_minutes || 60),
    backoff_minutes: Number.isSafeInteger(input.backoff_minutes) ? input.backoff_minutes : (existing?.backoff_minutes || 0),
    failure_count: Number.isSafeInteger(input.failure_count) ? input.failure_count : (existing?.failure_count || 0),
    last_error: input.last_error !== undefined ? input.last_error : (existing?.last_error || null),
    invalidation_conditions: Array.isArray(input.invalidation_conditions) ? input.invalidation_conditions : (existing?.invalidation_conditions || []),
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled !== false),
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  });
}

export function listSubscriptions(cognition, { enabled = null, room_id = null, source_type = null } = {}) {
  return cognition.store.list(subscriptionRecords)
    .filter(sub => {
      if (enabled !== null && Boolean(sub.enabled) !== Boolean(enabled)) return false;
      if (room_id && sub.room_id && sub.room_id !== room_id) return false;
      if (source_type && sub.source_type !== source_type) return false;
      return true;
    })
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

export function removeSubscription(cognition, subId) {
  if (!subId) return null;
  const existing = cognition.store.get(subscriptionRecords, subId)
    || cognition.store.get(subscriptionRecords, keyOf('sub', subId))
    || cognition.store.list(subscriptionRecords).find(s => s?.source_id === subId && s.enabled !== false)
    || null;
  if (!existing) return null;
  const nowIso = new Date().toISOString();
  return cognition.store.save(subscriptionRecords, {
    id: existing.id,
    enabled: false,
    updated_at: nowIso,
  });
}

export function listDueSubscriptions(cognition, nowMs = Date.now(), { forceSourceTypes = null } = {}) {
  const forceSet = Array.isArray(forceSourceTypes) && forceSourceTypes.length ? new Set(forceSourceTypes) : null;
  return cognition.store.list(subscriptionRecords).filter(sub => {
    if (!sub.enabled) return false;
    if (forceSet && forceSet.has(sub.source_type)) return true;
    const due = sub.next_check_at ? Date.parse(sub.next_check_at) : 0;
    return !due || due <= nowMs;
  });
}

/**
 * Apply a polled batch of items to a subscription:
 * - First run establishes baseline (no false wakeups).
 * - Tracks per-item verification_stage distinctly (vendor_announced | account_available | host_connected | locally_verified).
 * - Unchanged/reposted/duplicate item versions return changed: [] (zero LLM calls).
 */
export function applySubscriptionPoll(cognition, subId, items = [], { nowMs = Date.now(), cursor = undefined } = {}) {
  const nowIso = new Date(nowMs).toISOString();
  return cognition.store.transaction(() => {
    const sub = cognition.store.get(subscriptionRecords, subId);
    if (!sub) return { changed: [], baseline: false };
    const prevVersions = { ...(sub.item_versions || {}) };
    const prevStages = { ...(sub.item_stages || {}) };
    const nextVersions = {};
    const nextStages = {};
    const changed = [];
    const seenKeys = new Set();

    for (const item of items) {
      const key = String(item?.id || '').trim();
      const ver = String(item?.version ?? item?.fingerprint ?? '1').trim();
      const stage = String(item?.verification_stage || '').trim() || null;
      if (!key) continue;
      seenKeys.add(key);
      nextVersions[key] = ver;
      if (stage) nextStages[key] = stage;
      const versionChanged = prevVersions[key] !== ver;
      const stageChanged = stage && prevStages[key] !== stage;
      if (versionChanged || stageChanged) {
        if (sub.baseline_established) {
          changed.push({
            id: key,
            version: ver,
            prev_version: prevVersions[key] ?? null,
            verification_stage: stage || prevStages[key] || 'host_connected',
            prev_stage: prevStages[key] ?? null,
            change_kind: prevVersions[key] === undefined ? 'added' : 'updated',
            item,
          });
        }
      }
    }
    // Detect removed items after baseline is established
    for (const [prevKey, prevVer] of Object.entries(prevVersions)) {
      if (seenKeys.has(prevKey)) continue;
      if (sub.baseline_established) {
        changed.push({
          id: prevKey,
          version: 'removed',
          prev_version: prevVer,
          verification_stage: 'removed',
          prev_stage: prevStages[prevKey] ?? null,
          change_kind: 'removed',
          item: { id: prevKey, removed: true },
        });
      }
    }

    const nextCheckAt = new Date(nowMs + (sub.interval_minutes || 60) * 60_000).toISOString();
    cognition.store.save(subscriptionRecords, {
      id: sub.id,
      item_versions: nextVersions,
      item_stages: nextStages,
      baseline_established: true,
      ...(cursor !== undefined ? { cursor } : {}),
      last_success_at: nowIso,
      next_check_at: nextCheckAt,
      backoff_minutes: 0,
      failure_count: 0,
      last_error: null,
      updated_at: nowIso,
    });
    return { changed, baseline: !sub.baseline_established };
  });
}

export function recordSubscriptionFailure(cognition, subId, errorMsg, { nowMs = Date.now() } = {}) {
  const nowIso = new Date(nowMs).toISOString();
  return cognition.store.transaction(() => {
    const sub = cognition.store.get(subscriptionRecords, subId);
    if (!sub) return null;
    const failures = (sub.failure_count || 0) + 1;
    const backoff = Math.min(360, (sub.interval_minutes || 60) * Math.pow(2, Math.min(4, failures - 1)));
    return cognition.store.save(subscriptionRecords, {
      id: sub.id,
      failure_count: failures,
      backoff_minutes: backoff,
      next_check_at: new Date(nowMs + backoff * 60_000).toISOString(),
      last_error: cleanShort(errorMsg || 'poll_failed', 220),
      updated_at: nowIso,
    });
  });
}
