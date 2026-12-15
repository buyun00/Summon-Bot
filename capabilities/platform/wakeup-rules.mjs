import { randomUUID } from 'node:crypto';
import { assertRevision, idOf, identity, reject, sameIdentity, sameRef } from './contract.mjs';
import { wakeupRecords, roomBaseId, platformAuthor, publicWakeup, dedupeKeyFor } from './delivery-records.mjs';

export function ensureBase(deliveryQueue, botId, roomId) {
  const id = roomBaseId(botId, roomId);
  const previous = deliveryQueue.store.get(wakeupRecords, id);
  const active = previous && previous.member_active !== false;
  if (active && !previous.observation && previous.rule?.mode === 'all') return previous;
  const rule = { kind: 'room_base', room: roomId, mode: 'all' };
  return deliveryQueue.store.save(wakeupRecords, { id, bot_id: botId, rule, dedupe_key: id,
    observation: null,
    member_active: true, enabled: active ? previous.enabled : true, revision: (previous?.revision ?? 0) + 1 });
}

export function syncObserverMemberships(deliveryQueue, botId) {
  for (const room of deliveryQueue.store.list('rooms')) {
    if (room.mode !== 'group') continue;
    for (const member of room.members) {
      if (member === 'user' || botId && member !== botId) continue;
      deliveryQueue.ensureBase(member, room.id);
    }
  }
}

export function roomObservation(deliveryQueue, botId, roomId) {
  if (!deliveryQueue.roomMembers(roomId).includes(botId)) return null;
  const base = deliveryQueue.store.get(wakeupRecords, roomBaseId(botId, roomId));
  return base?.member_active && base.observation ? base.observation : null;
}

export function removeBase(deliveryQueue, botId, roomId) {
  const id = roomBaseId(botId, roomId);
  const wakeup = deliveryQueue.store.get(wakeupRecords, id);
  if (wakeup?.member_active !== false) {
    deliveryQueue.store.save(wakeupRecords, { id, bot_id: botId, rule: wakeup?.rule ?? { kind: 'room_base', room: roomId, mode: 'all' },
      member_active: false, enabled: false, observation: null, revision: (wakeup?.revision ?? 0) + 1 });
  }
  for (const row of deliveryQueue.pendingDeliveries.all()) {
    const delivery = JSON.parse(row.data);
    if (delivery.bot_id === botId && delivery.room_id === roomId && !delivery.wait_refs?.length && delivery.status === 'pending') {
      deliveryQueue.dequeueDelivery(delivery, 'access_revoked');
    }
  }
}

export function canManage(deliveryQueue, botId, actor) { return deliveryQueue.manager.canConfigure(actor, deliveryQueue.manager.get(botId)); }

export function ruleUsable(deliveryQueue, rule, botId) {
  return (!rule.room || deliveryQueue.roomMembers(rule.room).includes(botId));
}

export function recentRunsFor(deliveryQueue, wakeupId) {
  return deliveryQueue.wakeupRunsByRule.all(wakeupId).map(row => JSON.parse(row.data));
}

export function list(deliveryQueue, context, scope) {
  return deliveryQueue.store.list(wakeupRecords).filter(wakeup => {
    const bot = deliveryQueue.store.get('platform-bots', wakeup.bot_id);
    if (!bot || wakeup.member_active === false ||
        wakeup.observation && !deliveryQueue.roomMembers(wakeup.rule.room).includes(context.actor.id) ||
        !deliveryQueue.ruleUsable(wakeup.rule, wakeup.bot_id) || !deliveryQueue.manager.canConfigure(context.actor, bot)) return false;
    if (scope?.kind === 'bot') return wakeup.bot_id === scope.id;
    if (scope?.kind === 'room') return wakeup.rule.room === scope.id || sameRef(wakeup.rule.scope, scope);
    return !scope;
  }).map(wakeup => publicWakeup(wakeup, wakeup.rule.kind === 'room_base' ? undefined : deliveryQueue.recentRunsFor(wakeup.id)));
}

export function cancelRulePendingDeliveries(deliveryQueue, wakeupId, botId, reason = 'wakeup_updated') {
  let cancelled = 0;
  for (const row of deliveryQueue.pendingDeliveries.all()) {
    const delivery = JSON.parse(row.data);
    if (delivery.bot_id !== botId || delivery.status !== 'pending' || delivery.wait_refs?.length) continue;
    const sources = delivery.match_sources || [];
    if (!sources.length || !sources.every(src => src.id === wakeupId)) continue;
    deliveryQueue.dequeueDelivery(delivery, 'cancelled');
    cancelled++;
  }
  return cancelled;
}

