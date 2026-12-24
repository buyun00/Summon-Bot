import { randomUUID } from 'node:crypto';
import { clearMemberTemporaryFocus } from '../bot-management/service.mjs';
import { idOf, reject } from './contract.mjs';
import { buildOriginalRequestSnapshot, isDegradedOriginalSnapshot, resolveGoalOrigins } from './cognition-origin.mjs';
import { cleanText } from './task-display.mjs';
import { normalizeGate, normalizeIntent, normalizeOwner } from './task-plan.mjs';

export function matchExistingGoal(args, roomTasks) {
  const liveRoomTasks = roomTasks.filter(t => ['active', 'waiting'].includes(t.status));
  const reqOriginId = args.origin_message_id ? idOf(args.origin_message_id, 'event') : null;
  const normTitle = args.title ? cleanText(args.title, 100).toLowerCase() : '';
  if (!normTitle) return liveRoomTasks.length === 1 ? liveRoomTasks[0] : null;
  return liveRoomTasks.find(t => t.title.toLowerCase() === normTitle)
    || (reqOriginId ? liveRoomTasks.find(t => t.origin_message_id === reqOriginId) : null)
    || null;
}

export function clearTasks(manager, roomId, existing, actor) {
  if (existing) {
    if (actor.kind === 'bot' && manager.taskHasLiveSessions(existing)) {
      reject('task_has_live_sessions', 'Cannot clear a task that still has live running sessions.', 409);
    }
    if (['completed', 'cancelled'].includes(existing.status)) {
      manager.hideFromPanel(roomId, existing.id);
    } else {
      manager.remove(roomId, existing.id);
    }
    const remainingWaiting = manager.findIdleWaitingTasks(roomId);
    return {
      room_id: roomId,
      task_id: existing.id,
      cleared: true,
      task: null,
      ...(remainingWaiting.length ? { remaining_waiting_tasks: remainingWaiting } : {}),
    };
  }
  const clearable = manager.rawForRoom(roomId).filter(t =>
    !t.panel_hidden_at
    && !t.gate?.locked
    && (['completed', 'cancelled', 'waiting'].includes(t.status) || t.stalled)
    && !manager.taskHasLiveSessions(t),
  );
  for (const item of clearable) {
    if (['completed', 'cancelled'].includes(item.status)) manager.hideFromPanel(roomId, item.id);
    else manager.remove(roomId, item.id);
  }
  return { room_id: roomId, cleared: true, cleared_count: clearable.length, task: null };
}

// Both paths run inside the tool's transaction. A later validation failure must undo consumption.
export function releasePriorGate(manager, args, roomId, actor) {
  if (actor.kind !== 'bot' || args.intent === 'inquiry') return null;
  const locked = manager.findLockedGateForRoom(roomId);
  if (!locked) return null;
  if (!args.release_message_id) {
    reject('gate_locked', `目标「${locked.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可开启下一阶段执行任务（如用户已在群内明确放行，请附带 release_message_id）。`, 409, { gate_id: locked.gate?.gate_id });
  }
  const check = manager.consumeAndUnlockGateInTx({ roomId, task: locked, releaseMessageId: args.release_message_id, actor });
  if (!check.approved) {
    reject('gate_locked', `目标「${locked.title}」的阶段门禁核验未通过（${check.reason}），暂不可开启下一阶段执行任务。`, 409, { gate_id: locked.gate?.gate_id, reason_code: check.code });
  }
  return check.idempotent ? null : locked.id;
}

export function releaseExistingGate(manager, args, roomId, existing, actor) {
  const check = manager.consumeAndUnlockGateInTx({ roomId, task: existing, releaseMessageId: args.release_message_id, actor });
  if (!check.approved) {
    reject('gate_locked', `目标「${existing.title}」的阶段门禁放行核验未通过：${check.reason}`, 409, {
      gate_id: existing.gate.gate_id,
      goal_revision: existing.goal_revision || 1,
      reason_code: check.code,
    });
  }
  return check.idempotent ? null : existing.id;
}

