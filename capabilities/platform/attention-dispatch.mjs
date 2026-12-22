import { DEFAULT_BATCH_CAPACITY } from './attention-admission.mjs';

export function dispatchPendingActions(scheduler, nowMs = Date.now(), settings = scheduler._proactiveSettings()) {
  if (!scheduler.cognitionStore?.listFollowUpActions) return { checked: 0, dispatched: 0, cancelled: 0 };
  const dueActions = scheduler.cognitionStore.listFollowUpActions({ dueOnly: true, nowMs });
  if (!dueActions.length) return { checked: 0, dispatched: 0, cancelled: 0 };

  let dispatched = 0;
  let cancelled = 0;

  for (const action of dueActions) {
    if (dispatched >= DEFAULT_BATCH_CAPACITY) break;
    // 1. Validate live room state & user stop_epoch
    const blocked = checkPendingAuthority(scheduler, action, nowMs);
    if (blocked) {
      if (blocked === 'cancelled') cancelled++;
      continue;
    }
    // 3. Respect proactive toggle & shadow mode for non-mandated autonomous follow-ups
    if (!action.mandate_id && settings.implicit_proactive_enabled === false) {
      continue;
    }
    if (!action.mandate_id && settings.l4_shadow_enabled === true && !action.shadow) {
      continue;
    }
    // 4. Budget admission check before claiming
    const budget = scheduler.checkDailyAutonomousBudget(nowMs);
    if (!budget.allowed) break;

    // 5. Claim and route according to action_kind
    if (action.action_kind === 'reflect_escalate') {
      const result = escalateReflection({ scheduler, action, nowMs, settings });
      if (result === 'dispatched') dispatched++;
      if (result === 'cancelled') cancelled++;
      continue;
    }

    if (action.action_kind === 'investigate') {
      const result = queueInvestigation(scheduler, action, nowMs);
      if (result === 'dispatched') dispatched++;
      continue;
    }

    if (action.action_kind === 'handoff_main' || action.action_kind === 'autonomous_experiment') {
      const result = handoffToRoom(scheduler, action, nowMs);
      if (result === 'dispatched') dispatched++;
    }
  }

  return { checked: dueActions.length, dispatched, cancelled };
}

function postHandoffTension(scheduler, nowMs, action) {
  const nowIso = new Date(nowMs).toISOString();
  const normalizedEvidence = Array.isArray(action.payload?.evidence_refs)
    ? action.payload.evidence_refs
        .filter(e => e && typeof e === 'object')
        .map(e => ({
          kind: e.kind || e.source_kind || '',
          id: e.id || e.source_id || '',
          at: e.at || e.observed_at || nowIso,
        }))
        .filter(e => e.kind && e.id)
    : [];
  const handoffBriefParts = [
    action.summary || action.payload?.objective || '来自自主发现/调查的待执行移交目标',
    action.payload?.expected_gain ? `预期收益：${action.payload.expected_gain}` : '',
    action.payload?.baseline_summary ? `基线对照：${action.payload.baseline_summary}` : '',
    action.payload?.evaluation_plan ? `评估标准：${action.payload.evaluation_plan}` : '',
    action.mandate_id ? `绑定常驻委托：${action.mandate_id} (v${action.mandate_version ?? 1})` : '',
    `跟进动作 ID：${action.id}`,
  ].filter(Boolean);
  const handoffTension = scheduler.platform.field?.postTension?.({
    domain: action.action_kind === 'autonomous_experiment' ? 'team.reflect' : 'room.work',
    tension_type: 'action',
    subject: `handoff:${action.id}`,
    summary: action.summary || action.payload?.objective || '来自自主发现/调查的待执行移交目标',
    visibility: action.room_id ? 'domain_private' : 'shared_signal',
    room_id: action.room_id || null,
    deliverable: action.payload?.deliverable || action.payload?.objective || action.summary || null,
    evidence_refs: normalizedEvidence.length
      ? normalizedEvidence
      : [{ kind: 'external_event', id: `decision:${action.decision_id || action.id}`, at: nowIso }],
    energy: 0.82,
    now_ms: nowMs,
    meta: {
      action_id: action.id,
      decision_id: action.decision_id || null,
      mandate_id: action.mandate_id || null,
      mandate_version: action.mandate_version ?? null,
      engine_id: action.payload?.engine_id || null,
      expected_gain: action.payload?.expected_gain || null,
      baseline_summary: action.payload?.baseline_summary || null,
      evaluation_plan: action.payload?.evaluation_plan || null,
      objective: action.payload?.objective || action.summary || null,
      action_kind: action.action_kind,
      autonomous_discovery_handoff: true,
    },
  }, { kind: 'platform', id: 'platform' });
  return { handoffTension, handoffBriefParts };
}

