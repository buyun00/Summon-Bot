import { readHostProfile, summarizeMemoryCatalog } from '../memory/store.mjs';
import { isSurfaceLifecycleTension } from './attention-surface.mjs';

export function buildDiscoveryDirectory(resolver, {
  actor = { kind: 'user', id: 'user' },
  roomId = null,
  sinceIso = null,
  afterId = null,
  caseCursorAt = null,
  caseCursorId = null,
  caseLimit = 25,
  includeLowEnergy = true,
  allowCrossRoom = true,
  nowMs = Date.now(),
} = {}) {
  const { roomVisible, canReadRoom } = directoryAccess({ resolver, actor, roomId, allowCrossRoom });

  // 1. Recent signals since cursor (ascending oldest-first page of 80 so backlog > 80 is NEVER skipped!)
  const { recentSignals, signalsHasMore, signalsCursorAt, signalsCursorId } = discoverSignals({ resolver, sinceIso, afterId, roomId, roomVisible });

  // 2. Incremental work cases catalog (ascending oldest-first cursor so updates > 25 are NEVER skipped and stale history is never re-paged!)
  const { allCases, workCasesCatalog, casesHasMore, casesCursorAt, casesCursorId } = discoverWorkCases({
    resolver, roomId, sinceIso, caseCursorAt, caseCursorId, caseLimit, actor, allowCrossRoom,
  });

  // 3. Open & waiting questions (no score threshold exclusion!)
  const openQuestions = discoverQuestions(resolver, roomId, roomVisible);

  // 4. Tensions catalog (active + low-energy/expired non-dismissed historical items so new capabilities can rediscover old goals!)
  const tensionsCatalog = discoverTensions({ resolver, actor, roomId, includeLowEnergy, nowMs });

  // 5. Recent claims, counterexamples, prior decisions, and recently evaluated evidence refs (dedup guard!)
  const { claimsList, priorDecisions, recentlyEvaluatedRefs } = discoverClaimsAndDecisions({ resolver, roomId, actor, allowCrossRoom, nowMs });

  // 6. Active standing mandates
  const activeMandates = discoverMandates(resolver, roomId);

  // 7. Directory-first memory & knowledge handles (respecting visibility!)
  const { hostProfileSnap, hostExpCatalog, roomPlaybookHandles } = discoverMemoryHandles({ resolver, roomId, canReadRoom, roomVisible });

  return {
    as_of: new Date(nowMs).toISOString(),
    recent_signals: recentSignals,
    signals_has_more: signalsHasMore,
    signals_cursor_at: signalsCursorAt,
    signals_cursor_id: signalsCursorId,
    work_cases_catalog: {
      total_historical: allCases.length,
      incremental_count: workCasesCatalog.length,
      has_more: casesHasMore,
      cursor_at: casesCursorAt,
      cursor_id: casesCursorId,
      note: '按更新时间升序展示游标以来新增或更新的工作案例（超过本页上限自动续页，更早历史按需调 find/read 查阅）。',
      items: workCasesCatalog,
    },
    open_questions: openQuestions,
    tensions_catalog: tensionsCatalog,
    claims_and_counterexamples: claimsList,
    prior_decisions_with_predictions: priorDecisions,
    recently_evaluated_refs: recentlyEvaluatedRefs,
    active_mandates: activeMandates,
    memory_handles: {
      ...(hostProfileSnap?.content ? {
        host_profile: {
          content: hostProfileSnap.content,
          file_path: hostProfileSnap.file_path,
          read_handle: { ref: { kind: 'user', id: 'user' }, path: 'host-profile.md' },
        },
      } : {}),
      ...(hostExpCatalog?.exists ? {
        host_experience_catalog: {
          file_path: hostExpCatalog.file_path,
          read_handle: { ref: { kind: 'user', id: 'user' }, path: 'host-experience.md' },
          entry_count: hostExpCatalog.entry_count,
          sections: hostExpCatalog.sections,
        },
      } : {}),
      room_playbooks: roomPlaybookHandles,
    },
  };
}

