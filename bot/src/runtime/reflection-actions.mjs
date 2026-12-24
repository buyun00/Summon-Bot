import { inferPrivateRoomsFromEvidence } from './reflection-evidence.mjs';

export function extractChosenActions(parsed) {
  if (Array.isArray(parsed?.chosen_actions) && parsed.chosen_actions.length) {
    return parsed.chosen_actions
      .filter(a => a && typeof a === 'object' && typeof a.kind === 'string' && a.kind.trim())
      .map(a => ({ ...a, kind: a.kind.trim().toLowerCase() }));
  }
  if (parsed?.chosen_action && typeof parsed.chosen_action === 'object' && typeof parsed.chosen_action.kind === 'string') {
    return [{ ...parsed.chosen_action, kind: parsed.chosen_action.kind.trim().toLowerCase() }];
  }
  if (typeof parsed?.chosen_option === 'string' && parsed.chosen_option.trim()) {
    return [{ kind: parsed.chosen_option.trim().toLowerCase(), summary: parsed.conclusion || '' }];
  }
  // Never blindly assume alternatives/next_options[0] is selected when abandon/silent is indicated
  if (parsed?.abandon === true) {
    return [{ kind: 'abandon', summary: parsed.abandon_reason || parsed.conclusion || '' }];
  }
  if (Array.isArray(parsed?.restart_conditions) && parsed.restart_conditions.length) {
    return [{ kind: 'wait', summary: parsed.conclusion || '', reactivation_conditions: parsed.restart_conditions }];
  }
  return [{ kind: 'silent', summary: parsed?.conclusion || '' }];
}

function queueInvestigation({ platform, parsed, actor, targetKind, targetId, record, evidenceVersion, parentDecisionId, batchId, nowMs,
  createdActionIds, decisionId, act, actRoomId, actStopEpoch, idempKey }) {
  const savedAct = platform.cognitionStore?.upsertFollowUpAction?.({
    idempotency_key: idempKey,
    action_kind: 'investigate',
    decision_id: decisionId,
    parent_decision_id: parentDecisionId,
    batch_id: batchId,
    target_kind: targetKind,
    target_id: targetId,
    room_id: actRoomId,
    evidence_version: evidenceVersion,
    target_version: record?.revision ?? null,
    owner_bot_id: actor?.kind === 'bot' ? actor.id : null,
    stop_epoch: actStopEpoch,
    payload: {
      question_to_verify: act.question_to_verify || act.summary || parsed.conclusion || '',
      summary: act.summary || parsed.conclusion || '',
      suggested_engine: act.engine_id || act.suggested_engine || null,
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
    },
    now_ms: nowMs,
  });
  if (savedAct?.id) createdActionIds.push(savedAct.id);
}

function queueHandoff({ platform, parsed, targetKind, targetId, record, evidenceVersion, parentDecisionId, batchId, nowMs,
  createdActionIds, decisionId, act, actRoomId, actStopEpoch, idempKey }) {
  const savedAct = platform.cognitionStore?.upsertFollowUpAction?.({
    idempotency_key: idempKey,
    action_kind: 'handoff_main',
    decision_id: decisionId,
    parent_decision_id: parentDecisionId,
    batch_id: batchId,
    target_kind: targetKind,
    target_id: targetId,
    room_id: actRoomId,
    mandate_id: act.mandate_id || null,
    mandate_version: act.mandate_id ? (platform.cognitionStore?.getMandate?.(act.mandate_id)?.version ?? null) : null,
    evidence_version: evidenceVersion,
    target_version: record?.revision ?? null,
    stop_epoch: actStopEpoch,
    payload: {
      objective: act.objective || act.summary || parsed.conclusion || '',
      summary: act.summary || parsed.conclusion || '',
      expected_gain: act.expected_gain || parsed.expected_gain || '',
      delivery_scope: act.delivery_scope || 'room_or_hub',
      suggested_engine: act.engine_id || act.suggested_engine || null,
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
    },
    now_ms: nowMs,
  });
  if (savedAct?.id) createdActionIds.push(savedAct.id);
}

