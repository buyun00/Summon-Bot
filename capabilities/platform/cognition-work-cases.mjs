import { randomUUID } from 'node:crypto';
import { workCaseRecords, redactText, cleanShort } from './cognition-evidence.mjs';
import { buildOriginalRequestSnapshot, isDegradedOriginalSnapshot, resolveGoalOrigins } from './cognition-origin.mjs';

export function getWorkCase(cognition, goalOrCaseId) {
  if (!goalOrCaseId) return null;
  const direct = cognition.store.get(workCaseRecords, goalOrCaseId);
  if (direct) return direct;
  return cognition.store.get(workCaseRecords, cognition.workCaseIdForGoal(goalOrCaseId)) || null;
}

export function listWorkCases(cognition, { room_id = null, limit = 100 } = {}) {
  const all = cognition.store.list(workCaseRecords);
  return all
    .filter(wc => !wc.deleted && (!room_id || wc.room_id === room_id))
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
    .slice(0, limit);
}

function originalRequest(cognition, task, existing, originMessage, nowIso) {
  const existingSnap = existing?.original_request_snapshot || null;
  if (existingSnap && !isDegradedOriginalSnapshot(existingSnap)) {
    return {
      snapshot: existingSnap,
      goalOriginMessageId: existing?.goal_origin_message_id || existingSnap.message_id || null,
      triggerMessageId: task?.trigger_message_id || existing?.trigger_message_id || task?.origin_message_id || null,
      gap: false,
    };
  }
  const taskSnap = task?.original_request_snapshot || null;
  if (taskSnap && !isDegradedOriginalSnapshot(taskSnap)) {
    return {
      snapshot: taskSnap,
      goalOriginMessageId: task?.goal_origin_message_id || taskSnap.message_id || null,
      triggerMessageId: task?.trigger_message_id || existing?.trigger_message_id || task?.origin_message_id || null,
      gap: false,
    };
  }
  const roomId = task?.room_id || task?.origin_room?.id || existing?.room_id || null;
  const resolved = resolveGoalOrigins(cognition.store, {
    roomId,
    originMessageId: originMessage?.id || task?.origin_message_id || existing?.origin_message_id || null,
    triggerMessageId: task?.trigger_message_id || existing?.trigger_message_id || originMessage?.id || null,
    task: task?.room_id ? task : null,
    session: task?.engine ? task : null,
  });
  if (resolved.goal_origin_message) {
    return {
      snapshot: buildOriginalRequestSnapshot(resolved.goal_origin_message, task?.created_at || existing?.created_at, nowIso),
      goalOriginMessageId: resolved.goal_origin_message_id,
      triggerMessageId: resolved.trigger_message_id,
      gap: false,
    };
  }
  if (originMessage && !isDegradedOriginalSnapshot(buildOriginalRequestSnapshot(originMessage, task?.created_at, nowIso))) {
    return {
      snapshot: buildOriginalRequestSnapshot(originMessage, task?.created_at, nowIso),
      goalOriginMessageId: originMessage.id,
      triggerMessageId: resolved.trigger_message_id || originMessage.id,
      gap: false,
    };
  }
  return {
    snapshot: existingSnap || taskSnap || null,
    goalOriginMessageId: null,
    triggerMessageId: resolved.trigger_message_id || task?.origin_message_id || null,
    gap: true,
  };
}

function sortTurnsChronologically(turns) {
  return [...turns].sort((a, b) => String(a?.recorded_at || '').localeCompare(String(b?.recorded_at || '')));
}

