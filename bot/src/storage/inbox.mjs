import { randomUUID } from 'node:crypto';
import { archiveBotRunTranscript } from '../../../capabilities/shared/cold-archive.mjs';
import { conversationControl, eventOrder, matchSources, now, recordKey, runtimeFailure, runtimeRecords as R, terminalCallStates } from './runtime-records.mjs';

const settledRouteStates = new Set(['processed', 'cancelled', 'access_revoked']);
const terminalRunStates = new Set(['completed', 'stopped', 'cancelled', 'access_revoked', 'archived']);

/** Per-Bot inbox. Platform-persisted events are resolved by reference in-process; only active run transcripts & overlays are stored locally. */
export class Inbox {
  constructor(store, botId, { resolvePlatformEvent = null } = {}) {
    this.store = store;
    this.botId = botId;
    this.resolvePlatformEvent = typeof resolvePlatformEvent === 'function' ? resolvePlatformEvent : null;
    this.changes = store.db.prepare('SELECT total_changes() AS local,data_version AS external FROM pragma_data_version');
    this.processedByOtherRun = null;
  }

  receive(delivery) {
    const { id, bot_id, event, match_sources = [], wait_refs = [], revision = 1 } = delivery;
    if (!id || !event?.id || bot_id !== this.botId || !Array.isArray(match_sources) || !Array.isArray(wait_refs))
      throw runtimeFailure('invalid_delivery', 'Delivery requires its original identity, event, Bot and routing facts', 400);
    return this.store.transaction(() => {
      const prior = this.store.getRecord(R.delivery, id);
      if (prior && prior.event_id !== event.id) throw runtimeFailure('delivery_conflict', 'Delivery identity belongs to another event');
      const priorSources = new Set((prior?.match_sources || []).map(source => recordKey(source.id, source.revision, source.kind)));
      const hasNewFallback = match_sources.some(source => source.kind === 'unanswered_fallback' &&
        !priorSources.has(recordKey(source.id, source.revision, source.kind)));
      const reopenObservation = Boolean(hasNewFallback || event.fallback_reason === 'host_manual_fallback');
      const waitIds = [];
      for (const wait of wait_refs) {
        if (!wait?.id || wait.bot_id !== this.botId || !wait.run_id || !wait.conversation_id || !wait.call_id)
          throw runtimeFailure('invalid_wait', 'Call delivery requires the actual return relationship', 400);
        const original = this.store.getRecord(R.wait, wait.id);
        if (original && (original.run_id !== wait.run_id || original.call_id !== wait.call_id || original.conversation_id !== wait.conversation_id))
          throw runtimeFailure('wait_conflict', 'Wait identity belongs to another call or run');
        waitIds.push(wait.id);
        this.store.putRecord(R.wait, { ...original, ...wait, ...original && { status: original.status, result_position: original.result_position },
          event_ids: [...new Set([...(original?.event_ids || []), event.id])] });
        const route = this.route(event.id, { wait_id: wait.id, conversation_id: wait.conversation_id });
        if (route.state === 'pending' && !route.run_id && this.canReturnToOwner(wait)) this.associate(wait.run_id, [route]);
      }
      if (match_sources.length || wait_refs.length === 0) this.route(event.id, { match_sources }, { reopen: reopenObservation });
      const saved = this.store.getRecord(R.event, event.id);
      const savedAt = prior?.received_at || now();
      const previous = saved?.event;
      const canExpand = prior && revision > (prior.revision ?? 1) && previous?.result_access === 'revoked' && event.result_access !== 'revoked' &&
        event.type === 'call.receipt' && previous.type === event.type && previous.call_id === event.call_id &&
        previous.result_position === event.result_position && previous.author?.kind === event.author?.kind && previous.author?.id === event.author?.id;

      if (!this.resolvePlatformEvent) {
        const projection = (canExpand || reopenObservation) ? event : previous || event;
        this.store.putRecord(R.event, { id: event.id, event: projection, received_at: saved?.received_at || savedAt });
      } else if (event.result_access === 'revoked') {
        if (!saved || canExpand || reopenObservation) {
          this.store.putRecord(R.event, { id: event.id, event, received_at: saved?.received_at || savedAt });
        }
      } else if (event.type === 'message' && (event.fallback_reason || event.fallback_guidance)) {
        this.store.putRecord(R.event, {
          id: event.id,
          ref_type: 'message',
          overlay: {
            ...(event.fallback_reason ? { fallback_reason: event.fallback_reason } : {}),
            ...(event.fallback_guidance ? { fallback_guidance: event.fallback_guidance } : {}),
          },
          received_at: saved?.received_at || savedAt,
        });
      } else if (canExpand && saved?.event?.result_access === 'revoked') {
        this.store.deleteRecord(R.event, event.id);
      }

      this.store.putRecord(R.delivery, {
        id,
        event_id: event.id,
        bot_id,
        state: 'received',
        received_at: savedAt,
        revision: Math.max(prior?.revision || 0, revision),
        match_sources: matchSources(prior?.match_sources || [], match_sources),
        wait_refs: [...new Set([...(prior?.wait_refs || []), ...waitIds])],
      });
      return this.receipt(id);
    });
  }

