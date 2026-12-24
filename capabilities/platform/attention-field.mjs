import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { botMaintenanceLeadId, eggbotRole } from '../bot-management/roles.mjs';
import { redactText } from '../shared/redaction.mjs';
import { keyOf, reject } from './contract.mjs';
import { tensionRecords, ideaRecords, effectiveEnergy, ACTIVE_STATUSES, cleanStr, clampEnergy, recentPulsePath, PULSE_TTL_MS, MAX_PULSE_ITEMS, scrubSignalText, atomicWriteJson } from './attention-values.mjs';
import { postTension } from './attention-post.mjs';
import { claimDelivery, releaseDelivery, transferDelivery, claimStep, contributeStep, resolveTension, dismissTension } from './attention-delivery.mjs';
import { recordIdea, actOnIdea, listIdeas } from './attention-ideas.mjs';
import { isDreamTension } from './attention-signals.mjs';

export { tensionRecords, ideaRecords, TENSION_DOMAINS, TENSION_STATUSES, TENSION_TYPES, TENSION_VISIBILITIES, EVIDENCE_KINDS, recentPulsePath, effectiveEnergy, backoffMinutesFor } from './attention-values.mjs';

export class AttentionField {
  constructor({ store, dataRoot, emit = () => {} }) {
    this.store = store;
    this.dataRoot = resolve(dataRoot);
    this.emit = emit;
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS attention_field_status ON records (json_extract(data,'$.status')) WHERE kind='attention-field';
      CREATE INDEX IF NOT EXISTS attention_field_subject ON records (json_extract(data,'$.subject')) WHERE kind='attention-field';
      CREATE INDEX IF NOT EXISTS platform_ideas_status ON records (json_extract(data,'$.status')) WHERE kind='platform-ideas';
    `);
  }

  getTension(id) {
    if (!id) return null;
    const direct = this.store.get(tensionRecords, id);
    if (direct) return direct;
    const clean = String(id).trim();
    if (clean.length >= 6) {
      const matches = this.store.list(tensionRecords).filter(item => item.id.startsWith(clean));
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  getIdea(id) {
    if (!id) return null;
    const direct = this.store.get(ideaRecords, id);
    if (direct) return direct;
    const clean = String(id).trim();
    if (clean.length >= 6) {
      const matches = this.store.list(ideaRecords).filter(item => item.id.startsWith(clean));
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  #canReadRoomBusiness(actor, roomId, platform = null) {
    if (!roomId) return true;
    if (platform?.canReadRoomHistory) {
      return platform.canReadRoomHistory(actor, { kind: 'room', id: roomId });
    }
    const room = (platform?.store || this.store)?.get?.('rooms', roomId);
    if (!room) return false;
    if (actor.kind === 'user' || actor.kind === 'platform') return true;
    if (room.members?.includes(actor.id)) return true;
    return actor.kind === 'bot' && room.mode === 'group';
  }

  canReadTension(tension, actor, platform = null) {
    if (!tension) return false;
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    // Isolate background Dream tensions strictly from all foreground Bots (including group-lead).
    if (isDreamTension(tension) && actor.kind === 'bot') return false;
    if (tension.private_to_user === true || tension.explicit_private === true || tension.result_access === 'revoked') {
      return false;
    }
    if (actor.kind !== 'bot') return false;
    // Personal rhythm stays restricted unless explicitly shared or caller is a member of its room.
    if (tension.domain === 'personal.rhythm') {
      if (tension.visibility === 'shared_signal') return true;
      if (tension.owner_hint === actor.id || tension.delivery_owner === actor.id || tension.created_by?.id === actor.id) return true;
      return Boolean(tension.room_id && platform?.roomMembers?.(tension.room_id)?.includes(actor.id));
    }
    if (tension.room_id) {
      return this.#canReadRoomBusiness(actor, tension.room_id, platform);
    }
    // Non-room business tensions (not dream, not personal.rhythm, not explicitly private) are readable as business views.
    return true;
  }

  canReadIdea(idea, actor, platform = null) {
    if (!idea) return false;
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (idea.private_to_user === true || idea.explicit_private === true || idea.result_access === 'revoked') {
      return false;
    }
    if (actor.kind !== 'bot') return false;
    if (idea.source_bot_id === actor.id) return true;
    if (idea.domain === 'personal.rhythm' && idea.visibility !== 'shared_signal') {
      return Boolean(idea.room_id && platform?.roomMembers?.(idea.room_id)?.includes(actor.id));
    }
    if (idea.room_id) {
      return this.#canReadRoomBusiness(actor, idea.room_id, platform);
    }
    return true;
  }

  projectTension(tension, nowMs = Date.now()) {
    if (!tension) return null;
    return {
      ...tension,
      kind: 'tension',
      effective_energy: effectiveEnergy(tension, nowMs),
    };
  }

  getTensionEvidence(id, { offset = 0, limit = 50 } = {}) {
    const current = this.getTension(id);
    if (!current) return null;
    const all = Array.isArray(current.evidence_refs) ? current.evidence_refs : [];
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return {
      tension_id: current.id,
      evidence_version: current.evidence_version || 1,
      total: all.length,
      offset: safeOffset,
      limit: safeLimit,
      has_more: safeOffset + safeLimit < all.length,
      next_offset: safeOffset + safeLimit < all.length ? safeOffset + safeLimit : null,
      items: all.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  postTension(input, actor) {
    return postTension(this, input, actor);
  }

  claimDelivery(id, revision, actor) {
    return claimDelivery(this, id, revision, actor);
  }

  releaseDelivery(id, revision, actor) {
    return releaseDelivery(this, id, revision, actor);
  }

  transferDelivery(id, revision, actor, toBotId) {
    return transferDelivery(this, id, revision, actor, toBotId);
  }

  claimStep(id, stepKey, actor, settings) {
    return claimStep(this, id, stepKey, actor, settings);
  }

  contributeStep(id, stepKey, actor, settings) {
    return contributeStep(this, id, stepKey, actor, settings);
  }

  resolveTension(id, revision, actor, resolution) {
    return resolveTension(this, id, revision, actor, resolution);
  }

  dismissTension(id, revision, actor, reason) {
    return dismissTension(this, id, revision, actor, reason);
  }

  claimCognitiveOwner(id, actor, { leaseMs = 15 * 60_000, nowMs = Date.now() } = {}) {
    if (!actor?.id) reject('claim_forbidden', 'Actor is required to claim cognitive ownership', 403);
    const nowIso = new Date(nowMs).toISOString();
    const leaseUntil = new Date(nowMs + Math.max(60_000, leaseMs)).toISOString();
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (!ACTIVE_STATUSES.has(current.status)) reject('tension_closed', `Tension is already ${current.status}`, 409);
      const leaseExp = current.cognitive_lease_until ? Date.parse(current.cognitive_lease_until) : 0;
      if (current.cognitive_owner && current.cognitive_owner !== actor.id && leaseExp > nowMs) {
        reject('cognitive_owner_taken', `Cognitive ownership is currently leased by ${current.cognitive_owner}`, 409, {
          cognitive_owner: current.cognitive_owner,
          cognitive_lease_until: current.cognitive_lease_until,
        });
      }
      return this.store.save(tensionRecords, {
        id: current.id,
        cognitive_owner: actor.id,
        cognitive_lease_until: leaseUntil,
        status: 'active',
        revision: (current.revision || 1) + 1,
        updated_at: nowIso,
      });
    });
    return this.projectTension(saved, nowMs);
  }

  markConsidered(id, { processedEvidenceVersion = null, waitReason = undefined, reactivationConditions = undefined, reactivationSources = undefined, nextCheckAt = undefined, clearPendingSignals = true, releaseCognitiveOwner = true, nowMs = Date.now() } = {}) {
    const current = this.getTension(id);
    if (!current || !ACTIVE_STATUSES.has(current.status)) return null;
    const nowIso = new Date(nowMs).toISOString();
    const prevCheck = current.check_state || { last_checked_at: null, next_check_at: null, no_progress_count: 0, last_fingerprint: null };
    const resolvedNextCheck = nextCheckAt !== undefined ? nextCheckAt : (current.next_check_at ?? prevCheck.next_check_at ?? null);
    const saved = this.store.save(tensionRecords, {
      id: current.id,
      last_considered_at: nowIso,
      processed_evidence_version: processedEvidenceVersion ?? current.evidence_version ?? 1,
      ...(waitReason !== undefined ? { wait_reason: waitReason ? cleanStr(redactText(String(waitReason))) : null } : {}),
      ...(reactivationConditions !== undefined ? { reactivation_conditions: Array.isArray(reactivationConditions) ? reactivationConditions : [] } : {}),
      ...(reactivationSources !== undefined ? { reactivation_sources: Array.isArray(reactivationSources) ? reactivationSources : [] } : {}),
      ...(clearPendingSignals ? { pending_reactivation_signals: [] } : {}),
      ...(releaseCognitiveOwner ? { cognitive_owner: null, cognitive_lease_until: null } : {}),
      next_check_at: resolvedNextCheck,
      check_state: { ...prevCheck, next_check_at: resolvedNextCheck },
      // Strictly preserve last_evidence_at and energy — considering/deferring never restores heat!
      last_evidence_at: current.last_evidence_at || current.created_at || nowIso,
      updated_at: nowIso,
    });
    return this.projectTension(saved, nowMs);
  }

  attachReactivationSignal(id, signal, { nowMs = Date.now() } = {}) {
    const current = this.getTension(id);
    if (!current || current.status === 'dismissed' || current.status === 'resolved') return null;
    const nowIso = new Date(nowMs).toISOString();
    const prevSignals = Array.isArray(current.pending_reactivation_signals) ? current.pending_reactivation_signals : [];
    const sigKey = `${signal?.source_kind || ''}:${signal?.source_id || ''}:${signal?.version || ''}`;
    if (prevSignals.some(s => `${s.source_kind || ''}:${s.source_id || ''}:${s.version || ''}` === sigKey)) {
      return this.projectTension(current, nowMs);
    }
    const nextEvidenceVersion = (current.evidence_version || 1) + 1;
    const prevCheck = current.check_state || { last_checked_at: null, next_check_at: null, no_progress_count: 0 };
    const saved = this.store.save(tensionRecords, {
      id: current.id,
      // Re-open expired (non-dismissed, non-resolved) tension when a matching reactivation signal arrives!
      status: current.status === 'expired' ? 'open' : current.status,
      evidence_version: nextEvidenceVersion,
      pending_reactivation_signals: [...prevSignals, { ...signal, matched_at: nowIso }],
      check_state: {
        ...prevCheck,
        no_progress_count: 0,
        no_progress_evidence_version: nextEvidenceVersion,
        technical_failure_count: 0,
        last_error: null,
        wait_kind: null,
      },
      // Do not inflate heat if merely matching a technical signal; keep original last_evidence_at unless independent evidence arrives.
      revision: (current.revision || 1) + 1,
      updated_at: nowIso,
    });
    this.emit('field', { action: 'reactivation_signal', id: saved.id });
    return this.projectTension(saved, nowMs);
  }

  updateCheckState(id, patch = {}, nowMs = Date.now()) {
    const current = this.getTension(id);
    if (!current || !ACTIVE_STATUSES.has(current.status)) return null;
    const nowIso = new Date(nowMs).toISOString();
    const prev = current.check_state || { last_checked_at: null, next_check_at: null, no_progress_count: 0, no_progress_evidence_version: current.evidence_version || 1, technical_failure_count: 0, last_error: null, wait_kind: null, last_fingerprint: null };
    const {
      decay_energy: decayFlag,
      check_outcome: checkOutcome,
      wait_reason: waitReasonPatch,
      reactivation_conditions: reactivationConditionsPatch,
      reactivation_sources: reactivationSourcesPatch,
      ...restPatch
    } = patch;
    const nextState = { ...prev, ...restPatch };
    if (checkOutcome === 'technical_failure') {
      nextState.technical_failure_count = (prev.technical_failure_count || 0) + 1;
      nextState.wait_kind = 'technical_failure';
    } else if (checkOutcome === 'active_wait') {
      nextState.wait_kind = 'active_wait';
      nextState.technical_failure_count = 0;
      nextState.last_error = null;
    } else if (checkOutcome === 'no_change') {
      nextState.wait_kind = 'no_change';
      nextState.no_progress_evidence_version = current.evidence_version || 1;
    } else if (checkOutcome === 'progressed') {
      nextState.no_progress_count = 0;
      nextState.no_progress_evidence_version = current.evidence_version || 1;
      nextState.technical_failure_count = 0;
      nextState.last_error = null;
      nextState.wait_kind = null;
    }
    // Updating check_state / next_check_at NEVER updates last_evidence_at and NEVER resets energy decay!
    const saved = this.store.save(tensionRecords, {
      id: current.id,
      check_state: nextState,
      next_check_at: nextState.next_check_at ?? current.next_check_at ?? null,
      last_considered_at: nextState.last_checked_at || nowIso,
      last_evidence_at: current.last_evidence_at || current.created_at || nowIso,
      ...(waitReasonPatch !== undefined ? { wait_reason: waitReasonPatch ? cleanStr(redactText(String(waitReasonPatch))) : null } : {}),
      ...(reactivationConditionsPatch !== undefined ? { reactivation_conditions: Array.isArray(reactivationConditionsPatch) ? reactivationConditionsPatch : [] } : {}),
      ...(reactivationSourcesPatch !== undefined ? { reactivation_sources: Array.isArray(reactivationSourcesPatch) ? reactivationSourcesPatch : [] } : {}),
      ...(decayFlag === true && checkOutcome !== 'active_wait' && checkOutcome !== 'technical_failure'
        ? { energy: clampEnergy((current.energy ?? 0.5) * 0.85, 0.2) }
        : {}),
      updated_at: nowIso,
    });
    return this.projectTension(saved, nowMs);
  }

  listTensions({ actor = { kind: 'user', id: 'user' }, platform = null, status = null, domain = null, tension_type = null, room_id = null, goal_id = null, includeClosed = false, nowMs = Date.now() } = {}) {
    const allowedStatuses = status
      ? new Set(Array.isArray(status) ? status : [status])
      : (includeClosed ? null : ACTIVE_STATUSES);
    return this.store.list(tensionRecords)
      .filter(item => {
        if (allowedStatuses && !allowedStatuses.has(item.status)) return false;
        if (domain && item.domain !== domain) return false;
        if (tension_type && (item.tension_type || 'action') !== tension_type) return false;
        if (room_id && item.room_id !== room_id) return false;
        if (goal_id && (item.goal_id || item.task_id) !== goal_id) return false;
        return this.canReadTension(item, actor, platform);
      })
      .map(item => this.projectTension(item, nowMs))
      .sort((a, b) => (b.effective_energy - a.effective_energy) || String(b.last_evidence_at || b.updated_at || '').localeCompare(String(a.last_evidence_at || a.updated_at || '')));
  }

  listDueExternalChecks(nowMs = Date.now()) {
    return this.store.list(tensionRecords)
      .filter(item => {
        if (!ACTIVE_STATUSES.has(item.status) || !item.needs_external_check) return false;
        const pinnedDeliverable = Boolean(item.delivery_owner && (item.deliverable || item.task_id));
        if (!pinnedDeliverable && item.expires_at && Date.parse(item.expires_at) <= nowMs) return false;
        const rawNext = item.next_check_at || item.check_state?.next_check_at;
        const nextAt = rawNext ? Date.parse(rawNext) : 0;
        return !nextAt || nextAt <= nowMs;
      })
      .map(item => this.projectTension(item, nowMs))
      .sort((a, b) => b.effective_energy - a.effective_energy);
  }

  sweepExpired(nowMs = Date.now()) {
    const nowIso = new Date(nowMs).toISOString();
    let expiredCount = 0;
    this.store.transaction(() => {
      for (const item of this.store.list(tensionRecords)) {
        if (!ACTIVE_STATUSES.has(item.status)) continue;
        // Do not silently expire claimed user deliverables, task-backed commitments, or room attention-surface trackers.
        if (item.meta?.attention_surface === true || String(item.subject || '').startsWith('room:lifecycle:')) continue;
        if (item.delivery_owner && (item.deliverable || item.task_id)) continue;
        if (item.expires_at && Date.parse(item.expires_at) <= nowMs) {
          this.store.save(tensionRecords, {
            id: item.id,
            status: 'expired',
            needs_external_check: false,
            updated_at: nowIso,
          });
          expiredCount++;
        }
      }
    });
    if (expiredCount) this.emit('field', { action: 'expired', count: expiredCount });
    return expiredCount;
  }

  recordIdea(input, actor) {
    return recordIdea(this, input, actor);
  }

  actOnIdea(id, action, details) {
    return actOnIdea(this, id, action, details);
  }

  listIdeas(options) {
    return listIdeas(this, options);
  }

  readRecentPulse(nowMs = Date.now()) {
    const filePath = recentPulsePath(this.dataRoot);
    if (!existsSync(filePath)) return [];
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8'));
      const items = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      return items.filter(item => {
        if (!item || typeof item !== 'object' || !item.tag) return false;
        const exp = Date.parse(item.expires_at || 0);
        if (Number.isFinite(exp) && exp <= nowMs) return false;
        const at = Date.parse(item.at || 0);
        if (Number.isFinite(at) && nowMs - at > PULSE_TTL_MS) return false;
        return true;
      }).slice(0, MAX_PULSE_ITEMS);
    } catch {
      return [];
    }
  }

  updateRecentPulse({ tag, summary, ttl_hours = 12 } = {}) {
    const cleanTag = cleanStr(tag, 48).replace(/[^a-zA-Z0-9_.-]/g, '_');
    if (!cleanTag) reject('invalid_signal', 'signal tag is required (short desensitized identifier)');
    const cleanSummary = scrubSignalText(summary || cleanTag, 120);
    const nowMs = Date.now();
    const ttlMs = Math.max(1, Math.min(24, Number(ttl_hours) || 12)) * 3_600_000;
    const entry = {
      id: keyOf('pulse', cleanTag),
      at: new Date(nowMs).toISOString(),
      tag: cleanTag,
      summary: cleanSummary,
      expires_at: new Date(nowMs + ttlMs).toISOString(),
    };
    const existing = this.readRecentPulse(nowMs).filter(item => item.tag !== cleanTag);
    const next = [entry, ...existing].slice(0, MAX_PULSE_ITEMS);
    atomicWriteJson(recentPulsePath(this.dataRoot), { updated_at: entry.at, items: next });
    this.emit('field', { action: 'signal', tag: cleanTag });
    return entry;
  }
}