export function taskDetails(manager, args, room, actor, existing) {
  const title = args.title !== undefined ? cleanText(args.title, 100) : (existing?.title || '');
  if (!title) reject('invalid_task', 'Task title cannot be empty');

  const done_criteria = args.done_criteria !== undefined
    ? cleanText(args.done_criteria, 400)
    : (existing?.done_criteria || '');

  const memberNameMap = manager.memberNameMapForRoom(room);
  const owner_bot_id = args.owner !== undefined
    ? (normalizeOwner(args.owner, room.members, memberNameMap) || (actor.kind === 'bot' ? actor.id : room.lead_bot_id || null))
    : (existing?.owner_bot_id || (actor.kind === 'bot' ? actor.id : room.lead_bot_id || null));

  const raw_origin_message_id = args.origin_message_id !== undefined
    ? (args.origin_message_id ? idOf(args.origin_message_id, 'event') : null)
    : (existing?.origin_message_id ?? null);
  const resolvedOrigin = resolveGoalOrigins(manager.platform?.store, {
    roomId: room?.id || null,
    originMessageId: raw_origin_message_id,
    triggerMessageId: raw_origin_message_id,
    task: existing || null,
    roomService: manager.platform?.room || null,
  });
  const existingSnapshotHealthy = existing?.original_request_snapshot && !isDegradedOriginalSnapshot(existing.original_request_snapshot);
  const goal_origin_message_id = (existingSnapshotHealthy ? existing?.goal_origin_message_id : null)
    || resolvedOrigin.goal_origin_message_id
    || existing?.goal_origin_message_id
    || null;
  const origin_message_id = goal_origin_message_id || raw_origin_message_id;
  const trigger_message_id = resolvedOrigin.trigger_message_id || raw_origin_message_id || existing?.trigger_message_id || null;
  const original_request_snapshot = existingSnapshotHealthy
    ? existing.original_request_snapshot
    : (resolvedOrigin.goal_origin_message ? buildOriginalRequestSnapshot(resolvedOrigin.goal_origin_message) : existing?.original_request_snapshot || null);
  const original_request_gap = (!original_request_snapshot || isDegradedOriginalSnapshot(original_request_snapshot)) && resolvedOrigin.original_request_gap;
  return {
    title, done_criteria, owner_bot_id, origin_message_id, goal_origin_message_id,
    trigger_message_id, original_request_snapshot, original_request_gap, memberNameMap,
  };
}