function mergeTurns(existing, sessions, nowIso) {
  const existingTurns = Array.isArray(existing?.turns) ? [...existing.turns] : [];
  if (Array.isArray(sessions)) {
    for (const sess of sessions) {
      if (!sess?.id) continue;
      const turnKey = `${sess.id}:${sess.latest_call_id || 'initial'}`;
      if (!existingTurns.some(t => t.turn_key === turnKey)) {
        existingTurns.push({
          turn_key: turnKey,
          session_id: sess.id,
          call_id: sess.latest_call_id || null,
          engine: sess.work_engine?.id || sess.engine || 'unknown',
          requested_tier: sess.requested_tier || null,
          resolved_model: sess.effective_model || sess.model?.id || null,
          resolved_effort: sess.effective_effort || sess.model?.thinking_level || null,
          reported_model: sess.reported_model || 'unknown',
          reported_effort: sess.reported_effort || 'unknown',
          status: sess.status || 'unknown',
          first_pass: existingTurns.length === 0,
          artifacts: Array.isArray(sess.artifacts) ? sess.artifacts.slice(0, 20) : [],
          tokens_measured: Number.isSafeInteger(sess.tokens_measured) ? sess.tokens_measured : null,
          tokens_estimated: Number.isSafeInteger(sess.tokens_estimated) ? sess.tokens_estimated : null,
          recorded_at: sess.updated_at || nowIso,
        });
      }
    }
  }
  return sortTurnsChronologically(existingTurns);
}

function saveWorkCase(cognition, task, id, {
  reason, terminalStatus, originMessage, sessions, usabilityStatus, verifiedScope, capabilityTags, nowIso,
}) {
  const existing = cognition.store.get(workCaseRecords, id);
  const origResolved = originalRequest(cognition, task, existing, originMessage, nowIso);
  const origSnap = origResolved.snapshot;
  const mergedSessionIds = [...new Set([
    ...(existing?.session_ids || []),
    ...(Array.isArray(task.session_ids) ? task.session_ids : []),
  ])];

  // An explicit empty list retracts the previous scope. Only omitted fields inherit it.
  const activeConstraints = Array.isArray(task.active_constraints)
    ? task.active_constraints
    : (existing?.active_constraints || []);
  const constraintChanges = Array.isArray(task.constraint_changes) && task.constraint_changes.length
    ? task.constraint_changes
    : (existing?.constraint_changes || []);
  const existingTurns = mergeTurns(existing, sessions, nowIso);
  // #11: When a reopened task returns to active/waiting, clear stale terminal_status & archived_at instead of keeping 'completed'!
  const isReopenedActive = !terminalStatus && ['active', 'waiting'].includes(task.status);
  const resolvedTerminal = isReopenedActive
    ? null
    : (terminalStatus || (['completed', 'cancelled', 'failed', 'stopped'].includes(task.status) ? task.status : existing?.terminal_status || null));
  const failedTurnCount = existingTurns.filter(t => t.status === 'failed').length;
  const repairTurnCount = existingTurns.filter(t => t.is_repair === true).length;
  const reworkCount = existingTurns.filter(t => t.status === 'failed' || t.is_repair === true).length;
  const existingRejectedVersions = Array.isArray(existing?.rejected_versions) ? existing.rejected_versions : [];
  const firstPassTurn = existingTurns.find(t => t.first_pass) || existingTurns[0] || null;
  const tags = [...new Set([
    ...(existing?.capability_tags || []),
    ...(Array.isArray(capabilityTags) ? capabilityTags : []),
    ...(Array.isArray(task.capability_tags) ? task.capability_tags : []),
  ])].slice(0, 20);

  const rec = cognition.store.save(workCaseRecords, {
    id,
    goal_id: task.id,
    goal_revision: task.goal_revision ?? existing?.goal_revision ?? 1,
    room_id: task.room_id || existing?.room_id || null,
    visibility: task.visibility || existing?.visibility || 'domain_private',
    source_kind: task.source_kind || existing?.source_kind || 'user',
    mandate_id: task.mandate_id || existing?.mandate_id || null,
    mandate_version: task.mandate_version ?? existing?.mandate_version ?? null,
    origin_message_id: origResolved.goalOriginMessageId || task.origin_message_id || existing?.origin_message_id || null,
    goal_origin_message_id: origResolved.goalOriginMessageId || existing?.goal_origin_message_id || null,
    trigger_message_id: origResolved.triggerMessageId || existing?.trigger_message_id || null,
    original_request_gap: origResolved.gap,
    title: cleanShort(task.title || existing?.title || 'Untitled Goal', 140),
    intent: task.intent || existing?.intent || 'execute',
    done_criteria: redactText(task.done_criteria || existing?.done_criteria || '', 600),
    owner_bot_id: task.owner_bot_id || existing?.owner_bot_id || null,
    original_request_snapshot: origSnap,
    active_constraints: activeConstraints,
    constraint_changes: constraintChanges,
    steps_snapshot: Array.isArray(task.steps) ? task.steps.map(s => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })) : (existing?.steps_snapshot || []),
    session_ids: mergedSessionIds,
    turns: existingTurns,
    first_pass_status: existing?.first_pass_status || firstPassTurn?.status || null,
    failed_turn_count: failedTurnCount,
    repair_turn_count: repairTurnCount,
    repair_count: Math.max(existing?.repair_count || 0, reworkCount, existingRejectedVersions.length),
    ...(existingRejectedVersions.length ? { rejected_versions: existingRejectedVersions } : {}),
    terminal_status: resolvedTerminal,
    usability_status: usabilityStatus || existing?.usability_status || 'unknown',
    verified_scope: verifiedScope ? cleanShort(verifiedScope, 400) : (existing?.verified_scope || null),
    user_feedback: existing?.user_feedback || [],
    capability_tags: tags,
    archive_reason: reason,
    archive_pending: false,
    archived_at: isReopenedActive ? null : (resolvedTerminal ? (existing?.archived_at || nowIso) : (existing?.archived_at || null)),
    revision: (existing?.revision || 0) + 1,
    created_at: existing?.created_at || task.created_at || nowIso,
    updated_at: nowIso,
  });
  cognition._indexWorkCase(rec);
  return rec;
}