function queueExperimentOrSuggest({ platform, parsed, decisionType, actor, targetKind, targetId, record, evidenceVersion, parentDecisionId,
  batchId, nowMs, createdActionIds, decisionId, act, actPrivateRooms, actRoomId, actStopEpoch, idempKey }) {
  // Verify candidate mandate exists, is active, AND explicitly covers the target room before queuing!
  const mandate = act.mandate_id ? platform.cognitionStore?.getMandate?.(act.mandate_id) : null;
  const mandateRooms = Array.isArray(mandate?.scope?.rooms) && mandate.scope.rooms.length
    ? mandate.scope.rooms
    : (mandate?.room_id ? [mandate.room_id] : []);
  const targetRoom = actRoomId || (mandateRooms.length === 1 ? mandateRooms[0] : null);
  const mandateCoversRoom = !mandateRooms.length || (targetRoom && mandateRooms.includes(targetRoom));
  const targetRoomRec = targetRoom ? platform.store?.get?.('rooms', targetRoom) : null;
  const targetRoomLive = !targetRoom || (targetRoomRec && !targetRoomRec.archivedAt && !platform.deliveries?.isRoomStopped?.(targetRoom));
  if (mandate && mandate.status === 'active' && mandateCoversRoom && targetRoomLive) {
    const savedAct = platform.cognitionStore?.upsertFollowUpAction?.({
      idempotency_key: idempKey,
      action_kind: 'autonomous_experiment',
      decision_id: decisionId,
      parent_decision_id: parentDecisionId,
      batch_id: batchId,
      target_kind: targetKind,
      target_id: targetId,
      room_id: targetRoom,
      mandate_id: mandate.id,
      mandate_version: mandate.version,
      evidence_version: evidenceVersion,
      target_version: record?.revision ?? null,
      stop_epoch: actStopEpoch,
      payload: {
        title: act.title || act.summary || parsed.conclusion || '自主实验',
        objective: act.objective || act.summary || parsed.conclusion || '',
        engine_id: act.engine_id || mandate.resources?.engines?.[0] || 'codex',
        baseline_summary: act.baseline_summary || '',
        expected_improvement: act.expected_improvement || act.expected_gain || parsed.expected_gain || '',
        evaluation_plan: act.evaluation_plan || '',
        delivery_target: mandate.delivery_target || 'summon_hub',
        evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
      },
      now_ms: nowMs,
    });
    if (savedAct?.id) createdActionIds.push(savedAct.id);
  } else if (platform.field?.recordIdea && (act.title || act.summary || parsed.conclusion)) {
    try {
      platform.field.recordIdea({
        domain: 'team.reflect',
        room_id: actRoomId,
        visibility: actPrivateRooms.size > 0 ? 'domain_private' : 'shared_signal',
        subject: `${decisionType}:${targetId || decisionId}`,
        title: String(act.title || act.summary || parsed.conclusion),
        summary: `${parsed.conclusion || act.summary}（当前无有效常驻授权覆盖此目标实验，转为建议供确认）`,
        suggested_action: act.objective || act.suggested_action || act.summary || null,
        blocked_by: [mandate && !mandateCoversRoom ? 'mandate_scope_mismatch' : 'missing_active_mandate'],
        decision_id: decisionId,
        tension_id: targetKind === 'cognitive_tension' ? targetId : null,
        evidence_refs: Array.isArray(parsed.evidence_refs)
          ? parsed.evidence_refs.map(e => ({ kind: e.source_kind || 'tool_result', id: e.source_id || targetId || decisionId }))
          : [],
      }, actor);
    } catch {}
  }
}

function proposeIdea({ platform, parsed, decisionType, actor, targetKind, targetId, createdActionIds, decisionId, act,
  actPrivateRooms, actRoomId }) {
  try {
    const idea = platform.field.recordIdea({
      domain: 'team.reflect',
      room_id: actRoomId,
      visibility: actPrivateRooms.size > 0 ? 'domain_private' : 'shared_signal',
      subject: `${decisionType}:${targetId || decisionId}`,
      title: String(act.title || act.summary || parsed.conclusion),
      summary: parsed.conclusion || act.summary || '',
      suggested_action: act.suggested_action || act.summary || null,
      blocked_by: Array.isArray(parsed.restart_conditions) ? parsed.restart_conditions.map(String) : [],
      decision_id: decisionId,
      tension_id: targetKind === 'cognitive_tension' ? targetId : null,
      evidence_refs: Array.isArray(parsed.evidence_refs)
        ? parsed.evidence_refs.map(e => ({ kind: e.source_kind || 'tool_result', id: e.source_id || targetId || decisionId }))
        : [],
    }, actor);
    if (idea?.id) createdActionIds.push(`idea:${idea.id}`);
  } catch {}
}

