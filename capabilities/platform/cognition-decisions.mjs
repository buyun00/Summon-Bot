import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { claimRecords, openQuestionRecords, decisionRecords, INDEPENDENT_EVIDENCE_KINDS, redactText, cleanShort, normalizeIndependentEvidence, mergeEvidenceLists } from './cognition-evidence.mjs';

export function upsertOpenQuestion(cognition, input = {}) {
  const decisionImpact = cleanShort(input.decision_impact || '');
  const unresolvedReason = cleanShort(input.unresolved_reason || '');
  if (!decisionImpact) reject('invalid_question', 'decision_impact is required');
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const existing = input.id
      ? cognition.store.get(openQuestionRecords, input.id)
      : cognition.store.list(openQuestionRecords).find(q =>
          ['open', 'waiting'].includes(q.status)
          && (q.room_id || null) === (input.room_id || null)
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
      last_decision_id: input.last_decision_id ?? existing?.last_decision_id ?? null,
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

// ==================== 5. Proposals, Objections & Execution Entry Boundary (P4) ====================

const IMPACT_SCOPES = new Set(['local_sample', 'broad_engineering', 'architecture', 'scope_expansion']);
const BROAD_IMPACT_SCOPES = new Set(['broad_engineering', 'architecture', 'scope_expansion']);
const PROPOSAL_FEEDBACK_SOURCES = new Set(['peer_bot', 'sample_evidence', 'user_decision', 'tool_result']);

export function recordProposalDecision(cognition, input = {}) {
  const nowIso = new Date().toISOString();
  const choice = cleanShort(input.ai_introduced_choice || input.chosen_option || input.summary || '', 360);
  if (!choice) reject('invalid_proposal', 'ai_introduced_choice is required to record a proposal decision');
  const impactScope = IMPACT_SCOPES.has(input.impact_scope) ? input.impact_scope : 'broad_engineering';
  const rawOrigin = input.original_user_request && typeof input.original_user_request === 'object'
    ? input.original_user_request
    : (typeof input.original_user_request === 'string' && input.original_user_request.trim()
      ? { excerpt: input.original_user_request.trim() }
      : {});
  const originalUserRequest = {
    origin_message_id: rawOrigin.origin_message_id || input.origin_message_id || null,
    excerpt: redactText(rawOrigin.excerpt || '', 500),
    authorization_scope: ['discuss_only', 'partial_sample', 'full_execute'].includes(rawOrigin.authorization_scope)
      ? rawOrigin.authorization_scope
      : (input.authorization_scope && ['discuss_only', 'partial_sample', 'full_execute'].includes(input.authorization_scope)
        ? input.authorization_scope
        : 'partial_sample'),
  };
  const affectedOperations = Array.isArray(input.affected_operations)
    ? input.affected_operations.map(op => cleanShort(String(op || ''))).filter(Boolean)
    : [];
  const alternatives = Array.isArray(input.alternatives)
    ? input.alternatives.map(alt => (typeof alt === 'string'
      ? { summary: cleanShort(alt), by_bot_id: input.proposed_by_bot_id || null }
      : {
          summary: cleanShort(alt?.summary || ''),
          by_bot_id: alt?.by_bot_id || null,
          message_id: alt?.message_id || null,
        })).filter(a => a.summary)
    : [];

  let openQuestionId = input.question_id || null;
  if (!openQuestionId && (BROAD_IMPACT_SCOPES.has(impactScope) || input.unresolved_reason)) {
    try {
      const oq = upsertOpenQuestion(cognition, {
        decision_impact: cleanShort(input.decision_impact || choice, 260),
        unresolved_reason: cleanShort(input.unresolved_reason || `等待独立同伴反例、小样证据或用户取舍：${choice}`, 300),
        room_id: input.room_id || null,
        visibility: input.visibility || 'domain_private',
        status: 'open',
      });
      openQuestionId = oq?.id || null;
    } catch {}
  }

  const rec = cognition.store.save(decisionRecords, {
    id: input.id || `prop_${randomUUID().slice(0, 12)}`,
    decision_type: 'proposal',
    shadow: false,
    actor: input.actor || (input.proposed_by_bot_id ? { kind: 'bot', id: input.proposed_by_bot_id } : { kind: 'platform', id: 'platform' }),
    room_id: input.room_id || null,
    goal_id: input.goal_id || null,
    goal_revision: Number.isSafeInteger(Number(input.goal_revision)) ? Number(input.goal_revision) : 1,
    stop_epoch: Number.isSafeInteger(Number(input.stop_epoch)) ? Number(input.stop_epoch) : 0,
    question_id: openQuestionId,
    chosen_option: cleanShort(choice, 160),
    ai_introduced_choice: choice,
    prior_choices: [],
    original_user_request: originalUserRequest,
    impact_scope: impactScope,
    affected_operations: affectedOperations,
    alternatives,
    public_message_id: input.public_message_id || null,
    proposed_by_bot_id: input.proposed_by_bot_id || (input.actor?.kind === 'bot' ? input.actor.id : null),
    proposed_turn_id: input.proposed_turn_id || null,
    proposal_status: 'pending_review',
    objections: [],
    independent_feedback: [],
    rationale: redactText(input.rationale || '', 800),
    evidence_refs: normalizeIndependentEvidence(input.evidence_refs || [], nowIso),
    outcomes: [],
    created_at: nowIso,
    updated_at: nowIso,
  });
  cognition.emit('cognition', { action: 'proposal_recorded', id: rec.id, room_id: rec.room_id, goal_id: rec.goal_id });
  return rec;
}

export function addDecisionObjection(cognition, decisionIdOrInput, maybeInput = {}) {
  const isObj = decisionIdOrInput && typeof decisionIdOrInput === 'object';
  const decisionId = isObj ? (decisionIdOrInput.decision_id || decisionIdOrInput.id || null) : decisionIdOrInput;
  const input = isObj ? decisionIdOrInput : maybeInput;
  const impact = cleanShort(input.impact || input.summary || input.reason || '', 360);
  if (!impact) reject('invalid_objection', 'Objection impact/reason is required');
  const alternative = cleanShort(input.alternative || '', 360);
  const botId = input.bot_id || (input.actor?.kind === 'bot' ? input.actor.id : null);
  const nowIso = new Date().toISOString();

  return cognition.store.transaction(() => {
    let current = decisionId ? cognition.store.get(decisionRecords, decisionId) : null;
    if (decisionId) {
      // Explicit decisionId MUST exist, be a proposal, and belong to caller's room (prevent cross-room mutation or silent re-creation!)
      if (!current || current.decision_type !== 'proposal') {
        reject('decision_not_found', `Proposal decision not found: ${decisionId}`, 404);
      }
      if (input.room_id && current.room_id && current.room_id !== input.room_id) {
        reject('decision_forbidden', 'Cannot object to a decision belonging to another Room', 403);
      }
    } else if (input.room_id) {
      // Allow any specialist to attach a newly discovered objection directly onto an in-flight room/goal
      // even when the original assumption slipped past the entry boundary without a pre-existing proposal!
      current = cognition.store.save(decisionRecords, {
        id: `prop_${randomUUID().slice(0, 12)}`,
        decision_type: 'proposal',
        shadow: false,
        actor: input.actor || (botId ? { kind: 'bot', id: botId } : { kind: 'platform', id: 'platform' }),
        room_id: input.room_id,
        goal_id: input.goal_id || null,
        goal_revision: Number.isSafeInteger(Number(input.goal_revision)) ? Number(input.goal_revision) : 1,
        stop_epoch: Number.isSafeInteger(Number(input.stop_epoch)) ? Number(input.stop_epoch) : 0,
        question_id: null,
        chosen_option: cleanShort(input.ai_introduced_choice || impact, 160),
        ai_introduced_choice: cleanShort(input.ai_introduced_choice || impact, 360),
        prior_choices: [],
        original_user_request: {
          origin_message_id: input.origin_message_id || null,
          excerpt: '',
          authorization_scope: 'partial_sample',
        },
        impact_scope: IMPACT_SCOPES.has(input.impact_scope) ? input.impact_scope : 'broad_engineering',
        affected_operations: Array.isArray(input.affected_operations) ? input.affected_operations : [],
        alternatives: [],
        public_message_id: input.message_id || null,
        proposed_by_bot_id: null,
        proposed_turn_id: null,
        proposal_status: 'contested',
        objections: [],
        independent_feedback: [],
        rationale: '',
        evidence_refs: [],
        outcomes: [],
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
    if (!current) reject('decision_not_found', `Decision not found: ${decisionId}`, 404);

    const objections = Array.isArray(current.objections) ? [...current.objections] : [];
    const objEntry = {
      id: `obj_${randomUUID().slice(0, 8)}`,
      bot_id: botId,
      actor_kind: input.actor?.kind || (botId ? 'bot' : 'user'),
      message_id: input.message_id || null,
      turn_id: input.turn_id || null,
      impact,
      ...(alternative ? { alternative } : {}),
      resolved: false,
      created_at: nowIso,
    };
    objections.push(objEntry);

    const alternatives = Array.isArray(current.alternatives) ? [...current.alternatives] : [];
    if (alternative) {
      alternatives.push({ by_bot_id: botId, summary: alternative, message_id: input.message_id || null });
    }

    let openQuestionId = current.question_id || null;
    try {
      const oq = upsertOpenQuestion(cognition, {
        ...(openQuestionId ? { id: openQuestionId } : {}),
        decision_impact: cleanShort(current.ai_introduced_choice || current.chosen_option || impact, 260),
        unresolved_reason: cleanShort(`存在独立异议：${impact}${alternative ? `；替代方案：${alternative}` : ''}`, 300),
        room_id: current.room_id || input.room_id || null,
        status: 'open',
        explicit_correction: true,
        bump_evidence: Boolean(openQuestionId),
      });
      openQuestionId = oq?.id || openQuestionId;
    } catch {}

    const nextStatus = current.proposal_status === 'rejected' ? 'rejected' : 'contested';
    const saved = cognition.store.save(decisionRecords, {
      id: current.id,
      question_id: openQuestionId,
      proposal_status: nextStatus,
      ...(objEntry.actor_kind === 'user' ? { user_approved_execution: false } : {}),
      objections,
      alternatives,
      updated_at: nowIso,
    });
    cognition.emit('cognition', { action: 'proposal_objected', id: saved.id, room_id: saved.room_id, goal_id: saved.goal_id });
    return saved;
  });
}

export function addDecisionFeedback(cognition, decisionId, {
  source_kind = 'peer_bot',
  actor_kind = 'bot',
  actor_id = null,
  room_id = null,
  message_id = null,
  turn_id = null,
  verdict = 'note', // approve | revise | reject | object | note
  summary = '',
  revised_choice = null,
  artifact_version = null,
  authorization_scope = null, // optional: partial_sample | full_execute on user_decision
  verified_user_message = null,
  verified_evidence_ref = null,
} = {}) {
  if (!decisionId) reject('invalid_arguments', 'decision_id is required');
  if (!PROPOSAL_FEEDBACK_SOURCES.has(source_kind)) {
    reject('invalid_feedback_source', `Unsupported feedback source_kind: ${source_kind}`, 400);
  }
  const cleanVerdict = ['approve', 'revise', 'reject', 'object', 'note'].includes(verdict) ? verdict : 'note';
  const nowIso = new Date().toISOString();

  return cognition.store.transaction(() => {
    const current = cognition.store.get(decisionRecords, decisionId);
    if (!current || current.decision_type !== 'proposal') {
      reject('decision_not_found', `Proposal decision not found: ${decisionId}`, 404);
    }
    if (room_id && current.room_id && current.room_id !== room_id) {
      reject('decision_forbidden', 'Cannot record feedback on a decision belonging to another Room', 403);
    }

    // Enforce real independent evidence provenance (#01)
    if (source_kind === 'user_decision' && actor_kind !== 'user') {
      if (!verified_user_message || verified_user_message.sender_id !== 'user') {
        reject('unverified_user_decision', 'Bot 代录 user_decision 必须附带本群真实用户消息的 message_id，不能自行把判断登记为用户同意。', 403);
      }
      if (current.room_id && verified_user_message.room_id && verified_user_message.room_id !== current.room_id) {
        reject('unverified_user_decision', '提供的用户消息不属于该提议所在的群聊。', 403);
      }
      const propMs = Date.parse(current.created_at || '');
      const msgMs = Date.parse(verified_user_message.created_at || '');
      if (Number.isFinite(propMs) && Number.isFinite(msgMs) && msgMs < propMs - 5000) {
        reject('pre_proposal_user_message', '用于确认/否决提议的用户消息必须发生在提议提出之后。', 409);
      }
    }

    if ((source_kind === 'sample_evidence' || source_kind === 'tool_result') && actor_kind !== 'user') {
      if (turn_id && current.proposed_turn_id && turn_id === current.proposed_turn_id && !verified_evidence_ref) {
        reject('unverified_sample_evidence', '与提议同一轮且无已落盘样本会话/产物回执时，不能自证 sample_evidence / tool_result 放行。', 409);
      }
      if ((cleanVerdict === 'approve' || cleanVerdict === 'revise') && !verified_evidence_ref) {
        reject('unverified_sample_evidence', '以 sample_evidence / tool_result 批准或修订提议，必须关联本群在提议之后真实产出的会话、调用或交付版本记录。', 409);
      }
    }

    // Enforce independence for peer_bot: proposer's own turn/message or same author bot cannot rubber-stamp a pending/contested proposal!
    if (source_kind === 'peer_bot') {
      if (actor_id && current.proposed_by_bot_id && actor_id === current.proposed_by_bot_id) {
        reject('non_independent_feedback', '提案作者不能为自己的提议提交 peer_bot 独立反馈；需等待同伴意见、小样结果或用户明确取舍。', 409);
      }
      if (turn_id && current.proposed_turn_id && turn_id === current.proposed_turn_id) {
        reject('non_independent_feedback', '与提议同一轮次内产生的操作不能充当独立反馈。', 409);
      }
      if (message_id && current.public_message_id && message_id === current.public_message_id) {
        reject('non_independent_feedback', '提议原文自身不能充当独立反馈。', 409);
      }
    }

    if (cleanVerdict === 'revise' && (!revised_choice || !String(revised_choice).trim())) {
      reject('invalid_arguments', 'verdict:"revise" requires a non-empty revised_choice');
    }

    const feedbackList = Array.isArray(current.independent_feedback) ? [...current.independent_feedback] : [];
    const entry = {
      id: `fb_${randomUUID().slice(0, 8)}`,
      source_kind,
      actor_id: actor_id || null,
      message_id: verified_user_message?.id || message_id || null,
      turn_id: turn_id || null,
      verdict: cleanVerdict,
      summary: cleanShort(summary || '', 360),
      ...(artifact_version ? { artifact_version: cleanShort(String(artifact_version), 64) } : {}),
      ...(verified_evidence_ref ? { evidence_ref: verified_evidence_ref } : {}),
      created_at: nowIso,
    };
    feedbackList.push(entry);

    let nextStatus = current.proposal_status || 'pending_review';
    let nextChoice = current.ai_introduced_choice || current.chosen_option;
    const priorChoices = Array.isArray(current.prior_choices) ? [...current.prior_choices] : [];
    const objections = Array.isArray(current.objections) ? [...current.objections] : [];
    let userApprovedExecution = Boolean(current.user_approved_execution);
    let nextOriginalUserReq = current.original_user_request ? { ...current.original_user_request } : null;
    const requestedAuthScope = ['discuss_only', 'partial_sample', 'full_execute'].includes(authorization_scope)
      ? authorization_scope
      : null;

    const isUserRejected = current.proposal_status === 'rejected';
    if (cleanVerdict === 'reject') {
      if (source_kind === 'user_decision') {
        nextStatus = 'rejected';
        userApprovedExecution = false;
      } else if (!isUserRejected) {
        nextStatus = 'contested';
      }
    } else if (cleanVerdict === 'object') {
      if (!isUserRejected || source_kind === 'user_decision') {
        nextStatus = isUserRejected ? 'rejected' : 'contested';
      }
      if (source_kind === 'user_decision') userApprovedExecution = false;
      objections.push({
        id: `obj_${randomUUID().slice(0, 8)}`,
        bot_id: source_kind === 'peer_bot' ? actor_id : null,
        actor_kind: source_kind === 'user_decision' ? 'user' : 'bot',
        message_id: verified_user_message?.id || message_id || null,
        turn_id: turn_id || null,
        impact: cleanShort(summary || '提出异议', 360),
        resolved: false,
        created_at: nowIso,
      });
    } else if (cleanVerdict === 'revise') {
      if (source_kind === 'user_decision' || !isUserRejected) {
        priorChoices.push({ choice: nextChoice, replaced_at: nowIso, by: actor_id || source_kind });
        nextChoice = cleanShort(revised_choice);
      }
      if (source_kind === 'user_decision') {
        for (const o of objections) o.resolved = true;
        if (requestedAuthScope === 'discuss_only') {
          nextStatus = 'revised';
          userApprovedExecution = false;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'discuss_only' };
        } else if (requestedAuthScope === 'partial_sample') {
          nextStatus = 'revised';
          userApprovedExecution = false;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'partial_sample' };
        } else if (requestedAuthScope === 'full_execute') {
          nextStatus = 'approved';
          userApprovedExecution = true;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'full_execute' };
        } else {
          // Omitted optional authorization_scope MUST strictly preserve the existing authorization scope without silent escalation!
          const existingScope = nextOriginalUserReq?.authorization_scope || 'partial_sample';
          nextStatus = existingScope === 'full_execute' || userApprovedExecution ? 'approved' : 'revised';
        }
      } else if (!isUserRejected && current.original_user_request?.authorization_scope !== 'discuss_only' && !objections.some(o => !o.resolved && o.actor_kind === 'user')) {
        // Peer or sample-backed revision still needs clean state: resolves bot-only objections if backed by sample evidence, otherwise enters revised (non-broad-escalating) or stays contested if unresolved objections exist
        if (source_kind === 'sample_evidence' || source_kind === 'tool_result') {
          for (const o of objections) {
            if (o.actor_kind !== 'user') o.resolved = true;
          }
          nextStatus = 'revised';
        } else {
          nextStatus = objections.some(o => !o.resolved) ? 'contested' : 'revised';
        }
      }
    } else if (cleanVerdict === 'approve') {
      if (source_kind === 'user_decision') {
        nextStatus = 'approved';
        for (const o of objections) o.resolved = true;
        if (requestedAuthScope === 'discuss_only') {
          userApprovedExecution = false;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'discuss_only' };
        } else if (requestedAuthScope === 'partial_sample') {
          userApprovedExecution = false;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'partial_sample' };
        } else if (requestedAuthScope === 'full_execute') {
          userApprovedExecution = true;
          nextOriginalUserReq = { ...(nextOriginalUserReq || {}), authorization_scope: 'full_execute' };
        } else if (nextOriginalUserReq?.authorization_scope === 'full_execute') {
          userApprovedExecution = true;
        }
      } else if (source_kind === 'sample_evidence' || source_kind === 'tool_result') {
        const hasUnresolvedUserObj = objections.some(o => !o.resolved && o.actor_kind === 'user');
        if (current.proposal_status !== 'rejected' && current.original_user_request?.authorization_scope !== 'discuss_only' && !hasUnresolvedUserObj) {
          nextStatus = 'approved';
          for (const o of objections) {
            if (o.actor_kind !== 'user') o.resolved = true;
          }
        }
      } else if (source_kind === 'peer_bot') {
        // Peer agreement clears pending_review ONLY for already full_execute authorized work (never escalates discuss_only or partial_sample to full engineering!)
        if (nextStatus === 'pending_review' && current.original_user_request?.authorization_scope === 'full_execute') {
          nextStatus = 'approved';
        }
      }
    }
    // Note: cleanVerdict === 'note' preserves current proposal_status — receiving a reply alone does not resolve a dispute!

    const saved = cognition.store.save(decisionRecords, {
      id: current.id,
      chosen_option: cleanShort(nextChoice),
      ai_introduced_choice: nextChoice,
      prior_choices: priorChoices,
      proposal_status: nextStatus,
      user_approved_execution: userApprovedExecution,
      ...(nextOriginalUserReq ? { original_user_request: nextOriginalUserReq } : {}),
      objections,
      independent_feedback: feedbackList,
      updated_at: nowIso,
    });

    if (current.question_id && ['approved', 'revised', 'rejected'].includes(nextStatus)) {
      try {
        const oq = cognition.store.get(openQuestionRecords, current.question_id);
        if (oq && ['open', 'waiting'].includes(oq.status)) {
          cognition.store.save(openQuestionRecords, { id: oq.id, status: 'resolved', updated_at: nowIso });
        }
      } catch {}
    }

    cognition.emit('cognition', { action: 'proposal_feedback', id: saved.id, status: saved.proposal_status });
    return saved;
  });
}

