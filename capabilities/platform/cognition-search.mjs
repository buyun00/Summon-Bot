import { claimRecords, decayWeight, redactText, workCaseRecords } from './cognition-store.mjs';
import { beforeCutoff } from './cognition-cutoff.mjs';

export function resolveForQuery(resolver, {
  actor = { kind: 'user', id: 'user' },
  roomId = null,
  goalId = null,
  query = '',
  capabilityTags = [],
  asOf = null,
  limit = 12,
  budgetChars = 4000,
  allowCrossRoom = true,
} = {}) {
  const asOfMs = asOf ? Date.parse(asOf) : null;
  const nowMs = asOfMs ?? Date.now();
  const tagSet = new Set((Array.isArray(capabilityTags) ? capabilityTags : []).map(t => String(t || '').toLowerCase()).filter(Boolean));
  const ftsHits = query ? resolver.cognitionStore.searchFts(query, { limit: 40 }) : [];
  const ftsRankByKey = new Map();
  ftsHits.forEach((hit, idx) => {
    ftsRankByKey.set(`${hit.record_kind}:${hit.record_id}`, Math.max(0.15, 1 - idx * 0.03));
  });

  const queryLower = String(query || '').toLowerCase();
  const { scoredClaims, counterexamples } = scoreClaims({ resolver, asOfMs, nowMs, actor, roomId, allowCrossRoom, goalId, ftsRankByKey, queryLower, tagSet });

  const scoredCases = scoreWorkCases({ resolver, asOfMs, actor, roomId, allowCrossRoom, goalId, ftsRankByKey, tagSet });

  scoredClaims.sort((a, b) => b.score - a.score);
  counterexamples.sort((a, b) => b.score - a.score);
  scoredCases.sort((a, b) => b.score - a.score);

  // Reserve dedicated slots for counterexamples so frequent recent claims never crowd them out!
  const counterSlot = Math.min(counterexamples.length, Math.max(2, Math.floor(limit / 3)));
  const claimSlot = Math.max(1, limit - counterSlot);
  const selectedClaims = scoredClaims.slice(0, claimSlot);
  const selectedCounters = counterexamples.slice(0, counterSlot);
  const selectedCases = scoredCases.slice(0, Math.min(5, limit));

  // Enforce character budget cleanly
  let usedChars = 0;
  const fit = list => {
    const kept = [];
    for (const item of list) {
      const len = JSON.stringify(item).length;
      if (usedChars + len > budgetChars && kept.length > 0) break;
      usedChars += len;
      kept.push(item);
    }
    return kept;
  };

  return {
    instructions: resolver.resolveEffectiveInstructions({ actor, roomId, goalId, asOf }),
    claims: fit(selectedClaims),
    counterexamples: fit(selectedCounters),
    related_cases: fit(selectedCases),
    pagination: {
      total_claims: scoredClaims.length,
      total_counterexamples: counterexamples.length,
      total_cases: scoredCases.length,
      has_more: scoredClaims.length > selectedClaims.length || counterexamples.length > selectedCounters.length || scoredCases.length > selectedCases.length,
    },
    as_of: asOf || new Date().toISOString(),
  };
}