function validateWakeup(deliveryQueue, args, context, botId, current) {
  const rule = { ...(args.event_or_time || current.rule) };
  const targetContext = { actor: { kind: 'bot', id: botId } };
  for (const ref of [rule.scope, rule.ref].filter(Boolean)) {
    if (!deliveryQueue.canReadReference(ref, context) || !deliveryQueue.canReadReference(ref, targetContext)) reject('wakeup_forbidden', 'Wakeup reference is unavailable', 403);
  }
  if (rule.kind === 'event' && rule.type === 'work.tool' && rule.ref) {
    if (rule.ref.kind === 'event') {
      const anchor = deliveryQueue.store.get('platform-events', rule.ref.id);
      if (anchor?.type !== 'work.tool' || rule.room && idOf(rule.room, 'room') !== anchor.roomId)
        reject('invalid_wakeup', 'Select a published work.tool event in the work Room');
      rule.room ??= anchor.roomId;
    } else if (!['session', 'call'].includes(rule.ref.kind)) {
      reject('invalid_wakeup', 'Select a published work.tool event, its session, or its call');
    }
  }
  if (rule.room) {
    rule.room = idOf(rule.room, 'room');
    if (!deliveryQueue.roomMembers(rule.room).includes(context.actor.id) || !deliveryQueue.ruleUsable(rule, botId)) {
      reject('wakeup_forbidden', 'Room membership is required for this Wakeup', 403);
    }
  }
  if (rule.author) rule.author = rule.author === 'platform' || sameIdentity(rule.author, platformAuthor) ? platformAuthor : identity(rule.author);
  if (current && (current.rule.kind !== rule.kind || rule.kind === 'room_base' && current.rule.room !== rule.room)) {
    reject('wakeup_conflict', 'Wakeup category and its base Room are fixed', 409);
  }
  const at = rule.kind === 'time' ? Date.parse(rule.at) : null;
  if (at !== null && !Number.isFinite(at)) reject('invalid_wakeup', 'Specify a valid time for this Wakeup');
  if (rule.kind === 'time' && !current && at < Date.now() - 5000) {
    reject('invalid_wakeup', 'Specify a future timestamp for a new time Wakeup');
  }
  return { rule, at };
}

