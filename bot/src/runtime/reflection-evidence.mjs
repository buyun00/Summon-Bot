function verifyOutcomeEvidenceExists(platform, sourceKind, sourceId, executedToolCallIds = null) {
  const sid = typeof sourceId === 'string' ? sourceId.trim() : '';
  if (!sid) return false;
  if (executedToolCallIds && executedToolCallIds.has(sid)) return true;
  const store = platform.store;
  if (!store) return false;
  if (sourceKind === 'user_message') {
    return Boolean(store.get('messages', sid));
  }
  if (sourceKind === 'engine_receipt') {
    return Boolean(store.get('platform-sessions', sid) || store.get('platform-calls', sid) || store.get('delivery-results', sid));
  }
  if (sourceKind === 'tool_result' || sourceKind === 'test_result') {
    return Boolean(
      store.get('platform-calls', sid)
      || store.get('platform-sessions', sid)
      || store.get('delivery-results', sid)
      || store.get('autonomous-experiments', sid)
      || store.get('work-cases', sid)
      || store.get('room-tasks', sid),
    );
  }
  if (sourceKind === 'external_event' || sourceKind === 'user_action') {
    return Boolean(
      store.get('discovery-signals', sid)
      || store.get('platform-events', sid)
      || store.get('attention-field', sid)
      || store.get('messages', sid)
      || store.get('delivery-results', sid)
      || store.get('platform-ideas', sid)
      || store.get('platform-mandates', sid),
    );
  }
  return false;
}

function isStrictlyPrivateRoom(store, roomId) {
  if (!roomId || !store) return false;
  const room = store.get('rooms', roomId);
  return Boolean(room && room.mode === 'direct');
}

export function inferPrivateRoomsFromEvidence(platform, evidenceRefs = []) {
  // ONLY flag genuinely private/restricted sources (direct DMs, private_to_user cards, explicit_private, revoked).
  // NEVER treat an ordinary same-user group message/case/claim as private merely because it has a roomId!
  const rooms = new Set();
  if (!Array.isArray(evidenceRefs) || !platform.store) return rooms;
  for (const ref of evidenceRefs) {
    const sid = String(ref?.source_id || ref?.id || '').trim();
    if (!sid) continue;
    const msg = platform.store.get('messages', sid);
    if (msg) {
      if (msg.card?.private_to_user || (msg.roomId && isStrictlyPrivateRoom(platform.store, msg.roomId))) {
        if (msg.roomId) rooms.add(msg.roomId);
      }
      continue;
    }
    const wc = platform.store.get('work-cases', sid);
    if (wc) {
      if (wc.private_to_user || wc.explicit_private || wc.result_access === 'revoked' || isStrictlyPrivateRoom(platform.store, wc.room_id)) {
        if (wc.room_id) rooms.add(wc.room_id);
      }
      continue;
    }
    const t = platform.store.get('attention-field', sid);
    if (t) {
      if (t.private_to_user || t.explicit_private || t.domain === 'personal.rhythm' || isStrictlyPrivateRoom(platform.store, t.room_id)) {
        if (t.room_id) rooms.add(t.room_id);
      }
      continue;
    }
    const oq = platform.store.get('open-questions', sid);
    if (oq) {
      if (oq.private_to_user || oq.explicit_private || isStrictlyPrivateRoom(platform.store, oq.room_id)) {
        if (oq.room_id) rooms.add(oq.room_id);
      }
      continue;
    }
    const cl = platform.store.get('cognition-claims', sid);
    if (cl) {
      const srcRoom = cl.source_room_id || (cl.scope?.kind === 'room' ? cl.scope.id : null);
      if (cl.private_to_user || cl.explicit_private || isStrictlyPrivateRoom(platform.store, srcRoom)) {
        if (srcRoom) rooms.add(srcRoom);
      }
      continue;
    }
    const sig = platform.store.get('discovery-signals', sid);
    if (sig && (sig.private_to_user || sig.explicit_private || isStrictlyPrivateRoom(platform.store, sig.room_id))) {
      if (sig.room_id) rooms.add(sig.room_id);
    }
  }
  return rooms;
}

