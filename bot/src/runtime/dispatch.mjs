import { randomUUID } from 'node:crypto';
import { workGroup } from '../../../capabilities/platform/session-work.mjs';
import { now, recordKey, refKey, runtimeRecords as R, sameRef, terminalCallStates, botRef, sessionRef, activeRunStates } from '../storage/runtime-records.mjs';

const isTerminalReceipt = (event, wait) => event?.type === 'call.receipt' && event.call_id === wait.call_id && terminalCallStates.has(event.status);

const callSettled = status => status !== 'unknown' && terminalCallStates.has(status);

const URGENT_EVENT_TYPES = new Set([
  'goal.gate_reached',
  'goal.gate_approved',
  'task.escalation',
  'task.audit',
  'task.alert',
  'session.alert',
  'execution.revoked',
]);

function routePriority(inbox, route) {
  const ev = route.event || inbox.event(route.event_id);
  if (ev?.type === 'message' && ev.author?.kind === 'user') return 0;
  if (ev && URGENT_EVENT_TYPES.has(ev.type)) return 1;
  return 2;
}

export async function dispatch(runtime, inbox, bot) {
  const snapshot = inbox.pending();
  const settled = new Set(snapshot.filter(route =>
    runtime.settledProgress(inbox, route) || runtime.deadWaitRoute(inbox, route) || runtime.deadPiInputRoute(inbox, route) ||
    (!route.wait_id && route.event.type !== 'pi.input' && route.run_id && inbox.run(route.run_id)?.state === 'stopped')));
  if (settled.size) runtime.discard(inbox, [...settled], 'cancelled');
  const pending = snapshot.filter(route => !settled.has(route));
  const unassigned = new Map();
  const fastReadBatches = new Map();
  for (const route of pending) {
    if (route.run_id) continue;
    if (!route.wait_id && route.event.type === 'message' && route.event.space?.kind === 'room' &&
        route.event.fallback_reason !== 'host_manual_fallback' &&
        !route.match_sources?.some(source => source.kind === 'unanswered_fallback')) {
      const observation = runtime.platform.deliveries.roomObservation(bot.id, route.event.space.id);
      if (observation && route.event.sequence <= (observation.through?.sequence ?? 0) &&
          route.match_sources?.some(source => source.kind === 'room_base')) {
        if (route.event.sequence > observation.start_sequence) {
          runtime.discard(inbox, [route], 'processed');
          continue;
        }
        if (route.match_sources.every(source => source.kind === 'room_base')) {
          runtime.discard(inbox, [route], 'cancelled');
          continue;
        }
      }
    }
    if (!route.wait_id && route.event.type === 'call.receipt') {
      const returns = inbox.list(R.route, 'event_id', route.event_id).filter(item => item.wait_id);
      if (returns.some(item => item.state === 'pending')) continue;
      if (returns.length) {
        runtime.discard(inbox, [route], returns.some(item => item.state === 'processed') ? 'processed' : 'access_revoked');
        continue;
      }
      if (runtime.targetPaused(route.event.target)) continue;
    }
    if (route.wait_id) {
      if (!runtime.routeReady(inbox, route)) continue;
      const wait = inbox.wait(route.wait_id);
      if (wait && inbox.canReturnToOwner(wait)) {
        inbox.associate(wait.run_id, [route]);
        continue;
      }
      const targetConversation = route.conversation_id ? inbox.conversation(route.conversation_id) : null;
      if (!targetConversation) continue;
      const space = targetConversation.space || route.event.space || botRef(bot.id);
      const related = { kind: 'conversation', id: targetConversation.id };
      const target = inbox.wait(route.wait_id)?.target;
      const session = target?.kind === 'session' && runtime.platform.executions.record(target);
      const receiptGroup = session ? workGroup(session) : recordKey(route.event.call_id);
      const key = recordKey(refKey(space), refKey(related), receiptGroup);
      if (!unassigned.has(key)) unassigned.set(key, { space, related, receiptGroup, routes: [] });
      unassigned.get(key).routes.push(route);
      continue;
    }
    if (runtime.pulseGlance?.needsPulseGlance(route)) {
      runtime.pulseGlance.enqueue(inbox, bot, route);
      continue;
    }
    if (runtime.fastRead?.needsFastRead(inbox, bot, route)) {
      const roomId = route.event.space.id;
      if (!fastReadBatches.has(roomId)) fastReadBatches.set(roomId, []);
      fastReadBatches.get(roomId).push(route);
      continue;
    }
    if (!route.wait_id && route.event.type === 'message' && route.event.space?.kind === 'room' &&
        route.event.fallback_reason !== 'host_manual_fallback') {
      const existingReply = runtime.findCompletedRoomReply(bot.id, route.event.space.id, route.event_id);
      if (existingReply) {
        const { event: _event, ...stored } = route;
        inbox.store.putRecord(R.route, { ...stored, state: 'processed', processed_at: now(), public_reply: existingReply });
        runtime.consumeDeliveries(inbox, [route.event_id]);
        continue;
      }
    }
    const space = route.event?.type === 'field.activate'
      ? (route.pulse_glance_mode === 'room' && route.event.roomId ? { kind: 'room', id: route.event.roomId } : botRef(bot.id))
      : (route.event.space || botRef(bot.id));
    const related = route.event.ref?.kind === 'conversation' ? route.event.ref : null;
    const key = recordKey(refKey(space), refKey(related));
    if (!unassigned.has(key)) unassigned.set(key, { space, related, routes: [] });
    unassigned.get(key).routes.push(route);
  }
  for (const [roomId, routes] of fastReadBatches) {
    if (runtime.platform.isRoomArchived?.(roomId)) {
      runtime.discard(inbox, routes, 'cancelled');
      continue;
    }
    if (!runtime.platform.canReadSpace(botRef(bot.id), { kind: 'room', id: roomId }, { actor: botRef(bot.id) })) {
      runtime.discard(inbox, routes, 'access_revoked');
      continue;
    }
    runtime.fastRead.enqueue(inbox, bot, roomId, routes);
  }
  for (const { space, routes, related, receiptGroup } of unassigned.values()) {
    if (space.kind === 'room' && runtime.platform.isRoomArchived?.(space.id)) {
      runtime.discard(inbox, routes, 'cancelled');
      continue;
    }
    if (space.kind === 'room' && !runtime.platform.canReadSpace(botRef(bot.id), space, { actor: botRef(bot.id) })) {
      runtime.discard(inbox, routes, 'access_revoked');
      continue;
    }
    const retained = related?.kind === 'conversation' ? inbox.conversation(related.id) : null;
    const conversations = inbox.list(R.conversation, 'space.id', space.id).filter(item => item.kind === 'room' && sameRef(item.space, space));
    const available = conversation => runtime.conversationActive(conversation);
    let conversation = retained ? (available(retained) ? retained : null) : conversations.reverse().find(available);
    if (!conversation && (retained || conversations.length)) continue;
    if (!conversation) conversation = runtime.register(inbox, inbox.putConversation({ id: randomUUID(), kind: 'room', space, owner: botRef(bot.id) }));
    const prioritized = routes
      .map((route, index) => ({ route, index, priority: routePriority(inbox, route) }))
      .sort((left, right) => left.priority - right.priority || left.index - right.index)
      .map(item => item.route);
    const newRoutes = prioritized.slice(0, 32);
    if (receiptGroup) {
      const acceptance = inbox.runsInStates([...activeRunStates], conversation.id).find(run => run.receipt_group === receiptGroup);
      if (acceptance) inbox.associate(acceptance.id, newRoutes);
      else inbox.createRun(conversation, newRoutes, { receipt_group: receiptGroup });
      continue;
    }
    const running = runtime.active.get(conversation.id);
    const retainedRun = conversation.kind !== 'room' && inbox.runsInStates(['suspended'], conversation.id)[0];
    const activePendingRoutes = running ? inbox.pending().filter(r => r.run_id === running.runId) : [];
    const handlingWork = running && conversation.kind === 'room' && (
      inbox.run(running.runId).receipt_group ||
      running.cycleOpenedSession === true ||
      activePendingRoutes.some(r => r.event?.type === 'call.receipt')
    );
    if (!handlingWork && running?.accepting && !running.signal.aborted && activePendingRoutes.length < 64)
      inbox.associate(running.runId, newRoutes);
    else if (!running && !runtime.starting.has(conversation.id) && !inbox.runsInStates(['pending','interrupted','retry'], conversation.id).length) {
      const waitingMainRun = conversation.kind === 'room' && !conversation.session_id
        ? inbox.runsInStates(['waiting'], conversation.id).find(r => !r.receipt_group)
        : null;
      if (waitingMainRun) {
        inbox.associate(waitingMainRun.id, newRoutes);
      } else if (retainedRun) {
        inbox.associate(retainedRun.id, newRoutes);
        inbox.putRun({ id: retainedRun.id, state: 'pending' });
      } else {
        const carried = [];
        const supersededRuns = [];
        if (conversation.kind === 'room') {
          for (const prior of inbox.runsInStates(['suspended'], conversation.id)) {
            if (prior.error?.code !== 'model_response_incomplete' || inbox.hasOpenWaits(prior.id)) continue;
            const priorPending = prior.route_ids
              .map(id => inbox.store.getRecord(R.route, id))
              .filter(route => route?.state === 'pending' && !route.wait_id && inbox.event(route.event_id)?.type === 'message');
            if (priorPending.length) {
              carried.push(...priorPending);
              supersededRuns.push(prior);
            }
          }
        }
        const combined = [...carried, ...newRoutes].filter((route, index, all) =>
          all.findIndex(other => other.id === route.id) === index);
        inbox.createRun(conversation, combined);
        for (const prior of supersededRuns) inbox.putRun({ id: prior.id, state: 'cancelled' });
      }
    }
  }

  for (const conversation of inbox.schedulableConversations()) {
    if (conversation.kind === 'material') continue;
    if (!runtime.registered(conversation)) runtime.register(inbox, conversation);
    if (runtime.active.has(conversation.id) || runtime.starting.has(conversation.id)) continue;
    if (!runtime.conversationActive(conversation)) continue;
    runtime.resumeAuthorizedRuns(inbox, conversation, bot);
    let runs = inbox.runsInStates([...activeRunStates], conversation.id);
    if (runs.length && conversation.kind === 'room' && conversation.space?.kind === 'room' &&
        runtime.platform.isRoomArchived?.(conversation.space.id)) {
      for (const run of runs) {
        inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'room_archived', message: 'Room is archived' } });
        runtime.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'cancelled');
      }
      continue;
    }
    if (runs.length && conversation.kind === 'room' && conversation.space?.kind === 'room' &&
        !runtime.platform.canReadSpace(botRef(bot.id), conversation.space)) {
      for (const run of runs) {
        inbox.putRun({ id: run.id, state: 'access_revoked' });
        runtime.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'access_revoked');
      }
      continue;
    }
    runs = runs.filter(run => !run.retry_at || Date.parse(run.retry_at) <= Date.now());
    const eligible = runs.find(run => run.state === 'waiting' && runtime.waitReady(inbox, run));
    let run = eligible || runs.find(run => run.state !== 'waiting');
    if (run && run.state === 'pending' && !run.receipt_group && !inbox.hasOpenWaits(run.id) &&
        conversation.kind === 'room' && Array.isArray(run.pending_event_ids) && run.pending_event_ids.length) {
      const pendingRoutes = inbox.pending().filter(route => route.run_id === run.id);
      const messageOnly = pendingRoutes.length > 0 && pendingRoutes.every(route => !route.wait_id && inbox.event(route.event_id)?.type === 'message');
      if (messageOnly && inbox.alreadyProcessed(run)) {
        inbox.putRun({ id: run.id, state: 'cancelled' });
        runtime.discard(inbox, pendingRoutes, 'processed');
        continue;
      }
    }
    if (!run) continue;
    runtime.launch(inbox, conversation, inbox.run(run.id), bot);
  }
}