function advanceQuestion({ platform, targetId, record, evidenceVersion, nowIso, decisionId, hasWait, hasResolve, hasAbandon,
  restartConds, reactSources, waitReason, nextCheckAt }) {
  const liveQ = platform.store.get('open-questions', targetId) || record;
  if (liveQ) {
    // Terminal guard: a late reflection must NEVER reopen or overwrite an already resolved/abandoned question.
    if (['resolved', 'abandoned'].includes(liveQ.status)) return;
    const liveEv = liveQ.evidence_version || 1;
    const concurrentNewer = liveEv > evidenceVersion;
    // CRITICAL FIX (Section 4.3 #4): Empty restart_conditions NEVER implies resolved!
    // Only mark resolved/abandoned when explicitly chosen (and no concurrent newer evidence arrived).
    const nextStatus = concurrentNewer
      ? 'open'
      : (hasAbandon
        ? 'abandoned'
        : hasResolve
          ? 'resolved'
          : (hasWait || restartConds.length ? 'waiting' : 'open'));
    platform.cognitionStore.upsertOpenQuestion({
      id: liveQ.id,
      decision_impact: liveQ.decision_impact,
      evidence_version_processed: Math.max(liveQ.evidence_version_processed || 0, evidenceVersion),
      wait_reason: waitReason,
      restart_conditions: restartConds,
      ...(reactSources ? { reactivation_sources: reactSources } : {}),
      pending_reactivation_signals: concurrentNewer ? liveQ.pending_reactivation_signals : [],
      next_check_at: nextCheckAt,
      last_decision_id: decisionId,
      status: nextStatus,
      last_checked_at: nowIso,
    });
  }
}

function advanceTension({ platform, parsed, actor, targetId, record, evidenceVersion, nowMs, hasInvestigate, hasResolve, hasAbandon,
  restartConds, reactSources, waitReason, nextCheckAt }) {
  const liveT = platform.field?.getTension?.(targetId) || record;
  if (liveT) {
    // Terminal guard: never mutate a tension already closed while reflection was in flight.
    if (['resolved', 'dismissed', 'expired'].includes(liveT.status)) return;
    const liveEv = liveT.evidence_version || 1;
    const concurrentNewer = liveEv > evidenceVersion;
    if (!concurrentNewer && (hasAbandon || hasResolve) && !hasInvestigate) {
      try {
        platform.field.resolveTension(
          liveT.id,
          liveT.revision,
          actor,
          parsed.abandon_reason || parsed.conclusion || '反思判断已结案',
        );
      } catch {}
    } else {
      // Always pass nextCheckAt explicitly (including null) so expired next_check_at is cleared after re-check!
      platform.field.markConsidered(liveT.id, {
        processedEvidenceVersion: Math.max(liveT.processed_evidence_version || 0, evidenceVersion),
        waitReason,
        reactivationConditions: restartConds,
        ...(reactSources ? { reactivationSources: reactSources } : {}),
        nextCheckAt,
        clearPendingSignals: !concurrentNewer,
        nowMs,
      });
    }
  }
}