/**
 * Synchronous idempotent archival called BEFORE task cleanup, completion, cancellation, or removal.
 * Never throws into caller stop/cancel paths; saves a retryable skeleton if enrichment fails.
 */
export function archiveWorkCase(cognition, task, {
  reason = 'snapshot',
  terminalStatus = null,
  originMessage = null,
  sessions = null,
  usabilityStatus = null,
  verifiedScope = null,
  capabilityTags = null,
  nowIso = new Date().toISOString(),
} = {}) {
  if (!task?.id) return null;
  const id = cognition.workCaseIdForGoal(task.id);
  try {
    const saved = cognition.store.transaction(() => saveWorkCase(cognition, task, id, {
      reason, terminalStatus, originMessage, sessions, usabilityStatus, verifiedScope, capabilityTags, nowIso,
    }));
    cognition.emit('cognition', { action: 'work_case_archived', id: saved.id, goal_id: task.id });
    return saved;
  } catch (error) {
    // Never block stop/cancel; persist retryable skeleton instead.
    try {
      return cognition.store.save(workCaseRecords, {
        id,
        goal_id: task.id,
        goal_revision: task.goal_revision ?? 1,
        room_id: task.room_id || null,
        title: cleanShort(task.title || task.id, 140),
        terminal_status: terminalStatus || task.status || 'unknown',
        archive_pending: true,
        archive_error: cleanShort(error?.message || 'archive_failed', 180),
        updated_at: nowIso,
      });
    } catch {
      return null;
    }
  }
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped', 'cancelled']);

function isChildExecProbe(session) {
  return Boolean(session?.engine === 'exec' && session?.origin_execution?.kind === 'session');
}

/**
 * Append structured per-turn receipt keyed by session_id + call_id.
 * Late receipts enrich historical work_cases without ever reviving closed tasks.
 */
export function recordEngineTurnReceipt(cognition, session, callId, facts = {}) {
  if (!session?.id) return null;
  if (isChildExecProbe(session)) return null;
  const isStandaloneSession = !session.task_id;
  const goalId = session.task_id || `session_${session.id}`;
  const caseId = cognition.workCaseIdForGoal(goalId);
  const nowIso = new Date().toISOString();
  const turnKey = `${session.id}:${callId || 'turn'}`;

  return cognition.store.transaction(() => {
    const existing = cognition.store.get(workCaseRecords, caseId);
    const turns = Array.isArray(existing?.turns) ? [...existing.turns] : [];
    const idx = turns.findIndex(t => t.turn_key === turnKey);
    const factStatus = facts.status || session.status || 'unknown';
    const isTerminalFact = TERMINAL_STATUSES.has(factStatus);
    const engineId = session.work_engine?.id || session.engine || 'unknown';
    const reportedModel = typeof facts.reported_model === 'string' && facts.reported_model.trim()
      ? facts.reported_model.trim()
      : (typeof facts.model === 'string' && facts.model.trim() ? facts.model.trim() : 'unknown');
    const reportedEffort = typeof facts.reported_effort === 'string' && facts.reported_effort.trim()
      ? facts.reported_effort.trim()
      : (typeof facts.effort === 'string' && facts.effort.trim() ? facts.effort.trim() : 'unknown');
    // Check ONLY the immediately preceding turn of the SAME session so a resolved failure does not taint
    // later unrelated work in the same long-lived session, and preserve prior is_repair on duplicate receipts.
    const prevSameSessionTurn = (() => {
      const limitIdx = idx >= 0 ? idx - 1 : turns.length - 1;
      for (let i = limitIdx; i >= 0; i--) {
        if (turns[i]?.session_id === session.id) return turns[i];
      }
      return null;
    })();
    const entry = {
      turn_key: turnKey,
      session_id: session.id,
      call_id: callId || null,
      engine: engineId,
      goal_revision: session.goal_revision ?? existing?.goal_revision ?? 1,
      requested_tier: session.requested_tier || null,
      resolved_model: session.effective_model || session.model?.id || null,
      resolved_effort: session.effective_effort || session.model?.thinking_level || null,
      reported_model: reportedModel,
      reported_effort: reportedEffort,
      status: factStatus,
      is_repair: Boolean(
        facts.is_repair
        || (idx >= 0 && turns[idx]?.is_repair === true)
        || (idx < 0 && prevSameSessionTurn?.status === 'failed'),
      ),
      first_pass: idx === 0 || (idx < 0 && turns.length === 0),
      artifacts: Array.isArray(facts.artifacts) ? facts.artifacts.slice(0, 20) : (idx >= 0 ? turns[idx].artifacts || [] : []),
      tokens_measured: Number.isSafeInteger(facts.tokens_measured) ? facts.tokens_measured : (idx >= 0 ? turns[idx].tokens_measured ?? null : null),
      tokens_estimated: Number.isSafeInteger(facts.tokens_estimated) ? facts.tokens_estimated : (idx >= 0 ? turns[idx].tokens_estimated ?? null : null),
      cost_scope: facts.tokens_measured != null ? 'measured' : (facts.tokens_estimated != null ? 'estimated' : 'unknown'),
      error: facts.error ? cleanShort(String(facts.error), 220) : null,
      late_receipt: Boolean(!isStandaloneSession && existing?.terminal_status && ['completed', 'cancelled', 'stopped'].includes(existing.terminal_status)),
      recorded_at: nowIso,
    };
    if (idx >= 0) turns[idx] = { ...turns[idx], ...entry };
    else turns.push(entry);
    const orderedTurns = sortTurnsChronologically(turns);

    const sessionIds = [...new Set([...(existing?.session_ids || []), session.id])];
    const failedTurnCount = orderedTurns.filter(t => t.status === 'failed').length;
    const repairTurnCount = orderedTurns.filter(t => t.is_repair === true).length;
    const reworkCount = orderedTurns.filter(t => t.status === 'failed' || t.is_repair === true).length;
    const originMessageId = existing?.origin_message_id || session.origin_message_id || null;
    const originMessage = originMessageId
      ? cognition.store.get('messages', originMessageId)
      : null;
    const origResolved = originalRequest(cognition, session, existing, originMessage, nowIso);
    const origSnap = origResolved.snapshot;
    const resolvedTerminal = isStandaloneSession && isTerminalFact
      ? factStatus
      : (existing?.terminal_status ?? null);
    const resolvedUsability = existing?.usability_status && existing.usability_status !== 'unknown'
      ? existing.usability_status
      : (isStandaloneSession && factStatus === 'failed' ? 'failed' : (existing?.usability_status || 'unknown'));
    const tags = [...new Set([
      ...(existing?.capability_tags || []),
      ...(engineId && engineId !== 'unknown' ? [engineId] : []),
    ])].slice(0, 20);
    const saved = cognition.store.save(workCaseRecords, {
      id: caseId,
      goal_id: goalId,
      goal_revision: existing?.goal_revision ?? session.goal_revision ?? 1,
      room_id: existing?.room_id || session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null),
      visibility: existing?.visibility || 'domain_private',
      source_kind: existing?.source_kind || session.source_kind || 'user',
      owner_bot_id: existing?.owner_bot_id || session.owner?.id || session.bot_id || null,
      intent: existing?.intent || (session.access === 'read' ? 'inquiry' : 'execute'),
      title: existing?.title || cleanShort(session.work_summary || `Session ${session.id.slice(0, 8)}`, 140),
      origin_message_id: origResolved.goalOriginMessageId || originMessageId,
      goal_origin_message_id: origResolved.goalOriginMessageId || existing?.goal_origin_message_id || null,
      trigger_message_id: origResolved.triggerMessageId || session.trigger_message_id || existing?.trigger_message_id || null,
      original_request_gap: origResolved.gap,
      ...(origSnap ? { original_request_snapshot: origSnap } : {}),
      session_ids: sessionIds,
      turns: orderedTurns,
      first_pass_status: existing?.first_pass_status || orderedTurns[0]?.status || null,
      failed_turn_count: failedTurnCount,
      repair_turn_count: repairTurnCount,
      repair_count: Math.max(existing?.repair_count || 0, reworkCount, Array.isArray(existing?.rejected_versions) ? existing.rejected_versions.length : 0),
      ...(resolvedTerminal ? { terminal_status: resolvedTerminal } : {}),
      usability_status: resolvedUsability,
      capability_tags: tags,
      ...(resolvedTerminal ? { archived_at: existing?.archived_at || nowIso } : {}),
      revision: (existing?.revision || 0) + 1,
      updated_at: nowIso,
      created_at: existing?.created_at || session.created_at || nowIso,
    });
    cognition._indexWorkCase(saved);
    return saved;
  });
}

