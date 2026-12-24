import { botRecords } from '../bot-management/service.mjs';
import { isWaitOrigin, waitRecords } from './calls.mjs';
import { identity, reject, sameIdentity, sameRef } from './contract.mjs';

export function canFindTeam(context) {
  return context.actor.kind === 'user' || context.actor.kind === 'bot';
}

export function workingRoomId(context) {
  if (!context) return null;
  if (context.session?.origin_room?.kind === 'room') return context.session.origin_room.id;
  if (context.session?.space?.kind === 'room') return context.session.space.id;
  if (context.conversation?.space?.kind === 'room') return context.conversation.space.id;
  return null;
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
    if (actor.kind === 'user' || actor.kind === 'platform' || room.members.includes(actor.id)) return true;
    return actor.kind === 'bot' && room.mode === 'group';
  }

  canParticipateInSpace(actor, space, { requireUnarchived = false } = {}) {
    if (!actor || !space) return false;
    if (space.kind === 'room') {
      const room = this.store.get('rooms', space.id);
      if (!room) return false;
      if (requireUnarchived && room.archivedAt) return false;
      return actor.kind === 'user' || room.members.includes(actor.id);
    }
    if (space.kind === 'user') return sameIdentity(actor, space);
    if (space.kind === 'bot') {
      const bot = this.store.get(botRecords, space.id);
      return Boolean(bot && (actor.kind === 'user' || sameIdentity(actor, space)));
    }
    return false;
  }

  canWriteSpace(actor, space, context = {}) {
    if (!actor || !space) return false;
    if (space.kind === 'room') {
      const room = this.store.get('rooms', space.id);
      if (!room || room.archivedAt) return false;
      if (actor.kind === 'user' || actor.kind === 'platform' || actor.kind === 'system') return true;
      if (actor.kind !== 'bot' || !room.members.includes(actor.id)) return false;
      const activeRoom = workingRoomId(context);
      if (activeRoom && activeRoom !== room.id) return false;
      return true;
    }
    if (space.kind === 'user') return sameIdentity(actor, space);
    if (space.kind === 'bot') {
      const bot = this.store.get(botRecords, space.id);
      return Boolean(bot && !bot.archivedAt && (actor.kind === 'user' || sameIdentity(actor, space)));
    }
    return false;
  }

  canDeliverToOriginRoom(owner, originRoom) {
    if (!originRoom || originRoom.kind !== 'room') return false;
    const room = this.store.get('rooms', originRoom.id);
    if (!room || room.archivedAt) return false;
    if (!owner) return false;
    if (owner.kind === 'user') return true;
    if (owner.kind !== 'bot') return false;
    const ownerBot = this.store.get(botRecords, owner.id);
    return Boolean(ownerBot?.enabled && !ownerBot.archivedAt && room.members.includes(owner.id));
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
    if (!event || event.result_access === 'revoked') return false;
    if (event.type === 'work.tool') return this.roomWork.readable(event, context);
    if (context.actor?.kind !== 'user' && event.card?.private_to_user) return false;
    if (Array.isArray(event.shared_rooms) && event.shared_rooms.some(rid => {
      if (context.actor?.kind === 'user') return true;
      return Boolean(context.actor?.id && this.roomMembers(rid).includes(context.actor.id));
    })) {
      return true;
    }
    if (event.call_id && event.target) {
      const call = this.store.get('platform-calls', event.call_id);
      if (!call || call.result_access === 'revoked') return false;
      const canSeeCall = this.#watchingCall(call, event, context)
        || this.calls.canRead(context.actor, call, context);
      return canSeeCall && this.canReadCallResult(call, event.target, context);
    }
    if (event.bot_id && event.bot_id !== context.actor.id && context.actor.kind !== 'user') return false;
    const resource = context.resource_refs?.some(ref => sameRef(ref, { kind: 'event', id: event.id }));
    const targetSpace = event.space || (event.roomId ? { kind: 'room', id: event.roomId } : null);
    if ((event.type === 'message' || event.kind === 'message') && targetSpace?.kind === 'room') {
      return this.canReadRoomHistory(context.actor, targetSpace);
    }
    return this.canReadSpace(context.actor, targetSpace, resource ? {} : context);
  }

  #roomOrigin(roomId) {
    if (!roomId) return null;
    const room = this.store.get('rooms', roomId);
    if (!room) return { room_id: roomId, archived: false };
    return { room_id: room.id, ...(room.name ? { room_name: room.name } : {}), archived: Boolean(room.archivedAt) };
  }

  // Unified read resolution distinguishing three tiers: 'original' | 'view' | 'unavailable'.
  // NEVER collapse 'view' into raw record exposure or boolean pass-through.
  resolveRead(ref, context, audience = null) {
    const actor = audience || context?.actor;
    const caller = audience ? { ...context, actor } : context;
    const unavailable = (reason = 'unavailable') => ({ access: 'unavailable', kind: ref?.kind || null, ref: ref || null, reason });
    if (!ref || !actor) return unavailable('invalid_ref');

    if (ref.kind === 'workspace_file') {
      const p = typeof ref.path === 'string' ? ref.path.trim() : '';
      const safePath = Boolean(p) && !/^(?:[a-zA-Z]:|[/\\])/.test(p) && !p.split(/[/\\]/).some(part => !part || part === '.' || part === '..');
      if (!safePath || !ref.workspace_id || !this.workspaceAvailable(ref.workspace_id, actor, caller)) {
        return unavailable('workspace_file_unavailable');
      }
      return { access: 'original', kind: 'workspace_file', ref };
    }
    if (!ref.id) return unavailable('missing_id');

    const fieldAudience = {
      store: this.store,
      roomMembers: this.roomMembers,
      canReadRoomHistory: (a, s) => this.canReadRoomHistory(a, s),
    };

    switch (ref.kind) {
      case 'room': {
        if (!this.canReadRoomHistory(actor, ref)) return unavailable('room_unavailable');
        return { access: 'original', kind: 'room', ref, origin: this.#roomOrigin(ref.id) };
      }
      case 'user': {
        const cleanPath = typeof ref.path === 'string' ? ref.path.trim() : '';
        if (ref.id === 'user' && (cleanPath === 'host-profile.md' || cleanPath === 'host-experience.md') && (actor.kind === 'user' || actor.kind === 'bot')) {
          return { access: 'original', kind: 'user', ref: { kind: 'user', id: 'user', path: cleanPath } };
        }
        return this.canReadSpace(actor, ref, caller)
          ? { access: 'original', kind: 'user', ref }
          : unavailable('user_private');
      }
      case 'bot': {
        const record = this.store.get(botRecords, ref.id);
        if (!record) return unavailable('bot_not_found');
        if (this.visibleBot(record, caller)) return { access: 'original', kind: 'bot', ref };
        if (!record.archivedAt && canFindTeam(caller)) return { access: 'view', kind: 'bot', ref };
        return unavailable('bot_unavailable');
      }
      case 'event': {
        const message = this.store.get('messages', ref.id);
        const event = this.store.get('platform-events', ref.id)
          ?? this.calls.resolveReceiptEvent(ref.id)
          ?? message;
        if (!event || !this.canReadEvent(event, caller)) return unavailable('event_unavailable');
        const roomId = event.roomId || (event.space?.kind === 'room' ? event.space.id : null);
        const isBusinessView = event.type === 'work.tool' || Boolean(event.call_id);
        return {
          access: isBusinessView ? 'view' : 'original',
          kind: 'event',
          ref,
          ...(roomId ? { origin: this.#roomOrigin(roomId) } : {}),
        };
      }
      case 'file': {
        if (!this.getFiles()?.canRead(ref.id, caller)) return unavailable('file_unavailable');
        const stored = this.getFiles()?.get?.(ref.id);
        const origin = stored?.space?.kind === 'room' ? this.#roomOrigin(stored.space.id) : null;
        return {
          access: 'original',
          kind: 'file',
          ref,
          ...(origin ? { origin } : {}),
          ...(stored?.revision != null ? { revision: stored.revision } : {}),
        };
      }
      case 'session': {
        const rec = this.executions.record(ref);
        if (!rec) return unavailable('session_not_found');
        if (this.executions.permission(ref, rec, caller)) {
          return { access: 'original', kind: 'session', ref, ...(rec.origin_room?.id ? { origin: this.#roomOrigin(rec.origin_room.id) } : {}) };
        }
        if (this.executions.canRead(ref, rec, caller)) {
          return { access: 'view', kind: 'session', ref, ...(rec.origin_room?.id ? { origin: this.#roomOrigin(rec.origin_room.id) } : {}) };
        }
        return unavailable('session_unavailable');
      }
      case 'conversation': {
        const rec = this.executions.record(ref);
        return this.executions.permission(ref, rec, caller)
          ? { access: 'original', kind: 'conversation', ref }
          : unavailable('conversation_unavailable');
      }
      case 'call': {
        const call = this.store.get('platform-calls', ref.id);
        if (!call) return unavailable('call_not_found');
        const own = actor.kind === 'user' || sameIdentity(actor, call.submitted_by);
        if (call.result_access === 'revoked' && !own) return unavailable('result_revoked');
        if (!this.calls.canRead(actor, call, caller)) return unavailable('call_unavailable');
        return { access: own ? 'original' : 'view', kind: 'call', ref };
      }
      case 'workspace':
        return this.workspaceAvailable(ref.id, actor, caller)
          ? { access: 'original', kind: 'workspace', ref }
          : unavailable('workspace_unavailable');
      case 'engine':
        return this.engines.list().some(item => item.id === ref.id)
          ? { access: 'original', kind: 'engine', ref }
          : unavailable('engine_not_found');
      case 'capability':
        return this.capabilities.readEntry(ref.id)
          ? { access: 'original', kind: 'capability', ref }
          : unavailable('capability_not_found');
      case 'knowledge':
        return (ref.id === 'shared' || this.knowledge.exists(ref.id))
          ? { access: 'original', kind: 'knowledge', ref }
          : unavailable('knowledge_not_found');
      case 'wakeup':
        return this.deliveries.list(caller).some(item => item.id === ref.id)
          ? { access: 'view', kind: 'wakeup', ref }
          : unavailable('wakeup_unavailable');
      case 'tension': {
        const t = this.field?.getTension(ref.id);
        if (!t || !this.field.canReadTension(t, actor, fieldAudience)) return unavailable('tension_unavailable');
        const isDirect = actor.kind === 'user' || (t.room_id && this.roomMembers(t.room_id).includes(actor.id)) || t.delivery_owner === actor.id;
        return {
          access: isDirect ? 'original' : 'view',
          kind: 'tension',
          ref,
          ...(t.room_id ? { origin: this.#roomOrigin(t.room_id) } : {}),
          ...(t.revision != null ? { revision: t.revision } : {}),
        };
      }
      case 'idea': {
        const idea = this.field?.getIdea(ref.id);
        if (!idea || (typeof this.field.canReadIdea === 'function' && !this.field.canReadIdea(idea, actor, fieldAudience))) return unavailable('idea_unavailable');
        const isDirect = actor.kind === 'user' || idea.source_bot_id === actor.id;
        return {
          access: isDirect ? 'original' : 'view',
          kind: 'idea',
          ref,
          ...(idea.room_id ? { origin: this.#roomOrigin(idea.room_id) } : {}),
        };
      }
      case 'work_case': {
        const wc = this.store.get('work-cases', ref.id);
        if (!wc || wc.deleted) return unavailable('work_case_not_found');
        if (actor.kind !== 'user' && actor.kind !== 'platform') {
          if (wc.private_to_user === true || wc.explicit_private === true || wc.result_access === 'revoked') {
            return unavailable('work_case_private');
          }
          if (wc.private_work === true && wc.owner_bot_id !== actor.id) {
            return unavailable('work_case_private');
          }
          if (!wc.task_id && Array.isArray(wc.session_ids) && wc.session_ids.length === 1) {
            const s = this.store.get('platform-sessions', wc.session_ids[0]);
            if (s?.private_work === true && s.owner?.id !== actor.id && s.execution_actor?.id !== actor.id) {
              return unavailable('work_case_private');
            }
          }
          if (wc.room_id && !this.canReadRoomHistory(actor, { kind: 'room', id: wc.room_id })) {
            return unavailable('work_case_unavailable');
          }
        }
        return {
          access: 'original',
          kind: 'work_case',
          ref,
          ...(wc.room_id ? { origin: this.#roomOrigin(wc.room_id) } : {}),
          revision: wc.goal_revision || 1,
        };
      }
      case 'claim': {
        const claim = this.store.get('cognition-claims', ref.id);
        if (!claim || claim.status === 'revoked') return unavailable('claim_not_found');
        if (actor.kind !== 'user' && actor.kind !== 'platform') {
          if (claim.private_to_user === true || claim.explicit_private === true || claim.result_access === 'revoked') {
            return unavailable('claim_private');
          }
          const srcRoom = claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : null);
          if (srcRoom && !this.canReadRoomHistory(actor, { kind: 'room', id: srcRoom })) {
            return unavailable('claim_unavailable');
          }
          // Multi-source / multi-image derived claims MUST fail closed if ANY dependent source_ref is revoked/unreadable!
          if (Array.isArray(claim.source_refs) && claim.source_refs.length) {
            for (const depRef of claim.source_refs) {
              if (!this.canReadReference(depRef, caller)) return unavailable('claim_source_revoked');
            }
          }
        }
        const srcRoom = claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : null);
        return {
          access: 'original',
          kind: 'claim',
          ref,
          ...(srcRoom ? { origin: this.#roomOrigin(srcRoom) } : {}),
          revision: claim.revision || 1,
        };
      }
      case 'open_question': {
        const q = this.store.get('open-questions', ref.id);
        if (!q) return unavailable('open_question_not_found');
        if (actor.kind !== 'user' && actor.kind !== 'platform') {
          if (q.private_to_user === true || q.explicit_private === true || q.result_access === 'revoked') {
            return unavailable('open_question_private');
          }
          if (q.room_id && !this.canReadRoomHistory(actor, { kind: 'room', id: q.room_id })) {
            return unavailable('open_question_unavailable');
          }
        }
        return {
          access: 'original',
          kind: 'open_question',
          ref,
          ...(q.room_id ? { origin: this.#roomOrigin(q.room_id) } : {}),
          revision: q.evidence_version || 1,
        };
      }
      case 'wait': {
        const wait = this.store.get(waitRecords, ref.id);
        if (!wait) return unavailable('wait_not_found');
        if (actor.kind !== 'user' && wait.bot_id !== actor.id) return unavailable('wait_forbidden');
        if (caller.session && wait.session_id !== caller.session.id) return unavailable('wait_session_mismatch');
        return { access: 'original', kind: 'wait', ref };
      }
      case 'task': {
        const task = this.store.get('room-tasks', ref.id);
        if (!task) return unavailable('task_not_found');
        if (task.room_id && !this.canReadRoomHistory(actor, { kind: 'room', id: task.room_id })) {
          return unavailable('task_unavailable');
        }
        // Task reads across/in rooms ALWAYS return a point-in-time read-only snapshot view.
        return {
          access: 'view',
          kind: 'task',
          ref,
          ...(task.room_id ? { origin: this.#roomOrigin(task.room_id) } : {}),
          revision: task.goal_revision || task.revision || 1,
        };
      }
      default: return unavailable('unsupported_kind');
    }
  }

  canReadReference(ref, context) {
    return this.resolveRead(ref, context).access !== 'unavailable';
  }

  #shareWithRoom(kind, item, roomId) {
    if (item.shared_rooms?.includes(roomId)) return;
    this.store.save(kind, { id: item.id, shared_rooms: [...(item.shared_rooms || []), roomId] });
  }

  // Pure validation only — NEVER mutates shared_rooms during prepare/check/retry.
  assertShareable(ref, { actor, room, context = {} }) {
    const principal = identity(actor);
    const caller = { ...context, actor: principal };
    if (!ref || typeof ref !== 'object') reject('share_forbidden', 'Invalid share reference', 400);
    const file = ref.kind === 'file' ? this.getFiles()?.get(ref.id) : null;
    if (file) {
      if (file.space?.kind === 'bot' && principal.kind !== 'user' && file.space.id !== principal.id) {
        reject('share_forbidden', 'Cannot share another Bot’s private memory file', 403);
      }
      if (file.space?.kind === 'user' && principal.kind !== 'user') {
        reject('share_forbidden', 'Cannot share the host’s private file', 403);
      }
      if (principal.kind !== 'user' && typeof this.getFiles()?.canRead === 'function' && !this.getFiles().canRead(file.id, caller)) {
        reject('share_forbidden', 'Cannot share an inaccessible file', 403);
      }
      return this.getFiles().view(file);
    }
    if (ref.kind === 'call') {
      const call = this.store.get('platform-calls', ref.id);
      if (!call) return ref;
      if (call.result_access === 'revoked') {
        reject('share_forbidden', 'Cannot share an unavailable call', 403);
      }
      if (principal.kind !== 'user' && !this.calls.canRead(principal, call, caller)) {
        reject('share_forbidden', 'Cannot share an inaccessible call', 403);
      }
      return call;
    }
    if (ref.kind === 'event') {
      const message = this.store.get('messages', ref.id);
      const event = message || this.store.get('platform-events', ref.id);
      if (!event || event.result_access === 'revoked') {
        reject('share_forbidden', 'Cannot share an unavailable event', 403);
      }
      if (principal.kind !== 'user' && message?.card?.private_to_user) {
        reject('share_forbidden', 'Cannot share a user-private card', 403);
      }
      if (principal.kind !== 'user' && !this.canReadEvent(event, caller)) {
        reject('share_forbidden', 'Cannot share an inaccessible event', 403);
      }
      return event;
    }
    if (ref.kind === 'file') {
      const readable = typeof this.getFiles()?.canRead === 'function'
        ? this.getFiles().canRead(ref.id, caller)
        : this.canReadReference(ref, caller);
      if (!readable && principal.kind !== 'user') {
        reject('share_forbidden', 'Cannot share an inaccessible reference', 403);
      }
      return this.getAttachments()?.find(ref.id) || ref;
    }
    if (['room', 'workspace', 'workspace_file', 'session', 'conversation', 'tension', 'idea', 'work_case', 'claim', 'open_question', 'task', 'wait'].includes(ref.kind)) {
      if (!this.canReadReference(ref, caller) && principal.kind !== 'user') {
        reject('share_forbidden', 'Cannot share an inaccessible reference', 403);
      }
      return ref;
    }
    return this.getAttachments()?.find(ref.id) || ref;
  }

  // Called ONLY inside the final commit transaction after validation & conflict checks succeed.
  commitExplicitShare(ref, { actor, room, context = {} }) {
    if (!ref || !room?.id) return;
    const principal = identity(actor);
    const caller = { ...context, actor: principal };
    if (ref.kind === 'file') {
      const file = this.getFiles()?.get(ref.id);
      if (file && file.space?.kind === 'bot') {
        if (principal.kind === 'user' || file.space.id === principal.id) {
          this.#shareWithRoom('platform-files', file, room.id);
        }
      }
      return;
    }
    if (ref.kind === 'call') {
      const call = this.store.get('platform-calls', ref.id);
      if (call && call.result_access !== 'revoked' && (
        principal.kind === 'user' || sameIdentity(principal, call.submitted_by) || call.origin_bot === principal.id
      )) {
        this.#shareWithRoom('platform-calls', call, room.id);
      }
      return;
    }
    if (ref.kind === 'event') {
      const message = this.store.get('messages', ref.id);
      const event = message || this.store.get('platform-events', ref.id);
      if (!event || event.result_access === 'revoked') return;
      if (principal.kind !== 'user' && message?.card?.private_to_user) return;
      if (principal.kind !== 'user' && !this.canReadEvent(event, caller)) return;
      const nativeRoomId = event.roomId || (event.space?.kind === 'room' ? event.space.id : null);
      if (nativeRoomId === room.id) return;
      // Ordinary group messages are already cross-room readable without mutating shared_rooms.
      if (message && nativeRoomId) {
        const nativeRoom = this.store.get('rooms', nativeRoomId);
        if (nativeRoom?.mode === 'group') return;
      }
      this.#shareWithRoom(message ? 'messages' : 'platform-events', event, room.id);
    }
  }
}
