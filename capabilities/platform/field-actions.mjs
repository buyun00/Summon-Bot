import { reject } from './contract.mjs';
import { isDreamTension } from './attention-signals.mjs';
import { resolveRoomId, resolveBotId, assertRoomActionAuthority, assertTensionMutationAuthority } from './field-scope.mjs';
import { proposeDecision, objectDecision, decisionFeedback } from './field-decisions.mjs';
import { registerWatch, clearWatch, setTemporaryFocus, clearTemporaryFocus, setRoomHorizon } from './field-focus.mjs';
import { draftMandate, listMandates, prepareExperiment, completeExperiment } from './field-experiments.mjs';
import { registerSubscription, cancelSubscription, setWaitCondition } from './field-subscriptions.mjs';

function postTension(platform, args, context) {
  const actor = context.actor;
  const roomId = resolveRoomId(args.room_id);
  if (roomId) assertRoomActionAuthority(platform, roomId, context);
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
    ...(args.reactivation_sources ? { reactivation_sources: args.reactivation_sources } : {}),
    ...(args.next_check_at !== undefined ? { next_check_at: args.next_check_at } : {}),
    owner_hint: resolveBotId(args.owner_hint) || (actor.kind === 'bot' && args.needs_external_check ? actor.id : null),
    ...(args.needs_external_check !== undefined ? { needs_external_check: args.needs_external_check === true } : {}),
    check_hint: args.check_hint,
    expires_in_hours: args.expires_in_hours,
    energy: args.energy,
    evidence_refs: args.evidence_refs,
  }, actor);
}

function recordIdea(platform, args, context) {
  const actor = context.actor;
  const ideaRoomId = resolveRoomId(args.room_id);
  if (ideaRoomId) assertRoomActionAuthority(platform, ideaRoomId, context);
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
  if (action === 'post') return postTension(platform, args, context);
  if (action === 'record_idea') return recordIdea(platform, args, context);
  if (action === 'signal') {
    return platform.field.updateRecentPulse({
      tag: args.tag || args.subject,
      summary: args.summary,
      ttl_hours: args.ttl_hours,
    });
  }
  if (action === 'propose_decision') return proposeDecision({ args, context, platform, actor });
  if (action === 'object_decision') return objectDecision({ args, context, platform, actor });
  if (action === 'decision_feedback') return decisionFeedback({ args, context, platform, actor });
  if (action === 'register_watch') return registerWatch({ args, context, platform, actor });
  if (action === 'clear_watch') return clearWatch({ args, context, platform, actor });
  if (action === 'set_temporary_focus') return setTemporaryFocus({ args, context, platform, actor });
  if (action === 'clear_temporary_focus') return clearTemporaryFocus({ args, context, platform, actor });
  if (action === 'set_room_horizon') return setRoomHorizon({ args, context, platform, actor });
  if (action === 'draft_mandate') return draftMandate({ platform, args, context, actor });
  if (action === 'list_mandates') return listMandates({ platform, args, context, actor });
  if (action === 'prepare_experiment') return prepareExperiment({ platform, args, context, actor });
  if (action === 'complete_experiment') return completeExperiment(platform, args, context);
  if (action === 'register_subscription') return registerSubscription({ platform, args, context, actor });
  if (action === 'cancel_subscription') return cancelSubscription({ platform, args, context, actor });
  if (action === 'set_wait_condition') return setWaitCondition(args, platform, context);
  if (action === 'instruct_supervisor') {
    const targetRoomId = resolveRoomId(args.room_id);
    return platform.tensionSupervisor.instructSupervisor({
      roomId: targetRoomId,
      instruction: args.instruction || args.summary || '',
      mode: args.supervisor_mode || 'instruct',
      actor,
      context,
      sourceMessageId: args.origin_message_id || args.message_id || null,
    });
  }
  return manageTension({ args, action, platform, context, actor });
}

function manageTension({ args, action, platform, context, actor }) {
  const targetId = args.id || args.tension_id;
  if (!targetId) reject('invalid_arguments', `action "${action}" requires tension id`);
  const target = platform.field.getTension(targetId);
  if (!target) {
    reject('tension_not_found', `Tension not found: ${targetId}`, 404);
  }
  if (isDreamTension(target) && actor?.kind !== 'platform') {
    reject('dream_tension_forbidden', 'Background Dream tensions are managed exclusively by the platform RoomDreamer and cannot be claimed, resolved, or dismissed by foreground actors.', 403);
  }
  const requiresActiveRoom = ['claim_delivery', 'transfer_delivery', 'claim_step', 'contribute_step'].includes(action);
  assertTensionMutationAuthority(platform, target, context, {
    requireUnarchived: true,
    requireNotStopped: requiresActiveRoom,
  });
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
  if (action === 'resolve') {
    const resolved = platform.field.resolveTension(target.id, args.revision, actor, args.resolution || args.summary || '');
    if (target.meta?.action_id) {
      try {
        platform.cognitionStore?.updateFollowUpAction?.(target.meta.action_id, {
          status: 'completed',
          outcome_summary: args.resolution || args.summary || '主对话已完成并结案移交张力',
        });
      } catch {}
    }
    return resolved;
  }
  if (action === 'dismiss') {
    const dismissed = platform.field.dismissTension(target.id, args.revision, actor, args.resolution || args.summary || '');
    try { platform.cognitionStore?.cancelFollowUpActionsFor?.({ target_id: target.id, reason: 'tension_dismissed' }); } catch {}
    if (target.meta?.action_id) {
      try {
        platform.cognitionStore?.updateFollowUpAction?.(target.meta.action_id, {
          status: 'cancelled',
          outcome_summary: args.resolution || args.summary || '移交张力已取消',
        });
      } catch {}
    }
    return dismissed;
  }
  reject('invalid_arguments', `Unsupported manage_field action: ${action}`);
}
