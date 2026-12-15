import { keyOf } from './contract.mjs';
import { messageEvent } from '../chatroom/service.mjs';
import { wakeupRecords, wakeupRunRecords, deliveryRecords, roomBaseId, unique, platformAuthor, positionOf, deliveryRoomId, samePosition } from './delivery-records.mjs';

export function queueMessage(deliveryQueue, message) {
  if (message.senderId === 'user') deliveryQueue.noteRoomActivity(message.roomId, 'user_message', { messageId: message.id });
  else if (message.senderId && message.senderId !== 'system') deliveryQueue.noteRoomActivity(message.roomId, 'bot_message', { messageId: message.id });
  deliveryQueue.queueEvent(messageEvent(message));
}

export function countDue(deliveryQueue, base) {
  const { room, message_count } = base.rule;
  return deliveryQueue.chatroom().countedMessage(room, base.bot_id, base.observation.through?.sequence ?? 0, message_count);
}

export function observationMatch(deliveryQueue, base, event) {
  const { observation, bot_id, rule } = base;
  if (!base.enabled || !base.member_active || rule.room !== event.roomId ||
      event.author.id === bot_id || !deliveryQueue.canReadEvent(bot_id, event) ||
      event.sequence <= (observation.through?.sequence ?? 0)) return null;
  const reasons = [];
  const first = observation.first_user && event.author.kind === 'user';
  if (first) reasons.push('first_user');
  if (event.mentions?.includes(bot_id)) reasons.push('mention');
  if (event.replyAuthorId === bot_id) reasons.push('reply');
  if (rule.mode === 'all') reasons.push('all');
  if (!observation.pending && (!observation.first_user || first) && ['user','bot'].includes(event.author.kind) &&
      deliveryQueue.countDue(base)) reasons.push('message_count');
  if (!reasons.length) return null;
  if (first || !observation.pending) deliveryQueue.store.save(wakeupRecords, { id: base.id, observation: { ...observation,
    first_user: observation.first_user && !first, pending: observation.pending ?? positionOf(event) } });
  return { id: base.id, revision: base.revision, kind: rule.kind, generation: observation.generation, reasons };
}

export function queueDueObservation(deliveryQueue, base) {
  if (!base.enabled || base.observation.pending || base.observation.first_user) return;
  const due = deliveryQueue.countDue(base);
  if (!due) return;
  const event = messageEvent(due);
  const match = deliveryQueue.observationMatch(base, event);
  if (match) deliveryQueue.enqueue(base.bot_id, event, [match], []);
}

export function finishObservation(deliveryQueue, botId, roomId, result) {
  return deliveryQueue.store.transaction(() => {
    const id = roomBaseId(botId, roomId);
    const base = deliveryQueue.store.get(wakeupRecords, id);
    const state = deliveryQueue.roomObservation(botId, roomId);
    if (!state || state.generation !== result.generation) return false;
    if (state.checkpoint?.id === result.checkpoint.id) return true;
    if (!samePosition(state.through, result.from) || (state.checkpoint?.id ?? null) !== result.base_checkpoint)
      return (state.through?.sequence ?? 0) >= (result.through?.sequence ?? 0);
    const through = result.through ?? state.through;
    const pending = state.pending?.sequence > (through?.sequence ?? 0) ? state.pending : null;
    const observation = { ...state, through, pending, checkpoint: { id: result.checkpoint.id, run_id: result.checkpoint.run_id } };
    const saved = deliveryQueue.store.save(wakeupRecords, { id: base.id, observation });
    deliveryQueue.queueDueObservation(saved);
    return true;
  });
}

export function advanceObservationQuiet(deliveryQueue, botId, roomId, throughPos, eventIds = []) {
  return deliveryQueue.store.transaction(() => {
    const id = roomBaseId(botId, roomId);
    const base = deliveryQueue.store.get(wakeupRecords, id);
    const state = deliveryQueue.roomObservation(botId, roomId);
    if (!base || !state) return false;
    const currentSeq = state.through?.sequence ?? 0;
    const nextThrough = throughPos && throughPos.sequence > currentSeq ? throughPos : state.through;
    const nextSeq = nextThrough?.sequence ?? 0;
    const clearedPending = state.pending && (state.pending.sequence <= nextSeq || eventIds.includes(state.pending.id));
    const pending = clearedPending ? null : state.pending;
    if (nextThrough === state.through && pending === state.pending) return false;
    deliveryQueue.store.save(wakeupRecords, { id: base.id, observation: { ...state, through: nextThrough, pending } });
    return true;
  });
}

export function releaseSuspendedObservation(deliveryQueue, botId, roomId, eventIds) {
  const state = deliveryQueue.roomObservation(botId, roomId);
  if (state?.pending && eventIds.includes(state.pending.id)) deliveryQueue.store.save(wakeupRecords, {
    id: roomBaseId(botId, roomId), observation: { ...state, pending: null } });
}

