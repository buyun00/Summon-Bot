import { now, recordKey, runtimeFailure, runtimeRecords as R, terminalCallStates, sessionRef, cleanError, executionRef as conversationRef } from '../storage/runtime-records.mjs';
import { bindModel } from '../agent/model.mjs';

const actorFor = call => call.submitted_by || { kind: 'user', id: 'user' };

export class SessionInputs {
  recoveringInputs = new Map();
  missingRecoveryInboxes = new Set();

  constructor({ platform, model, gate, jobs, directory, controls, inspection, factory = null, wake, emit, clean }) {
    this.platform = platform;
    this.model = model;
    this.gate = gate;
    this.jobs = jobs;
    this.directory = directory;
    this.controls = controls;
    this.inspection = inspection;
    this.factory = factory;
    this.wake = wake;
    this.emit = emit;
    this.clean = clean;
  }

  inputWriterFinished(pid) {
    // The managed service acquires this lock before opening the database and
    // releases it only after the previous Gateway's writes have drained.
    if (this.ownsGateway) return true;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff || pid === process.pid) return false;
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  }

  recoverInputs() {
    for (const [id, submission] of this.recoveringInputs) {
      let outcome = 'unknown', facts;
      try {
        const inbox = this.directory.inboxes.get(submission.bot_id);
        const eventId = recordKey('pi.input', id);
        const input = inbox?.store.getRecord(R.input, id);
        const event = inbox?.event(eventId);
        const route = inbox?.store.getRecord(R.route, recordKey(eventId, 'observation'));
        if (input && input.event_id === eventId && event?.call_id === id && event.type === 'pi.input' &&
            route?.run_id === input.run_id && input.conversation_id === submission.conversation_id &&
            inbox.run(input.run_id)?.conversation_id === input.conversation_id) {
          outcome = 'submitted';
          facts = { input_revision: input.input_revision, native: { conversation_id: input.conversation_id, run_id: input.run_id } };
        } else if (!input && !event && !route && (inbox ? this.inputWriterFinished(submission.writer_pid)
          : this.missingRecoveryInboxes.has(submission.bot_id) && submission.writer_finished)) outcome = 'not_submitted';
      } catch {
        // An unreadable record is inconclusive and stays eligible for reconciliation.
      }
      try {
        if (this.platform.executions.reconcilePiSubmission(submission, outcome, facts)) this.recoveringInputs.delete(id);
      } catch (error) {
        this.emit('engine.receipt_pending', { call_id: id, ...this.clean.error(cleanError(error)) });
      }
    }
    if (!this.recoveringInputs.size) this.missingRecoveryInboxes.clear();
  }

  async firstRun(session) {
    const bot = this.platform.getBot(session.execution_actor.id);
    const inbox = await this.directory.inbox(bot.id);
    const existing = inbox.conversation(session.conversation_id || session.id);
    if (existing) return { inbox, bot, conversation: existing };
    const fixed = session.model_binding || session.model;
    if (!fixed) throw runtimeFailure('connection_unconfigured', 'The Pi Session has no recorded model binding');
    const model = fixed.model_id ? fixed : bindModel(this.model, fixed);
    const instructions = session.instructions ?? '';
    const conversation = this.controls.register(inbox, inbox.putConversation({ id: session.conversation_id || session.id,
      kind: 'pi', owner: session.owner, session_id: session.id, open_call_id: session.open_call_id || session.latest_call_id,
      space: session.space, ...(session.origin_room ? { origin_room: session.origin_room } : {}),
      binding: { model, instructions, name: bot.name, revision: session.bot_revision,
        built_in_role: session.built_in_role ?? null }, input_revision: session.input_revision || 0 }));
    return { inbox, bot, conversation };
  }

  async startPi({ session, call, input, beforeSubmit, signal }) {
    signal?.throwIfAborted();
    if (this.gate.draining || this.gate.closed) throw runtimeFailure('updating', 'New Pi session submissions are paused', 503);
    const details = await this.firstRun(session);
    const status = () => this.inspection.inspectPi(session);
    if (details.inbox.store.getRecord(R.input, call.id)) return status();
    signal?.throwIfAborted();
    await beforeSubmit();
    const { run } = acceptInput(details, call, input, 'next', null);
    this.wake();
    return { status: 'submitted', input_revision: run.input_revision, native: { conversation_id: details.conversation.id, run_id: run.id }, can_steer: true, can_continue: false };
  }

  async submitConversation(options) {
    return this.submitInput(options, false);
  }

  async submitInput({ session, conversation: current, call, kind, input, beforeSubmit, signal }, forSession) {
    if (kind === 'reply') {
      const convId = forSession ? (session?.conversation_id || session?.id) : current?.id;
      const activeNow = convId ? this.jobs.active.get(convId) : null;
      throw runtimeFailure('unsupported', 'Pi has no pending_requests prompt for kind:"reply"; use kind:"steer" when running or kind:"next" when idle.', 409, {
        current_status: activeNow ? 'running' : 'idle',
        can_steer: Boolean(activeNow?.accepting),
        can_continue: !activeNow,
        pending_requests_count: 0,
      });
    }
    signal?.throwIfAborted();
    const details = forSession ? await this.firstRun(session) : this.inspection.locate(current.id);
    if (!details) throw runtimeFailure('execution_not_found', 'Pi conversation is unavailable', 404);
    const { inbox, conversation } = details;
    const prior = inbox.store.getRecord(R.input, call.id);
    const inspect = () => this.inspection.inspectLocal(inbox, conversation, { sessionInput: forSession });
    if (prior) return inspect();
    const checkState = () => {
      const active = this.jobs.active.get(conversation.id);
      if (kind === 'steer') {
        if (!active?.accepting) {
          const lastRun = this.inspection.inputRun(inbox, conversation);
          throw runtimeFailure('input_closed', 'The Pi run is no longer accepting live steer input; use kind:"next" to continue this session.', 409, {
            current_status: lastRun?.state || 'idle',
            can_steer: false,
            can_continue: true,
          });
        }
        return active;
      }
      if (active || this.jobs.starting.has(conversation.id)) {
        throw runtimeFailure('execution_busy', 'Wait for the current Pi turn to finish or use kind:"steer"', 409, {
          current_status: 'running',
          can_steer: Boolean(active?.accepting),
          steer_mode: 'live',
          can_continue: false,
        });
      }
      return null;
    };
    checkState();
    signal?.throwIfAborted();
    await beforeSubmit();
    let active;
    try { signal?.throwIfAborted(); active = checkState(); }
    catch (error) { error.beforeSubmit = true; throw error; }
    const waitingRoomMain = !forSession && conversation.kind === 'room' && !conversation.session_id
      ? inbox.runsInStates(['waiting', 'pending', 'retry'], conversation.id).find(r => !r.receipt_group)
      : null;
    const last = kind === 'next' ? this.inspection.inputRun(inbox, conversation) : null;
    const resumeSuspended = last?.state === 'suspended' && (forSession || conversation.kind === 'room');
    const liveBot = details.bot || this.platform.getBot(conversation.bot_id);
    const resumeHotCompletedPi = Boolean(
      forSession && kind === 'next' && last?.state === 'completed'
      && this.factory?.canHotReopenRun?.(inbox, liveBot, conversation, last, { maxWindowMs: 25 * 60_000 }),
    );
    const continuation = waitingRoomMain || (resumeSuspended || resumeHotCompletedPi || (forSession && last?.state === 'waiting') ? last : null);
    const { run } = acceptInput(details, call, input, kind, active?.runId ?? continuation?.id);
    this.wake();
    return { status: 'submitted', input_revision: run.input_revision, native: { conversation_id: conversation.id, run_id: run.id }, can_steer: true, can_continue: false };
  }
}