export function waitReady(runtime, inbox, run) {
  const pending = run.route_ids.map(id => inbox.store.getRecord(R.route, id)).filter(route => route?.state === 'pending');
  if (pending.some(route => route.wait_id && runtime.routeReady(inbox, route))) return true;
  const conv = inbox.conversation(run.conversation_id);
  const isRoomMain = conv?.kind === 'room' && !conv.session_id && !run.receipt_group;
  if (isRoomMain && pending.some(route => !route.wait_id)) return true;
  const independent = Boolean(conv?.session_id);
  return pending.some(route => !route.wait_id && independent && inbox.event(route.event_id)?.type === 'pi.input') ||
    !inbox.hasOpenWaits(run.id) && pending.some(route => !route.wait_id);
}

export function routePaused(runtime, inbox, route) {
  const conversation = route.conversation_id && inbox.conversation(route.conversation_id);
  if (conversation && !runtime.conversationActive(conversation)) return true;
  const wait = route.wait_id && inbox.wait(route.wait_id);
  if (!wait) return false;
  const target = wait.target || runtime.localCallTarget(inbox, wait.call_id);
  if (!runtime.targetPaused(target)) return false;
  const event = inbox.event(route.event_id);
  return !conversation || !isTerminalReceipt(event, wait) || Boolean(event.target && !sameRef(target, event.target));
}

