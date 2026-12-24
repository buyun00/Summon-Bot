import { randomUUID } from 'node:crypto';
import { redactText } from '../shared/redaction.mjs';
import { reject } from './contract.mjs';
import { ideaRecords, mergeEvidenceRefs, cleanStr, normalizeEvidenceRefs } from './attention-values.mjs';

export function recordIdea(field, input, actor = { kind: 'platform', id: 'platform' }) {
  const { evidenceRefs, sourceBotId, domain, roomId, visibility, subject, title, summary, suggestedAction, blockedBy, abandonIf, linkedGoalId, mandateRef, decisionId, tensionId, nowIso } = normalizeIdea(field, input, actor);

  const saved = field.store.transaction(() => {
    const evSig = evidenceRefs.map(e => `${e.kind}:${e.id}`).sort().join('|');
    // Prevent dismissed ideas from reappearing merely by renaming their title on the same subject & evidence!
    const dismissedMatch = field.store.list(ideaRecords).find(item => {
      if (item.status !== 'dismissed') return false;
      if (item.subject !== subject || (item.room_id || null) !== roomId) return false;
      const itemSig = (item.evidence_refs || []).map(e => `${e.kind}:${e.id}`).sort().join('|');
      return !evSig || itemSig === evSig;
    });
    if (dismissedMatch) {
      return dismissedMatch;
    }
    const existing = field.store.list(ideaRecords).find(item => {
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
      return field.store.save(ideaRecords, {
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
    return field.store.save(ideaRecords, {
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
  field.emit('field', { action: 'idea', id: saved.id });
  return { ...saved, kind: 'idea' };
}

export function actOnIdea(field, id, action, { snoozeHours = 24, dispatchedRoomId = null, dispatchedMessageId = null, linkedGoalId = null, mandateRef = null, reason = null, actor = null, archivedBySystem = false } = {}) {
  const current = field.getIdea(id);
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
  const saved = field.store.save(ideaRecords, patch);
  field.emit('field', { action: `idea_${saved.status}`, id: saved.id });
  return { ...saved, kind: 'idea' };
}

export function listIdeas(field, { actor = { kind: 'user', id: 'user' }, platform = null, status = null, room_id = null, includeClosed = false } = {}) {
  const nowMs = Date.now();
  return field.store.list(ideaRecords)
    .filter(item => {
      if (room_id && item.room_id !== room_id) return false;
      if (!field.canReadIdea(item, actor, platform)) return false;
      if (status) return item.status === status;
      if (includeClosed) return true;
      if (item.status === 'open') return true;
      if (item.status === 'snoozed' && item.snoozed_until && Date.parse(item.snoozed_until) <= nowMs) return true;
      return false;
    })
    .map(item => ({ ...item, kind: 'idea' }))
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
}

function normalizeIdea(field, input, actor) {
  const title = cleanStr(input.title, 120);
  const summary = cleanStr(input.summary, 600);
  if (!title || !summary) reject('invalid_idea', 'Idea requires non-empty title and summary');
  const domain = cleanStr(input.domain || 'team.reflect', 40) || 'team.reflect';
  const subject = cleanStr(input.subject || title.toLowerCase(), 160);
  const roomId = typeof input.room_id === 'string' && input.room_id.trim() ? input.room_id.trim() : null;
  const isDirectRoom = Boolean(roomId && field?.store?.get?.('rooms', roomId)?.mode === 'direct');
  const defaultVisibility = (domain === 'personal.rhythm' || isDirectRoom) ? 'domain_private' : 'shared_signal';
  const visibility = input.visibility === 'shared_signal'
    ? 'shared_signal'
    : (input.visibility === 'domain_private' ? 'domain_private' : defaultVisibility);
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
  return { evidenceRefs, sourceBotId, domain, roomId, visibility, subject, title, summary, suggestedAction, blockedBy, abandonIf, linkedGoalId, mandateRef, decisionId, tensionId, nowIso };
}
