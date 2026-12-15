import { botRecords } from '../bot-management/service.mjs';
import { isWaitOrigin, waitRecords } from './calls.mjs';
import { identity, reject, sameIdentity, sameRef } from './contract.mjs';

export function canReadRoomHistory(platform, actor, space) {
  if (!space || space.kind !== 'room') return false;
  const room = platform.store.get('rooms', space.id);
  if (!room) return false;
  if (actor.kind === 'user' || room.members.includes(actor.id)) return true;
  return actor.kind === 'bot' && room.mode === 'group' && !room.archivedAt;
}

export function canReadSpace(platform, actor, space, context = {}) {
  if (!space) return false;
  if (space.kind === 'room') {
    const room = platform.store.get('rooms', space.id);
    return Boolean(room && (actor.kind === 'user' || room.members.includes(actor.id)));
  }
  if (space.kind === 'user') return sameIdentity(actor, space);
  if (space.kind === 'bot') {
    const bot = platform.store.get(botRecords, space.id);
    return Boolean(bot && (actor.kind === 'user' || sameIdentity(actor, space)));
  }
  return false;
}

export function canWriteSpace(platform, actor, space, context = {}) {
  return platform.canReadSpace(actor, space, context);
}

export function canReadReturnWait(platform, wait, target) {
  const actor = { kind: 'bot', id: wait.bot_id };
  const context = { actor };
  const source = { kind: 'conversation', id: wait.conversation_id };
  const conversation = platform.executions.record(source);
  const session = wait.session_id && platform.executions.record({ kind: 'session', id: wait.session_id });
  if (!conversation || (conversation.session_id ?? null) !== (wait.session_id ?? null) ||
      wait.session_id && !session || !platform.executions.permission(source, conversation, { ...context, origin: { conversation_id: wait.conversation_id } })) return false;
  const principal = wait.initiating_principal;
  const sourceContext = { actor, conversation, session, resource_refs: session?.resource_refs ?? [] };
  return platform.canReadReference(target, sourceContext) && (!principal || sameIdentity(principal, actor) ||
    platform.canReadReference(target, { actor: principal, project_room: platform.projectRoom(sourceContext) }));
}

export function canReadCallResult(platform, call, target, context) {
  if (!platform.canReadReference(target, context)) return false;
  if (!context.origin) return true;
  const wait = call?.return_refs.map(id => platform.store.get(waitRecords, id)).find(item => item?.input_call_id && item.bot_id === context.actor.id &&
    isWaitOrigin(item, context.origin));
  return !wait || platform.canReadReturnWait(wait, target);
}

export function canReadEvent(platform, event, context) {
  if (event.result_access === 'revoked') return false;
  if (event.type === 'work.tool') return platform.roomWork.readable(event, context);
  if (Array.isArray(event.shared_rooms) && event.shared_rooms.some(rid =>
    platform.canReadSpace(context.actor, { kind: 'room', id: rid }, context))) {
    return true;
  }
  if (event.call_id && event.target) {
    const call = platform.store.get('platform-calls', event.call_id);
    const waits = call?.return_refs || [];
    const watching = context.actor.kind === 'user' || sameIdentity(context.actor, call?.submitted_by) || call?.origin_bot === context.actor.id ||
      waits.some(id => {
        const wait = platform.store.get(waitRecords, id);
        return wait?.bot_id === context.actor.id && (!wait.input_call_id || (context.origin ? isWaitOrigin(wait, context.origin)
          : platform.canReadReturnWait(wait, event.target)));
      }) ||
      platform.store.list('platform-wakeups').some(rule =>
        rule.bot_id === context.actor.id && platform.deliveries.matches(rule, event));
    return watching && platform.canReadCallResult(call, event.target, context);
  }
  if (event.bot_id && event.bot_id !== context.actor.id && context.actor.kind !== 'user') return false;
  const resource = context.resource_refs?.some(ref => sameRef(ref, { kind: 'event', id: event.id }));
  const targetSpace = event.space || (event.roomId ? { kind: 'room', id: event.roomId } : null);
  if ((event.type === 'message' || event.kind === 'message') && targetSpace?.kind === 'room') {
    return platform.canReadRoomHistory(context.actor, targetSpace);
  }
  return platform.canReadSpace(context.actor, targetSpace, resource ? {} : context);
}