function scoreClaims({ resolver, asOfMs, nowMs, actor, roomId, allowCrossRoom, goalId, ftsRankByKey, queryLower, tagSet }) {
  const scoredClaims = [];
  const counterexamples = [];

  for (const c of resolver.cognitionStore.store.list(claimRecords)) {
    if (c.status !== 'active') continue;
    if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) continue;
    if (c.valid_until && Date.parse(c.valid_until) <= nowMs) continue;
    if (!resolver.canAccessClaim(c, { actor, roomId, allowCrossRoom })) continue;

    const sameRoom = roomId && (c.source_room_id === roomId || (c.scope?.kind === 'room' && c.scope.id === roomId));
    const sameGoal = goalId && c.scope?.kind === 'goal' && c.scope.id === goalId;
    const ftsScore = ftsRankByKey.get(`${claimRecords}:${c.id}`) || 0;
    const tagOverlap = (c.capability_tags || []).filter(t => tagSet.has(String(t).toLowerCase())).length;
    const subjHit = queryLower && c.subject && queryLower.includes(c.subject.toLowerCase()) ? 0.6 : 0;

    // I_relevant: must have an explicit link (same goal/room instruction, FTS hit, tag overlap, or subject match)
    const isDirectInstruction = c.claim_type === 'instruction' && (sameGoal || sameRoom || c.scope?.kind === 'global');
    const relevant = isDirectInstruction || ftsScore > 0 || tagOverlap > 0 || subjHit > 0 || (sameRoom && c.claim_type === 'counterexample');
    if (!relevant) continue;

    const reliability = c.claim_type === 'instruction' ? 1.0 : (c.confidence ?? 0.5);
    const decay = c.claim_type === 'instruction' ? 1.0 : decayWeight(c.observed_at || c.learned_at, nowMs, c.half_life_hours || 168);
    const vEvidence = (isDirectInstruction ? 1.5 : 0) + ftsScore * 1.2 + tagOverlap * 0.5 + subjHit + reliability * 0.6 * decay;

    const item = {
      kind: 'claim',
      id: c.id,
      claim_type: c.claim_type,
      subject: c.subject,
      scope: c.scope,
      visibility: c.visibility || (c.source_room_id ? 'domain_private' : 'shared_signal'),
      allowed_reuse: Boolean(c.allowed_reuse || c.visibility === 'shared_signal'),
      proposition: c.proposition,
      confidence: c.confidence,
      auto_apply_paused: Boolean(c.auto_apply_paused),
      sample_bias: c.sample_bias || null,
      evidence_count: (c.positive_evidence || []).length + (c.negative_evidence || []).length,
      evidence_refs: [...(c.positive_evidence || []), ...(c.negative_evidence || [])],
      observed_at: c.observed_at,
      learned_at: c.learned_at,
      score: Number(vEvidence.toFixed(4)),
      why_relevant: [
        ...(isDirectInstruction ? ['active_instruction'] : []),
        ...(ftsScore > 0 ? ['fts_match'] : []),
        ...(tagOverlap > 0 ? ['capability_tag_match'] : []),
        ...(sameRoom ? ['same_room'] : []),
      ],
    };

    if (c.claim_type === 'counterexample' || (c.negative_evidence || []).length > 0) {
      counterexamples.push(item);
    } else {
      scoredClaims.push(item);
    }
  }
  return { scoredClaims, counterexamples };
}

function scoreWorkCases({ resolver, asOfMs, actor, roomId, allowCrossRoom, goalId, ftsRankByKey, tagSet }) {
  const scoredCases = [];
  for (const wc of resolver.cognitionStore.store.list(workCaseRecords)) {
    if (wc.deleted) continue;
    if (!beforeCutoff(wc.created_at, asOfMs)) continue;
    if (!resolver.canAccessWorkCase(wc, { actor, roomId, allowCrossRoom })) continue;
    const sameGoal = goalId && wc.goal_id === goalId;
    const ftsScore = ftsRankByKey.get(`${workCaseRecords}:${wc.id}`) || 0;
    const tagOverlap = (wc.capability_tags || []).filter(t => tagSet.has(String(t).toLowerCase())).length;
    if (!sameGoal && ftsScore === 0 && tagOverlap === 0) continue;

    const canReadRaw = resolver.canActorReadRoom(actor, wc.room_id);
    const rejectedVersions = Array.isArray(wc.rejected_versions) ? wc.rejected_versions : [];
    const score = (sameGoal ? 2.0 : 0) + ftsScore * 1.1 + tagOverlap * 0.55 + Math.min(0.6, (wc.repair_count || 0) * 0.2) + (rejectedVersions.length ? 0.35 : 0);
    scoredCases.push({
      kind: 'work_case',
      id: wc.id,
      goal_id: wc.goal_id,
      goal_revision: wc.goal_revision,
      room_id: canReadRaw ? wc.room_id : null,
      title: wc.title,
      terminal_status: wc.terminal_status,
      usability_status: wc.usability_status,
      first_pass_status: wc.first_pass_status,
      repair_count: wc.repair_count || 0,
      verified_scope: wc.verified_scope || null,
      capability_tags: wc.capability_tags || [],
      ...(wc.original_request_snapshot?.text ? { original_request_preview: redactText(wc.original_request_snapshot.text) } : {}),
      ...(rejectedVersions.length ? {
        rejected_versions: rejectedVersions.map(rv => ({
          version: rv.artifact_version,
          chosen_direction: rv.chosen_direction || null,
          rejection_reason: rv.rejection_reason,
          ...(rv.follow_up_change ? { follow_up_change: rv.follow_up_change } : {}),
        })),
      } : {}),
      feedback_summary: (wc.user_feedback || []).map(f => `[${f.aspect}/${f.polarity}] ${f.summary}`),
      score: Number(score.toFixed(4)),
      why_relevant: [
        ...(sameGoal ? ['same_goal'] : []),
        ...(ftsScore > 0 ? ['fts_match'] : []),
        ...(tagOverlap > 0 ? ['capability_tag_match'] : []),
        ...(rejectedVersions.length ? ['has_rejected_versions'] : []),
      ],
    });
  }
  return scoredCases;
}