function goalRevision(args, existing, details, plan, actor, nowIso) {
  const isCreating = !existing;
  const { title, done_criteria } = details;
  const { intent, steps } = plan;
  const prevGoalRevision = existing?.goal_revision || 1;
  const normalizedNewConstraints = Array.isArray(args.active_constraints)
    ? args.active_constraints.map(c => (typeof c === 'string'
      ? { text: cleanText(c), updated_at: nowIso }
      : { ...c, text: cleanText(c?.text || ''), updated_at: c?.updated_at || nowIso }
    )).filter(c => c.text)
    : null;
  const prevConstraintTexts = (existing?.active_constraints || []).map(c => cleanText(typeof c === 'string' ? c : (c?.text || ''))).filter(Boolean);
  const nextConstraintTexts = normalizedNewConstraints ? normalizedNewConstraints.map(c => c.text) : prevConstraintTexts;
  const constraintsActuallyChanged = normalizedNewConstraints !== null && (
    prevConstraintTexts.length !== nextConstraintTexts.length
    || prevConstraintTexts.some((t, i) => t !== nextConstraintTexts[i])
  );
  const prevStepSig = (existing?.steps || []).map(s => `${s.id}|${s.title}|${s.owner || ''}`).join('\n');
  const nextStepSig = steps.map(s => `${s.id}|${s.title}|${s.owner || ''}`).join('\n');
  const stepsStructureActuallyChanged = Boolean(
    args.replace_steps === true && prevStepSig !== nextStepSig
  ) || Boolean(
    Array.isArray(args.remove_step_ids) && args.remove_step_ids.length > 0
    && (existing?.steps || []).some(s => args.remove_step_ids.includes(s.id))
  );

  const isReopeningFromTerminal = Boolean(
    !isCreating
    && ['completed', 'cancelled'].includes(existing.status)
    && !['completed', 'cancelled'].includes(plan.status),
  );
  const hasRejectionOrReopen = Boolean(
    isReopeningFromTerminal
    || (typeof args.reopen_reason === 'string' && args.reopen_reason.trim())
    || (typeof args.rejection_reason === 'string' && args.rejection_reason.trim())
    || (typeof args.rejected_artifact_version === 'string' && args.rejected_artifact_version.trim()),
  );
  const goalScopeChanged = !isCreating && (
    existing.title !== title
    || (existing.done_criteria || '') !== done_criteria
    || normalizeIntent(existing.intent) !== intent
    || stepsStructureActuallyChanged
    || constraintsActuallyChanged
    || hasRejectionOrReopen
  );
  const goal_revision = isCreating ? 1 : (goalScopeChanged ? (prevGoalRevision + 1) : prevGoalRevision);
  const gate = goalScopeChanged && plan.gate?.locked
    ? normalizeGate(plan.gate, plan.gate, { goalRevision: goal_revision, forceRotate: true })
    : plan.gate;
  const source_kind = args.source_kind && ['user', 'task', 'mandate', 'autonomous'].includes(args.source_kind)
    ? args.source_kind
    : (existing?.source_kind || 'user');
  const mandate_id = args.mandate_id !== undefined ? (args.mandate_id || null) : (existing?.mandate_id || null);
  const mandate_version = args.mandate_version !== undefined
    ? (Number.isSafeInteger(Number(args.mandate_version)) ? Number(args.mandate_version) : null)
    : (existing?.mandate_version ?? null);
  const active_constraints = normalizedNewConstraints !== null
    ? normalizedNewConstraints.map(c => ({ ...c, goal_revision: c.goal_revision ?? goal_revision }))
    : (existing?.active_constraints || []);
  const changeNote = cleanText(args.rejection_reason || args.reopen_reason || '');
  const constraint_changes = goalScopeChanged
    ? [...(existing?.constraint_changes || []), {
        goal_revision,
        at: nowIso,
        by: actor?.id || 'user',
        title,
        done_criteria,
        ...(changeNote ? { note: changeNote } : {}),
        ...(args.rejected_artifact_version ? { rejected_artifact_version: cleanText(String(args.rejected_artifact_version)) } : {}),
      }]
    : (existing?.constraint_changes || []);
  return { goalScopeChanged, gate, goal_revision, source_kind, mandate_id, mandate_version, active_constraints, constraint_changes };
}

function mergeExecutionPreferences(existingPrefs, incomingPrefs, nowIso) {
  const prev = existingPrefs && typeof existingPrefs === 'object' ? { ...existingPrefs } : {};
  if (!incomingPrefs || typeof incomingPrefs !== 'object' || Array.isArray(incomingPrefs)) {
    return Object.keys(prev).length ? prev : null;
  }
  const SLOTS = ['speed', 'engine', 'parallelism', 'delivery_cadence'];
  for (const slot of SLOTS) {
    if (!Object.hasOwn(incomingPrefs, slot)) continue;
    const raw = incomingPrefs[slot];
    if (raw === null || raw === '') {
      delete prev[slot];
      continue;
    }
    if (typeof raw === 'string') {
      const val = cleanText(raw, 240);
      if (val) prev[slot] = { value: val, updated_at: nowIso };
    } else if (typeof raw === 'object') {
      const val = cleanText(raw.value ?? raw.text ?? '', 240);
      if (!val) {
        delete prev[slot];
      } else {
        prev[slot] = {
          value: val,
          ...(raw.source_message_id ? { source_message_id: String(raw.source_message_id).trim() } : {}),
          ...(raw.scope ? { scope: cleanText(raw.scope, 64) } : {}),
          ...(raw.expires_at ? { expires_at: String(raw.expires_at).trim() } : {}),
          updated_at: nowIso,
        };
      }
    }
  }
  return Object.keys(prev).length ? prev : null;
}

