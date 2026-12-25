import { reject } from './contract.mjs';
import { contextRoomId, assertRoomAccess, resolveEventId } from './field-scope.mjs';

function verifyFeedbackEvidence({ sourceKind, actor, proposalRec, args, platform, roomId }) {
  let verifiedEvidenceRef = null;
  if ((sourceKind === 'sample_evidence' || sourceKind === 'tool_result') && actor.kind !== 'user') {
    const propMs = Date.parse(proposalRec?.created_at || '');
    const propGoalId = proposalRec?.goal_id || null;
    const refCandidates = Array.isArray(args.evidence_refs) ? args.evidence_refs : [];
    for (const ref of refCandidates) {
      if (!ref?.id) continue;
      if (ref.kind === 'engine_receipt' || ref.kind === 'tool_result' || ref.kind === 'test_result') {
        const sessRec = platform.store?.get?.('platform-sessions', ref.id);
        const callRec = !sessRec ? platform.store?.get?.('platform-calls', ref.id) : null;
        if (sessRec) {
          const recRoomId = sessRec.origin_room?.id || (sessRec.space?.kind === 'room' ? sessRec.space.id : null);
          const recMs = Date.parse(sessRec.updated_at || sessRec.created_at || '');
          const goalMatches = !propGoalId || !sessRec.task_id || sessRec.task_id === propGoalId;
          if (sessRec.status === 'completed' && recRoomId === roomId && goalMatches && (!Number.isFinite(propMs) || !Number.isFinite(recMs) || recMs >= propMs - 5000)) {
            verifiedEvidenceRef = { kind: 'session', id: sessRec.id };
            break;
          }
        } else if (callRec) {
          const linkedSess = callRec.session_id ? platform.store?.get?.('platform-sessions', callRec.session_id) : null;
          const callRoomId = linkedSess?.origin_room?.id || (callRec.target?.kind === 'room' ? callRec.target.id : null);
          const recMs = Date.parse(callRec.updated_at || callRec.created_at || '');
          const goalMatches = !propGoalId || !linkedSess?.task_id || linkedSess.task_id === propGoalId;
          if (callRec.status === 'completed' && callRoomId === roomId && goalMatches && (!Number.isFinite(propMs) || !Number.isFinite(recMs) || recMs >= propMs - 5000)) {
            verifiedEvidenceRef = { kind: 'call', id: callRec.id };
            break;
          }
        }
      }
    }
    // Strict fallback: ONLY match an actual sample/experiment completed session or delivery belonging to the SAME goal (never arbitrary unrelated room builds!)
    if (!verifiedEvidenceRef && proposalRec) {
      const recentDelivery = (platform.store?.list?.('delivery-results') || []).find(dr =>
        dr && dr.room_id === roomId
        && (!propGoalId ? !dr.task_id : dr.task_id === propGoalId)
        && (!Number.isFinite(propMs) || Date.parse(dr.generated_at || dr.updated_at || '') >= propMs - 5000),
      );
      if (recentDelivery) {
        verifiedEvidenceRef = { kind: 'delivery_result', id: recentDelivery.id };
      } else {
        const recentSampleSess = (platform.store?.list?.('platform-sessions') || []).find(s =>
          s && (s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId))
          && s.status === 'completed'
          && Boolean(s.sample_scope || s.experiment_id)
          && (!propGoalId ? !s.task_id : s.task_id === propGoalId)
          && (!Number.isFinite(propMs) || Date.parse(s.updated_at || s.created_at || '') >= propMs - 5000),
        );
        if (recentSampleSess) verifiedEvidenceRef = { kind: 'session', id: recentSampleSess.id };
      }
    }
  }
  return verifiedEvidenceRef;
}