export function reopenDecisionsForGoal(cognition, {
  roomId = null,
  goalId = null,
  reason = '',
  artifactVersion = null,
  userMessageId = null,
  rejectDirection = false,
} = {}) {
  if (!roomId && !goalId) return [];
  const nowIso = new Date().toISOString();
  const cleanReason = cleanShort(reason || '作品或方向被用户否决，需重开受影响选择', 320);
  // #11: When goalId is specified, reopen ONLY proposals bound to that goalId (do not sweep unrelated room-wide proposals).
  const matching = cognition.store.list(decisionRecords).filter(d =>
    d && d.decision_type === 'proposal'
    && (!roomId || d.room_id === roomId)
    && (goalId ? d.goal_id === goalId : true)
    && ['approved', 'revised', 'pending_review'].includes(d.proposal_status),
  );
  const reopened = [];
  cognition.store.transaction(() => {
    for (const dec of matching) {
      const fb = Array.isArray(dec.independent_feedback) ? [...dec.independent_feedback] : [];
      fb.push({
        id: `fb_${randomUUID().slice(0, 8)}`,
        source_kind: 'user_decision',
        actor_id: 'user',
        message_id: userMessageId || null,
        verdict: rejectDirection ? 'reject' : 'object',
        summary: cleanReason,
        ...(artifactVersion ? { artifact_version: cleanShort(String(artifactVersion), 64) } : {}),
        created_at: nowIso,
      });
      const saved = cognition.store.save(decisionRecords, {
        id: dec.id,
        proposal_status: rejectDirection ? 'rejected' : 'contested',
        independent_feedback: fb,
        updated_at: nowIso,
      });
      reopened.push(saved);
      if (dec.question_id) {
        const oq = cognition.store.get(openQuestionRecords, dec.question_id);
        if (oq) {
          cognition.store.save(openQuestionRecords, {
            id: oq.id,
            status: 'open',
            unresolved_reason: cleanReason,
            explicit_correction: true,
            evidence_version: (oq.evidence_version || 1) + 1,
            updated_at: nowIso,
          });
        }
      }
    }
    if (!reopened.length && roomId) {
      upsertOpenQuestion(cognition, {
        decision_impact: cleanShort(`重开方向选择（${artifactVersion || '交付版本'}被否决）`, 260),
        unresolved_reason: cleanReason,
        room_id: roomId,
        status: 'open',
        explicit_correction: true,
        bump_evidence: true,
      });
    }
  });
  return reopened;
}