function acceptInput({ inbox, conversation }, call, input, kind, runId) {
  return inbox.store.transaction(() => {
    const current = inbox.conversation(conversation.id);
    const id = recordKey('pi.input', call.id);
    const event = { id, kind: 'event', type: 'pi.input', input, space: conversation.space, author: actorFor(call), time: now(),
      call_id: call.id, source_event_ids: call.source_event_ids || [], initiating_principal: call.initiating_principal };
    const next = inbox.putConversation({ id: current.id, input_revision: current.input_revision + 1 });
    inbox.store.putRecord(R.event, { id, event, received_at: event.time });
    const route = inbox.route(id, { conversation_id: current.id });
    if (runId) {
      const existing = inbox.run(runId);
      if (existing?.state === 'completed') {
        const liveRouteIds = (existing.route_ids || []).filter(rid => Boolean(inbox.store.getRecord(R.route, rid)));
        const processedSet = new Set(existing.processed_event_ids || []);
        const remainingPending = (existing.pending_event_ids || []).filter(eid => !processedSet.has(eid));
        inbox.putRun({ id: existing.id, route_ids: liveRouteIds, pending_event_ids: remainingPending });
      }
    }
    const run = runId ? inbox.associate(runId, [route]) : inbox.createRun(next, [route], { submitted_by: actorFor(call) });
    inbox.store.putRecord(R.input, { id: call.id, run_id: run.id, event_id: id, conversation_id: current.id,
      kind, status: 'submitted', input_revision: next.input_revision, submitted_by: actorFor(call) });
    return { run: inbox.putRun({ id: run.id, input_revision: next.input_revision,
      ...(run.state === 'suspended' || (runId && run.state === 'completed')
        ? { state: 'pending', result: null, retry_at: null, error: null, model_outcome: null, model_outcome_uses_view: null }
        : {}) }) };
  });
}