function discoverSignals({ resolver, sinceIso, afterId, roomId, roomVisible }) {
  const rawSignalPage = resolver.cognitionStore.listDiscoverySignals?.({ sinceIso, afterId, roomId, limit: 81 }) || [];
  const signalsHasMore = rawSignalPage.length > 80;
  const boundedSignals = signalsHasMore ? rawSignalPage.slice(0, 80) : rawSignalPage;
  const lastSignal = boundedSignals.length ? boundedSignals[boundedSignals.length - 1] : null;
  const signalsCursorAt = lastSignal ? (lastSignal.updated_at || lastSignal.observed_at || null) : null;
  const signalsCursorId = lastSignal ? lastSignal.id : null;
  const recentSignals = boundedSignals
    .filter(s => !resolver.platform.deliveries?.isRoomStopped?.(s.room_id))
    .filter(s => roomVisible(s.room_id, s.visibility, s.visibility === 'shared_signal'))
    .map(s => ({
      id: s.id,
      signal_type: s.signal_type,
      source_kind: s.source_kind,
      source_id: s.source_id,
      ...(s.item_id ? { item_id: s.item_id } : {}),
      ...(s.room_id ? { room_id: s.room_id } : {}),
      visibility: s.visibility || (s.room_id ? 'domain_private' : 'shared_signal'),
      subject: s.subject,
      summary: s.summary,
      capability_tags: s.capability_tags || [],
      object_ref: s.object_ref || null,
      version: s.version,
      observed_at: s.observed_at,
    }));
  return { recentSignals, signalsHasMore, signalsCursorAt, signalsCursorId };
}

function discoverWorkCases({ resolver, roomId, sinceIso, caseCursorAt, caseCursorId, caseLimit, actor, allowCrossRoom }) {
  const isStopped = rid => Boolean(rid && resolver.platform.deliveries?.isRoomStopped?.(rid));
  const isActivelySupervised = rid => Boolean(rid && resolver.platform.tensionSupervisor?.getRecord?.(rid)?.status === 'active');
  const allCases = (resolver.cognitionStore.listWorkCases?.({ room_id: roomId || null, limit: 500 }) || [])
    .filter(wc => !isStopped(wc?.room_id))
    .filter(wc => !isActivelySupervised(wc?.room_id) || Boolean(wc?.terminal_status))
    .filter(wc => resolver.canAccessWorkCase(wc, { actor, roomId, allowCrossRoom }));
  const safeLimit = Math.max(1, Math.min(30, Number(caseLimit) || 25));
  const tsOf = wc => String(wc.updated_at || wc.created_at || '');
  const effectiveCursorAt = caseCursorAt || sinceIso || null;
  let selectedCases;
  let casesHasMore = false;
  if (!effectiveCursorAt) {
    // Initial cold boot: take the 15 most recently updated cases (ordered oldest-first) without paging 198 ancient items.
    selectedCases = [...allCases]
      .sort((a, b) => tsOf(b).localeCompare(tsOf(a)) || String(b.id || '').localeCompare(String(a.id || '')))
      .slice(0, Math.min(15, safeLimit))
      .reverse();
  } else {
    const newerAsc = allCases
      .filter(wc => {
        const ts = tsOf(wc);
        if (ts > effectiveCursorAt) return true;
        if (ts === effectiveCursorAt && caseCursorId && String(wc.id || '') > String(caseCursorId)) return true;
        return false;
      })
      .sort((a, b) => tsOf(a).localeCompare(tsOf(b)) || String(a.id || '').localeCompare(String(b.id || '')));
    casesHasMore = newerAsc.length > safeLimit;
    selectedCases = casesHasMore ? newerAsc.slice(0, safeLimit) : newerAsc;
  }
  const lastCase = selectedCases.length ? selectedCases[selectedCases.length - 1] : null;
  const casesCursorAt = lastCase ? tsOf(lastCase) : null;
  const casesCursorId = lastCase ? lastCase.id : null;
  const workCasesCatalog = selectedCases.map(wc => {
    const canSeeRoom = resolver.canActorReadRoomHistory(actor, wc.room_id);
    const roomRec = canSeeRoom && wc.room_id ? resolver.platform.store.get('rooms', wc.room_id) : null;
    return {
      id: wc.id,
      goal_id: wc.goal_id,
      ...(canSeeRoom && wc.room_id ? {
        room_id: wc.room_id,
        room_name: roomRec?.name || wc.room_id.slice(0, 8),
        origin: { room_id: wc.room_id, room_name: roomRec?.name || '', archived: Boolean(roomRec?.archivedAt) },
      } : {}),
      ref: { kind: 'work_case', id: wc.id },
      read_args: { ref: { kind: 'work_case', id: wc.id } },
      use: 'reference',
      visibility: wc.visibility || 'shared_signal',
      title: wc.title,
      terminal_status: wc.terminal_status || 'active',
      usability_status: wc.usability_status || 'unknown',
      first_pass_status: wc.first_pass_status || null,
      repair_count: wc.repair_count || 0,
      turn_count: Array.isArray(wc.turns) ? wc.turns.length : 0,
      capability_tags: wc.capability_tags || [],
      rejected_version_count: Array.isArray(wc.rejected_versions) ? wc.rejected_versions.length : 0,
      feedback_count: Array.isArray(wc.user_feedback) ? wc.user_feedback.length : 0,
      updated_at: wc.updated_at || wc.created_at,
    };
  });
  return { allCases, workCasesCatalog, casesHasMore, casesCursorAt, casesCursorId };
}

