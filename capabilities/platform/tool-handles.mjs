import { botRecords } from '../bot-management/service.mjs';
import { waitRecords } from './calls.mjs';
import { reject } from './contract.mjs';
import { wakeupRecords } from './delivery.mjs';
import { conversationRecords, sessionRecords } from './executions.mjs';
import { isRoomWorkspaceId, roomWorkspaceId } from './project-workspaces.mjs';

export function stripHandlePrefix(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^(?:room|task|session|conv|conversation|msg|event|bot|workspace|ws|file|call|wait):/i, '').trim();
}

export class ToolHandles {
  constructor({
    store, calls, tasks, executions, deliveries = null, workspaceRecords, workspaceAvailable = null,
    canReadEvent, canReadRoomHistory = null, canReadReference = null, isActiveSession,
  }) {
    Object.assign(this, {
      store, calls, tasks, executions, deliveries, workspaceRecords, workspaceAvailable,
      canReadEvent, canReadRoomHistory, canReadReference, isActiveSession,
    });
  }

  hasRoom(id) {
    return Boolean(this.store.get('rooms', id));
  }

  resolve(value, kind, context, { roomId = null } = {}) {
    const raw = typeof value === 'string' ? value : (value && typeof value === 'object' && typeof value.id === 'string' ? value.id : null);
    if (raw == null || !raw.trim()) return value;
    const exact = raw.trim();
    const cleaned = stripHandlePrefix(exact);
    const wrap = resolved => (value && typeof value === 'object' ? { ...value, id: resolved } : resolved);
    const pickUnique = (items, label) => {
      if (items.length === 1) return wrap(items[0].id);
      if (items.length > 1) {
        reject('ambiguous_id', `Ambiguous ${label} handle "${exact}" matches: ${items.slice(0, 5).map(item => item.id).join(', ')}. Use a longer prefix.`, 409);
      }
      return null;
    };

    const match = { exact, cleaned, wrap, pickUnique };
    switch (kind) {
      case 'room': return this.#room(match, context.actor);
      case 'task': return this.#task(match, context, roomId);
      case 'event': return this.#event(match, context, roomId);
      case 'bot': return this.#bot(match);
      case 'workspace': return this.#workspace(match, context, roomId);
      case 'session': case 'conversation': case 'call': case 'wait': case 'file': case 'wakeup':
      case 'work_case': case 'claim': case 'open_question':
        return this.#record(match, kind, context);
      default: return value;
    }
  }