  route(eventId, patch, { reopen = false } = {}) {
    const id = recordKey(eventId, patch.wait_id || 'observation');
    const existing = this.store.getRecord(R.route, id);
    const shouldReopen = reopen && existing && !patch.wait_id && settledRouteStates.has(existing.state);
    const reset = shouldReopen ? { state: 'pending', run_id: null, processed_at: null, fast_read_decision: null, public_reply: null } : {};
    return this.store.putRecord(R.route, { id, event_id: eventId, state: 'pending', ...existing, ...patch, ...reset,
      match_sources: matchSources(existing?.match_sources || [], patch.match_sources || []) });
  }

  event(eventId) {
    const local = this.store.getRecord(R.event, eventId);
    if (local?.event) return local.event;
    if (this.resolvePlatformEvent) {
      const base = this.resolvePlatformEvent(eventId);
      if (!base) return undefined;
      return local?.overlay ? { ...base, ...local.overlay } : base;
    }
    return undefined;
  }

  receipt(deliveryId) {
    const record = this.store.getRecord(R.delivery, deliveryId);
    if (!record) return null;
    const routes = this.list(R.route, 'event_id', record.event_id);
    const waitRefs = new Set(record.wait_refs);
    const waits = routes.filter(route => waitRefs.has(route.wait_id) && settledRouteStates.has(route.state))
      .map(route => ({ id: route.wait_id, state: route.state }));
    return { accepted: record.state === 'received', state: record.state, delivery_id: record.id,
      event_id: record.event_id, received_at: record.received_at, revision: record.revision ?? 1,
      result_access: this.event(record.event_id)?.result_access,
      processed: routes.length > 0 && waits.length === waitRefs.size && routes.every(route => settledRouteStates.has(route.state)), waits };
  }

  pruneSettledDelivery(deliveryId, eventId) {
    return this.store.transaction(() => {
      if (deliveryId) this.store.deleteRecord(R.delivery, deliveryId);
      if (!eventId) return;
      const routes = this.list(R.route, 'event_id', eventId);
      if (!routes.length) {
        const localEv = this.store.getRecord(R.event, eventId);
        if (localEv && localEv.event?.type !== 'pi.input') this.store.deleteRecord(R.event, eventId);
        return;
      }
      if (!routes.every(route => settledRouteStates.has(route.state))) return;
      const inActiveRun = routes.some(route => {
        if (!route.run_id) return false;
        const run = this.run(route.run_id);
        return run && !terminalRunStates.has(run.state);
      });
      if (inActiveRun) return;
      for (const route of routes) this.store.deleteRecord(R.route, route.id);
      for (const del of this.list(R.delivery, 'event_id', eventId)) this.store.deleteRecord(R.delivery, del.id);
      const localEv = this.store.getRecord(R.event, eventId);
      if (localEv && localEv.event?.type !== 'pi.input') this.store.deleteRecord(R.event, eventId);
    });
  }

