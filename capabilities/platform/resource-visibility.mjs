import { botRecords } from '../bot-management/service.mjs';
import { isWaitOrigin, waitRecords } from './calls.mjs';
import { identity, reject, sameIdentity, sameRef } from './contract.mjs';

export function canFindTeam(context) {
  return context.actor.kind === 'user' || context.actor.kind === 'bot';
}

export class ResourceVisibility {
  constructor({
    store, calls, deliveries, executions, roomWork, engines, capabilities, knowledge, field,
    getFiles, getAttachments, roomMembers, projectRoom, workspaceAvailable, visibleBot,
  }) {
    this.store = store;
    this.calls = calls;
    this.deliveries = deliveries;
    this.executions = executions;
    this.roomWork = roomWork;
    this.engines = engines;
    this.capabilities = capabilities;
    this.knowledge = knowledge;
    this.field = field;
    this.getFiles = getFiles;
    this.getAttachments = getAttachments;
    this.roomMembers = roomMembers;
    this.projectRoom = projectRoom;
    this.workspaceAvailable = workspaceAvailable;
    this.visibleBot = visibleBot;
  }

  canReadRoomHistory(actor, space) {
    if (!space || space.kind !== 'room') return false;
    const room = this.store.get('rooms', space.id);
    if (!room) return false;
    if (actor.kind === 'user' || room.members.includes(actor.id)) return true;
    return actor.kind === 'bot' && room.mode === 'group' && !room.archivedAt;
  }

  canReadSpace(actor, space, context = {}) {
    if (!space) return false;
    if (space.kind === 'room') {
      const room = this.store.get('rooms', space.id);
      return Boolean(room && (actor.kind === 'user' || room.members.includes(actor.id)));
    }
    if (space.kind === 'user') return sameIdentity(actor, space);
    if (space.kind === 'bot') {
      const bot = this.store.get(botRecords, space.id);
      return Boolean(bot && (actor.kind === 'user' || sameIdentity(actor, space)));
    }
    return false;
  }

  canReadReturnWait(wait, target) {
    const actor = { kind: 'bot', id: wait.bot_id };
    const source = { kind: 'conversation', id: wait.conversation_id };
    const conversation = this.executions.record(source);
    const session = wait.session_id && this.executions.record({ kind: 'session', id: wait.session_id });
    if (!conversation || (conversation.session_id ?? null) !== (wait.session_id ?? null)) return false;
    if (wait.session_id && !session) return false;
    const caller = { actor, origin: { conversation_id: wait.conversation_id } };
    if (!this.executions.permission(source, conversation, caller)) return false;
    const principal = wait.initiating_principal;
    const sourceContext = { actor, conversation, session, resource_refs: session?.resource_refs ?? [] };
    return this.canReadReference(target, sourceContext) && (!principal || sameIdentity(principal, actor) ||
      this.canReadReference(target, { actor: principal, project_room: this.projectRoom(sourceContext) }));
  }

  canReadCallResult(call, target, context) {
    if (!this.canReadReference(target, context)) return false;
    if (!context.origin) return true;
    const wait = call?.return_refs
      .map(id => this.store.get(waitRecords, id))
      .find(item => item?.input_call_id && item.bot_id === context.actor.id && isWaitOrigin(item, context.origin));
    return !wait || this.canReadReturnWait(wait, target);
  }

