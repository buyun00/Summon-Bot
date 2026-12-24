import { resolve } from 'node:path';
import { activeControl } from '../bot-management/service.mjs';
import { reject, sameIdentity, sameRef } from './contract.mjs';
import { callRecords } from './calls.mjs';
import { matchesExecutionScope } from './execution-pages.mjs';
import { liveSessionStatuses } from '../../bot/src/storage/runtime-records.mjs';
import { sessionRecords, conversationRecords, terminal } from './execution-records.mjs';

function normalizeWorkspacePath(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWriteCapableSession(session) {
  if (!session || session.access === 'read') return false;
  if (session.work_engine) return true;
  if (session.workspace?.path || session.workspace_ref?.id) return true;
  if (session.engine && session.engine !== 'exec' && session.engine !== 'pi') return true;
  return session.access === 'write';
}

export function liveSessions(executions) {
  return executions.store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
    AND json_extract(data,'$.status') IN (${[...liveSessionStatuses].map(() => '?').join(',')})
    ORDER BY created_at,rowid`).all(...liveSessionStatuses).map(row => JSON.parse(row.data));
}

export function liveConversationIds(executions) {
  const runtime = executions.platform.runtime;
  const ids = new Set(runtime.active.keys());
  for (const inbox of runtime.inboxes.values()) {
    for (const id of inbox.runConversationIDs([...liveSessionStatuses])) ids.add(id);
  }
  return ids;
}

export function roomLiveViews(executions, scope, context, precomputed = null) {
  const items = [];
  const sessions = Array.isArray(precomputed?.activeSessions) ? precomputed.activeSessions : executions.liveSessions();
  for (const record of sessions) {
    const target = { kind: 'session', id: record.id };
    if (matchesExecutionScope(record, scope) && executions.canRead(target, record, context)) items.push(executions.baseView(target, record, context));
  }
  const ids = precomputed?.liveConvIds instanceof Set ? precomputed.liveConvIds : executions.liveConversationIds();
  for (const id of ids) {
    const target = { kind: 'conversation', id }, record = executions.record(target);
    if (!record || !matchesExecutionScope(record, scope) || !executions.canRead(target, record, context)) continue;
    const view = executions.baseView(target, record, context);
    if (liveSessionStatuses.has(view.status)) items.push(view);
  }
  return items;
}

export function record(executions, target) {
  return executions.store.get(target.kind === 'session' ? sessionRecords : conversationRecords, target.id);
}

export function activeRoomSessions(executions, botId, roomId) {
  if (!botId || !roomId) return [];
  return executions.platform.activeSessionRecords().filter(s =>
    !s.authority_revoked &&
    s.internal_deep_discuss !== true &&
    s.delivery_mode !== 'silent' &&
    s.owner?.id === botId &&
    s.origin_room?.id === roomId &&
    s.origin_execution?.kind === 'conversation' &&
    s.control?.state === 'active' &&
    !terminal.has(s.status));
}

export function activeAllRoomSessions(executions, roomId) {
  if (!roomId) return [];
  return executions.platform.activeSessionRecords().filter(s =>
    !s.authority_revoked &&
    s.internal_deep_discuss !== true &&
    s.delivery_mode !== 'silent' &&
    s.origin_room?.id === roomId &&
    s.origin_execution?.kind === 'conversation' &&
    s.control?.state === 'active' &&
    !terminal.has(s.status));
}

export function activeWorkspaceWriteSessions(executions, { roomId = null, workspacePath = null, workspaceId = null, botId = null, excludeSessionId = null } = {}) {
  let targetWsPath = normalizeWorkspacePath(workspacePath || '');
  let targetWsId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
  const roomWsIds = new Set();
  const roomWsPaths = new Set();
  if (roomId && !targetWsPath && !targetWsId) {
    const rw = executions.platform.roomWorkspaces?.(roomId);
    for (const item of (rw?.all || [])) {
      if (item?.id) roomWsIds.add(item.id);
      const norm = normalizeWorkspacePath(item?.path || '');
      if (norm) roomWsPaths.add(norm);
    }
  }
  const readContext = botId ? { actor: { kind: 'bot', id: botId } } : null;
  const items = [];
  for (const s of executions.liveSessions()) {
    if (excludeSessionId && s.id === excludeSessionId) continue;
    if (s.authority_revoked || s.control?.state !== 'active' || terminal.has(s.status)) continue;
    if (!isWriteCapableSession(s)) continue;
    const sWsPath = normalizeWorkspacePath(s.workspace?.path || '');
    const sWsId = s.workspace_ref?.id || null;
    if (!sWsPath && !sWsId) continue;
    let matched = false;
    if (targetWsPath || targetWsId) {
      matched = Boolean((targetWsPath && sWsPath && targetWsPath === sWsPath) || (targetWsId && sWsId && targetWsId === sWsId));
    } else if (roomId) {
      matched = s.origin_room?.id === roomId
        || s.project_room?.id === roomId
        || Boolean(sWsId && roomWsIds.has(sWsId))
        || Boolean(sWsPath && roomWsPaths.has(sWsPath));
    } else {
      matched = true;
    }
    if (!matched) continue;
    const readable = !readContext || executions.canRead({ kind: 'session', id: s.id }, s, readContext);
    if (!readable) {
      items.push({
        engine: s.engine,
        workspace: s.workspace?.path || sWsId,
        ...(sWsId ? { workspace_id: sWsId } : {}),
        status: s.status,
        other_room_busy: true,
      });
      continue;
    }
    const actorId = s.execution_actor?.id || s.owner?.id || s.bot_id || null;
    items.push({
      session_id: String(s.id).slice(0, 8),
      actor_id: actorId,
      actor_name: actorId ? executions.platform.actorLabel(actorId) : '未知',
      ...(botId ? { is_self: actorId === botId } : {}),
      engine: s.engine,
      workspace: s.workspace?.path || sWsId,
      ...(sWsId ? { workspace_id: sWsId } : {}),
      status: s.status,
      ...(s.work_summary ? { work_summary: String(s.work_summary).slice(0, 80) } : {}),
      ...(s.task_id ? { task_id: String(s.task_id).slice(0, 8) } : {}),
    });
  }
  return items.slice(0, 8);
}

export function directWork(executions, conversationId) {
  return executions.store.db.prepare(`SELECT data FROM records INDEXED BY session_owner_conversation WHERE kind='platform-sessions'
    AND json_extract(data,'$.owner_conversation_id')=?`).all(conversationId).map(row => JSON.parse(row.data));
}

export function botWork(executions, botId) {
  return executions.store.db.prepare(`WITH matched AS (
      SELECT rowid AS pos FROM records INDEXED BY session_owner_id WHERE kind='platform-sessions' AND json_extract(data,'$.owner.id')=?
      UNION SELECT rowid FROM records INDEXED BY session_exec_actor_id WHERE kind='platform-sessions' AND json_extract(data,'$.execution_actor.id')=?
      UNION SELECT rowid FROM records INDEXED BY page_sessions_bot WHERE kind='platform-sessions' AND json_extract(data,'$.bot_id')=?
    )
    SELECT records.data FROM matched JOIN records ON records.rowid=matched.pos ORDER BY records.rowid`)
    .all(botId, botId, botId)
    .map(row => JSON.parse(row.data));
}

export function appendProgress(executions, sessionId, stepText) {
  if (!sessionId || typeof stepText !== 'string') return;
  const cleaned = stepText.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!cleaned) return;
  const session = executions.record({ kind: 'session', id: sessionId });
  if (!session) return;
  const list = Array.isArray(session.recent_progress) ? [...session.recent_progress] : [];
  if (list.at(-1) === cleaned) return;
  list.push(cleaned);
  if (list.length > 6) list.splice(0, list.length - 6);
  executions.store.save(sessionRecords, { id: sessionId, recent_progress: list, updated_at: new Date().toISOString() });
}

export function openChildren(executions, sessionId) {
  const session = executions.record({ kind: 'session', id: sessionId });
  if (!session) return [];
  return executions.directWork(session.conversation_id || session.id).filter(child =>
    !child.authority_revoked && !terminal.has(child.status) && sameRef(child.origin_execution, { kind: 'session', id: session.id }));
}

export function childSessionIndex(executions) {
  const byParent = new Map();
  const rows = executions.store.db.prepare(`SELECT data FROM records INDEXED BY session_origin_exec
    WHERE kind='platform-sessions' AND json_extract(data,'$.origin_execution.kind')='session'`).all();
  for (const row of rows) {
    const item = JSON.parse(row.data);
    const parentId = item.origin_execution?.id;
    if (!parentId) continue;
    const list = byParent.get(parentId) || [];
    list.push(item);
    byParent.set(parentId, list);
  }
  return byParent;
}

export function descendantSessions(executions, sessionId, precomputedByParent = null) {
  const byParent = precomputedByParent ?? executions.childSessionIndex();
  if (!byParent.has(sessionId)) return [];
  const result = [];
  const visited = new Set([sessionId]);
  const queue = [sessionId];
  while (queue.length) {
    const currentId = queue.shift();
    for (const child of byParent.get(currentId) || []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push(child);
      queue.push(child.id);
    }
  }
  return result;
}

export function sessionOrAncestorClosed(executions, session) {
  let cursor = session;
  const visited = new Set();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.acceptance_state === 'closed' || cursor.authority_revoked === true) return true;
    if (cursor.origin_execution?.kind !== 'session') break;
    cursor = executions.record(cursor.origin_execution);
  }
  return false;
}

export function retainRoomResults(executions, roomId) {
  const rows = executions.store.db.prepare(`SELECT data FROM records INDEXED BY session_origin_room_id
    WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?`).all(roomId);
  for (const row of rows) {
    const session = JSON.parse(row.data);
    if (session.origin_room?.id !== roomId || session.origin_execution?.kind !== 'conversation') continue;
    if (executions.platform.isActiveSession(session)) continue;
    const call = session.latest_call_id && executions.store.get(callRecords, session.latest_call_id);
    if (!call || !terminal.has(call.status) || call.status === 'unknown') continue;
    const receiptEvent = call.result_ref?.kind === 'event' ? executions.store.get('platform-events', call.result_ref.id) : null;
    const receipt = receiptEvent && terminal.has(receiptEvent.status) && receiptEvent.status !== 'unknown'
      ? call.result_ref : { kind: 'call', id: call.id };
    executions.platform.deliverResultToHost?.({ reason: 'origin_room_deleted', session, callId: call.id, status: call.status, receipt });
  }
}

export function retainUndelivered(executions, event, botId) {
  if (!terminal.has(event.status) || event.status === 'unknown') return;
  const target = event.target ?? executions.store.get(callRecords, event.call_id)?.target;
  const session = target?.kind === 'session' && executions.record(target);
  if (!session?.origin_room || session.origin_execution?.kind !== 'conversation' || session.owner?.id !== botId) return;
  if (executions.platform.canDeliverToOriginRoom(session.owner, session.origin_room)) return;
  const roomRec = executions.store.get('rooms', session.origin_room.id);
  executions.platform.deliverResultToHost?.({
    reason: !roomRec ? 'origin_room_deleted' : (roomRec.archivedAt ? 'origin_room_archived' : 'origin_room_unavailable'),
    session, callId: event.call_id, status: event.status, receipt: { kind: 'event', id: event.id },
  });
}

export function sameOperationTarget(executions, left, right, pi) {
  if (sameRef(left, right)) return true;
  if (!pi || !left || !right || left.kind === right.kind) return false;
  const [session, conversation] = left.kind === 'session' ? [left, right] : [right, left];
  return session.kind === 'session' && conversation.kind === 'conversation' &&
    executions.record(session)?.engine === 'pi' && executions.record(conversation)?.session_id === session.id;
}

export function registerConversation(executions, record) {
  const existing = executions.store.get(conversationRecords, record.id);
  if (existing) {
    if (existing.bot_id !== record.bot_id) reject('conversation_conflict', 'Conversation belongs to another Bot', 409);
    return existing;
  }
  const actor = { kind: 'bot', id: record.bot_id };
  executions.platform.getBot(record.bot_id);
  if (record.session_id) {
    const session = executions.record({ kind: 'session', id: record.session_id });
    if (!session || !sameIdentity(session.execution_actor, actor)) reject('session_conflict', 'Conversation does not belong to the Session', 409);
  }
  return executions.store.save(conversationRecords, {
    id: record.id, kind: record.kind, bot_id: record.bot_id, space: record.space ?? actor,
    owner: record.owner ?? actor, session_id: record.session_id ?? null,
    control: activeControl(), input_revision: record.input_revision ?? 0,
  });
}

export function list(executions, context, scope) {
  return [{ kind: 'session', records: sessionRecords }, { kind: 'conversation', records: conversationRecords }].flatMap(({ kind, records }) =>
    executions.store.list(records).filter(record => (!scope || sameRef(record.space, scope) || sameRef(record.source_space, scope) ||
      sameRef(record.origin_room, scope) || scope.kind === 'bot' && record.bot_id === scope.id) &&
      executions.canRead({ kind, id: record.id }, record, context)).map(record => executions.baseView({ kind, id: record.id }, record, context)));
}

export function baseView(executions, target, record, context, observation) {
  const controlled = typeof executions.canMutate === 'function'
    ? executions.canMutate(target, record, context)
    : executions.permission(target, record, context);
  const { control: rawControl } = record;
  const control = rawControl?.affected_targets
    ? (({ affected_targets: _ignored, ...rest }) => rest)(rawControl)
    : rawControl;
  const conversation = target.kind === 'conversation';
  const facts = conversation ? observation ?? executions.platform.runtime.conversationSummary(record.id) : observation;
  const status = facts?.status || (conversation ? 'unknown' : record.status ?? 'idle');
  const error = conversation ? facts?.last_error : (facts?.last_error || record.last_error || null);
  const liveProgress = conversation
    ? (executions.platform.runtime?.conversationLiveProgress?.(record.id) || null)
    : (record.live_progress || null);
  const canSubmit = controlled && !record.authority_revoked && control.state === 'active';
  const rawPending = !conversation ? (observation?.pending_input ?? record.pending_input ?? []) : [];
  const pendingRequests = !conversation && canSubmit
    ? rawPending.map(req => ({
        request_id: req.id,
        kind: req.kind || 'question',
        question: req.question ?? req.text ?? '',
        choices: req.choices ?? [],
        plain_text: req.plain_text,
      }))
    : [];
  const originRoomReadable = Boolean(!conversation && record.origin_room && executions.platform.canReadRoomHistory(context.actor, record.origin_room));
  const originRoomRec = originRoomReadable ? executions.store.get('rooms', record.origin_room.id) : null;
  const originRoomName = originRoomRec?.name || null;
  const isBusinessViewOnly = !conversation && !controlled;
  const convRoomName = conversation && record.space?.kind === 'room' && executions.platform.canReadSpace(context.actor, record.space, context)
    ? executions.store.get('rooms', record.space.id)?.name || null
    : null;
  const sessionMeta = !conversation ? {
    ...(originRoomReadable ? {
      origin_room: record.origin_room,
      origin: {
        room_id: record.origin_room.id,
        ...(originRoomName ? { room_name: originRoomName } : {}),
        archived: Boolean(originRoomRec?.archivedAt),
      },
    } : {}),
    ...(originRoomName ? { origin_room_name: originRoomName } : {}),
    ...(record.origin_message_id ? { origin_message_id: record.origin_message_id } : {}),
    ...(record.task_id ? { task_id: record.task_id } : {}),
    ...(record.access ? { access: record.access } : {}),
    ...(record.delivery_mode === 'silent' ? { delivery_mode: 'silent' } : {}),
    ...(record.internal_deep_discuss === true ? { internal_deep_discuss: true } : {}),
    ...(!isBusinessViewOnly && record.owner_conversation_id ? { owner_conversation_id: record.owner_conversation_id } : {}),
    ...(record.work_summary ? { work_summary: record.work_summary } : {}),
    ...(record.waiting_reason ? { waiting_reason: record.waiting_reason } : {}),
    ...(record.requested_speed ? { requested_speed: record.requested_speed } : {}),
    ...(record.speed_label ? { speed_label: record.speed_label } : {}),
    ...(Array.isArray(record.recent_progress) && record.recent_progress.length ? { recent_progress: record.recent_progress } : {}),
    ...(record.created_at || record.createdAt ? { created_at: record.created_at || record.createdAt } : {}),
    ...(record.updated_at || record.updatedAt ? { updated_at: record.updated_at || record.updatedAt } : {}),
    ...(record.host_fallback_delivered_at ? { host_fallback_delivered_at: record.host_fallback_delivered_at } : {}),
    ...(isBusinessViewOnly ? { access_tier: 'view', use: 'reference' } : {}),
  } : {
    ...(convRoomName ? { room_name: convRoomName } : {}),
  };
  return {
    kind: target.kind, id: record.id, execution_ref: target, bot_id: record.bot_id,
    ...(!isBusinessViewOnly ? { space: record.space } : {}),
    engine: record.engine,
    source_space: !isBusinessViewOnly && record.source_space && executions.platform.canReadSpace(context.actor, record.source_space, context) ? record.source_space : undefined,
    model: record.model, execution_actor: record.execution_actor, submitted_by: record.submitted_by, latest_call_id: record.latest_call_id,
    status, ...(liveProgress ? { live_progress: liveProgress } : {}),
    ...(error?.message || error?.code ? { last_error: { code: error.code || 'execution_failed', message: error.message || '', ...(error.exit_code != null ? { exit_code: error.exit_code } : {}) } } : {}),
    ...sessionMeta,
    ...(pendingRequests.length ? { pending_requests: pendingRequests } : {}),
    can_steer: canSubmit && Boolean(observation?.can_steer ?? record.can_steer),
    ...(!conversation ? { steer_mode: record.engine === 'pi' ? 'live' : (observation?.steer_mode ?? record.steer_mode ?? (record.can_steer ? 'live' : 'none')) } : {}),
    can_continue: canSubmit && Boolean(observation?.can_continue ?? record.can_continue),
    ...(!isBusinessViewOnly ? { control, control_version: control.control_version } : {}),
    input_revision: record.input_revision,
    can_stop: executions.canStop(target, record, context), can_submit: canSubmit,
  };
}
