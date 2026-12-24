import { randomUUID } from 'node:crypto';
import { redactText } from '../shared/redaction.mjs';
import { reject } from './contract.mjs';
import { TENSION_DOMAINS, cleanStr, TENSION_TYPES, TENSION_VISIBILITIES, normalizeEvidenceRefs, tensionRecords, ACTIVE_STATUSES, mergeEvidenceRefs, clampEnergy, effectiveEnergy, backoffMinutesFor } from './attention-values.mjs';

export function postTension(field, input, actor = { kind: 'platform', id: 'platform' }) {
  const draft = normalizeTension(field, input);
  const { domain, subject, roomId, tensionType, taskId, originMessageId, incomingEvidence, nowMs } = draft;
  const saved = field.store.transaction(() => {
    // Respect explicit user dismissal on the exact same subject + room unless caller explicitly allows reopening (e.g. user action)
    if (actor?.kind !== 'user' && input.allow_reopen_dismissed !== true) {
      const userDismissed = field.store.list(tensionRecords).find(item =>
        item.status === 'dismissed'
        && item.dismiss_source === 'user'
        && item.domain === domain
        && item.subject === subject
        && (item.room_id || null) === roomId
        && (item.tension_type || 'action') === tensionType,
      );
      if (userDismissed) {
        const prevEvSig = (userDismissed.evidence_refs || []).map(e => `${e.kind}:${e.id}`).sort().join('|');
        const inEvSig = incomingEvidence.map(e => `${e.kind}:${e.id}`).sort().join('|');
        if (!inEvSig || prevEvSig === inEvSig) {
          return userDismissed;
        }
      }
    }

    const existing = field.store.list(tensionRecords).find(item => {
      if (!ACTIVE_STATUSES.has(item.status) || item.domain !== domain || item.subject !== subject || (item.room_id || null) !== roomId) {
        return false;
      }
      const itemType = TENSION_TYPES.includes(item.tension_type) ? item.tension_type : 'action';
      if (itemType !== tensionType) return false;
      if (taskId && item.task_id) return item.task_id === taskId;
      if (originMessageId && item.origin_message_id && item.origin_message_id !== originMessageId) return false;
      return true;
    });

    if (existing) {
      return mergeTension({ ...draft, field, existing, actor, input });
    }

    return createTension({ ...draft, field, actor, input });
  });

  field.emit('field', { action: 'post', id: saved.id, domain: saved.domain });
  return field.projectTension(saved, nowMs);
}