export function recordWakeupRun(deliveryQueue, wakeup, event, { scheduledAt = null, misfired = false } = {}) {
  if (!wakeup || wakeup.rule?.kind === 'room_base') return null;
  const nowIso = new Date().toISOString();
  const id = keyOf('wakeup_run', wakeup.id, event.id);
  if (deliveryQueue.store.get(wakeupRunRecords, id)) return deliveryQueue.store.get(wakeupRunRecords, id);
  return deliveryQueue.store.save(wakeupRunRecords, {
    id,
    wakeup_id: wakeup.id,
    event_id: event.id,
    bot_id: wakeup.bot_id,
    kind: wakeup.rule.kind,
    space: event.space || null,
    scheduled_at: scheduledAt,
    enqueued_at: nowIso,
    consumed_at: null,
    outcome: 'pending',
    outcome_ref: null,
    error: null,
    ...(misfired ? { misfired: true } : {}),
  });
}

export function recordWakeupOutcome(deliveryQueue, eventId, botId, { outcome, outcome_ref = null, error = null } = {}) {
  const nowIso = new Date().toISOString();
  let updated = 0;
  for (const run of deliveryQueue.store.list(wakeupRunRecords)) {
    if (run.event_id !== eventId || (botId && run.bot_id !== botId)) continue;
    if (run.outcome !== 'pending' && outcome === 'quiet_no_action') continue;
    deliveryQueue.store.save(wakeupRunRecords, {
      id: run.id,
      consumed_at: run.consumed_at || nowIso,
      outcome,
      ...(outcome_ref ? { outcome_ref } : {}),
      ...(error ? { error } : {}),
    });
    updated++;
  }
  if (updated) deliveryQueue.emit('wakeup');
  return updated;
}

export function queueEvent(deliveryQueue, event, waits = [], matchWakeups = true, excludedBotId) {
  if (event.roomId && deliveryQueue.store.get('rooms', event.roomId)?.archivedAt) {
    matchWakeups = false;
  }
  if (event.type === 'work.tool' && event.roomId) {
    deliveryQueue.noteRoomActivity(event.roomId, 'tool_progress');
  }
  const chainPaused = event.type === 'message' && event.author?.kind === 'bot' && event.roomId &&
    deliveryQueue.roomChainState(event.roomId).paused === true;
  const byBot = new Map();
  const matchedWakeups = [];
  const entry = id => {
    if (!byBot.has(id)) byBot.set(id, { matches: [], waits: [] });
    return byBot.get(id);
  };
  for (const wait of waits) entry(wait.bot_id).waits.push(wait);
  for (const wakeup of matchWakeups ? deliveryQueue.store.list(wakeupRecords) : []) {
    if (wakeup.bot_id === excludedBotId) continue;
    const targetBot = deliveryQueue.store.get('platform-bots', wakeup.bot_id);
    if (!targetBot || !targetBot.enabled || targetBot.archivedAt) continue;
    if (chainPaused && wakeup.rule?.kind === 'room_base') continue;
    if (wakeup.observation && event.type === 'message') {
      const match = deliveryQueue.observationMatch(wakeup, event);
      if (match) entry(wakeup.bot_id).matches.push(match);
      continue;
    }
    if (!deliveryQueue.matches(wakeup, event)) continue;
    try { if (!deliveryQueue.canReadEvent(wakeup.bot_id, event)) continue; }
    catch { /* Delivery will recheck access before the event reaches an inbox. */ }
    entry(wakeup.bot_id).matches.push({ id: wakeup.id, revision: wakeup.revision, kind: wakeup.rule.kind });
    if (wakeup.rule.kind !== 'room_base') matchedWakeups.push(wakeup);
  }
  const existing = deliveryQueue.deliveriesFor(event.id);
  if (event.type !== 'message' && !deliveryQueue.store.get('platform-events', event.id)) deliveryQueue.store.save('platform-events', event);
  for (const wakeup of matchedWakeups) deliveryQueue.recordWakeupRun(wakeup, event);
  for (const [botId, links] of byBot) deliveryQueue.enqueue(botId, event, links.matches, links.waits, existing);
  return byBot.size;
}