function checkPendingAuthority(scheduler, action, nowMs) {
  if (action.room_id) {
    const room = scheduler.platform.store?.get?.('rooms', action.room_id);
    if (!room || room.archivedAt) {
      scheduler.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'room_archived_or_missing', now_ms: nowMs });
      return 'cancelled';
    }
    const liveEpoch = scheduler.platform.deliveries?.roomStopEpoch?.(action.room_id) ?? 0;
    if (liveEpoch > (action.stop_epoch ?? 0)) {
      scheduler.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'room_stop_epoch_advanced', now_ms: nowMs });
      return 'cancelled';
    }
  }
  // 2. Validate live mandate authority & version when bound to a mandate
  if (action.mandate_id) {
    const mAuth = scheduler.cognitionStore.checkMandateAuthority(action.mandate_id, {
      action: action.action_kind === 'autonomous_experiment' ? 'local_experiment' : 'discover',
      expectedVersion: action.mandate_version ?? null,
      roomId: action.room_id || null,
      activeRunCount: scheduler.activeExperimentCountForMandate(action.mandate_id),
      nowMs,
    });
    if (!mAuth.allowed) {
      const transientCodes = new Set([
        'mandate_frequency_exhausted',
        'mandate_concurrency_exceeded',
        'mandate_not_yet_valid',
        'mandate_cost_budget_exceeded',
      ]);
      if (transientCodes.has(mAuth.code)) {
        scheduler.cognitionStore.updateFollowUpAction(action.id, {
          status: 'failed_retryable',
          retry_count: (action.retry_count || 0) + 1,
          retry_reason: `mandate_deferred:${mAuth.code}`,
          next_run_at: new Date(nowMs + 30 * 60_000).toISOString(),
          now_ms: nowMs,
        });
        return 'deferred';
      }
      scheduler.cognitionStore.updateFollowUpAction(action.id, {
        status: 'cancelled',
        retry_reason: `mandate_invalid:${mAuth.code || mAuth.reason}`,
        now_ms: nowMs,
      });
      return 'cancelled';
    }
  }
}

function escalateReflection({ scheduler, action, nowMs, settings }) {
  const claimed = scheduler.cognitionStore.claimFollowUpAction(action.id, { owner: 'attention_scheduler', nowMs });
  if (!claimed) return 'deferred';
  const tension = action.target_kind === 'cognitive_tension' || action.target_kind === 'tension'
    ? scheduler.platform.field?.getTension?.(action.target_id)
    : null;
  const question = action.target_kind === 'open_question'
    ? scheduler.cognitionStore.getOpenQuestion?.(action.target_id)
    : null;
  const record = tension || question || action.payload?.record || null;
  if (!record) {
    scheduler.cognitionStore.updateFollowUpAction(action.id, { status: 'cancelled', retry_reason: 'target_missing', now_ms: nowMs });
    return 'cancelled';
  }
  const enq = scheduler.platform.runtime?.reflection?.enqueue?.({
    problemId: action.target_id,
    kind: question ? 'open_question' : 'cognitive_tension',
    roomId: action.room_id || record.room_id || null,
    record,
    structuralScore: 1,
    shadow: Boolean(action.shadow || settings.l4_shadow_enabled === true),
    actionId: action.id,
  });
  if (enq?.queued || enq === true) {
    return 'dispatched';
  } else {
    scheduler.cognitionStore.updateFollowUpAction(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: enq?.reason || 'reflection_queue_busy',
      next_run_at: new Date(nowMs + 2 * 60_000).toISOString(),
      now_ms: nowMs,
    });
  }
  return 'deferred';
}

function queueInvestigation(scheduler, action, nowMs) {
  const claimed = scheduler.cognitionStore.claimFollowUpAction(action.id, { owner: 'reflection_runtime', nowMs });
  if (!claimed) return 'deferred';
  const enq = scheduler.platform.runtime?.reflection?.enqueueInvestigation?.(claimed);
  if (enq?.queued) {
    return 'dispatched';
  } else {
    scheduler.cognitionStore.updateFollowUpAction(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: enq?.reason || 'investigation_queue_busy',
      next_run_at: new Date(nowMs + 2 * 60_000).toISOString(),
      now_ms: nowMs,
    });
  }
  return 'deferred';
}

function handoffToRoom(scheduler, action, nowMs) {
  // Yield if foreground user conversation is active in target room
  if (action.room_id && !scheduler.isRoomQuietForDream(action.room_id, 0, nowMs)) {
    return 'deferred';
  }
  const claimed = scheduler.cognitionStore.claimFollowUpAction(action.id, { owner: 'main_handoff', leaseMs: 30 * 60_000, nowMs });
  if (!claimed) return 'deferred';
  const { handoffTension, handoffBriefParts } = postHandoffTension(scheduler, nowMs, action);

  const targetBotId = handoffTension ? scheduler.platform.nerves?.resolveTargetBotForTension?.(handoffTension) : null;
  if (!targetBotId || !handoffTension) {
    scheduler.cognitionStore.updateFollowUpAction(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: 'no_target_bot_available',
      next_run_at: new Date(nowMs + 5 * 60_000).toISOString(),
      now_ms: nowMs,
    });
    return 'deferred';
  }

  const triggered = scheduler.platform.nerves?.triggerFieldActivate?.(targetBotId, handoffTension, {
    sourceKey: `action:${action.id}`,
    fingerprint: `v${action.target_version || 1}:${action.retry_count || 0}`,
    triggerType: action.action_kind,
    bypassGuard: Boolean(action.mandate_id),
    extraEventFields: {
      action_id: action.id,
      decision_id: action.decision_id || null,
      mandate_id: action.mandate_id || null,
      mandate_version: action.mandate_version ?? null,
      engine_id: action.payload?.engine_id || null,
      expected_gain: action.payload?.expected_gain || null,
      baseline_summary: action.payload?.baseline_summary || null,
      evaluation_plan: action.payload?.evaluation_plan || null,
      handoff_mode: action.payload?.handoff_mode || 'private',
      handoff_brief: handoffBriefParts.join('\n'),
    },
  });
  if (triggered) {
    scheduler.cognitionStore.updateFollowUpAction(action.id, {
      status: 'waiting_receipt',
      owner_bot_id: targetBotId,
      receipt_ref: { kind: 'tension', id: handoffTension.id },
      now_ms: nowMs,
    });
    return 'dispatched';
  } else {
    scheduler.cognitionStore.updateFollowUpAction(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: 'trigger_field_activate_deferred',
      next_run_at: new Date(nowMs + 5 * 60_000).toISOString(),
      now_ms: nowMs,
    });
  }
}