  #watchingCall(call, event, context) {
    const waits = call?.return_refs || [];
    const { actor } = context;
    if (actor.kind === 'user' || sameIdentity(actor, call?.submitted_by) || call?.origin_bot === actor.id) return true;
    const watching = waits.some(id => {
      const wait = this.store.get(waitRecords, id);
      if (wait?.bot_id !== actor.id) return false;
      if (!wait.input_call_id) return true;
      return context.origin ? isWaitOrigin(wait, context.origin) : this.canReadReturnWait(wait, event.target);
    });
    return watching || this.store.list('platform-wakeups').some(rule =>
      rule.bot_id === actor.id && this.deliveries.matches(rule, event));
  }

  canReadEvent(event, context) {
    if (event.result_access === 'revoked') return false;
    if (event.type === 'work.tool') return this.roomWork.readable(event, context);
    if (Array.isArray(event.shared_rooms) && event.shared_rooms.some(rid =>
      this.canReadSpace(context.actor, { kind: 'room', id: rid }, context))) {
      return true;
    }
    if (event.call_id && event.target) {
      const call = this.store.get('platform-calls', event.call_id);
      return this.#watchingCall(call, event, context) && this.canReadCallResult(call, event.target, context);
    }
    if (event.bot_id && event.bot_id !== context.actor.id && context.actor.kind !== 'user') return false;
    const resource = context.resource_refs?.some(ref => sameRef(ref, { kind: 'event', id: event.id }));
    const targetSpace = event.space || (event.roomId ? { kind: 'room', id: event.roomId } : null);
    if ((event.type === 'message' || event.kind === 'message') && targetSpace?.kind === 'room') {
      return this.canReadRoomHistory(context.actor, targetSpace);
    }
    return this.canReadSpace(context.actor, targetSpace, resource ? {} : context);
  }

  canReadReference(ref, context) {
    if (!ref) return false;
    const { actor } = context;
    if (ref.kind === 'workspace_file') {
      const p = typeof ref.path === 'string' ? ref.path.trim() : '';
      const safePath = Boolean(p) && !/^(?:[a-zA-Z]:|[/\\])/.test(p) && !p.split(/[/\\]/).some(part => !part || part === '.' || part === '..');
      return safePath && Boolean(ref.workspace_id && this.workspaceAvailable(ref.workspace_id, actor, context));
    }
    if (!ref.id) return false;
    switch (ref.kind) {
      case 'room': return this.canReadRoomHistory(actor, ref);
      case 'user': return this.canReadSpace(actor, ref, context);
      case 'bot': {
        const record = this.store.get(botRecords, ref.id);
        return Boolean(record && (this.visibleBot(record, context) ||
          !record.archivedAt && canFindTeam(context)));
      }
      case 'event': {
        const event = this.store.get('platform-events', ref.id)
          ?? this.calls.resolveReceiptEvent(ref.id)
          ?? this.store.get('messages', ref.id);
        return Boolean(event && this.canReadEvent(event, context));
      }
      case 'file': return this.getFiles().canRead(ref.id, context);
      case 'session': return this.executions.canRead(ref, this.executions.record(ref), context);
      case 'conversation': return this.executions.permission(ref, this.executions.record(ref), context);
      case 'call': {
        const call = this.store.get('platform-calls', ref.id);
        return Boolean(call && this.calls.canRead(actor, call, context));
      }
      case 'workspace': return this.workspaceAvailable(ref.id, actor, context);
      case 'engine': return this.engines.list().some(item => item.id === ref.id);
      case 'capability': return Boolean(this.capabilities.readEntry(ref.id));
      case 'knowledge': return ref.id === 'shared' || this.knowledge.exists(ref.id);
      case 'wakeup': return this.deliveries.list(context).some(item => item.id === ref.id);
      case 'tension': {
        const t = this.field?.getTension(ref.id);
        return Boolean(t && this.field.canReadTension(t, actor, { store: this.store, roomMembers: this.roomMembers }));
      }
      case 'idea': return Boolean(this.field?.getIdea(ref.id));
      default: return false;
    }
  }

  #shareWithRoom(kind, item, roomId) {
    if (item.shared_rooms?.includes(roomId)) return;
    this.store.save(kind, { id: item.id, shared_rooms: [...(item.shared_rooms || []), roomId] });
  }

  assertShareable(ref, { actor, room, context = {} }) {
    const principal = identity(actor);
    const caller = { ...context, actor: principal };
    const file = ref.kind === 'file' ? this.getFiles().get(ref.id) : null;
    if (file && file.space?.kind === 'bot') {
      if (principal.kind !== 'user' && file.space.id !== principal.id) {
        reject('share_forbidden', 'Cannot share another Bot’s private memory file', 403);
      }
      if (room?.id) this.#shareWithRoom('platform-files', file, room.id);
    }
    if (ref.kind === 'call' && room?.id) {
      const call = this.store.get('platform-calls', ref.id);
      if (call) this.#shareWithRoom('platform-calls', call, room.id);
      return call || ref;
    }
    if (ref.kind === 'event') {
      const message = this.store.get('messages', ref.id);
      const event = message || this.store.get('platform-events', ref.id);
      if (event) {
        if (principal.kind !== 'user' && !this.canReadEvent(event, caller)) {
          reject('share_forbidden', 'Cannot share an inaccessible event', 403);
        }
        const nativeRoomId = event.roomId || (event.space?.kind === 'room' ? event.space.id : null);
        if (room?.id && nativeRoomId !== room.id) {
          this.#shareWithRoom(message ? 'messages' : 'platform-events', event, room.id);
        }
        return event;
      }
    }
    if (file) return this.getFiles().view(file);
    // Reference checks may throw. Both boolean outcomes still allow a local attachment lookup.
    this.canReadReference(ref, caller);
    return this.getAttachments()?.find(ref.id) || ref;
  }
}
