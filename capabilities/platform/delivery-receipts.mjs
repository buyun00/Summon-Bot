import { receiptOutcomes, waitRecords } from './calls.mjs';
import {
  deliveryRecords, handledWaitStates, MAX_DELIVERY_RETRIES, hasTerminalReturn, deliveryBackoffMs,
} from './delivery-records.mjs';

export class DeliveryReceipts {
  constructor({ store, ledger, emit, canReadWait, onWaitSettled, recordWakeupOutcome }) {
    this.store = store;
    this.ledger = ledger;
    this.emit = emit;
    this.canReadWait = canReadWait;
    this.onWaitSettled = onWaitSettled;
    this.recordWakeupOutcome = recordWakeupOutcome;
  }

  waitAccess(links, event, readable) {
    return new Map(links.map(wait => [wait.id, readable && (!wait.input_call_id || this.canReadWait(wait, event))]));
  }

  consume(botId, id, receipt) {
    this.store.transaction(() => {
      const item = this.store.get(deliveryRecords, id);
      if (!item || item.bot_id !== botId || item.status !== 'received' || !receipt || receipt.accepted === false ||
          (receipt.revision ?? 1) !== (item.revision ?? 1)) return;
      const processed_at = new Date().toISOString();
      const included = new Map((item.wait_refs || []).map(wait => [wait.id, wait]));
      const outcomes = new Map(Object.entries(item.wait_receipts ?? {}));
      const event = item.wait_refs?.length ? this.ledger.resolveEvent(item) : null;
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
        this.ledger.dequeueDelivery(item, 'processed');
        this.recordWakeupOutcome(item.event_id, botId, { outcome: 'quiet_no_action' });
        this.emit('delivery');
      } else if (changed) {
        this.store.save(deliveryRecords, { id, wait_receipts: Object.fromEntries(outcomes) });
        this.emit('delivery');
      }
    });
  }

  resumeAwaitedReceipt(wait) {
    const delivery = this.ledger.deliveriesFor(wait.latest_event_id).find(item => item.bot_id === wait.bot_id &&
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
      this.ledger.dequeueDelivery(current, 'cancelled');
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
      const dead = this.ledger.updateDelivery(delivery.id, revision, {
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
    this.ledger.updateDelivery(delivery.id, revision, {
      ...(keepUnknown ? {} : { status: 'pending' }),
      code,
      retry_count: attempts,
      retry_at: Date.now() + deliveryBackoffMs(attempts),
    });
  }

  markReceived(delivery, waitAccess, receipt) {
    this.store.transaction(() => {
      const record = this.ledger.updateDelivery(delivery.id, delivery.revision ?? 1, { status: 'received', received_at: new Date().toISOString(),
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
