import { botRecords } from '../bot-management/service.mjs';
import { waitRecords } from './calls.mjs';
import { reject } from './contract.mjs';
import { wakeupRecords } from './delivery.mjs';
import { conversationRecords, sessionRecords } from './executions.mjs';

export function stripHandlePrefix(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^(?:room|task|session|conv|conversation|msg|event|bot|workspace|ws|file|call|wait):/i, '').trim();
}

export function resolveHandle(platform, value, kind, context, { roomId = null } = {}) {
  const raw = typeof value === 'string' ? value : (value && typeof value === 'object' && typeof value.id === 'string' ? value.id : null);
  if (raw == null || !raw.trim()) return value;
  const exact = raw.trim();
  const cleaned = platform.stripHandlePrefix(exact);
  const wrap = resolved => (value && typeof value === 'object' ? { ...value, id: resolved } : resolved);
  const pickUnique = (items, label) => {
    if (items.length === 1) return wrap(items[0].id);
    if (items.length > 1) {
      reject('ambiguous_id', `Ambiguous ${label} handle "${exact}" matches: ${items.slice(0, 5).map(item => item.id).join(', ')}. Use a longer prefix.`, 409);
    }
    return null;
  };

  switch (kind) {
    case 'room': {
      if (platform.store.get('rooms', exact)) return wrap(exact);
      if (cleaned && platform.store.get('rooms', cleaned)) return wrap(cleaned);
      const accessible = platform.store.list('rooms').filter(room =>
        context.actor.kind === 'user' || room.members?.includes(context.actor.id));
      const byName = pickUnique(accessible.filter(room => room.name === exact || (cleaned && room.name === cleaned)), 'room');
      if (byName) return byName;
      if (cleaned.length >= 6) {
        const byPrefix = pickUnique(accessible.filter(room => room.id.startsWith(cleaned)), 'room');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'task': {
      if (platform.store.get('room-tasks', exact)) return wrap(exact);
      if (cleaned && platform.store.get('room-tasks', cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const allTasks = platform.store.list('room-tasks');
        const scoped = roomId ? allTasks.filter(task => task.room_id === roomId) : allTasks;
        const byScoped = pickUnique(scoped.filter(task => task.id.startsWith(cleaned)), 'task');
        if (byScoped) return byScoped;
        if (roomId) {
          const byAll = pickUnique(allTasks.filter(task => task.id.startsWith(cleaned)), 'task');
          if (byAll) return byAll;
        }
      }
      return wrap(cleaned || exact);
    }
    case 'session': {
      if (platform.store.get(sessionRecords, exact)) return wrap(exact);
      if (cleaned && platform.store.get(sessionRecords, cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const readable = platform.store.listByIdPrefix(sessionRecords, cleaned, 32).filter(session =>
          session.id.startsWith(cleaned) && platform.executions.canRead({ kind: 'session', id: session.id }, session, context));
        const byPrefix = pickUnique(readable, 'session');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'conversation': {
      if (platform.store.get(conversationRecords, exact)) return wrap(exact);
      if (cleaned && platform.store.get(conversationRecords, cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const readable = platform.store.listByIdPrefix(conversationRecords, cleaned, 32).filter(conv =>
          conv.id.startsWith(cleaned) && platform.executions.canRead({ kind: 'conversation', id: conv.id }, conv, context));
        const byPrefix = pickUnique(readable, 'conversation');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'event': {
      if (platform.store.get('messages', exact) || platform.store.get('platform-events', exact)) return wrap(exact);
      if (cleaned && (platform.store.get('messages', cleaned) || platform.store.get('platform-events', cleaned))) return wrap(cleaned);
      const seqMatch = cleaned.match(/^#?(\d+)$/);
      if (seqMatch && roomId) {
        const seq = Number(seqMatch[1]);
        const row = platform.store.db.prepare("SELECT id, data FROM records WHERE kind='messages' AND rowid=?").get(seq);
        if (row) {
          try {
            const parsed = JSON.parse(row.data);
            if (parsed?.roomId === roomId) return wrap(row.id);
          } catch {}
        }
      }
      if (cleaned.length >= 6) {
        const matchedMsgs = platform.store.listByIdPrefix('messages', cleaned, 32);
        const scoped = roomId ? matchedMsgs.filter(msg => msg.roomId === roomId) : matchedMsgs;
        const byScoped = pickUnique(scoped, 'event');
        if (byScoped) return byScoped;
        if (roomId) {
          const byAll = pickUnique(matchedMsgs, 'event');
          if (byAll) return byAll;
        }
        const readableEvents = platform.store.listByIdPrefix('platform-events', cleaned, 32).filter(ev =>
          ev.id.startsWith(cleaned) && platform.canReadEvent(ev, context));
        const byEventPrefix = pickUnique(readableEvents, 'event');
        if (byEventPrefix) return byEventPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'call': {
      if (platform.store.get('platform-calls', exact)) return wrap(exact);
      if (cleaned && platform.store.get('platform-calls', cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const readable = platform.store.listByIdPrefix('platform-calls', cleaned, 32).filter(call =>
          call.id.startsWith(cleaned) && platform.calls.canRead(context.actor, call, context));
        const byPrefix = pickUnique(readable, 'call');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'wait': {
      if (platform.store.get(waitRecords, exact)) return wrap(exact);
      if (cleaned && platform.store.get(waitRecords, cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const readable = platform.store.listByIdPrefix(waitRecords, cleaned, 32).filter(item =>
          item.id.startsWith(cleaned) && (context.actor.kind === 'user' || context.actor.id === item.bot_id));
        const byPrefix = pickUnique(readable, 'wait');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'bot': {
      if (exact === 'user' || cleaned === 'user') return wrap('user');
      if (platform.store.get(botRecords, exact)) return wrap(exact);
      if (cleaned && platform.store.get(botRecords, cleaned)) return wrap(cleaned);
      const bots = platform.store.list(botRecords).filter(bot => !bot.archivedAt);
      const byName = pickUnique(bots.filter(bot => bot.name === exact || (cleaned && bot.name === cleaned)), 'bot');
      if (byName) return byName;
      if (cleaned.length >= 6) {
        const byPrefix = pickUnique(bots.filter(bot => bot.id.startsWith(cleaned) || bot.id.replace(/^bot-/, '').startsWith(cleaned)), 'bot');
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    case 'workspace': {
      const list = platform.workspaceRecords();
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
    case 'file': case 'call': case 'wait': case 'wakeup': {
      const recordKind = { file: 'platform-files', call: 'platform-calls', wait: waitRecords, wakeup: wakeupRecords }[kind];
      if (platform.store.get(recordKind, exact)) return wrap(exact);
      if (cleaned && platform.store.get(recordKind, cleaned)) return wrap(cleaned);
      if (cleaned.length >= 6) {
        const byPrefix = pickUnique(platform.store.listByIdPrefix(recordKind, cleaned, 32), kind);
        if (byPrefix) return byPrefix;
      }
      return wrap(cleaned || exact);
    }
    default:
      return value;
  }
}

export function resolveExecutionTarget(platform, rawTarget, actionKind, context, currentRoomId) {
  if (rawTarget == null || rawTarget === '') {
    if (context.actor.kind !== 'bot') {
      reject('invalid_arguments', `Missing target execution for ${actionKind}`);
    }
    const candidates = currentRoomId
      ? platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=? ORDER BY created_at DESC LIMIT 200`).all(currentRoomId).map(r => JSON.parse(r.data))
      : platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.bot_id')=? ORDER BY created_at DESC LIMIT 200`).all(context.actor.id).map(r => JSON.parse(r.data));
    const owned = candidates.filter(session =>
      !session.authority_revoked &&
      (!context.session?.id || session.id !== context.session.id) &&
      (context.session?.engine !== 'pi' || (session.origin_execution?.kind === 'session' && session.origin_execution.id === context.session.id)) &&
      (session.execution_actor?.id === context.actor.id || session.owner?.id === context.actor.id) &&
      (!currentRoomId || session.origin_room?.id === currentRoomId));
    if (actionKind === 'next') {
      const resumable = owned
        .filter(session => !platform.isActiveSession(session) && session.engine !== 'exec' && session.can_continue !== false)
        .sort((a, b) => (Date.parse(b.updated_at || b.created_at || 0) || 0) - (Date.parse(a.updated_at || a.created_at || 0) || 0));
      if (resumable.length === 1) return { kind: 'session', id: resumable[0].id };
      if (resumable.length > 1) {
        const activeTasks = currentRoomId ? platform.tasks.listForRoom(currentRoomId).filter(t => t.status === 'active' || t.status === 'waiting') : [];
        if (activeTasks.length === 1) {
          const linked = resumable.filter(session => (activeTasks[0].session_ids || []).includes(session.id) || session.task_id === activeTasks[0].id);
          if (linked.length === 1) return { kind: 'session', id: linked[0].id };
        }
        reject('ambiguous_target', `Multiple resumable sessions in this room (${resumable.slice(0, 5).map(s => s.id.slice(0, 8)).join(', ')}); pass target with an 8-char session id.`, 409);
      }
      reject('execution_not_found', 'No resumable session found in this room; specify target session id explicitly.', 404);
    }
    const active = owned.filter(session => platform.isActiveSession(session));
    if (active.length === 1) return { kind: 'session', id: active[0].id };
    if (active.length > 1) {
      reject('ambiguous_target', `Multiple active sessions in this room (${active.slice(0, 5).map(s => s.id.slice(0, 8)).join(', ')}); pass target with an 8-char session id.`, 409);
    }
    reject('execution_not_found', 'No active session found in this room; specify target session id explicitly.', 404);
  }
  if (typeof rawTarget === 'string') {
    const asSession = platform.resolveHandle(rawTarget, 'session', context);
    if (typeof asSession === 'string' && platform.store.get(sessionRecords, asSession)) {
      return { kind: 'session', id: asSession };
    }
    const asConv = platform.resolveHandle(rawTarget, 'conversation', context);
    if (typeof asConv === 'string' && platform.store.get(conversationRecords, asConv)) {
      return { kind: 'conversation', id: asConv };
    }
    return { kind: 'session', id: platform.stripHandlePrefix(rawTarget) || rawTarget.trim() };
  }
  if (rawTarget && typeof rawTarget === 'object' && typeof rawTarget.id === 'string') {
    const targetKind = rawTarget.kind === 'conversation' ? 'conversation' : 'session';
    return { ...rawTarget, id: platform.resolveHandle(rawTarget.id, targetKind, context) };
  }
  return rawTarget;
}

export function normalizeToolArgs(platform, name, rawArgs, context) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
  const args = { ...rawArgs };
  const currentRoomId = context.conversation?.space?.kind === 'room'
    ? context.conversation.space.id
    : (context.session?.origin_room?.id ?? null);

  switch (name) {
    case 'send': {
      if (args.to == null || args.to === '') {
        if (currentRoomId) args.to = currentRoomId;
        else reject('invalid_arguments', 'Invalid arguments for send: missing "to" (required outside a Room conversation)');
      } else {
        const rawTo = typeof args.to === 'string' ? args.to : args.to?.id;
        const resolved = platform.resolveHandle(args.to, 'room', context);
        const resolvedId = typeof resolved === 'string' ? resolved : resolved?.id;
        if (!resolvedId || !platform.store.get('rooms', resolvedId)) {
          reject('room_not_found', `Unknown room ${JSON.stringify(rawTo)}.${currentRoomId ? ` Omit "to" to send to the current room (${currentRoomId}), or pass a valid room id/name.` : ' Pass a valid room id or name.'}`, 404);
        }
        args.to = resolved;
      }
      const targetRoomId = typeof args.to === 'string' ? args.to : args.to?.id;
      if (args.reply_to != null) args.reply_to = platform.resolveHandle(args.reply_to, 'event', context, { roomId: targetRoomId });
      if (args.origin_message_id != null) args.origin_message_id = platform.resolveHandle(args.origin_message_id, 'event', context, { roomId: targetRoomId });
      if (args.task_id != null) args.task_id = platform.resolveHandle(args.task_id, 'task', context, { roomId: targetRoomId });
      if (Array.isArray(args.mentions)) {
        args.mentions = args.mentions.map(item => (typeof item === 'string' ? platform.resolveHandle(item, 'bot', context) : item));
      }
      if (Array.isArray(args.references)) {
        args.references = args.references.map(item => (
          item && typeof item === 'object' && typeof item.id === 'string' && item.kind
            ? { ...item, id: platform.resolveHandle(item.id, item.kind, context, { roomId: targetRoomId }) }
            : item
        ));
      }
      break;
    }
    case 'update_task': {
      if (args.room == null || args.room === '') {
        if (currentRoomId) args.room = currentRoomId;
        else reject('invalid_arguments', 'Invalid arguments for update_task: missing "room" (required outside a Room conversation)');
      } else {
        args.room = platform.resolveHandle(args.room, 'room', context);
      }
      const targetRoomId = typeof args.room === 'string' ? args.room : args.room?.id;
      if (args.task_id != null) args.task_id = platform.resolveHandle(args.task_id, 'task', context, { roomId: targetRoomId });
      if (typeof args.owner === 'string') args.owner = platform.resolveHandle(args.owner, 'bot', context);
      if (args.origin_message_id != null) args.origin_message_id = platform.resolveHandle(args.origin_message_id, 'event', context, { roomId: targetRoomId });
      break;
    }
    case 'open_session': {
      for (const jsonKey of ['env', 'api_grants']) {
        if (typeof args[jsonKey] === 'string' && /^[\s]*[\[{]/.test(args[jsonKey])) {
          try { args[jsonKey] = JSON.parse(args[jsonKey]); } catch {}
        }
      }
      if (args.task_id != null) args.task_id = platform.resolveHandle(args.task_id, 'task', context, { roomId: currentRoomId });
      if (typeof args.workspace === 'string' && !/^[a-zA-Z]:[\\/]|^\//.test(args.workspace)) {
        args.workspace = platform.resolveHandle(args.workspace, 'workspace', context);
      }
      if (args.work_room != null) args.work_room = platform.resolveHandle(args.work_room, 'room', context);
      if (args.work_source != null) {
        const rawSrc = typeof args.work_source === 'string' ? args.work_source : args.work_source?.id;
        const strippedSrc = platform.stripHandlePrefix(rawSrc || '');
        const effectiveRoom = (typeof args.work_room === 'string' ? args.work_room : args.work_room?.id) || currentRoomId;
        if (!args.work_room && currentRoomId && (strippedSrc === currentRoomId || Boolean(platform.store.get('rooms', strippedSrc)))) {
          delete args.work_source;
        } else {
          if (!args.work_room && currentRoomId) args.work_room = currentRoomId;
          args.work_source = platform.resolveHandle(args.work_source, 'event', context, { roomId: effectiveRoom });
        }
      }
      if (args.origin_message_id != null) {
        args.origin_message_id = platform.resolveHandle(args.origin_message_id, 'event', context, { roomId: currentRoomId });
      }
      if (Array.isArray(args.resource_refs)) {
        const cleanResourceRef = raw => {
          const item = raw?.ref && typeof raw.ref === 'object' ? raw.ref : raw;
          if (!item || typeof item !== 'object') return item;
          if (item.kind === 'workspace_file') {
            const wsId = typeof item.workspace_id === 'string' && item.workspace_id.trim()
              ? platform.resolveHandle(item.workspace_id, 'workspace', context)
              : item.workspace_id;
            return { kind: 'workspace_file', workspace_id: wsId, path: item.path };
          }
          if (typeof item.kind === 'string' && typeof item.id === 'string' && item.id.trim()) {
            const resolvedId = ['file', 'event', 'workspace'].includes(item.kind)
              ? platform.resolveHandle(item.id, item.kind, context, { roomId: currentRoomId })
              : item.id;
            return { kind: item.kind, id: resolvedId };
          }
          return item;
        };
        args.resource_refs = args.resource_refs.map(cleanResourceRef);
      }
      break;
    }
    case 'send_input':
    case 'stop_session': {
      args.target = platform.resolveExecutionTarget(args.target, name === 'stop_session' ? 'stop' : args.kind, context, currentRoomId);
      if (name === 'send_input' && Array.isArray(args.resource_refs)) {
        args.resource_refs = args.resource_refs.map(raw => {
          const item = raw?.ref && typeof raw.ref === 'object' ? raw.ref : raw;
          if (!item || typeof item !== 'object') return item;
          if (item.kind === 'workspace_file') {
            const wsId = typeof item.workspace_id === 'string' && item.workspace_id.trim()
              ? platform.resolveHandle(item.workspace_id, 'workspace', context)
              : item.workspace_id;
            return { kind: 'workspace_file', workspace_id: wsId, path: item.path };
          }
          if (typeof item.kind === 'string' && typeof item.id === 'string' && item.id.trim()) {
            const resolvedId = ['file', 'event', 'workspace'].includes(item.kind)
              ? platform.resolveHandle(item.id, item.kind, context, { roomId: currentRoomId })
              : item.id;
            return { kind: item.kind, id: resolvedId };
          }
          return item;
        });
      }
      break;
    }
    case 'configure_session': {
      if (args.target != null) args.target = platform.resolveHandle(args.target, 'session', context);
      break;
    }
    case 'configure_room': {
      if (args.room == null || args.room === '') {
        if (currentRoomId) args.room = currentRoomId;
        else reject('invalid_arguments', 'Invalid arguments for configure_room: missing "room"');
      } else {
        args.room = platform.resolveHandle(args.room, 'room', context);
      }
      break;
    }
    case 'read': {
      if (args.limit != null && Number.isFinite(Number(args.limit))) {
        args.limit = Math.max(1, Math.min(100, Math.round(Number(args.limit))));
      }
      if (args.ref && typeof args.ref === 'object') {
        const ref = { ...args.ref };
        if (ref.kind === 'room' && !ref.id && currentRoomId) ref.id = currentRoomId;
        if (ref.kind === 'knowledge' && !ref.id) ref.id = 'shared';
        if (typeof ref.id === 'string' && ref.id.trim()) {
          ref.id = platform.resolveHandle(ref.id, ref.kind, context, { roomId: currentRoomId });
        }
        if (ref.kind === 'workspace_file' && typeof ref.workspace_id === 'string') {
          ref.workspace_id = platform.resolveHandle(ref.workspace_id, 'workspace', context);
        }
        args.ref = ref;
      }
      break;
    }
    case 'find': {
      if (args.scope && typeof args.scope === 'object' && typeof args.scope.id === 'string') {
        args.scope = { ...args.scope, id: platform.resolveHandle(args.scope.id, args.scope.kind, context, { roomId: currentRoomId }) };
      }
      break;
    }
    case 'save_file': {
      if (typeof args.space === 'string') {
        const trimmedSpace = args.space.trim();
        if (trimmedSpace.startsWith('{') && trimmedSpace.endsWith('}')) {
          try {
            const parsedSpace = JSON.parse(trimmedSpace);
            if (parsedSpace && typeof parsedSpace === 'object' && !Array.isArray(parsedSpace)) args.space = parsedSpace;
          } catch {}
        }
      }
      if (args.space && typeof args.space === 'object' && typeof args.space.id === 'string') {
        args.space = { ...args.space, id: platform.resolveHandle(args.space.id, args.space.kind, context, { roomId: currentRoomId }) };
      }
      const normalizeSourcePayload = candidate => {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
        if (typeof candidate.text === 'string' && Object.keys(candidate).length === 1) {
          return candidate.text;
        }
        const rawSrc = candidate.source && typeof candidate.source === 'object' && !Array.isArray(candidate.source)
          ? candidate.source
          : (typeof candidate.kind === 'string' && !('text' in candidate) ? candidate : null);
        if (!rawSrc || typeof rawSrc.kind !== 'string') return null;
        if (rawSrc.kind === 'file' && typeof rawSrc.id === 'string') {
          const resolvedId = platform.resolveHandle(rawSrc.id, 'file', context, { roomId: currentRoomId });
          return { source: { kind: 'file', id: resolvedId } };
        }
        if (rawSrc.kind === 'workspace' || rawSrc.kind === 'workspace_file') {
          const wsId = typeof rawSrc.id === 'string' ? rawSrc.id : (typeof rawSrc.workspace_id === 'string' ? rawSrc.workspace_id : '');
          const relPath = typeof candidate.path === 'string' ? candidate.path : (typeof rawSrc.path === 'string' ? rawSrc.path : '');
          if (wsId && relPath) {
            const resolvedId = platform.resolveHandle(wsId, 'workspace', context, { roomId: currentRoomId });
            return { source: { kind: 'workspace', id: resolvedId }, path: relPath };
          }
        }
        return null;
      };
      // Unwrap accidental JSON-stringified `{"text": "..."}` or structured source payloads on non-JSON files
      if (typeof args.content_or_source === 'string' && !/\.json$/i.test(String(args.path || '').trim())) {
        const trimmed = args.content_or_source.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            const parsed = JSON.parse(trimmed);
            const normalized = normalizeSourcePayload(parsed);
            if (normalized !== null) args.content_or_source = normalized;
          } catch {}
        }
      } else if (args.content_or_source && typeof args.content_or_source === 'object' && !Array.isArray(args.content_or_source)) {
        const normalized = normalizeSourcePayload(args.content_or_source);
        if (normalized !== null) args.content_or_source = normalized;
      }
      break;
    }
    case 'configure_bot': {
      if (args.bot != null) args.bot = platform.resolveHandle(args.bot, 'bot', context);
      break;
    }
    case 'set_wakeup': {
      if (args.bot == null && context.actor.kind === 'bot') args.bot = context.actor.id;
      else if (args.bot != null) args.bot = platform.resolveHandle(args.bot, 'bot', context);
      if (args.id != null) args.id = platform.resolveHandle(args.id, 'wakeup', context);
      if (args.event_or_time && typeof args.event_or_time === 'object') {
        const rule = { ...args.event_or_time };
        if (rule.kind === 'time' || rule.kind === 'recurring_time') {
          if (rule.room != null) {
            const resolvedRoom = platform.resolveHandle(rule.room, 'room', context);
            if (!rule.scope) rule.scope = { kind: 'room', id: resolvedRoom };
            delete rule.room;
          } else if (!rule.scope && currentRoomId) {
            rule.scope = { kind: 'room', id: currentRoomId };
          } else if (typeof rule.scope === 'string') {
            rule.scope = { kind: 'room', id: platform.resolveHandle(rule.scope, 'room', context) };
          }
          if ('mode' in rule) delete rule.mode;
        } else if (rule.room != null) {
          rule.room = platform.resolveHandle(rule.room, 'room', context);
        }
        args.event_or_time = rule;
      }
      break;
    }
    case 'record_memory': {
      const scope = args.scope || 'room';
      args.scope = scope;
      if (scope === 'room') {
        if (args.room == null || args.room === '') {
          if (currentRoomId) args.room = currentRoomId;
          else reject('invalid_arguments', '在非群聊上下文写入项目活规矩时，请提供目标群名或 8 位短 ID（room）');
        } else {
          const rawRoom = typeof args.room === 'string' ? args.room : args.room?.id;
          const resolved = platform.resolveHandle(args.room, 'room', context);
          const resolvedId = typeof resolved === 'string' ? resolved : resolved?.id;
          if (!resolvedId || !platform.store.get('rooms', resolvedId)) {
            reject('room_not_found', `未找到目标群 ${JSON.stringify(rawRoom)}；在当前群内请直接省略 room 参数，跨群请传群名或 8 位短 ID。`, 404);
          }
          args.room = resolved;
        }
      } else {
        delete args.room;
      }
      break;
    }
    case 'manage_update': {
      if (args.room != null) args.room = platform.resolveHandle(args.room, 'room', context);
      break;
    }
    case 'manage_webhooks': {
      if (args.room != null) args.room = platform.resolveHandle(args.room, 'room', context);
      if (args.bot_id != null && args.bot_id !== '') args.bot_id = platform.resolveHandle(args.bot_id, 'bot', context);
      break;
    }
    case 'manage_field': {
      if (args.room_id != null) args.room_id = platform.resolveHandle(args.room_id, 'room', context);
      else if (currentRoomId && ['post', 'record_idea'].includes(args.action)) args.room_id = currentRoomId;
      if (args.to_bot_id != null) args.to_bot_id = platform.resolveHandle(args.to_bot_id, 'bot', context);
      if (args.owner_hint != null) args.owner_hint = platform.resolveHandle(args.owner_hint, 'bot', context);
      if (args.task_id != null) args.task_id = platform.resolveHandle(args.task_id, 'task', context, { roomId: typeof args.room_id === 'string' ? args.room_id : currentRoomId });
      if (args.origin_message_id != null) args.origin_message_id = platform.resolveHandle(args.origin_message_id, 'event', context, { roomId: typeof args.room_id === 'string' ? args.room_id : currentRoomId });
      break;
    }
  }
  return args;
}