export function routeReady(runtime, inbox, route) {
  return !runtime.routePaused(inbox, route) && !runtime.supersededProgress(inbox, route);
}

export function supersededProgress(runtime, inbox, route) {
  const wait = route.wait_id && inbox.wait(route.wait_id);
  if (!wait) return false;
  const event = inbox.event(route.event_id);
  if (event?.type !== 'call.receipt' || event.call_id !== wait.call_id || isTerminalReceipt(event, wait)) return false;
  return callSettled(wait.status) || (wait.event_ids || []).some(id => {
    const receipt = inbox.event(id);
    if (!isTerminalReceipt(receipt, wait) || !callSettled(receipt.status)) return false;
    const sibling = inbox.store.getRecord(R.route, recordKey(id, wait.id));
    return sibling?.state === 'processed' || sibling?.state === 'pending' && !runtime.routePaused(inbox, sibling);
  });
}

export function settledProgress(runtime, inbox, route) {
  const wait = route.wait_id && inbox.wait(route.wait_id);
  if (!callSettled(wait?.status)) return false;
  const conversation = inbox.conversation(wait.conversation_id);
  return conversation && runtime.conversationActive(conversation) && runtime.supersededProgress(inbox, route);
}

export function deadWaitRoute(runtime, inbox, route) {
  const wait = route.wait_id && inbox.wait(route.wait_id);
  if (!wait) return false;
  const conversation = inbox.conversation(wait.conversation_id);
  if (!conversation?.session_id) return false;
  const parentSession = runtime.platform.executions.record(sessionRef(conversation.session_id));
  const parentDead = Boolean(parentSession && runtime.platform.executions.sessionOrAncestorClosed(parentSession));
  if (!parentDead && runtime.conversationActive(conversation)) return false;
  const call = runtime.platform.store.get('platform-calls', wait.call_id);
  const events = (wait.event_ids || []).map(id => inbox.event(id)).filter(Boolean);
  if (!runtime.conversationActive(conversation) && (call?.status === 'not_submitted' || events.some(event => event.status === 'not_submitted'))) return true;
  return Boolean(parentDead && (callSettled(call?.status) || events.some(event => callSettled(event.status))));
}

