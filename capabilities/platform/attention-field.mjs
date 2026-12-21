import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { botMaintenanceLeadId, eggbotRole } from '../bot-management/roles.mjs';
import { redactText } from '../shared/redaction.mjs';
import { assertRevision, keyOf, reject } from './contract.mjs';

export const tensionRecords = 'attention-field';
export const ideaRecords = 'platform-ideas';

export const TENSION_DOMAINS = Object.freeze([
  'host.onboarding',
  'capability',
  'external.watch',
  'personal.rhythm',
  'team.reflect',
  'room.work',
]);

export const TENSION_STATUSES = Object.freeze([
  'open',
  'active',
  'resolved',
  'expired',
  'dismissed',
]);

export const TENSION_TYPES = Object.freeze([
  'cognitive',
  'action',
  'interaction',
]);

export const TENSION_VISIBILITIES = Object.freeze([
  'domain_private',
  'shared_signal',
]);

export const EVIDENCE_KINDS = Object.freeze([
  'user_message',
  'user_action',
  'external_event',
  'tool_result',
  'test_result',
  'engine_receipt',
]);

const ACTIVE_STATUSES = new Set(['open', 'active']);
const STEP_STATUSES = new Set(['claimed', 'done', 'released']);
const IDEA_STATUSES = new Set(['open', 'adopted', 'dismissed', 'snoozed']);
const MAX_PULSE_ITEMS = 10;
const PULSE_TTL_MS = 24 * 60 * 60 * 1000;
const BACKOFF_MINUTES = [20, 45, 90, 180];

function cleanStr(value, maxLen = null) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return Number.isSafeInteger(maxLen) && maxLen > 0 ? normalized.slice(0, maxLen) : normalized;
}

function scrubSignalText(raw, maxLen = null) {
  return cleanStr(redactText(String(raw || '')), maxLen);
}

function clampEnergy(value, fallback = 0.7) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.max(0.05, Math.min(1, num)).toFixed(3));
}

