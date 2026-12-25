import { randomUUID } from 'node:crypto';
import { workCaseRecords, cleanShort } from './cognition-evidence.mjs';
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

/**
 * Sync lightweight outcome metadata onto an EXISTING execution-facts work_case without copying
 * task definitions (constraints/steps/preferences remain single-sourced in room-tasks).
 */
export function syncTaskOutcomeToWorkCase(cognition, task, {
  terminalStatus = null,
  nowIso = new Date().toISOString(),
} = {}) {
  if (!task?.id) return null;
  const id = cognition.workCaseIdForGoal(task.id);
  const existing = cognition.store.get(workCaseRecords, id);
  if (!existing || existing.deleted) return null;
  const isReopenedActive = !terminalStatus && ['active', 'waiting'].includes(task.status);
  const resolvedTerminal = isReopenedActive
    ? null
    : (terminalStatus || (['completed', 'cancelled', 'failed', 'stopped'].includes(task.status) ? task.status : existing.terminal_status || null));
  const mergedSessionIds = [...new Set([
    ...(existing.session_ids || []),
    ...(Array.isArray(task.session_ids) ? task.session_ids : []),
  ])];
  const saved = cognition.store.save(workCaseRecords, {
    id,
    task_id: task.id,
    goal_id: task.id,
    goal_revision: task.goal_revision ?? existing.goal_revision ?? 1,
    room_id: task.room_id || existing.room_id || null,
    title: cleanShort(task.title || existing.title || 'Untitled Goal', 140),
    intent: task.intent || existing.intent || 'execute',
    owner_bot_id: task.owner_bot_id || existing.owner_bot_id || null,
    session_ids: mergedSessionIds,
    terminal_status: resolvedTerminal,
    archived_at: isReopenedActive ? null : (resolvedTerminal ? (existing.archived_at || nowIso) : (existing.archived_at || null)),
    revision: (existing.revision || 0) + 1,
    updated_at: nowIso,
  });
  cognition._indexWorkCase(saved);
  return saved;
}

function ensureLinkedWorkCaseForFeedback(cognition, goalOrCaseId, nowIso) {
  const existing = cognition.getWorkCase(goalOrCaseId);
  if (existing && !existing.deleted) return existing;
  const rawTaskId = String(goalOrCaseId || '').startsWith('wc_')
    ? String(goalOrCaseId).slice(3)
    : String(goalOrCaseId || '');
  const task = rawTaskId ? cognition.store.get('room-tasks', rawTaskId) : null;
  if (!task) return null;
  const id = cognition.workCaseIdForGoal(task.id);
  const terminalStatus = ['completed', 'cancelled'].includes(task.status) ? task.status : null;
  return cognition.store.save(workCaseRecords, {
    id,
    task_id: task.id,
    goal_id: task.id,
    goal_revision: task.goal_revision ?? 1,
    room_id: task.room_id || null,
    visibility: task.visibility || (cognition.store.get('rooms', task.room_id)?.mode === 'direct' ? 'domain_private' : 'shared_signal'),
    source_kind: task.source_kind || 'user',
    owner_bot_id: task.owner_bot_id || null,
    intent: task.intent || 'execute',
    title: cleanShort(task.title || 'Untitled Goal', 140),
    origin_message_id: task.origin_message_id || task.goal_origin_message_id || null,
    goal_origin_message_id: task.goal_origin_message_id || task.origin_message_id || null,
    trigger_message_id: task.trigger_message_id || null,
    ...(task.original_request_snapshot ? { original_request_snapshot: task.original_request_snapshot } : {}),
    session_ids: Array.isArray(task.session_ids) ? task.session_ids : [],
    turns: [],
    user_feedback: [],
    terminal_status: terminalStatus,
    usability_status: 'unknown',
    capability_tags: [],
    archived_at: terminalStatus ? (task.terminal_at || nowIso) : null,
    revision: 1,
    created_at: task.created_at || nowIso,
    updated_at: nowIso,
  });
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
      ...(session.private_work === true ? { private_work: true, owner_bot_id: session.owner?.id || session.execution_actor?.id || session.bot_id || null } : {}),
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
    const isStandalonePrivate = Boolean(isStandaloneSession && session.private_work === true);
    const saved = cognition.store.save(workCaseRecords, {
      id: caseId,
      ...(session.task_id ? { task_id: session.task_id } : {}),
      goal_id: goalId,
      goal_revision: existing?.goal_revision ?? session.goal_revision ?? 1,
      room_id: existing?.room_id || session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null),
      visibility: (isStandalonePrivate || existing?.private_work === true)
        ? 'domain_private'
        : (existing?.visibility || (cognition.store.get('rooms', existing?.room_id || session.origin_room?.id || '')?.mode === 'direct' ? 'domain_private' : 'shared_signal')),
      ...(isStandalonePrivate || existing?.private_work === true ? { private_work: true } : {}),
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
  polarity = 'unknown', // positive | negative | correction | neutral | unknown
  summary = '',
  source_kind = 'user_message',
  source_id = null,
  actor_id = null,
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
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const current = ensureLinkedWorkCaseForFeedback(cognition, goalOrCaseId, nowIso);
    if (!current) return null;
    const list = Array.isArray(current.user_feedback) ? [...current.user_feedback] : [];
    const cleanAspect = ['topic', 'scope', 'quality', 'style', 'timing', 'direction'].includes(aspect) ? aspect : 'quality';
    const cleanPolarity = ['positive', 'negative', 'correction', 'neutral', 'unknown'].includes(polarity) ? polarity : 'unknown';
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
        ...(actor_id ? { actor_id: cleanShort(String(actor_id), 80) } : {}),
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

    // Strictly separate real user rejections (`rejected_versions`) from bot self-rework (`bot_rework_notes`)
    // so internal bot reviews NEVER poison historical user-rejection preferences!
    const rejectedVersions = Array.isArray(current.rejected_versions) ? [...current.rejected_versions] : [];
    const botReworkNotes = Array.isArray(current.bot_rework_notes) ? [...current.bot_rework_notes] : [];
    let addedRejection = false;
    const isBotSelfRework = source_kind === 'bot_review' && cleanPolarity !== 'negative' && !entry.user_message_id;
    if (isBotSelfRework && (usability_status === 'needs_rework' || rejection_reason || entry.summary)) {
      const existingNoteIdx = botReworkNotes.findIndex(rn => rn.feedback_id === entry.id);
      const reworkRecord = {
        feedback_id: entry.id,
        source_kind,
        actor_id: entry.actor_id || 'bot',
        artifact_version: entry.artifact_version || (entry.result_revision ? `v${entry.result_revision}` : `g${current.goal_revision || 1}`),
        ...(entry.result_id ? { result_id: entry.result_id } : {}),
        reason: entry.rejection_reason || entry.summary,
        observed_at,
      };
      if (existingNoteIdx >= 0) botReworkNotes[existingNoteIdx] = { ...botReworkNotes[existingNoteIdx], ...reworkRecord };
      else botReworkNotes.push(reworkRecord);
    } else if (cleanPolarity === 'negative' || usability_status === 'rejected' || rejection_reason) {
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
          ...(source_kind && !prevRv.source_kind ? { source_kind } : {}),
          ...(entry.actor_id && !prevRv.actor_id ? { actor_id: entry.actor_id } : {}),
        };
      } else {
        addedRejection = true;
        rejectedVersions.push({
          feedback_id: entry.id,
          source_kind,
          ...(entry.actor_id ? { actor_id: entry.actor_id } : {}),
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
      ...(botReworkNotes.length ? { bot_rework_notes: botReworkNotes.slice(-20) } : {}),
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
