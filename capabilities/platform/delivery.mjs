import { messageEvent } from '../chatroom/service.mjs';
import { receiptOutcomes, waitRecords } from './calls.mjs';
import { wakeupRecords, deliveryRecords, roomBaseId, handledWaitStates, MAX_DELIVERY_RETRIES, TRANSIENT_EVENT_TYPES, hasTerminalReturn, deliveryBackoffMs } from './delivery-records.mjs';
import * as guards from './delivery-guards.mjs';
import * as rules from './wakeup-rules.mjs';
import * as events from './delivery-events.mjs';
import * as cleanup from './delivery-cleanup.mjs';

export { wakeupRecords, wakeupRunRecords, deliveryRecords, roomChainRecords, roomControlRecords, autonomousWakeGuardRecords } from './delivery-records.mjs';

export class Deliveries {
  constructor({ store, resources, emit, canReadEvent, canReadWait, canReadReference, manager, chatroom, onEnqueue, onWaitSettled = null }) {
    Object.assign(this, { store, resources, emit, canReadEvent, canReadWait, canReadReference, manager, chatroom, onEnqueue, onWaitSettled });
    this._settledDeliveryWrites = 0;
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_delivery_status ON records (json_extract(data,'$.status')) WHERE kind='platform-deliveries';
      CREATE INDEX IF NOT EXISTS platform_delivery_event_id ON records (json_extract(data,'$.event_id')) WHERE kind='platform-deliveries';
      CREATE INDEX IF NOT EXISTS platform_received_bot ON records(json_extract(data,'$.bot_id'),created_at)
        WHERE kind='platform-deliveries' AND json_extract(data,'$.status')='received';
      CREATE INDEX IF NOT EXISTS platform_wakeup_run_rule ON records (json_extract(data,'$.wakeup_id')) WHERE kind='platform-wakeup-runs';
      CREATE INDEX IF NOT EXISTS platform_active_waits ON records(created_at)
        WHERE kind='platform-waits' AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received');
      CREATE INDEX IF NOT EXISTS task_time_wakeup ON records(json_extract(data,'$.rule.kind'),CAST(json_extract(data,'$.next_due') AS REAL))
        WHERE kind='platform-wakeups';
      CREATE TABLE IF NOT EXISTS recent_settled_deliveries(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        event_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        status TEXT NOT NULL,
        match_sources TEXT,
        received_at TEXT
      );
      CREATE INDEX IF NOT EXISTS recent_settled_deliveries_event ON recent_settled_deliveries(event_id)`);
    this.returningRecords = store.db.prepare(`SELECT data FROM records INDEXED BY platform_delivery_status WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','unknown')
      AND (COALESCE(json_extract(data,'$.retry_at'),0)<=? OR json_extract(data,'$.retry_count')>=${MAX_DELIVERY_RETRIES})
      AND (json_extract(data,'$.status')='unknown' OR COALESCE(json_array_length(data,'$.wait_refs'),0)>0) ORDER BY rowid`);
    this.pendingRecords = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='pending' AND COALESCE(json_extract(data,'$.retry_at'),0)<=?
      AND COALESCE(json_array_length(data,'$.wait_refs'),0)=0 ORDER BY rowid LIMIT ?`);
    this.pendingDeliveries = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='pending' ORDER BY rowid`);
    this.activeDeliveries = store.db.prepare(`SELECT data FROM records INDEXED BY platform_delivery_status WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status') IN ('pending','received','unknown') ORDER BY rowid`);
    this.receivedByBot = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries'
      AND json_extract(data,'$.status')='received' AND json_extract(data,'$.bot_id')=? ORDER BY created_at,rowid`);
    this.eventRecords = store.db.prepare(`SELECT data FROM records WHERE kind='platform-deliveries' AND json_extract(data,'$.event_id')=? ORDER BY rowid`);
    this.wakeupRunsByRule = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeup-runs'
      AND json_extract(data,'$.wakeup_id')=? ORDER BY rowid DESC LIMIT 5`);
    this.dueWakeups = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
      AND json_extract(data,'$.rule.kind')='time' AND CAST(json_extract(data,'$.next_due') AS REAL)<=?
      AND json_extract(data,'$.enabled') AND json_extract(data,'$.archived') IS NOT 1 ORDER BY created_at,rowid`);
    this.upsertSettledDeliveryStmt = store.db.prepare(`INSERT INTO recent_settled_deliveries(id, event_id, bot_id, status, match_sources, received_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status, match_sources=excluded.match_sources, received_at=COALESCE(excluded.received_at, recent_settled_deliveries.received_at)`);
    this.selectSettledDeliveriesStmt = store.db.prepare(`SELECT id, bot_id, status, match_sources, received_at
      FROM recent_settled_deliveries WHERE event_id=? ORDER BY seq`);
    this.trimSettledDeliveriesStmt = store.db.prepare(`DELETE FROM recent_settled_deliveries
      WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - 500 FROM recent_settled_deliveries)`);
  }

  deliveriesFor(eventId) { return this.eventRecords.all(eventId).map(row => JSON.parse(row.data)); }

  resolveEvent(delivery) {
    if (!delivery?.event_id) return null;
    if (delivery.event_type === 'message') {
      const msg = this.chatroom?.()?.getMessage?.(delivery.event_id);
      if (!msg) return null;
      const base = messageEvent(msg);
      return (delivery.fallback_reason || delivery.fallback_guidance)
        ? {
            ...base,
            ...(delivery.fallback_reason ? { fallback_reason: delivery.fallback_reason } : {}),
            ...(delivery.fallback_guidance ? { fallback_guidance: delivery.fallback_guidance } : {}),
          }
        : base;
    }
    return this.store.get('platform-events', delivery.event_id) || null;
  }

  recordSettledDelivery(delivery, finalStatus = 'processed') {
    if (!delivery?.id || !delivery?.event_id) return;
    this.upsertSettledDeliveryStmt.run(
      delivery.id,
      delivery.event_id,
      delivery.bot_id,
      finalStatus,
      JSON.stringify(delivery.match_sources || []),
      delivery.received_at || null,
    );
    this._settledDeliveryWrites++;
    if (this._settledDeliveryWrites % 64 === 0) this.trimSettledDeliveriesStmt.run();
  }

  dequeueDelivery(delivery, finalStatus = 'processed') {
    if (!delivery?.id) return;
    this.recordSettledDelivery(delivery, finalStatus);
    this.store.remove(deliveryRecords, delivery.id);
    if (delivery.event_id && TRANSIENT_EVENT_TYPES.has(delivery.event_type) && this.deliveriesFor(delivery.event_id).length === 0) {
      this.store.remove('platform-events', delivery.event_id);
    }
  }

  roomMembers(roomId) { return this.store.get('rooms', roomId)?.members ?? []; }

  wasRemoved(botId, roomId) { return this.store.get(wakeupRecords, roomBaseId(botId, roomId))?.member_active === false; }

  roomChainState(roomId) {
    return guards.roomChainState(this, roomId);
  }

  noteRoomActivity(roomId, kind, meta = {}) {
    return guards.noteRoomActivity(this, roomId, kind, meta);
  }

  resumeRoomChain(roomId) {
    return guards.resumeRoomChain(this, roomId);
  }

  checkAutonomousWakeGuard(botId, sourceKey, fingerprint = '', options = {}) {
    return guards.checkAutonomousWakeGuard(this, botId, sourceKey, fingerprint, options);
  }

  recordAutonomousWake(botId, sourceKey, fingerprint = '', options = {}) {
    return guards.recordAutonomousWake(this, botId, sourceKey, fingerprint, options);
  }

  autonomousWakeStats(nowMs = Date.now()) {
    return guards.autonomousWakeStats(this, nowMs);
  }

  ensureBase(botId, roomId) {
    return rules.ensureBase(this, botId, roomId);
  }

  syncObserverMemberships(botId) {
    return rules.syncObserverMemberships(this, botId);
  }

  roomObservation(botId, roomId) {
    return rules.roomObservation(this, botId, roomId);
  }

  removeBase(botId, roomId) {
    return rules.removeBase(this, botId, roomId);
  }

  canManage(botId, actor) {
    return rules.canManage(this, botId, actor);
  }

  ruleUsable(rule, botId) {
    return rules.ruleUsable(this, rule, botId);
  }

  recentRunsFor(wakeupId) {
    return rules.recentRunsFor(this, wakeupId);
  }

  list(context, scope) {
    return rules.list(this, context, scope);
  }

  cancelRulePendingDeliveries(wakeupId, botId, reason = 'wakeup_updated') {
    return rules.cancelRulePendingDeliveries(this, wakeupId, botId, reason);
  }

  set(args, context, callId) {
    return rules.set(this, args, context, callId);
  }

  remove(id, revision, context) {
    return rules.remove(this, id, revision, context);
  }

  matches(wakeup, event) {
    return rules.matches(this, wakeup, event);
  }

  matchesEventRef(ref, event) {
    return rules.matchesEventRef(this, ref, event);
  }

  queueMessage(message) {
    return events.queueMessage(this, message);
  }

  countDue(base) {
    return events.countDue(this, base);
  }

  observationMatch(base, event) {
    return events.observationMatch(this, base, event);
  }

  queueDueObservation(base) {
    return events.queueDueObservation(this, base);
  }

  finishObservation(botId, roomId, result) {
    return events.finishObservation(this, botId, roomId, result);
  }

  advanceObservationQuiet(botId, roomId, throughPos, eventIds = []) {
    return events.advanceObservationQuiet(this, botId, roomId, throughPos, eventIds);
  }

  releaseSuspendedObservation(botId, roomId, eventIds) {
    return events.releaseSuspendedObservation(this, botId, roomId, eventIds);
  }

  recordWakeupRun(wakeup, event, options = {}) {
    return events.recordWakeupRun(this, wakeup, event, options);
  }

  recordWakeupOutcome(eventId, botId, options = {}) {
    return events.recordWakeupOutcome(this, eventId, botId, options);
  }

  queueEvent(event, waits = [], matchWakeups = true, excludedBotId) {
    return events.queueEvent(this, event, waits, matchWakeups, excludedBotId);
  }

  enqueue(botId, event, matches, waits, deliveries = this.deliveriesFor(event.id)) {
    return events.enqueue(this, botId, event, matches, waits, deliveries);
  }

  tickTime() {
    return events.tickTime(this);
  }

  purgePausedDeliveries(botId = null) {
    return cleanup.purgePausedDeliveries(this, botId);
  }

  purgeArchivedRoomDeliveries(roomId) {
    return cleanup.purgeArchivedRoomDeliveries(this, roomId);
  }

  purgeStoppedRoomDeliveries(roomId) {
    return cleanup.purgeStoppedRoomDeliveries(this, roomId);
  }

  roomStopEpoch(roomId) {
    return cleanup.roomStopEpoch(this, roomId);
  }

  bumpRoomStopEpoch(roomId) {
    return cleanup.bumpRoomStopEpoch(this, roomId);
  }

  listRoomTimeWakeups(roomId) {
    return cleanup.listRoomTimeWakeups(this, roomId);
  }

  pauseRoomTimeWakeups(roomId, options = {}) {
    return cleanup.pauseRoomTimeWakeups(this, roomId, options);
  }

  purgeTaskDeliveries(roomId, taskIds = [], sessionIds = []) {
    return cleanup.purgeTaskDeliveries(this, roomId, taskIds, sessionIds);
  }

  removeAllForBot(botId) {
    return cleanup.removeAllForBot(this, botId);
  }

  messageDeliveries(id) {
    const byId = new Map();
    for (const row of this.selectSettledDeliveriesStmt.all(id)) {
      byId.set(row.id, {
        id: row.id,
        bot_id: row.bot_id,
        status: row.status,
        match_sources: row.match_sources ? JSON.parse(row.match_sources) : [],
        received_at: row.received_at || undefined,
      });
    }
    for (const d of this.deliveriesFor(id)) {
      byId.set(d.id, {
        id: d.id,
        bot_id: d.bot_id,
        status: d.status,
        match_sources: d.match_sources,
        received_at: d.received_at,
      });
    }
    return [...byId.values()];
  }

  consume(botId, id, receipt) {
    this.store.transaction(() => {
      const item = this.store.get(deliveryRecords, id);
      if (!item || item.bot_id !== botId || item.status !== 'received' || !receipt || receipt.accepted === false ||
          (receipt.revision ?? 1) !== (item.revision ?? 1)) return;
      const processed_at = new Date().toISOString();
      const included = new Map((item.wait_refs || []).map(wait => [wait.id, wait]));
      const outcomes = new Map(Object.entries(item.wait_receipts ?? {}));
      const event = item.wait_refs?.length ? this.resolveEvent(item) : null;
      let changed = false;
      for (const wait of receipt.waits || []) {
        const link = included.get(wait.id);
        const prior = outcomes.get(wait.id);
        if (!link || !handledWaitStates.has(wait.state) || handledWaitStates.has(prior?.state)) continue;
        const live = this.store.get(waitRecords, wait.id);
        const latest = live?.latest_event_id === item.event_id;
        const accessRevoked = wait.state === 'access_revoked' || wait.result_access === 'revoked' ||
          (link.input_call_id && event && !this.canReadWait(link, event));
        const availability = accessRevoked ? 'revoked' : prior?.availability ?? (latest ? live.availability : undefined);
        outcomes.set(wait.id, { state: wait.state, availability, processed_at });
        changed = true;
        if (latest) {
          const waitTerminal = wait.state === 'cancelled' || wait.state === 'access_revoked' || receiptOutcomes.has(item.event_status);
          const resultPosition = wait.state === 'processed' ? (item.result_position ?? item.event_id) : null;
          if (waitTerminal) {
            this.onWaitSettled?.(live, wait.state, resultPosition, availability);
            this.store.remove(waitRecords, wait.id);
          } else {
            this.store.save(waitRecords, { id: wait.id, status: wait.state, availability, processed_at,
              ...(resultPosition ? { result_position: resultPosition } : {}) });
          }
        }
      }
      if (receipt.processed === true) {
        this.dequeueDelivery(item, 'processed');
        this.recordWakeupOutcome(item.event_id, botId, { outcome: 'quiet_no_action' });
        this.emit('delivery');
      } else if (changed) {
        this.store.save(deliveryRecords, { id, wait_receipts: Object.fromEntries(outcomes) });
        this.emit('delivery');
      }
    });
  }

  resumeAwaitedReceipt(wait) {
    const delivery = this.deliveriesFor(wait.latest_event_id).find(item => item.bot_id === wait.bot_id &&
      item.status === 'dead_letter' && hasTerminalReturn(item) && item.wait_refs.some(link => link.id === wait.id));
    if (delivery) this.store.save(deliveryRecords, { id: delivery.id, status: 'unknown', retry_at: null, dead_letter_at: null });
  }

  retainOpenReceiptWaits(delivery, runtime, inboxChecked = false) {
    const current = this.store.get(deliveryRecords, delivery.id);
    if (!current || (current.revision ?? 1) !== (delivery.revision ?? 1) || !['pending', 'unknown'].includes(current.status)) return null;
    const cancelled = [];
    const waits = current.wait_refs.filter(link => {
      const wait = this.store.get(waitRecords, link.id);
      if (wait?.latest_event_id !== current.event_id || !['pending_delivery', 'received'].includes(wait.status)) return false;
      if (runtime.retainReturnWait(wait, current, inboxChecked)) return true;
      cancelled.push(wait.id);
      return false;
    });
    if (waits.length === current.wait_refs.length) return current;
    return this.store.transaction(() => {
      for (const id of cancelled) {
        const live = this.store.get(waitRecords, id);
        if (live) this.onWaitSettled?.(live, 'cancelled');
        this.store.remove(waitRecords, id);
      }
      if (waits.length) return this.store.save(deliveryRecords, { id: current.id, wait_refs: waits });
      this.dequeueDelivery(current, 'cancelled');
      return null;
    });
  }

  scheduleDeliveryRetry(runtime, delivery, code = 'delivery_retry', keepUnknown = false) {
    const attempts = Math.min(MAX_DELIVERY_RETRIES, (delivery.retry_count || 0) + 1);
    const revision = delivery.revision ?? 1;
    if (attempts === MAX_DELIVERY_RETRIES && hasTerminalReturn(delivery)) {
      if (!this.retainOpenReceiptWaits(delivery, runtime)) return;
    } else if (attempts === MAX_DELIVERY_RETRIES) {
      const deadAt = new Date().toISOString();
      const dead = this.updateDelivery(delivery.id, revision, {
        status: 'dead_letter',
        code,
        retry_count: attempts,
        retry_at: null,
        dead_letter_at: deadAt,
      });
      if (!dead) return;
      this.recordWakeupOutcome(delivery.event_id, delivery.bot_id, { outcome: 'failed', error: code });
      this.emit('delivery.dead_letter', { id: delivery.id, bot_id: delivery.bot_id, event_id: delivery.event_id, code });
      return;
    }
    this.updateDelivery(delivery.id, revision, {
      ...(keepUnknown ? {} : { status: 'pending' }),
      code,
      retry_count: attempts,
      retry_at: Date.now() + deliveryBackoffMs(attempts),
    });
  }

  async flush(runtime) {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const now = Date.now();
      const deliveries = [...this.returningRecords.all(now), ...this.pendingRecords.all(now, 512)];
      for (const row of deliveries) {
        let delivery = JSON.parse(row.data);
        const { id, bot_id, revision = 1, match_sources = [] } = delivery;
        const event = this.resolveEvent(delivery);
        if (!event) {
          this.store.transaction(() => {
            const current = this.store.get(deliveryRecords, id);
            if (current && (current.revision ?? 1) === revision) this.dequeueDelivery(current, 'cancelled');
          });
          continue;
        }
        const extendedRetry = delivery.retry_count >= MAX_DELIVERY_RETRIES;
        if (extendedRetry && delivery.retry_at > now) {
          this.retainOpenReceiptWaits(delivery, runtime);
          continue;
        }
        let prior;
        try { prior = (delivery.status === 'unknown' || extendedRetry) ? await runtime.inboxReceipt(bot_id, id) : null; }
        catch {
          this.scheduleDeliveryRetry(runtime, delivery, 'inbox_receipt_unavailable', true);
          continue;
        }
        const alreadyReceived = prior?.accepted && (prior.revision ?? 1) >= revision;
        if (extendedRetry && !alreadyReceived) {
          delivery = this.retainOpenReceiptWaits(delivery, runtime, true);
          if (!delivery) continue;
        }
        const wait_refs = delivery.wait_refs || [];
        let readable, waitAccess;
        try {
          readable = this.canReadEvent(bot_id, event);
          waitAccess = new Map(wait_refs.map(wait => [wait.id, readable && (!wait.input_call_id || this.canReadWait(wait, event))]));
        } catch {
          this.scheduleDeliveryRetry(runtime, delivery, 'read_check_failed', delivery.status === 'unknown');
          continue;
        }
        const read = readable && (!wait_refs.length || match_sources.length > 0 || [...waitAccess.values()].some(Boolean));
        if (alreadyReceived) {
          const acceptedAccess = new Map([...waitAccess].map(([waitId, allowed]) =>
            [waitId, allowed && delivery.sent_wait_access?.[waitId] !== false]));
          this.markReceived(delivery, acceptedAccess, prior);
          continue;
        }
        if (!read && !wait_refs.length) {
          if (!this.dropDelivery(id, revision, 'access_revoked')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: 'access_revoked' });
          continue;
        }
        const body = read ? event : { id: event.id, kind: 'event', type: event.type, call_id: event.call_id, status: event.status,
          result_position: event.result_position, result_access: 'revoked', time: event.time, author: event.author };
        if (!this.updateDelivery(id, revision, { status: 'unknown', sent_wait_access: Object.fromEntries(waitAccess) }, delivery.status)) continue;
        let result;
        try { result = await runtime.receive({ id, bot_id, event: body, match_sources, wait_refs, revision }); }
        catch (error) {
          if ([400, 403, 404, 409].includes(error.status)) {
            if (!this.dropDelivery(id, revision, 'rejected')) continue;
            this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: error.code || 'delivery_rejected' });
          } else this.scheduleDeliveryRetry(runtime, delivery, error.code || 'receive_failed', true);
          continue;
        }
        if (result?.accepted) this.markReceived(delivery, waitAccess, result);
        else if (result?.retryable !== false) this.scheduleDeliveryRetry(runtime, delivery, result?.code || 'delivery_deferred', false);
        else {
          if (!this.dropDelivery(id, revision, 'rejected')) continue;
          this.recordWakeupOutcome(event.id, bot_id, { outcome: 'failed', error: result.code || 'delivery_rejected' });
        }
      }
    } finally { this.flushing = false; }
  }

  dropDelivery(id, revision, finalStatus = 'rejected') {
    return this.store.transaction(() => {
      const current = this.store.get(deliveryRecords, id);
      if (!current || (current.revision ?? 1) !== revision || !['pending', 'unknown'].includes(current.status)) return false;
      this.dequeueDelivery(current, finalStatus);
      return true;
    });
  }

  updateDelivery(id, revision, value, expectedStatus) {
    const current = this.store.get(deliveryRecords, id);
    if (!current || (current.revision ?? 1) !== revision || !['pending', 'unknown'].includes(current.status)) return;
    if (expectedStatus && current.status !== expectedStatus) return;
    return this.store.save(deliveryRecords, { id, ...value });
  }

  markReceived(delivery, waitAccess, receipt) {
    this.store.transaction(() => {
      const record = this.updateDelivery(delivery.id, delivery.revision ?? 1, { status: 'received', received_at: new Date().toISOString(),
        sent_wait_access: null, retry_at: null });
      if (!record) return;
      const outcomes = new Map(Object.entries(record.wait_receipts ?? {}));
      for (const wait of record.wait_refs || []) {
        const current = this.store.get(waitRecords, wait.id);
        if (handledWaitStates.has(outcomes.get(wait.id)?.state)) continue;
        const availability = waitAccess.get(wait.id) && receipt?.result_access !== 'revoked' ? 'available' : 'revoked';
        outcomes.set(wait.id, { state: 'received', availability });
        if (current?.latest_event_id === record.event_id && ['pending_delivery', 'received'].includes(current.status)) {
          this.store.save(waitRecords, { id: wait.id, status: 'received', availability });
        }
      }
      if (outcomes.size) this.store.save(deliveryRecords, { id: record.id, wait_receipts: Object.fromEntries(outcomes) });
      this.emit('delivery', { id: record.id, event_id: record.event_id, bot_id: record.bot_id, status: record.status });
      this.consume(record.bot_id, record.id, receipt);
    });
  }
}
