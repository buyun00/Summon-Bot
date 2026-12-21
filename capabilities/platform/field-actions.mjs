import { reject } from './contract.mjs';
import {
  clearMemberTemporaryFocus, clearMemberWatch, registerMemberWatch, setMemberTemporaryFocus,
} from '../bot-management/service.mjs';
import { botMaintenanceLeadId, groupLeadRole } from '../bot-management/roles.mjs';

const resolveRoomId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
const resolveBotId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
const resolveEventId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));

function contextRoomId(args, context) {
  return resolveRoomId(args.room_id)
    || context.session?.origin_room?.id
    || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
    || null;
}

function assertRoomAccess(platform, roomId, actor) {
  if (!roomId) reject('invalid_arguments', 'room_id is required');
  if (actor.kind === 'bot' && !platform.roomMembers(roomId).includes(actor.id)) {
    reject('field_forbidden', 'Cannot modify state for a Room you are not a member of', 403);
  }
}

function canLeadRoom(platform, roomId, actor) {
  if (actor.kind === 'user') return true;
  if (actor.kind !== 'bot') return false;
  if (actor.id === botMaintenanceLeadId) return true;
  const room = platform.store?.get?.('rooms', roomId);
  if (room?.lead_bot_id && room.lead_bot_id === actor.id) return true;
  const bot = platform.store?.get?.('platform-bots', actor.id);
  return bot?.built_in_role?.id === groupLeadRole;
}

function postTension(platform, args, actor) {
  const roomId = resolveRoomId(args.room_id);
  if (roomId && actor.kind === 'bot' && !platform.roomMembers(roomId).includes(actor.id)) {
    reject('field_forbidden', 'Cannot post a room-scoped tension to a Room you are not a member of', 403);
  }
  const originMsgId = args.origin_message_id ? (typeof args.origin_message_id === 'string' ? args.origin_message_id : args.origin_message_id.id) : null;
  return platform.field.postTension({
    domain: args.domain,
    ...(args.tension_type ? { tension_type: args.tension_type } : {}),
    subject: args.subject,
    summary: args.summary,
    visibility: args.visibility,
    room_id: roomId,
    origin_message_id: originMsgId,
    deliverable: args.deliverable,
    task_id: args.task_id,
    ...(args.goal_id ? { goal_id: args.goal_id } : {}),
    ...(args.goal_revision != null ? { goal_revision: args.goal_revision } : {}),
    ...(args.wait_reason !== undefined ? { wait_reason: args.wait_reason } : {}),
    ...(args.reactivation_conditions ? { reactivation_conditions: args.reactivation_conditions } : {}),
    owner_hint: resolveBotId(args.owner_hint) || (actor.kind === 'bot' && args.needs_external_check ? actor.id : null),
    ...(args.needs_external_check !== undefined ? { needs_external_check: args.needs_external_check === true } : {}),
    check_hint: args.check_hint,
    expires_in_hours: args.expires_in_hours,
    energy: args.energy,
    evidence_refs: args.evidence_refs,
  }, actor);
}

function recordIdea(platform, args, actor) {
  const ideaRoomId = resolveRoomId(args.room_id);
  if (ideaRoomId && actor.kind === 'bot' && !platform.roomMembers(ideaRoomId).includes(actor.id)) {
    reject('field_forbidden', 'Cannot record a room-scoped idea to a Room you are not a member of', 403);
  }
  const saved = platform.field.recordIdea({
    domain: args.domain || 'team.reflect',
    room_id: ideaRoomId,
    visibility: args.visibility,
    subject: args.subject,
    title: args.title || args.summary,
    summary: args.summary,
    suggested_action: args.suggested_action,
    blocked_by: args.blocked_by,
    abandon_if: args.abandon_if,
    linked_goal_id: args.linked_goal_id,
    mandate_ref: args.mandate_ref,
    evidence_refs: args.evidence_refs,
  }, actor);
  return saved;
}

