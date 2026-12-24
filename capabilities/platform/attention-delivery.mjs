import { redactText } from '../shared/redaction.mjs';
import { assertRevision, reject } from './contract.mjs';
import { ACTIVE_STATUSES, tensionRecords, cleanStr, STEP_STATUSES, normalizeArtifactRefs } from './attention-values.mjs';

export function claimDelivery(field, id, revision, actor) {
  if (!actor || actor.kind !== 'bot') reject('claim_forbidden', 'Only a Bot can claim delivery_owner', 403);
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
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
    return field.store.save(tensionRecords, {
      id: current.id,
      delivery_owner: actor.id,
      status: 'active',
      revision: current.revision + 1,
      updated_at: new Date().toISOString(),
    });
  });
  field.emit('field', { action: 'claim_delivery', id: saved.id });
  return field.projectTension(saved);
}

export function releaseDelivery(field, id, revision, actor) {
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
    if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
    if (revision !== undefined) assertRevision(current.revision, revision);
    if (actor.kind === 'bot' && current.delivery_owner && current.delivery_owner !== actor.id) {
      reject('release_forbidden', `Only current delivery_owner (${current.delivery_owner}) can release delivery ownership`, 403);
    }
    return field.store.save(tensionRecords, {
      id: current.id,
      delivery_owner: null,
      status: ACTIVE_STATUSES.has(current.status) ? 'open' : current.status,
      revision: current.revision + 1,
      updated_at: new Date().toISOString(),
    });
  });
  field.emit('field', { action: 'release_delivery', id: saved.id });
  return field.projectTension(saved);
}

export function transferDelivery(field, id, revision, actor, toBotId) {
  const targetId = cleanStr(toBotId, 160);
  if (!targetId) reject('invalid_arguments', 'to_bot_id is required for transfer_delivery');
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
    if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
    if (!ACTIVE_STATUSES.has(current.status)) reject('tension_closed', `Tension is already ${current.status}`, 409);
    if (revision !== undefined) assertRevision(current.revision, revision);
    if (actor.kind === 'bot' && current.delivery_owner && current.delivery_owner !== actor.id) {
      reject('transfer_forbidden', `Only current delivery_owner (${current.delivery_owner}) can transfer delivery ownership`, 403);
    }
    const targetBot = field.store.get('platform-bots', targetId);
    if (!targetBot || targetBot.archivedAt) reject('bot_not_found', `Target Bot not available: ${targetId}`, 404);
    if (current.room_id) {
      const targetRoom = field.store.get('rooms', current.room_id);
      if (!targetRoom || targetRoom.archivedAt || !Array.isArray(targetRoom.members) || !targetRoom.members.includes(targetId)) {
        reject('transfer_forbidden', `Target Bot "${targetId}" is not an active member of Room "${current.room_id}"`, 403);
      }
    }
    return field.store.save(tensionRecords, {
      id: current.id,
      delivery_owner: targetId,
      owner_hint: targetId,
      status: 'active',
      revision: current.revision + 1,
      updated_at: new Date().toISOString(),
    });
  });
  field.emit('field', { action: 'transfer_delivery', id: saved.id, to_bot_id: targetId });
  return field.projectTension(saved);
}

export function claimStep(field, id, stepKey, actor, { revision } = {}) {
  if (!actor || actor.kind !== 'bot') reject('claim_forbidden', 'Only a Bot can claim a sub-step', 403);
  const key = cleanStr(stepKey, 80);
  if (!key) reject('invalid_arguments', 'step_key is required for claim_step');
  const nowIso = new Date().toISOString();
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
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
    return field.store.save(tensionRecords, {
      id: current.id,
      contributions: list,
      revision: current.revision + 1,
      updated_at: nowIso,
    });
  });
  field.emit('field', { action: 'claim_step', id: saved.id, step_key: key });
  return field.projectTension(saved);
}

export function contributeStep(field, id, stepKey, actor, { summary = '', artifact_refs = [], status = 'done', revision } = {}) {
  if (!actor || actor.kind !== 'bot') reject('contribute_forbidden', 'Only a Bot can contribute a sub-step', 403);
  const key = cleanStr(stepKey, 80);
  if (!key) reject('invalid_arguments', 'step_key is required for contribute_step');
  const cleanStatus = STEP_STATUSES.has(status) ? status : 'done';
  const cleanSummary = cleanStr(summary, 500);
  const refs = normalizeArtifactRefs(artifact_refs);
  const nowIso = new Date().toISOString();

  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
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
    return field.store.save(tensionRecords, {
      id: current.id,
      contributions: list,
      ...(cleanStatus === 'done' ? { last_progress_at: nowIso } : {}),
      revision: current.revision + 1,
      updated_at: nowIso,
    });
  });
  field.emit('field', { action: 'contribute_step', id: saved.id, step_key: key });
  return field.projectTension(saved);
}

export function resolveTension(field, id, revision, actor, resolution = '') {
  const nowIso = new Date().toISOString();
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
    if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
    if (current.status === 'resolved') return current;
    if (revision !== undefined) assertRevision(current.revision, revision);
    // Enforce split-lock invariant: non-delivery_owner cannot close a tension that has a deliverable or another delivery_owner.
    if (actor?.kind === 'bot') {
      if (current.delivery_owner && current.delivery_owner !== actor.id) {
        reject('resolve_forbidden', `Only delivery_owner (${current.delivery_owner}) can resolve this tension. Use summon_manage_field(action:"contribute_step") to submit your partial contribution instead.`, 403, {
          delivery_owner: current.delivery_owner,
        });
      }
      if (current.deliverable && !current.delivery_owner) {
        reject('delivery_owner_required', 'This tension has a user deliverable; claim_delivery first if you are completing the final deliverable, or use contribute_step for partial work.', 409, {
          deliverable: current.deliverable,
        });
      }
    }
    return field.store.save(tensionRecords, {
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
  field.emit('field', { action: 'resolve', id: saved.id });
  return field.projectTension(saved);
}

export function dismissTension(field, id, revision, actor, reason = '') {
  const nowIso = new Date().toISOString();
  const dismissSource = (!actor || actor.kind === 'user') ? 'user' : 'system';
  const saved = field.store.transaction(() => {
    const current = field.getTension(id);
    if (!current) reject('tension_not_found', `Tension not found: ${id}`, 404);
    if (current.status === 'dismissed') return current;
    if (revision !== undefined) assertRevision(current.revision, revision);
    return field.store.save(tensionRecords, {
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
  field.emit('field', { action: 'dismiss', id: saved.id });
  return field.projectTension(saved);
}