function boundTaskId(deliveryQueue, args, context, botId, current, rule, scopeRoomId) {
  let taskId = current?.task_id ?? null;
  if (args.task_id !== undefined) {
    taskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
  } else if (!current && rule.kind === 'time' && scopeRoomId && context.actor?.kind === 'bot') {
    const activeTasks = deliveryQueue.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND json_extract(data,'$.room_id')=? AND json_extract(data,'$.status') IN ('active','pending_verify')
      ORDER BY created_at DESC, rowid DESC`).all(scopeRoomId).map(row => JSON.parse(row.data));
    const owned = activeTasks.filter(t => t.owner_bot_id === botId);
    if (owned.length === 1) taskId = owned[0].id;
    else if (activeTasks.length === 1) taskId = activeTasks[0].id;
  }
  return taskId;
}

export function set(deliveryQueue, args, context, callId) {
  const botId = idOf(args.bot, 'bot');
  const bot = deliveryQueue.manager.get(botId);
  if (!deliveryQueue.canManage(botId, context.actor)) {
    reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
  }
  if (context.session) reject('wakeup_forbidden', 'This Session has no Bot subscription configuration authority', 403);
  const current = args.id ? deliveryQueue.store.get(wakeupRecords, args.id) : null;
  if (args.id !== undefined && (!current || current.bot_id !== botId || current.member_active === false))
    reject('wakeup_not_found', 'Use an existing wakeup ID and revision to edit. Omit both when creating a wakeup.', 404);
  if (current) assertRevision(current.revision, args.revision);
  else if (args.revision !== undefined) assertRevision(null, args.revision);
  if (!args.event_or_time && (!current || args.enabled === undefined)) reject('invalid_wakeup', 'Specify a Wakeup rule or change enabled');
  const { rule, at } = validateWakeup(deliveryQueue, args, context, botId, current);
  const dedupe_key = dedupeKeyFor(botId, rule, at);
  if (!current && rule.kind !== 'room_base') {
    const existing = deliveryQueue.store.list(wakeupRecords).find(w =>
      w.bot_id === botId && w.member_active !== false && w.archived !== true && w.dedupe_key === dedupe_key);
    if (existing) {
      return { ...publicWakeup(existing, deliveryQueue.recentRunsFor(existing.id)), reused: true };
    }
  }

  const id = current?.id || (rule.kind === 'room_base' ? roomBaseId(botId, rule.room) : callId);
  const duplicate = !current && deliveryQueue.store.get(wakeupRecords, id);
  if (duplicate) assertRevision(duplicate.revision, args.revision);
  if (rule.kind === 'room_base') {
    if (rule.message_count !== undefined && (!current?.observation || !Number.isSafeInteger(rule.message_count) || rule.message_count < 1))
      reject('invalid_wakeup', 'Use a positive message count for an EggBot in a group Room');
    if (current?.observation) rule.message_count ??= current.rule.message_count;
  }
  const next_due = args.event_or_time ? at : current.next_due;
  const enabled = args.enabled ?? current?.enabled ?? true;
  if (rule.kind === 'time' && enabled && next_due === null) reject('wakeup_time_required', 'Set the next time for an expired Wakeup', 409);
  const restart = current?.observation && !current.enabled && args.enabled === true;
  const scopeRoomId = rule.room || (rule.scope?.kind === 'room' ? rule.scope.id : null);
  const taskId = boundTaskId(deliveryQueue, args, context, botId, current, rule, scopeRoomId);
  const saved = deliveryQueue.store.save(wakeupRecords, {
    id, bot_id: botId, rule, dedupe_key, next_due,
    ...(taskId ? { task_id: taskId } : {}),
    ...(restart && { observation: { generation: randomUUID(), ...deliveryQueue.chatroom().observationStart(rule.room, botId) } }),
    enabled,
    archived: false,
    disabled_reason: enabled ? null : (current?.disabled_reason ?? null),
    created_by: current?.created_by ?? context.actor,
    updated_by: context.actor,
    source_call_id: current?.source_call_id ?? callId ?? null,
    revision: (current?.revision || 0) + 1,
    member_active: true,
  });
  if (current && (!saved.enabled || args.event_or_time)) {
    deliveryQueue.cancelRulePendingDeliveries(saved.id, botId, !saved.enabled ? 'wakeup_disabled' : 'wakeup_updated');
  }
  if (saved.observation && saved.enabled) deliveryQueue.queueDueObservation(saved);
  if (rule.kind === 'time' && scopeRoomId) deliveryQueue.emit('room', { id: scopeRoomId });
  return publicWakeup(saved, saved.rule.kind === 'room_base' ? undefined : deliveryQueue.recentRunsFor(saved.id));
}

export function remove(deliveryQueue, id, revision, context) {
  const current = deliveryQueue.store.get(wakeupRecords, id);
  if (!current || current.member_active === false) reject('wakeup_not_found', 'Wakeup not found', 404);
  if (!deliveryQueue.canManage(current.bot_id, context.actor)) reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
  if (current.rule?.kind === 'room_base') reject('wakeup_conflict', 'Room base subscription cannot be deleted', 409);
  if (revision !== undefined) assertRevision(current.revision, revision);
  deliveryQueue.store.transaction(() => {
    deliveryQueue.cancelRulePendingDeliveries(current.id, current.bot_id, 'wakeup_deleted');
    deliveryQueue.store.remove(wakeupRecords, current.id);
  });
  deliveryQueue.emit('wakeup', { id: current.id, deleted: true });
  const removedRoomId = current.rule?.room || (current.rule?.scope?.kind === 'room' ? current.rule.scope.id : null);
  if (removedRoomId) deliveryQueue.emit('room', { id: removedRoomId });
  return { id: current.id, deleted: true };
}

export function matches(deliveryQueue, wakeup, event) {
  const { rule, bot_id } = wakeup;
  if (!wakeup.enabled || wakeup.member_active === false || wakeup.archived === true || rule.kind === 'time' || !deliveryQueue.ruleUsable(rule, bot_id)) return false;
  if (event.type === 'message' && event.author.id === bot_id && event.author.kind === 'bot') return false;
  if (rule.kind === 'room_base') {
    return event.type === 'message' && event.roomId === rule.room && (rule.mode === 'all' ||
      event.mentions?.includes(bot_id) || event.replyAuthorId === bot_id);
  }
  return rule.type === event.type && (!rule.room || event.roomId === rule.room || sameRef(event.space, { kind: 'room', id: rule.room })) &&
    (!rule.author || sameIdentity(event.author, rule.author)) && (!rule.ref || deliveryQueue.matchesEventRef(rule.ref, event));
}

export function matchesEventRef(deliveryQueue, ref, event) {
  if (event.type !== 'work.tool') return sameRef(ref, event.ref || event.target);
  if (ref.kind !== 'event') return sameRef(ref, event.execution) || sameRef(ref, event.call_ref);
  const anchor = deliveryQueue.store.get('platform-events', ref.id);
  return anchor?.type === 'work.tool' && sameRef(anchor.space, event.space) && sameRef(anchor.execution, event.execution);
}