export function manageField(platform, args, context) {
  const action = args.action;
  const actor = context.actor;
  if (action === 'post') return postTension(platform, args, actor);
  if (action === 'record_idea') return recordIdea(platform, args, actor);
  if (action === 'signal') {
    return platform.field.updateRecentPulse({
      tag: args.tag || args.subject,
      summary: args.summary,
      ttl_hours: args.ttl_hours,
    });
  }
  if (action === 'propose_decision') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    if (!platform.cognitionStore?.recordProposalDecision) reject('unavailable', 'Decision store unavailable', 503);
    const goalId = args.goal_id || args.task_id || null;
    const task = goalId ? platform.tasks?.get?.(goalId) : null;
    if (goalId && (!task || task.room_id !== roomId)) {
      reject('task_not_found', `Task not found in this Room: ${goalId}`, 404);
    }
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
  if (action === 'object_decision') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    if (!platform.cognitionStore?.addDecisionObjection) reject('unavailable', 'Decision store unavailable', 503);
    const goalId = args.goal_id || args.task_id || null;
    const task = goalId ? platform.tasks?.get?.(goalId) : null;
    if (goalId && (!task || task.room_id !== roomId)) {
      reject('task_not_found', `Task not found in this Room: ${goalId}`, 404);
    }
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
          if (s && !s.private_work && (!saved.goal_id || !s.task_id || s.task_id === saved.goal_id)) {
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
            guidance: `请立即核对这份独立异议并对照用户原话与在途工作；若在途 ADE 方向受影响，可通过 send_input(kind:"steer") 收缩范围/转向，或先 stop_session 止损。`,
            revision: saved.objections?.length || 1,
          });
        }
        if (recipients.size) platform.runtime?.wake?.();
      }
    } catch {}
    return saved;
  }
  if (action === 'decision_feedback') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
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
  if (action === 'register_watch') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    const targetBotId = resolveBotId(args.target_bot_id || args.to_bot_id) || (actor.kind === 'bot' ? actor.id : null);
    if (!targetBotId) reject('invalid_arguments', 'target_bot_id is required');
    if (actor.kind === 'bot' && targetBotId !== actor.id && !canLeadRoom(platform, roomId, actor)) {
      reject('field_forbidden', 'Only the specialist themselves or the Room Lead may register watches for another member', 403);
    }
    // #08: Pass exact parameter names expected by registerMemberWatch (waitFor, questionToAnswer, expiresCondition, setBy, goalId)
    return registerMemberWatch(platform.store, {
      roomId,
      botId: targetBotId,
      watchKey: args.watch_key || args.subject || args.matter_key || 'default',
      waitFor: args.watch_for || args.summary || '',
      questionToAnswer: args.question || '',
      expiresCondition: args.expires_at || args.stop_conditions || '',
      goalId: args.goal_id || args.task_id || null,
      setBy: actor.id,
    });
  }
  if (action === 'clear_watch') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    const targetBotId = resolveBotId(args.target_bot_id || args.to_bot_id) || (actor.kind === 'bot' ? actor.id : null);
    if (!targetBotId) reject('invalid_arguments', 'target_bot_id is required');
    const cleared = clearMemberWatch(platform.store, {
      roomId,
      botId: targetBotId,
      watchKey: args.watch_key || args.subject || args.matter_key || null,
      actorId: actor.id,
      actorKind: actor.kind,
    });
    return { cleared };
  }
  if (action === 'set_temporary_focus') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    const targetBotId = resolveBotId(args.target_bot_id || args.to_bot_id);
    if (!targetBotId) reject('invalid_arguments', 'target_bot_id is required');
    if (!canLeadRoom(platform, roomId, actor) && actor.id !== targetBotId) {
      reject('field_forbidden', 'Only the Room Lead (Summon) or user may assign temporary focus to another member', 403);
    }
    return setMemberTemporaryFocus(platform.store, {
      roomId,
      botId: targetBotId,
      matterKey: args.matter_key || args.subject || 'default',
      goal: args.goal || args.summary || '',
      watchChanges: args.watch_changes || '',
      allowedActions: args.allowed_actions || '',
      stopConditions: args.stop_conditions || '',
      setBy: actor.id,
      expiresAt: args.expires_at || null,
    });
  }
  if (action === 'clear_temporary_focus') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    const targetBotId = resolveBotId(args.target_bot_id || args.to_bot_id);
    if (!targetBotId) reject('invalid_arguments', 'target_bot_id is required');
    if (!canLeadRoom(platform, roomId, actor) && actor.id !== targetBotId) {
      reject('field_forbidden', 'Only the Room Lead (Summon) or user may clear temporary focus for another member', 403);
    }
    const cleared = clearMemberTemporaryFocus(platform.store, {
      roomId,
      botId: targetBotId,
      matterKey: args.matter_key || args.subject || null,
    });
    return { cleared };
  }
  if (action === 'set_room_horizon') {
    const roomId = contextRoomId(args, context);
    assertRoomAccess(platform, roomId, actor);
    if (!canLeadRoom(platform, roomId, actor)) {
      reject('field_forbidden', 'Only the Room Lead (Summon) or user may configure a Room’s temporal resurface horizon', 403);
    }
    if (!platform.attentionSurface?.setRoomHorizon) reject('unavailable', 'Attention surface unavailable', 503);
    return platform.attentionSurface.setRoomHorizon(roomId, {
      resurface_at: args.resurface_at ?? null,
      resurface_reason: args.resurface_reason ?? args.summary ?? null,
      publish: true,
    });
  }
  if (!args.id) reject('invalid_arguments', `action "${action}" requires tension id`);
  const target = platform.field.getTension(args.id);
  if (!target || !platform.field.canReadTension(target, actor, platform)) {
    reject('tension_not_found', `Tension not found: ${args.id}`, 404);
  }
  if (action === 'claim_delivery') return platform.field.claimDelivery(target.id, args.revision, actor);
  if (action === 'release_delivery') return platform.field.releaseDelivery(target.id, args.revision, actor);
  if (action === 'transfer_delivery') {
    const toBotId = resolveBotId(args.to_bot_id);
    const saved = platform.field.transferDelivery(target.id, args.revision, actor, toBotId);
    if (toBotId && toBotId !== actor.id) {
      platform.nerves?.triggerFieldActivate(toBotId, saved, {
        sourceKey: `transfer:${saved.id}`,
        fingerprint: `${saved.revision}`,
        triggerType: 'delivery_transferred',
        bypassGuard: true,
      });
    }
    return saved;
  }
  if (action === 'claim_step') return platform.field.claimStep(target.id, args.step_key, actor, { revision: args.revision });
  if (action === 'contribute_step') {
    const stepStatus = args.step_status || 'done';
    const saved = platform.field.contributeStep(target.id, args.step_key, actor, {
      summary: args.summary,
      artifact_refs: args.artifact_refs,
      status: stepStatus,
      revision: args.revision,
    });
    if (stepStatus === 'done') {
      const nextOwner = saved.delivery_owner && saved.delivery_owner !== actor.id
        ? saved.delivery_owner
        : (!saved.delivery_owner && saved.deliverable
          ? platform.nerves?.resolveTargetBotForTension(saved, { excludeBotId: actor.id })
          : null);
      if (nextOwner && nextOwner !== actor.id) {
        platform.nerves?.triggerFieldActivate(nextOwner, saved, {
          sourceKey: `step:${saved.id}:${args.step_key}`,
          fingerprint: `${saved.revision}`,
          triggerType: 'step_contributed',
          bypassGuard: true,
        });
      }
    }
    return saved;
  }
  if (action === 'resolve') return platform.field.resolveTension(target.id, args.revision, actor, args.resolution || args.summary || '');
  if (action === 'dismiss') return platform.field.dismissTension(target.id, args.revision, actor, args.resolution || args.summary || '');
  reject('invalid_arguments', `Unsupported manage_field action: ${action}`);
}
