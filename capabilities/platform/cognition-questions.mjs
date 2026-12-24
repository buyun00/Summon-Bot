import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { openQuestionRecords, cleanShort, normalizeIndependentEvidence, mergeEvidenceLists } from './cognition-evidence.mjs';

export function upsertOpenQuestion(cognition, input = {}) {
  const decisionImpact = cleanShort(input.decision_impact || '');
  const unresolvedReason = cleanShort(input.unresolved_reason || '');
  if (!decisionImpact) reject('invalid_question', 'decision_impact is required');
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const incomingGoalId = input.goal_id !== undefined ? (input.goal_id || null) : null;
    const existing = input.id
      ? cognition.store.get(openQuestionRecords, input.id)
      : cognition.store.list(openQuestionRecords).find(q =>
          ['open', 'waiting'].includes(q.status)
          && (q.room_id || null) === (input.room_id || null)
          && (q.goal_id || null) === incomingGoalId
          && q.decision_impact.toLowerCase() === decisionImpact.toLowerCase());
    const relatedCases = [...new Set([...(existing?.related_case_ids || []), ...(input.related_case_ids || [])])];
    const counterexamples = [...new Set([...(existing?.counterexample_ids || []), ...(input.counterexample_ids || [])])];
    const tags = [...new Set([...(existing?.capability_tags || []), ...(input.capability_tags || [])])];
    const incomingEvidence = normalizeIndependentEvidence(input.evidence_refs || [], nowIso);
    const mergedEvidence = mergeEvidenceLists(existing?.evidence_refs || [], incomingEvidence);
    const evidenceVersion = (input.bump_evidence === true || mergedEvidence.addedIndependent > 0)
      ? ((existing?.evidence_version || 1) + 1)
      : (input.evidence_version ?? existing?.evidence_version ?? 1);
    const prevSignals = Array.isArray(existing?.pending_reactivation_signals) ? existing.pending_reactivation_signals : [];
    const nextSignals = Array.isArray(input.pending_reactivation_signals)
      ? input.pending_reactivation_signals
      : (input.add_reactivation_signal
        ? (() => {
            const sig = input.add_reactivation_signal;
            const sigKey = `${sig.source_kind || ''}:${sig.source_id || ''}:${sig.version || ''}`;
            if (prevSignals.some(p => `${p.source_kind || ''}:${p.source_id || ''}:${p.version || ''}` === sigKey)) {
              return prevSignals;
            }
            return [...prevSignals, sig];
          })()
        : prevSignals);
    const rec = cognition.store.save(openQuestionRecords, {
      id: existing?.id || `oq_${randomUUID().slice(0, 12)}`,
      decision_impact: decisionImpact,
      unresolved_reason: unresolvedReason || existing?.unresolved_reason || '',
      related_case_ids: relatedCases,
      counterexample_ids: counterexamples,
      capability_tags: tags,
      evidence_refs: mergedEvidence.merged,
      evidence_version: evidenceVersion,
      evidence_version_processed: input.evidence_version_processed ?? existing?.evidence_version_processed ?? 0,
      wait_reason: input.wait_reason !== undefined ? (input.wait_reason ? cleanShort(input.wait_reason) : null) : (existing?.wait_reason ?? null),
      restart_conditions: Array.isArray(input.restart_conditions) ? input.restart_conditions : (existing?.restart_conditions || []),
      reactivation_sources: Array.isArray(input.reactivation_sources) ? input.reactivation_sources : (existing?.reactivation_sources || []),
      pending_reactivation_signals: nextSignals,
      abandon_conditions: Array.isArray(input.abandon_conditions) ? input.abandon_conditions : (existing?.abandon_conditions || []),
      linked_idea_id: input.linked_idea_id ?? existing?.linked_idea_id ?? null,
      linked_tension_id: input.linked_tension_id ?? existing?.linked_tension_id ?? null,
      target_session_id: input.target_session_id ?? existing?.target_session_id ?? null,
      last_decision_id: input.last_decision_id ?? existing?.last_decision_id ?? null,
      room_id: input.room_id ?? existing?.room_id ?? null,
      goal_id: input.goal_id !== undefined ? (input.goal_id || null) : (existing?.goal_id ?? null),
      visibility: input.visibility || existing?.visibility || (cognition.store.get('rooms', input.room_id ?? existing?.room_id ?? '')?.mode === 'direct' ? 'domain_private' : 'shared_signal'),
      ...(input.explicit_private === true || existing?.explicit_private === true ? { explicit_private: true } : {}),
      ...(input.private_to_user === true || existing?.private_to_user === true ? { private_to_user: true } : {}),
      explicit_correction: Boolean(input.explicit_correction || existing?.explicit_correction),
      rework_count: Math.max(existing?.rework_count || 0, Number(input.rework_count) || 0),
      status: input.status || existing?.status || 'open',
      next_check_at: input.next_check_at !== undefined ? input.next_check_at : (existing?.next_check_at || null),
      last_checked_at: input.last_checked_at !== undefined ? input.last_checked_at : (existing?.last_checked_at || null),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    });
    cognition._indexOpenQuestion(rec);
    return rec;
  });
  return saved;
}

export function resolveOpenQuestion(cognition, id, { reason = '', status = 'resolved' } = {}) {
  if (!id) return null;
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const existing = cognition.store.get(openQuestionRecords, id);
    if (!existing) return null;
    if (!['open', 'waiting'].includes(existing.status)) return existing;
    const nextStatus = status === 'abandoned' ? 'abandoned' : 'resolved';
    const rec = cognition.store.save(openQuestionRecords, {
      id: existing.id,
      status: nextStatus,
      evidence_version: (existing.evidence_version || 1) + 1,
      ...(reason ? { resolution_reason: cleanShort(reason, 240) } : {}),
      resolved_at: nowIso,
      updated_at: nowIso,
    });
    cognition._indexOpenQuestion(rec);
    return rec;
  });
}

export function listOpenQuestions(cognition, { status = null, room_id = null } = {}) {
  const allowed = status ? new Set(Array.isArray(status) ? status : [status]) : null;
  return cognition.store.list(openQuestionRecords)
    .filter(q => (!allowed || allowed.has(q.status)) && (!room_id || q.room_id === room_id))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

// ==================== 4. Decisions & Falsifiable Predictions (R17) ====================