function discoverQuestions(resolver, roomId, roomVisible) {
  const openQuestions = (resolver.cognitionStore.listOpenQuestions?.({ status: ['open', 'waiting'], room_id: roomId || null }) || [])
    .filter(q => !resolver.platform.deliveries?.isRoomStopped?.(q.room_id))
    .filter(q => roomVisible(q.room_id, q.visibility, q.visibility === 'shared_signal'))
    .map(q => ({
      id: q.id,
      status: q.status,
      ...(q.room_id ? { room_id: q.room_id } : {}),
      decision_impact: q.decision_impact,
      unresolved_reason: q.unresolved_reason,
      evidence_version: q.evidence_version || 1,
      evidence_version_processed: q.evidence_version_processed || 0,
      rework_count: q.rework_count || 0,
      explicit_correction: Boolean(q.explicit_correction),
      capability_tags: q.capability_tags || [],
      wait_reason: q.wait_reason || null,
      restart_conditions: q.restart_conditions || [],
      reactivation_sources: q.reactivation_sources || [],
      pending_reactivation_signals: q.pending_reactivation_signals || [],
      next_check_at: q.next_check_at || null,
      updated_at: q.updated_at,
    }));
  return openQuestions;
}

function discoverTensions({ resolver, actor, roomId, includeLowEnergy, nowMs }) {
  const rawTensions = resolver.platform.field?.listTensions?.({
    actor,
    platform: resolver.platform,
    ...(roomId ? { room_id: roomId } : {}),
    includeClosed: includeLowEnergy,
    nowMs,
  }) || [];
  const tensionsCatalog = rawTensions
    .filter(t => {
      if (!t || isSurfaceLifecycleTension(t)) return false;
      if (t.meta?.dream_mode || String(t.subject || '').startsWith('dream:')) return false;
      if (t.room_id && resolver.platform.deliveries?.isRoomStopped?.(t.room_id)) return false;
      // User-dismissed items must NEVER be resurfaced under a new name
      if (t.status === 'dismissed') return false;
      if (t.status === 'resolved') return false;
      return true;
    })
    .slice(0, 60)
    .map(t => ({
      id: t.id,
      status: t.status,
      domain: t.domain,
      tension_type: t.tension_type || 'action',
      subject: t.subject,
      summary: t.summary,
      ...(t.room_id ? { room_id: t.room_id } : {}),
      visibility: t.visibility || (t.room_id ? 'domain_private' : 'shared_signal'),
      energy: t.energy,
      effective_energy: t.effective_energy,
      evidence_version: t.evidence_version || 1,
      processed_evidence_version: t.processed_evidence_version || 0,
      evidence_count: Array.isArray(t.evidence_refs) ? t.evidence_refs.length : 0,
      wait_reason: t.wait_reason || null,
      reactivation_conditions: t.reactivation_conditions || [],
      reactivation_sources: t.reactivation_sources || [],
      pending_reactivation_signals: t.pending_reactivation_signals || [],
      next_check_at: t.next_check_at || null,
      last_evidence_at: t.last_evidence_at,
    }));
  return tensionsCatalog;
}