export function deadPiInputRoute(runtime, inbox, route) {
  if (route.wait_id || route.event?.type !== 'pi.input') return false;
  const conversation = route.conversation_id && inbox.conversation(route.conversation_id);
  const session = conversation?.session_id && runtime.platform.executions.record(sessionRef(conversation.session_id));
  if (!session || !runtime.platform.executions.sessionOrAncestorClosed(session)) return false;
  const input = route.event.call_id && inbox.store.getRecord(R.input, route.event.call_id);
  return Boolean(input && terminalCallStates.has(input.status) && input.receipt_pending === 'saved');
}

export function discard(runtime, inbox, routes, status) {
  const eventIds = [...new Set(routes.map(route => route.event_id))];
  if (status === 'access_revoked') for (const route of routes) {
    const event = route.event ?? inbox.event(route.event_id);
    if (event?.type === 'call.receipt') runtime.platform.executions.retainUndelivered(event, inbox.botId);
  }
  inbox.store.transaction(() => {
    for (const route of routes) {
      const { event, ...stored } = route;
      inbox.store.putRecord(R.route, { ...stored, state: status, processed_at: now() });
      if (status === 'access_revoked') inbox.settleWait(stored, status);
      else if (status === 'cancelled' && stored.wait_id) {
        const wait = inbox.wait(stored.wait_id);
        const resolvedEvent = wait && (event ?? inbox.event(stored.event_id));
        const call = wait && runtime.platform.store.get('platform-calls', wait.call_id);
        if (resolvedEvent && (isTerminalReceipt(resolvedEvent, wait) || callSettled(call?.status))) inbox.settleWait(stored, status);
      }
    }
  });
  runtime.consumeDeliveries(inbox, eventIds);
}

