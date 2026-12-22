import { reject } from './contract.mjs';
import { botMaintenanceLeadId, groupLeadRole } from '../bot-management/roles.mjs';

export const resolveRoomId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
export const resolveBotId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
export const resolveEventId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));

export function contextRoomId(args, context) {
  return resolveRoomId(args.room_id)
    || context.session?.origin_room?.id
    || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
    || null;
}

export function assertRoomAccess(platform, roomId, actor) {
  if (!roomId) reject('invalid_arguments', 'room_id is required');
  if (actor.kind === 'bot' && !platform.roomMembers(roomId).includes(actor.id)) {
    reject('field_forbidden', 'Cannot modify state for a Room you are not a member of', 403);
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