function normalizeEvidenceRefs(raw, nowIso) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawKind = typeof item.kind === 'string' ? item.kind : (typeof item.source_kind === 'string' ? item.source_kind : '');
    const rawId = typeof item.id === 'string' ? item.id : (typeof item.source_id === 'string' ? item.source_id : '');
    const kind = rawKind.trim();
    const id = rawId.trim();
    // Strictly accept only original evidence kinds; bot messages/paraphrases never count.
    if (!EVIDENCE_KINDS.includes(kind) || !id) continue;
    const k = `${kind}:${id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const rawAt = typeof item.at === 'string' ? item.at : (typeof item.observed_at === 'string' ? item.observed_at : '');
    out.push({
      kind,
      id,
      at: rawAt && Number.isFinite(Date.parse(rawAt)) ? rawAt : nowIso,
    });
  }
  return out;
}

function mergeEvidenceRefs(existing = [], incoming = []) {
  const map = new Map();
  for (const item of existing) {
    if (item?.kind && item?.id) map.set(`${item.kind}:${item.id}`, item);
  }
  let added = 0;
  for (const item of incoming) {
    const k = `${item.kind}:${item.id}`;
    if (!map.has(k)) {
      map.set(k, item);
      added++;
    }
  }
  return { merged: [...map.values()], added };
}

function normalizeArtifactRefs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const kind = cleanStr(item.kind, 64);
    const id = cleanStr(item.id);
    if (kind && id) out.push({ kind, id });
  }
  return out;
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function recentPulsePath(dataRoot) {
  return join(resolve(dataRoot), 'recent-pulse.json');
}

export function effectiveEnergy(tension, nowMs = Date.now()) {
  if (!tension) return 0;
  const base = Number.isFinite(tension.energy) ? tension.energy : 0.5;
  const halfLifeHours = Number.isFinite(tension.decay_half_life_hours) && tension.decay_half_life_hours > 0
    ? tension.decay_half_life_hours
    : 12;
  // Strictly decay from independent evidence timestamp (never updated_at or next_check_at!).
  const evidenceMs = Date.parse(tension.last_evidence_at || tension.created_at || 0) || nowMs;
  const elapsedHours = Math.max(0, (nowMs - evidenceMs) / 3_600_000);
  return Number((base * Math.pow(0.5, elapsedHours / halfLifeHours)).toFixed(4));
}

export function backoffMinutesFor(noProgressCount = 0) {
  const idx = Math.min(Math.max(0, Math.floor(noProgressCount)), BACKOFF_MINUTES.length - 1);
  return BACKOFF_MINUTES[idx];
}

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

  canReadTension(tension, actor, platform = null) {
    if (!tension) return false;
    if (!actor || actor.kind === 'user') return true;
    if (tension.visibility === 'shared_signal') return true;
    if (actor.kind !== 'bot') return false;
    if (tension.owner_hint === actor.id || tension.delivery_owner === actor.id || tension.created_by?.id === actor.id) {
      return true;
    }
    if (Array.isArray(tension.contributions) && tension.contributions.some(c => c.owner_bot_id === actor.id)) {
      return true;
    }
    if (tension.room_id && platform?.roomMembers?.(tension.room_id)?.includes(actor.id)) {
      return true;
    }
    const bot = platform?.store?.get('platform-bots', actor.id);
    if (tension.domain === 'team.reflect' && (actor.id === botMaintenanceLeadId || bot?.built_in_role?.id === 'group-lead' || bot?.built_in_role?.id === eggbotRole)) return true;
    if (['host.onboarding', 'capability'].includes(tension.domain) && actor.id === botMaintenanceLeadId) return true;
    return false;
  }

  canReadIdea(idea, actor, platform = null) {
    if (!idea) return false;
    if (!actor || actor.kind === 'user') return true;
    if (idea.visibility === 'shared_signal') return true;
    if (actor.kind !== 'bot') return false;
    if (idea.source_bot_id === actor.id) return true;
    if (idea.room_id && platform?.roomMembers?.(idea.room_id)?.includes(actor.id)) {
      return true;
    }
    const bot = platform?.store?.get('platform-bots', actor.id);
    if (idea.domain === 'team.reflect' && (actor.id === botMaintenanceLeadId || bot?.built_in_role?.id === 'group-lead' || bot?.built_in_role?.id === eggbotRole)) return true;
    if (['host.onboarding', 'capability'].includes(idea.domain) && actor.id === botMaintenanceLeadId) return true;
    return false;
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

  postTension(input, actor = { kind: 'platform', id: 'platform' }) {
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
    const defaultVisibility = (domain === 'personal.rhythm' || roomId) ? 'domain_private' : 'shared_signal';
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

    const saved = this.store.transaction(() => {
      // Respect explicit user dismissal on the exact same subject + room unless caller explicitly allows reopening (e.g. user action)
      if (actor?.kind !== 'user' && input.allow_reopen_dismissed !== true) {
        const userDismissed = this.store.list(tensionRecords).find(item =>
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

      const existing = this.store.list(tensionRecords).find(item => {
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
        return this.store.save(tensionRecords, {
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

      const initialDelayMin = Number.isFinite(Number(input.initial_check_delay_minutes))
        ? Math.max(1, Math.min(240, Number(input.initial_check_delay_minutes)))
        : backoffMinutesFor(0);
      const nextCheckAt = needsExternalCheck
        ? (input.next_check_at || new Date(nowMs + initialDelayMin * 60_000).toISOString())
        : (input.next_check_at || null);

      return this.store.save(tensionRecords, {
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
    });

    this.emit('field', { action: 'post', id: saved.id, domain: saved.domain });
    return this.projectTension(saved, nowMs);
  }

  claimDelivery(id, revision, actor) {
    if (!actor || actor.kind !== 'bot') reject('claim_forbidden', 'Only a Bot can claim delivery_owner', 403);
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (!ACTIVE_STATUSES.has(current.status)) {
        reject('tension_closed', `Tension is already ${current.status}`, 409, { status: current.status, revision: current.revision });
      }
      if (revision !== undefined) assertRevision(current.revision, revision);
      if (current.delivery_owner && current.delivery_owner !== actor.id) {
        reject('delivery_owner_taken', `Final delivery is already owned by ${current.delivery_owner}. Use action:"claim_step" / "contribute_step" if you want to contribute a sub-step.`, 409, {
          delivery_owner: current.delivery_owner,
          revision: current.revision,
        });
      }
      return this.store.save(tensionRecords, {
        id: current.id,
        delivery_owner: actor.id,
        status: 'active',
        revision: current.revision + 1,
        updated_at: new Date().toISOString(),
      });
    });
    this.emit('field', { action: 'claim_delivery', id: saved.id });
    return this.projectTension(saved);
  }

  releaseDelivery(id, revision, actor) {
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (revision !== undefined) assertRevision(current.revision, revision);
      if (actor.kind === 'bot' && current.delivery_owner && current.delivery_owner !== actor.id) {
        reject('release_forbidden', `Only current delivery_owner (${current.delivery_owner}) can release delivery ownership`, 403);
      }
      return this.store.save(tensionRecords, {
        id: current.id,
        delivery_owner: null,
        status: ACTIVE_STATUSES.has(current.status) ? 'open' : current.status,
        revision: current.revision + 1,
        updated_at: new Date().toISOString(),
      });
    });
    this.emit('field', { action: 'release_delivery', id: saved.id });
    return this.projectTension(saved);
  }

  transferDelivery(id, revision, actor, toBotId) {
    const targetId = cleanStr(toBotId, 160);
    if (!targetId) reject('invalid_arguments', 'to_bot_id is required for transfer_delivery');
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (!ACTIVE_STATUSES.has(current.status)) reject('tension_closed', `Tension is already ${current.status}`, 409);
      if (revision !== undefined) assertRevision(current.revision, revision);
      if (actor.kind === 'bot' && current.delivery_owner && current.delivery_owner !== actor.id) {
        reject('transfer_forbidden', `Only current delivery_owner (${current.delivery_owner}) can transfer delivery ownership`, 403);
      }
      const targetBot = this.store.get('platform-bots', targetId);
      if (!targetBot || targetBot.archivedAt) reject('bot_not_found', `Target Bot not available: ${targetId}`, 404);
      return this.store.save(tensionRecords, {
        id: current.id,
        delivery_owner: targetId,
        owner_hint: targetId,
        status: 'active',
        revision: current.revision + 1,
        updated_at: new Date().toISOString(),
      });
    });
    this.emit('field', { action: 'transfer_delivery', id: saved.id, to_bot_id: targetId });
    return this.projectTension(saved);
  }

  claimStep(id, stepKey, actor, { revision } = {}) {
    if (!actor || actor.kind !== 'bot') reject('claim_forbidden', 'Only a Bot can claim a sub-step', 403);
    const key = cleanStr(stepKey, 80);
    if (!key) reject('invalid_arguments', 'step_key is required for claim_step');
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (!ACTIVE_STATUSES.has(current.status)) reject('tension_closed', `Tension is already ${current.status}`, 409);
      if (revision !== undefined) assertRevision(current.revision, revision);
      const list = Array.isArray(current.contributions) ? current.contributions.map(c => ({ ...c })) : [];
      const idx = list.findIndex(c => c.step_key === key);
      if (idx >= 0) {
        const existing = list[idx];
        if (existing.status === 'claimed' && existing.owner_bot_id && existing.owner_bot_id !== actor.id) {
          reject('step_already_claimed', `Sub-step "${key}" is already claimed by ${existing.owner_bot_id}`, 409, {
            step_key: key,
            owner_bot_id: existing.owner_bot_id,
            revision: current.revision,
          });
        }
        list[idx] = { ...existing, owner_bot_id: actor.id, status: 'claimed', updated_at: nowIso };
      } else {
        list.push({
          step_key: key,
          owner_bot_id: actor.id,
          status: 'claimed',
          artifact_refs: [],
          summary: '',
          updated_at: nowIso,
        });
      }
      // A claim reserves this step only. Completion advances the progress clock in contributeStep.
      return this.store.save(tensionRecords, {
        id: current.id,
        contributions: list,
        revision: current.revision + 1,
        updated_at: nowIso,
      });
    });
    this.emit('field', { action: 'claim_step', id: saved.id, step_key: key });
    return this.projectTension(saved);
  }

  contributeStep(id, stepKey, actor, { summary = '', artifact_refs = [], status = 'done', revision } = {}) {
    if (!actor || actor.kind !== 'bot') reject('contribute_forbidden', 'Only a Bot can contribute a sub-step', 403);
    const key = cleanStr(stepKey, 80);
    if (!key) reject('invalid_arguments', 'step_key is required for contribute_step');
    const cleanStatus = STEP_STATUSES.has(status) ? status : 'done';
    const cleanSummary = cleanStr(summary, 500);
    const refs = normalizeArtifactRefs(artifact_refs);
    const nowIso = new Date().toISOString();

    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (!ACTIVE_STATUSES.has(current.status)) reject('tension_closed', `Tension is already ${current.status}`, 409);
      if (revision !== undefined) assertRevision(current.revision, revision);
      const list = Array.isArray(current.contributions) ? current.contributions.map(c => ({ ...c })) : [];
      const idx = list.findIndex(c => c.step_key === key);
      if (idx >= 0) {
        const existing = list[idx];
        if (existing.status === 'claimed' && existing.owner_bot_id && existing.owner_bot_id !== actor.id) {
          reject('step_owned_by_other', `Sub-step "${key}" is currently claimed by ${existing.owner_bot_id}`, 409);
        }
        list[idx] = {
          step_key: key,
          owner_bot_id: actor.id,
          status: cleanStatus,
          artifact_refs: refs.length ? refs : (existing.artifact_refs || []),
          summary: cleanSummary || existing.summary || '',
          updated_at: nowIso,
        };
      } else {
        list.push({
          step_key: key,
          owner_bot_id: actor.id,
          status: cleanStatus,
          artifact_refs: refs,
          summary: cleanSummary,
          updated_at: nowIso,
        });
      }
      return this.store.save(tensionRecords, {
        id: current.id,
        contributions: list,
        ...(cleanStatus === 'done' ? { last_progress_at: nowIso } : {}),
        revision: current.revision + 1,
        updated_at: nowIso,
      });
    });
    this.emit('field', { action: 'contribute_step', id: saved.id, step_key: key });
    return this.projectTension(saved);
  }

  resolveTension(id, revision, actor, resolution = '') {
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (current.status === 'resolved') return current;
      if (revision !== undefined) assertRevision(current.revision, revision);
      // Enforce split-lock invariant: non-delivery_owner cannot close a tension that has a deliverable or another delivery_owner.
      if (actor?.kind === 'bot') {
        if (current.delivery_owner && current.delivery_owner !== actor.id) {
          reject('resolve_forbidden', `Only delivery_owner (${current.delivery_owner}) can resolve this tension. Use manage_field(action:"contribute_step") to submit your partial contribution instead.`, 403, {
            delivery_owner: current.delivery_owner,
          });
        }
        if (current.deliverable && !current.delivery_owner) {
          reject('delivery_owner_required', 'This tension has a user deliverable; claim_delivery first if you are completing the final deliverable, or use contribute_step for partial work.', 409, {
            deliverable: current.deliverable,
          });
        }
      }
      return this.store.save(tensionRecords, {
        id: current.id,
        status: 'resolved',
        resolution: cleanStr(resolution, 400) || null,
        resolved_by: actor || { kind: 'platform', id: 'platform' },
        resolved_at: nowIso,
        needs_external_check: false,
        revision: current.revision + 1,
        updated_at: nowIso,
      });
    });
    this.emit('field', { action: 'resolve', id: saved.id });
    return this.projectTension(saved);
  }

  dismissTension(id, revision, actor, reason = '') {
    const nowIso = new Date().toISOString();
    const dismissSource = (!actor || actor.kind === 'user') ? 'user' : 'system';
    const saved = this.store.transaction(() => {
      const current = this.getTension(id);
      if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
      if (current.status === 'dismissed') return current;
      if (revision !== undefined) assertRevision(current.revision, revision);
      return this.store.save(tensionRecords, {
        id: current.id,
        status: 'dismissed',
        dismiss_source: dismissSource,
        resolution: cleanStr(redactText(String(reason || ''))) || null,
        resolved_by: actor || { kind: 'user', id: 'user' },
        resolved_at: nowIso,
        needs_external_check: false,
        revision: current.revision + 1,
        updated_at: nowIso,
      });
    });
    this.emit('field', { action: 'dismiss', id: saved.id });
    return this.projectTension(saved);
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

  recordIdea(input, actor = { kind: 'platform', id: 'platform' }) {
    const title = cleanStr(input.title, 120);
    const summary = cleanStr(input.summary, 600);
    if (!title || !summary) reject('invalid_idea', 'Idea requires non-empty title and summary');
    const domain = cleanStr(input.domain || 'team.reflect', 40) || 'team.reflect';
    const subject = cleanStr(input.subject || title.toLowerCase(), 160);
    const roomId = typeof input.room_id === 'string' && input.room_id.trim() ? input.room_id.trim() : null;
    const visibility = input.visibility === 'shared_signal' ? 'shared_signal' : 'domain_private';
    const suggestedAction = cleanStr(input.suggested_action || '', 260);
    const nowIso = new Date().toISOString();
    const evidenceRefs = normalizeEvidenceRefs(input.evidence_refs, nowIso);
    const sourceBotId = typeof input.source_bot_id === 'string' && input.source_bot_id.trim()
      ? input.source_bot_id.trim()
      : (actor?.kind === 'bot' ? actor.id : null);

    const blockedBy = Array.isArray(input.blocked_by)
      ? input.blocked_by.map(x => cleanStr(String(x), 140)).filter(Boolean).slice(0, 8)
      : [];
    const abandonIf = Array.isArray(input.abandon_if)
      ? input.abandon_if.map(x => cleanStr(String(x), 140)).filter(Boolean).slice(0, 8)
      : [];
    const linkedGoalId = typeof input.linked_goal_id === 'string' && input.linked_goal_id.trim() ? input.linked_goal_id.trim() : null;
    const mandateRef = typeof input.mandate_ref === 'string' && input.mandate_ref.trim() ? input.mandate_ref.trim() : null;
    const decisionId = typeof input.decision_id === 'string' && input.decision_id.trim() ? input.decision_id.trim() : null;
    const tensionId = typeof input.tension_id === 'string' && input.tension_id.trim() ? input.tension_id.trim() : null;

    const saved = this.store.transaction(() => {
      const evSig = evidenceRefs.map(e => `${e.kind}:${e.id}`).sort().join('|');
      // Prevent dismissed ideas from reappearing merely by renaming their title on the same subject & evidence!
      const dismissedMatch = this.store.list(ideaRecords).find(item => {
        if (item.status !== 'dismissed') return false;
        if (item.subject !== subject || (item.room_id || null) !== roomId) return false;
        const itemSig = (item.evidence_refs || []).map(e => `${e.kind}:${e.id}`).sort().join('|');
        return !evSig || itemSig === evSig;
      });
      if (dismissedMatch) {
        return dismissedMatch;
      }
      const existing = this.store.list(ideaRecords).find(item => {
        if (item.status === 'dismissed') return false;
        if (item.subject !== subject || (item.room_id || null) !== roomId) return false;
        if (evSig) {
          const itemSig = (item.evidence_refs || []).map(e => `${e.kind}:${e.id}`).sort().join('|');
          if (itemSig === evSig) return true;
        }
        return item.title.toLowerCase() === title.toLowerCase();
      });
      if (existing) {
        const { merged } = mergeEvidenceRefs(existing.evidence_refs || [], evidenceRefs);
        return this.store.save(ideaRecords, {
          id: existing.id,
          summary,
          visibility: (existing.visibility === 'domain_private' || visibility === 'domain_private') ? 'domain_private' : 'shared_signal',
          ...(suggestedAction ? { suggested_action: suggestedAction } : {}),
          ...(blockedBy.length ? { blocked_by: blockedBy } : {}),
          ...(abandonIf.length ? { abandon_if: abandonIf } : {}),
          ...(linkedGoalId ? { linked_goal_id: linkedGoalId } : {}),
          ...(mandateRef ? { mandate_ref: mandateRef } : {}),
          ...(decisionId ? { decision_id: decisionId } : {}),
          ...(tensionId ? { tension_id: tensionId } : {}),
          evidence_refs: merged,
          updated_at: nowIso,
        });
      }
      return this.store.save(ideaRecords, {
        id: `idea_${randomUUID()}`,
        kind: 'idea',
        source_bot_id: sourceBotId,
        domain,
        room_id: roomId,
        visibility,
        subject,
        title,
        summary,
        evidence_refs: evidenceRefs,
        suggested_action: suggestedAction || null,
        blocked_by: blockedBy,
        abandon_if: abandonIf,
        linked_goal_id: linkedGoalId,
        mandate_ref: mandateRef,
        ...(decisionId ? { decision_id: decisionId } : {}),
        ...(tensionId ? { tension_id: tensionId } : {}),
        status: 'open',
        snoozed_until: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
    });
    this.emit('field', { action: 'idea', id: saved.id });
    return { ...saved, kind: 'idea' };
  }

  actOnIdea(id, action, { snoozeHours = 24, dispatchedRoomId = null, dispatchedMessageId = null, linkedGoalId = null, mandateRef = null, reason = null, actor = null, archivedBySystem = false } = {}) {
    const current = this.getIdea(id);
    if (!current) reject('idea_not_found', `Idea not found: ${id}`, 404);
    const cleanAction = String(action || '').trim().toLowerCase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let patch;
    if (cleanAction === 'adopt' || cleanAction === 'adopted') {
      patch = {
        id: current.id,
        status: 'adopted',
        snoozed_until: null,
        acted_at: nowIso,
        acted_by: actor || { kind: 'user', id: 'user' },
        updated_at: nowIso,
        ...(dispatchedRoomId ? { dispatched_room_id: dispatchedRoomId } : {}),
        ...(dispatchedMessageId ? { dispatched_message_id: dispatchedMessageId } : {}),
        ...(linkedGoalId ? { linked_goal_id: linkedGoalId } : {}),
        ...(mandateRef ? { mandate_ref: mandateRef } : {}),
      };
    } else if (cleanAction === 'dismiss' || cleanAction === 'dismissed') {
      const dismissSource = archivedBySystem || (actor && actor.kind !== 'user') ? 'system_cleanup' : 'user';
      patch = {
        id: current.id,
        status: 'dismissed',
        dismiss_source: dismissSource,
        ...(reason ? { dismiss_reason: cleanStr(redactText(String(reason))) } : {}),
        acted_by: actor || (dismissSource === 'system_cleanup' ? { kind: 'platform', id: 'platform' } : { kind: 'user', id: 'user' }),
        snoozed_until: null,
        acted_at: nowIso,
        updated_at: nowIso,
      };
    } else if (cleanAction === 'snooze' || cleanAction === 'snoozed') {
      const hours = Math.max(1, Math.min(24 * 14, Number(snoozeHours) || 24));
      patch = {
        id: current.id,
        status: 'snoozed',
        snoozed_until: new Date(nowMs + hours * 3_600_000).toISOString(),
        acted_by: actor || { kind: 'user', id: 'user' },
        updated_at: nowIso,
      };
    } else if (cleanAction === 'reopen' || cleanAction === 'open') {
      patch = { id: current.id, status: 'open', snoozed_until: null, dismiss_source: null, dismiss_reason: null, updated_at: nowIso };
    } else {
      reject('invalid_arguments', 'action must be adopt, dismiss, snooze, or reopen');
    }
    const saved = this.store.save(ideaRecords, patch);
    this.emit('field', { action: `idea_${saved.status}`, id: saved.id });
    return { ...saved, kind: 'idea' };
  }

  listIdeas({ actor = { kind: 'user', id: 'user' }, platform = null, status = null, room_id = null, includeClosed = false } = {}) {
    const nowMs = Date.now();
    return this.store.list(ideaRecords)
      .filter(item => {
        if (room_id && item.room_id !== room_id) return false;
        if (!this.canReadIdea(item, actor, platform)) return false;
        if (status) return item.status === status;
        if (includeClosed) return true;
        if (item.status === 'open') return true;
        if (item.status === 'snoozed' && item.snoozed_until && Date.parse(item.snoozed_until) <= nowMs) return true;
        return false;
      })
      .map(item => ({ ...item, kind: 'idea' }))
      .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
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