function mergeTension({ field, existing, incomingEvidence, actor, input, nowMs, nowIso, needsExternalCheck, tensionType, summary, visibility, deliverable, taskId, goalId, goalRevision, ownerHint, originMessageId, waitReason, reactivationConditions, reactivationSources, checkHint, decayHalfLife, expiresAt }) {
  const { merged, added } = mergeEvidenceRefs(existing.evidence_refs || [], incomingEvidence);
  // Only boost energy & bump last_evidence_at/evidence_version when brand-new independent original evidence arrives.
  const shouldBoost = added > 0 || (actor?.kind !== 'bot' && input.energy !== undefined && input.substantive_change === true);
  const nextEnergy = shouldBoost
    ? clampEnergy(Math.max(effectiveEnergy(existing, nowMs), input.energy ?? existing.energy ?? 0.7))
    : existing.energy;
  const nextEvidenceAt = shouldBoost ? nowIso : (existing.last_evidence_at || existing.created_at || nowIso);
  const nextEvidenceVersion = added > 0 ? ((existing.evidence_version || 1) + 1) : (existing.evidence_version || 1);
  const prevCheck = existing.check_state || { last_checked_at: null, next_check_at: null, no_progress_count: 0, last_fingerprint: null };
  // P0.1 / Section 4.4: Brand-new independent evidence resets stale no-progress backoff & technical failure block for the new version!
  const nextCheckState = added > 0
    ? {
        ...prevCheck,
        no_progress_count: 0,
        no_progress_evidence_version: nextEvidenceVersion,
        technical_failure_count: 0,
        last_error: null,
        wait_kind: null,
      }
    : { ...prevCheck };
  const nextCheckAt = added > 0 && needsExternalCheck && !input.next_check_at
    ? nowIso
    : (needsExternalCheck
      ? (input.next_check_at
        || existing.next_check_at
        || existing.check_state?.next_check_at
        || new Date(nowMs + backoffMinutesFor(0) * 60_000).toISOString())
      : (input.next_check_at !== undefined ? input.next_check_at : (existing.next_check_at ?? existing.check_state?.next_check_at ?? null)));
  if (needsExternalCheck || input.next_check_at !== undefined || added > 0) {
    nextCheckState.next_check_at = nextCheckAt;
  }
  return field.store.save(tensionRecords, {
    id: existing.id,
    tension_type: tensionType,
    summary,
    visibility: existing.visibility === 'domain_private' ? 'domain_private' : visibility,
    evidence_refs: merged,
    evidence_version: nextEvidenceVersion,
    last_evidence_at: nextEvidenceAt,
    ...(deliverable !== undefined ? { deliverable } : {}),
    ...(taskId ? { task_id: taskId } : {}),
    ...(goalId ? { goal_id: goalId } : {}),
    ...(goalRevision != null ? { goal_revision: goalRevision } : {}),
    ...(ownerHint ? { owner_hint: ownerHint } : {}),
    ...(originMessageId && !existing.origin_message_id ? { origin_message_id: originMessageId } : {}),
    ...(waitReason !== undefined ? { wait_reason: waitReason } : {}),
    ...(reactivationConditions !== undefined ? { reactivation_conditions: reactivationConditions } : {}),
    ...(reactivationSources !== undefined ? { reactivation_sources: reactivationSources } : {}),
    needs_external_check: input.needs_external_check !== undefined ? needsExternalCheck : existing.needs_external_check,
    ...(checkHint !== undefined ? { check_hint: checkHint } : {}),
    next_check_at: nextCheckAt,
    check_state: nextCheckState,
    energy: nextEnergy,
    ...(input.decay_half_life_hours !== undefined ? { decay_half_life_hours: decayHalfLife } : {}),
    expires_at: expiresAt > (existing.expires_at || '') ? expiresAt : existing.expires_at,
    revision: (existing.revision || 1) + 1,
    updated_at: nowIso,
    ...(input.meta && typeof input.meta === 'object' ? { meta: { ...(existing.meta || {}), ...input.meta } } : {}),
  });
}

function createTension({ field, input, needsExternalCheck, nowMs, domain, tensionType, subject, summary, visibility, roomId, originMessageId, incomingEvidence, deliverable, taskId, goalId, goalRevision, waitReason, reactivationConditions, reactivationSources, checkHint, nowIso, decayHalfLife, ownerHint, expiresAt, actor }) {
  const initialDelayMin = Number.isFinite(Number(input.initial_check_delay_minutes))
    ? Math.max(1, Math.min(240, Number(input.initial_check_delay_minutes)))
    : backoffMinutesFor(0);
  const nextCheckAt = needsExternalCheck
    ? (input.next_check_at || new Date(nowMs + initialDelayMin * 60_000).toISOString())
    : (input.next_check_at || null);

  return field.store.save(tensionRecords, {
    id: `af_${randomUUID()}`,
    domain,
    tension_type: tensionType,
    subject,
    summary,
    status: 'open',
    visibility,
    room_id: roomId,
    origin_message_id: originMessageId,
    evidence_refs: incomingEvidence,
    evidence_version: 1,
    processed_evidence_version: Number.isSafeInteger(Number(input.processed_evidence_version))
      ? Math.max(0, Number(input.processed_evidence_version))
      : 0,
    delivery_owner: null,
    cognitive_owner: null,
    cognitive_lease_until: null,
    deliverable: deliverable ?? null,
    task_id: taskId,
    goal_id: goalId,
    goal_revision: goalRevision,
    wait_reason: waitReason ?? null,
    reactivation_conditions: reactivationConditions ?? [],
    reactivation_sources: reactivationSources ?? [],
    pending_reactivation_signals: [],
    contributions: [],
    needs_external_check: needsExternalCheck,
    check_hint: checkHint ?? null,
    last_evidence_at: nowIso,
    last_progress_at: nowIso,
    last_considered_at: null,
    next_check_at: nextCheckAt,
    check_state: {
      last_checked_at: null,
      next_check_at: nextCheckAt,
      no_progress_count: 0,
      no_progress_evidence_version: 1,
      technical_failure_count: 0,
      last_error: null,
      wait_kind: null,
      last_fingerprint: null,
    },
    energy: clampEnergy(input.energy, domain === 'host.onboarding' ? 0.95 : 0.75),
    decay_half_life_hours: decayHalfLife,
    owner_hint: ownerHint,
    expires_at: expiresAt,
    revision: 1,
    created_by: actor || { kind: 'platform', id: 'platform' },
    created_at: nowIso,
    updated_at: nowIso,
    ...(input.meta && typeof input.meta === 'object' ? { meta: input.meta } : {}),
  });
}