  cleanupTerminalRun(conversationId, runId) {
    if (!conversationId || !runId) return;
    return this.store.transaction(() => {
      const run = this.run(runId);
      if (!run || !terminalRunStates.has(run.state)) return;

      for (const wait of this.waits(runId)) {
        if (wait.status === 'inline' || wait.status === 'access_revoked' || terminalCallStates.has(wait.status)) {
          this.store.deleteRecord(R.wait, wait.id);
        }
      }

      const candidateEventIds = new Set();
      for (const routeId of run.route_ids || []) {
        const route = this.store.getRecord(R.route, routeId);
        if (route?.run_id !== runId || !settledRouteStates.has(route.state)) continue;
        candidateEventIds.add(route.event_id);
        this.store.deleteRecord(R.route, route.id);
      }
      for (const eventId of candidateEventIds) {
        if (this.list(R.route, 'event_id', eventId).length === 0) {
          for (const del of this.list(R.delivery, 'event_id', eventId)) this.store.deleteRecord(R.delivery, del.id);
          const localEv = this.store.getRecord(R.event, eventId);
          if (localEv && localEv.event?.type !== 'pi.input') this.store.deleteRecord(R.event, eventId);
        }
      }

      // Retain read/find R.call metadata for the latest kept completed run so hot run reopen preserves
      // live revocation checks and tool-folding provenance; drop read/find calls once trimmed or non-completed.
      const dropReadFindCalls = targetRunId => {
        for (const c of this.calls(targetRunId)) {
          if (c.tool === 'read' || c.tool === 'find') this.store.deleteRecord(R.call, c.id);
        }
      };
      if (run.state !== 'completed') dropReadFindCalls(runId);

      const conv = this.conversation(conversationId);
      // Retain transcript entries for active runs + at most the latest 1 terminal run per conversation;
      // query only runs that actually still have transcript_entries rows (avoids scanning all historical runs).
      const convTranscriptRuns = this.store.db.prepare(`
        SELECT DISTINCT t.run_id AS id,
          COALESCE(json_extract(r.data,'$.updated_at'),'') AS updated_at,
          json_extract(r.data,'$.state') AS state
        FROM transcript_entries t
        JOIN records r ON r.kind='run' AND r.id=t.run_id
        WHERE json_extract(r.data,'$.conversation_id')=?
        ORDER BY updated_at DESC
      `).all(conversationId);
      const archiveAndTrimTranscript = targetRunId => {
        dropReadFindCalls(targetRunId);
        try {
          archiveBotRunTranscript(this.store, this.store.path, targetRunId);
        } catch {
          return;
        }
        this.store.deleteTranscript(targetRunId);
      };
      let keptConvTerminal = 0;
      for (const row of convTranscriptRuns) {
        if (!row.state || terminalRunStates.has(row.state)) {
          keptConvTerminal++;
          if (keptConvTerminal > 1) archiveAndTrimTranscript(row.id);
        }
      }
      if (conv && (conv.kind === 'pi' || conv.session_id)) {
        const piTranscriptRuns = this.store.db.prepare(`
          SELECT DISTINCT t.run_id AS id,
            COALESCE(json_extract(r.data,'$.updated_at'),'') AS updated_at,
            json_extract(r.data,'$.state') AS state
          FROM transcript_entries t
          LEFT JOIN records r ON r.kind='run' AND r.id=t.run_id
          LEFT JOIN records c ON c.kind='conversation' AND c.id=json_extract(r.data,'$.conversation_id')
          WHERE json_extract(c.data,'$.kind')='pi' OR json_extract(c.data,'$.session_id') IS NOT NULL
          ORDER BY updated_at DESC
        `).all();
        let keptCompletedPi = 0;
        for (const row of piTranscriptRuns) {
          if (!row.state || terminalRunStates.has(row.state)) {
            keptCompletedPi++;
            if (keptCompletedPi > 3) archiveAndTrimTranscript(row.id);
          }
        }
      }

      // Retain slim write-tool R.call summaries only for active runs + latest 5 runs of this conversation (single SQL sweep).
      const recentRunIds = this.store.db.prepare(`
        SELECT id FROM records WHERE kind='run' AND json_extract(data,'$.conversation_id')=?
        ORDER BY rowid DESC LIMIT 5
      `).all(conversationId).map(r => r.id);
      const activeRunIds = this.store.db.prepare(`
        SELECT id FROM records WHERE kind='run' AND json_extract(data,'$.conversation_id')=?
          AND json_extract(data,'$.state') NOT IN ('completed','stopped','cancelled','access_revoked','archived')
      `).all(conversationId).map(r => r.id);
      const keepCallRuns = [...new Set([...recentRunIds, ...activeRunIds])];
      if (keepCallRuns.length) {
        const placeholders = keepCallRuns.map(() => '?').join(',');
        this.store.db.prepare(`
          DELETE FROM records WHERE kind='call'
            AND json_extract(data,'$.conversation_id')=?
            AND json_extract(data,'$.run_id') NOT IN (${placeholders})
        `).run(conversationId, ...keepCallRuns);
      } else {
        this.store.db.prepare("DELETE FROM records WHERE kind='call' AND json_extract(data,'$.conversation_id')=?").run(conversationId);
      }
    });
  }

