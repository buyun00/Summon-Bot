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

export function inferPrivateRoomsFromEvidence(platform, evidenceRefs = []) {
  const rooms = new Set();
  if (!Array.isArray(evidenceRefs) || !platform.store) return rooms;
  for (const ref of evidenceRefs) {
    const sid = String(ref?.source_id || ref?.id || '').trim();
    if (!sid) continue;
    const msg = platform.store.get('messages', sid);
    if (msg?.roomId) { rooms.add(msg.roomId); continue; }
    const wc = platform.store.get('work-cases', sid);
    if (wc?.room_id && wc.visibility !== 'shared_signal') { rooms.add(wc.room_id); continue; }
    const t = platform.store.get('attention-field', sid);
    if (t?.room_id && t.visibility !== 'shared_signal') { rooms.add(t.room_id); continue; }
    const oq = platform.store.get('open-questions', sid);
    if (oq?.room_id && oq.visibility !== 'shared_signal') { rooms.add(oq.room_id); continue; }
    const cl = platform.store.get('cognition-claims', sid);
    if (cl?.source_room_id && cl.visibility !== 'shared_signal' && cl.allowed_reuse !== true) { rooms.add(cl.source_room_id); continue; }
    const sig = platform.store.get('discovery-signals', sid);
    if (sig?.room_id && sig.visibility !== 'shared_signal') { rooms.add(sig.room_id); continue; }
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
    const isPrivate = Boolean(inferredRoomId || evPrivateRooms.size > 0);
    try {
      platform.cognitionStore.upsertClaim({
        claim_type: cType,
        subject: cu.subject,
        proposition: cu.proposition,
        scope: (!isPrivate && parsed.applicable_scope === 'global')
          ? { kind: 'global', id: null }
          : (inferredRoomId ? { kind: 'room', id: inferredRoomId } : { kind: 'global', id: null }),
        source_room_id: inferredRoomId,
        visibility: isPrivate ? 'domain_private' : 'shared_signal',
        allowed_reuse: !isPrivate,
        capability_tags: Array.isArray(cu.capability_tags) ? cu.capability_tags : [],
        positive_evidence: evList,
        confidence: hasIndependent ? 0.65 : 0.45,
      });
    } catch {}
  }
}