export class InputReceipts {
  constructor({ platform, emit, clean }) {
    this.platform = platform;
    this.emit = emit;
    this.clean = clean;
  }

  stageInputs(inbox, conversation, runId, status, result, options = {}) {
    const run = inbox.run(runId);
    const controls = [conversationRef(conversation.id), ...(conversation.session_id ? [sessionRef(conversation.session_id)] : [])];
    const resumed = status === 'completed' && run.state === 'completed' && controls.some(target => {
      const control = this.platform.executions.record(target)?.control;
      return control?.state === 'active' && control.stop_id && control.stop_status === 'stopped';
    });
    for (const input of inbox.list(R.input, 'run_id', runId)) {
      if (input.status === status) continue;
      if (status === 'waiting' && !run.processed_event_ids.includes(input.event_id)) continue;
      if (terminalCallStates.has(input.status)) {
        const resolvedUnknown = input.status === 'unknown' && run.state === 'completed' && status === 'completed';
        if (!(resolvedUnknown || resumed && input.status === 'stopped') || !run.injected_event_ids.includes(input.event_id)) continue;
        const route = inbox.store.getRecord(R.route, recordKey(input.event_id, 'observation'));
        if (route?.run_id !== run.id || route.state !== 'processed') continue;
      }
      stageInput(inbox, conversation, input, status, result, options);
    }
  }

  flushInputs(inbox) {
    for (let input of inbox.list(R.input, 'receipt_pending', 'pending')) {
      const conversation = inbox.conversation(input.conversation_id);
      while (input.receipt_pending === 'pending') {
        try {
          this.platform.recordReceipt(input.id, input.receipt, conversation.session_id);
          const [next, ...queued] = input.queued_receipts || [];
          input = inbox.store.putRecord(R.input, { ...input, receipt: next || input.receipt, receipt_pending: next ? 'pending' : 'saved',
            queued_receipts: queued.length ? queued : undefined });
        } catch (error) {
          this.emit('engine.receipt_pending', { run_id: input.run_id, call_id: input.id, ...this.clean.error(cleanError(error)) });
          break;
        }
      }
    }
  }
}

export function stageInput(inbox, conversation, input, status, result, options = {}) {
  const revision = inbox.conversation(conversation.id).input_revision;
  const canContinue = status === 'completed' || (Boolean(conversation.session_id) && ['waiting', 'failed'].includes(status));
  const facts = {
    status,
    position: recordKey(input.run_id, status),
    native: { run_id: input.run_id },
    output: result?.text,
    can_steer: false,
    can_continue: canContinue,
    input_revision: revision,
    ...(options.safeToDisconnect !== undefined ? { safe_to_disconnect: options.safeToDisconnect } : {}),
    ...(options.error ? { error: options.error } : {}),
  };
  if (input.receipt_pending === 'pending') {
    inbox.store.putRecord(R.input, { ...input, status, queued_receipts: [...(input.queued_receipts || []), facts] });
    return;
  }
  inbox.store.putRecord(R.input, { ...input, status, receipt: facts, receipt_pending: 'pending' });
}