export function canReadReference(platform, ref, context) {
  if (!ref) return false;
  const { actor } = context;
  if (ref.kind === 'workspace_file') {
    const p = typeof ref.path === 'string' ? ref.path.trim() : '';
    const safePath = Boolean(p) && !/^(?:[a-zA-Z]:|[/\\])/.test(p) && !p.split(/[/\\]/).some(part => !part || part === '.' || part === '..');
    return safePath && Boolean(ref.workspace_id && platform.workspaceAvailable(ref.workspace_id, actor, context));
  }
  if (!ref.id) return false;
  switch (ref.kind) {
    case 'room': return platform.canReadRoomHistory(actor, ref);
    case 'user': return platform.canReadSpace(actor, ref, context);
    case 'bot': {
      const record = platform.store.get(botRecords, ref.id);
      return Boolean(record && (platform.visibleBot(record, context) ||
        !record.archivedAt && platform.canFindTeam(context)));
    }
    case 'event': {
      const event = platform.store.get('platform-events', ref.id)
        ?? platform.calls.resolveReceiptEvent(ref.id)
        ?? platform.store.get('messages', ref.id);
      return Boolean(event && platform.canReadEvent(event, context));
    }
    case 'file': return platform.files.canRead(ref.id, context);
    case 'session': return platform.executions.canRead(ref, platform.executions.record(ref), context);
    case 'conversation': return platform.executions.permission(ref, platform.executions.record(ref), context);
    case 'call': {
      const call = platform.store.get('platform-calls', ref.id);
      return Boolean(call && platform.calls.canRead(actor, call, context));
    }
    case 'workspace': return platform.workspaceAvailable(ref.id, actor, context);
    case 'engine': return platform.engines.list().some(item => item.id === ref.id);
    case 'capability': return Boolean(platform.capabilities.readEntry(ref.id));
    case 'knowledge': return ref.id === 'shared' || platform.knowledge.exists(ref.id);
    case 'wakeup': return platform.deliveries.list(context).some(item => item.id === ref.id);
    case 'tension': {
      const t = platform.field?.getTension(ref.id);
      return Boolean(t && platform.field.canReadTension(t, actor, platform));
    }
    case 'idea': return Boolean(platform.field?.getIdea(ref.id));
    default: return false;
  }
}

export function assertShareable(platform, ref, { actor, room, context = {} }) {
  const principal = identity(actor);
  const caller = { ...context, actor: principal };
  const file = ref.kind === 'file' ? platform.files.get(ref.id) : null;
  if (file && file.space?.kind === 'bot' && principal.kind !== 'user' && file.space.id !== principal.id) {
    reject('share_forbidden', 'Cannot share another Bot’s private memory file', 403);
  }
  if (file && file.space?.kind === 'bot' && room?.id && !file.shared_rooms?.includes(room.id)) {
    platform.store.save('platform-files', { id: file.id, shared_rooms: [...(file.shared_rooms || []), room.id] });
  }
  if (ref.kind === 'call' && room?.id) {
    const call = platform.store.get('platform-calls', ref.id);
    if (call && !call.shared_rooms?.includes(room.id)) {
      platform.store.save('platform-calls', { id: call.id, shared_rooms: [...(call.shared_rooms || []), room.id] });
    }
    return call || ref;
  }
  const msg = ref.kind === 'event' ? platform.store.get('messages', ref.id) : null;
  const platformEvent = ref.kind === 'event' && !msg ? platform.store.get('platform-events', ref.id) : null;
  const event = msg || platformEvent;
  if (event) {
    if (principal.kind !== 'user' && !platform.canReadEvent(event, caller)) {
      reject('share_forbidden', 'Cannot share an inaccessible event', 403);
    }
    const nativeRoomId = event.roomId || (event.space?.kind === 'room' ? event.space.id : null);
    if (room?.id && nativeRoomId !== room.id && !event.shared_rooms?.includes(room.id)) {
      platform.store.save(msg ? 'messages' : 'platform-events', {
        id: event.id,
        shared_rooms: [...(event.shared_rooms || []), room.id],
      });
    }
    return event;
  }
  if (file) return platform.files.view(file);
  if (!platform.canReadReference(ref, caller)) {
    return platform.attachments?.find(ref.id) || ref;
  }
  return platform.attachments?.find(ref.id) || ref;
}