export function proposeDecision({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
  if (!platform.cognitionStore?.recordProposalDecision) reject('unavailable', 'Decision store unavailable', 503);
  const rawGoalId = args.goal_id || args.task_id || null;
  const task = rawGoalId
    ? (platform.tasks?.resolveTaskInRoom?.(roomId, rawGoalId) || platform.tasks?.get?.(rawGoalId))
    : null;
  if (rawGoalId && (!task || task.room_id !== roomId)) {
    reject('task_not_found', `Task not found in this Room: ${rawGoalId}`, 404);
  }
  const goalId = task ? task.id : null;
  const stopEpoch = platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
  return platform.cognitionStore.recordProposalDecision({
    actor,
    room_id: roomId,
    goal_id: goalId,
    goal_revision: args.goal_revision ?? task?.goal_revision ?? 1,
    stop_epoch: stopEpoch,
    original_user_request: {
      origin_message_id: resolveEventId(args.origin_message_id) || task?.goal_origin_message_id || task?.origin_message_id || null,
      excerpt: args.original_request_excerpt || task?.original_request_snapshot?.text || '',
      authorization_scope: args.authorization_scope || 'partial_sample',
    },
    ai_introduced_choice: args.ai_introduced_choice || args.summary || args.title || '',
    impact_scope: args.impact_scope || 'broad_engineering',
    affected_operations: args.affected_operations || [],
    alternatives: args.alternatives || [],
    public_message_id: resolveEventId(args.public_message_id || args.message_id),
    proposed_by_bot_id: actor.kind === 'bot' ? actor.id : null,
    proposed_turn_id: context.origin?.run_id || null,
    rationale: args.rationale || args.summary || '',
    unresolved_reason: args.unresolved_reason || '',
    evidence_refs: args.evidence_refs || [],
  });
}

export function objectDecision({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
  if (!platform.cognitionStore?.addDecisionObjection) reject('unavailable', 'Decision store unavailable', 503);
  const rawGoalId = args.goal_id || args.task_id || null;
  const task = rawGoalId
    ? (platform.tasks?.resolveTaskInRoom?.(roomId, rawGoalId) || platform.tasks?.get?.(rawGoalId))
    : null;
  if (rawGoalId && (!task || task.room_id !== roomId)) {
    reject('task_not_found', `Task not found in this Room: ${rawGoalId}`, 404);
  }
  const goalId = task ? task.id : null;
  const saved = platform.cognitionStore.addDecisionObjection(args.decision_id || args.id || null, {
    actor,
    bot_id: actor.kind === 'bot' ? actor.id : null,
    room_id: roomId,
    goal_id: goalId,
    goal_revision: args.goal_revision ?? task?.goal_revision ?? 1,
    stop_epoch: platform.deliveries?.roomStopEpoch?.(roomId) ?? 0,
    ai_introduced_choice: args.ai_introduced_choice || args.title || '',
    impact_scope: args.impact_scope || 'broad_engineering',
    impact: args.impact || args.summary || args.resolution || '',
    alternative: args.alternative || args.suggested_action || '',
    message_id: resolveEventId(args.message_id || args.public_message_id),
    turn_id: context.origin?.run_id || null,
  });
  // #11: Notify responsible task owner / Room Lead / active session owners immediately so objections reach live engineering!
  try {
    const roomRec = platform.store?.get?.('rooms', roomId);
    if (roomRec && !roomRec.archivedAt && platform.tasks?.enqueueStewardEvent) {
      const recipients = new Set();
      const linkedGoal = saved.goal_id ? platform.tasks?.get?.(saved.goal_id) : task;
      if (linkedGoal?.owner_bot_id) recipients.add(linkedGoal.owner_bot_id);
      if (roomRec.lead_bot_id) recipients.add(roomRec.lead_bot_id);
      if (saved.proposed_by_bot_id) recipients.add(saved.proposed_by_bot_id);
      for (const s of (platform.executions?.activeAllRoomSessions?.(roomId) || [])) {
        if (s && !s.private_work && s.delivery_mode !== 'silent' && s.internal_deep_discuss !== true && (!saved.goal_id || !s.task_id || s.task_id === saved.goal_id)) {
          const ownerId = s.owner?.id || s.bot_id;
          if (ownerId) recipients.add(ownerId);
        }
      }
      if (actor.kind === 'bot') recipients.delete(actor.id);
      const latestObj = saved.objections?.at(-1);
      for (const botId of recipients) {
        if (!roomRec.members?.includes(botId)) continue;
        // #2: Unique per-recipient event id so multiple recipients NEVER overwrite each other's bot_id in platform-events!
        platform.tasks.enqueueStewardEvent(roomRec, botId, {
          id: `dec_obj:${saved.id}:${latestObj?.id || Date.now()}:${botId}`,
          type: 'decision.objected',
          decision_id: saved.id,
          task_id: saved.goal_id || null,
          summary: `同伴对方案「${saved.ai_introduced_choice}」提出独立异议：${latestObj?.impact || ''}${latestObj?.alternative ? `（替代方案：${latestObj.alternative}）` : ''}`,
          guidance: `请立即核对这份独立异议并对照用户原话与在途工作；若在途 ADE 方向受影响，可通过 summon_send_input(kind:"steer") 收缩范围/转向，或先 stop_session 止损。`,
          revision: saved.objections?.length || 1,
        });
      }
      if (recipients.size) platform.runtime?.wake?.();
    }
  } catch {}
  return saved;
}

export function decisionFeedback({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
  if (!platform.cognitionStore?.addDecisionFeedback) reject('unavailable', 'Decision store unavailable', 503);
  const decisionId = args.decision_id || args.id;
  if (!decisionId) reject('invalid_arguments', 'decision_id is required for decision_feedback');
  const sourceKind = actor.kind === 'user'
    ? 'user_decision'
    : (args.source_kind || 'peer_bot');
  const msgId = resolveEventId(args.message_id || args.public_message_id);
  const proposalRec = platform.store?.get?.('cognition-decisions', decisionId) || null;
  // #01 & #4: Verify real non-empty user message (same room, not explicitly bound to another task) or real same-goal completed sample receipt
  let verifiedUserMessage = null;
  if (sourceKind === 'user_decision' && actor.kind !== 'user') {
    const msg = msgId ? (platform.room?.getMessage?.(msgId) || platform.store?.get?.('messages', msgId)) : null;
    const msgTaskId = msg?.taskId || msg?.task_id || null;
    const differentTask = Boolean(proposalRec?.goal_id && msgTaskId && msgTaskId !== proposalRec.goal_id);
    const hasBody = Boolean(msg && (String(msg.content || '').trim() || msg.promptResponse || (Array.isArray(msg.attachments) && msg.attachments.length > 0)));
    if (msg && msg.senderId === 'user' && msg.roomId === roomId && !differentTask && hasBody) {
      verifiedUserMessage = { id: msg.id, room_id: msg.roomId, sender_id: msg.senderId, created_at: msg.createdAt };
    }
  }
  const verifiedEvidenceRef = verifyFeedbackEvidence({ sourceKind, actor, proposalRec, args, platform, roomId });
  return platform.cognitionStore.addDecisionFeedback(decisionId, {
    source_kind: sourceKind,
    actor_kind: actor.kind,
    actor_id: actor.id,
    room_id: roomId,
    message_id: msgId,
    turn_id: context.origin?.run_id || null,
    verdict: args.verdict || 'note',
    summary: args.summary || args.resolution || '',
    revised_choice: args.revised_choice || null,
    artifact_version: args.artifact_version || null,
    authorization_scope: args.authorization_scope || null,
    verified_user_message: verifiedUserMessage,
    verified_evidence_ref: verifiedEvidenceRef,
  });
}