  conversation(id) { return this.store.getRecord(R.conversation, id); }
  run(id) { return this.store.getRecord(R.run, id); }
  wait(id) { return this.store.getRecord(R.wait, id); }
  calls(runId) { return this.list(R.call, 'run_id', runId); }
  waits(runId) { return this.list(R.wait, 'run_id', runId); }
  runs(conversationId) { return this.list(R.run, 'conversation_id', conversationId); }

  alreadyProcessed(run) {
    this.processedByOtherRun ??= this.store.db.prepare(`SELECT 1 FROM runtime_completed_events
      WHERE conversation_id=? AND event_id=? AND run_id!=? LIMIT 1`);
    return run.pending_event_ids.every(id => this.processedByOtherRun.get(run.conversation_id, id, run.id));
  }

  latestRun(conversationId, excludeSuspended = false) {
    const row = this.store.db.prepare(`SELECT data FROM records WHERE kind='run' AND json_extract(data,'$.conversation_id')=?
      ${excludeSuspended ? "AND json_extract(data,'$.state') IS NOT 'suspended'" : ''}
      ORDER BY COALESCE(json_extract(data,'$.updated_at'),'') DESC,rowid DESC LIMIT 1`).get(conversationId);
    return row && JSON.parse(row.data);
  }

  newerCompletionCount(run, limit) {
    return this.store.db.prepare(`SELECT 1 FROM records WHERE kind='run' AND json_extract(data,'$.state')='completed'
      AND json_extract(data,'$.conversation_id')=? AND julianday(json_extract(data,'$.created_at'))>julianday(?) LIMIT ?`)
      .all(run.conversation_id, run.created_at, limit).length;
  }

  canReturnToOwner(wait) {
    const owner = this.run(wait.run_id);
    const control = this.conversation(wait.conversation_id)?.control;
    return owner?.conversation_id === wait.conversation_id && control?.state === 'active' &&
      owner.control_version === control.control_version && ['pending', 'running', 'waiting', 'retry', 'interrupted'].includes(owner.state);
  }

  hasOpenWaits(runId) {
    return this.waits(runId).some(wait => wait.status !== 'inline' && wait.status !== 'access_revoked' && !terminalCallStates.has(wait.status) &&
      this.store.getRecord(R.input, wait.call_id)?.run_id !== runId);
  }

  settleWait(route, state) {
    const wait = route.wait_id && this.wait(route.wait_id);
    const event = wait && this.event(route.event_id);
    if (!event || event.type !== 'call.receipt' || event.call_id !== wait.call_id) return;
    const latest = !wait.latest_event_id || wait.latest_event_id === event.id;
    const settledStatus = state === 'access_revoked' || state === 'cancelled' && !terminalCallStates.has(event.status)
      ? state : event.status;
    this.store.putRecord(R.wait, { ...wait,
      ...(latest && { status: settledStatus, result_position: event.result_position ?? event.id }),
      processed_event_ids: [...new Set([...(wait.processed_event_ids || []), event.id])] });
  }

  attachReturnWaits(conversationId, runId, waits) {
    const incoming = waits?.filter(wait => wait.id && wait.call_id && wait.bot_id === this.botId &&
      wait.conversation_id === conversationId && wait.run_id === runId && !this.wait(wait.id) &&
      this.store.getRecord(R.input, wait.call_id)?.run_id !== runId);
    if (!incoming?.length) return;
    this.store.transaction(() => {
      for (const wait of incoming) this.store.putRecord(R.wait, { ...wait, status: 'waiting' });
    });
  }

  list(kind, field, value) {
    // SQLite expression indexes match a literal JSON path, not a bound parameter.
    if (!Object.values(R).includes(kind) || !/^[a-z_]+(?:\.[a-z_]+)*$/.test(field)) throw new TypeError('Invalid inbox lookup');
    return this.store.db.prepare(`SELECT data FROM records WHERE kind='${kind}' AND json_extract(data,'$.${field}')=? ORDER BY rowid`)
      .all(value).map(row => JSON.parse(row.data));
  }

