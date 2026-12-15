import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { claimRecords, openQuestionRecords, decisionRecords, INDEPENDENT_EVIDENCE_KINDS, redactText, cleanShort, normalizeIndependentEvidence, mergeEvidenceLists } from './cognition-evidence.mjs';

export function upsertOpenQuestion(cognition, input = {}) {
  const decisionImpact = cleanShort(input.decision_impact || '', 260);
  const unresolvedReason = cleanShort(input.unresolved_reason || '', 300);
  if (!decisionImpact) reject('invalid_question', 'decision_impact is required');
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const existing = input.id
      ? cognition.store.get(openQuestionRecords, input.id)
      : cognition.store.list(openQuestionRecords).find(q =>
          ['open', 'waiting'].includes(q.status)
          && (q.room_id || null) === (input.room_id || null)
          && q.decision_impact.toLowerCase() === decisionImpact.toLowerCase());
    const relatedCases = [...new Set([...(existing?.related_case_ids || []), ...(input.related_case_ids || [])])].slice(-20);
    const counterexamples = [...new Set([...(existing?.counterexample_ids || []), ...(input.counterexample_ids || [])])].slice(-20);
    const tags = [...new Set([...(existing?.capability_tags || []), ...(input.capability_tags || [])])].slice(0, 16);
    const evidenceVersion = input.bump_evidence === true
      ? ((existing?.evidence_version || 1) + 1)
      : (input.evidence_version ?? existing?.evidence_version ?? 1);
    const rec = cognition.store.save(openQuestionRecords, {
      id: existing?.id || `oq_${randomUUID().slice(0, 12)}`,
      decision_impact: decisionImpact,
      unresolved_reason: unresolvedReason || existing?.unresolved_reason || '',
      related_case_ids: relatedCases,
      counterexample_ids: counterexamples,
      capability_tags: tags,
      evidence_version: evidenceVersion,
      evidence_version_processed: input.evidence_version_processed ?? existing?.evidence_version_processed ?? 0,
      restart_conditions: Array.isArray(input.restart_conditions) ? input.restart_conditions : (existing?.restart_conditions || []),
      abandon_conditions: Array.isArray(input.abandon_conditions) ? input.abandon_conditions : (existing?.abandon_conditions || []),
      linked_idea_id: input.linked_idea_id ?? existing?.linked_idea_id ?? null,
      linked_tension_id: input.linked_tension_id ?? existing?.linked_tension_id ?? null,
      room_id: input.room_id ?? existing?.room_id ?? null,
      visibility: input.visibility || existing?.visibility || 'domain_private',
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

export function listOpenQuestions(cognition, { status = null, room_id = null } = {}) {
  const allowed = status ? new Set(Array.isArray(status) ? status : [status]) : null;
  return cognition.store.list(openQuestionRecords)
    .filter(q => (!allowed || allowed.has(q.status)) && (!room_id || q.room_id === room_id))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

// ==================== 4. Decisions & Falsifiable Predictions (R17) ====================

export function recordDecision(cognition, input = {}) {
  const nowIso = new Date().toISOString();
  const prediction = input.prediction && typeof input.prediction === 'object' ? {
    applicable_when: cleanShort(input.prediction.applicable_when || '', 260),
    expected_observable: cleanShort(input.prediction.expected_observable || '', 300),
    falsifier: cleanShort(input.prediction.falsifier || '', 260),
    review_at: input.prediction.review_at || null,
    confidence: Number.isFinite(Number(input.prediction.confidence))
      ? Math.max(0.05, Math.min(0.99, Number(input.prediction.confidence)))
      : 0.6,
    claim_id: input.prediction.claim_id || null,
  } : null;

  const rec = cognition.store.save(decisionRecords, {
    id: input.id || `dec_${randomUUID().slice(0, 12)}`,
    decision_type: input.decision_type || 'action', // cognition | action | interaction | l4_shadow
    shadow: Boolean(input.shadow || input.decision_type === 'l4_shadow'),
    actor: input.actor || { kind: 'platform', id: 'platform' },
    room_id: input.room_id || null,
    goal_id: input.goal_id || null,
    goal_revision: input.goal_revision ?? null,
    mandate_id: input.mandate_id || null,
    question_id: input.question_id || null,
    tension_id: input.tension_id || null,
    evidence_version: Number.isSafeInteger(Number(input.evidence_version)) ? Number(input.evidence_version) : null,
    allowed_options: Array.isArray(input.allowed_options) ? input.allowed_options.slice(0, 12) : [],
    chosen_option: cleanShort(input.chosen_option || 'wait', 120),
    stop_reason: input.stop_reason ? cleanShort(input.stop_reason, 220) : null,
    rationale: redactText(input.rationale || '', 800),
    evidence_refs: normalizeIndependentEvidence(input.evidence_refs || [], nowIso),
    budget_reserved: input.budget_reserved || null,
    actual_cost: input.actual_cost || null,
    prediction, // Immutable after creation!
    outcomes: [],
    calibrated_confidence: prediction?.confidence ?? null,
    outcome_ref: input.outcome_ref || null,
    created_at: nowIso,
    updated_at: nowIso,
  });
  cognition.emit('cognition', { action: 'decision_recorded', id: rec.id, decision_type: rec.decision_type });
  return rec;
}

/**
 * Append strictly post-decision independent evidence to evaluate a pre-decision prediction.
 * Never mutates the original prediction; lowers claim confidence / narrows scope on consecutive misses.
 */
export function recordDecisionOutcome(cognition, decisionId, {
  verdict = 'unknown', // hit | miss | partial | unknown
  aspect = 'general',
  source_kind = 'user_message',
  source_id = null,
  summary = '',
  observed_at = new Date().toISOString(),
} = {}) {
  if (!decisionId) return null;
  if (!INDEPENDENT_EVIDENCE_KINDS.includes(source_kind)) {
    reject('non_independent_evidence', 'Predictions can only be evaluated by independent post-decision evidence', 400);
  }
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const current = cognition.store.get(decisionRecords, decisionId);
    if (!current) reject('decision_not_found', `Decision not found: ${decisionId}`, 404);
    if (Date.parse(observed_at) < Date.parse(current.created_at)) {
      reject('pre_decision_evidence', 'Outcome evidence must occur after the decision was made', 400);
    }
    const outcomes = Array.isArray(current.outcomes) ? [...current.outcomes] : [];
    if (source_id && outcomes.some(o => o.source_kind === source_kind && o.source_id === source_id)) {
      return current;
    }
    const cleanVerdict = ['hit', 'miss', 'partial', 'unknown'].includes(verdict) ? verdict : 'unknown';
    outcomes.push({
      id: `out_${randomUUID().slice(0, 8)}`,
      verdict: cleanVerdict,
      aspect: cleanShort(aspect, 48),
      source_kind,
      source_id: source_id || null,
      summary: cleanShort(summary, 300),
      observed_at,
      recorded_at: nowIso,
    });

    let calibrated = current.calibrated_confidence ?? current.prediction?.confidence ?? 0.6;
    if (cleanVerdict === 'hit') calibrated = Math.min(0.95, Number((calibrated + 0.08).toFixed(3)));
    else if (cleanVerdict === 'miss') calibrated = Math.max(0.1, Number((calibrated * 0.65).toFixed(3)));
    else if (cleanVerdict === 'partial') calibrated = Math.max(0.15, Number((calibrated * 0.88).toFixed(3)));

    const saved = cognition.store.save(decisionRecords, {
      id: current.id,
      // Never overwrite current.prediction!
      outcomes: outcomes.slice(-20),
      calibrated_confidence: calibrated,
      updated_at: nowIso,
    });

    // Calibrate linked claim on independent miss/hit (R17)
    const linkedClaimId = current.prediction?.claim_id;
    if (linkedClaimId && (cleanVerdict === 'hit' || cleanVerdict === 'miss')) {
      const claim = cognition.store.get(claimRecords, linkedClaimId);
      if (claim && claim.status === 'active') {
        const ev = normalizeIndependentEvidence([{ source_kind, source_id: source_id || saved.id, observed_at, excerpt: summary }], nowIso);
        const pos = cleanVerdict === 'hit' ? mergeEvidenceLists(claim.positive_evidence || [], ev).merged : (claim.positive_evidence || []);
        const neg = cleanVerdict === 'miss' ? mergeEvidenceLists(claim.negative_evidence || [], ev).merged : (claim.negative_evidence || []);
        const misses = cleanVerdict === 'miss' ? ((claim.consecutive_misses || 0) + 1) : 0;
        const nextConf = cleanVerdict === 'miss'
          ? Math.max(0.1, Number(((claim.confidence ?? 0.6) * 0.65).toFixed(3)))
          : Math.min(0.95, Number(((claim.confidence ?? 0.6) + 0.06).toFixed(3)));
        const updatedClaim = cognition.store.save(claimRecords, {
          id: claim.id,
          positive_evidence: pos,
          negative_evidence: neg,
          confidence: nextConf,
          consecutive_misses: misses,
          auto_apply_paused: misses >= 2 ? true : claim.auto_apply_paused,
          ...(misses >= 2 ? { narrowed_reason: cleanShort(summary || 'consecutive_prediction_misses', 220) } : {}),
          revision: (claim.revision || 1) + 1,
          updated_at: nowIso,
        });
        cognition._indexClaim(updatedClaim);
      }
    }
    return saved;
  });
}

export function listDecisions(cognition, { room_id = null, decision_type = null, goal_id = null, limit = 50 } = {}) {
  return cognition.store.list(decisionRecords)
    .filter(d => (!room_id || d.room_id === room_id)
      && (!decision_type || d.decision_type === decision_type)
      && (!goal_id || d.goal_id === goal_id))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, limit);
}

export function hasCompletedShadow(cognition, problemId, evidenceVersion = 1) {
  if (!problemId) return false;
  const ev = Number.isSafeInteger(Number(evidenceVersion)) ? Number(evidenceVersion) : 1;
  return cognition.store.list(decisionRecords).some(d =>
    (d.shadow === true || d.decision_type === 'l4_shadow')
    && (d.question_id === problemId || d.tension_id === problemId)
    && (d.evidence_version ?? 1) >= ev
    && d.stop_reason !== 'reflection_model_unavailable'
  );
}