function mergeRejectedRoutes(existingRoutes, existingWithdrawn, incomingRoutes, actor, nowIso) {
  const routeKey = (route, scope) => `${String(route || '').trim().toLowerCase()}::${String(scope || '').trim().toLowerCase()}`;
  const byKey = new Map();
  for (const item of (Array.isArray(existingRoutes) ? existingRoutes : [])) {
    if (item && typeof item.route === 'string' && item.route.trim()) {
      byKey.set(routeKey(item.route, item.scope), item);
    }
  }
  const withdrawnSet = new Set(Array.isArray(existingWithdrawn) ? existingWithdrawn : []);
  if (Array.isArray(incomingRoutes)) {
    for (const raw of incomingRoutes) {
      if (!raw) continue;
      if (typeof raw === 'string') {
        const route = cleanText(raw, 180);
        if (!route) continue;
        const k = routeKey(route, '');
        withdrawnSet.delete(k);
        byKey.set(k, { route, reason: null, scope: null, reconsider_if: null, recorded_by: actor?.id || 'bot', updated_at: nowIso });
      } else if (typeof raw === 'object' && typeof raw.route === 'string' && raw.route.trim()) {
        const route = cleanText(raw.route, 180);
        const scope = raw.scope ? cleanText(raw.scope, 120) : null;
        if (raw.remove === true) {
          if (scope) {
            const k = routeKey(route, scope);
            byKey.delete(k);
            withdrawnSet.add(k);
          } else {
            for (const [k, v] of [...byKey.entries()]) {
              if (String(v.route || '').trim().toLowerCase() === route.toLowerCase()) {
                byKey.delete(k);
                withdrawnSet.add(k);
              }
            }
            withdrawnSet.add(routeKey(route, ''));
          }
          continue;
        }
        const k = routeKey(route, scope);
        withdrawnSet.delete(k);
        byKey.set(k, {
          route,
          scope,
          reason: raw.reason ? cleanText(raw.reason, 280) : null,
          reconsider_if: raw.reconsider_if ? cleanText(raw.reconsider_if, 240) : null,
          ...(raw.source_message_id ? { source_message_id: String(raw.source_message_id).trim() } : {}),
          recorded_by: actor?.id || 'bot',
          updated_at: nowIso,
        });
      }
    }
  }
  return {
    rejected_routes: [...byKey.values()],
    withdrawn_rejected_routes: [...withdrawnSet],
  };
}

