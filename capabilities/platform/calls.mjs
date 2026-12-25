import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelError } from '../../bot/src/agent/connections.mjs';
import { redactData } from '../shared/redaction.mjs';
import { readArchivedRecord } from '../shared/cold-archive.mjs';
import { keyOf, reject, sameIdentity } from './contract.mjs';

export const callRecords = 'platform-calls';
export const waitRecords = 'platform-waits';
const settledOutcomes = new Set(['completed', 'failed', 'stopped', 'unsupported', 'cancelled', 'not_submitted']);
export const receiptOutcomes = new Set([...settledOutcomes, 'unknown']);

export function mayAdvanceReceipt(call, status) {
  return !settledOutcomes.has(call.status) || settledOutcomes.has(status);
}

export function isWaitOrigin(wait, origin) {
  return Boolean(wait && origin && wait.conversation_id === origin.conversation_id && wait.run_id === origin.run_id);
}

function sanitizeDetails(value) {
  if (value === null || value === undefined) return value;
  return redactData(value);
}

function slimControl(control) {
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

function slimOrigin(origin) {
  if (!origin || typeof origin !== 'object') return null;
  return {
    ...(origin.bot_id ? { bot_id: origin.bot_id } : {}),
    ...(origin.conversation_id ? { conversation_id: origin.conversation_id } : {}),
    ...(origin.run_id ? { run_id: origin.run_id } : {}),
    ...(origin.control_version !== undefined ? { control_version: origin.control_version } : {}),
    ...(origin.session_id ? { session_id: origin.session_id } : {}),
  };
}

function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function spillReceiptText(spillDir, callId, suffix, body) {
  if (!spillDir || typeof body !== 'string') return null;
  try {
    mkdirSync(spillDir, { recursive: true });
    const safeId = String(callId || 'call').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'call';
    const target = join(spillDir, `receipt-${safeId}-${suffix}-${randomUUID().slice(0, 8)}.txt`);
    writeFileSync(target, body, 'utf8');
    return target;
  } catch {
    return null;
  }
}

export function slimReceiptOutput(output, maxChars = 24_000, { spillDir = null, callId = null } = {}) {
  if (output === null || output === undefined) return output;
  if (typeof output === 'string') {
    if (output.length <= maxChars) return output;
    const filePath = spillReceiptText(spillDir, callId, 'text', output);
    if (!filePath) return output;
    const totalLines = countLines(output);
    return {
      output_file: filePath,
      total_chars: output.length,
      total_lines: totalLines,
      note: `完整输出共 ${output.length} 字符 / ${totalLines} 行，已无损落盘至 ${filePath}；请使用 read 或 exec 读取全文。`,
    };
  }
  if (typeof output !== 'object' || Array.isArray(output)) return output;
  const next = { ...output };
  if (typeof next.text === 'string' && next.text.length > maxChars) {
    const filePath = spillReceiptText(spillDir, callId, 'text', next.text);
    if (filePath) {
      const totalChars = next.text.length;
      const totalLines = countLines(next.text);
      delete next.text;
      next.output_file = filePath;
      next.total_chars = totalChars;
      next.total_lines = totalLines;
      next.note = next.note || `完整输出共 ${totalChars} 字符 / ${totalLines} 行，已无损落盘至 ${filePath}；请使用 read 或 exec 读取全文。`;
    }
  }
  if (typeof next.stdout === 'string' && next.stdout.length > maxChars) {
    const filePath = spillReceiptText(spillDir, callId, 'stdout', next.stdout);
    if (filePath) {
      next.stdout_file = filePath;
      next.stdout_total_chars = next.stdout.length;
      next.stdout_total_lines = countLines(next.stdout);
      delete next.stdout;
    }
  }
  if (typeof next.stderr === 'string' && next.stderr.length > maxChars) {
    const filePath = spillReceiptText(spillDir, callId, 'stderr', next.stderr);
    if (filePath) {
      next.stderr_file = filePath;
      next.stderr_total_chars = next.stderr.length;
      next.stderr_total_lines = countLines(next.stderr);
      delete next.stderr;
    }
  }
  return next;
}

export function archiveCallResult(tool, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (tool === 'update_task') {
    if (result.staged === true) {
      return {
        staged: true,
        room_id: result.room_id,
        proposal_id: result.proposal_id,
        ...(result.task_id ? { task_id: result.task_id } : {}),
        ...(typeof result.message === 'string' ? { message: result.message.slice(0, 400) } : {}),
      };
    }
    if (result.cleared === true || result.cancelled === true) {
      return {
        room_id: result.room_id,
        ...(result.cleared ? { cleared: true } : { cancelled: true }),
        ...(result.task_id ? { task_id: result.task_id } : {}),
        ...(result.cleared_count !== undefined ? { cleared_count: result.cleared_count } : {}),
      };
    }
    if (result.kind === 'task' || result.id) {
      return {
        kind: 'task',
        id: result.id,
        ...(result.room_id ? { room_id: result.room_id } : {}),
        ...(result.title ? { title: String(result.title).slice(0, 160) } : {}),
        status: result.status,
        ...(result.revision !== undefined ? { revision: result.revision } : {}),
        ...(result.progress ? { progress: result.progress } : {}),
        ...(result.owner_bot_id ? { owner_bot_id: result.owner_bot_id } : {}),
        ...(Array.isArray(result.steps) ? { step_count: result.steps.length } : {}),
      };
    }
  }
  if (tool === 'send') {
    if (result.message?.id) {
      return {
        sent: true,
        message: {
          id: result.message.id,
          roomId: result.message.roomId,
          sequence: result.message.sequence,
          senderId: result.message.senderId,
          ...(result.message.taskId ? { taskId: result.message.taskId } : {}),
        },
        ...(result.prompt_id ? { prompt_id: result.prompt_id } : {}),
      };
    }
    if (result.sent === false) {
      return {
        sent: false,
        status: result.status,
        ...(result.expected_sequence !== undefined ? { expected_sequence: result.expected_sequence } : {}),
        ...(result.latest_sequence !== undefined ? { latest_sequence: result.latest_sequence } : {}),
      };
    }
  }
  if (tool === 'stop_session' && Array.isArray(result.targets)) {
    return {
      status: result.status,
      targets: result.targets.map(item => ({
        target: item.target,
        ...(item.status ? { status: item.status } : {}),
        ...(item.control ? { control: slimControl(item.control) } : {}),
      })),
    };
  }
  const slimmed = { ...result };
  if (slimmed.output !== undefined) slimmed.output = slimReceiptOutput(slimmed.output);
  if (typeof slimmed.error === 'string' && slimmed.error.length > 2048) slimmed.error = slimmed.error.slice(0, 2048);
  const serialized = JSON.stringify(slimmed);
  if (serialized.length <= 24_576) return slimmed;
  return {
    ...(slimmed.kind ? { kind: slimmed.kind } : {}),
    ...(slimmed.id ? { id: slimmed.id } : {}),
    ...(slimmed.status ? { status: slimmed.status } : {}),
    ...(slimmed.target ? { target: slimmed.target } : {}),
    ...(slimmed.execution_ref ? { execution_ref: slimmed.execution_ref } : {}),
    ...(slimmed.ref ? { ref: slimmed.ref } : {}),
    ...(slimmed.error ? { error: String(slimmed.error).slice(0, 2048) } : {}),
    ...(slimmed.code ? { code: slimmed.code } : {}),
    archived_summary: serialized.slice(0, 4096),
    archived_truncated: true,
    archived_chars: serialized.length,
  };
}

export function errorResult(error) {
  const message = modelError(error?.message || error || 'The operation failed in the host');
  if (error?.status && error?.code) return { code: error.code, error: message, status: error.status, details: sanitizeDetails(error.details) };
  if (error?.status && error.status < 500) return { code: error.code || 'request_rejected', error: message, status: error.status };
  return { code: error?.code || error?.name || 'operation_failed', error: message, status: error?.status || 500 };
}

export class Calls {
  constructor({ store, dataRoot = null, deliver, canReadTarget, spaceFor, sessionMeta, inSharedRoom, canReadRoomHistory = null, canReadSession = null, resolveTargetOwner, resolveMessage, onSilentSettle }) {
    Object.assign(this, { store, dataRoot, deliver, canReadTarget, spaceFor, sessionMeta, inSharedRoom, canReadRoomHistory, canReadSession, resolveTargetOwner, resolveMessage, onSilentSettle });
    this.spillDir = dataRoot ? join(dataRoot, 'capabilities', 'tool-spills') : null;
    this._settledWaitWrites = 0;
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_unfinished_calls ON records(json_extract(data,'$.origin.conversation_id'),created_at)
      WHERE kind='platform-calls' AND json_extract(data,'$.status') IN ('prepared','submitted','unknown');
      CREATE INDEX IF NOT EXISTS platform_active_waits ON records(created_at)
      WHERE kind='platform-waits' AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received');
      CREATE INDEX IF NOT EXISTS platform_waits_linked_run ON records(json_extract(data,'$.run_id'))
      WHERE kind='platform-waits' AND json_extract(data,'$.input_call_id') IS NOT NULL;
      CREATE TABLE IF NOT EXISTS recent_settled_waits(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        call_id TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recent_settled_waits_call ON recent_settled_waits(call_id)`);
    this.linkedWaits = store.db.prepare(`SELECT data FROM records INDEXED BY platform_waits_linked_run WHERE kind='platform-waits'
      AND json_extract(data,'$.run_id')=? AND json_extract(data,'$.input_call_id') IS NOT NULL`);
    this.activeWaits = store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
      AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`);
    this.unfinishedCalls = store.db.prepare(`SELECT id,json_extract(data,'$.status') AS status,json_extract(data,'$.target') AS target
      FROM records WHERE kind='platform-calls' AND json_extract(data,'$.origin.conversation_id')=?
        AND json_extract(data,'$.status') IN ('prepared','submitted','unknown')
        AND json_extract(data,'$.submitted_by.kind')=? AND json_extract(data,'$.submitted_by.id')=?
      ORDER BY created_at,rowid`);
    this.upsertSettledWaitStmt = store.db.prepare(`INSERT INTO recent_settled_waits(id, call_id, data) VALUES(?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET call_id=excluded.call_id, data=excluded.data`);
    this.selectSettledWaitsStmt = store.db.prepare(`SELECT data FROM recent_settled_waits WHERE call_id=? ORDER BY seq`);
    this.trimSettledWaitsStmt = store.db.prepare(`DELETE FROM recent_settled_waits
      WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - 500 FROM recent_settled_waits)`);
  }

  activeWaitGraph() {
    const edges = new Map();
    const link = (from, to) => {
      if (!from || !to || from === to) return;
      if (!edges.has(from)) edges.set(from, new Set());
      edges.get(from).add(to);
    };
    for (const row of this.activeWaits.all()) {
      const wait = JSON.parse(row.data);
      if (!wait.target) continue;
      const fromExec = wait.session_id ? keyOf('session', wait.session_id) : keyOf('conversation', wait.conversation_id);
      const fromBot = wait.bot_id ? keyOf('bot', wait.bot_id) : null;
      const toExec = keyOf(wait.target.kind, wait.target.id);
      const targetOwner = this.resolveTargetOwner?.(wait.target);
      const toBot = targetOwner ? keyOf('bot', targetOwner) : null;
      link(fromExec, toExec);
      if (toBot && toBot !== fromBot) link(fromExec, toBot);
      if (fromBot && toBot && fromBot !== toBot) link(fromBot, toBot);
    }
    return edges;
  }

  assertNoWaitCycle(origin, target, callId) {
    if (!origin || !target) return;
    const fromExec = origin.session_id ? keyOf('session', origin.session_id) : keyOf('conversation', origin.conversation_id);
    const fromBot = origin.bot_id ? keyOf('bot', origin.bot_id) : null;
    const toExec = keyOf(target.kind, target.id);
    const targetOwner = this.resolveTargetOwner?.(target);
    const toBot = targetOwner ? keyOf('bot', targetOwner) : null;
    if (fromExec === toExec) {
      reject('wait_cycle_detected', 'An execution cannot wait on itself', 409, { from: fromExec, to: toExec, call_id: callId });
    }
    const graph = this.activeWaitGraph();
    const starts = [toExec, ...(toBot && toBot !== fromBot ? [toBot] : [])];
    const goals = new Set([fromExec, ...(fromBot && toBot && fromBot !== toBot ? [fromBot] : [])]);
    const visited = new Set();
    const stack = [...starts];
    while (stack.length) {
      const node = stack.pop();
      if (goals.has(node)) {
        reject('wait_cycle_detected', 'Mutual wait cycle detected; return missing information to the caller instead of waiting back', 409, {
          from: fromExec,
          to: toExec,
          cycle_node: node,
          call_id: callId,
        });
      }
      if (visited.has(node)) continue;
      visited.add(node);
      for (const next of graph.get(node) || []) stack.push(next);
    }
  }

  clientCall(actor, clientId) {
    const id = this.store.get('platform-client-calls', keyOf(actor.kind, actor.id, clientId))?.call_id;
    return id && this.store.get(callRecords, id);
  }

  begin(name, context) {
    return this.store.transaction(() => {
      const prior = context.clientId ? this.clientCall(context.actor, context.clientId)
        : context.call_id && this.store.get(callRecords, context.call_id);
      if (prior) {
        if (!sameIdentity(prior.submitted_by, context.actor) || prior.tool !== name ||
          prior.origin?.conversation_id !== context.origin?.conversation_id || prior.origin?.run_id !== context.origin?.run_id) {
          reject('call_conflict', 'This request identity belongs to another invocation', 409);
        }
        const retryableClientFailure = Boolean(
          context.clientId && !context.call_id && !prior.external && (
            prior.status === 'not_submitted' ||
            (prior.status === 'failed' && (!prior.result?.status || prior.result.status >= 500))
          ),
        );
        if (!retryableClientFailure) return { record: prior, existing: true };
      }
      const id = context.call_id || randomUUID();
      const sourceEvents = Array.isArray(context.origin?.event_ids) ? context.origin.event_ids.slice(-8) : [];
      const record = this.store.save(callRecords, { id, tool: name, submitted_by: context.actor, execution_actor: context.actor,
        initiating_principal: context.submitted_by || context.actor,
        origin_bot: context.actor.kind === 'bot' ? context.actor.id : null, origin: slimOrigin(context.origin),
        source_event_ids: sourceEvents, target: null, controls: context.controls || [],
        client_id: context.clientId || null, charge_account: 'host', status: 'prepared', result_ref: null, return_refs: [],
        created_at: new Date().toISOString() });
      if (context.clientId) this.store.save('platform-client-calls', { id: keyOf(context.actor.kind, context.actor.id, context.clientId), call_id: id });
      if (context.origin?.conversation_id) this.addWait(id, { bot_id: context.actor.id, ...context.origin });
      return { record: this.get(id), existing: false };
    });
  }

  get(id) {
    const record = this.store.get(callRecords, id);
    if (!record) reject('call_not_found', 'Call not found', 404);
    return record;
  }

  addWait(id, origin) {
    return this.store.transaction(() => {
      const call = this.get(id);
      const waitId = origin.wait_ref || keyOf(id, origin.bot_id, origin.conversation_id, origin.run_id);
      const saved = this.store.get(waitRecords, waitId);
      if (saved) return saved;
      if (call.target) this.assertNoWaitCycle(origin, call.target, id);
      const nowIso = new Date().toISOString();
      const wait = this.store.save(waitRecords, { id: waitId, call_id: id, bot_id: origin.bot_id,
        conversation_id: origin.conversation_id, run_id: origin.run_id, control_version: origin.control_version,
        session_id: origin.session_id || null,
        ...(origin.input_call_id ? { input_call_id: origin.input_call_id, initiating_principal: origin.initiating_principal } : {}),
        target: call.target, status: 'waiting', result_position: null, created_at: nowIso, updated_at: nowIso });
      const sharedWith = origin.bot_id && call.submitted_by?.id !== origin.bot_id
        ? [...new Set([...(call.shared_with || []), origin.bot_id])]
        : call.shared_with;
      this.store.save(callRecords, { id, return_refs: [...call.return_refs, wait.id], ...(sharedWith ? { shared_with: sharedWith } : {}) });
      if (origin.input_call_id && receiptOutcomes.has(call.status)) {
        const event = (call.result_ref?.kind === 'event' ? this.store.get('platform-events', call.result_ref.id) : null)
          || this.inlineEvent(call);
        if (event?.call_id === id && receiptOutcomes.has(event.status)) this.deliverWaits(event, [wait], false);
      }
      return this.store.get(waitRecords, wait.id);
    });
  }

  returnWaits(origin, actor) {
    return this.linkedWaits.all(origin.run_id).map(row => JSON.parse(row.data))
      .filter(wait => wait.bot_id === actor.id && isWaitOrigin(wait, origin));
  }

  reserveExternal(id) {
    return this.store.save(callRecords, { id, external: true, status: 'submitted' });
  }

  bind(id, binding) {
    const prior = this.store.get(callRecords, id);
    if (binding.target && prior?.return_refs?.length) {
      for (const waitId of prior.return_refs) {
        const wait = this.store.get(waitRecords, waitId);
        if (wait && ['waiting', 'pending_delivery', 'received'].includes(wait.status)) {
          this.assertNoWaitCycle(wait, binding.target, id);
        }
      }
    }
    const call = this.store.save(callRecords, { id, ...binding });
    if (binding.target) {
      const nowIso = new Date().toISOString();
      for (const waitId of call.return_refs) this.store.save(waitRecords, { id: waitId, target: binding.target, updated_at: nowIso });
    }
    return call;
  }

  recordSettledWait(wait, status, resultPosition = null, availability = undefined) {
    if (!wait?.call_id || !wait?.id) return;
    const summary = {
      id: wait.id,
      call_id: wait.call_id,
      bot_id: wait.bot_id,
      conversation_id: wait.conversation_id,
      run_id: wait.run_id,
      session_id: wait.session_id || null,
      target: wait.target || null,
      status,
      ...(resultPosition ? { result_position: resultPosition } : {}),
      ...(availability !== undefined ? { availability } : {}),
    };
    this.upsertSettledWaitStmt.run(wait.id, wait.call_id, JSON.stringify(summary));
    this._settledWaitWrites++;
    if (this._settledWaitWrites % 64 === 0) this.trimSettledWaitsStmt.run();
  }

  finish(id, status, result) {
    return this.store.transaction(() => {
      const prior = this.get(id);
      const archived = archiveCallResult(prior.tool, result);
      const linked = [];
      for (const waitId of prior.return_refs) {
        const wait = this.store.get(waitRecords, waitId);
        if (wait?.input_call_id) linked.push(wait);
        else {
          if (wait) this.recordSettledWait({ ...wait, target: prior.target }, 'inline', 'inline');
          this.store.remove(waitRecords, waitId);
        }
      }
      const call = this.store.save(callRecords, {
        id,
        status,
        result: archived,
        result_ref: { kind: 'call', id },
        return_refs: linked.map(w => w.id),
      });
      if (linked.length) this.deliverWaits(this.inlineEvent(call), linked, false);
      return result;
    });
  }

  settleSilently(id, status, result) {
    const botIds = new Set();
    const saved = this.store.transaction(() => {
      const prior = this.store.get(callRecords, id);
      if (!prior) return null;
      const archived = archiveCallResult(prior.tool, result);
      for (const waitId of prior.return_refs || []) {
        const wait = this.store.get(waitRecords, waitId);
        if (wait) {
          if (wait.bot_id) botIds.add(wait.bot_id);
          this.recordSettledWait({ ...wait, target: prior.target }, 'cancelled');
        }
        this.store.remove(waitRecords, waitId);
      }
      return this.store.save(callRecords, {
        id,
        status,
        safe_to_disconnect: true,
        result: archived,
        result_ref: { kind: 'call', id },
        return_refs: [],
      });
    });
    if (botIds.size) {
      try { this.onSilentSettle?.([...botIds]); } catch {}
    }
    return saved;
  }

  inlineEvent(call) {
    const position = 'inline';
    return this.store.get('platform-events', keyOf('call', call.id, position)) ??
      this.saveReceiptEvent(call, { ...call.result, status: call.status }, call.target, position);
  }

  saveReceiptEvent(call, receipt, target, position) {
    const output = slimReceiptOutput(receipt.output, 24_000, { spillDir: this.spillDir, callId: call.id });
    const errorText = receipt.error;
    const result = { kind: 'call', id: call.id, status: receipt.status, target, output,
      native: receipt.native, safe_to_disconnect: receipt.safe_to_disconnect,
      ...(receipt.input_status ? { input_status: receipt.input_status } : {}),
      ...(receipt.session_status ? { session_status: receipt.session_status } : {}),
      ...(receipt.partial_snapshot ? { partial_snapshot: receipt.partial_snapshot } : {}),
      ...(Number.isInteger(receipt.exit_code) ? { exit_code: receipt.exit_code } : {}),
      ...(receipt.exit_signal ? { exit_signal: receipt.exit_signal } : {}),
      ...(receipt.code ? { code: receipt.code } : {}),
      ...(Number.isFinite(receipt.retry_after_ms) ? { retry_after_ms: receipt.retry_after_ms } : {}),
      ...(receipt.steer_note ? { steer_note: receipt.steer_note } : {}),
      ...(receipt.goal_revision_changed ? { goal_revision_changed: receipt.goal_revision_changed } : {}),
      ...(receipt.delivery_version ? { delivery_version: receipt.delivery_version } : {}),
      ...(receipt.room_parallel_delta ? { room_parallel_delta: receipt.room_parallel_delta } : {}),
      ...(errorText ? { error: errorText } : {}) };
    const meta = this.sessionMeta?.(target) || null;
    return this.store.save('platform-events', { id: keyOf('call', call.id, position), kind: 'event', type: 'call.receipt',
      author: { kind: 'platform', id: 'platform' }, call_id: call.id, target, space: this.spaceFor(target),
      ...(meta?.origin_room ? { origin_room: meta.origin_room } : {}),
      ...(meta?.origin_message_id ? { origin_message_id: meta.origin_message_id } : {}),
      ...(meta?.owner_conversation_id ? { owner_conversation_id: meta.owner_conversation_id } : {}),
      result_position: position, status: receipt.status, result, time: new Date().toISOString() });
  }

  deliverWaits(event, waits, matchWakeups = true) {
    const pending = waits.map(wait => this.store.save(waitRecords, { id: wait.id, status: 'pending_delivery',
      availability: null, latest_event_id: event.id }));
    this.deliver(event, pending, matchWakeups);
  }

  fail(id, error) {
    return this.store.transaction(() => {
      const call = this.get(id);
      if (call.status !== 'prepared') return call;
      return this.finish(id, 'failed', errorResult(error));
    });
  }

  synthesizeReceiptEvent(call, eventId) {
    let position = call.result?.position || 'terminal';
    try {
      const parsed = JSON.parse(eventId);
      if (Array.isArray(parsed) && parsed[0] === 'call' && parsed[1] === call.id && parsed.length >= 3) {
        position = parsed[2];
      }
    } catch {}
    const meta = this.sessionMeta?.(call.target) || null;
    return {
      id: eventId,
      kind: 'event',
      type: 'call.receipt',
      author: { kind: 'platform', id: 'platform' },
      call_id: call.id,
      target: call.target,
      space: this.spaceFor(call.target),
      ...(meta?.origin_room ? { origin_room: meta.origin_room } : {}),
      ...(meta?.origin_message_id ? { origin_message_id: meta.origin_message_id } : {}),
      ...(meta?.owner_conversation_id ? { owner_conversation_id: meta.owner_conversation_id } : {}),
      result_position: position,
      status: call.status,
      result: call.result ?? { kind: 'call', id: call.id, status: call.status, target: call.target },
      time: call.receipt_time || call.created_at || new Date().toISOString(),
    };
  }

  resolveReceiptEvent(eventId) {
    if (typeof eventId !== 'string' || !eventId.startsWith('["call",')) return null;
    try {
      const parsed = JSON.parse(eventId);
      if (!Array.isArray(parsed) || parsed[0] !== 'call' || typeof parsed[1] !== 'string') return null;
      const call = this.store.get(callRecords, parsed[1]);
      if (!call) return null;
      return this.synthesizeReceiptEvent(call, eventId);
    } catch { return null; }
  }

  replay(call, context) {
    if (call.status === 'failed' && !call.external && call.result?.error) {
      const hydratedFail = (call.archived_payload && this.canRead(context.actor, call, context))
        ? (readArchivedRecord(this.store.path, callRecords, call.id) || call)
        : call;
      const { code, error, status, details } = hydratedFail.result || call.result;
      reject(code, error, status, details);
    }
    if (call.target && !this.canReadTarget(context.actor, call.target, context, call)) {
      return { status: call.status, result_access: 'revoked', ref: { kind: 'call', id: call.id } };
    }
    const hydrated = call.archived_payload
      ? (readArchivedRecord(this.store.path, callRecords, call.id) || call)
      : call;
    if (hydrated.tool === 'send' && hydrated.result?.message?.id) {
      const fullMessage = this.resolveMessage?.(hydrated.result.message.id);
      if (fullMessage) return { ...hydrated.result, message: fullMessage };
    }
    return hydrated.result ?? { status: hydrated.status, ref: { kind: 'call', id: hydrated.id } };
  }

  recordReceipt(id, receipt, target, matchWakeups = true) {
    return this.store.transaction(() => {
      const call = this.get(id);
      const position = receipt.position ?? receipt.id;
      if (position === undefined || position === null || position === '') throw new Error('Adapter receipt requires a durable result position');
      const eventId = keyOf('call', call.id, position);
      const existing = this.store.get('platform-events', eventId);
      if (existing) return existing;
      if (call.result_ref?.id === eventId) return this.synthesizeReceiptEvent(call, eventId);
      const event = this.saveReceiptEvent(call, receipt, target || call.target, position);
      const terminal = receiptOutcomes.has(receipt.status);
      const canAdvance = mayAdvanceReceipt(call, receipt.status);
      if (canAdvance) this.store.save(callRecords, { id, status: terminal ? receipt.status : 'submitted', safe_to_disconnect: receipt.safe_to_disconnect,
        result: { ...event.result, output: slimReceiptOutput(event.result?.output, 24_000, { spillDir: this.spillDir, callId: call.id }), event: { kind: 'event', id: event.id } }, result_ref: { kind: 'event', id: event.id },
        receipt_time: event.time });
      const waits = canAdvance ? call.return_refs.map(waitId => this.store.get(waitRecords, waitId)).filter(wait => wait &&
        (wait.status !== 'inline' || call.status === 'unknown' || terminal && event.target?.kind === 'session')) : [];
      this.deliverWaits(event, waits, matchWakeups);
      return event;
    });
  }

  canRead(actor, call, context = {}) {
    if (!actor || !call) return false;
    if (actor.kind === 'user' || sameIdentity(actor, call.submitted_by)) return true;
    if (call.result_access === 'revoked') return false;
    if (call.shared_with?.includes(actor.id)) return true;
    if (call.shared_rooms?.length && this.inSharedRoom?.(actor, call.shared_rooms)) return true;
    const waits = (call.return_refs || []).map(id => this.store.get(waitRecords, id)).filter(wait =>
      wait?.bot_id === actor.id && (!wait.input_call_id || isWaitOrigin(wait, context.origin)));
    if (waits.length > 0) return true;
    // Fixed business-view readability for non-private room work & session calls across same-user rooms.
    if (call.target?.kind === 'session' && this.canReadSession) {
      return Boolean(this.canReadSession(actor, call.target, { ...context, actor }));
    }
    if (call.target?.kind === 'room' && this.canReadRoomHistory && ['send', 'save_file'].includes(call.tool)) {
      return Boolean(this.canReadRoomHistory(actor, call.target));
    }
    return false;
  }

  view(call, context) {
    if (!this.canRead(context.actor, call, context)) reject('call_not_found', 'Call not found', 404);
    const hydrated = call.archived_payload
      ? (readArchivedRecord(this.store.path, callRecords, call.id) || call)
      : call;
    const { id, tool, submitted_by, initiating_principal, execution_actor, origin, source_event_ids, status, controls, target, result_ref, client_id,
      repair_request_ids } = hydrated;
    const own = context.actor.kind === 'user' || sameIdentity(context.actor, submitted_by);
    const targetReadable = !target || this.canReadTarget(context.actor, target, context, hydrated);
    const shared = hydrated.shared_with?.includes(context.actor.id) ||
      Boolean(hydrated.shared_rooms?.length && this.inSharedRoom?.(context.actor, hydrated.shared_rooms));
    const waitMap = new Map();
    if (own || context.actor.kind === 'user') {
      for (const row of this.selectSettledWaitsStmt.all(id)) {
        const settledWait = JSON.parse(row.data);
        waitMap.set(settledWait.id, settledWait);
      }
      for (const key of hydrated.return_refs || []) {
        const liveWait = this.store.get(waitRecords, key);
        if (liveWait) waitMap.set(key, liveWait);
      }
    }
    const wait_refs = [...waitMap.values()].filter(wait => wait &&
      (context.actor.kind === 'user' || wait.bot_id === context.actor.id) && (!context.session || wait.session_id === context.session.id));
    const summaryResult = !hydrated.result ? hydrated.result : {
      status: hydrated.status,
      ...(hydrated.result.summary ? { summary: hydrated.result.summary } : {}),
      output: hydrated.result.output,
      ...(Array.isArray(hydrated.result.artifacts) ? { artifacts: hydrated.result.artifacts } : {}),
      event: hydrated.result.event,
      error: hydrated.result.error,
    };
    const meta = target?.kind === 'session' ? this.sessionMeta?.(target) : null;
    const originRoomId = meta?.origin_room?.id || (target?.kind === 'room' ? target.id : null);
    const originRoomRec = originRoomId && this.canReadRoomHistory?.(context.actor, { kind: 'room', id: originRoomId })
      ? this.store.get('rooms', originRoomId)
      : null;
    const isRevoked = hydrated.result_access === 'revoked';
    return { kind: 'call', id, tool, submitted_by, initiating_principal, execution_actor,
      ...(own ? { origin, source_event_ids, client_id, controls, repair_request_ids } : { access_tier: 'view', use: 'reference' }),
      ...(originRoomRec ? { origin_room: { room_id: originRoomRec.id, room_name: originRoomRec.name || '', archived: Boolean(originRoomRec.archivedAt) } } : {}),
      status, target: targetReadable ? target : undefined, wait_refs, result_ref: (!isRevoked && targetReadable) ? result_ref : null,
      result: isRevoked ? undefined : (targetReadable ? (own ? hydrated.result : summaryResult) : (shared ? summaryResult : undefined)),
      result_access: isRevoked ? 'revoked' : (targetReadable || shared ? 'available' : 'revoked') };
  }

  unfinishedFor(conversationId, actor) {
    return this.unfinishedCalls.all(conversationId, actor.kind, actor.id)
      .map(row => ({ kind: 'call', id: row.id, status: row.status, target: row.target && JSON.parse(row.target) }));
  }
}