export function applyOutcomeUpdates(platform, outcomeUpdates, nowIso, executedToolCallIds = null) {
  if (!Array.isArray(outcomeUpdates) || !outcomeUpdates.length || !platform.cognitionStore?.recordDecisionOutcome) return;
  for (const ou of outcomeUpdates) {
    if (!ou?.decision_id || !ou?.source_kind || !ou?.source_id) continue;
    if (!verifyOutcomeEvidenceExists(platform, ou.source_kind, ou.source_id, executedToolCallIds)) continue;
    try {
      platform.cognitionStore.recordDecisionOutcome(ou.decision_id, {
        verdict: ou.verdict || 'unknown',
        aspect: ou.aspect || 'general',
        source_kind: ou.source_kind,
        source_id: String(ou.source_id).trim(),
        summary: ou.summary || '',
        observed_at: ou.observed_at || nowIso,
      });
    } catch {}
  }
}

export function applyClaimUpdates(platform, claimUpdates, { parsed, roomId, runId, nowIso }) {
  if (!Array.isArray(claimUpdates) || !claimUpdates.length || !platform.cognitionStore?.upsertClaim) return;
  for (const cu of claimUpdates) {
    if (!cu?.subject || !cu?.proposition) continue;
    const hasIndependent = Array.isArray(cu.evidence_refs) && cu.evidence_refs.some(e => e?.source_kind && e?.source_id);
    const cType = cu.claim_type === 'counterexample'
      ? 'counterexample'
      : (cu.claim_type === 'fact' && hasIndependent ? 'fact' : 'hypothesis');
    const evList = hasIndependent
      ? cu.evidence_refs
      : [{ source_kind: 'reflection', source_id: `ref:${runId}`, derived: true, observed_at: nowIso }];
    const evPrivateRooms = inferPrivateRoomsFromEvidence(platform, cu.evidence_refs || parsed.evidence_refs || []);
    const inferredRoomId = cu.room_id || roomId || (evPrivateRooms.size === 1 ? [...evPrivateRooms][0] : null);
    const isStrictlyPrivate = evPrivateRooms.size > 0 || isStrictlyPrivateRoom(platform.store, inferredRoomId);
    const sourceRefs = [];
    const seenSrc = new Set();
    const pushSrc = (ref) => {
      if (!ref || typeof ref !== 'object' || !ref.kind) return;
      const k = ref.kind === 'workspace_file' ? `wf:${ref.workspace_id}:${ref.path}` : `${ref.kind}:${ref.id || ''}`;
      if (!seenSrc.has(k)) { seenSrc.add(k); sourceRefs.push(ref); }
    };
    for (const sr of (Array.isArray(cu.source_refs) ? cu.source_refs : [])) pushSrc(sr);
    for (const ev of (Array.isArray(cu.evidence_refs) ? cu.evidence_refs : [])) {
      const k = ev?.source_kind || ev?.kind;
      const id = ev?.source_id || ev?.id;
      if (k && id && ['file', 'event', 'session', 'call', 'work_case'].includes(k)) pushSrc({ kind: k, id });
      if (k === 'visual_shelf' && id) {
        const rawId = String(id);
        const sepIdx = rawId.indexOf('::');
        const assetKey = sepIdx >= 0 ? rawId.slice(0, sepIdx) : rawId;
        const wantedInsId = ev?.inspection_id || (sepIdx >= 0 ? rawId.slice(sepIdx + 2) : null);
        const shelf = platform.store.get('visual-shelf', assetKey);
        if (shelf?.ref) pushSrc(shelf.ref);
        if (wantedInsId && Array.isArray(shelf?.inspections)) {
          const matchedIns = shelf.inspections.find(ins => String(ins?.inspection_id || ins?.id || '') === String(wantedInsId));
          for (const tr of (matchedIns?.target_refs || [])) pushSrc(tr);
        }
      }
    }
    try {
      platform.cognitionStore.upsertClaim({
        claim_type: cType,
        subject: cu.subject,
        proposition: cu.proposition,
        scope: (!isStrictlyPrivate && parsed.applicable_scope === 'global')
          ? { kind: 'global', id: null }
          : (inferredRoomId ? { kind: 'room', id: inferredRoomId } : { kind: 'global', id: null }),
        source_room_id: inferredRoomId,
        visibility: isStrictlyPrivate ? 'domain_private' : 'shared_signal',
        ...(isStrictlyPrivate ? { explicit_private: true } : {}),
        ...(sourceRefs.length ? { source_refs: sourceRefs } : {}),
        allowed_reuse: !isStrictlyPrivate,
        capability_tags: Array.isArray(cu.capability_tags) ? cu.capability_tags : [],
        positive_evidence: evList,
        confidence: hasIndependent ? 0.65 : 0.45,
      });
    } catch {}
  }
}