function normalizeTension(field, input) {
  const domain = typeof input.domain === 'string' && TENSION_DOMAINS.includes(input.domain.trim())
    ? input.domain.trim()
    : reject('invalid_tension', `domain must be one of: ${TENSION_DOMAINS.join(', ')}`);
  const subject = cleanStr(input.subject, 240);
  if (!subject) reject('invalid_tension', 'subject is required as an unambiguous object anchor');
  const summary = cleanStr(redactText(String(input.summary || '')));
  if (!summary) reject('invalid_tension', 'summary is required');

  const nowMs = Number.isFinite(Number(input.now_ms)) ? Number(input.now_ms) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const roomId = typeof input.room_id === 'string' && input.room_id.trim() ? input.room_id.trim() : null;
  const tensionType = TENSION_TYPES.includes(input.tension_type)
    ? input.tension_type
    : (input.deliverable || input.task_id ? 'action' : (domain === 'team.reflect' ? 'cognitive' : 'action'));
  const isDirectRoom = Boolean(roomId && field?.store?.get?.('rooms', roomId)?.mode === 'direct');
  const defaultVisibility = (domain === 'personal.rhythm' || isDirectRoom) ? 'domain_private' : 'shared_signal';
  const visibility = TENSION_VISIBILITIES.includes(input.visibility) ? input.visibility : defaultVisibility;
  const incomingEvidence = normalizeEvidenceRefs(input.evidence_refs, nowIso);
  const deliverable = input.deliverable !== undefined ? (cleanStr(redactText(String(input.deliverable || ''))) || null) : undefined;
  const needsExternalCheck = input.needs_external_check === true;
  const checkHint = input.check_hint !== undefined ? (cleanStr(redactText(String(input.check_hint || ''))) || null) : undefined;
  const ownerHint = typeof input.owner_hint === 'string' && input.owner_hint.trim() ? input.owner_hint.trim() : null;
  const originMessageId = typeof input.origin_message_id === 'string' && input.origin_message_id.trim()
    ? input.origin_message_id.trim() : null;
  const taskId = typeof input.task_id === 'string' && input.task_id.trim() ? input.task_id.trim() : null;
  const goalId = typeof input.goal_id === 'string' && input.goal_id.trim() ? input.goal_id.trim() : taskId;
  const goalRevision = Number.isSafeInteger(Number(input.goal_revision)) ? Number(input.goal_revision) : null;
  const waitReason = input.wait_reason !== undefined ? (cleanStr(redactText(String(input.wait_reason || ''))) || null) : undefined;
  const reactivationConditions = Array.isArray(input.reactivation_conditions)
    ? input.reactivation_conditions.map(c => cleanStr(redactText(String(c)))).filter(Boolean)
    : undefined;
  const reactivationSources = Array.isArray(input.reactivation_sources)
    ? input.reactivation_sources.filter(Boolean)
    : undefined;
  const expiresInHours = Number.isFinite(Number(input.expires_in_hours))
    ? Math.max(0.5, Math.min(24 * 30, Number(input.expires_in_hours)))
    : (domain === 'external.watch' ? 24 : domain === 'host.onboarding' ? 168 : 72);
  const expiresAt = typeof input.expires_at === 'string' && Number.isFinite(Date.parse(input.expires_at))
    ? new Date(Date.parse(input.expires_at)).toISOString()
    : new Date(nowMs + expiresInHours * 3_600_000).toISOString();
  const decayHalfLife = Number.isFinite(Number(input.decay_half_life_hours)) && Number(input.decay_half_life_hours) > 0
    ? Math.min(720, Number(input.decay_half_life_hours))
    : (domain === 'external.watch' ? 8 : domain === 'host.onboarding' ? 48 : 12);

  return { nowMs, needsExternalCheck, domain, tensionType, subject, summary, visibility, roomId, originMessageId, incomingEvidence, deliverable, taskId, goalId, goalRevision, waitReason, reactivationConditions, reactivationSources, checkHint, nowIso, decayHalfLife, ownerHint, expiresAt };
}