function persistDiscoveryWait({ platform, parsed, actor, roomId, nowMs, privateEvidenceRooms, decisionId, hasWait, waitPayload,
  restartConds, reactSources, waitReason, nextCheckAt }) {
  // If discovery left a future wait/observation condition, persist a real cognitive tension with processed_evidence_version: 1
  // so it waits cleanly for nextCheckAt or reactivation_sources instead of waking early on the next tick!
  if (hasWait && waitPayload && platform.field?.postTension) {
    try {
      const waitRoomId = roomId || waitPayload.target_room_id || (privateEvidenceRooms.size === 1 ? [...privateEvidenceRooms][0] : null);
      platform.field.postTension({
        domain: 'team.reflect',
        tension_type: 'cognitive',
        subject: `discovery:${waitPayload.subject || decisionId}`,
        summary: waitPayload.summary || parsed.conclusion || '主动发现留下的待观察事项',
        visibility: (waitRoomId || privateEvidenceRooms.size > 0) ? 'domain_private' : 'shared_signal',
        room_id: waitRoomId,
        processed_evidence_version: 1,
        wait_reason: waitReason,
        reactivation_conditions: restartConds,
        reactivation_sources: reactSources || [],
        ...(nextCheckAt ? { next_check_at: nextCheckAt } : {}),
        energy: 0.65,
        expires_in_hours: 168,
        now_ms: nowMs,
      }, actor);
    } catch {}
  }
}

export function persistFollowups({ platform, parsed, decisionType, actor, roomId, targetKind, targetId, record, evidenceVersion,
  parentDecisionId, batchId, nowMs, nowIso, chosenActions, createdActionIds, liveStopEpoch, startStopEpochs = null,
  privateEvidenceRooms, decisionId, decisionRec }) {
  // 3. Persist durable follow-up actions for EVERY actionable choice
  let hasInvestigate = false;
  let hasWait = false;
  let hasResolve = false;
  let hasAbandon = Boolean(parsed.abandon);
  let waitPayload = null;

  for (let idx = 0; idx < chosenActions.length; idx++) {
    const act = chosenActions[idx];
    const rawActRoom = act.target_room_id || roomId || null;
    // Privacy fence ONLY for genuinely private/DM/restricted sources (ordinary same-user group evidence may inform another target room).
    const actPrivateRooms = new Set([
      ...privateEvidenceRooms,
      ...inferPrivateRoomsFromEvidence(platform, act.evidence_refs || []),
    ]);
    if (rawActRoom && [...actPrivateRooms].some(r => r !== rawActRoom)) {
      continue;
    }
    const actRoomId = rawActRoom || (actPrivateRooms.size === 1 ? [...actPrivateRooms][0] : null);
    const actStopEpoch = actRoomId ? (platform.deliveries?.roomStopEpoch?.(actRoomId) ?? 0) : liveStopEpoch;
    // Guard against archived rooms or rooms stopped while reflection was running.
    if (actRoomId && ['investigate', 'handoff_main', 'autonomous_experiment'].includes(act.kind)) {
      const targetRoomRec = platform.store?.get?.('rooms', actRoomId);
      if (!targetRoomRec || targetRoomRec.archivedAt) {
        continue;
      }
      const startedEpoch = startStopEpochs instanceof Map && startStopEpochs.has(actRoomId)
        ? startStopEpochs.get(actRoomId)
        : null;
      if ((startedEpoch !== null && actStopEpoch > startedEpoch) || platform.deliveries?.isRoomStopped?.(actRoomId)) {
        continue;
      }
    }
    const idempKey = `${decisionId}:${act.kind}:${idx}`;

    if (act.kind === 'investigate') {
      hasInvestigate = true;
      queueInvestigation({ platform, parsed, actor, targetKind, targetId, record, evidenceVersion, parentDecisionId, batchId, nowMs,
        createdActionIds, decisionId, act, actRoomId, actStopEpoch, idempKey });
    } else if (act.kind === 'handoff_main') {
      queueHandoff({ platform, parsed, targetKind, targetId, record, evidenceVersion, parentDecisionId, batchId, nowMs,
        createdActionIds, decisionId, act, actRoomId, actStopEpoch, idempKey });
    } else if (act.kind === 'autonomous_experiment') {
      queueExperimentOrSuggest({ platform, parsed, decisionType, actor, targetKind, targetId, record, evidenceVersion, parentDecisionId,
        batchId, nowMs, createdActionIds, decisionId, act, actPrivateRooms, actRoomId, actStopEpoch, idempKey });
    } else if (act.kind === 'propose_idea' && platform.field?.recordIdea) {
      proposeIdea({ platform, parsed, decisionType, actor, targetKind, targetId, createdActionIds, decisionId, act,
        actPrivateRooms, actRoomId });
    } else if (act.kind === 'wait' || act.kind === 'defer') {
      hasWait = true;
      waitPayload = act;
    } else if (act.kind === 'resolve') {
      hasResolve = true;
    } else if (act.kind === 'abandon') {
      hasAbandon = true;
    }
  }

  // Attach created action_ids onto decision record for complete end-to-end traceability
  if (createdActionIds.length && decisionRec?.id) {
    try {
      platform.store.save('cognition-decisions', {
        id: decisionRec.id,
        action_ids: createdActionIds,
        updated_at: nowIso,
      });
    } catch {}
  }
  return { hasInvestigate, hasWait, hasResolve, hasAbandon, waitPayload };
}

