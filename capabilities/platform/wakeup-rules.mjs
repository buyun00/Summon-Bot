import { assertRevision, idOf, identity, reject, sameIdentity, sameRef } from './contract.mjs';
import { wakeupRecords, roomBaseId, roomMembers, platformAuthor, publicWakeup, dedupeKeyFor } from './delivery-records.mjs';

const ROOM_SCOPED_EVENT_TYPES = new Set(['message', 'work.tool', 'file.revised', 'call.receipt']);

function ruleUsable(store, rule, botId) {
  if (rule.room && !roomMembers(store, rule.room).includes(botId)) return false;
  if (rule.scope?.kind === 'room' && !roomMembers(store, rule.scope.id).includes(botId)) return false;
  return true;
}

function matchesEventRef(store, ref, event) {
  if (event.type !== 'work.tool') return sameRef(ref, event.ref || event.target);
  if (ref.kind !== 'event') return sameRef(ref, event.execution) || sameRef(ref, event.call_ref);
  const anchor = store.get('platform-events', ref.id);
  return anchor?.type === 'work.tool' && sameRef(anchor.space, event.space) && sameRef(anchor.execution, event.execution);
}

function validateWakeup(store, canReadReference, args, context, botId, current) {
  const rule = { ...(args.event_or_time || current.rule) };
  const targetContext = { actor: { kind: 'bot', id: botId } };
  for (const ref of [rule.scope, rule.ref].filter(Boolean)) {
    if (!canReadReference(ref, context) || !canReadReference(ref, targetContext)) reject('wakeup_forbidden', 'Wakeup reference is unavailable', 403);
  }
  if (rule.kind === 'event' && rule.type === 'work.tool' && rule.ref) {
    if (rule.ref.kind === 'event') {
      const anchor = store.get('platform-events', rule.ref.id);
      if (anchor?.type !== 'work.tool' || rule.room && idOf(rule.room, 'room') !== anchor.roomId)
        reject('invalid_wakeup', 'Select a published work.tool event in the work Room');
      rule.room ??= anchor.roomId;
    } else if (!['session', 'call'].includes(rule.ref.kind)) {
      reject('invalid_wakeup', 'Select a published work.tool event, its session, or its call');
    }
  }
  if (rule.room) {
    rule.room = idOf(rule.room, 'room');
    const targetRoom = store.get('rooms', rule.room);
    if (!targetRoom) reject('wakeup_forbidden', 'Room is unavailable for this Wakeup', 403);
    if (targetRoom.archivedAt) reject('room_archived', 'Cannot configure a Wakeup on an archived Room', 409);
    if ((context.actor.kind !== 'user' && !roomMembers(store, rule.room).includes(context.actor.id)) || !ruleUsable(store, rule, botId)) {
      reject('wakeup_forbidden', 'Room membership is required for this Wakeup', 403);
    }
  }
  if (rule.scope?.kind === 'room') {
    const scopeRoom = store.get('rooms', rule.scope.id);
    if (!scopeRoom) reject('wakeup_forbidden', 'Scope Room is unavailable for this Wakeup', 403);
    if (scopeRoom.archivedAt) reject('room_archived', 'Cannot configure a Wakeup scoped to an archived Room', 409);
    if ((context.actor.kind !== 'user' && !roomMembers(store, rule.scope.id).includes(context.actor.id)) || !ruleUsable(store, rule, botId)) {
      reject('wakeup_forbidden', 'Room membership is required for this Wakeup scope', 403);
    }
  }
  if (rule.kind === 'event' && ROOM_SCOPED_EVENT_TYPES.has(rule.type) && !rule.room && !rule.scope && !rule.ref) {
    reject('invalid_wakeup', 'Room-scoped event Wakeups require an explicit room, scope, or target ref binding');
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

function boundTaskId(store, args, context, botId, current, rule, scopeRoomId) {
  let taskId = current?.task_id ?? null;
  if (args.task_id !== undefined) {
    taskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
  } else if (!current && rule.kind === 'time' && scopeRoomId && context.actor?.kind === 'bot') {
    const activeTasks = store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND json_extract(data,'$.room_id')=? AND json_extract(data,'$.status') IN ('active','pending_verify')
      ORDER BY created_at DESC, rowid DESC`).all(scopeRoomId).map(row => JSON.parse(row.data));
    const owned = activeTasks.filter(t => t.owner_bot_id === botId);
    if (owned.length === 1) taskId = owned[0].id;
    else if (activeTasks.length === 1) taskId = activeTasks[0].id;
  }
  return taskId;
}

export class WakeupRules {
  constructor({ store, emit, getBot, canConfigure, canReadReference, observations, recentRunsFor, cancelRulePendingDeliveries }) {
    this.store = store;
    this.emit = emit;
    this.getBot = getBot;
    this.canConfigure = canConfigure;
    this.canReadReference = canReadReference;
    this.observations = observations;
    this.recentRunsFor = recentRunsFor;
    this.cancelRulePendingDeliveries = cancelRulePendingDeliveries;
  }

  canManage(botId, actor) {
    return this.canConfigure(actor, this.getBot(botId));
  }

  list(context, scope) {
    return this.store.list(wakeupRecords).filter(wakeup => {
      const bot = this.store.get('platform-bots', wakeup.bot_id);
      if (!bot || wakeup.member_active === false ||
          wakeup.observation && !roomMembers(this.store, wakeup.rule.room).includes(context.actor.id) ||
          !ruleUsable(this.store, wakeup.rule, wakeup.bot_id) || !this.canConfigure(context.actor, bot)) return false;
      if (scope?.kind === 'bot') return wakeup.bot_id === scope.id;
      if (scope?.kind === 'room') return wakeup.rule.room === scope.id || sameRef(wakeup.rule.scope, scope);
      return !scope;
    }).map(wakeup => publicWakeup(wakeup, wakeup.rule.kind === 'room_base' ? undefined : this.recentRunsFor(wakeup.id)));
  }

  set(args, context, callId) {
    const botId = idOf(args.bot, 'bot');
    this.getBot(botId);
    if (!this.canManage(botId, context.actor)) {
      reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
    }
    if (context.session) reject('wakeup_forbidden', 'This Session has no Bot subscription configuration authority', 403);
    const current = args.id ? this.store.get(wakeupRecords, args.id) : null;
    if (args.id !== undefined && (!current || current.bot_id !== botId || current.member_active === false))
      reject('wakeup_not_found', 'Use an existing wakeup ID and revision to edit. Omit both when creating a wakeup.', 404);
    if (current) assertRevision(current.revision, args.revision);
    else if (args.revision !== undefined) assertRevision(null, args.revision);
    if (!args.event_or_time && (!current || args.enabled === undefined)) reject('invalid_wakeup', 'Specify a Wakeup rule or change enabled');
    const { rule, at } = validateWakeup(this.store, this.canReadReference, args, context, botId, current);
    const dedupe_key = dedupeKeyFor(botId, rule, at);
    if (!current && rule.kind !== 'room_base') {
      const existing = this.store.list(wakeupRecords).find(w =>
        w.bot_id === botId && w.member_active !== false && w.archived !== true && w.dedupe_key === dedupe_key);
      if (existing) {
        return { ...publicWakeup(existing, this.recentRunsFor(existing.id)), reused: true };
      }
    }

    const id = current?.id || (rule.kind === 'room_base' ? roomBaseId(botId, rule.room) : callId);
    const duplicate = !current && this.store.get(wakeupRecords, id);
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
    const taskId = boundTaskId(this.store, args, context, botId, current, rule, scopeRoomId);
    const saved = this.store.save(wakeupRecords, {
      id, bot_id: botId, rule, dedupe_key, next_due,
      ...(taskId ? { task_id: taskId } : {}),
      ...(restart && { observation: this.observations.start(rule.room, botId) }),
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
      this.cancelRulePendingDeliveries(saved.id, botId);
    }
    if (saved.observation && saved.enabled) this.observations.queueDueObservation(saved);
    if (rule.kind === 'time' && scopeRoomId) this.emit('room', { id: scopeRoomId });
    return publicWakeup(saved, saved.rule.kind === 'room_base' ? undefined : this.recentRunsFor(saved.id));
  }

  remove(id, revision, context) {
    const current = this.store.get(wakeupRecords, id);
    if (!current || current.member_active === false) reject('wakeup_not_found', 'Wakeup not found', 404);
    if (!this.canManage(current.bot_id, context.actor)) reject('wakeup_forbidden', 'Wakeup changes are unavailable for this Bot', 403);
    if (current.rule?.kind === 'room_base') reject('wakeup_conflict', 'Room base subscription cannot be deleted', 409);
    if (revision !== undefined) assertRevision(current.revision, revision);
    this.store.transaction(() => {
      this.cancelRulePendingDeliveries(current.id, current.bot_id);
      this.store.remove(wakeupRecords, current.id);
    });
    this.emit('wakeup', { id: current.id, deleted: true });
    const removedRoomId = current.rule?.room || (current.rule?.scope?.kind === 'room' ? current.rule.scope.id : null);
    if (removedRoomId) this.emit('room', { id: removedRoomId });
    return { id: current.id, deleted: true };
  }

  matches(wakeup, event) {
    const { rule, bot_id } = wakeup;
    if (!wakeup.enabled || wakeup.member_active === false || wakeup.archived === true || rule.kind === 'time' || !ruleUsable(this.store, rule, bot_id)) return false;
    const isCrossRoomKickoff = Boolean(
      event.type === 'message'
      && event.room_kickoff === true
      && (!event.handoff_source_room_id || event.handoff_source_room_id !== event.roomId),
    );
    if (event.type === 'message' && event.author.id === bot_id && event.author.kind === 'bot' && !isCrossRoomKickoff) return false;
    if (rule.kind === 'room_base') {
      if (event.type !== 'message' || event.roomId !== rule.room) return false;
      if (event.directed === true && Array.isArray(event.mentions) && event.mentions.length) {
        return event.mentions.includes(bot_id);
      }
      return rule.mode === 'all' || event.mentions?.includes(bot_id) || event.replyAuthorId === bot_id;
    }
    if (rule.type !== event.type) return false;
    if (rule.author && !sameIdentity(event.author, rule.author)) return false;
    const eventRoomId = event.roomId || (event.space?.kind === 'room' ? event.space.id : null);
    if (eventRoomId && this.store.get('rooms', eventRoomId)?.archivedAt) return false;
    if (rule.room) {
      if (eventRoomId !== rule.room) return false;
    } else if (rule.scope) {
      if (rule.scope.kind === 'room') {
        if (eventRoomId !== rule.scope.id || !roomMembers(this.store, rule.scope.id).includes(bot_id)) return false;
      } else if (!sameRef(rule.scope, event.space) && !sameRef(rule.scope, event.target) && !sameRef(rule.scope, event.ref)) {
        return false;
      }
    } else if (!rule.ref) {
      // An empty room on a non-room_base event rule NEVER acts as a global wildcard across rooms.
      if (eventRoomId || ROOM_SCOPED_EVENT_TYPES.has(event.type)) return false;
    }
    return !rule.ref || matchesEventRef(this.store, rule.ref, event);
  }
}
