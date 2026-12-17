import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimRecords, cleanShort, decayWeight, openQuestionRecords, redactText, workCaseRecords } from './cognition-store.mjs';
import { isCorrectionOrStopMessage, isLowSignalNudgeMessage, resolveGoalOrigins } from './cognition-origin.mjs';
import { reject } from './contract.mjs';
import { sessionResourcesDir } from './session-work.mjs';

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function beforeCutoff(iso, asOfMs) {
  if (asOfMs == null) return true;
  if (!iso) return false;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms <= asOfMs;
}

export class CognitionResolver {
  constructor({ platform, cognitionStore }) {
    this.platform = platform;
    this.cognitionStore = cognitionStore;
    this.sessionTokens = new Map(); // token -> binding
    this.tokensBySession = new Map(); // sessionId -> Set<token>
  }

  // ==================== Access & Scope Intersection ====================

  canActorReadRoom(actor, roomId) {
    if (!roomId) return true;
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (actor.kind !== 'bot') return false;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return false;
    return Array.isArray(room.members) && room.members.includes(actor.id);
  }

  canAccessClaim(claim, { actor, roomId = null, allowCrossRoom = true } = {}) {
    if (!claim || claim.status !== 'active') return false;
    const srcRoom = claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : null);
    if (srcRoom && !this.canActorReadRoom(actor, srcRoom)) return false;
    if (srcRoom && roomId && srcRoom !== roomId) {
      if (!allowCrossRoom) return false;
      if (claim.visibility !== 'shared_signal' && !claim.allowed_reuse) return false;
    }
    return true;
  }

  canAccessWorkCase(wc, { actor, roomId = null, allowCrossRoom = true } = {}) {
    if (!wc || wc.deleted) return false;
    if (wc.room_id && !this.canActorReadRoom(actor, wc.room_id)) {
      return wc.visibility === 'shared_signal' && allowCrossRoom;
    }
    if (wc.room_id && roomId && wc.room_id !== roomId) {
      // Being a member of both rooms does NOT allow leaking private room work cases across rooms!
      return allowCrossRoom && (wc.visibility === 'shared_signal' || wc.allowed_reuse === true);
    }
    return true;
  }

  // ==================== Instructions, Facts & Preferences (Section 5.1) ====================

  resolveEffectiveInstructions({ actor = { kind: 'user', id: 'user' }, roomId = null, goalId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    const all = this.cognitionStore.store.list(claimRecords).filter(c => {
      if (c.status !== 'active' || c.claim_type !== 'instruction') return false;
      if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
      if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
      if (c.valid_from && Date.parse(c.valid_from) > nowMs) return false;
      if (!this.canAccessClaim(c, { actor, roomId })) return false;
      // Scope applicability: global, matching room, or matching goal
      if (c.scope?.kind === 'global') return true;
      if (c.scope?.kind === 'room') return roomId && c.scope.id === roomId;
      if (c.scope?.kind === 'goal') return goalId && c.scope.id === goalId;
      return false;
    });

    // Specificity resolution: goal > room > global (local exception overrides same-subject global WITHOUT mutating global!)
    const rankOf = c => (c.scope?.kind === 'goal' ? 3 : c.scope?.kind === 'room' ? 2 : 1);
    const bySubject = new Map();
    for (const c of all) {
      const subj = c.subject.toLowerCase();
      const prev = bySubject.get(subj);
      if (!prev
        || rankOf(c) > rankOf(prev)
        || (rankOf(c) === rankOf(prev) && String(c.observed_at || c.updated_at || '') > String(prev.observed_at || prev.updated_at || ''))) {
        bySubject.set(subj, c);
      }
    }
    return [...bySubject.values()].sort((a, b) => rankOf(b) - rankOf(a));
  }

  resolvePreferences({ actor = { kind: 'user', id: 'user' }, roomId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    return this.cognitionStore.store.list(claimRecords)
      .filter(c => {
        if (c.status !== 'active' || c.claim_type !== 'preference') return false;
        if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
        if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
        return this.canAccessClaim(c, { actor, roomId });
      })
      .map(c => ({
        id: c.id,
        subject: c.subject,
        scope: c.scope,
        proposition: c.proposition,
        estimate: c.bayesian?.unknown ? null : (c.bayesian?.estimate ?? c.confidence ?? null),
        unknown: Boolean(c.bayesian?.unknown || c.confidence == null),
        auto_apply_paused: Boolean(c.auto_apply_paused),
        sample_bias: c.sample_bias || c.bayesian?.sample_bias || null,
        positive_count: (c.positive_evidence || []).filter(e => e.independent !== false).length,
        negative_count: (c.negative_evidence || []).filter(e => e.independent !== false).length,
        consecutive_misses: c.consecutive_misses || 0,
      }));
  }

  // ==================== Task-Scoped Retrieval A_task(m, q) (Section 5.2) ====================

  resolveForQuery({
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
    const ftsHits = query ? this.cognitionStore.searchFts(query, { limit: 40 }) : [];
    const ftsRankByKey = new Map();
    ftsHits.forEach((hit, idx) => {
      ftsRankByKey.set(`${hit.record_kind}:${hit.record_id}`, Math.max(0.15, 1 - idx * 0.03));
    });

    const queryLower = String(query || '').toLowerCase();
    const scoredClaims = [];
    const counterexamples = [];

    for (const c of this.cognitionStore.store.list(claimRecords)) {
      if (c.status !== 'active') continue;
      if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) continue;
      if (c.valid_until && Date.parse(c.valid_until) <= nowMs) continue;
      if (!this.canAccessClaim(c, { actor, roomId, allowCrossRoom })) continue;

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
        proposition: c.proposition,
        confidence: c.confidence,
        auto_apply_paused: Boolean(c.auto_apply_paused),
        sample_bias: c.sample_bias || null,
        evidence_count: (c.positive_evidence || []).length + (c.negative_evidence || []).length,
        evidence_refs: [...(c.positive_evidence || []).slice(-3), ...(c.negative_evidence || []).slice(-3)],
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

    const scoredCases = [];
    for (const wc of this.cognitionStore.store.list(workCaseRecords)) {
      if (wc.deleted) continue;
      if (!beforeCutoff(wc.created_at, asOfMs)) continue;
      if (!this.canAccessWorkCase(wc, { actor, roomId, allowCrossRoom })) continue;
      const sameGoal = goalId && wc.goal_id === goalId;
      const ftsScore = ftsRankByKey.get(`${workCaseRecords}:${wc.id}`) || 0;
      const tagOverlap = (wc.capability_tags || []).filter(t => tagSet.has(String(t).toLowerCase())).length;
      if (!sameGoal && ftsScore === 0 && tagOverlap === 0) continue;

      const canReadRaw = this.canActorReadRoom(actor, wc.room_id);
      const rejectedVersions = Array.isArray(wc.rejected_versions) ? wc.rejected_versions.slice(-3) : [];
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
        ...(wc.original_request_snapshot?.text ? { original_request_preview: cleanShort(wc.original_request_snapshot.text, 180) } : {}),
        ...(rejectedVersions.length ? {
          rejected_versions: rejectedVersions.map(rv => ({
            version: rv.artifact_version,
            chosen_direction: rv.chosen_direction || null,
            rejection_reason: rv.rejection_reason,
            ...(rv.follow_up_change ? { follow_up_change: rv.follow_up_change } : {}),
          })),
        } : {}),
        feedback_summary: (wc.user_feedback || []).slice(-3).map(f => `[${f.aspect}/${f.polarity}] ${f.summary}`),
        score: Number(score.toFixed(4)),
        why_relevant: [
          ...(sameGoal ? ['same_goal'] : []),
          ...(ftsScore > 0 ? ['fts_match'] : []),
          ...(tagOverlap > 0 ? ['capability_tag_match'] : []),
          ...(rejectedVersions.length ? ['has_rejected_versions'] : []),
        ],
      });
    }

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
      instructions: this.resolveEffectiveInstructions({ actor, roomId, goalId, asOf }),
      claims: fit(selectedClaims),
      counterexamples: fit(selectedCounters),
      related_cases: fit(selectedCases),
      as_of: asOf || new Date().toISOString(),
    };
  }

  // ==================== Worker Primary-Source Packet (Section 3.4 / R01 & R02) ====================

  assembleWorkerPacket({
    actor,
    session = null,
    task = null,
    roomId = null,
    goalRevision = null,
    asOf = null,
    budgetChars = 6000,
    attachmentOffset = 0,
    attachmentLimit = 12,
  } = {}) {
    const targetRoomId = roomId || task?.room_id || session?.origin_room?.id || null;
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const canReadRoom = targetRoomId ? this.canActorReadRoom(actor, targetRoomId) : false;

    const user_originals = [];
    const upstream_suggestions = [];
    const allAttachmentRefs = [];
    const unavailable_refs = [];
    let trigger_message = null;
    let goal_origin_message_id = null;
    let original_request_gap = false;
    let original_request_gap_reason = null;

    if (canReadRoom && this.platform.room) {
      let messages = [];
      try {
        messages = this.platform.room.messages(targetRoomId, actor?.kind === 'bot' ? actor.id : 'user') || [];
      } catch {
        messages = [];
      }
      const originResolution = resolveGoalOrigins(this.platform.store, {
        roomId: targetRoomId,
        originMessageId: task?.origin_message_id || session?.origin_message_id || null,
        triggerMessageId: session?.trigger_message_id || task?.trigger_message_id || session?.origin_message_id || null,
        task,
        session,
        asOfMs,
        messages,
      });
      goal_origin_message_id = originResolution.goal_origin_message_id;
      original_request_gap = originResolution.original_request_gap;
      original_request_gap_reason = originResolution.gap_reason;
      if (originResolution.trigger_message) {
        const tm = originResolution.trigger_message;
        trigger_message = {
          message_id: tm.id,
          sender_id: tm.senderId || 'user',
          seq: tm.sequence ?? null,
          created_at: tm.createdAt || null,
          is_nudge_or_ping: tm.senderId === 'user' && isLowSignalNudgeMessage(tm.content || ''),
          text: redactText(tm.content || '', 600),
        };
      }
      const windowMsgs = originResolution.window_messages;

      for (const m of windowMsgs) {
        if (Array.isArray(m.attachments)) {
          for (const att of m.attachments) {
            if (att?.id) {
              allAttachmentRefs.push({
                kind: 'file',
                id: att.id,
                name: att.name || att.id,
                mimeType: att.mimeType || 'application/octet-stream',
                message_id: m.id,
                sender_id: m.senderId,
                unavailable: Boolean(att.unavailable),
              });
            }
          }
        }
        if (m.senderId === 'user') {
          const isNudge = isLowSignalNudgeMessage(m.content || '') && !(Array.isArray(m.attachments) && m.attachments.length) && !m.promptResponse;
          // Exclude pure "?" / progress-nudge messages from displacing substantive user_originals when substantive originals exist.
          if (isNudge && goal_origin_message_id && m.id !== goal_origin_message_id) continue;
          user_originals.push({
            message_id: m.id,
            seq: m.sequence ?? null,
            created_at: m.createdAt || null,
            is_goal_origin: m.id === goal_origin_message_id,
            ...(isCorrectionOrStopMessage(m) ? { is_correction: true } : {}),
            text: redactText(m.content || '', 1200),
            ...(m.promptResponse ? { prompt_response: m.promptResponse } : {}),
            ...(Array.isArray(m.attachments) && m.attachments.length ? { attachment_ids: m.attachments.map(a => a.id) } : {}),
          });
        } else if (m.senderId && m.senderId !== 'system') {
          const text = redactText(m.content || m.details || '', 600);
          if (text) {
            upstream_suggestions.push({
              message_id: m.id,
              sender_id: m.senderId,
              sender_name: m.senderName || m.senderId,
              created_at: m.createdAt || null,
              non_binding_suggestion: true,
              text,
            });
          }
        }
      }
    } else if (targetRoomId && !canReadRoom) {
      unavailable_refs.push({ kind: 'room', id: targetRoomId, reason: 'access_denied' });
      original_request_gap = true;
      original_request_gap_reason = 'room_access_denied';
    }

    // Check explicitly requested session resource_refs (both file AND workspace_file) for pagination & denied/missing items
    const sessionRefs = Array.isArray(session?.resource_refs) ? session.resource_refs : [];
    const seenAtt = new Set(allAttachmentRefs.map(a => a.kind === 'workspace_file' ? `wf:${a.workspace_id}:${a.path}` : `f:${a.id}`));
    for (const ref of sessionRefs) {
      if (ref?.kind === 'file' && ref.id && !seenAtt.has(`f:${ref.id}`)) {
        const readable = this.platform.canReadReference(ref, { actor, session });
        if (!readable) {
          unavailable_refs.push({ kind: 'file', id: ref.id, reason: 'access_denied' });
        } else {
          const stored = this.platform.files?.get?.(ref.id) || this.platform.attachments?.find?.(ref.id);
          if (!stored) {
            unavailable_refs.push({ kind: 'file', id: ref.id, reason: 'not_found' });
          } else {
            allAttachmentRefs.push({
              kind: 'file',
              id: ref.id,
              name: stored.name || ref.id,
              mimeType: stored.mimeType || 'application/octet-stream',
              unavailable: false,
            });
            seenAtt.add(`f:${ref.id}`);
          }
        }
      } else if (ref?.kind === 'workspace_file' && ref.workspace_id && ref.path && !seenAtt.has(`wf:${ref.workspace_id}:${ref.path}`)) {
        const readable = this.platform.canReadReference(ref, { actor, session });
        if (!readable) {
          unavailable_refs.push({ kind: 'workspace_file', workspace_id: ref.workspace_id, path: ref.path, reason: 'access_denied' });
        } else {
          allAttachmentRefs.push({
            kind: 'workspace_file',
            id: `${ref.workspace_id}:${ref.path}`,
            workspace_id: ref.workspace_id,
            path: ref.path,
            name: ref.path.split(/[\\/]/).pop() || ref.path,
            mimeType: 'application/octet-stream',
            unavailable: false,
          });
          seenAtt.add(`wf:${ref.workspace_id}:${ref.path}`);
        }
      }
    }

    const totalAttachments = allAttachmentRefs.length;
    const safeOffset = Math.max(0, Number(attachmentOffset) || 0);
    const safeLimit = Math.max(1, Math.min(24, Number(attachmentLimit) || 12));
    const attachmentBatch = allAttachmentRefs.slice(safeOffset, safeOffset + safeLimit).map(att => {
      if (att.unavailable) {
        unavailable_refs.push({ kind: att.kind, id: att.id, name: att.name, reason: 'file_unavailable' });
        return { ...att, readable: false, reason: 'file_unavailable' };
      }
      const refCheck = att.kind === 'workspace_file'
        ? { kind: 'workspace_file', workspace_id: att.workspace_id, path: att.path }
        : { kind: 'file', id: att.id };
      const ok = this.platform.canReadReference(refCheck, { actor, session });
      if (!ok) {
        unavailable_refs.push({ kind: att.kind, id: att.id, name: att.name, reason: 'access_denied' });
        return { ...att, readable: false, reason: 'access_denied' };
      }
      return { ...att, readable: true };
    });

    const queryText = [task?.title, task?.done_criteria, session?.work_summary, user_originals.at(-1)?.text].filter(Boolean).join(' ');
    const resolved = this.resolveForQuery({
      actor,
      roomId: targetRoomId,
      goalId: task?.id || null,
      query: queryText,
      capabilityTags: task?.capability_tags || [],
      asOf,
      budgetChars: Math.max(1200, Math.floor(budgetChars * 0.5)),
    });

    // Strict per-question room & visibility check: never leak private questions from other rooms when targetRoomId is null!
    const openQuestions = this.cognitionStore.listOpenQuestions({
      status: ['open', 'waiting'],
      ...(targetRoomId ? { room_id: targetRoomId } : {}),
    })
      .filter(q => {
        if (!targetRoomId) return q.visibility === 'shared_signal';
        if (q.room_id && q.room_id !== targetRoomId) return false;
        return !q.room_id || this.canActorReadRoom(actor, q.room_id);
      })
      .slice(0, 6)
      .map(q => ({ id: q.id, decision_impact: q.decision_impact, unresolved_reason: q.unresolved_reason }));

    // P4.3: Structured Section 6 handoff layers (validated direction, unsettled choices, rejected approaches, first feedback point)
    const roomDecisions = targetRoomId
      ? (this.cognitionStore.listDecisions({ room_id: targetRoomId, limit: 24 }) || [])
          .filter(d => d && d.decision_type === 'proposal' && (!d.goal_id || !task?.id || d.goal_id === task.id))
      : [];
    const validated_direction = roomDecisions
      .filter(d => ['approved', 'revised'].includes(d.proposal_status))
      .slice(0, 6)
      .map(d => ({
        decision_id: d.id,
        status: d.proposal_status,
        choice: d.ai_introduced_choice || d.chosen_option,
        impact_scope: d.impact_scope || 'broad_engineering',
        ...(d.public_message_id ? { public_message_id: d.public_message_id } : {}),
      }));
    const unsettled_choices = roomDecisions
      .filter(d => ['pending_review', 'contested'].includes(d.proposal_status))
      .slice(0, 6)
      .map(d => ({
        decision_id: d.id,
        status: d.proposal_status,
        choice: d.ai_introduced_choice || d.chosen_option,
        impact_scope: d.impact_scope || 'broad_engineering',
        ...(Array.isArray(d.affected_operations) && d.affected_operations.length ? { affected_operations: d.affected_operations } : {}),
        ...(Array.isArray(d.objections) && d.objections.length
          ? { objections: d.objections.slice(-3).map(o => ({ by: o.bot_id || o.actor_kind, impact: o.impact, alternative: o.alternative || null })) }
          : {}),
      }));
    const rejected_approaches = [
      ...roomDecisions
        .filter(d => d.proposal_status === 'rejected')
        .slice(0, 4)
        .map(d => ({
          source: 'rejected_proposal',
          decision_id: d.id,
          choice: d.ai_introduced_choice || d.chosen_option,
          reason: d.independent_feedback?.at(-1)?.summary || d.objections?.at(-1)?.impact || '用户或评审否决',
        })),
      ...resolved.related_cases.flatMap(rc => (Array.isArray(rc.rejected_versions) ? rc.rejected_versions : []).map(rv => ({
        source: 'rejected_artifact_version',
        case_id: rc.id,
        version: rv.version,
        choice: rv.chosen_direction || rc.title,
        reason: rv.rejection_reason,
        ...(rv.follow_up_change ? { follow_up_change: rv.follow_up_change } : {}),
      }))).slice(0, 6),
    ];
    const first_feedback_point = session?.first_feedback_point || task?.first_feedback_point || null;

    // Preserve goal-defining origin + all corrections + most recent user requirements so long threads never lose original intent or rejections!
    let compactOriginals = user_originals;
    if (user_originals.length > 16) {
      const mustKeep = new Set();
      for (let i = 0; i < Math.min(2, user_originals.length); i++) mustKeep.add(i);
      for (let i = 0; i < user_originals.length; i++) {
        if (user_originals[i].is_goal_origin || user_originals[i].is_correction) mustKeep.add(i);
      }
      for (let i = Math.max(0, user_originals.length - 10); i < user_originals.length; i++) mustKeep.add(i);
      compactOriginals = [...mustKeep].sort((a, b) => a - b).map(i => user_originals[i]);
    }

    return {
      schema: 'summon.primary_source_packet.v1',
      goal_id: task?.id || null,
      goal_revision: goalRevision ?? task?.goal_revision ?? 1,
      room_id: canReadRoom ? targetRoomId : null,
      generated_at: new Date().toISOString(),
      goal_origin_message_id,
      ...(trigger_message ? { trigger_message } : {}),
      original_request_gap,
      ...(original_request_gap_reason ? { original_request_gap_reason } : {}),
      user_originals: compactOriginals,
      user_originals_total: user_originals.length,
      user_originals_truncated: user_originals.length > compactOriginals.length,
      _all_user_originals: user_originals,
      active_constraints: [
        ...(Array.isArray(task?.active_constraints) ? task.active_constraints : []),
        ...resolved.instructions.map(i => ({
          claim_id: i.id,
          scope: i.scope,
          subject: i.subject,
          text: i.proposition,
          observed_at: i.observed_at,
        })),
      ],
      ...(validated_direction.length ? { validated_direction } : {}),
      ...(unsettled_choices.length ? { unsettled_choices } : {}),
      ...(rejected_approaches.length ? { rejected_approaches } : {}),
      ...(first_feedback_point ? { first_feedback_point } : {}),
      upstream_suggestions: upstream_suggestions.slice(-10),
      open_items: openQuestions,
      counterexamples: resolved.counterexamples,
      related_cases: resolved.related_cases,
      attachments: {
        total: totalAttachments,
        offset: safeOffset,
        limit: safeLimit,
        has_more: safeOffset + safeLimit < totalAttachments,
        next_offset: safeOffset + safeLimit < totalAttachments ? (safeOffset + safeLimit) : null,
        items: attachmentBatch,
      },
      unavailable_refs,
      delivery_guidance: '回传结果时不仅回报命令成功或退出码 0，还须说明实际观察到的效果、已知缺口及仍待群里或用户判断的地方；如发现任务书本身与用户原话或已否决做法冲突，直接标出并优先改掉受影响部分。',
      grounding_note: 'user_originals 和 active_constraints 为用户一手原始需求与生效约束；validated_direction 为已认可方向，unsettled_choices 为尚未最终确定的选择，rejected_approaches 为历史被否决做法；upstream_suggestions 仅为上游 Bot 建议，如与一手原件或否定记录冲突须以用户原话与实际核查为准。若 attachments.has_more 为 true，可通过认知回查通道按 offset 分批获取其余附件，禁止跳过未读材料宣称已核对。',
    };
  }

  writeSessionSnapshotFile(session, packet) {
    if (!session?.id || !packet) return null;
    try {
      const dir = sessionResourcesDir(this.platform.dataRoot, session.id);
      mkdirSync(dir, { recursive: true });
      const rev = packet.goal_revision || 1;
      const jsonPath = join(dir, `primary-source-packet-g${rev}.json`);
      const { _all_user_originals: _omit, ...serializable } = packet;
      writeFileSync(jsonPath, JSON.stringify(serializable, null, 2) + '\n', 'utf8');
      return { path: jsonPath, goal_revision: rev };
    } catch {
      return null;
    }
  }

  // ==================== Session-Scoped Read-Only Cognition Query Token (Section 3.4 / R02) ====================

  issueSessionQueryToken({ session, actor, goalId = null, goalRevision = 1, roomId = null, stopEpoch = 0, ttlMs = 2 * 3_600_000 }) {
    if (!session?.id || !actor) return null;
    const token = randomBytes(24).toString('hex');
    const nowMs = Date.now();
    const binding = {
      token,
      session_id: session.id,
      actor: { kind: actor.kind, id: actor.id },
      room_id: roomId || session.origin_room?.id || null,
      goal_id: goalId || session.task_id || null,
      goal_revision: Number.isSafeInteger(goalRevision) ? goalRevision : 1,
      stop_epoch: Number.isSafeInteger(stopEpoch) ? stopEpoch : 0,
      issued_at: nowMs,
      expires_at: nowMs + Math.max(60_000, ttlMs),
      revoked: false,
    };
    this.sessionTokens.set(token, binding);
    let set = this.tokensBySession.get(session.id);
    if (!set) {
      set = new Set();
      this.tokensBySession.set(session.id, set);
    }
    set.add(token);
    return { token, expires_at: new Date(binding.expires_at).toISOString(), goal_revision: binding.goal_revision };
  }

  revokeSessionQueryTokens(sessionId) {
    const set = this.tokensBySession.get(sessionId);
    if (!set) return 0;
    let count = 0;
    for (const token of set) {
      const b = this.sessionTokens.get(token);
      if (b) b.revoked = true;
      this.sessionTokens.delete(token);
      count++;
    }
    this.tokensBySession.delete(sessionId);
    return count;
  }

  revokeTokensForRoom(roomId) {
    if (!roomId) return 0;
    let count = 0;
    for (const [token, b] of this.sessionTokens.entries()) {
      if (b.room_id === roomId) {
        b.revoked = true;
        this.sessionTokens.delete(token);
        this.tokensBySession.get(b.session_id)?.delete(token);
        count++;
      }
    }
    return count;
  }

  verifySessionQueryToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      reject('unauthorized', 'Cognition query token is required', 401);
    }
    let matched = null;
    for (const [k, v] of this.sessionTokens.entries()) {
      if (sameToken(k, rawToken.trim())) {
        matched = v;
        break;
      }
    }
    if (!matched || matched.revoked) {
      reject('cognition_token_revoked', 'Session cognition query token is invalid or revoked', 401);
    }
    if (Date.now() > matched.expires_at) {
      this.revokeSessionQueryTokens(matched.session_id);
      reject('cognition_token_expired', 'Session cognition query token has expired', 401);
    }
    // Live re-verification on EVERY request!
    const session = this.platform.store.get('platform-sessions', matched.session_id);
    if (!session || session.authority_revoked || !this.platform.isActiveSession(session)) {
      this.revokeSessionQueryTokens(matched.session_id);
      reject('cognition_session_inactive', 'Session is no longer active or has been revoked', 403);
    }
    if (matched.room_id) {
      if (!this.canActorReadRoom(matched.actor, matched.room_id)) {
        this.revokeSessionQueryTokens(matched.session_id);
        reject('cognition_access_revoked', 'Caller no longer has read access to this Room', 403);
      }
      const liveStopEpoch = this.platform.deliveries?.roomStopEpoch?.(matched.room_id) ?? 0;
      if (liveStopEpoch > matched.stop_epoch) {
        this.revokeSessionQueryTokens(matched.session_id);
        reject('cognition_room_stopped', 'Room was stopped; stale cognition query token invalidated', 403);
      }
    }
    if (matched.goal_id) {
      const liveTask = this.platform.tasks?.get?.(matched.goal_id);
      if (liveTask && Number.isSafeInteger(liveTask.goal_revision) && liveTask.goal_revision > matched.goal_revision) {
        matched.goal_revision = liveTask.goal_revision;
      }
    }
    return { binding: matched, session };
  }

  async handleSessionQuery(rawToken, body = {}) {
    const { binding, session } = this.verifySessionQueryToken(rawToken);
    const op = cleanShort(String(body.op || 'packet'), 32).toLowerCase();
    const task = binding.goal_id ? this.platform.tasks?.get?.(binding.goal_id) : null;

    if (op === 'packet') {
      const packet = this.assembleWorkerPacket({
        actor: binding.actor,
        session,
        task,
        roomId: binding.room_id,
        goalRevision: binding.goal_revision,
        attachmentOffset: Number(body.offset) || 0,
        attachmentLimit: Number(body.limit) || 12,
      });
      const { _all_user_originals: _omit, ...publicPacket } = packet;
      return { ok: true, op, packet: publicPacket };
    }
    if (op === 'messages') {
      const packet = this.assembleWorkerPacket({
        actor: binding.actor,
        session,
        task,
        roomId: binding.room_id,
        goalRevision: binding.goal_revision,
      });
      const fullOriginals = Array.isArray(packet._all_user_originals) ? packet._all_user_originals : packet.user_originals;
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = Math.max(1, Math.min(30, Number(body.limit) || 16));
      return {
        ok: true,
        op,
        goal_revision: binding.goal_revision,
        total: fullOriginals.length,
        offset,
        limit,
        has_more: offset + limit < fullOriginals.length,
        next_offset: offset + limit < fullOriginals.length ? (offset + limit) : null,
        user_originals: fullOriginals.slice(offset, offset + limit),
        upstream_suggestions: packet.upstream_suggestions,
      };
    }
    if (op === 'attachments') {
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = Math.max(1, Math.min(24, Number(body.limit) || 12));
      const packet = this.assembleWorkerPacket({
        actor: binding.actor,
        session,
        task,
        roomId: binding.room_id,
        goalRevision: binding.goal_revision,
        attachmentOffset: offset,
        attachmentLimit: limit,
      });
      // Materialize readable items (both file and workspace_file) in this batch to the session's read-only folder when requested
      if (body.materialize !== false) {
        const destDir = sessionResourcesDir(this.platform.dataRoot, session.id);
        for (const item of packet.attachments.items) {
          if (!item.readable) continue;
          try {
            if (item.kind === 'workspace_file' && item.workspace_id && item.path) {
              if (this.platform.files?.materializeWorkspaceFileToHostPath) {
                const mat = await this.platform.files.materializeWorkspaceFileToHostPath(
                  { kind: 'workspace', id: item.workspace_id },
                  item.path,
                  { actor: binding.actor, session },
                  destDir,
                );
                if (mat?.host_path) item.host_path = mat.host_path;
              } else {
                const ws = this.platform.workspace?.({ kind: 'workspace', id: item.workspace_id }, { actor: binding.actor, session });
                if (ws?.path) item.host_path = join(ws.path, item.path);
              }
            } else if (this.platform.files?.materializeToHostPath) {
              const mat = await this.platform.files.materializeToHostPath(item.id, { actor: binding.actor, session }, destDir);
              if (mat?.host_path) item.host_path = mat.host_path;
            }
          } catch {
            item.readable = false;
            item.reason = 'materialization_failed';
          }
        }
      }
      return {
        ok: true,
        op,
        goal_revision: binding.goal_revision,
        attachments: packet.attachments,
        unavailable_refs: packet.unavailable_refs,
      };
    }
    if (op === 'constraints') {
      const instructions = this.resolveEffectiveInstructions({
        actor: binding.actor,
        roomId: binding.room_id,
        goalId: binding.goal_id,
      });
      return {
        ok: true,
        op,
        goal_revision: binding.goal_revision,
        task_constraints: task?.active_constraints || [],
        constraint_changes: task?.constraint_changes || [],
        instructions,
      };
    }
    if (op === 'search') {
      const q = cleanShort(String(body.query || ''), 240);
      const res = this.resolveForQuery({
        actor: binding.actor,
        roomId: binding.room_id,
        goalId: binding.goal_id,
        query: q,
        capabilityTags: Array.isArray(body.tags) ? body.tags : [],
        limit: Math.max(1, Math.min(20, Number(body.limit) || 10)),
        allowCrossRoom: session.source_kind !== 'autonomous',
      });
      return { ok: true, op, goal_revision: binding.goal_revision, ...res };
    }
    reject('invalid_arguments', `Unsupported cognition query op: ${op}`);
  }
}
