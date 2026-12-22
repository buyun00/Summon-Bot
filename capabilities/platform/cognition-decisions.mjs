import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { claimRecords, decisionRecords, INDEPENDENT_EVIDENCE_KINDS, redactText, cleanShort, normalizeIndependentEvidence, mergeEvidenceLists } from './cognition-evidence.mjs';

export function recordDecision(cognition, input = {}) {
  const nowIso = new Date().toISOString();
  const prediction = input.prediction && typeof input.prediction === 'object' ? {
    applicable_when: cleanShort(input.prediction.applicable_when || ''),
    expected_observable: cleanShort(input.prediction.expected_observable || ''),
    falsifier: cleanShort(input.prediction.falsifier || ''),
    review_at: input.prediction.review_at || null,
    confidence: Number.isFinite(Number(input.prediction.confidence))
      ? Math.max(0.05, Math.min(0.99, Number(input.prediction.confidence)))
      : 0.6,
    claim_id: input.prediction.claim_id || null,
  } : null;

  const rec = cognition.store.save(decisionRecords, {
    id: input.id || `dec_${randomUUID().slice(0, 12)}`,
    decision_type: input.decision_type || 'action', // cognition | discovery | investigation | action | interaction | l4_shadow
    shadow: Boolean(input.shadow || input.decision_type === 'l4_shadow'),
    actor: input.actor || { kind: 'platform', id: 'platform' },
    room_id: input.room_id || null,
    goal_id: input.goal_id || null,
    goal_revision: input.goal_revision ?? null,
    mandate_id: input.mandate_id || null,
    mandate_version: Number.isSafeInteger(Number(input.mandate_version)) ? Number(input.mandate_version) : null,
    question_id: input.question_id || null,
    tension_id: input.tension_id || null,
    parent_decision_id: input.parent_decision_id || null,
    batch_id: input.batch_id || null,
    evidence_version: Number.isSafeInteger(Number(input.evidence_version)) ? Number(input.evidence_version) : null,
    target_version: Number.isSafeInteger(Number(input.target_version)) ? Number(input.target_version) : null,
    allowed_options: Array.isArray(input.allowed_options) ? input.allowed_options : [],
    chosen_option: cleanShort(input.chosen_option || 'wait'),
    chosen_actions: Array.isArray(input.chosen_actions) ? input.chosen_actions : [],
    action_ids: Array.isArray(input.action_ids) ? input.action_ids : [],
    required_authority: input.required_authority ? cleanShort(String(input.required_authority)) : null,
    expected_gain: input.expected_gain ? redactText(String(input.expected_gain)) : null,
    abandon_reason: input.abandon_reason ? redactText(String(input.abandon_reason)) : null,
    stop_reason: input.stop_reason ? cleanShort(input.stop_reason) : null,
    rationale: redactText(input.rationale || ''),
    evidence_refs: normalizeIndependentEvidence(input.evidence_refs || [], nowIso),
    budget_reserved: input.budget_reserved || null,
    actual_cost: input.actual_cost || null,
    prediction, // Immutable after creation!
    behavioral_facts: [], // Pure behavioral observations (e.g. adopt/snooze/dismiss clicks), separated from calibrated outcomes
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
 * Append an objective user/system behavioral fact (e.g. idea adopted/snoozed/dismissed, delivery shown)
 * WITHOUT prematurely mutating prediction calibration or conflating silence/dismissal with failure.
 */
export function recordDecisionBehavioralFact(cognition, decisionId, {
  fact_kind = 'user_action',
  aspect = 'general',
  actor_kind = 'user',
  actor_id = 'user',
  source_kind = 'user_action',
  source_id = null,
  summary = '',
  reason = null,
  observed_at = new Date().toISOString(),
} = {}) {
  if (!decisionId) return null;
  const nowIso = new Date().toISOString();
  return cognition.store.transaction(() => {
    const current = cognition.store.get(decisionRecords, decisionId);
    if (!current) return null;
    const facts = Array.isArray(current.behavioral_facts) ? [...current.behavioral_facts] : [];
    if (source_id && facts.some(f => f.fact_kind === fact_kind && f.source_id === source_id)) {
      return current;
    }
    facts.push({
      id: `bf_${randomUUID().slice(0, 8)}`,
      fact_kind: cleanShort(String(fact_kind || 'user_action')),
      aspect: cleanShort(String(aspect || 'general')),
      actor_kind: cleanShort(String(actor_kind || 'user')),
      actor_id: actor_id ? cleanShort(String(actor_id)) : null,
      source_kind: cleanShort(String(source_kind || 'user_action')),
      source_id: source_id || null,
      summary: redactText(String(summary || '')),
      ...(reason ? { reason: redactText(String(reason)) } : {}),
      observed_at,
      recorded_at: nowIso,
    });
    return cognition.store.save(decisionRecords, {
      id: current.id,
      behavioral_facts: facts,
      updated_at: nowIso,
    });
  });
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
      outcomes,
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

export function listDecisions(cognition, { room_id = null, decision_type = null, goal_id = null, limit = null } = {}) {
  const sorted = cognition.store.list(decisionRecords)
    .filter(d => (!room_id || d.room_id === room_id)
      && (!decision_type || d.decision_type === decision_type)
      && (!goal_id || d.goal_id === goal_id))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return Number.isFinite(limit) && limit > 0 ? sorted.slice(0, limit) : sorted;
}

export function hasCompletedShadow(cognition, problemId, evidenceVersion = 1) {
  if (!problemId) return false;
  const ev = Number.isSafeInteger(Number(evidenceVersion)) ? Number(evidenceVersion) : 1;
  return cognition.store.list(decisionRecords).some(d =>
    (d.shadow === true || d.decision_type === 'l4_shadow')
    && (d.question_id === problemId || d.tension_id === problemId || d.batch_id === problemId)
    && (d.evidence_version ?? 1) >= ev
    && d.stop_reason !== 'reflection_model_unavailable'
  );
}

export { upsertOpenQuestion, resolveOpenQuestion, listOpenQuestions } from './cognition-questions.mjs';
export { recordProposalDecision, addDecisionObjection, addDecisionFeedback, reopenDecisionsForGoal, checkExecutionProposalBoundary } from './cognition-proposals.mjs';
