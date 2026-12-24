import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { claimRecords, openQuestionRecords, CLAIM_TYPES, redactText, cleanShort, normalizeIndependentEvidence, mergeEvidenceLists, computeBayesianPreference } from './cognition-evidence.mjs';

function supersedeClaims(cognition, input, nowIso) {
  if (Array.isArray(input.supersedes_ids) && input.supersedes_ids.length) {
    for (const oldId of input.supersedes_ids) {
      const old = cognition.store.get(claimRecords, oldId);
      if (old && old.status === 'active') {
        const updatedOld = cognition.store.save(claimRecords, {
          id: old.id,
          status: 'superseded',
          superseded_at: nowIso,
          updated_at: nowIso,
        });
        cognition._indexClaim(updatedOld);
      }
    }
  }
}

function updateClaim(cognition, input, existing, fields) {
  const { proposition, posIn, negIn, nowIso, claimType, capabilityTags, observedAt } = fields;
  const propositionChanged = String(existing.proposition || '').trim().toLowerCase() !== String(proposition || '').trim().toLowerCase();
  // Never blindly carry old positive/negative evidence onto a changed/contradictory proposition text!
  const pos = propositionChanged ? { merged: posIn } : mergeEvidenceLists(existing.positive_evidence || [], posIn);
  const neg = propositionChanged ? { merged: negIn } : mergeEvidenceLists(existing.negative_evidence || [], negIn);
  const priorHistory = propositionChanged
    ? [...(Array.isArray(existing.prior_propositions) ? existing.prior_propositions : []), {
        proposition: existing.proposition,
        replaced_at: nowIso,
        revision: existing.revision || 1,
      }].slice(-8)
    : (existing.prior_propositions || []);
  const bayes = claimType === 'preference'
    ? computeBayesianPreference(pos.merged, neg.merged, {
        p0: input.prior_p0 ?? existing.prior_p0 ?? 0.5,
        kappa: input.prior_kappa ?? existing.prior_kappa ?? 2,
        halfLifeHours: input.half_life_hours ?? existing.half_life_hours ?? 336,
      })
    : null;
  const hasVerifiedUserEvidence = pos.merged.some(e => e.source_kind === 'user_message' && e.derived !== true);
  let confidence = input.confidence !== undefined
    ? Math.max(0, Math.min(1, Number(input.confidence)))
    : (bayes && !bayes.unknown ? bayes.estimate : (propositionChanged ? (claimType === 'instruction' && hasVerifiedUserEvidence ? 1.0 : 0.6) : existing.confidence));
  if (claimType === 'instruction' && !hasVerifiedUserEvidence && confidence > 0.65) {
    confidence = 0.65;
  }
  const mergedSourceRefs = (() => {
    const prev = Array.isArray(existing.source_refs) ? existing.source_refs : [];
    const next = Array.isArray(input.source_refs) ? input.source_refs : [];
    if (!next.length) return prev;
    const byKey = new Map();
    for (const ref of [...prev, ...next]) {
      if (!ref || typeof ref !== 'object' || !ref.kind) continue;
      const k = ref.kind === 'workspace_file' ? `wf:${ref.workspace_id}:${ref.path}` : `${ref.kind}:${ref.id || ''}`;
      if (!byKey.has(k)) byKey.set(k, ref);
    }
    return [...byKey.values()];
  })();
  const nextExplicitPrivate = input.explicit_private !== undefined ? Boolean(input.explicit_private) : Boolean(existing.explicit_private);
  const nextPrivateToUser = input.private_to_user !== undefined ? Boolean(input.private_to_user) : Boolean(existing.private_to_user);
  const nextSourceRoomId = fields.sourceRoomId || existing.source_room_id || null;
  const nextSrcRoom = nextSourceRoomId ? cognition.store.get('rooms', nextSourceRoomId) : null;
  const nextIsPrivate = Boolean(nextExplicitPrivate || nextPrivateToUser || nextSrcRoom?.mode === 'direct');
  const nextVisibility = nextIsPrivate ? 'domain_private' : (input.visibility || fields.visibility || existing.visibility || 'shared_signal');
  const rec = cognition.store.save(claimRecords, {
    id: existing.id,
    proposition,
    ...(priorHistory.length ? { prior_propositions: priorHistory } : {}),
    positive_evidence: pos.merged,
    negative_evidence: neg.merged,
    capability_tags: [...new Set([...(existing.capability_tags || []), ...capabilityTags])].slice(0, 16),
    ...(bayes ? { bayesian: bayes, sample_bias: bayes.sample_bias } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(input.valid_until !== undefined ? { valid_until: input.valid_until } : {}),
    source_room_id: nextSourceRoomId,
    visibility: nextVisibility,
    explicit_private: nextExplicitPrivate,
    private_to_user: nextPrivateToUser,
    ...(mergedSourceRefs.length ? { source_refs: mergedSourceRefs } : {}),
    allowed_reuse: nextIsPrivate ? false : (input.allowed_reuse !== undefined ? Boolean(input.allowed_reuse) : (existing.allowed_reuse !== false)),
    observed_at: observedAt > (existing.observed_at || '') ? observedAt : existing.observed_at,
    revision: (existing.revision || 1) + 1,
    updated_at: nowIso,
  });
  cognition._indexClaim(rec);
  return rec;
}

function createClaim(cognition, input, fields) {
  const {
    posIn, negIn, claimType, subject, scope, scopeKey, proposition, capabilityTags,
    visibility, sourceRoomId, observedAt, learnedAt, nowIso,
  } = fields;
  const bayes = claimType === 'preference'
    ? computeBayesianPreference(posIn, negIn, {
        p0: input.prior_p0 ?? 0.5,
        kappa: input.prior_kappa ?? 2,
        halfLifeHours: input.half_life_hours ?? 336,
      })
    : null;
  const hasVerifiedUserEvidence = posIn.some(e => e.source_kind === 'user_message' && e.derived !== true);
  const defaultConfidence = claimType === 'instruction'
    ? (hasVerifiedUserEvidence ? 1.0 : Math.min(0.65, Number(input.confidence ?? 0.6)))
    : (bayes ? (bayes.unknown ? null : bayes.estimate) : (input.confidence ?? 0.6));
  const rec = cognition.store.save(claimRecords, {
    id: input.id || `claim_${randomUUID().slice(0, 12)}`,
    claim_type: claimType,
    subject,
    scope,
    scope_key: scopeKey,
    scope_label: cleanShort(input.scope_label || scopeKey, 80),
    proposition,
    positive_evidence: posIn,
    negative_evidence: negIn,
    capability_tags: capabilityTags,
    confidence: defaultConfidence,
    ...(bayes ? { bayesian: bayes, sample_bias: bayes.sample_bias, prior_p0: input.prior_p0 ?? 0.5, prior_kappa: input.prior_kappa ?? 2 } : {}),
    half_life_hours: input.half_life_hours ?? (claimType === 'preference' ? 336 : 168),
    visibility,
    ...(input.explicit_private === true ? { explicit_private: true } : {}),
    ...(input.private_to_user === true ? { private_to_user: true } : {}),
    ...(Array.isArray(input.source_refs) && input.source_refs.length ? { source_refs: input.source_refs } : {}),
    source_room_id: sourceRoomId,
    allowed_reuse: input.allowed_reuse !== undefined ? Boolean(input.allowed_reuse) : !(input.explicit_private === true || input.private_to_user === true),
    supersedes_ids: Array.isArray(input.supersedes_ids) ? input.supersedes_ids : [],
    superseded_by: null,
    valid_from: input.valid_from || observedAt,
    valid_until: input.valid_until || null,
    observed_at: observedAt,
    learned_at: learnedAt,
    status: 'active',
    auto_apply_paused: false,
    consecutive_misses: 0,
    revision: 1,
    created_at: nowIso,
    updated_at: nowIso,
  });
  cognition._indexClaim(rec);
  return rec;
}

export function upsertClaim(cognition, input = {}) {
  const claimType = CLAIM_TYPES.includes(input.claim_type) ? input.claim_type : 'fact';
  const subject = cleanShort(input.subject || '', 160);
  const proposition = redactText(input.proposition || '', 800);
  if (!subject || !proposition) reject('invalid_claim', 'subject and proposition are required');
  const nowIso = new Date().toISOString();
  const scope = input.scope && typeof input.scope === 'object'
    ? { kind: String(input.scope.kind || 'global'), id: input.scope.id ? String(input.scope.id) : null }
    : { kind: 'global', id: null };
  const scopeKey = `${scope.kind}:${scope.id || '*'}`;
  const sourceRoomId = input.source_room_id || (scope.kind === 'room' ? scope.id : null);
  const srcRoomRec = sourceRoomId ? cognition.store.get('rooms', sourceRoomId) : null;
  const isPrivateSource = Boolean(input.explicit_private === true || input.private_to_user === true || srcRoomRec?.mode === 'direct');
  const visibility = input.visibility
    ? (input.visibility === 'domain_private' && isPrivateSource ? 'domain_private' : (input.visibility === 'shared_signal' ? 'shared_signal' : (isPrivateSource ? 'domain_private' : 'shared_signal')))
    : (isPrivateSource ? 'domain_private' : 'shared_signal');
  const posIn = normalizeIndependentEvidence(input.positive_evidence || input.evidence_refs || [], nowIso);
  const negIn = normalizeIndependentEvidence(input.negative_evidence || [], nowIso);
  const observedAt = input.observed_at || posIn[0]?.observed_at || negIn[0]?.observed_at || nowIso;
  const learnedAt = input.learned_at || nowIso;
  const capabilityTags = Array.isArray(input.capability_tags)
    ? [...new Set(input.capability_tags.map(t => cleanShort(String(t), 48)).filter(Boolean))].slice(0, 16)
    : [];

  const fields = {
    posIn, negIn, claimType, subject, scope, scopeKey, proposition, capabilityTags,
    visibility, sourceRoomId, observedAt, learnedAt, nowIso,
  };
  const saved = cognition.store.transaction(() => {
    const existing = input.id
      ? cognition.store.get(claimRecords, input.id)
      : cognition.store.list(claimRecords).find(c =>
          c.status === 'active'
          && c.claim_type === claimType
          && c.scope_key === scopeKey
          && c.subject.toLowerCase() === subject.toLowerCase());
    supersedeClaims(cognition, input, nowIso);
    return existing ? updateClaim(cognition, input, existing, fields) : createClaim(cognition, input, fields);
  });

  cognition.emit('cognition', { action: 'claim_upsert', id: saved.id, claim_type: saved.claim_type });
  return saved;
}

export function getClaim(cognition, id) {
  return id ? (cognition.store.get(claimRecords, id) || null) : null;
}

export function listClaims(cognition, { claim_type = null, scope_key = null, status = 'active', room_id = null } = {}) {
  const nowMs = Date.now();
  return cognition.store.list(claimRecords).filter(c => {
    if (status && c.status !== status) return false;
    if (c.status === 'active' && c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
    if (claim_type && c.claim_type !== claim_type) return false;
    if (scope_key && c.scope_key !== scope_key) return false;
    if (room_id && c.source_room_id !== room_id && !(c.scope?.kind === 'room' && c.scope.id === room_id)) return false;
    return true;
  });
}

/**
 * Invalidate or recompute claims & pending decisions dependent on revoked/corrected evidence.
 */
export function invalidateByEvidence(cognition, sourceKind, sourceId, { reason = 'evidence_revoked' } = {}) {
  if (!sourceKind || !sourceId) return { affected_claims: 0 };
  const nowIso = new Date().toISOString();
  let affected = 0;
  cognition.store.transaction(() => {
    for (const claim of cognition.store.list(claimRecords)) {
      if (claim.status !== 'active') continue;
      const pos = (claim.positive_evidence || []).filter(e => !(e.source_kind === sourceKind && e.source_id === sourceId));
      const neg = (claim.negative_evidence || []).filter(e => !(e.source_kind === sourceKind && e.source_id === sourceId));
      const changed = pos.length !== (claim.positive_evidence || []).length || neg.length !== (claim.negative_evidence || []).length;
      if (!changed) continue;
      affected++;
      if (pos.length === 0 && neg.length === 0) {
        const updated = cognition.store.save(claimRecords, {
          id: claim.id,
          positive_evidence: [],
          negative_evidence: [],
          status: 'revoked',
          revoked_reason: reason,
          revoked_at: nowIso,
          revision: (claim.revision || 1) + 1,
          updated_at: nowIso,
        });
        cognition._indexClaim(updated);
      } else {
        const bayes = claim.claim_type === 'preference'
          ? computeBayesianPreference(pos, neg, { p0: claim.prior_p0 ?? 0.5, kappa: claim.prior_kappa ?? 2, halfLifeHours: claim.half_life_hours ?? 336 })
          : null;
        const updated = cognition.store.save(claimRecords, {
          id: claim.id,
          positive_evidence: pos,
          negative_evidence: neg,
          ...(bayes ? { bayesian: bayes, confidence: bayes.unknown ? null : bayes.estimate, sample_bias: bayes.sample_bias } : {}),
          revision: (claim.revision || 1) + 1,
          updated_at: nowIso,
        });
        cognition._indexClaim(updated);
      }
    }
  });
  return { affected_claims: affected };
}

export function invalidateRoomData(cognition, roomId, { reason = 'room_deleted_or_revoked' } = {}) {
  if (!roomId) return { affected: 0 };
  const nowIso = new Date().toISOString();
  let affected = 0;
  cognition.store.transaction(() => {
    for (const claim of cognition.store.list(claimRecords)) {
      if (claim.status === 'active' && (claim.source_room_id === roomId || (claim.scope?.kind === 'room' && claim.scope.id === roomId))) {
        const updated = cognition.store.save(claimRecords, { id: claim.id, status: 'revoked', revoked_reason: reason, updated_at: nowIso });
        cognition._indexClaim(updated);
        affected++;
      }
    }
    for (const q of cognition.store.list(openQuestionRecords)) {
      if (q.room_id === roomId && q.status !== 'abandoned') {
        const updated = cognition.store.save(openQuestionRecords, { id: q.id, status: 'abandoned', updated_at: nowIso });
        cognition._indexOpenQuestion(updated);
        affected++;
      }
    }
  });
  return { affected };
}
