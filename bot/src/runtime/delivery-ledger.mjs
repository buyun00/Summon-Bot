import {
  activeRunStates, now, recordKey, runtimeRecords as R, sameRef, sessionRef, terminalCallStates,
} from '../storage/runtime-records.mjs';

const isTerminalReceipt = (event, wait) => event?.type === 'call.receipt' && event.call_id === wait.call_id && terminalCallStates.has(event.status);

const callSettled = status => status !== 'unknown' && terminalCallStates.has(status);
const terminalRunStates = new Set(['completed', 'stopped', 'failed', 'cancelled', 'access_revoked', 'archived']);

export class DeliveryLedger {
  constructor({ platform, inboxes, active, controls }) {
    this.platform = platform;
    this.inboxes = inboxes;
    this.active = active;
    this.controls = controls;
  }

  retainReturnWait(wait, delivery, inboxChecked) {
    const inbox = this.inboxes.get(wait.bot_id);
    if (!inbox) return !inboxChecked;
    try {
      const owner = inbox.run(wait.run_id);
      if (owner && (activeRunStates.has(owner.state) || owner.state === 'suspended')) {
        const local = inbox.wait(wait.id);
        if (local?.status !== 'inline' && local?.status !== 'access_revoked' && !terminalCallStates.has(local?.status)) return true;
        if (local?.status === 'unknown' && local.latest_event_id !== wait.latest_event_id) return true;
      }
      if (inboxChecked || delivery.status !== 'unknown') return false;
      // A finished owner may already have processed this delivery before its acknowledgement was lost.
      const received = inbox.store.getRecord(R.delivery, delivery.id);
      return received?.state === 'received' && (received.revision ?? 1) >= (delivery.revision ?? 1);
    } catch {
      // A temporarily unreadable inbox still owns its outstanding receipts.
      return true;
    }
  }

  deliveryRuns(botId, eventId) {
    const inbox = this.inboxes.get(botId);
    if (!inbox) return [];
    const ids = new Set(inbox.list(R.route, 'event_id', eventId).map(route => route.run_id).filter(Boolean));
    for (const row of inbox.store.db.prepare('SELECT run_id FROM runtime_completed_events WHERE event_id=?').all(eventId)) {
      if (row.run_id) ids.add(row.run_id);
    }
    return [...ids].flatMap(id => {
      const run = inbox.run(id);
      return run ? [{ run_id: id, state: run.state, starts: run.start_count ?? null, first_started_at: run.first_started_at ?? null }] : [];
    });
  }

  roomDeliveryDetails(botId, eventId) {
    const route = this.inboxes.get(botId)?.store.getRecord(R.route, recordKey(eventId, 'observation'));
    return route?.fast_read_diagnostic ? { fast_read_diagnostic: route.fast_read_diagnostic } : {};
  }

  localCallTarget(inbox, callId) {
    if (!callId) return undefined;
    const result = inbox.store.getRecord(R.call, callId)?.result;
    if (result?.target || result?.execution_ref) return result.target || result.execution_ref;
    const platformCall = this.platform.store.get('platform-calls', callId);
    return platformCall?.target || platformCall?.result?.execution_ref;
  }

  waitReady(inbox, run) {
    // Single source of truth: a pending route is only eligible if its backing event still resolves
    // AND routeReady(inbox, route) holds. Missing-event routes are healed immediately by reconcileDanglingRoutes.
    const pending = (run.route_ids || [])
      .map(id => inbox.store.getRecord(R.route, id))
      .filter(route => route?.state === 'pending' && Boolean(inbox.event(route.event_id)));
    if (pending.some(route => route.wait_id && this.routeReady(inbox, route))) return true;
    const conv = inbox.conversation(run.conversation_id);
    const isRoomMain = conv?.kind === 'room' && !conv.session_id && !run.receipt_group;
    if (isRoomMain && pending.some(route => !route.wait_id && this.routeReady(inbox, route))) return true;
    const independent = Boolean(conv?.session_id);
    return pending.some(route => !route.wait_id && independent && inbox.event(route.event_id)?.type === 'pi.input' && this.routeReady(inbox, route)) ||
      !inbox.hasOpenWaits(run.id) && pending.some(route => !route.wait_id && this.routeReady(inbox, route));
  }

  routePaused(inbox, route) {
    const conversation = route.conversation_id && inbox.conversation(route.conversation_id);
    if (conversation && !this.controls.conversationActive(conversation)) return true;
    const wait = route.wait_id && inbox.wait(route.wait_id);
    if (!wait) return false;
    const target = wait.target || this.localCallTarget(inbox, wait.call_id);
    if (!this.controls.targetPaused(target)) return false;
    const event = inbox.event(route.event_id);
    return !conversation || !isTerminalReceipt(event, wait) || Boolean(event.target && !sameRef(target, event.target));
  }

  routeReady(inbox, route) {
    const event = route?.event ?? inbox.event(route?.event_id);
    if (!event) return false;
    return !this.routePaused(inbox, route) && !this.supersededProgress(inbox, route);
  }