function discoverClaimsAndDecisions({ resolver, roomId, actor, allowCrossRoom, nowMs = Date.now() }) {
  const claimsList = (resolver.cognitionStore.listClaims?.({ status: 'active', room_id: roomId || null }) || [])
    .filter(c => resolver.canAccessClaim(c, { actor, roomId, allowCrossRoom }))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .slice(0, 60)
    .map(c => ({
      id: c.id,
      claim_type: c.claim_type,
      subject: c.subject,
      scope: c.scope,
      visibility: c.visibility || (c.source_room_id ? 'domain_private' : 'shared_signal'),
      allowed_reuse: c.allowed_reuse === true,
      proposition: c.proposition,
      confidence: c.confidence,
      capability_tags: c.capability_tags || [],
      independent_evidence_count: [...(c.positive_evidence || []), ...(c.negative_evidence || [])].filter(e => e.independent !== false).length,
      derived_only: [...(c.positive_evidence || []), ...(c.negative_evidence || [])].every(e => e.independent === false),
      updated_at: c.updated_at,
    }));

  // Scan ALL non-shadow decisions (not capped at 60) so dense silent decisions cannot evict recent investigations from recentlyEvaluatedRefs.
  const allNonShadowDecisions = (resolver.cognitionStore.listDecisions?.({ room_id: roomId || null }) || [])
    .filter(d => !d.shadow && d.decision_type !== 'l4_shadow');
  const priorDecisions = allNonShadowDecisions.slice(0, 30).map(d => ({
    id: d.id,
    decision_type: d.decision_type,
    chosen_option: d.chosen_option,
    stop_reason: d.stop_reason,
    rationale: d.rationale,
    prediction: d.prediction || null,
    behavioral_facts: d.behavioral_facts || [],
    outcomes: d.outcomes || [],
    calibrated_confidence: d.calibrated_confidence,
    created_at: d.created_at,
  }));

  // Surface recently evaluated evidence refs (last 7 days, filtering out empty-ref silent decisions first).
  const cutoffMs = nowMs - 7 * 24 * 3_600_000;
  const seenRefs = new Map();
  for (const d of allNonShadowDecisions) {
    if (!Array.isArray(d.evidence_refs) || !d.evidence_refs.length) continue;
    const createdMs = Date.parse(d.created_at || 0) || 0;
    if (createdMs && createdMs < cutoffMs) break;
    for (const ref of d.evidence_refs) {
      const sid = String(ref?.source_id || ref?.id || '').trim();
      if (!sid) continue;
      const sk = String(ref?.source_kind || ref?.kind || 'tool_result').trim();
      const key = `${sk}:${sid}`;
      if (seenRefs.has(key)) continue;
      seenRefs.set(key, {
        source_kind: sk,
        source_id: sid,
        last_option: d.chosen_option || 'silent',
        stop_reason: d.stop_reason || null,
        decided_at: d.created_at || null,
      });
      if (seenRefs.size >= 40) break;
    }
    if (seenRefs.size >= 40) break;
  }
  return { claimsList, priorDecisions, recentlyEvaluatedRefs: [...seenRefs.values()] };
}

function discoverMandates(resolver, roomId) {
  const activeMandates = (resolver.cognitionStore.listMandates?.({ status: 'active', room_id: roomId || null }) || [])
    .map(m => ({
      id: m.id,
      version: m.version,
      title: m.title,
      summary: m.summary,
      room_id: m.room_id,
      scope: m.scope,
      allowed_actions: m.allowed_actions,
      forbidden_actions: m.forbidden_actions,
      resources: m.resources,
      frequency_limit: m.frequency_limit,
      duration_limit_minutes: m.duration_limit_minutes,
      delivery_target: m.delivery_target,
      valid_until: m.valid_until,
      usage_ledger: m.usage_ledger,
    }));
  return activeMandates;
}

function discoverMemoryHandles({ resolver, roomId, canReadRoom }) {
  const hostProfileSnap = resolver.platform.dataRoot ? readHostProfile(resolver.platform.dataRoot) : null;
  const hostExpCatalog = resolver.platform.dataRoot ? summarizeMemoryCatalog(resolver.platform.dataRoot, 'host_experience') : null;
  const roomPlaybookHandles = [];
  if (resolver.platform.dataRoot && resolver.platform.store) {
    const candidateRooms = roomId
      ? [resolver.platform.store.get('rooms', roomId)].filter(Boolean)
      : (resolver.platform.store.list('rooms') || []).filter(r => r && canReadRoom(r.id));
    for (const r of candidateRooms.slice(0, 30)) {
      if (!canReadRoom(r.id)) continue;
      const cat = summarizeMemoryCatalog(resolver.platform.dataRoot, 'room', { roomId: r.id });
      if (cat?.exists) {
        roomPlaybookHandles.push({
          room_id: r.id,
          room_name: r.name || r.id.slice(0, 8),
          archived: Boolean(r.archivedAt),
          read_handle: { ref: { kind: 'room', id: r.id }, path: 'playbook.md' },
          file_path: cat.file_path,
          entry_count: cat.entry_count,
          sections: cat.sections,
          use: 'reference',
        });
      }
    }
  }
  return { hostProfileSnap, hostExpCatalog, roomPlaybookHandles };
}

function directoryAccess({ resolver, actor }) {
  // Reading cross-room ordinary evidence (including archived ordinary groups) is decoupled from
  // action authority; active follow-up queues still filter out stopped rooms & check mandates separately.
  const canReadRoom = rid => (!rid ? true : resolver.canActorReadRoomHistory(actor, rid));
  const roomVisible = rid => canReadRoom(rid);
  return { roomVisible, canReadRoom };
}