  runsInStates(states, conversationId) {
    const byConversation = conversationId === undefined ? '' : "AND json_extract(data,'$.conversation_id')=?";
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY runtime_run_state_conversation WHERE kind='run'
      AND json_extract(data,'$.state') IN (${states.map(() => '?').join(',')}) ${byConversation} ORDER BY rowid`)
      .all(...states, ...(conversationId === undefined ? [] : [conversationId])).map(row => JSON.parse(row.data));
  }

  schedulableConversations() {
    return this.store.db.prepare(`SELECT data FROM records WHERE kind='conversation' AND id IN (
      SELECT json_extract(data,'$.conversation_id') FROM records INDEXED BY runtime_run_state_conversation WHERE kind='run'
        AND json_extract(data,'$.state') IN ('pending','running','waiting','interrupted','retry')
      UNION SELECT json_extract(data,'$.conversation_id') FROM records INDEXED BY runtime_recoverable_suspended WHERE kind='run'
        AND json_extract(data,'$.state')='suspended' AND json_extract(data,'$.error.code')='connection_forbidden'
      UNION SELECT id FROM records INDEXED BY runtime_unregistered WHERE kind='conversation' AND NOT COALESCE(json_extract(data,'$.registered'),0)
    ) ORDER BY rowid`).all().map(row => JSON.parse(row.data));
  }

  runConversationIDs(states) {
    return this.store.db.prepare(`SELECT DISTINCT json_extract(data,'$.conversation_id') AS id FROM records INDEXED BY runtime_run_state_conversation
      WHERE kind='run' AND json_extract(data,'$.state') IN (${states.map(() => '?').join(',')})`).all(...states).map(row => row.id);
  }

  pending() {
    return this.list(R.route, 'state', 'pending').map(route => ({ ...route, event: this.event(route.event_id) }))
      .filter(route => route.event).sort((left, right) => eventOrder(left.event, right.event));
  }

  putConversation(values) {
    const original = this.conversation(values.id);
    return this.store.putRecord(R.conversation, { bot_id: this.botId, control: conversationControl(), input_revision: 0,
      created_at: now(), ...original, ...values, updated_at: now() });
  }

  putRun(values) {
    const original = this.run(values.id);
    return this.store.putRecord(R.run, { bot_id: this.botId, state: 'pending', pending_event_ids: [], injected_event_ids: [], processed_event_ids: [],
      route_ids: [], created_at: now(), ...original, ...values, updated_at: now() });
  }

  createRun(conversation, routes, values = {}) {
    return this.store.transaction(() => {
      const run = this.putRun({ id: randomUUID(), conversation_id: conversation.id, control_version: conversation.control.control_version, ...values });
      return this.associate(run.id, routes);
    });
  }

  associate(runId, routes) {
    return this.store.transaction(() => {
      const run = this.run(runId);
      const pending = new Set(run.pending_event_ids), linked = new Set(run.route_ids);
      for (const route of routes) {
        pending.add(route.event_id);
        linked.add(route.id);
        this.store.putRecord(R.route, { ...route, event: undefined, run_id: run.id, conversation_id: run.conversation_id });
      }
      return this.putRun({ id: run.id, pending_event_ids: [...pending], route_ids: [...linked] });
    });
  }

  recordInjection(runId, eventIds) {
    return this.store.transaction(() => {
      const run = this.run(runId);
      return this.putRun({ id: run.id, injected_event_ids: [...new Set([...run.injected_event_ids, ...eventIds])] });
    });
  }

  complete(runId, state, eventIds, boundaries = {}, canProcess = () => true, canReadEvent = () => true) {
    return this.store.transaction(() => {
      const run = this.run(runId), injected = new Set(run.injected_event_ids), processed = new Set(run.processed_event_ids);
      for (const id of eventIds) if (injected.has(id)) processed.add(id);
      for (const id of run.route_ids) {
        const route = this.store.getRecord(R.route, id);
        // Reopened observations reuse the route key but leave the previous run.
        if (route?.run_id !== runId || !processed.has(route.event_id) || route.state !== 'pending' || !canProcess(route)) continue;
        const event = route.wait_id && this.event(route.event_id);
        const routeState = event && !canReadEvent(event) ? 'access_revoked' : 'processed';
        this.store.putRecord(R.route, { ...route, state: routeState, processed_at: now() });
        this.settleWait(route, routeState);
      }
      return this.putRun({ id: run.id, state, processed_event_ids: [...processed], ...boundaries });
    });
  }

  transcript(runId) { return this.store.getTranscript(runId); }
  hasHotTranscript(runId) { return this.store.hasHotTranscript(runId); }
  compactedPrefix(runId) { return this.store.getRecord(R.transcript, runId)?.compacted_prefix || null; }
  append(runId, message) {
    this.store.appendTranscriptEntry(runId, message);
  }
  putCompactedPrefix(runId, compactedPrefix) {
    if (compactedPrefix == null) this.store.deleteRecord(R.transcript, runId);
    else this.store.putRecord(R.transcript, { id: runId, compacted_prefix: compactedPrefix });
  }
}