  supersededProgress(inbox, route) {
    const wait = route.wait_id && inbox.wait(route.wait_id);
    if (!wait) return false;
    const event = inbox.event(route.event_id);
    if (event?.type !== 'call.receipt' || event.call_id !== wait.call_id || isTerminalReceipt(event, wait)) return false;
    return callSettled(wait.status) || (wait.event_ids || []).some(id => {
      const receipt = inbox.event(id);
      if (!isTerminalReceipt(receipt, wait) || !callSettled(receipt.status)) return false;
      const sibling = inbox.store.getRecord(R.route, recordKey(id, wait.id));
      return sibling?.state === 'processed' || sibling?.state === 'pending' && !this.routePaused(inbox, sibling);
    });
  }

  settledProgress(inbox, route) {
    const wait = route.wait_id && inbox.wait(route.wait_id);
    if (!callSettled(wait?.status)) return false;
    const conversation = inbox.conversation(wait.conversation_id);
    return conversation && this.controls.conversationActive(conversation) && this.supersededProgress(inbox, route);
  }

  deadWaitRoute(inbox, route) {
    const wait = route.wait_id && inbox.wait(route.wait_id);
    if (!wait) return false;
    const conversation = inbox.conversation(wait.conversation_id);
    if (!conversation?.session_id) return false;
    const parentSession = this.platform.executions.record(sessionRef(conversation.session_id));
    const parentDead = Boolean(parentSession && this.platform.executions.sessionOrAncestorClosed(parentSession));
    if (!parentDead && this.controls.conversationActive(conversation)) return false;
    const call = this.platform.store.get('platform-calls', wait.call_id);
    const events = (wait.event_ids || []).map(id => inbox.event(id)).filter(Boolean);
    if (!this.controls.conversationActive(conversation) && (call?.status === 'not_submitted' || events.some(event => event.status === 'not_submitted'))) return true;
    return Boolean(parentDead && (callSettled(call?.status) || events.some(event => callSettled(event.status))));
  }

  deadPiInputRoute(inbox, route) {
    if (route.wait_id || route.event?.type !== 'pi.input') return false;
    const conversation = route.conversation_id && inbox.conversation(route.conversation_id);
    const session = conversation?.session_id && this.platform.executions.record(sessionRef(conversation.session_id));
    if (!session || !this.platform.executions.sessionOrAncestorClosed(session)) return false;
    const input = route.event.call_id && inbox.store.getRecord(R.input, route.event.call_id);
    return Boolean(input && terminalCallStates.has(input.status) && input.receipt_pending === 'saved');
  }

  discard(inbox, routes, status) {
    const eventIds = [...new Set(routes.map(route => route.event_id))];
    if (status === 'access_revoked') for (const route of routes) {
      const event = route.event ?? inbox.event(route.event_id);
      if (event?.type === 'call.receipt') this.platform.executions.retainUndelivered(event, inbox.botId);
    }
    inbox.store.transaction(() => {
      for (const route of routes) {
        const { event, ...stored } = route;
        inbox.store.putRecord(R.route, { ...stored, state: status, processed_at: now() });
        if (status === 'access_revoked') inbox.settleWait(stored, status);
        else if (status === 'cancelled' && stored.wait_id) {
          const wait = inbox.wait(stored.wait_id);
          const resolvedEvent = wait && (event ?? inbox.event(stored.event_id));
          const call = wait && this.platform.store.get('platform-calls', wait.call_id);
          if (resolvedEvent && (isTerminalReceipt(resolvedEvent, wait) || callSettled(call?.status))) inbox.settleWait(stored, status);
        }
      }
    });
    this.consumeDeliveries(inbox, eventIds);
  }

  consumeDeliveries(inbox, eventIds) {
    for (const eventId of new Set(eventIds)) {
      for (const delivery of inbox.list(R.delivery, 'event_id', eventId)) this.syncDelivery(inbox, inbox.receipt(delivery.id));
    }
  }

  findCompletedRoomReply(botId, roomId, eventId) {
    const reply = this.platform.room.replyBy(roomId, botId, eventId);
    const call = reply?.callId && this.platform.store.get('platform-calls', reply.callId);
    if (!reply || call?.tool !== 'send' || call.status !== 'completed' || call.origin?.bot_id !== botId ||
        call.result?.message?.id !== reply.id) return null;
    return { message_id: reply.id, call_id: call.id };
  }

