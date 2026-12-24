import { reject } from './contract.mjs';
import { botMaintenanceLeadId, groupLeadRole } from '../bot-management/roles.mjs';
import { workingRoomId } from './resource-visibility.mjs';

export { workingRoomId };
export const resolveRoomId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
export const resolveBotId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
export const resolveEventId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));

export function contextRoomId(args, context) {
  return resolveRoomId(args.room_id)
    || context.session?.origin_room?.id
    || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
    || null;
}

export function assertRoomActionAuthority(platform, roomId, context, { requireUnarchived = true, requireNotStopped = false } = {}) {
  const actor = context?.actor || context;
  if (!roomId) reject('invalid_arguments', 'room_id is required');
  if (actor?.kind === 'bot') {
    if (!platform.roomMembers(roomId).includes(actor.id)) {
      reject('field_forbidden', 'Cannot modify state for a Room you are not a member of', 403);
    }
    const activeRoom = workingRoomId(context);
    if (activeRoom && activeRoom !== roomId) {
      reject('cross_room_action_forbidden', `Cannot modify Room "${roomId}" state from a working context bound to Room "${activeRoom}"`, 403);
    }
  }
  const room = platform.store?.get?.('rooms', roomId);
  if (room) {
    if (requireUnarchived && room.archivedAt && actor?.kind !== 'user' && actor?.kind !== 'platform') {
      reject('room_archived', 'Cannot modify state for an archived Room', 409);
    }
    if (requireNotStopped && actor?.kind === 'bot' && platform.deliveries?.isRoomStopped?.(roomId)) {
      reject('room_stopped', 'Room is stopped; cannot claim or advance work until the user resumes it', 409);
    }
  }
  return room || null;
}

export function assertRoomAccess(platform, roomId, actor, context = null) {
  return assertRoomActionAuthority(platform, roomId, context || { actor });
}

export function assertTensionMutationAuthority(platform, tension, context, { requireUnarchived = true, requireNotStopped = false } = {}) {
  if (!tension) reject('tension_not_found', 'Tension not found', 404);
  const actor = context?.actor;
  if (!actor) reject('field_forbidden', 'Actor is required', 403);
  const audience = platform.audience || {
    store: platform.store,
    roomMembers: id => platform.roomMembers(id),
    ...(platform.canReadRoomHistory ? { canReadRoomHistory: (a, s) => platform.canReadRoomHistory(a, s) } : {}),
  };
  if (platform.field?.canReadTension && !platform.field.canReadTension(tension, actor, audience)) {
    reject('tension_not_found', `Tension not found: ${tension.id}`, 404);
  }
  if (actor.kind === 'user' || actor.kind === 'platform') return;
  if (tension.room_id) {
    assertRoomActionAuthority(platform, tension.room_id, context, { requireUnarchived, requireNotStopped });
  }
}

export function canLeadRoom(platform, roomId, actor) {
  if (actor.kind === 'user') return true;
  if (actor.kind !== 'bot') return false;
  if (actor.id === botMaintenanceLeadId) return true;
  const room = platform.store?.get?.('rooms', roomId);
  if (room?.lead_bot_id && room.lead_bot_id === actor.id) return true;
  const bot = platform.store?.get?.('platform-bots', actor.id);
  return bot?.built_in_role?.id === groupLeadRole;
}
