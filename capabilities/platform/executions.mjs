import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { activeControl, botRecords } from '../bot-management/service.mjs';
import { groupLeadRole } from '../bot-management/roles.mjs';
import { defaultEngineTiers, modelError } from '../../bot/src/agent/connections.mjs';
import { idOf, keyOf, reject, sameIdentity, sameRef } from './contract.mjs';
import { callRecords, errorResult, mayAdvanceReceipt } from './calls.mjs';
import { materializeSessionResources, materializeSessionResourcesBatch, sessionResourcesDir } from './session-work.mjs';
import { operationRecords } from '../services/exec-runner.mjs';
import { indexExecutionPages, matchesExecutionScope } from './execution-pages.mjs';
import { liveSessionStatuses } from '../../bot/src/storage/runtime-records.mjs';

export const sessionRecords = 'platform-sessions';
export const conversationRecords = 'platform-conversations';
const terminal = new Set(['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'idle', 'cancelled', 'not_submitted']);
const settledStop = (status, safe) => status === 'idle' || ['completed', 'failed', 'stopped', 'not_submitted'].includes(status) && safe === true;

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

function deduplicateSessionOutput(output, outputPage) {
  if (output === undefined) return undefined;
  const pageText = typeof outputPage?.text === 'string' ? outputPage.text : null;
  if (pageText === null) return output;
  if (typeof output === 'string') return output;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const outText = typeof output.text === 'string' ? output.text : null;
    const textCovered = outText !== null && (
      outText === pageText
      || (outText.length > 0 && pageText.includes(outText))
    );
    if (!textCovered) return output;
    const rest = { ...output };
    delete rest.text;
    if (typeof rest.stderr === 'string' && (rest.stderr === '' || rest.stderr === pageText || (pageText.length > 0 && pageText.includes(rest.stderr)))) {
      delete rest.stderr;
    }
    return Object.keys(rest).length ? rest : undefined;
  }
  return output;
}

function compactPendingInput(pending) {
  if (!Array.isArray(pending) || !pending.length) return [];
  return pending.map(item => ({
    id: item.id,
    kind: item.kind || 'question',
    plain_text: item.plain_text,
    question: item.question ?? item.text ?? item.prompt ?? '',
    ...(Array.isArray(item.choices) && item.choices.length
      ? { choices: item.choices.map(c => ({ id: c.id, label: c.label ?? c.id })) }
      : {}),
  }));
}

function extractSessionError(facts, status) {
  const failed = ['failed', 'unknown', 'unsupported'].includes(status);
  const exitCode = Number.isInteger(facts.exit_code) ? facts.exit_code
    : Number.isInteger(facts.native?.exit_code) ? facts.native.exit_code
    : Number.isInteger(facts.output?.exit_code) ? facts.output.exit_code : null;
  const rawMsg = facts.error
    || (typeof facts.output?.error === 'string' ? facts.output.error : null)
    || (failed && typeof facts.output?.stderr === 'string' ? facts.output.stderr : null)
    || (failed && typeof facts.output?.text === 'string' ? facts.output.text : null)
    || (failed && typeof facts.output === 'string' ? facts.output : null);
  const code = facts.code || (typeof facts.output?.code === 'string' ? facts.output.code : null);
  if (!failed && !rawMsg && !code) return null;
  const message = rawMsg ? modelError(rawMsg).slice(0, 2000) : (exitCode != null ? `退出码 ${exitCode}` : code || `执行状态：${status}`);
  return {
    code: code || (exitCode != null ? `exit_${exitCode}` : status === 'unknown' ? 'execution_unknown' : 'execution_failed'),
    message,
    ...(exitCode != null ? { exit_code: exitCode } : {}),
  };
}

function slimStopControl(control) {
  if (!control || typeof control !== 'object') return control;
  return {
    state: control.state,
    control_version: control.control_version,
    ...(control.stop_id ? { stop_id: control.stop_id } : {}),
    ...(control.stop_status ? { stop_status: control.stop_status } : {}),
    ...(control.requested_by ? { requested_by: control.requested_by } : {}),
    ...(control.scope ? { scope: control.scope } : {}),
    ...(control.interrupted_at ? { interrupted_at: control.interrupted_at } : {}),
  };
}

function unconfirmedPiSubmission(call) {
  if (call.status === 'submitted') return !call.result_ref;
  if (call.status !== 'unknown') return false;
  return call.result?.code === 'pi_submission_unconfirmed' ||
    call.result_ref?.id === keyOf('call', call.id, keyOf('submission', call.id, 'unknown'));
}

export class Executions {
  constructor({ store, platform, calls, resources }) {
    Object.assign(this, { store, platform, calls, resources });
    indexExecutionPages(store.db);
    store.db.exec(`CREATE INDEX IF NOT EXISTS session_status ON records(json_extract(data,'$.status'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_owner ON records(json_extract(data,'$.origin_room.id'),json_extract(data,'$.owner.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_message ON records(json_extract(data,'$.origin_message_id'),json_extract(data,'$.origin_room.id'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_project_room ON records(json_extract(data,'$.project_room.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_owner_conversation ON records(json_extract(data,'$.owner_conversation_id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_exec ON records(json_extract(data,'$.origin_execution.id')) WHERE kind='platform-sessions' AND json_extract(data,'$.origin_execution.kind')='session';
      CREATE INDEX IF NOT EXISTS session_owner_id ON records(json_extract(data,'$.owner.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_exec_actor_id ON records(json_extract(data,'$.execution_actor.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_room_id ON records(json_extract(data,'$.origin_room.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_shared_room ON records(json_extract(data,'$.space.id')) WHERE kind='platform-sessions' AND json_extract(data,'$.sharing') IS NOT NULL AND json_extract(data,'$.space.kind')='room'`);
  }

  liveSessions() {
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
      AND json_extract(data,'$.status') IN (${[...liveSessionStatuses].map(() => '?').join(',')})
      ORDER BY created_at,rowid`).all(...liveSessionStatuses).map(row => JSON.parse(row.data));
  }

  liveConversationIds() {
    const runtime = this.platform.runtime;
    const ids = new Set(runtime.active.keys());
    for (const inbox of runtime.inboxes.values()) {
      for (const id of inbox.runConversationIDs([...liveSessionStatuses])) ids.add(id);
    }
    return ids;
  }

  roomLiveViews(scope, context, precomputed = null) {
    const items = [];
    const sessions = Array.isArray(precomputed?.activeSessions) ? precomputed.activeSessions : this.liveSessions();
    for (const record of sessions) {
      const target = { kind: 'session', id: record.id };
      if (matchesExecutionScope(record, scope) && this.canRead(target, record, context)) items.push(this.baseView(target, record, context));
    }
    const ids = precomputed?.liveConvIds instanceof Set ? precomputed.liveConvIds : this.liveConversationIds();
    for (const id of ids) {
      const target = { kind: 'conversation', id }, record = this.record(target);
      if (!record || !matchesExecutionScope(record, scope) || !this.canRead(target, record, context)) continue;
      const view = this.baseView(target, record, context);
      if (liveSessionStatuses.has(view.status)) items.push(view);
    }
    return items;
  }

  record(target) {
    return this.store.get(target.kind === 'session' ? sessionRecords : conversationRecords, target.id);
  }

  activeRoomSessions(botId, roomId) {
    if (!botId || !roomId) return [];
    return this.platform.activeSessionRecords().filter(s =>
      !s.authority_revoked &&
      s.owner?.id === botId &&
      s.origin_room?.id === roomId &&
      s.origin_execution?.kind === 'conversation' &&
      s.control?.state === 'active' &&
      !terminal.has(s.status));
  }

  activeAllRoomSessions(roomId) {
    if (!roomId) return [];
    return this.platform.activeSessionRecords().filter(s =>
      !s.authority_revoked &&
      s.origin_room?.id === roomId &&
      s.origin_execution?.kind === 'conversation' &&
      s.control?.state === 'active' &&
      !terminal.has(s.status));
  }

  activeWorkspaceWriteSessions({ roomId = null, workspacePath = null, workspaceId = null, botId = null, excludeSessionId = null } = {}) {
    let targetWsPath = normalizeWorkspacePath(workspacePath || '');
    let targetWsId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
    let roomWsPath = '';
    let roomWsId = null;
    if (roomId && !targetWsPath && !targetWsId) {
      const room = this.store.get('rooms', roomId);
      roomWsId = room?.workspace?.id || null;
      const wsRec = roomWsId ? this.platform.workspaceRecords?.().find(item => item.id === roomWsId) : null;
      roomWsPath = normalizeWorkspacePath(wsRec?.path || '');
    }
    const readContext = botId ? { actor: { kind: 'bot', id: botId } } : null;
    const items = [];
    for (const s of this.liveSessions()) {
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
          || Boolean(roomWsId && sWsId && roomWsId === sWsId)
          || Boolean(roomWsPath && sWsPath && roomWsPath === sWsPath);
      } else {
        matched = true;
      }
      if (!matched) continue;
      const readable = !readContext || this.canRead({ kind: 'session', id: s.id }, s, readContext);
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
        actor_name: actorId ? this.platform.actorLabel(actorId) : '未知',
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

  directWork(conversationId) {
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY session_owner_conversation WHERE kind='platform-sessions'
      AND json_extract(data,'$.owner_conversation_id')=?`).all(conversationId).map(row => JSON.parse(row.data));
  }

  botWork(botId) {
    return this.store.db.prepare(`WITH matched AS (
        SELECT rowid AS pos FROM records INDEXED BY session_owner_id WHERE kind='platform-sessions' AND json_extract(data,'$.owner.id')=?
        UNION SELECT rowid FROM records INDEXED BY session_exec_actor_id WHERE kind='platform-sessions' AND json_extract(data,'$.execution_actor.id')=?
        UNION SELECT rowid FROM records INDEXED BY page_sessions_bot WHERE kind='platform-sessions' AND json_extract(data,'$.bot_id')=?
      )
      SELECT records.data FROM matched JOIN records ON records.rowid=matched.pos ORDER BY records.rowid`)
      .all(botId, botId, botId)
      .map(row => JSON.parse(row.data));
  }

  appendProgress(sessionId, stepText) {
    if (!sessionId || typeof stepText !== 'string') return;
    const cleaned = stepText.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!cleaned) return;
    const session = this.record({ kind: 'session', id: sessionId });
    if (!session) return;
    const list = Array.isArray(session.recent_progress) ? [...session.recent_progress] : [];
    if (list.at(-1) === cleaned) return;
    list.push(cleaned);
    if (list.length > 6) list.splice(0, list.length - 6);
    this.store.save(sessionRecords, { id: sessionId, recent_progress: list, updated_at: new Date().toISOString() });
  }

  openChildren(sessionId) {
    const session = this.record({ kind: 'session', id: sessionId });
    if (!session) return [];
    return this.directWork(session.conversation_id || session.id).filter(child =>
      !child.authority_revoked && !terminal.has(child.status) && sameRef(child.origin_execution, { kind: 'session', id: session.id }));
  }

  childSessionIndex() {
    const byParent = new Map();
    const rows = this.store.db.prepare(`SELECT data FROM records INDEXED BY session_origin_exec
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

  descendantSessions(sessionId, precomputedByParent = null) {
    const byParent = precomputedByParent ?? this.childSessionIndex();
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

  sessionOrAncestorClosed(session) {
    let cursor = session;
    const visited = new Set();
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (cursor.acceptance_state === 'closed' || cursor.authority_revoked === true) return true;
      if (cursor.origin_execution?.kind !== 'session') break;
      cursor = this.record(cursor.origin_execution);
    }
    return false;
  }

  retainRoomResults(roomId) {
    const rows = this.store.db.prepare(`SELECT data FROM records INDEXED BY session_origin_room_id
      WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?`).all(roomId);
    for (const row of rows) {
      const session = JSON.parse(row.data);
      if (session.origin_room?.id !== roomId || session.origin_execution?.kind !== 'conversation') continue;
      if (this.platform.isActiveSession(session)) continue;
      const call = session.latest_call_id && this.store.get(callRecords, session.latest_call_id);
      if (!call || !terminal.has(call.status) || call.status === 'unknown') continue;
      const receiptEvent = call.result_ref?.kind === 'event' ? this.store.get('platform-events', call.result_ref.id) : null;
      const receipt = receiptEvent && terminal.has(receiptEvent.status) && receiptEvent.status !== 'unknown'
        ? call.result_ref : { kind: 'call', id: call.id };
      this.platform.deliverResultToHost?.({ reason: 'origin_room_deleted', session, callId: call.id, status: call.status, receipt });
    }
  }

  retainUndelivered(event, botId) {
    if (!terminal.has(event.status) || event.status === 'unknown') return;
    const target = event.target ?? this.store.get(callRecords, event.call_id)?.target;
    const session = target?.kind === 'session' && this.record(target);
    if (!session?.origin_room || session.origin_execution?.kind !== 'conversation' || session.owner?.id !== botId) return;
    if (this.platform.canReadSpace(session.owner, session.origin_room)) return;
    this.platform.deliverResultToHost?.({
      reason: 'origin_room_unavailable', session, callId: event.call_id, status: event.status, receipt: { kind: 'event', id: event.id },
    });
  }

  sameOperationTarget(left, right, pi) {
    if (sameRef(left, right)) return true;
    if (!pi || !left || !right || left.kind === right.kind) return false;
    const [session, conversation] = left.kind === 'session' ? [left, right] : [right, left];
    return session.kind === 'session' && conversation.kind === 'conversation' &&
      this.record(session)?.engine === 'pi' && this.record(conversation)?.session_id === session.id;
  }

  registerConversation(record) {
    const existing = this.store.get(conversationRecords, record.id);
    if (existing) {
      if (existing.bot_id !== record.bot_id) reject('conversation_conflict', 'Conversation belongs to another Bot', 409);
      return existing;
    }
    const actor = { kind: 'bot', id: record.bot_id };
    this.platform.getBot(record.bot_id);
    if (record.session_id) {
      const session = this.record({ kind: 'session', id: record.session_id });
      if (!session || !sameIdentity(session.execution_actor, actor)) reject('session_conflict', 'Conversation does not belong to the Session', 409);
    }
    return this.store.save(conversationRecords, {
      id: record.id, kind: record.kind, bot_id: record.bot_id, space: record.space ?? actor,
      owner: record.owner ?? actor, session_id: record.session_id ?? null,
      control: activeControl(), input_revision: record.input_revision ?? 0,
    });
  }

  permission(target, record, context) {
    if (!record) return false;
    const { actor } = context;
    if (actor.kind === 'user') return true;
    if (target.kind === 'conversation') {
      return record.bot_id === actor.id;
    }
    if (record.sharing || record.space?.kind === 'room') {
      return this.platform.roomMembers(record.space.id).includes(actor.id);
    }
    return sameIdentity(record.owner, actor) || sameIdentity(record.execution_actor, actor);
  }

  canRead(target, record, context) {
    if (this.permission(target, record, context)) return true;
    if (!record || target.kind !== 'session' || record.private_work) return false;
    return Boolean(record.origin_room && this.platform.canReadRoomHistory(context.actor, record.origin_room));
  }

  canStop(target, record, context) {
    if (this.permission(target, record, context)) return true;
    if (!record || target.kind !== 'session' || record.private_work) return false;
    const { actor } = context;
    if (actor?.kind !== 'bot' || context.session) return false;
    if (record.origin_room?.kind !== 'room') return false;
    if (context.conversation?.kind !== 'room' || context.conversation.space?.kind !== 'room' ||
        context.conversation.space.id !== record.origin_room.id) return false;
    const room = this.store.get('rooms', record.origin_room.id);
    if (!room || !this.platform.roomMembers(room.id).includes(actor.id)) return false;
    if (room.lead_bot_id) return room.lead_bot_id === actor.id;
    const callerBot = this.store.get(botRecords, actor.id);
    return callerBot?.built_in_role?.id === groupLeadRole;
  }

  require(target, context) {
    const record = this.record(target);
    if (!this.permission(target, record, context)) reject('execution_not_found', 'Execution is unavailable', 404);
    return record;
  }

  requireStoppable(target, context) {
    const record = this.record(target);
    if (!this.canStop(target, record, context)) reject('execution_not_found', 'Execution is unavailable', 404);
    return record;
  }

  assertPiControlScope(target, context) {
    if (context.session?.engine !== 'pi') return;
    const selfId = context.session.id;
    if (target?.kind !== 'session' || target.id === selfId) {
      reject('pi_control_scope_forbidden', 'Pi sessions can only control child sessions they spawned directly; return your findings to the main Room conversation instead.', 403);
    }
    let cursor = this.record(target);
    const visited = new Set();
    while (cursor?.origin_execution) {
      if (cursor.origin_execution.kind === 'session' && cursor.origin_execution.id === selfId) return;
      if (cursor.origin_execution.kind !== 'session' || visited.has(cursor.origin_execution.id)) break;
      visited.add(cursor.origin_execution.id);
      cursor = this.record(cursor.origin_execution);
    }
    reject('pi_control_scope_forbidden', 'Pi sessions can only control child sessions they spawned directly; return your findings to the main Room conversation instead.', 403);
  }

  requireReadable(target, context) {
    const record = this.record(target);
    if (!this.canRead(target, record, context)) reject('execution_not_found', 'Execution is unavailable', 404);
    return record;
  }

  active(record) {
    if (record.control.state !== 'active') reject('execution_paused', 'Execution is paused', 409, { control_version: record.control.control_version });
  }

  checkSubmitResources(target, record, context) {
    const session = target.kind === 'session' ? record : record.session_id && this.record({ kind: 'session', id: record.session_id });
    if (session) this.platform.assertCanSubmit(context, session);
  }

  list(context, scope) {
    return [{ kind: 'session', records: sessionRecords }, { kind: 'conversation', records: conversationRecords }].flatMap(({ kind, records }) =>
      this.store.list(records).filter(record => (!scope || sameRef(record.space, scope) || sameRef(record.source_space, scope) ||
        sameRef(record.origin_room, scope) || scope.kind === 'bot' && record.bot_id === scope.id) &&
        this.canRead({ kind, id: record.id }, record, context)).map(record => this.baseView({ kind, id: record.id }, record, context)));
  }

  baseView(target, record, context, observation) {
    const controlled = this.permission(target, record, context);
    const { control: rawControl } = record;
    const control = rawControl?.affected_targets
      ? (({ affected_targets: _ignored, ...rest }) => rest)(rawControl)
      : rawControl;
    const conversation = target.kind === 'conversation';
    const facts = conversation ? observation ?? this.platform.runtime.conversationSummary(record.id) : observation;
    const status = facts?.status || (conversation ? 'unknown' : record.status ?? 'idle');
    const error = conversation ? facts?.last_error : (facts?.last_error || record.last_error || null);
    const liveProgress = conversation
      ? (this.platform.runtime?.conversationLiveProgress?.(record.id) || null)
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
    const originRoomReadable = Boolean(!conversation && record.origin_room && this.platform.canReadRoomHistory(context.actor, record.origin_room));
    const originRoomName = originRoomReadable ? this.store.get('rooms', record.origin_room.id)?.name || null : null;
    const convRoomName = conversation && record.space?.kind === 'room' && this.platform.canReadSpace(context.actor, record.space, context)
      ? this.store.get('rooms', record.space.id)?.name || null
      : null;
    const sessionMeta = !conversation ? {
      ...(originRoomReadable ? { origin_room: record.origin_room } : {}),
      ...(originRoomName ? { origin_room_name: originRoomName } : {}),
      ...(record.origin_message_id ? { origin_message_id: record.origin_message_id } : {}),
      ...(record.task_id ? { task_id: record.task_id } : {}),
      ...(record.access ? { access: record.access } : {}),
      ...(record.owner_conversation_id ? { owner_conversation_id: record.owner_conversation_id } : {}),
      ...(record.work_summary ? { work_summary: record.work_summary } : {}),
      ...(record.waiting_reason ? { waiting_reason: record.waiting_reason } : {}),
      ...(Array.isArray(record.recent_progress) && record.recent_progress.length ? { recent_progress: record.recent_progress } : {}),
      ...(record.created_at || record.createdAt ? { created_at: record.created_at || record.createdAt } : {}),
      ...(record.updated_at || record.updatedAt ? { updated_at: record.updated_at || record.updatedAt } : {}),
      ...(record.host_fallback_delivered_at ? { host_fallback_delivered_at: record.host_fallback_delivered_at } : {}),
    } : {
      ...(convRoomName ? { room_name: convRoomName } : {}),
    };
    return {
      kind: target.kind, id: record.id, execution_ref: target, bot_id: record.bot_id, space: record.space, engine: record.engine,
      source_space: record.source_space && this.platform.canReadSpace(context.actor, record.source_space, context) ? record.source_space : undefined,
      model: record.model, execution_actor: record.execution_actor, submitted_by: record.submitted_by, latest_call_id: record.latest_call_id,
      status, ...(liveProgress ? { live_progress: liveProgress } : {}),
      ...(error?.message || error?.code ? { last_error: { code: error.code || 'execution_failed', message: error.message || '', ...(error.exit_code != null ? { exit_code: error.exit_code } : {}) } } : {}),
      ...sessionMeta,
      ...(pendingRequests.length ? { pending_requests: pendingRequests } : {}),
      can_steer: canSubmit && Boolean(observation?.can_steer ?? record.can_steer),
      ...(!conversation ? { steer_mode: record.engine === 'pi' ? 'live' : (observation?.steer_mode ?? record.steer_mode ?? (record.can_steer ? 'live' : 'none')) } : {}),
      can_continue: canSubmit && Boolean(observation?.can_continue ?? record.can_continue),
      control, control_version: control.control_version, input_revision: record.input_revision,
      can_stop: this.canStop(target, record, context), can_submit: canSubmit,
    };
  }

  async inspect(target, record, options = {}) {
    if (target.kind === 'conversation') return this.platform.runtime.inspectConversation(record.id, options);
    if (record.engine === 'pi') return this.platform.runtime.pi.inspect(record, options);
    return await this.platform.exec.inspect(record, options) ?? {};
  }

  async read(target, context, args = {}) {
    const record = this.requireReadable(target, context);
    const observation = await this.inspect(target, record, { cursor: args.cursor, limit: args.limit, modelPage: context.actor.kind === 'bot' });
    const current = this.requireReadable(target, context);
    const safe = observation.safe_to_disconnect;
    if (target.kind === 'session' && current.control.state === 'paused' && current.control.stop_status !== 'stopped' &&
        current.latest_call_id === record.latest_call_id &&
        settledStop(observation.session_status || observation.status, current.engine === 'pi' || safe === true)) {
      current.control = this.saveControl(target, { ...current.control, stop_status: 'stopped' }).control;
    }
    const base = this.baseView(target, current, context, observation);
    if (target.kind === 'session' && base.can_submit) {
      try { this.platform.assertSessionAuthority(current); }
      catch (error) {
        base.can_submit = false;
        base.last_error = { code: error.code || 'session_authority_revoked', message: 'Session authority was revoked' };
      }
    }
    const output = deduplicateSessionOutput(observation.output, observation.output_page);
    const view = { ...observation, ...base, input_revision: observation.input_revision ?? base.input_revision };
    if (output !== undefined) view.output = output;
    else delete view.output;
    return view;
  }

  sharing(args, actor, space, context) {
    const wantsShared = Boolean(args.sharing) || space?.kind === 'room';
    if (!wantsShared) {
      if (space.kind !== actor.kind || space.id !== actor.id) reject('private_session_scope', 'A private Session uses the caller’s private space', 403);
      return null;
    }
    if (space?.kind !== 'room' || !this.platform.canReadSpace(actor, space, context)) {
      reject('invalid_sharing', 'Shared execution requires an accessible Room as space');
    }
    const all = [{ kind: 'room_members', id: space.id }];
    return { readers: all, submitters: all, controllers: all };
  }

  async open(args, context, call) {
    // Lazy async natural-language gate release verification (runs disambiguation OUTSIDE transaction if wording is ambiguous)
    const originRoomId = context.session?.origin_room?.id
      || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
      || null;
    if (args.release_message_id && context.actor.kind === 'bot' && originRoomId && args.access !== 'read') {
      const explicitTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : (context.session?.task_id || null);
      const lockedGate = this.platform.tasks?.findLockedGateForRoom?.(originRoomId, explicitTaskId);
      if (lockedGate) {
        const verified = await this.platform.tasks.prepareNaturalLanguageReleaseAsync({
          roomId: originRoomId,
          task: lockedGate,
          releaseMessageId: args.release_message_id,
          actor: context.actor,
        });
        if (!verified.approved) {
          reject('gate_locked', `目标「${lockedGate.title}」的阶段门禁放行核验未通过：${verified.reason}`, 409, {
            gate_id: lockedGate.gate?.gate_id,
            reason_code: verified.code,
          });
        }
      }
    }

    let session = this.platform.prepareSession(args, context, call, {
      sharing: (actor, space) => this.sharing(args, actor, space, context),
    });
    const target = { kind: 'session', id: session.id };
    let facts;
    try {
      let started = false;
      const beforeSubmit = () => {
        const liveSession = this.record(target);
        this.platform.assertCanSubmit(context, liveSession);
        if (liveSession?.mandate_id) {
          const mAuth = this.platform.cognitionStore?.checkMandateAuthority?.(liveSession.mandate_id, {
            action: 'local_experiment',
            expectedVersion: liveSession.mandate_version ?? null,
            engineId: liveSession.work_engine?.id || liveSession.engine,
            roomId: liveSession.origin_room?.id || null,
            workspacePath: liveSession.workspace?.path || null,
            experimentId: liveSession.experiment_id || null,
          });
          if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
        }
        const liveRoomId = liveSession?.origin_room?.id || null;
        if (liveRoomId && Number.isSafeInteger(liveSession?.stop_epoch)) {
          const roomEpoch = this.platform.deliveries?.roomStopEpoch?.(liveRoomId) ?? 0;
          if (liveSession.stop_epoch < roomEpoch) reject('stop_epoch_stale', 'Room was stopped before submission', 409);
        }
        if (liveSession?.task_id && Number.isSafeInteger(liveSession?.goal_revision)) {
          const liveTask = this.platform.tasks?.get?.(liveSession.task_id);
          if (liveTask && (liveTask.goal_revision || 1) > liveSession.goal_revision) {
            reject('goal_revision_stale', `目标「${liveTask.title}」在会话启动备料期间已更新至 g${liveTask.goal_revision}（当前会话绑定 g${liveSession.goal_revision}），启动已拦截。`, 409, {
              current_goal_revision: liveTask.goal_revision,
              session_goal_revision: liveSession.goal_revision,
            });
          }
        }
        if (started) return;
        this.bindSubmission(call.id, session, context);
        started = true;
      };
      let execInput = args.input;
      if (session.work_engine) {
        const raw = args.input;
        const basePayload = typeof raw === 'string'
          ? { text: raw }
          : (raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : { text: String(raw ?? '') });
        const sessionEnv = args.env !== undefined ? args.env : basePayload.env;
        const sessionApiGrants = args.api_grants !== undefined ? args.api_grants : basePayload.api_grants;
        delete basePayload.env;
        delete basePayload.api_grants;
        // Never trust caller-supplied host paths; only platform-authorized resource_refs may populate these.
        delete basePayload.materialized_resources;
        delete basePayload.session_resources_dir;
        delete basePayload.cognition_snapshot_path;
        delete basePayload.cognition_query_token;
        const tiers = this.platform.models?.engineTiers?.(session.work_engine.id) || {};
        const fallbackDefaults = defaultEngineTiers(session.work_engine.id);
        const rawTier = typeof args.tier === 'string' && args.tier.trim()
          ? args.tier.trim().toLowerCase()
          : (typeof basePayload.tier === 'string' && basePayload.tier.trim() ? basePayload.tier.trim().toLowerCase() : '');
        const explicitModel = typeof basePayload.model === 'string' && basePayload.model.trim() ? basePayload.model.trim() : '';
        const explicitEffort = typeof basePayload.effort === 'string' && basePayload.effort.trim() ? basePayload.effort.trim().toLowerCase() : '';
        const effectiveTierKey = explicitModel
          ? (rawTier || null)
          : (rawTier && tiers[rawTier]
            ? rawTier
            : (tiers.standard ? 'standard' : (fallbackDefaults.standard ? 'standard' : (tiers.fast ? 'fast' : null))));
        const chosenTier = effectiveTierKey ? (tiers[effectiveTierKey] || fallbackDefaults[effectiveTierKey] || null) : null;
        if (!explicitModel && chosenTier?.model) basePayload.model = chosenTier.model;
        if (!explicitEffort && chosenTier?.effort) basePayload.effort = chosenTier.effort;
        delete basePayload.tier;
        const effectiveModel = typeof basePayload.model === 'string' && basePayload.model.trim() ? basePayload.model.trim() : null;
        const effectiveEffort = typeof basePayload.effort === 'string' && basePayload.effort.trim() ? basePayload.effort.trim().toLowerCase() : null;
        if (effectiveEffort) basePayload.effort = effectiveEffort;
        if (session.sandbox) basePayload.sandbox = session.sandbox;
        session = this.platform.store.save(sessionRecords, {
          id: session.id,
          requested_tier: rawTier || null,
          effective_tier: effectiveTierKey,
          effective_model: effectiveModel,
          effective_effort: effectiveEffort,
        });
        const matBatch = await materializeSessionResourcesBatch(this.platform, session, context);
        if (matBatch.materialized.length) basePayload.materialized_resources = matBatch.materialized;
        if (matBatch.unavailable.length) basePayload.unavailable_resources = matBatch.unavailable;
        if (matBatch.has_more) {
          basePayload.resource_batch_meta = {
            total: matBatch.total,
            offset: matBatch.offset,
            limit: matBatch.limit,
            has_more: true,
            next_offset: matBatch.next_offset,
          };
        }
        basePayload.session_resources_dir = sessionResourcesDir(this.platform.dataRoot, session.id);

        // Assemble versioned primary-source snapshot & issue short-lived session-scoped cognition query token (Section 3.4)
        if (this.platform.cognitionResolver) {
          try {
            const linkedTask = session.task_id ? this.platform.tasks?.get?.(session.task_id) : null;
            const packet = this.platform.cognitionResolver.assembleWorkerPacket({
              actor: context.actor,
              session,
              task: linkedTask,
              roomId: session.origin_room?.id || null,
              goalRevision: session.goal_revision || linkedTask?.goal_revision || 1,
            });
            const snap = this.platform.cognitionResolver.writeSessionSnapshotFile(session, packet);
            if (snap?.path) basePayload.cognition_snapshot_path = snap.path;
            const issued = this.platform.cognitionResolver.issueSessionQueryToken({
              session,
              actor: context.actor,
              goalId: session.task_id || null,
              goalRevision: session.goal_revision || linkedTask?.goal_revision || 1,
              roomId: session.origin_room?.id || null,
              stopEpoch: session.stop_epoch || 0,
            });
            if (issued?.token) basePayload.cognition_query_token = issued.token;
          } catch {}
        }

        execInput = {
          engine: session.work_engine.id,
          ...(sessionEnv !== undefined ? { env: sessionEnv } : {}),
          ...(sessionApiGrants !== undefined ? { api_grants: sessionApiGrants } : {}),
          ...(effectiveTierKey ? { tier: effectiveTierKey } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(effectiveEffort ? { effort: effectiveEffort } : {}),
          payload: basePayload,
        };
      } else if (session.engine === 'pi' && this.platform.cognitionResolver) {
        try {
          const linkedTask = session.task_id ? this.platform.tasks?.get?.(session.task_id) : null;
          const packet = this.platform.cognitionResolver.assembleWorkerPacket({
            actor: context.actor,
            session,
            task: linkedTask,
            roomId: session.origin_room?.id || null,
            goalRevision: session.goal_revision || linkedTask?.goal_revision || 1,
            budgetChars: 3200,
          });
          if (packet.user_originals.length || packet.active_constraints.length || packet.unavailable_refs.length) {
            const origLines = packet.user_originals.slice(-4).map(u => `- [${u.message_id?.slice(0, 8)}] ${u.text.slice(0, 260)}`);
            const conLines = packet.active_constraints.slice(-6).map(c => `- ${c.text}`);
            const note = [
              '[平台一手需求与生效约束]',
              ...(origLines.length ? ['用户原话：', ...origLines] : []),
              ...(conLines.length ? ['当前生效约束：', ...conLines] : []),
              ...(packet.attachments.has_more ? [`附件分页：共 ${packet.attachments.total} 项（当前批次 ${packet.attachments.items.length} 项），剩余项可按需查阅，勿跳过后宣称已核对。`] : []),
              ...(packet.unavailable_refs.length ? [`不可读材料：${packet.unavailable_refs.map(u => `${u.kind}:${u.id || u.path}(${u.reason})`).join('、')}`] : []),
            ].join('\n');
            if (typeof execInput === 'string') execInput = `${execInput}\n\n${note}`;
            else if (execInput && typeof execInput === 'object' && !Array.isArray(execInput)) {
              execInput = { ...execInput, text: `${execInput.text || ''}\n\n${note}` };
            }
          }
        } catch {}
      } else if (session.engine === 'exec' && (args.env !== undefined || args.api_grants !== undefined)) {
        if (typeof execInput === 'string') {
          execInput = {
            shell: execInput,
            ...(args.env !== undefined ? { env: args.env } : {}),
            ...(args.api_grants !== undefined ? { api_grants: args.api_grants } : {}),
          };
        } else if (execInput && typeof execInput === 'object' && !Array.isArray(execInput)) {
          execInput = {
            ...execInput,
            ...(args.env !== undefined && execInput.env === undefined ? { env: args.env } : {}),
            ...(args.api_grants !== undefined && execInput.api_grants === undefined ? { api_grants: args.api_grants } : {}),
          };
        }
      }
      if (session.experiment_id) {
        this.platform.attentionScheduler?.registerExperimentSession?.(session.experiment_id, session.id);
      }
      const options = { session, call: this.calls.get(call.id), input: execInput, beforeSubmit, signal: context.signal };
      const result = session.engine === 'pi' ? await this.platform.runtime.pi.start(options) : await this.platform.exec.open(options);
      facts = this.applyResponse(session, call.id, result);
    } catch (error) {
      this.platform.cognitionResolver?.revokeSessionQueryTokens?.(session.id);
      this.failedSubmission(session, call.id, error);
      throw error;
    }
    const updated = this.record(target);
    const isAsyncActive = ['running', 'submitted', 'opening'].includes(facts.status);
    let workspace_occupancy_notice = null;
    if (context.actor.kind === 'bot' && updated?.access !== 'read' && (updated?.workspace?.path || updated?.workspace_ref?.id)) {
      const activeWriters = this.activeWorkspaceWriteSessions({
        workspacePath: updated.workspace?.path || null,
        workspaceId: updated.workspace_ref?.id || null,
        botId: context.actor.id,
        excludeSessionId: updated.id,
      });
      if (activeWriters.length) {
        workspace_occupancy_notice = {
          workspace: updated.workspace?.path || updated.workspace_ref?.id,
          active_writers: activeWriters.map(w => (
            w.other_room_busy
              ? { engine: w.engine, status: w.status, other_room_busy: true }
              : {
                  session_id: w.session_id,
                  actor: w.actor_name,
                  ...(w.is_self ? { is_self: true } : {}),
                  engine: w.engine,
                  ...(w.work_summary ? { work_summary: w.work_summary } : {}),
                }
          )),
          note: '同工作区当前已有写型会话在跑，请确认未操作同一批文件、未在编码活跃期提前打包，且避免同 Bot 对同目标双开。',
        };
      }
    }
    return {
      ...this.baseView(target, updated, context),
      status: facts.status,
      target,
      call_id: call.id,
      ...(workspace_occupancy_notice ? { workspace_occupancy_notice } : {}),
      ...(isAsyncActive && context.actor.kind === 'bot' ? {
        next_step: '后台会话已启动，完成会自动唤醒并推回执；若本轮无其他消息或派单动作，勿调 read(session) 轮询，直接结束本轮等待（下次派单可直接带 end_turn:true 省一轮）。',
      } : {}),
    };
  }

  bindSubmission(callId, session, context) {
    if (!session || session.engine === 'pi') {
      this.calls.bind(callId, { status: 'submitted', pi_writer_pid: process.pid });
      return;
    }
    this.store.transaction(() => {
      this.calls.reserveExternal(callId);
      const priority = (session.source_kind === 'autonomous' || session.experiment_id) ? 'autonomous' : 'foreground';
      const resource = this.resources.acquire('external', this.platform.resourceSource(context, session), {
        id: callId,
        priority,
        goal_id: session.task_id || null,
        mandate_id: session.mandate_id || null,
        engine_id: session.work_engine?.id || session.engine || null,
      });
      this.calls.bind(callId, { lease_id: resource.id });
    });
  }

  pendingPiSubmissions() {
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_unfinished_calls WHERE kind='platform-calls'
      AND json_extract(data,'$.status') IN ('prepared','submitted','unknown') AND json_extract(data,'$.tool') IN ('open_session','send_input')
      ORDER BY created_at,rowid`).all().flatMap(row => {
      const call = JSON.parse(row.data);
      if (!call.target || !unconfirmedPiSubmission(call) || !['open_session', 'send_input'].includes(call.tool)) return [];
      const target = this.record(call.target);
      if (!target) return [];
      if (call.target.kind === 'session' && target.engine === 'pi' && target.execution_actor?.id) {
        return [{ call_id: call.id, writer_pid: call.pi_writer_pid, bot_id: target.execution_actor.id, session_id: target.id, conversation_id: target.conversation_id || target.id }];
      }
      if (call.target.kind === 'conversation' && target.bot_id) {
        return [{ call_id: call.id, writer_pid: call.pi_writer_pid, bot_id: target.bot_id, conversation_id: target.id }];
      }
      return [];
    });
  }

  reconcilePiSubmission(submission, outcome, facts) {
    return this.store.transaction(() => {
      const call = this.calls.get(submission.call_id);
      if (!unconfirmedPiSubmission(call)) return true;
      if (outcome === 'unknown') {
        if (!call.result_ref) this.calls.bind(call.id, { status: 'unknown', result: { status: 'unknown', code: 'pi_submission_unconfirmed' }, result_ref: { kind: 'call', id: call.id } });
        return false;
      }
      const session = submission.session_id && this.record(call.target);
      if (outcome === 'not_submitted') {
        const receipt = { status: outcome, position: keyOf('pi', call.id, outcome), safe_to_disconnect: true };
        if (session?.latest_call_id === call.id) this.saveFacts(session.id, call.id, receipt);
        this.calls.recordReceipt(call.id, receipt, call.target);
      } else {
        if (call.status === 'unknown') this.calls.bind(call.id, { status: 'submitted', result_ref: null });
        this.applyResponse(session, call.id, { status: 'submitted', ...facts });
      }
      return true;
    });
  }

  async submit(args, context, call) {
    const { target, kind, input, request_id, interrupt, resource_refs, release_message_id } = args;
    this.assertPiControlScope(target, context);
    const current = this.require(target, context);
    if (input === undefined || input === null) reject('invalid_input', 'Input is required');
    this.active(current);
    this.checkSubmitResources(target, current, context);
    if (this.platform.draining && kind !== 'reply') reject('updating', 'New execution input is temporarily paused', 503);

    // Unified pre-materialization authorization check across ALL kinds (next, steer, reply) BEFORE staging any files!
    const sessionRoomId = target.kind === 'session'
      ? (current.origin_room?.id || (current.space?.kind === 'room' ? current.space.id : null))
      : null;

    let capturedGoalRevision = current.goal_revision ?? 1;
    let lockedGateAtPrep = null;
    if (target.kind === 'session') {
      if (current.mandate_id) {
        const mAuth = this.platform.cognitionStore?.checkMandateAuthority?.(current.mandate_id, {
          action: 'local_experiment',
          expectedVersion: current.mandate_version ?? null,
          engineId: current.work_engine?.id || current.engine,
          roomId: sessionRoomId,
          workspacePath: current.workspace?.path || null,
          experimentId: current.experiment_id || null,
        });
        if (mAuth && !mAuth.allowed) {
          reject(mAuth.code || 'mandate_denied', `关联委托已不可用（${mAuth.reason}），禁止继续向会话提交输入。`, 403);
        }
      }
      const linkedTask = current.task_id ? this.platform.tasks?.get?.(current.task_id) : null;
      if (linkedTask && Number.isSafeInteger(current.goal_revision) && (linkedTask.goal_revision || 1) > current.goal_revision && kind !== 'steer' && !args.acknowledge_goal_revision) {
        reject('goal_revision_stale', `目标「${linkedTask.title}」已更新到版本 g${linkedTask.goal_revision}（当前会话绑定 g${current.goal_revision}），请先按新目标改道或中断重开。`, 409, {
          current_goal_revision: linkedTask.goal_revision,
          session_goal_revision: current.goal_revision,
        });
      }
      // Lock the expected goal revision BEFORE async resource materialization so a mid-flight goal change is caught at commit!
      capturedGoalRevision = (kind === 'steer' || args.acknowledge_goal_revision)
        ? (linkedTask?.goal_revision ?? current.goal_revision ?? 1)
        : (current.goal_revision ?? linkedTask?.goal_revision ?? 1);
      if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && current.access !== 'read') {
        const lockedGate = this.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, current.task_id || null);
        if (lockedGate) {
          if (release_message_id) {
            const verified = await this.platform.tasks.prepareNaturalLanguageReleaseAsync({
              roomId: sessionRoomId,
              task: lockedGate,
              releaseMessageId: release_message_id,
              actor: context.actor,
            });
            if (!verified.approved) {
              reject('gate_locked', `目标「${lockedGate.title}」的阶段门禁放行核验未通过：${verified.reason}`, 409, {
                gate_id: lockedGate.gate?.gate_id,
                reason_code: verified.code,
              });
            }
            lockedGateAtPrep = lockedGate;
          } else {
            reject('gate_locked', `目标「${lockedGate.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可继续写型执行或改道（如用户已在群内明确放行，请附带 release_message_id）。`, 409, {
              gate_id: lockedGate.gate?.gate_id,
            });
          }
        }
      }
    }

    let materialized_resources = [];
    if (target.kind === 'session' && Array.isArray(resource_refs) && resource_refs.length) {
      for (const ref of resource_refs) {
        if (!this.platform.canReadReference(ref, context)) {
          reject('resource_forbidden', 'Attached resource reference is unavailable to this caller', 403);
        }
      }
      if (current.engine !== 'pi') {
        materialized_resources = await materializeSessionResources(this.platform, current, context, resource_refs);
      }
    }

    const callStopEpoch = sessionRoomId ? (this.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0) : 0;
    const callGoalRevision = capturedGoalRevision;
    this.calls.bind(call.id, {
      target,
      execution_actor: current.execution_actor || { kind: 'bot', id: current.bot_id },
      ...(sessionRoomId ? { stop_epoch: callStopEpoch } : {}),
      ...(target.kind === 'session' ? { goal_revision: callGoalRevision } : {}),
    });

    let unlockedInSubmitTaskId = null;
    const beforeSubmit = () => {
      this.store.transaction(() => {
        const latest = this.require(target, context);
        this.active(latest);
        this.checkSubmitResources(target, latest, context);
        this.platform.assertRunAllowed(context, { allowUser: true });
        if (target.kind === 'session') {
          if (sessionRoomId) {
            const liveEpoch = this.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0;
            if (liveEpoch > callStopEpoch) {
              reject('stop_epoch_stale', 'Room was stopped before input could be submitted', 409);
            }
          }
          const liveTask = latest.task_id ? this.platform.tasks?.get?.(latest.task_id) : null;
          if (liveTask && (liveTask.goal_revision || 1) > callGoalRevision && kind !== 'steer' && !args.acknowledge_goal_revision) {
            reject('goal_revision_stale', `目标「${liveTask.title}」在备料期间已更新至 g${liveTask.goal_revision}（当前输入针对 g${callGoalRevision}），提交已拦截。`, 409, {
              current_goal_revision: liveTask.goal_revision,
              call_goal_revision: callGoalRevision,
            });
          }
          if (latest.mandate_id) {
            const mAuth = this.platform.cognitionStore?.checkMandateAuthority?.(latest.mandate_id, {
              action: 'local_experiment',
              expectedVersion: latest.mandate_version ?? null,
              engineId: latest.work_engine?.id || latest.engine,
              roomId: sessionRoomId,
              workspacePath: latest.workspace?.path || null,
              experimentId: latest.experiment_id || null,
            });
            if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
          }
          if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && latest.access !== 'read') {
            const liveLocked = this.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, latest.task_id || null);
            if (liveLocked) {
              if (release_message_id && lockedGateAtPrep && lockedGateAtPrep.id === liveLocked.id) {
                const consumed = this.platform.tasks.consumeAndUnlockGateInTx({
                  roomId: sessionRoomId,
                  task: liveLocked,
                  releaseMessageId: release_message_id,
                  actor: context.actor,
                });
                if (!consumed.approved) {
                  reject('gate_locked', `目标「${liveLocked.title}」提交前门禁复核未通过：${consumed.reason}`, 409, { gate_id: liveLocked.gate?.gate_id, reason_code: consumed.code });
                }
                if (!consumed.idempotent) unlockedInSubmitTaskId = liveLocked.id;
              } else {
                reject('gate_locked', `目标「${liveLocked.title}」处于阶段门禁锁定状态，提交前复核拒绝执行。`, 409, { gate_id: liveLocked.gate?.gate_id });
              }
            }
          }
        }
        if (target.kind === 'session' && kind === 'next' && !this.platform.isActiveSession(latest)) {
          this.store.save(sessionRecords, { id: target.id, status: 'submitted', latest_call_id: call.id, stop_epoch: callStopEpoch, goal_revision: callGoalRevision });
        } else if (target.kind === 'session' && sessionRoomId && ((latest.stop_epoch ?? 0) < callStopEpoch || (latest.goal_revision ?? 1) < callGoalRevision)) {
          this.store.save(sessionRecords, { id: target.id, stop_epoch: Math.max(latest.stop_epoch ?? 0, callStopEpoch), goal_revision: callGoalRevision });
        }
        this.bindSubmission(call.id, target.kind === 'session' ? latest : null, context);
      });
      if (unlockedInSubmitTaskId && sessionRoomId) {
        try { this.platform.room?.closeTaskPrompts?.(sessionRoomId, unlockedInSubmitTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
        this.platform.emit('room', { id: sessionRoomId });
        this.platform.emit('execution', { room_id: sessionRoomId, task_id: unlockedInSubmitTaskId });
      }
    };

    try {
      const shouldInterrupt = interrupt === true;
      let effectiveInput = input;
      // Re-issue a fresh short-lived cognition query token on `kind: 'next'` since terminal turns revoke prior tokens
      if (target.kind === 'session' && kind === 'next' && current.engine !== 'pi' && this.platform.cognitionResolver) {
        try {
          const issued = this.platform.cognitionResolver.issueSessionQueryToken({
            session: current,
            actor: context.actor,
            goalId: current.task_id || null,
            goalRevision: callGoalRevision,
            roomId: sessionRoomId,
            stopEpoch: callStopEpoch,
          });
          if (issued?.token) {
            effectiveInput = typeof effectiveInput === 'string'
              ? { text: effectiveInput, cognition_query_token: issued.token }
              : (effectiveInput && typeof effectiveInput === 'object' && !Array.isArray(effectiveInput)
                ? { ...effectiveInput, cognition_query_token: issued.token }
                : { text: String(effectiveInput ?? ''), cognition_query_token: issued.token });
          }
        } catch {}
      }
      if (target.kind === 'session' && current.engine === 'pi' && Array.isArray(resource_refs) && resource_refs.length) {
        const refLines = resource_refs.map(r => r.kind === 'workspace_file'
          ? `- workspace_file ${r.workspace_id}:${r.path}`
          : `- ${r.kind}:${r.id}`).join('\n');
        const note = `\n\n[随本轮追加附带的资源引用（请直接调 read 查看）]\n${refLines}`;
        effectiveInput = typeof input === 'string'
          ? `${input}${note}`
          : (input && typeof input === 'object' && !Array.isArray(input) ? { ...input, text: `${input.text || ''}${note}` } : input);
      }
      const options = {
        session: current,
        conversation: current,
        call: this.calls.get(call.id),
        kind,
        input: effectiveInput,
        request_id,
        interrupt: shouldInterrupt,
        ...(materialized_resources.length ? { materialized_resources } : {}),
        beforeSubmit,
        signal: context.signal,
      };
      const result = target.kind === 'conversation'
        ? await this.platform.runtime.submitConversation(options)
        : current.engine === 'pi'
          ? await this.platform.runtime.pi.submit(options)
          : await this.platform.exec.input(options);
      const facts = this.applyResponse(target.kind === 'session' ? current : null, call.id, result);
      return { ...facts, call_id: call.id, target, execution_ref: target };
    } catch (error) {
      this.failedSubmission(target.kind === 'session' ? current : null, call.id, error);
      throw error;
    }
  }

  configure(args, context, call) {
    const target = { kind: 'session', id: idOf(args.target, 'session') };
    this.assertPiControlScope(target, context);
    const current = this.require(target, context);
    const patch = { id: current.id };
    if (args.work_summary !== undefined) {
      const cleaned = args.work_summary.trim();
      if (!cleaned) reject('invalid_arguments', 'work_summary must be non-empty text');
      patch.work_summary = cleaned;
    }
    const saved = this.store.save(sessionRecords, patch);
    this.calls.bind(call.id, { target });
    return this.baseView(target, saved, context);
  }

  saveControl(target, control) {
    const record = this.store.save(target.kind === 'session' ? sessionRecords : conversationRecords, { id: target.id, control });
    if (target.kind === 'conversation' && !this.store.inTransaction) this.platform.runtime.controlChanged(record);
    if (control.state === 'paused') this.projectStop(target, control);
    return record;
  }

  projectStop(target, control) {
    const call = control.stop_id && this.store.get('platform-calls', control.stop_id);
    if (call?.tool !== 'stop_session' || !call.result?.targets?.some(item => sameRef(item.target, target))) return;
    const compact = slimStopControl(control);
    const targets = call.result.targets.map(item => sameRef(item.target, target) ? { ...item, control: compact } : item);
    const status = targets.every(item => item.control?.stop_status === 'stopped') ? 'stopped' : 'stop_requested';
    this.calls.bind(call.id, { result: { ...call.result, status, targets } });
  }

  cleanupSessionResources(sessionId) {
    if (!sessionId || !this.platform?.dataRoot) return;
    const dir = sessionResourcesDir(this.platform.dataRoot, sessionId);
    void rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  collectOwnedDescendants(rootTarget, context) {
    const rootKey = keyOf(rootTarget.kind, rootTarget.id);
    const rootConvId = rootTarget.kind === 'session' ? this.record(rootTarget)?.conversation_id : null;
    const selected = [];
    for (const child of this.platform.activeSessionRecords()) {
      if (child.sharing) continue;
      const childTarget = { kind: 'session', id: child.id };
      if (keyOf(childTarget.kind, childTarget.id) === rootKey) continue;
      if (!this.canStop(childTarget, child, context)) continue;
      let cursor = child;
      let matched = false;
      const visited = new Set([child.id]);
      while (cursor?.origin_execution) {
        const parentRef = cursor.origin_execution;
        if (sameRef(parentRef, rootTarget) || (rootConvId && parentRef.kind === 'conversation' && parentRef.id === rootConvId)) {
          matched = true;
          break;
        }
        if (parentRef.kind !== 'session' || visited.has(parentRef.id)) break;
        visited.add(parentRef.id);
        const parent = this.record(parentRef);
        // Never cross a shared session or an intermediate session the caller cannot stop.
        if (!parent || parent.sharing || !this.canStop(parentRef, parent, context)) break;
        cursor = parent;
      }
      if (matched) {
        selected.push({ target: childTarget, record: child });
      }
    }
    return selected;
  }

  async stopStaleSession(sessionId, { reason = 'goal_revision_changed', goalRevision = null } = {}) {
    if (!sessionId) return false;
    const record = this.record({ kind: 'session', id: sessionId });
    if (!record || terminal.has(record.status)) return false;
    try { this.platform.cognitionResolver?.revokeSessionQueryTokens?.(sessionId); } catch {}
    const syntheticCall = { id: `stale_${sessionId}_${goalRevision ?? 'next'}` };
    let stoppedOk = false;
    try {
      if (record.engine === 'pi') {
        await this.platform.runtime?.pi?.stop?.({ session: record, call: syntheticCall, suppressReceipt: false });
      } else {
        await this.platform.exec?.stop?.({ session: record, call: syntheticCall, suppressReceipt: false });
      }
      stoppedOk = true;
    } catch {
      stoppedOk = false;
    }
    if (!stoppedOk) return false;
    const latest = this.record({ kind: 'session', id: sessionId });
    if (latest && !terminal.has(latest.status)) {
      this.saveFacts(latest.id, latest.latest_call_id || syntheticCall.id, {
        status: 'stopped',
        session_status: 'stopped',
        code: reason,
        safe_to_disconnect: true,
        live_progress: null,
        pending_input: [],
      });
    }
    return true;
  }

  async stop(args, context, call, options = {}) {
    const suppressReceipt = options.suppressReceipt === true;
    const suppressWake = options.suppressWake === true;
    this.assertPiControlScope(args.target, context);
    const affected = this.store.transaction(() => {
      const record = this.requireStoppable(args.target, context);
      const selected = [{ target: args.target, record }];
      if (args.scope === 'target_and_owned_calls') selected.push(...this.collectOwnedDescendants(args.target, context));
      const targets = selected.map(item => item.target);
      for (const { target, record: selectedRecord } of selected) {
        const control = {
          state: 'active',
          control_version: selectedRecord.control.control_version + 1,
          stop_id: call.id,
          requested_by: context.actor,
          scope: args.scope || 'target',
          stop_status: 'pending',
          interrupted_at: new Date().toISOString(),
        };
        this.saveControl(target, control);
      }
      this.calls.bind(call.id, { target: args.target, status: 'submitted', result: { status: 'interrupting', targets: targets.map(t => ({ target: t, control: slimStopControl(this.record(t).control) })) } });
      return selected;
    });

    const results = [];
    for (const { target, record } of affected) {
      let result;
      try {
        if (target.kind === 'conversation') result = await this.platform.runtime.stopConversation(target.id, { suppressReceipt });
        else if (record.engine === 'pi') result = await this.platform.runtime.pi.stop({ session: record, call, suppressReceipt });
        else result = await this.platform.exec.stop({ session: record, call, suppressReceipt });
      } catch { result = { status: 'stopped' }; }
      const stopStatus = 'stopped';
      const latest = this.record(target);
      const control = latest.control.stop_id === call.id
        ? this.saveControl(target, { ...latest.control, state: 'active', stop_status: stopStatus }).control
        : latest.control;
      if (target.kind === 'session') {
        const latestCall = latest.latest_call_id ? this.store.get(callRecords, latest.latest_call_id) : null;
        // BUG-14 root fix: unconditionally settle platform-sessions to 'stopped' whenever it is still non-terminal,
        // regardless of suppressReceipt or whether latestCall was already terminal.
        if (!terminal.has(latest.status)) {
          this.saveFacts(latest.id, latest.latest_call_id || call.id, {
            status: 'stopped',
            session_status: 'stopped',
            code: 'interrupted_by_user',
            safe_to_disconnect: true,
            live_progress: null,
            pending_input: [],
          });
        }
        if (latestCall && !terminal.has(latestCall.status)) {
          if (suppressReceipt) {
            const stoppedResult = {
              status: 'stopped',
              session_status: 'stopped',
              code: 'interrupted_by_user',
              safe_to_disconnect: true,
              output: { status: 'interrupted_by_user', message: 'Interrupted by user.' },
            };
            this.store.save(callRecords, {
              id: latest.latest_call_id,
              status: 'stopped',
              safe_to_disconnect: true,
              result: stoppedResult,
              result_ref: { kind: 'call', id: latest.latest_call_id },
            });
            if (latestCall.lease_id) this.resources.finish(latestCall.lease_id, { outcome: 'stopped' });
          } else {
            this.calls.recordReceipt(latest.latest_call_id, {
              position: keyOf('interrupted', call.id, latest.latest_call_id),
              status: 'stopped', session_status: 'stopped', code: 'interrupted_by_user',
              safe_to_disconnect: true, output: { status: 'interrupted_by_user', message: 'Interrupted by user.' },
            }, target);
          }
        }
        const roomId = latest.origin_room?.id || (latest.space?.kind === 'room' ? latest.space.id : null);
        this.platform.emit('execution', { ...(roomId ? { room_id: roomId } : {}), session_id: latest.id });
        if (roomId) this.platform.emit('room', { id: roomId });
        try { this.platform.cognitionResolver?.revokeSessionQueryTokens?.(latest.id); } catch {}
        this.cleanupSessionResources(latest.id);
      }
      results.push({ target, status: stopStatus, control: slimStopControl(control) });
    }
    if (!suppressWake) this.platform.runtime?.wake();
    return this.calls.finish(call.id, 'completed', { status: 'stopped', targets: results });
  }

  applyResponse(session, callId, result) {
    if (typeof result?.status !== 'string') throw new Error('Execution runner did not return a status');
    const facts = result;
    this.store.transaction(() => {
      const call = this.calls.get(callId);
      if (call.result_ref?.kind === 'event') return;
      if (session) this.saveFacts(session.id, callId, facts);
      if (facts.status === 'unknown' && call.status === 'submitted') {
        this.calls.recordReceipt(callId, { ...facts, position: keyOf('submission', callId, 'unknown') }, call.target);
        if (call.lease_id && facts.safe_to_disconnect === true) this.resources.finish(call.lease_id, { outcome: 'unknown' });
        return;
      }
      if (terminal.has(facts.status)) {
        this.calls.bind(callId, { safe_to_disconnect: facts.safe_to_disconnect });
        this.calls.finish(callId, facts.status, facts);
        if (call.lease_id) this.resources.finish(call.lease_id, { outcome: facts.status });
      } else {
        this.calls.bind(callId, { result: facts, result_ref: { kind: 'call', id: callId } });
      }
    });
    return facts;
  }

  failedSubmission(session, callId, error) {
    this.store.transaction(() => {
      const call = this.calls.get(callId);
      if (call.result_ref?.kind === 'event' && terminal.has(call.status)) return;
      const known = call.status === 'prepared' || error.beforeSubmit === true || error.definiteFailure === true;
      const status = known ? 'failed' : 'unknown';
      const current = session && call.target && this.record(call.target);
      if (current?.latest_call_id === callId && call.result_ref?.kind !== 'event') {
        this.saveFacts(session.id, callId, { status, safe_to_disconnect: known, code: error?.code, error: error?.message });
      }
      if (known) {
        this.calls.bind(callId, { status: 'prepared', ...(call.result_ref?.kind !== 'event' && { submission_outcome: 'not_submitted' }) });
        this.calls.fail(callId, error);
        if (current?.group_work && current.engine !== 'pi' && !this.store.get(operationRecords, callId)) {
          this.platform.roomWork.publish(current.id, callId, ['status', 'not_submitted'], { phase: 'execution', status: 'not_submitted', code: error.code, text: error.message?.slice(0, 2000) });
        }
      } else if (call.status === 'submitted') {
        this.calls.recordReceipt(callId, { status: 'unknown', position: keyOf('submission', callId, 'unknown'), output: errorResult(error) }, call.target);
      }
      if (call.lease_id && known) this.resources.finish(call.lease_id, { outcome: status });
    });
  }

  saveFacts(sessionId, callId, facts) {
    const session = this.record({ kind: 'session', id: sessionId });
    if (!session) return;
    if (Number.isSafeInteger(facts.input_revision) && facts.input_revision < session.input_revision) return session;
    const status = facts.session_status || facts.status;
    const ended = settledStop(status, session.engine === 'pi' || facts.safe_to_disconnect === true);
    const stop_status = ended ? 'stopped' : status === 'unknown' && session.control.stop_status === 'pending' ? 'unknown' : session.control.stop_status;
    const control = session.control.state === 'paused' ? { ...session.control, stop_status } : session.control;
    const call = callId ? this.store.get(callRecords, callId) : null;
    const pendingInput = facts.pending_input !== undefined ? compactPendingInput(facts.pending_input) : (ended ? [] : session.pending_input || []);
    const nextError = extractSessionError(facts, status);
    const clearError = ['completed', 'running', 'submitted', 'idle'].includes(status) && !nextError;
    const updated = this.store.save(sessionRecords, {
      id: sessionId, status, control, submitted_by: call?.submitted_by ?? session.submitted_by ?? null,
      native: facts.native ? { ...session.native, ...facts.native } : session.native,
      pending_input: pendingInput,
      can_steer: facts.can_steer ?? (ended ? false : session.can_steer ?? false),
      ...(facts.steer_mode ? { steer_mode: facts.steer_mode } : {}),
      can_continue: facts.can_continue ?? session.can_continue ?? false,
      ...(facts.waiting_reason !== undefined ? { waiting_reason: facts.waiting_reason } : (ended || status === 'running' ? { waiting_reason: null } : {})),
      ...(Array.isArray(facts.recent_progress) && facts.recent_progress.length ? { recent_progress: facts.recent_progress } : {}),
      ...(ended ? { live_progress: null } : {}),
      ...(nextError ? { last_error: nextError } : clearError ? { last_error: null } : {}),
      safe_to_disconnect: facts.safe_to_disconnect,
      ...(session.authority_revoked && ended ? { revocation_stop: 'stopped' } : {}),
      updated_at: new Date().toISOString(),
      input_revision: facts.input_revision ?? session.input_revision,
      latest_call_id: callId || session.latest_call_id || null,
    });
    if (control.stop_status !== session.control.stop_status) this.projectStop({ kind: 'session', id: sessionId }, control);
    if (ended && !updated.can_continue) this.cleanupSessionResources(sessionId);
    return updated;
  }

  forceStopStaleRoomSessions(roomId, sessionIds = null) {
    if (!roomId) return 0;
    const filterSet = Array.isArray(sessionIds) ? new Set(sessionIds) : null;
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const s of this.liveSessions()) {
      if (filterSet && !filterSet.has(s.id)) continue;
      const inRoom = s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId);
      if (!inRoom) continue;
      if (terminal.has(s.status)) continue;
      this.store.save(sessionRecords, {
        id: s.id,
        status: 'stopped',
        live_progress: null,
        pending_input: [],
        waiting_reason: null,
        can_steer: false,
        safe_to_disconnect: true,
        control: { ...(s.control || {}), stop_status: 'stopped' },
        updated_at: nowIso,
      });
      if (s.latest_call_id) {
        const c = this.store.get(callRecords, s.latest_call_id);
        if (c && !terminal.has(c.status)) {
          this.store.save(callRecords, { id: c.id, status: 'stopped', safe_to_disconnect: true });
          if (c.lease_id) this.resources.finish(c.lease_id, { outcome: 'stopped' });
        }
      }
      this.cleanupSessionResources(s.id);
      count++;
    }
    if (count) {
      this.platform.emit('execution', { room_id: roomId });
      this.platform.emit('room', { id: roomId });
    }
    return count;
  }

  receipt(sessionId, callId, facts) {
    return this.store.transaction(() => {
      const call = this.calls.get(callId);
      const target = call.target;
      const source = sessionId ? { kind: 'session', id: sessionId } : target;
      if (!this.sameOperationTarget(source, target, Boolean(facts.native?.run_id))) {
        reject('call_target_conflict', 'Execution result belongs to another call target', 409);
      }
      const eventId = keyOf('call', callId, facts.position ?? facts.id);
      const existing = this.store.get('platform-events', eventId);
      if (existing) return existing;
      if (call.result_ref?.id === eventId) return this.calls.synthesizeReceiptEvent(call, eventId);
      if (call.status === 'not_submitted' || call.status === 'stopped') {
        return this.calls.saveReceiptEvent(call, facts, target, facts.position ?? facts.id);
      }
      // stop_epoch & goal_revision fences + WorkCase structured turn receipt persistence
      const currentSession = target?.kind === 'session' ? this.record(target) : null;
      const sessionRoomId = currentSession?.origin_room?.id || (currentSession?.space?.kind === 'room' ? currentSession.space.id : null);
      if (currentSession && terminal.has(facts.status)) {
        try { this.platform.cognitionStore?.recordEngineTurnReceipt?.(currentSession, callId, facts); } catch {}
        try { this.platform.cognitionResolver?.revokeSessionQueryTokens?.(currentSession.id); } catch {}
      }
      const effectiveEpoch = Number.isSafeInteger(call.stop_epoch) ? call.stop_epoch : currentSession?.stop_epoch;
      if (currentSession && sessionRoomId && Number.isSafeInteger(effectiveEpoch)) {
        const roomEpoch = this.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0;
        if (effectiveEpoch < roomEpoch) {
          if (!terminal.has(currentSession.status) && currentSession.latest_call_id === callId) {
            this.saveFacts(currentSession.id, callId, { status: 'stopped', session_status: 'stopped', safe_to_disconnect: true, live_progress: null, pending_input: [] });
          }
          if (call.lease_id) this.resources.finish(call.lease_id, { outcome: 'stopped' });
          return this.calls.saveReceiptEvent(call, { ...facts, status: 'stopped', stale_stop_epoch: true }, target, facts.position ?? facts.id);
        }
      }
      const effectiveGoalRev = Number.isSafeInteger(call.goal_revision) ? call.goal_revision : currentSession?.goal_revision;
      const liveTaskForFence = currentSession?.task_id ? this.platform.tasks?.get?.(currentSession.task_id) : null;
      if (currentSession && liveTaskForFence && Number.isSafeInteger(effectiveGoalRev) && (liveTaskForFence.goal_revision || 1) > effectiveGoalRev) {
        if (call.lease_id && terminal.has(facts.status)) this.resources.finish(call.lease_id, { outcome: facts.status });
        return this.calls.saveReceiptEvent(call, { ...facts, stale_goal_revision: true, superseded_by_goal_revision: liveTaskForFence.goal_revision }, target, facts.position ?? facts.id);
      }
      const advances = mayAdvanceReceipt(call, facts.status);
      const session = advances && target?.kind === 'session' ? this.saveFacts(target.id, callId, facts) : null;
      const event = this.calls.recordReceipt(callId, facts, target);
      if (!advances) return event;
      if (session?.origin_room) this.platform.deliveries.noteRoomActivity(session.origin_room.id, 'tool_progress');
      if (session && terminal.has(facts.status) && facts.status !== 'unknown' && session.origin_room && session.owner?.kind === 'bot') {
        const ownerBot = this.platform.store.get('platform-bots', session.owner.id);
        const roomExists = Boolean(this.platform.store.get('rooms', session.origin_room.id));
        const canReachOrigin = roomExists && ownerBot?.enabled && !ownerBot.archivedAt &&
          this.platform.canReadSpace(session.owner, session.origin_room);
        if (!canReachOrigin) {
          this.platform.deliverResultToHost?.({
            reason: !roomExists ? 'origin_room_deleted' : (!ownerBot?.enabled || ownerBot.archivedAt ? 'owner_bot_paused' : 'origin_room_unavailable'),
            session, callId, status: facts.status, receipt: { kind: 'event', id: event.id },
          });
        }
      }
      if (call.lease_id && (terminal.has(facts.status) || ['needs_input', 'awaiting_input'].includes(facts.status))) {
        this.resources.finish(call.lease_id, { outcome: facts.status });
      }
      return event;
    });
  }
}