  reconcileRoomReply(inbox, event) {
    if (event?.type !== 'message' || event.space?.kind !== 'room') return;
    const route = inbox.store.getRecord(R.route, recordKey(event.id, 'observation'));
    if (!route || route.state !== 'pending' || !route.run_id) return;
    const run = inbox.run(route.run_id);
    if (!run || run.state !== 'suspended' || this.active.get(run.conversation_id)?.runId === run.id) return;
    const replied = this.findCompletedRoomReply(inbox.botId, event.space.id, event.id);
    if (replied) {
      inbox.store.putRecord(R.route, { ...route, state: 'processed', processed_at: now(), public_reply: replied });
      return;
    }
    if (run.error?.code === 'model_response_incomplete' && !inbox.hasOpenWaits(run.id)) {
      const seq = event.sequence ?? this.platform.room.messageRow?.get(event.id)?.sequence;
      if (!Number.isSafeInteger(seq)) return;
      const covering = inbox.store.db.prepare(`SELECT id FROM records WHERE kind='run'
        AND json_extract(data,'$.state')='completed' AND json_extract(data,'$.conversation_id')=?
        AND json_extract(data,'$.public_prefix_end')>=? AND json_type(data,'$.public_prefix_end')='integer'
        AND julianday(json_extract(data,'$.updated_at'))>=julianday(?) AND id!=? ORDER BY rowid LIMIT 1`)
        .get(run.conversation_id, seq, run.updated_at ?? null, run.id);
      if (covering) {
        inbox.store.putRecord(R.route, { ...route, state: 'processed', processed_at: now(), superseded_by_run_id: covering.id });
      }
    }
  }

  reconcileOrphanRoutes(inbox) {
    const pendingRoutes = inbox.list(R.route, 'state', 'pending');
    if (!pendingRoutes.length) return 0;
    const orphaned = [];
    const dangling = [];
    for (const route of pendingRoutes) {
      if (!route) continue;
      // Self-heal dangling routes whose backing platform-event / message no longer exists.
      if (!inbox.event(route.event_id)) {
        dangling.push(route);
        continue;
      }
      if (!route.run_id) continue;
      const run = inbox.run(route.run_id);
      // Strictly preserve active runs AND suspended runs (which may resume later).
      if (run && !terminalRunStates.has(run.state)) continue;
      orphaned.push(route);
    }
    if (!orphaned.length && !dangling.length) return 0;
    const ts = now();
    const eventIds = [];
    const affectedRunIds = new Set();
    inbox.store.transaction(() => {
      for (const route of [...orphaned, ...dangling]) {
        const live = inbox.store.getRecord(R.route, route.id);
        if (!live || live.state !== 'pending') continue;
        const isDangling = dangling.includes(route);
        inbox.store.putRecord(R.route, {
          ...live,
          state: 'cancelled',
          processed_at: ts,
          ...(isDangling ? { dangling_event_cleanup: true } : { orphan_cleanup: true }),
        });
        if (live.event_id) eventIds.push(live.event_id);
        if (live.run_id) affectedRunIds.add(live.run_id);
        if (live.wait_id) {
          const wait = inbox.wait(live.wait_id);
          if (wait && !terminalCallStates.has(wait.status) && wait.status !== 'inline' && wait.status !== 'access_revoked') {
            const waitRun = inbox.run(wait.run_id);
            const publishedWait = this.platform.store.get('platform-waits', wait.id);
            const call = this.platform.store.get('platform-calls', wait.call_id);
            const targetSession = wait.target?.kind === 'session' ? this.platform.executions?.record?.(wait.target) : null;
            const sessionGoneOrTerminal = Boolean(wait.target?.kind === 'session' && (!targetSession || !this.platform.isActiveSession?.(targetSession)));
            if (!waitRun || terminalRunStates.has(waitRun.state) || (!publishedWait && (!call || terminalCallStates.has(call.status) || sessionGoneOrTerminal))) {
              inbox.store.putRecord(R.wait, { ...wait, status: call && terminalCallStates.has(call.status) ? call.status : 'cancelled', result_position: wait.result_position || 'cancelled' });
            }
          }
        }
      }
      for (const runId of affectedRunIds) {
        const run = inbox.run(runId);
        if (!run || run.state !== 'waiting') continue;
        if (inbox.hasOpenWaits(runId)) continue;
        const hasPendingRoute = (run.route_ids || []).some(id => {
          const r = inbox.store.getRecord(R.route, id);
          return r?.state === 'pending' && Boolean(inbox.event(r.event_id));
        });
        if (!hasPendingRoute) {
          inbox.putRun({ id: runId, state: run.result ? 'completed' : 'stopped' });
        }
      }
    });
    if (eventIds.length) this.consumeDeliveries(inbox, eventIds);
    return orphaned.length + dangling.length;
  }

  reconcileDeliveries(inbox) {
    this.reconcileOrphanRoutes(inbox);
    for (const row of this.platform.deliveries.receivedByBot.all(inbox.botId)) {
      const delivery = JSON.parse(row.data);
      const ev = this.platform.deliveries.resolveEvent(delivery);
      if (ev) this.reconcileRoomReply(inbox, ev);
      const receipt = inbox.receipt(delivery.id);
      if (receipt?.revision === (delivery.revision ?? 1)) this.syncDelivery(inbox, receipt);
    }
  }

  syncDelivery(inbox, receipt) {
    if (!receipt?.accepted || (!receipt.processed && !receipt.waits.length)) return;
    const { delivery_id, event_id, revision, processed, waits, result_access } = receipt;
    this.platform.consumeDelivery(inbox.botId, delivery_id, { revision, processed, waits, result_access });
    if (processed === true) inbox.pruneSettledDelivery(delivery_id, event_id);
  }
}