export function recordWorkCaseFeedback(cognition, goalOrCaseId, {
  aspect = 'quality', // topic | scope | quality | style | timing
  polarity = 'unknown', // positive | negative | correction | unknown
  summary = '',
  source_kind = 'user_message',
  source_id = null,
  usability_status = null,
  verified_scope = null,
  artifact_version = null,
  result_id = null,
  result_revision = null,
  chosen_direction = null,
  rejection_reason = null,
  follow_up_change = null,
  user_message_id = null,
  observed_at = new Date().toISOString(),
} = {}) {
  const wc = cognition.getWorkCase(goalOrCaseId);
  if (!wc) return null;
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const current = cognition.store.get(workCaseRecords, wc.id);
    if (!current) return null;
    const list = Array.isArray(current.user_feedback) ? [...current.user_feedback] : [];
    const cleanAspect = ['topic', 'scope', 'quality', 'style', 'timing', 'direction'].includes(aspect) ? aspect : 'quality';
    const cleanPolarity = ['positive', 'negative', 'correction', 'unknown'].includes(polarity) ? polarity : 'unknown';
    const existingIdx = source_id
      ? list.findIndex(f => f.source_kind === source_kind && f.source_id === source_id && f.aspect === cleanAspect)
      : -1;
    let entry;
    if (existingIdx >= 0) {
      // #21: Merge newly supplied version/result metadata instead of dropping follow-up enrichment from the same source!
      const prev = list[existingIdx];
      const merged = {
        ...prev,
        ...(user_message_id && !prev.user_message_id ? { user_message_id } : {}),
        ...(artifact_version && !prev.artifact_version ? { artifact_version: cleanShort(String(artifact_version), 64) } : {}),
        ...(result_id && !prev.result_id ? { result_id: cleanShort(String(result_id), 120) } : {}),
        ...(Number.isSafeInteger(Number(result_revision)) && !prev.result_revision ? { result_revision: Number(result_revision) } : {}),
        ...(chosen_direction && !prev.chosen_direction ? { chosen_direction: cleanShort(chosen_direction, 260) } : {}),
        ...(rejection_reason && !prev.rejection_reason ? { rejection_reason: cleanShort(rejection_reason, 300) } : {}),
        ...(follow_up_change && !prev.follow_up_change ? { follow_up_change: cleanShort(follow_up_change, 260) } : {}),
      };
      if (JSON.stringify(merged) === JSON.stringify(prev)) return current;
      list[existingIdx] = merged;
      entry = merged;
    } else {
      entry = {
        id: `fb_${randomUUID().slice(0, 8)}`,
        aspect: cleanAspect,
        polarity: cleanPolarity,
        summary: cleanShort(summary || rejection_reason || '', 300),
        source_kind,
        source_id: source_id || null,
        ...(user_message_id ? { user_message_id } : {}),
        ...(artifact_version ? { artifact_version: cleanShort(String(artifact_version), 64) } : {}),
        ...(result_id ? { result_id: cleanShort(String(result_id), 120) } : {}),
        ...(Number.isSafeInteger(Number(result_revision)) ? { result_revision: Number(result_revision) } : {}),
        ...(chosen_direction ? { chosen_direction: cleanShort(chosen_direction, 260) } : {}),
        ...(rejection_reason ? { rejection_reason: cleanShort(rejection_reason, 300) } : {}),
        ...(follow_up_change ? { follow_up_change: cleanShort(follow_up_change, 260) } : {}),
        observed_at,
        learned_at: nowIso,
      };
      list.push(entry);
    }

    // Preserve rejected artifact versions explicitly so future similar tasks recall what failed and why (P1.4)
    const rejectedVersions = Array.isArray(current.rejected_versions) ? [...current.rejected_versions] : [];
    let addedRejection = false;
    if (cleanPolarity === 'negative' || usability_status === 'rejected' || usability_status === 'needs_rework' || rejection_reason) {
      const existingRvIdx = rejectedVersions.findIndex(rv =>
        rv.feedback_id === entry.id
        || (entry.user_message_id && rv.user_message_id && rv.user_message_id === entry.user_message_id),
      );
      if (existingRvIdx >= 0) {
        const prevRv = rejectedVersions[existingRvIdx];
        rejectedVersions[existingRvIdx] = {
          ...prevRv,
          ...(entry.result_id && !prevRv.result_id ? { result_id: entry.result_id } : {}),
          ...(entry.artifact_version && !prevRv.artifact_version ? { artifact_version: entry.artifact_version } : {}),
        };
      } else {
        addedRejection = true;
        rejectedVersions.push({
          feedback_id: entry.id,
          artifact_version: entry.artifact_version || (entry.result_revision ? `v${entry.result_revision}` : `g${current.goal_revision || 1}`),
          ...(entry.result_id ? { result_id: entry.result_id } : {}),
          ...(entry.user_message_id ? { user_message_id: entry.user_message_id } : {}),
          ...(entry.chosen_direction ? { chosen_direction: entry.chosen_direction } : {}),
          rejection_reason: entry.rejection_reason || entry.summary,
          ...(entry.follow_up_change ? { follow_up_change: entry.follow_up_change } : {}),
          observed_at,
        });
      }
    }
    const nextRepairCount = addedRejection
      ? Math.max((current.repair_count || 0) + 1, rejectedVersions.length)
      : Math.max(current.repair_count || 0, rejectedVersions.length);

    // Only record usability_status='adopted' when backed by explicit positive user evidence (P1.4)
    let nextUsability = usability_status;
    if (nextUsability === 'adopted' && !(cleanPolarity === 'positive' && (source_kind === 'user_message' || source_kind === 'user_action'))) {
      nextUsability = current.usability_status || 'delivered';
    }
    const saved = cognition.store.save(workCaseRecords, {
      id: current.id,
      user_feedback: list.slice(-40),
      ...(rejectedVersions.length ? { rejected_versions: rejectedVersions.slice(-20) } : {}),
      ...(nextRepairCount > (current.repair_count || 0) ? { repair_count: nextRepairCount } : {}),
      ...(nextUsability ? { usability_status: nextUsability } : {}),
      ...(verified_scope ? { verified_scope: cleanShort(verified_scope, 400) } : {}),
      revision: (current.revision || 0) + 1,
      updated_at: nowIso,
    });
    cognition._indexWorkCase(saved);
    return saved;
  });
}