export function taskChange({ args, existing, details, plan, actor, roomId, nowIso, appendMilestone }) {
  const isCreating = !existing;
  const { title, done_criteria, owner_bot_id, origin_message_id, goal_origin_message_id, trigger_message_id, original_request_snapshot, original_request_gap } = details;
  const { intent, steps, status, waiting_reason } = plan;
  const live_summary = args.live_summary !== undefined
    ? cleanText(args.live_summary, 140)
    : (existing?.live_summary || '');
  const live_summary_scope = args.live_summary !== undefined
    ? 'task'
    : (existing?.live_summary_scope || (live_summary ? 'task' : null));
  const live_summary_updated_at = args.live_summary !== undefined
    ? nowIso
    : (existing?.live_summary_updated_at || null);

  const substantiveChange = isCreating
    || existing.status !== status
    || normalizeIntent(existing.intent) !== intent
    || existing.title !== title
    || existing.owner_bot_id !== owner_bot_id
    || (existing.steps?.length || 0) !== steps.length
    || steps.some((step, idx) => {
      const prev = existing.steps?.[idx];
      return !prev || prev.id !== step.id || prev.status !== step.status || prev.owner !== step.owner || prev.title !== step.title;
    });

  const { goalScopeChanged, gate, goal_revision, source_kind, mandate_id, mandate_version, active_constraints, constraint_changes } =
    goalRevision(args, existing, details, plan, actor, nowIso);
  const execution_preferences = mergeExecutionPreferences(existing?.execution_preferences, args.execution_preferences, nowIso);
  const { rejected_routes, withdrawn_rejected_routes } = mergeRejectedRoutes(
    existing?.rejected_routes,
    existing?.withdrawn_rejected_routes,
    args.rejected_routes,
    actor,
    nowIso,
  );
  const taskId = existing?.id || randomUUID();
  const milestones = status === 'completed' && existing?.status !== 'completed'
    ? appendMilestone(existing || {}, `已完成：${title}`, 'done')
    : (existing?.milestones || []);
  const isTerminal = status === 'completed' || status === 'cancelled';
  const terminal_at = isTerminal ? (existing?.terminal_at || nowIso) : null;
  const panel_hidden_at = isTerminal
    ? (status === 'cancelled' ? (existing?.panel_hidden_at || nowIso) : (existing?.panel_hidden_at ?? null))
    : null;

  const record = {
    id: taskId,
    room_id: roomId,
    title,
    intent,
    done_criteria,
    goal_revision,
    source_kind,
    ...(mandate_id ? { mandate_id } : {}),
    ...(mandate_version != null ? { mandate_version } : {}),
    // Always persist active_constraints, execution_preferences, and rejected_routes explicitly so deleting the last item overwrites stored values in store.save!
    active_constraints,
    execution_preferences: execution_preferences ?? null,
    rejected_routes,
    withdrawn_rejected_routes,
    ...(constraint_changes.length ? { constraint_changes } : {}),
    status,
    status_label: null,
    terminal_at,
    panel_hidden_at,
    gate,
    auto_created: false,
    owner_bot_id,
    origin_message_id,
    ...(goal_origin_message_id ? { goal_origin_message_id } : {}),
    ...(trigger_message_id ? { trigger_message_id } : {}),
    ...(original_request_snapshot ? { original_request_snapshot } : {}),
    ...(original_request_gap ? { original_request_gap: true } : {}),
    ...(typeof args.first_feedback_point === 'string' && args.first_feedback_point.trim()
      ? { first_feedback_point: cleanText(args.first_feedback_point, 320) }
      : (existing?.first_feedback_point ? { first_feedback_point: existing.first_feedback_point } : {})),
    session_ids: existing?.session_ids || [],
    steps,
    live_summary,
    live_summary_scope,
    live_summary_updated_at,
    milestones,
    alert: status === 'completed'
      ? null
      : (existing?.alert && !existing.alert.resolved
          ? { ...existing.alert, resolved: true, resolved_at: nowIso }
          : (existing?.alert ?? null)),
    waiting_reason,
    audit_count: substantiveChange ? 0 : (existing?.audit_count ?? 0),
    last_audit_at: substantiveChange ? null : (existing?.last_audit_at ?? null),
    stalled: substantiveChange ? false : (existing?.stalled ?? false),
    stall_reason: substantiveChange ? null : (existing?.stall_reason ?? null),
    last_progress_at: substantiveChange ? nowIso : (existing?.last_progress_at || nowIso),
    revision: (existing?.revision ?? 0) + 1,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    updated_by: actor,
  };
  return { record, goalScopeChanged };
}

