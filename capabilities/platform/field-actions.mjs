import { reject } from './contract.mjs';

const resolveRoomId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
const resolveBotId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));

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
    title: args.title || args.summary?.slice(0, 80),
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
