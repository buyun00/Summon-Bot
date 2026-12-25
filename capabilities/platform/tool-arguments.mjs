import { summonHubRoomId } from '../bot-management/roles.mjs';
import { reject } from './contract.mjs';
import { stripHandlePrefix, ToolHandles } from './tool-handles.mjs';

export class ToolArguments {
  constructor(dependencies) {
    this.handles = new ToolHandles(dependencies);
  }

  normalize(name, rawArgs, context) {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
    const args = { ...rawArgs };
    const currentRoomId = context.conversation?.space?.kind === 'room'
      ? context.conversation.space.id
      : (context.session?.origin_room?.id ?? null);

    switch (name) {
      case 'send':
        this.#send(args, context, currentRoomId);
        break;
      case 'update_task':
        this.#updateTask(args, context, currentRoomId);
        break;
      case 'open_session':
        this.#openSession(args, context, currentRoomId);
        break;
      case 'send_input':
      case 'stop_session': {
        args.target = this.handles.resolveExecutionTarget(args.target, name === 'stop_session' ? 'stop' : args.kind, context, currentRoomId);
        if (name === 'send_input' && Array.isArray(args.resource_refs)) {
          args.resource_refs = this.#resources(args.resource_refs, context, currentRoomId);
        }
        break;
      }
      case 'configure_session': {
        if (args.target != null) args.target = this.handles.resolve(args.target, 'session', context);
        break;
      }
      case 'create_room': {
        if (Array.isArray(args.attached_workspaces)) {
          args.attached_workspaces = args.attached_workspaces.map(item => (
            typeof item === 'string' && !/^[a-zA-Z]:[\\/]|^\//.test(item)
              ? this.handles.resolve(item, 'workspace', context, { roomId: currentRoomId })
              : item
          ));
        }
        break;
      }
      case 'configure_room': {
        if (args.room == null || args.room === '') {
          if (currentRoomId) args.room = currentRoomId;
          else reject('invalid_arguments', 'Invalid arguments for configure_room: missing "room"');
        } else {
          args.room = this.handles.resolve(args.room, 'room', context);
        }
        if (Array.isArray(args.attached_workspaces)) {
          args.attached_workspaces = args.attached_workspaces.map(item => (
            typeof item === 'string' && !/^[a-zA-Z]:[\\/]|^\//.test(item)
              ? this.handles.resolve(item, 'workspace', context, { roomId: currentRoomId })
              : item
          ));
        }
        break;
      }
      case 'detach_to_focus': {
        if (Array.isArray(args.carry_message_ids)) {
          const scopeRoomId = currentRoomId || summonHubRoomId;
          args.carry_message_ids = args.carry_message_ids.map(item =>
            this.handles.resolve(item, 'event', context, { roomId: scopeRoomId }),
          );
        }
        break;
      }
      case 'promote_focus': {
        if (args.room == null || args.room === '') {
          if (currentRoomId) args.room = currentRoomId;
          else reject('invalid_arguments', 'Invalid arguments for promote_focus: missing "room"');
        } else {
          args.room = this.handles.resolve(args.room, 'room', context);
        }
        if (Array.isArray(args.attached_workspaces)) {
          args.attached_workspaces = args.attached_workspaces.map(item => (
            typeof item === 'string' && !/^[a-zA-Z]:[\\/]|^\//.test(item)
              ? this.handles.resolve(item, 'workspace', context, { roomId: currentRoomId })
              : item
          ));
        }
        break;
      }
      case 'read':
        this.#read(args, context, currentRoomId);
        break;
      case 'inspect_visual':
        this.#inspectVisual(args, context, currentRoomId);
        break;
      case 'find': {
        if (args.scope && typeof args.scope === 'object' && typeof args.scope.id === 'string') {
          args.scope = { ...args.scope, id: this.handles.resolve(args.scope.id, args.scope.kind, context, { roomId: currentRoomId }) };
        }
        break;
      }
      case 'save_file':
        this.#saveFile(args, context, currentRoomId);
        break;
      case 'configure_bot': {
        if (args.bot != null) args.bot = this.handles.resolve(args.bot, 'bot', context);
        break;
      }
      case 'set_wakeup':
        this.#setWakeup(args, context, currentRoomId);
        break;
      case 'record_memory':
        this.#recordMemory(args, context, currentRoomId);
        break;
      case 'manage_update': {
        if (args.room != null) args.room = this.handles.resolve(args.room, 'room', context);
        break;
      }
      case 'manage_webhooks': {
        if (args.room != null) args.room = this.handles.resolve(args.room, 'room', context);
        if (args.bot_id != null && args.bot_id !== '') args.bot_id = this.handles.resolve(args.bot_id, 'bot', context);
        break;
      }
      case 'manage_field': {
        this.#field(args, context, currentRoomId);
        break;
      }
    }
    return args;
  }