export function checkExecutionProposalBoundary(cognition, {
  roomId = null,
  goalId = null,
  actor = null,
  access = null,
  isSample = false,
  isInFlightSteer = false,
  experimentId = null,
  turnId = null,
  expectedGoalRevision = null,
  liveGoalRevision = null,
  stopEpoch = null,
  liveStopEpoch = null,
} = {}) {
  // 1. Stop epoch fence (highest priority)
  if (Number.isSafeInteger(stopEpoch) && Number.isSafeInteger(liveStopEpoch) && liveStopEpoch > stopEpoch) {
    return {
      allowed: false,
      code: 'stop_epoch_stale',
      reason: '该群已触发更新的停止指令，旧操作不可继续落地。',
      stop_epoch: stopEpoch,
      live_stop_epoch: liveStopEpoch,
    };
  }
  // 2. Explicit goal_revision check: NEVER silently rewrite stale operation's version to latest!
  if (Number.isSafeInteger(expectedGoalRevision) && Number.isSafeInteger(liveGoalRevision) && expectedGoalRevision < liveGoalRevision) {
    return {
      allowed: false,
      code: 'goal_revision_stale',
      reason: `目标范围已更新至 g${liveGoalRevision}（当前操作依据旧版 g${expectedGoalRevision}），请先核对最新目标原话与变更后再决定是否续接。`,
      expected_goal_revision: expectedGoalRevision,
      live_goal_revision: liveGoalRevision,
    };
  }
  // 3. User direct actions and read-only investigation are always allowed.
  if (!actor || actor.kind === 'user' || access === 'read') {
    return { allowed: true };
  }
  if (!roomId) return { allowed: true };

  // 4. Check room-level / goal-level proposal decisions (checked BEFORE sample exemption for discuss_only & rejected!)
  const proposals = cognition.store.list(decisionRecords).filter(d =>
    d && d.decision_type === 'proposal' && d.room_id === roomId,
  );
  const currentStopEpoch = Number.isSafeInteger(liveStopEpoch) ? liveStopEpoch : null;
  const notices = [];
  for (const p of proposals) {
    // Ignore proposals superseded by a room stop epoch reset
    if (currentStopEpoch !== null && Number.isSafeInteger(p.stop_epoch) && p.stop_epoch < currentStopEpoch) continue;
    // Exact goal matching: when both carry goal_id, only match the same goal; when caller has a specific goalId,
    // ignore proposals bound to a DIFFERENT goalId (and only match room-wide un-scoped proposals when no goalId mismatch).
    if (p.goal_id && goalId && p.goal_id !== goalId) continue;
    if (p.goal_id && !goalId) continue;

    // 4a. Hard user boundary: discuss_only blocks ALL write executions (including sample_scope) until verified user approval
    if (p.original_user_request?.authorization_scope === 'discuss_only' && !p.user_approved_execution) {
      return {
        allowed: false,
        code: 'authorization_discuss_only',
        reason: `用户当前仅授权讨论方案（提议「${p.ai_introduced_choice}」），尚未授权任何写型工程或小样执行；只读调研请传 access:"read"。`,
        proposal_id: p.id,
        proposal_status: p.proposal_status,
        ai_introduced_choice: p.ai_introduced_choice,
        public_message_id: p.public_message_id || null,
      };
    }

    // 4b. Hard user boundary: rejected proposals block continuing broad execution on the same goal_revision unless superseded
    if (p.proposal_status === 'rejected') {
      const movedToNewerGoalRev = Number.isSafeInteger(liveGoalRevision) && Number.isSafeInteger(p.goal_revision) && liveGoalRevision > p.goal_revision;
      if (!movedToNewerGoalRev && !isSample && !experimentId && !isInFlightSteer) {
        return {
          allowed: false,
          code: 'proposal_rejected',
          reason: `方案「${p.ai_introduced_choice}」已被否决，不可沿用该方向继续写型工程；请先调整方案/更新目标范围、用 send_input(kind:"steer") 收缩在途会话，或仅做局部探索小样（sample_scope:true）。`,
          proposal_id: p.id,
          proposal_status: p.proposal_status,
          ai_introduced_choice: p.ai_introduced_choice,
          public_message_id: p.public_message_id || null,
        };
      }
      continue;
    }

    // Bounded local sample / experiment is allowed once discuss_only is cleared
    if (isSample === true || Boolean(experimentId)) continue;

    // Allow owning Bot (or interrupt:true) to steer/brake an ALREADY-RUNNING session in place when contested
    if (isInFlightSteer === true && p.proposal_status === 'contested') continue;

    const isBroad = BROAD_IMPACT_SCOPES.has(p.impact_scope || 'broad_engineering');
    const partialNeedsUserExpansion = p.original_user_request?.authorization_scope === 'partial_sample' && !p.user_approved_execution;
    const unresolvedUserObjections = (p.objections || []).filter(o => !o.resolved && o.actor_kind === 'user');

    // 4c. Hard user boundaries: explicit partial_sample scope limit or unresolved user objection
    if (isBroad && partialNeedsUserExpansion) {
      return {
        allowed: false,
        code: 'authorization_sample_only',
        reason: `方案「${p.ai_introduced_choice}」当前仅获局部小样授权（partial_sample），尚未取得用户扩围至全面工程的放行；请先向用户展示小样结果取得放行（或以 sample_scope:true 继续完善小样）。`,
        proposal_id: p.id,
        proposal_status: p.proposal_status,
        impact_scope: p.impact_scope,
        ai_introduced_choice: p.ai_introduced_choice,
        affected_operations: p.affected_operations || [],
        objections: p.objections || [],
        public_message_id: p.public_message_id || null,
      };
    }
    if (isBroad && unresolvedUserObjections.length > 0) {
      return {
        allowed: false,
        code: 'proposal_contested',
        reason: `关键提议「${p.ai_introduced_choice}」存在未解决的用户异议（${unresolvedUserObjections.length} 条），暂缓扩大到全面工程写入；请先响应用户异议或以 sample_scope:true 做局部验证。`,
        proposal_id: p.id,
        proposal_status: p.proposal_status,
        impact_scope: p.impact_scope,
        ai_introduced_choice: p.ai_introduced_choice,
        affected_operations: p.affected_operations || [],
        objections: unresolvedUserObjections,
        public_message_id: p.public_message_id || null,
      };
    }

    // 4d. Soft notice (NOT hard block!) for AI-internal pending_review / same_turn / bot-only contested proposals when user already authorized execution
    if (isBroad && ['pending_review', 'contested'].includes(p.proposal_status)) {
      const sameTurn = Boolean(turnId && p.proposed_turn_id && turnId === p.proposed_turn_id);
      const isContested = p.proposal_status === 'contested';
      notices.push({
        code: isContested ? 'proposal_peer_objection_notice' : 'proposal_review_pending_notice',
        proposal_id: p.id,
        proposal_status: p.proposal_status,
        impact_scope: p.impact_scope,
        ai_introduced_choice: p.ai_introduced_choice,
        affected_operations: p.affected_operations || [],
        objections: (p.objections || []).filter(o => !o.resolved),
        public_message_id: p.public_message_id || null,
        same_turn: sameTurn,
        message: isContested
          ? `软提醒：提议「${p.ai_introduced_choice}」存在未解决的同伴异议（${(p.objections || []).filter(o => !o.resolved).length} 条）；平台已放行但请评估是否需要先响应异议、收敛范围或做局部小样。`
          : `软提醒：提议「${p.ai_introduced_choice}」尚未收齐独立同伴反馈${sameTurn ? '（与提议在同一轮次内）' : ''}；平台已放行但请自行权衡是否值得先听同伴意见或先做局部小样再大面积推进。`,
      });
    }
  }
  return notices.length ? { allowed: true, notices } : { allowed: true };
}
