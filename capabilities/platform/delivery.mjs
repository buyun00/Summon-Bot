import { messageEvent } from '../chatroom/service.mjs';
import { wakeupRecords, deliveryRecords, roomMembers, MAX_DELIVERY_RETRIES } from './delivery-records.mjs';
import { DeliveryLedger } from './delivery-ledger.mjs';
import { DeliveryReceipts } from './delivery-receipts.mjs';
import { DeliveryGuards } from './delivery-guards.mjs';
import { RoomObservations } from './delivery-observations.mjs';
import { WakeupRules } from './wakeup-rules.mjs';
import { WakeupEvents } from './delivery-events.mjs';
import { DeliveryCleanup } from './delivery-cleanup.mjs';

export { wakeupRecords, wakeupRunRecords, deliveryRecords, roomChainRecords, roomControlRecords, autonomousWakeGuardRecords } from './delivery-records.mjs';

export class Deliveries {
  #store;
  #canReadEvent;
  #ledger;
  #receipts;
  #guards;
  #observations;
  #rules;
  #wakeups;
  #cleanup;

  constructor({
    store, emit, canReadEvent, canReadWait, canReadReference, manager, chatroom, onEnqueue, onWaitSettled = null, onPurgeAffected = null,
  }) {
    this.#store = store;
    this.#canReadEvent = canReadEvent;
    const ledger = new DeliveryLedger({ store, getMessage: id => chatroom?.()?.getMessage?.(id), onEnqueue });
    this.#ledger = ledger;
    // The runtime reads received rows while rebuilding an inbox after a restart.
    this.receivedByBot = ledger.receivedByBot;
    const enqueue = ledger.enqueue.bind(ledger);
    const cancelRulePendingDeliveries = ledger.cancelRulePendingDeliveries.bind(ledger);
    this.#guards = new DeliveryGuards(store, emit);
    this.#observations = new RoomObservations({
      store, canReadEvent, enqueue,
      countedMessage: (...args) => chatroom().countedMessage(...args),
      observationStart: (roomId, botId) => chatroom().observationStart(roomId, botId),
      revokeRoom: ledger.revokeRoom.bind(ledger),
    });
    this.#wakeups = new WakeupEvents({
      store, emit, canReadReference, enqueue, cancelRulePendingDeliveries,
      noteRoomActivity: this.#guards.noteRoomActivity.bind(this.#guards),
    });
    this.#rules = new WakeupRules({
      store, emit, canReadReference, cancelRulePendingDeliveries, observations: this.#observations,
      getBot: id => manager.get(id),
      canConfigure: (actor, bot) => manager.canConfigure(actor, bot),
      recentRunsFor: this.#wakeups.recentRunsFor.bind(this.#wakeups),
    });
    this.#receipts = new DeliveryReceipts({
      store, ledger, emit, canReadWait, onWaitSettled,
      recordWakeupOutcome: this.#wakeups.recordWakeupOutcome.bind(this.#wakeups),
    });
    this.#cleanup = new DeliveryCleanup({ store, ledger, emit, onWaitSettled, onPurgeAffected });
  }

  deliveriesFor(eventId) {
    return this.#ledger.deliveriesFor(eventId);
  }

  resolveEvent(delivery) {
    return this.#ledger.resolveEvent(delivery);
  }

  messageDeliveries(id) {
    return this.#ledger.messageDeliveries(id);
  }

  roomMembers(roomId) {
    return roomMembers(this.#store, roomId);
  }

  roomChainState(roomId) {
    return this.#guards.roomChainState(roomId);
  }

  noteRoomActivity(roomId, kind, meta = {}) {
    return this.#guards.noteRoomActivity(roomId, kind, meta);
  }

  resumeRoomChain(roomId) {
    return this.#guards.noteRoomActivity(roomId, 'resume');
  }

  checkAutonomousWakeGuard(botId, sourceKey, fingerprint = '', options = {}) {
    return this.#guards.checkAutonomousWakeGuard(botId, sourceKey, fingerprint, options);
  }

  recordAutonomousWake(botId, sourceKey, fingerprint = '', options = {}) {
    return this.#guards.recordAutonomousWake(botId, sourceKey, fingerprint, options);
  }

  autonomousWakeStats(nowMs = Date.now()) {
    return this.#guards.autonomousWakeStats(nowMs);
  }

  ensureBase(botId, roomId) {
    return this.#observations.ensureBase(botId, roomId);
  }

  syncObserverMemberships(botId) {
    return this.#observations.syncObserverMemberships(botId);
  }

  roomObservation(botId, roomId) {
    return this.#observations.roomObservation(botId, roomId);
  }

  removeBase(botId, roomId) {
    return this.#observations.removeBase(botId, roomId);
  }

  queueDueObservation(base) {
    return this.#observations.queueDueObservation(base);
  }

  advanceObservationQuiet(botId, roomId, throughPos, eventIds = []) {
    return this.#observations.advanceObservationQuiet(botId, roomId, throughPos, eventIds);
  }

  releaseSuspendedObservation(botId, roomId, eventIds) {
    return this.#observations.releaseSuspendedObservation(botId, roomId, eventIds);
  }

  list(context, scope) {
    return this.#rules.list(context, scope);
  }

  set(args, context, callId) {
    return this.#rules.set(args, context, callId);
  }

  remove(id, revision, context) {
    return this.#rules.remove(id, revision, context);
  }

  matches(wakeup, event) {
    return this.#rules.matches(wakeup, event);
  }

  recordWakeupOutcome(eventId, botId, options = {}) {
    return this.#wakeups.recordWakeupOutcome(eventId, botId, options);
  }

  tickTime() {
    return this.#wakeups.tickTime();
  }

  listRoomTimeWakeups(roomId) {
    return this.#wakeups.listRoomTimeWakeups(roomId);
  }

  pauseRoomTimeWakeups(roomId, options = {}) {
    return this.#wakeups.pauseRoomTimeWakeups(roomId, options);
  }

  purgePausedDeliveries(botId = null) {
    return this.#cleanup.purgePausedDeliveries(botId);
  }

  purgeArchivedRoomDeliveries(roomId) {
    return this.#cleanup.purgeArchivedRoomDeliveries(roomId);
  }

  purgeStoppedRoomDeliveries(roomId) {
    return this.#cleanup.purgeStoppedRoomDeliveries(roomId);
  }

  roomStopEpoch(roomId) {
    return this.#cleanup.roomStopEpoch(roomId);
  }

  isRoomStopped(roomId) {
    return this.#cleanup.isRoomStopped(roomId);
  }

  clearRoomStopped(roomId) {
    return this.#cleanup.clearRoomStopped(roomId);
  }

  bumpRoomStopEpoch(roomId) {
    return this.#cleanup.bumpRoomStopEpoch(roomId);
  }

  purgeTaskDeliveries(roomId, taskIds = [], sessionIds = []) {
    return this.#cleanup.purgeTaskDeliveries(roomId, taskIds, sessionIds);
  }

  removeAllForBot(botId) {
    return this.#cleanup.removeAllForBot(botId);
  }

  queueMessage(message) {
    if (message.senderId === 'user') {
      this.clearRoomStopped(message.roomId);
      this.noteRoomActivity(message.roomId, 'user_message', { messageId: message.id });
    } else if (message.senderId && message.senderId !== 'system') {
      this.noteRoomActivity(message.roomId, 'bot_message', { messageId: message.id });
    }
    this.queueEvent(messageEvent(message));
  }

  queueEvent(event, waits = [], matchWakeups = true, excludedBotId) {
    if (event.roomId && this.#store.get('rooms', event.roomId)?.archivedAt) {
      matchWakeups = false;
    }
    if (event.type === 'work.tool' && event.roomId) {
      this.noteRoomActivity(event.roomId, 'tool_progress');
    }
    const chainPaused = event.type === 'message' && event.author?.kind === 'bot' && event.roomId &&
      this.roomChainState(event.roomId).paused === true;
    const byBot = new Map();
    const matchedWakeups = [];
    const entry = id => {
      if (!byBot.has(id)) byBot.set(id, { matches: [], waits: [] });
      return byBot.get(id);
    };
    const directedTargets = event.type === 'message' && event.directed === true && Array.isArray(event.mentions) && event.mentions.length
      ? new Set(event.mentions)
      : null;
    for (const wait of waits) entry(wait.bot_id).waits.push(wait);
    for (const wakeup of matchWakeups ? this.#store.list(wakeupRecords) : []) {
      if (wakeup.bot_id === excludedBotId) continue;
      if (directedTargets && !directedTargets.has(wakeup.bot_id)) continue;
      const targetBot = this.#store.get('platform-bots', wakeup.bot_id);
      if (!targetBot || !targetBot.enabled || targetBot.archivedAt) continue;
      if (chainPaused && wakeup.rule?.kind === 'room_base') continue;
      if (wakeup.observation && event.type === 'message') {
        const match = this.#observations.observationMatch(wakeup, event);
        if (match) entry(wakeup.bot_id).matches.push(match);
        continue;
      }
      if (!this.matches(wakeup, event)) continue;
      try { if (!this.#canReadEvent(wakeup.bot_id, event)) continue; }
      catch { /* Delivery will recheck access before the event reaches an inbox. */ }
      entry(wakeup.bot_id).matches.push({ id: wakeup.id, revision: wakeup.revision, kind: wakeup.rule.kind });
      if (wakeup.rule.kind !== 'room_base') matchedWakeups.push(wakeup);
    }
    const existing = this.deliveriesFor(event.id);
    if (event.type !== 'message' && !this.#store.get('platform-events', event.id)) this.#store.save('platform-events', event);
    for (const wakeup of matchedWakeups) this.#wakeups.recordWakeupRun(wakeup, event);
    for (const [botId, links] of byBot) this.enqueue(botId, event, links.matches, links.waits, existing);
    return byBot.size;
  }

  enqueue(botId, event, matches, waits, deliveries = this.deliveriesFor(event.id)) {
    return this.#ledger.enqueue(botId, event, matches, waits, deliveries);
  }

  consume(botId, id, receipt) {
    return this.#receipts.consume(botId, id, receipt);
  }

  resumeAwaitedReceipt(wait) {
    return this.#receipts.resumeAwaitedReceipt(wait);
  }

  async flush(runtime) {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const now = Date.now();
      const deliveries = this.#ledger.due(now);
      for (const row of deliveries) {
        let delivery = JSON.parse(row.data);
        const { id, bot_id, revision = 1, match_sources = [] } = delivery;
        const event = this.resolveEvent(delivery);
        if (!event) {
          this.#store.transaction(() => {
            const current = this.#store.get(deliveryRecords, id);
            if (current && (current.revision ?? 1) === revision) this.#ledger.dequeueDelivery(current, 'cancelled');
          });
          continue;
        }
        const extendedRetry = delivery.retry_count >= MAX_DELIVERY_RETRIES;
        if (extendedRetry && delivery.retry_at > now) {
          this.#receipts.retainOpenReceiptWaits(delivery, runtime);
          continue;
        }
        let prior;
        try { prior = (delivery.status === 'unknown' || extendedRetry) ? await runtime.inboxReceipt(bot_id, id) : null; }
        catch {
          this.#receipts.scheduleDeliveryRetry(runtime, delivery, 'inbox_receipt_unavailable', true);
          continue;
        }
        const alreadyReceived = prior?.accepted && (prior.revision ?? 1) >= revision;
        if (extendedRetry && !alreadyReceived) {
          delivery = this.#receipts.retainOpenReceiptWaits(delivery, runtime, true);
          if (!delivery) continue;
        }
        const wait_refs = delivery.wait_refs || [];
        let readable, waitAccess;
        try {
          readable = this.#canReadEvent(bot_id, event);
          waitAccess = this.#receipts.waitAccess(wait_refs, event, readable);
        } catch {
          this.#receipts.scheduleDeliveryRetry(runtime, delivery, 'read_check_failed', delivery.status === 'unknown');
          continue;
        }
        const read = readable && (!wait_refs.length || match_sources.length > 0 || [...waitAccess.values()].some(Boolean));
        if (alreadyReceived) {
          const acceptedAccess = new Map([...waitAccess].map(([waitId, allowed]) =>
            [waitId, allowed && delivery.sent_wait_access?.[waitId] !== false]));
          this.#receipts.markReceived(delivery, acceptedAccess, prior);
          continue;
        }
        if (!read && !wait_refs.length) {
          if (!this.#ledger.dropDelivery(id, revision, 'access_revoked')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: 'access_revoked' });
          continue;
        }
        const body = read ? event : { id: event.id, kind: 'event', type: event.type, call_id: event.call_id, status: event.status,
          result_position: event.result_position, result_access: 'revoked', time: event.time, author: event.author };
        if (!this.#ledger.updateDelivery(id, revision, { status: 'unknown', sent_wait_access: Object.fromEntries(waitAccess) }, delivery.status)) continue;
        let result;
        try { result = await runtime.receive({ id, bot_id, event: body, match_sources, wait_refs, revision }); }
        catch (error) {
          if ([400, 403, 404, 409].includes(error.status)) {
            if (!this.#ledger.dropDelivery(id, revision, 'rejected')) continue;
            this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: error.code || 'delivery_rejected' });
          } else this.#receipts.scheduleDeliveryRetry(runtime, delivery, error.code || 'receive_failed', true);
          continue;
        }
        if (result?.accepted) this.#receipts.markReceived(delivery, waitAccess, result);
        else if (result?.retryable !== false) this.#receipts.scheduleDeliveryRetry(runtime, delivery, result?.code || 'delivery_deferred', false);
        else {
          if (!this.#ledger.dropDelivery(id, revision, 'rejected')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: result.code || 'delivery_rejected' });
        }
      }
    } finally { this.flushing = false; }
  }
}