  #send(args, context, currentRoomId) {
    if (args.to == null || args.to === '') {
      if (currentRoomId) args.to = currentRoomId;
      else reject('invalid_arguments', 'Invalid arguments for send: missing "to" (required outside a Room conversation)');
    } else {
      const rawTo = typeof args.to === 'string' ? args.to : args.to?.id;
      const resolved = this.handles.resolve(args.to, 'room', context);
      const resolvedId = typeof resolved === 'string' ? resolved : resolved?.id;
      if (!resolvedId || !this.handles.hasRoom(resolvedId)) {
        reject('room_not_found', `Unknown room ${JSON.stringify(rawTo)}.${currentRoomId ? ` Omit "to" to send to the current room (${currentRoomId}), or pass a valid room id/name.` : ' Pass a valid room id or name.'}`, 404);
      }
      args.to = resolved;
    }
    const targetRoomId = typeof args.to === 'string' ? args.to : args.to?.id;
    if (args.reply_to != null) args.reply_to = this.handles.resolve(args.reply_to, 'event', context, { roomId: targetRoomId });
    if (args.supersedes != null) args.supersedes = this.handles.resolve(args.supersedes, 'event', context, { roomId: targetRoomId });
    if (args.origin_message_id != null) args.origin_message_id = this.handles.resolve(args.origin_message_id, 'event', context, { roomId: targetRoomId });
    if (args.task_id != null) args.task_id = this.handles.resolve(args.task_id, 'task', context, { roomId: targetRoomId });
    if (Array.isArray(args.mentions)) {
      args.mentions = args.mentions.map(item => (typeof item === 'string' ? this.handles.resolve(item, 'bot', context) : item));
    }
    if (Array.isArray(args.attachments)) {
      args.attachments = args.attachments.map(rawItem => {
        let item = rawItem;
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
              const parsed = JSON.parse(trimmed);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) item = parsed;
            } catch {}
          }
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rawSrc = item.source && typeof item.source === 'object' && !Array.isArray(item.source) ? item.source : null;
          const isWsObj = rawSrc?.kind === 'workspace'
            || item.kind === 'workspace_file'
            || (item.kind === 'workspace' && typeof item.path === 'string')
            || (typeof item.workspace === 'string' && typeof item.path === 'string')
            || (typeof item.workspace_id === 'string' && typeof item.path === 'string');
          if (isWsObj) {
            const wsHandle = rawSrc?.id ?? item.workspace_id ?? item.workspace ?? item.id ?? 'room';
            const relPath = typeof item.path === 'string' ? item.path.trim() : '';
            if (wsHandle && relPath) {
              const resolvedWs = this.handles.resolve(wsHandle, 'workspace', context, { roomId: targetRoomId });
              const cleanName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
              return {
                source: { kind: 'workspace', id: typeof resolvedWs === 'string' ? resolvedWs : resolvedWs.id },
                path: relPath,
                ...(cleanName ? { name: cleanName } : {}),
              };
            }
          }
          if (item.kind === 'file' && typeof item.id === 'string') {
            return { kind: 'file', id: this.handles.resolve(item.id, 'file', context, { roomId: targetRoomId }) };
          }
        }
        if (typeof item === 'string' && item.trim()) {
          return this.handles.resolve(item, 'file', context, { roomId: targetRoomId });
        }
        return item;
      });
    }
    if (Array.isArray(args.references)) {
      args.references = args.references.map(item => (
        item && typeof item === 'object' && typeof item.id === 'string' && item.kind
          ? { ...item, id: this.handles.resolve(item.id, item.kind, context, { roomId: targetRoomId }) }
          : item
      ));
    }
  }

  #updateTask(args, context, currentRoomId) {
    if (args.room == null || args.room === '') {
      if (currentRoomId) args.room = currentRoomId;
      else reject('invalid_arguments', 'Invalid arguments for update_task: missing "room" (required outside a Room conversation)');
    } else {
      args.room = this.handles.resolve(args.room, 'room', context);
    }
    const targetRoomId = typeof args.room === 'string' ? args.room : args.room?.id;
    if (args.task_id != null) args.task_id = this.handles.resolve(args.task_id, 'task', context, { roomId: targetRoomId });
    if (typeof args.owner === 'string') args.owner = this.handles.resolve(args.owner, 'bot', context);
    if (args.origin_message_id != null) args.origin_message_id = this.handles.resolve(args.origin_message_id, 'event', context, { roomId: targetRoomId });
  }

  #openSession(args, context, currentRoomId) {
    for (const jsonKey of ['env', 'api_grants']) {
      if (typeof args[jsonKey] === 'string' && /^[\s]*[\[{]/.test(args[jsonKey])) {
        try { args[jsonKey] = JSON.parse(args[jsonKey]); } catch {}
      }
    }
    if (args.task_id != null) args.task_id = this.handles.resolve(args.task_id, 'task', context, { roomId: currentRoomId });
    if (typeof args.workspace === 'string' && !/^[a-zA-Z]:[\\/]|^\//.test(args.workspace)) {
      args.workspace = this.handles.resolve(args.workspace, 'workspace', context, { roomId: currentRoomId });
    }
    if (args.work_room != null) args.work_room = this.handles.resolve(args.work_room, 'room', context);
    if (args.work_source != null) {
      const rawSrc = typeof args.work_source === 'string' ? args.work_source : args.work_source?.id;
      const strippedSrc = stripHandlePrefix(rawSrc || '');
      const effectiveRoom = (typeof args.work_room === 'string' ? args.work_room : args.work_room?.id) || currentRoomId;
      if (!args.work_room && currentRoomId && (strippedSrc === currentRoomId || this.handles.hasRoom(strippedSrc))) {
        delete args.work_source;
      } else {
        if (!args.work_room && currentRoomId) args.work_room = currentRoomId;
        args.work_source = this.handles.resolve(args.work_source, 'event', context, { roomId: effectiveRoom });
      }
    }
    if (args.origin_message_id != null) {
      args.origin_message_id = this.handles.resolve(args.origin_message_id, 'event', context, { roomId: currentRoomId });
    }
    if (Array.isArray(args.resource_refs)) {
      args.resource_refs = this.#resources(args.resource_refs, context, currentRoomId);
    }
  }

  #inspectVisual(args, context, currentRoomId) {
    // Zero bureaucratic friction: accept targets, target, images, or refs (single item or array), and normalize handles cleanly.
    const rawList = args.targets !== undefined
      ? (Array.isArray(args.targets) ? args.targets : [args.targets])
      : (args.target !== undefined
        ? [args.target]
        : (Array.isArray(args.images) ? args.images : (Array.isArray(args.refs) ? args.refs : [])));
    delete args.target;
    delete args.images;
    delete args.refs;
    args.targets = rawList.map(raw => {
      if (typeof raw === 'string' && raw.trim()) {
        const resolvedId = this.handles.resolve(raw.trim(), 'file', context, { roomId: currentRoomId });
        return { kind: 'file', id: typeof resolvedId === 'string' ? resolvedId : resolvedId.id };
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      const inner = raw.ref && typeof raw.ref === 'object' ? { ...raw.ref, ...(raw.label ? { label: raw.label } : {}) } : { ...raw };
      const label = typeof inner.label === 'string' && inner.label.trim() ? inner.label.trim() : undefined;
      if (inner.kind === 'workspace_file' || inner.kind === 'workspace' || (typeof inner.path === 'string' && (inner.workspace_id || inner.workspace))) {
        const wsHandle = inner.workspace_id ?? inner.workspace ?? inner.id ?? 'room';
        const resolvedWs = this.handles.resolve(wsHandle, 'workspace', context, { roomId: currentRoomId });
        return {
          kind: 'workspace_file',
          workspace_id: typeof resolvedWs === 'string' ? resolvedWs : resolvedWs.id,
          path: String(inner.path || '').trim(),
          ...(label ? { label } : {}),
        };
      }
      if (inner.id != null) {
        const resolvedId = this.handles.resolve(inner.id, 'file', context, { roomId: currentRoomId });
        return {
          kind: 'file',
          id: typeof resolvedId === 'string' ? resolvedId : resolvedId.id,
          ...(label ? { label } : {}),
        };
      }
      return inner;
    }).filter(Boolean);
  }

  #read(args, context, currentRoomId) {
    const refKind = args.ref && typeof args.ref === 'object' ? args.ref.kind : null;
    if (args.limit != null && Number.isFinite(Number(args.limit))) {
      // Do NOT clamp byte-paged file/session/knowledge/workspace reads down to 100!
      const isBytePaged = ['session', 'file', 'workspace', 'workspace_file', 'knowledge'].includes(refKind);
      const maxLim = isBytePaged ? 262_144 : 100;
      args.limit = Math.max(1, Math.min(maxLim, Math.round(Number(args.limit))));
    }
    if (args.lines != null && Number.isFinite(Number(args.lines))) {
      args.lines = Math.max(1, Math.min(5000, Math.round(Number(args.lines))));
    }
    if (args.ref && typeof args.ref === 'object' && !Array.isArray(args.ref)) {
      const ref = { ...args.ref };
      if (ref.kind !== 'workspace_file') {
        if (typeof ref.path === 'string') {
          if (args.path === undefined) args.path = ref.path;
          delete ref.path;
        }
        if (typeof ref.directory === 'string') {
          if (args.directory === undefined) args.directory = ref.directory;
          delete ref.directory;
        }
      }
      if (ref.kind === 'room' && !ref.id && currentRoomId) ref.id = currentRoomId;
      if (ref.kind === 'knowledge' && !ref.id) ref.id = 'shared';
      if (typeof ref.id === 'string' && ref.id.trim()) {
        ref.id = this.handles.resolve(ref.id, ref.kind, context, { roomId: currentRoomId });
      }
      if (ref.kind === 'workspace_file' && typeof ref.workspace_id === 'string') {
        ref.workspace_id = this.handles.resolve(ref.workspace_id, 'workspace', context, { roomId: currentRoomId });
      }
      args.ref = ref;
    }
  }

  #saveFile(args, context, currentRoomId) {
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
      args.space = { ...args.space, id: this.handles.resolve(args.space.id, args.space.kind, context, { roomId: currentRoomId }) };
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
        const resolvedId = this.handles.resolve(rawSrc.id, 'file', context, { roomId: currentRoomId });
        return { source: { kind: 'file', id: resolvedId } };
      }
      if (rawSrc.kind === 'workspace' || rawSrc.kind === 'workspace_file') {
        const wsId = typeof rawSrc.id === 'string' ? rawSrc.id : (typeof rawSrc.workspace_id === 'string' ? rawSrc.workspace_id : '');
        const relPath = typeof candidate.path === 'string' ? candidate.path : (typeof rawSrc.path === 'string' ? rawSrc.path : '');
        if (wsId && relPath) {
          const resolvedId = this.handles.resolve(wsId, 'workspace', context, { roomId: currentRoomId });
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
  }

  #setWakeup(args, context, currentRoomId) {
    if (args.bot == null && context.actor.kind === 'bot') args.bot = context.actor.id;
    else if (args.bot != null) args.bot = this.handles.resolve(args.bot, 'bot', context);
    if (args.id != null) args.id = this.handles.resolve(args.id, 'wakeup', context);
    if (args.event_or_time && typeof args.event_or_time === 'object') {
      const rule = { ...args.event_or_time };
      if (rule.kind === 'time' || rule.kind === 'recurring_time') {
        if (rule.room != null) {
          const resolvedRoom = this.handles.resolve(rule.room, 'room', context);
          if (!rule.scope) rule.scope = { kind: 'room', id: resolvedRoom };
          delete rule.room;
        } else if (!rule.scope && currentRoomId) {
          rule.scope = { kind: 'room', id: currentRoomId };
        } else if (typeof rule.scope === 'string') {
          rule.scope = { kind: 'room', id: this.handles.resolve(rule.scope, 'room', context) };
        }
        if ('mode' in rule) delete rule.mode;
      } else if (rule.room != null) {
        rule.room = this.handles.resolve(rule.room, 'room', context);
      }
      args.event_or_time = rule;
    }
  }

  #recordMemory(args, context, currentRoomId) {
    const scope = args.scope || 'room';
    args.scope = scope;
    if (scope === 'room') {
      if (args.room == null || args.room === '') {
        if (currentRoomId) args.room = currentRoomId;
        else reject('invalid_arguments', '在非群聊上下文写入项目活规矩时，请提供目标群名或 8 位短 ID（room）');
      } else {
        const rawRoom = typeof args.room === 'string' ? args.room : args.room?.id;
        const resolved = this.handles.resolve(args.room, 'room', context);
        const resolvedId = typeof resolved === 'string' ? resolved : resolved?.id;
        if (!resolvedId || !this.handles.hasRoom(resolvedId)) {
          reject('room_not_found', `未找到目标群 ${JSON.stringify(rawRoom)}；在当前群内请直接省略 room 参数，跨群请传群名或 8 位短 ID。`, 404);
        }
        args.room = resolved;
      }
    } else {
      delete args.room;
    }
  }

  #field(args, context, currentRoomId) {
    if (args.room_id != null) args.room_id = this.handles.resolve(args.room_id, 'room', context);
    else if (currentRoomId && ['post', 'record_idea'].includes(args.action)) args.room_id = currentRoomId;
    if (args.to_bot_id != null) args.to_bot_id = this.handles.resolve(args.to_bot_id, 'bot', context);
    if (args.owner_hint != null) args.owner_hint = this.handles.resolve(args.owner_hint, 'bot', context);
    const roomId = typeof args.room_id === 'string' ? args.room_id : currentRoomId;
    if (args.task_id != null) args.task_id = this.handles.resolve(args.task_id, 'task', context, { roomId });
    const originMsgRoomId = args.action === 'instruct_supervisor' ? (currentRoomId || roomId) : roomId;
    if (args.origin_message_id != null) args.origin_message_id = this.handles.resolve(args.origin_message_id, 'event', context, { roomId: originMsgRoomId });
    if (args.message_id != null && args.action === 'instruct_supervisor') {
      args.message_id = this.handles.resolve(args.message_id, 'event', context, { roomId: originMsgRoomId });
    }
  }

  #resources(refs, context, currentRoomId) {
    return refs.map(raw => {
      const item = raw?.ref && typeof raw.ref === 'object' ? raw.ref : raw;
      if (!item || typeof item !== 'object') return item;
      if (item.kind === 'workspace_file') {
        const wsId = typeof item.workspace_id === 'string' && item.workspace_id.trim()
          ? this.handles.resolve(item.workspace_id, 'workspace', context, { roomId: currentRoomId })
          : item.workspace_id;
        return { kind: 'workspace_file', workspace_id: wsId, path: item.path };
      }
      if (typeof item.kind === 'string' && typeof item.id === 'string' && item.id.trim()) {
        const resolvedId = ['file', 'event', 'workspace'].includes(item.kind)
          ? this.handles.resolve(item.id, item.kind, context, { roomId: currentRoomId })
          : item.id;
        return { kind: item.kind, id: resolvedId };
      }
      return item;
    });
  }
}