export function consumeDeliveries(runtime, inbox, eventIds) {
  for (const eventId of new Set(eventIds)) {
    for (const delivery of inbox.list(R.delivery, 'event_id', eventId)) runtime.syncDelivery(inbox, inbox.receipt(delivery.id));
  }
}

export function findCompletedRoomReply(runtime, botId, roomId, eventId) {
  const reply = runtime.platform.room.replyBy(roomId, botId, eventId);
  const call = reply?.callId && runtime.platform.store.get('platform-calls', reply.callId);
  if (!reply || call?.tool !== 'send' || call.status !== 'completed' || call.origin?.bot_id !== botId ||
      call.result?.message?.id !== reply.id) return null;
  return { message_id: reply.id, call_id: call.id };
}

export function reconcileRoomReply(runtime, inbox, event) {
  if (event?.type !== 'message' || event.space?.kind !== 'room') return;
  const route = inbox.store.getRecord(R.route, recordKey(event.id, 'observation'));
  if (!route || route.state !== 'pending' || !route.run_id) return;
  const run = inbox.run(route.run_id);
  if (!run || run.state !== 'suspended' || runtime.active.get(run.conversation_id)?.runId === run.id) return;
  const replied = runtime.findCompletedRoomReply(inbox.botId, event.space.id, event.id);
  if (replied) {
    inbox.store.putRecord(R.route, { ...route, state: 'processed', processed_at: now(), public_reply: replied });
    return;
  }
  if (run.error?.code === 'model_response_incomplete' && !inbox.hasOpenWaits(run.id)) {
    const seq = event.sequence ?? runtime.platform.room.messageRow?.get(event.id)?.sequence;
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

export function reconcileDeliveries(runtime, inbox) {
  for (const row of runtime.platform.deliveries.receivedByBot.all(inbox.botId)) {
    const delivery = JSON.parse(row.data);
    const ev = runtime.platform.deliveries.resolveEvent(delivery);
    if (ev) runtime.reconcileRoomReply(inbox, ev);
    const receipt = inbox.receipt(delivery.id);
    if (receipt?.revision === (delivery.revision ?? 1)) runtime.syncDelivery(inbox, receipt);
  }
}

export function syncDelivery(runtime, inbox, receipt) {
  if (!receipt?.accepted || (!receipt.processed && !receipt.waits.length)) return;
  const { delivery_id, event_id, revision, processed, waits, result_access } = receipt;
  runtime.platform.consumeDelivery(inbox.botId, delivery_id, { revision, processed, waits, result_access });
  if (processed === true) inbox.pruneSettledDelivery(delivery_id, event_id);
}