export function enqueue(deliveryQueue, botId, event, matches, waits, deliveries = deliveryQueue.deliveriesFor(event.id)) {
  if (event.type !== 'message' && !deliveryQueue.store.get('platform-events', event.id)) {
    deliveryQueue.store.save('platform-events', event);
  }
  const previous = deliveries.find(item => item.bot_id === botId && item.event_id === event.id);
  const match_sources = unique([...(previous?.match_sources || []), ...matches], item => keyOf(item.id, item.revision, item.kind));
  const wait_refs = unique([...(previous?.wait_refs || []), ...waits], item => item.id);
  if (previous && match_sources.length === (previous.match_sources?.length || 0) && wait_refs.length === (previous.wait_refs?.length || 0)) return previous;
  const roomId = deliveryRoomId(event);
  const saved = deliveryQueue.store.save(deliveryRecords, {
    id: previous?.id ?? keyOf('delivery', botId, event.id),
    bot_id: botId,
    event_id: event.id,
    event_type: event.type,
    ...(roomId ? { room_id: roomId } : {}),
    ...(event.task_id ? { task_id: event.task_id } : {}),
    ...(event.parent_task_id ? { parent_task_id: event.parent_task_id } : {}),
    ...(event.target ? { target: event.target } : {}),
    ...(event.session_id ? { session_id: event.session_id } : {}),
    ...(event.origin_room ? { origin_room: event.origin_room } : {}),
    ...(event.owner_conversation_id ? { owner_conversation_id: event.owner_conversation_id } : {}),
    ...(event.status ? { event_status: event.status } : {}),
    ...(event.result_position ? { result_position: event.result_position } : {}),
    ...(event.fallback_reason ? { fallback_reason: event.fallback_reason } : {}),
    ...(event.fallback_guidance ? { fallback_guidance: event.fallback_guidance } : {}),
    match_sources,
    wait_refs,
    revision: (previous ? previous.revision ?? 1 : 0) + 1,
    status: 'pending',
    received_at: null,
    processed_at: null,
    sent_wait_access: null,
    retry_at: null,
    retry_count: 0,
  });
  deliveryQueue.onEnqueue?.();
  return saved;
}

export function tickTime(deliveryQueue) {
  deliveryQueue.store.transaction(() => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    for (const row of deliveryQueue.dueWakeups.all(now)) {
      const wakeup = JSON.parse(row.data);
      const { bot_id, rule } = wakeup;
      const scheduledMs = wakeup.next_due;
      const scheduledIso = new Date(scheduledMs).toISOString();
      if (rule.expires_at && Number.isFinite(Date.parse(rule.expires_at)) && Date.parse(rule.expires_at) <= now) {
        deliveryQueue.store.save(wakeupRecords, { id: wakeup.id, enabled: false, archived: true, next_due: null, disabled_reason: 'expired' });
        continue;
      }
      const next_due = rule.interval_ms ? scheduledMs + (Math.floor((now - scheduledMs) / rule.interval_ms) + 1) * rule.interval_ms : null;
      const targetBot = deliveryQueue.store.get('platform-bots', bot_id);
      if (!targetBot || !targetBot.enabled || targetBot.archivedAt) {
        deliveryQueue.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
        continue;
      }
      if (rule.scope?.kind === 'room' && deliveryQueue.store.get('rooms', rule.scope.id)?.archivedAt) {
        deliveryQueue.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
        continue;
      }
      if (rule.scope && !deliveryQueue.canReadReference(rule.scope, { actor: { kind: 'bot', id: bot_id } })) {
        deliveryQueue.store.save(wakeupRecords, {
          id: wakeup.id,
          enabled: false,
          next_due: null,
          disabled_reason: 'scope_unavailable',
          disabled_at: nowIso,
          revision: (wakeup.revision || 0) + 1,
        });
        deliveryQueue.emit('wakeup', { id: wakeup.id, disabled_reason: 'scope_unavailable' });
        continue;
      }
      // Built-in minimal misfire policy: recurring skips missed cycles and records stats; one-shot fires once marked misfired.
      if (rule.interval_ms) {
        const lagMs = now - scheduledMs;
        const graceMs = Math.min(60000, rule.interval_ms);
        if (lagMs > graceMs) {
          const skipped = Math.floor(lagMs / rule.interval_ms) + 1;
          deliveryQueue.store.save(wakeupRecords, {
            id: wakeup.id,
            next_due,
            last_misfired_at: nowIso,
            skipped_count: (wakeup.skipped_count || 0) + skipped,
          });
          continue;
        }
      }
      const misfired = !rule.interval_ms && (now - scheduledMs) > 5000;
      const space = rule.scope?.kind === 'room' || rule.scope?.kind === 'bot' ? rule.scope : { kind: 'bot', id: bot_id };
      if (space.kind === 'room') deliveryQueue.noteRoomActivity(space.id, 'wakeup_time');
      const event = deliveryQueue.store.save('platform-events', {
        id: keyOf('time', wakeup.id, scheduledMs),
        kind: 'event',
        type: 'wakeup.time',
        author: platformAuthor,
        bot_id,
        space,
        ref: rule.scope || null,
        time: scheduledIso,
        scheduled_at: scheduledIso,
        ...(typeof rule.note === 'string' && rule.note.trim() ? { note: rule.note.trim().slice(0, 400) } : {}),
        ...(misfired ? { misfired: true } : {}),
      });
      deliveryQueue.recordWakeupRun(wakeup, event, { scheduledAt: scheduledIso, misfired });
      deliveryQueue.enqueue(bot_id, event, [{ id: wakeup.id, revision: wakeup.revision, kind: 'time' }], []);
      deliveryQueue.store.save(wakeupRecords, {
        id: wakeup.id,
        next_due,
        last_event_id: event.id,
        ...(!rule.interval_ms ? { enabled: false, archived: true } : {}),
      });
    }
  });
}