export function advanceReflectionTarget({ platform, parsed, actor, roomId, targetKind, targetId, record, evidenceVersion, nowMs, nowIso,
  privateEvidenceRooms, decisionId, hasInvestigate, hasWait, hasResolve, hasAbandon, waitPayload }) {
  // 4. ONLY AFTER decision + follow-up actions are persisted, advance target processed_evidence_version!
  // Check live evidence_version so an old decision NEVER closes a newer concurrent evidence_version!
  const restartConds = [
    ...(Array.isArray(waitPayload?.reactivation_conditions) ? waitPayload.reactivation_conditions : []),
    ...(Array.isArray(parsed.restart_conditions) ? parsed.restart_conditions : []),
  ].map(String).filter(Boolean);
  const reactSources = Array.isArray(waitPayload?.reactivation_sources) ? waitPayload.reactivation_sources.filter(Boolean) : undefined;
  const waitReason = waitPayload?.wait_reason || waitPayload?.summary || restartConds[0] || null;
  const nextCheckAt = waitPayload?.next_check_at && Number.isFinite(Date.parse(waitPayload.next_check_at))
    ? new Date(Date.parse(waitPayload.next_check_at)).toISOString()
    : null;

  if (targetKind === 'open_question' && targetId) {
    advanceQuestion({ platform, targetId, record, evidenceVersion, nowIso, decisionId, hasWait, hasResolve, hasAbandon,
      restartConds, reactSources, waitReason, nextCheckAt });
  } else if (targetKind === 'cognitive_tension' && targetId) {
    advanceTension({ platform, parsed, actor, targetId, record, evidenceVersion, nowMs, hasInvestigate, hasResolve, hasAbandon,
      restartConds, reactSources, waitReason, nextCheckAt });
  } else if (targetKind === 'discovery_batch') {
    persistDiscoveryWait({ platform, parsed, actor, roomId, nowMs, privateEvidenceRooms, decisionId, hasWait, waitPayload,
      restartConds, reactSources, waitReason, nextCheckAt });
  }
}

export function recordReflectionDecision({ platform, parsed, decisionType, actor, roomId, targetKind, targetId, record, evidenceVersion,
  parentDecisionId, batchId, totalTokens, chosenActions, primaryKind, allAllowed, stopReason, decisionId,
  requiredAuthority }) {
  // 2. Save decision record first so follow-up actions bind to its stable decision_id
  return platform.cognitionStore?.recordDecision?.({
    id: decisionId,
    decision_type: decisionType,
    actor,
    room_id: roomId,
    question_id: targetKind === 'open_question' ? targetId : null,
    tension_id: targetKind === 'cognitive_tension' ? targetId : null,
    parent_decision_id: parentDecisionId,
    batch_id: batchId,
    evidence_version: evidenceVersion,
    target_version: record?.revision ?? null,
    allowed_options: allAllowed.length ? allAllowed : ['silent'],
    chosen_option: primaryKind,
    chosen_actions: chosenActions,
    required_authority: requiredAuthority,
    expected_gain: parsed.expected_gain || chosenActions.find(a => a.expected_gain)?.expected_gain || null,
    abandon_reason: parsed.abandon ? (parsed.abandon_reason || parsed.conclusion || null) : null,
    stop_reason: stopReason,
    rationale: parsed.conclusion || '',
    evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
    actual_cost: { measured_tokens: totalTokens },
    prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
  });
}
