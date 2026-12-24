import { reject } from './contract.mjs';
import { clearMemberTemporaryFocus, clearMemberWatch, registerMemberWatch, setMemberTemporaryFocus } from '../bot-management/service.mjs';
import { contextRoomId, assertRoomAccess, resolveBotId, canLeadRoom } from './field-scope.mjs';

export function registerWatch({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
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

export function clearWatch({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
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

export function setTemporaryFocus({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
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

export function clearTemporaryFocus({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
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

export function setRoomHorizon({ args, context, platform, actor }) {
  const roomId = contextRoomId(args, context);
  assertRoomAccess(platform, roomId, actor, context);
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