  #canReadRoom(actor, room) {
    if (!room) return false;
    if (this.canReadRoomHistory) return this.canReadRoomHistory(actor, { kind: 'room', id: room.id });
    return actor.kind === 'user' || room.members?.includes(actor.id) || (actor.kind === 'bot' && room.mode === 'group');
  }

  #room({ exact, cleaned, wrap, pickUnique }, actor) {
    if (this.store.get('rooms', exact)) return wrap(exact);
    if (cleaned && this.store.get('rooms', cleaned)) return wrap(cleaned);
    // Align room name and short-id lookup with the exact same readable room set as find(kind:"room").
    const accessible = this.store.list('rooms').filter(room => this.#canReadRoom(actor, room));
    const byName = pickUnique(accessible.filter(room => room.name === exact || (cleaned && room.name === cleaned)), 'room');
    if (byName) return byName;
    if (cleaned.length >= 6) {
      const byPrefix = pickUnique(accessible.filter(room => room.id.startsWith(cleaned)), 'room');
      if (byPrefix) return byPrefix;
    }
    return wrap(cleaned || exact);
  }

  #task({ exact, cleaned, wrap, pickUnique }, context, roomId) {
    if (this.store.get('room-tasks', exact)) return wrap(exact);
    if (cleaned && this.store.get('room-tasks', cleaned)) return wrap(cleaned);
    if (cleaned.length >= 6) {
      const readableTasks = this.store.list('room-tasks').filter(task =>
        !task.room_id || this.#canReadRoom(context.actor, this.store.get('rooms', task.room_id)));
      const scoped = roomId ? readableTasks.filter(task => task.room_id === roomId) : readableTasks;
      const byScoped = pickUnique(scoped.filter(task => task.id.startsWith(cleaned)), 'task');
      if (byScoped) return byScoped;
      if (roomId) {
        const byAll = pickUnique(readableTasks.filter(task => task.id.startsWith(cleaned)), 'task');
        if (byAll) return byAll;
      }
    }
    return wrap(cleaned || exact);
  }

  #event({ exact, cleaned, wrap, pickUnique }, context, roomId) {
    if (this.store.get('messages', exact) || this.store.get('platform-events', exact)) return wrap(exact);
    if (cleaned && (this.store.get('messages', cleaned) || this.store.get('platform-events', cleaned))) return wrap(cleaned);
    const canReadMessageRow = msg => {
      if (!msg || msg.result_access === 'revoked') return false;
      if (context.actor?.kind === 'user') return true;
      if (msg.card?.private_to_user) return false;
      return this.#canReadRoom(context.actor, this.store.get('rooms', msg.roomId));
    };
    const seqMatch = cleaned.match(/^#?(\d+)$/);
    if (seqMatch && roomId) {
      const seq = Number(seqMatch[1]);
      const row = this.store.db.prepare("SELECT id, data FROM records WHERE kind='messages' AND rowid=?").get(seq);
      if (row) {
        try {
          const parsed = JSON.parse(row.data);
          if (parsed?.roomId === roomId && canReadMessageRow(parsed)) return wrap(row.id);
        } catch {}
      }
    }
    if (cleaned.length >= 6) {
      const matchedMsgs = this.store.listByIdPrefix('messages', cleaned, 32)
        .filter(canReadMessageRow);
      const scoped = roomId ? matchedMsgs.filter(msg => msg.roomId === roomId) : matchedMsgs;
      const byScoped = pickUnique(scoped, 'event');
      if (byScoped) return byScoped;
      if (roomId) {
        const byAll = pickUnique(matchedMsgs, 'event');
        if (byAll) return byAll;
      }
      const readableEvents = this.store.listByIdPrefix('platform-events', cleaned, 32).filter(ev =>
        ev.id.startsWith(cleaned) && this.canReadEvent(ev, context));
      const byEventPrefix = pickUnique(readableEvents, 'event');
      if (byEventPrefix) return byEventPrefix;
    }
    return wrap(cleaned || exact);
  }

  #bot({ exact, cleaned, wrap, pickUnique }) {
    if (exact === 'user' || cleaned === 'user') return wrap('user');
    if (this.store.get(botRecords, exact)) return wrap(exact);
    if (cleaned && this.store.get(botRecords, cleaned)) return wrap(cleaned);
    const bots = this.store.list(botRecords).filter(bot => !bot.archivedAt);
    const byName = pickUnique(bots.filter(bot => bot.name === exact || (cleaned && bot.name === cleaned)), 'bot');
    if (byName) return byName;
    if (cleaned.length >= 6) {
      const byPrefix = pickUnique(bots.filter(bot => bot.id.startsWith(cleaned) || bot.id.replace(/^bot-/, '').startsWith(cleaned)), 'bot');
      if (byPrefix) return byPrefix;
    }
    return wrap(cleaned || exact);
  }

  #workspace({ exact, cleaned, wrap, pickUnique }, context, roomId = null) {
    if (roomId && /^(?:room|room_workspace|room-workspace)$/i.test(cleaned || exact)) {
      return wrap(roomWorkspaceId(roomId));
    }
    const candidateRoomWs = isRoomWorkspaceId(exact) ? exact : (cleaned && isRoomWorkspaceId(cleaned) ? cleaned : null);
    if (candidateRoomWs) {
      const targetRoomPart = candidateRoomWs.slice('ws-room-'.length);
      if (this.store.get('rooms', targetRoomPart)) return wrap(candidateRoomWs);
      if (targetRoomPart.length >= 6) {
        const matched = this.store.list('rooms').filter(room =>
          room.id.startsWith(targetRoomPart) && this.#canReadRoom(context.actor, room));
        if (matched.length === 1) return wrap(roomWorkspaceId(matched[0].id));
      }
      return wrap(candidateRoomWs);
    }
    const list = this.workspaceRecords().filter(ws =>
      !this.workspaceAvailable || this.workspaceAvailable(ws.id, context.actor, context));
    if (list.some(ws => ws.id === exact)) return wrap(exact);
    if (cleaned && list.some(ws => ws.id === cleaned)) return wrap(cleaned);
    const byName = pickUnique(list.filter(ws => ws.name === exact || (cleaned && ws.name === cleaned)), 'workspace');
    if (byName) return byName;
    if (cleaned.length >= 6) {
      const byPrefix = pickUnique(list.filter(ws => ws.id.startsWith(cleaned)), 'workspace');
      if (byPrefix) return byPrefix;
    }
    return wrap(exact);
  }

  #record({ exact, cleaned, wrap, pickUnique }, kind, context) {
    const collection = {
      session: sessionRecords, conversation: conversationRecords, call: 'platform-calls',
      wait: waitRecords, file: 'platform-files', wakeup: wakeupRecords,
      work_case: 'work-cases', claim: 'cognition-claims', open_question: 'open-questions',
    }[kind];
    if (this.store.get(collection, exact)) return wrap(exact);
    if (cleaned && this.store.get(collection, cleaned)) return wrap(cleaned);
    if (cleaned.length >= 6) {
      const visibleWakeupIds = kind === 'wakeup' && this.deliveries
        ? new Set(this.deliveries.list(context).map(item => item.id))
        : null;
      const matches = this.store.listByIdPrefix(collection, cleaned, 32).filter(item => {
        if (!item.id.startsWith(cleaned)) return false;
        if (['file', 'work_case', 'claim', 'open_question'].includes(kind)) {
          return this.canReadReference ? this.canReadReference({ kind, id: item.id }, context) : true;
        }
        if (kind === 'wakeup') return visibleWakeupIds ? visibleWakeupIds.has(item.id) : false;
        if (kind === 'call') return this.calls.canRead(context.actor, item, context);
        if (kind === 'wait') return context.actor.kind === 'user' || context.actor.id === item.bot_id;
        return this.executions.canRead({ kind, id: item.id }, item, context);
      });
      const byPrefix = pickUnique(matches, kind);
      if (byPrefix) return byPrefix;
    }
    return wrap(cleaned || exact);
  }

  resolveExecutionTarget(rawTarget, actionKind, context, currentRoomId) {
    if (rawTarget == null || rawTarget === '') {
      if (context.actor.kind !== 'bot') {
        reject('invalid_arguments', `Missing target execution for ${actionKind}`);
      }
      const candidates = currentRoomId
        ? this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=? ORDER BY created_at DESC LIMIT 200`).all(currentRoomId).map(r => JSON.parse(r.data))
        : this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.bot_id')=? ORDER BY created_at DESC LIMIT 200`).all(context.actor.id).map(r => JSON.parse(r.data));
      const owned = candidates.filter(session =>
        !session.authority_revoked &&
        (!context.session?.id || session.id !== context.session.id) &&
        (context.session?.engine !== 'pi' || (session.origin_execution?.kind === 'session' && session.origin_execution.id === context.session.id)) &&
        (session.execution_actor?.id === context.actor.id || session.owner?.id === context.actor.id) &&
        (!currentRoomId || session.origin_room?.id === currentRoomId));
      if (actionKind === 'next') {
        const resumable = owned
          .filter(session => !this.isActiveSession(session) && session.engine !== 'exec' && session.can_continue !== false)
          .sort((a, b) => (Date.parse(b.updated_at || b.created_at || 0) || 0) - (Date.parse(a.updated_at || a.created_at || 0) || 0));
        if (resumable.length === 1) return { kind: 'session', id: resumable[0].id };
        if (resumable.length > 1) {
          const activeTasks = currentRoomId ? this.tasks.listForRoom(currentRoomId).filter(t => t.status === 'active' || t.status === 'waiting') : [];
          if (activeTasks.length === 1) {
            const linked = resumable.filter(session => (activeTasks[0].session_ids || []).includes(session.id) || session.task_id === activeTasks[0].id);
            if (linked.length === 1) return { kind: 'session', id: linked[0].id };
          }
          reject('ambiguous_target', `Multiple resumable sessions in this room (${resumable.slice(0, 5).map(s => s.id.slice(0, 8)).join(', ')}); pass target with an 8-char session id.`, 409);
        }
        reject('execution_not_found', 'No resumable session found in this room; specify target session id explicitly.', 404);
      }
      const active = owned.filter(session => this.isActiveSession(session));
      if (active.length === 1) return { kind: 'session', id: active[0].id };
      if (active.length > 1) {
        reject('ambiguous_target', `Multiple active sessions in this room (${active.slice(0, 5).map(s => s.id.slice(0, 8)).join(', ')}); pass target with an 8-char session id.`, 409);
      }
      reject('execution_not_found', 'No active session found in this room; specify target session id explicitly.', 404);
    }
    if (typeof rawTarget === 'string') {
      const asSession = this.resolve(rawTarget, 'session', context);
      if (typeof asSession === 'string' && this.store.get(sessionRecords, asSession)) {
        return { kind: 'session', id: asSession };
      }
      const asConv = this.resolve(rawTarget, 'conversation', context);
      if (typeof asConv === 'string' && this.store.get(conversationRecords, asConv)) {
        return { kind: 'conversation', id: asConv };
      }
      return { kind: 'session', id: stripHandlePrefix(rawTarget) || rawTarget.trim() };
    }
    if (rawTarget && typeof rawTarget === 'object' && typeof rawTarget.id === 'string') {
      const targetKind = rawTarget.kind === 'conversation' ? 'conversation' : 'session';
      return { ...rawTarget, id: this.resolve(rawTarget.id, targetKind, context) };
    }
    return rawTarget;
  }
}