function recordFeedback(platform, existing, saved, goalScopeChanged, args = {}) {
  const { status, goal_revision } = saved;
  const rejectReason = cleanText(args.rejection_reason || args.reopen_reason || '', 320);
  const rejectedVersion = typeof args.rejected_artifact_version === 'string' && args.rejected_artifact_version.trim()
    ? cleanText(args.rejected_artifact_version, 64)
    : null;
  const userMessageId = args.user_message_id ? idOf(args.user_message_id, 'event') : null;

  if (rejectReason || rejectedVersion) {
    const priorGoalRev = Number.isSafeInteger(existing?.goal_revision)
      ? existing.goal_revision
      : Math.max(1, (goal_revision || 1) - 1);
    const effectiveRejectedVersion = rejectedVersion || `g${priorGoalRev}`;
    // P4.4: Explicit artifact/direction rejection reopens affected decisions and binds feedback to the rejected (prior) version
    try {
      platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
        aspect: 'direction',
        polarity: 'negative',
        summary: rejectReason || `版本 ${effectiveRejectedVersion} 被否决，重开相关选择`,
        source_kind: userMessageId ? 'user_message' : 'user_action',
        source_id: userMessageId || `reopen:${saved.id}:${effectiveRejectedVersion}`,
        artifact_version: effectiveRejectedVersion,
        rejection_reason: rejectReason || null,
        usability_status: 'needs_rework',
        user_message_id: userMessageId,
      });
    } catch {}
    try {
      platform.cognitionStore?.reopenDecisionsForGoal?.({
        roomId: saved.room_id,
        goalId: saved.id,
        reason: rejectReason || `版本 ${effectiveRejectedVersion} 被否决`,
        artifactVersion: effectiveRejectedVersion,
        userMessageId,
      });
    } catch {}
    if (rejectedVersion && platform.cognitionStore?.markResultConfirmed) {
      try {
        // #11: NEVER blindly reject the latest delivery when a non-numeric label (e.g. "蓝色那版") is passed (could overwrite a newer accepted version!).
        // Only update delivery-results on an explicit numeric version (v2 / 2) OR a unique title/summary match.
        const parsedMatch = /^v?(\d+)$/i.exec(rejectedVersion.trim());
        let revNum = parsedMatch ? Number(parsedMatch[1]) : null;
        const resultId = `task:${saved.id}`;
        if (!revNum && platform.store) {
          const needle = rejectedVersion.trim().toLowerCase();
          const labelMatches = (platform.store.list('delivery-results') || [])
            .filter(r => r && r.room_id === saved.room_id && r.result_id === resultId
              && (String(r.title || '').toLowerCase().includes(needle) || String(r.summary || '').toLowerCase().includes(needle)));
          if (labelMatches.length === 1) revNum = Number(labelMatches[0].result_revision) || null;
        }
        if (Number.isSafeInteger(revNum) && revNum > 0) {
          platform.cognitionStore.markResultConfirmed({
            result_id: resultId,
            result_revision: revNum,
            room_id: saved.room_id,
            task_id: saved.id,
            adopted_state: 'rejected',
            rejection_reason: rejectReason || '用户否决此版本',
            user_message_id: userMessageId,
          });
        }
      } catch {}
    }
    return;
  }

  const postCompletionAdoption = status === 'completed' && existing?.status === 'completed' && args.user_adopted === true && Boolean(userMessageId);
  if (status === 'completed' && (existing?.status !== 'completed' || postCompletionAdoption)) {
    // #21: Verify user_message_id actually belongs to a direct user message (not a delegated proxy) in this room before recording 'adopted'!
    const verifiedUserMsg = args.user_adopted === true && userMessageId
      ? (() => {
          const msg = platform.room?.getMessage?.(userMessageId) || platform.store?.get?.('messages', userMessageId);
          return (msg && msg.senderId === 'user' && !msg.delegatedBy && msg.roomId === saved.room_id) ? msg : null;
        })()
      : null;
    const explicitAdoption = Boolean(verifiedUserMsg);
    if (postCompletionAdoption && !explicitAdoption) return;
    try {
      platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
        aspect: 'quality',
        polarity: explicitAdoption ? 'positive' : 'unknown',
        summary: explicitAdoption ? `任务「${saved.title}」已交付并获用户明确采纳` : `任务「${saved.title}」已执行完结交付`,
        source_kind: explicitAdoption ? 'user_message' : 'engine_receipt',
        source_id: explicitAdoption ? verifiedUserMsg.id : `task_done:${saved.id}:r${saved.revision}`,
        user_message_id: explicitAdoption ? verifiedUserMsg.id : null,
        usability_status: explicitAdoption ? 'adopted' : 'delivered',
      });
    } catch {}
    if (explicitAdoption && platform.cognitionStore?.markResultConfirmed) {
      try {
        const defaultResultId = `task:${saved.id}`;
        const savedGoalRev = saved.goal_revision || 1;
        const existingDeliveries = (platform.store?.list?.('delivery-results') || [])
          .filter(r => r && r.room_id === saved.room_id && (r.task_id === saved.id || (!r.task_id && r.result_id === defaultResultId)));

        const sent = d => d?.status === 'delivered' || d?.status === 'displayed';
        const isDeliveredRecord = r => Boolean(r.delivered_at || (Array.isArray(r.deliveries) && r.deliveries.some(sent)));
        const deliveredInMessage = (r, msgId) => Boolean(
          msgId && Array.isArray(r.deliveries) && r.deliveries.some(d => sent(d) && d.message_id === msgId),
        );

        // Priority 1: follow verifiedUserMsg.replyTo to locate the EXACT delivered version for THIS task (never reassign Task A's delivery to Task B!)
        let matchedRecord = null;
        if (verifiedUserMsg.replyTo) {
          const byReplyDelivery = existingDeliveries.filter(r =>
            deliveredInMessage(r, verifiedUserMsg.replyTo)
            && (r.goal_revision == null || Number(r.goal_revision) === savedGoalRev),
          );
          if (byReplyDelivery.length === 1) {
            matchedRecord = byReplyDelivery[0];
          } else if (byReplyDelivery.length === 0) {
            const repliedMsg = platform.room?.getMessage?.(verifiedUserMsg.replyTo)
              || platform.store?.get?.('messages', verifiedUserMsg.replyTo);
            const replyMeta = repliedMsg?.delivery_meta || repliedMsg?.card?.delivery_meta || null;
            if (replyMeta?.result_id) {
              const revNum = Number(replyMeta.result_revision) || 1;
              const candidate = existingDeliveries.find(r =>
                r.result_id === replyMeta.result_id
                && (Number(r.result_revision) || 1) === revNum
                && r.task_id === saved.id
                && (r.goal_revision == null || Number(r.goal_revision) === savedGoalRev)
                && isDeliveredRecord(r)
                && !r.deliveries?.some(d => d?.message_id === verifiedUserMsg.replyTo && !sent(d)),
              );
              if (candidate) matchedRecord = candidate;
            }
          }
        } else {
          // Priority 2: when not replying to a specific message, ONLY adopt if strictly 1 delivered version exists for this task (never guess across multiple versions or stamp unsent V3!)
          const delivered = existingDeliveries.filter(r =>
            isDeliveredRecord(r) && (r.goal_revision == null || Number(r.goal_revision) === savedGoalRev),
          );
          if (delivered.length === 1) {
            matchedRecord = delivered[0];
          }
        }

        // Only confirm an already-verified existing delivery record; NEVER fabricate or overwrite ownership via registerDeliveryResult!
        if (matchedRecord) {
          platform.cognitionStore.markResultConfirmed({
            user_id: 'user',
            result_id: matchedRecord.result_id,
            result_revision: Number(matchedRecord.result_revision) || 1,
            task_id: matchedRecord.task_id || saved.id,
            goal_revision: matchedRecord.goal_revision ?? savedGoalRev,
            adopted_state: 'adopted',
            user_message_id: verifiedUserMsg.id,
          });
        }
      } catch {}
    }
  } else if (goalScopeChanged && existing) {
    // Record substantive scope revision signal on the work case for the learning loop
    try {
      platform.cognitionStore?.recordWorkCaseFeedback?.(saved.id, {
        aspect: 'scope',
        polarity: 'correction',
        summary: `目标范围调整至 g${goal_revision}：${saved.title}`,
        source_kind: 'user_action',
        source_id: `goal_rev:${saved.id}:g${goal_revision}`,
      });
    } catch {}
  }
}

