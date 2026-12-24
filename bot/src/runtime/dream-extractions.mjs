function createMessageResolver(dream, roomId, candidates) {
  const candidateByRef = new Map();
  for (const m of candidates) {
    if (!m?.id) continue;
    const full = String(m.id);
    const short8 = full.slice(0, 8).toLowerCase();
    candidateByRef.set(full, m);
    candidateByRef.set(full.toLowerCase(), m);
    candidateByRef.set(`#${full.toLowerCase()}`, m);
    if (!candidateByRef.has(short8)) candidateByRef.set(short8, m);
    if (!candidateByRef.has(`#${short8}`)) candidateByRef.set(`#${short8}`, m);
    if (m.sequence != null) {
      const seqStr = String(m.sequence);
      candidateByRef.set(seqStr, m);
      candidateByRef.set(`#${seqStr}`, m);
    }
  }
  const resolveBatchMessage = rawRef => {
    const clean = typeof rawRef === 'string' || typeof rawRef === 'number'
      ? String(rawRef).trim().replace(/^\[|\]$/g, '').trim()
      : '';
    if (!clean) return null;
    const hit = candidateByRef.get(clean)
      || candidateByRef.get(clean.toLowerCase())
      || candidateByRef.get(clean.replace(/^#/, '').toLowerCase());
    if (hit) return hit;
    const direct = dream.platform.room?.getMessage?.(clean.replace(/^#/, ''));
    return direct && direct.roomId === roomId ? direct : null;
  };
  return resolveBatchMessage;
}

export function applyPromptAndIdeaClosures(dream, roomId, parsed, openPrompts, openIdeas) {
  const openPromptIdSet = new Set(openPrompts.map(item => item.message_id));
  const openIdeaIdSet = new Set(openIdeas.map(item => item.idea_id));
  if (Array.isArray(parsed?.close_prompts) && openPromptIdSet.size) {
    const validClosures = parsed.close_prompts
      .map(item => {
        const msgId = typeof item === 'string'
          ? item.trim()
          : (typeof item?.message_id === 'string' ? item.message_id.trim() : typeof item?.id === 'string' ? item.id.trim() : '');
        if (!msgId || !openPromptIdSet.has(msgId)) return null;
        const reason = typeof item === 'object' && typeof item?.reason === 'string'
          ? item.reason.replace(/\s+/g, ' ').trim()
          : '已随对话翻篇';
        return { message_id: msgId, reason: reason || '已随对话翻篇' };
      })
      .filter(Boolean);
    if (validClosures.length) {
      try {
        dream.platform.room?.closePrompts?.(roomId, validClosures, { by: 'platform', defaultReason: '已随对话翻篇' });
      } catch {}
    }
  }
  if (Array.isArray(parsed?.close_ideas) && openIdeaIdSet.size) {
    for (const item of parsed.close_ideas) {
      const ideaId = typeof item === 'string'
        ? item.trim()
        : (typeof item?.idea_id === 'string' ? item.idea_id.trim() : typeof item?.id === 'string' ? item.id.trim() : '');
      if (!ideaId || !openIdeaIdSet.has(ideaId)) continue;
      const reason = typeof item === 'object' && typeof item?.reason === 'string'
        ? item.reason.replace(/\s+/g, ' ').trim()
        : '系统整理时随话题归档';
      try {
        dream.platform.field?.actOnIdea?.(ideaId, 'dismiss', {
          actor: { kind: 'platform', id: 'room_dreamer' },
          reason: reason || '系统整理时随话题归档',
          archivedBySystem: true,
        });
      } catch {}
    }
  }
}

export function applyCognitionExtractions(dream, roomId, parsed, candidates, throughMessage, { roomStopped = false } = {}) {
  if (!dream.platform.cognitionStore || !parsed) return;
  const resolveBatchMessage = createMessageResolver(dream, roomId, candidates);
  const roomRec = roomId ? dream.platform.store?.get?.('rooms', roomId) : null;
  const isPrivateDirectRoom = Boolean(roomRec && roomRec.mode === 'direct');

  if (Array.isArray(parsed.cognition_claims)) {
    for (const item of parsed.cognition_claims) {
      if (!item?.subject || !item?.proposition) continue;
      if (dream.hasSecret(item.subject) || dream.hasSecret(item.proposition)) continue;
      try {
        const verifiedMsg = resolveBatchMessage(item.source_message_id);
        const isUserSender = Boolean(verifiedMsg && verifiedMsg.roomId === roomId && verifiedMsg.senderId === 'user');
        const isDelegatedUserMsg = Boolean(isUserSender && verifiedMsg.delegatedBy);
        const isDirectUserMsg = Boolean(isUserSender && !isDelegatedUserMsg);
        const isPrivateSource = isPrivateDirectRoom || Boolean(verifiedMsg?.card?.private_to_user);
        const evRef = [{
          source_kind: isDirectUserMsg ? 'user_message' : (isDelegatedUserMsg ? 'delegated_user_message' : 'external_event'),
          source_id: isUserSender ? verifiedMsg.id : `dream:${roomId}:${throughMessage.id}`,
          room_id: roomId,
          derived: !isDirectUserMsg,
          ...(isDelegatedUserMsg ? { delegated_by: verifiedMsg.delegatedBy } : {}),
        }];
        const rawClaimType = item.claim_type || 'fact';
        const effectiveClaimType = (rawClaimType === 'instruction' && !isDirectUserMsg) ? 'hypothesis' : rawClaimType;
        const isNeg = item.polarity === 'negative' || effectiveClaimType === 'counterexample';
        // Keep applicability scope strictly separate from cross-room readability!
        const effectiveScope = (item.scope === 'global' && isDirectUserMsg && !isPrivateSource)
          ? { kind: 'global', id: null }
          : { kind: 'room', id: roomId };
        dream.platform.cognitionStore.upsertClaim({
          claim_type: effectiveClaimType,
          subject: item.subject,
          proposition: item.proposition,
          scope: effectiveScope,
          source_room_id: roomId,
          visibility: isPrivateSource ? 'domain_private' : 'shared_signal',
          ...(isPrivateSource ? { explicit_private: true } : {}),
          allowed_reuse: !isPrivateSource,
          capability_tags: Array.isArray(item.capability_tags) ? item.capability_tags : [],
          ...(isNeg ? { negative_evidence: evRef } : { positive_evidence: evRef }),
        });
        dream.platform.cognitionStore.noteDiscoverySignal?.({
          signal_type: isNeg ? 'counterexample_claim' : 'cognition_claim',
          source_id: `claim:${roomId}:${item.subject}`,
          room_id: roomId,
          visibility: isPrivateSource ? 'domain_private' : 'shared_signal',
          summary: `${item.subject}: ${item.proposition}`,
          capability_tags: Array.isArray(item.capability_tags) ? item.capability_tags : [],
        });
      } catch {}
    }
  }
  // Never spawn fresh open_questions for an explicitly stopped/paused room during wrap-up digest.
  if (!roomStopped && Array.isArray(parsed.open_questions)) {
    for (const q of parsed.open_questions) {
      if (!q?.decision_impact || dream.hasSecret(q.decision_impact)) continue;
      try {
        const qMsg = resolveBatchMessage(q.source_message_id);
        const hasNewIndependentEvidence = Boolean(qMsg && qMsg.roomId === roomId);
        const isDirectUserCorrection = Boolean(hasNewIndependentEvidence && qMsg.senderId === 'user' && !qMsg.delegatedBy);
        const isPrivateQuestion = isPrivateDirectRoom || Boolean(qMsg?.card?.private_to_user);
        const savedQ = dream.platform.cognitionStore.upsertOpenQuestion({
          decision_impact: q.decision_impact,
          unresolved_reason: q.unresolved_reason || '',
          room_id: roomId,
          visibility: isPrivateQuestion ? 'domain_private' : 'shared_signal',
          ...(isPrivateQuestion ? { explicit_private: true } : {}),
          capability_tags: Array.isArray(q.capability_tags) ? q.capability_tags : [],
          explicit_correction: Boolean(q.explicit_correction && isDirectUserCorrection),
          bump_evidence: hasNewIndependentEvidence,
        });
        if (hasNewIndependentEvidence && savedQ) {
          dream.platform.cognitionStore.noteDiscoverySignal?.({
            signal_type: 'open_question',
            source_id: `oq:${savedQ.id}:v${savedQ.evidence_version || 1}`,
            room_id: roomId,
            visibility: isPrivateQuestion ? 'domain_private' : 'shared_signal',
            summary: q.decision_impact,
            capability_tags: Array.isArray(q.capability_tags) ? q.capability_tags : [],
          });
        }
      } catch {}
    }
  }
}
