import { randomUUID } from 'node:crypto';
import { workCaseRecords, redactText, cleanShort } from './cognition-evidence.mjs';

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

function originalRequest(task, existing, originMessage, nowIso) {
  return existing?.original_request_snapshot || (originMessage ? {
    message_id: originMessage.id,
    sender_id: originMessage.senderId || 'user',
    text: redactText(originMessage.content || '', 2000),
    attachments: Array.isArray(originMessage.attachments)
      ? originMessage.attachments.map(a => ({ id: a.id, name: a.name, mimeType: a.mimeType })).slice(0, 32)
      : [],
    observed_at: originMessage.createdAt || task.created_at || nowIso,
    learned_at: task.created_at || nowIso,
  } : (task.original_request_snapshot || null));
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
  return existingTurns;
}

function saveWorkCase(cognition, task, id, {
  reason, terminalStatus, originMessage, sessions, usabilityStatus, verifiedScope, capabilityTags, nowIso,
}) {
  const existing = cognition.store.get(workCaseRecords, id);
  const origSnap = originalRequest(task, existing, originMessage, nowIso);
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
  const resolvedTerminal = terminalStatus
    || (['completed', 'cancelled', 'failed', 'stopped'].includes(task.status) ? task.status : existing?.terminal_status || null);
  const reworkCount = existingTurns.filter(t => t.status === 'failed' || t.is_repair === true).length;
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
    origin_message_id: task.origin_message_id || existing?.origin_message_id || null,
    title: cleanShort(task.title || existing?.title || 'Untitled Goal', 140),
    intent: task.intent || existing?.intent || 'execute',
    done_criteria: redactText(task.done_criteria || existing?.done_criteria || '', 600),
    owner_bot_id: task.owner_bot_id || existing?.owner_bot_id || null,
    original_request_snapshot: origSnap,
    active_constraints: activeConstraints,
    constraint_changes: constraintChanges,
    steps_snapshot: Array.isArray(task.steps) ? task.steps.map(s => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })) : (existing?.steps_snapshot || []),
    session_ids: mergedSessionIds,
    turns: existingTurns.slice(-60),
    first_pass_status: existing?.first_pass_status || firstPassTurn?.status || null,
    repair_count: Math.max(existing?.repair_count || 0, reworkCount),
    terminal_status: resolvedTerminal,
    usability_status: usabilityStatus || existing?.usability_status || 'unknown',
    verified_scope: verifiedScope ? cleanShort(verifiedScope, 400) : (existing?.verified_scope || null),
    user_feedback: existing?.user_feedback || [],
    capability_tags: tags,
    archive_reason: reason,
    archive_pending: false,
    archived_at: resolvedTerminal ? (existing?.archived_at || nowIso) : (existing?.archived_at || null),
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
      is_repair: Boolean(facts.is_repair || (idx < 0 && turns.some(t => t.status === 'failed'))),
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

    const sessionIds = [...new Set([...(existing?.session_ids || []), session.id])];
    const reworkCount = turns.filter(t => t.status === 'failed' || t.is_repair).length;
    const originMessageId = existing?.origin_message_id || session.origin_message_id || null;
    const originMessage = !existing?.original_request_snapshot && originMessageId
      ? cognition.store.get('messages', originMessageId)
      : null;
    const origSnap = originalRequest(session, existing, originMessage, nowIso);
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
      origin_message_id: originMessageId,
      ...(origSnap ? { original_request_snapshot: origSnap } : {}),
      session_ids: sessionIds,
      turns: turns.slice(-60),
      first_pass_status: existing?.first_pass_status || turns[0]?.status || null,
      repair_count: Math.max(existing?.repair_count || 0, reworkCount),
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
  observed_at = new Date().toISOString(),
} = {}) {
  const wc = cognition.getWorkCase(goalOrCaseId);
  if (!wc) return null;
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const current = cognition.store.get(workCaseRecords, wc.id);
    if (!current) return null;
    const list = Array.isArray(current.user_feedback) ? [...current.user_feedback] : [];
    if (source_id && list.some(f => f.source_kind === source_kind && f.source_id === source_id && f.aspect === aspect)) {
      return current;
    }
    list.push({
      id: `fb_${randomUUID().slice(0, 8)}`,
      aspect: ['topic', 'scope', 'quality', 'style', 'timing'].includes(aspect) ? aspect : 'quality',
      polarity: ['positive', 'negative', 'correction', 'unknown'].includes(polarity) ? polarity : 'unknown',
      summary: cleanShort(summary, 300),
      source_kind,
      source_id: source_id || null,
      observed_at,
      learned_at: nowIso,
    });
    const saved = cognition.store.save(workCaseRecords, {
      id: current.id,
      user_feedback: list.slice(-40),
      ...(usability_status ? { usability_status } : {}),
      ...(verified_scope ? { verified_scope: cleanShort(verified_scope, 400) } : {}),
      revision: (current.revision || 0) + 1,
      updated_at: nowIso,
    });
    cognition._indexWorkCase(saved);
    return saved;
  });
}