function completeTask(manager, saved, existing) {
  const { platform } = manager;
  const { room_id: roomId, id: taskId, steps } = saved;
  const clearBots = new Set();
  if (saved.owner_bot_id && saved.owner_bot_id !== 'user') clearBots.add(saved.owner_bot_id);
  for (const s of steps) {
    if (s.owner && s.owner !== 'user') clearBots.add(s.owner);
  }
  for (const botId of clearBots) {
    void platform.runtime?.dismissSuspendedRuns?.(roomId, { botId }).catch(() => {});
  }
  try { manager.closeAlertOpenQuestions?.(saved, 'task_completed'); } catch {}
  try { platform.room?.closeTaskPrompts?.(roomId, taskId, { reason: '任务已完成' }); } catch {}
  try { clearMemberTemporaryFocus(platform.store, { roomId, matterKey: taskId }); } catch {}
  try { platform.inferenceSpeed?.onTaskEnded?.(roomId, taskId, 'completed'); } catch {}
  if (existing?.status !== 'completed') {
    try { platform.nerves?.noteTaskDelivered?.(saved); } catch {}
    try { platform.tensionSupervisor?.onTaskCompletedNormally?.(roomId, saved); } catch {}
  }
}

export function notifyTaskChange(manager, saved, existing, goalScopeChanged, unlockedPriorGateTaskId, args = {}) {
  const { platform } = manager;
  const { room_id: roomId, status } = saved;
  const isCreating = !existing;
  if (isCreating || goalScopeChanged || status === 'completed' || ['completed', 'cancelled'].includes(existing?.status)) {
    manager.syncTaskOutcome(saved, {
      terminalStatus: status === 'completed' ? 'completed' : null,
    });
  }
  if (unlockedPriorGateTaskId) {
    try { platform.room?.closeTaskPrompts?.(roomId, unlockedPriorGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
  }
  recordFeedback(platform, existing, saved, goalScopeChanged, args);
  if (status === 'completed') completeTask(manager, saved, existing);
  else {
    if (isCreating || goalScopeChanged) {
      try { platform.tensionSupervisor?.onGoalOrPlanChanged?.(roomId, saved, { isNew: isCreating, scopeChanged: goalScopeChanged }); } catch {}
    }
    if (existing && Array.isArray(saved.steps) && saved.steps.length) {
      const prevById = new Map((existing.steps || []).map(s => [s.id, s]));
      const changedSteps = saved.steps.filter(s => {
        const prev = prevById.get(s.id);
        return prev && prev.status !== s.status;
      });
      if (changedSteps.length) {
        try { platform.tensionSupervisor?.onTaskStageChanged?.(roomId, saved, changedSteps); } catch {}
      }
    }
  }
}

export function completionView(manager, roomId, taskId, view) {
  const otherActive = manager.rawForRoom(roomId).some(t => t.id !== taskId && t.status === 'active');
  if (!otherActive) {
    const remainingWaiting = manager.findIdleWaitingTasks(roomId, taskId);
    if (remainingWaiting.length) {
      return {
        ...view,
        remaining_waiting_tasks: remainingWaiting,
        steward_note: `本群已无其他活跃目标，但还残留 ${remainingWaiting.length} 项搁置中的 waiting 目标（${remainingWaiting.map(w => `${w.id}:${w.title}`).join('、')}）。如已全部收官请按 task_id 逐一调用 summon_update_task(task_id:"...", clear:true) 或标 completed 清理。`,
      };
    }
  }
  return view;
}
