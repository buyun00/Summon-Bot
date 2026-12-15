import { randomUUID } from 'node:crypto';
import { messageEvent } from '../chatroom/service.mjs';
import { wakeupRecords, roomBaseId, roomMembers, positionOf, samePosition } from './delivery-records.mjs';

export class RoomObservations {
  constructor({ store, canReadEvent, countedMessage, observationStart, enqueue, revokeRoom }) {
    this.store = store;
    this.canReadEvent = canReadEvent;
    this.countedMessage = countedMessage;
    this.observationStart = observationStart;
    this.enqueue = enqueue;
    this.revokeRoom = revokeRoom;
  }

  start(roomId, botId) {
    return { generation: randomUUID(), ...this.observationStart(roomId, botId) };
  }

  ensureBase(botId, roomId) {
    const id = roomBaseId(botId, roomId);
    const previous = this.store.get(wakeupRecords, id);
    const active = previous && previous.member_active !== false;
    if (active && !previous.observation && previous.rule?.mode === 'all') return previous;
    const rule = { kind: 'room_base', room: roomId, mode: 'all' };
    return this.store.save(wakeupRecords, { id, bot_id: botId, rule, dedupe_key: id,
      observation: null,
      member_active: true, enabled: active ? previous.enabled : true, revision: (previous?.revision ?? 0) + 1 });
  }

  syncObserverMemberships(botId) {
    for (const room of this.store.list('rooms')) {
      if (room.mode !== 'group') continue;
      for (const member of room.members) {
        if (member === 'user' || botId && member !== botId) continue;
        this.ensureBase(member, room.id);
      }
    }
  }

  roomObservation(botId, roomId) {
    if (!roomMembers(this.store, roomId).includes(botId)) return null;
    const base = this.store.get(wakeupRecords, roomBaseId(botId, roomId));
    return base?.member_active && base.observation ? base.observation : null;
  }

  removeBase(botId, roomId) {
    const id = roomBaseId(botId, roomId);
    const wakeup = this.store.get(wakeupRecords, id);
    if (wakeup?.member_active !== false) {
      this.store.save(wakeupRecords, { id, bot_id: botId, rule: wakeup?.rule ?? { kind: 'room_base', room: roomId, mode: 'all' },
        member_active: false, enabled: false, observation: null, revision: (wakeup?.revision ?? 0) + 1 });
    }
    this.revokeRoom(botId, roomId);
  }

  countDue(base) {
    const { room, message_count } = base.rule;
    return this.countedMessage(room, base.bot_id, base.observation.through?.sequence ?? 0, message_count);
  }

  observationMatch(base, event) {
    const { observation, bot_id, rule } = base;
    if (!base.enabled || !base.member_active || rule.room !== event.roomId ||
        event.author.id === bot_id || !this.canReadEvent(bot_id, event) ||
        event.sequence <= (observation.through?.sequence ?? 0)) return null;
    const reasons = [];
    const first = observation.first_user && event.author.kind === 'user';
    if (first) reasons.push('first_user');
    if (event.mentions?.includes(bot_id)) reasons.push('mention');
    if (event.replyAuthorId === bot_id) reasons.push('reply');
    if (rule.mode === 'all') reasons.push('all');
    if (!observation.pending && (!observation.first_user || first) && ['user','bot'].includes(event.author.kind) &&
        this.countDue(base)) reasons.push('message_count');
    if (!reasons.length) return null;
    if (first || !observation.pending) this.store.save(wakeupRecords, { id: base.id, observation: { ...observation,
      first_user: observation.first_user && !first, pending: observation.pending ?? positionOf(event) } });
    return { id: base.id, revision: base.revision, kind: rule.kind, generation: observation.generation, reasons };
  }

  queueDueObservation(base) {
    if (!base.enabled || base.observation.pending || base.observation.first_user) return;
    const due = this.countDue(base);
    if (!due) return;
    const event = messageEvent(due);
    const match = this.observationMatch(base, event);
    if (match) this.enqueue(base.bot_id, event, [match], []);
  }

  finishObservation(botId, roomId, result) {
    return this.store.transaction(() => {
      const id = roomBaseId(botId, roomId);
      const base = this.store.get(wakeupRecords, id);
      const state = this.roomObservation(botId, roomId);
      if (!state || state.generation !== result.generation) return false;
      if (state.checkpoint?.id === result.checkpoint.id) return true;
      if (!samePosition(state.through, result.from) || (state.checkpoint?.id ?? null) !== result.base_checkpoint)
        return (state.through?.sequence ?? 0) >= (result.through?.sequence ?? 0);
      const through = result.through ?? state.through;
      const pending = state.pending?.sequence > (through?.sequence ?? 0) ? state.pending : null;
      const observation = { ...state, through, pending, checkpoint: { id: result.checkpoint.id, run_id: result.checkpoint.run_id } };
      const saved = this.store.save(wakeupRecords, { id: base.id, observation });
      this.queueDueObservation(saved);
      return true;
    });
  }

  advanceObservationQuiet(botId, roomId, throughPos, eventIds = []) {
    return this.store.transaction(() => {
      const id = roomBaseId(botId, roomId);
      const base = this.store.get(wakeupRecords, id);
      const state = this.roomObservation(botId, roomId);
      if (!base || !state) return false;
      const currentSeq = state.through?.sequence ?? 0;
      const nextThrough = throughPos && throughPos.sequence > currentSeq ? throughPos : state.through;
      const nextSeq = nextThrough?.sequence ?? 0;
      const clearedPending = state.pending && (state.pending.sequence <= nextSeq || eventIds.includes(state.pending.id));
      const pending = clearedPending ? null : state.pending;
      if (nextThrough === state.through && pending === state.pending) return false;
      this.store.save(wakeupRecords, { id: base.id, observation: { ...state, through: nextThrough, pending } });
      return true;
    });
  }

  releaseSuspendedObservation(botId, roomId, eventIds) {
    const state = this.roomObservation(botId, roomId);
    if (state?.pending && eventIds.includes(state.pending.id)) this.store.save(wakeupRecords, {
      id: roomBaseId(botId, roomId), observation: { ...state, pending: null } });
  }
}
