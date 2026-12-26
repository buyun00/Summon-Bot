import { messageEvent } from '../chatroom/service.mjs';
import { keyOf } from './contract.mjs';
import {
  deliveryRecords, deliveryRoomId, MAX_DELIVERY_RETRIES, TRANSIENT_EVENT_TYPES, unique,
} from './delivery-records.mjs';

export class DeliveryLedger {
  constructor({ store, getMessage, onEnqueue }) {
    this.store = store;
    this.getMessage = getMessage;
    this.onEnqueue = onEnqueue;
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
    this.upsertSettledDeliveryStmt = store.db.prepare(`INSERT INTO recent_settled_deliveries(id, event_id, bot_id, status, match_sources, received_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status, match_sources=excluded.match_sources, received_at=COALESCE(excluded.received_at, recent_settled_deliveries.received_at)`);
    this.selectSettledDeliveriesStmt = store.db.prepare(`SELECT id, bot_id, status, match_sources, received_at
      FROM recent_settled_deliveries WHERE event_id=? ORDER BY seq`);
    this.trimSettledDeliveriesStmt = store.db.prepare(`DELETE FROM recent_settled_deliveries
      WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - 500 FROM recent_settled_deliveries)`);
  }

  due(now) {
    return [...this.returningRecords.all(now), ...this.pendingRecords.all(now, 512)];
  }

  *active() {
    for (const row of this.activeDeliveries.all()) yield JSON.parse(row.data);
  }

  deliveriesFor(eventId) { return this.eventRecords.all(eventId).map(row => JSON.parse(row.data)); }

  resolveEvent(delivery) {
    if (!delivery?.event_id) return null;
    if (delivery.event_type === 'message') {
      const msg = this.getMessage(delivery.event_id);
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
    // Never synchronously delete platform-events here: Bot local inboxes resolve events by reference
    // and may still hold R.route records pointing at this event_id. Transient platform-events are
    // safely TTL-pruned during periodic maintenance once no deliveries reference them.
  }

  revokeRoom(botId, roomId) {
    for (const row of this.pendingDeliveries.all()) {
      const delivery = JSON.parse(row.data);
      if (delivery.bot_id === botId && delivery.room_id === roomId && !delivery.wait_refs?.length && delivery.status === 'pending') {
        this.dequeueDelivery(delivery, 'access_revoked');
      }
    }
  }

  cancelRulePendingDeliveries(wakeupId, botId) {
    let cancelled = 0;
    for (const row of this.pendingDeliveries.all()) {
      const delivery = JSON.parse(row.data);
      if (delivery.bot_id !== botId || delivery.status !== 'pending' || delivery.wait_refs?.length) continue;
      const sources = delivery.match_sources || [];
      if (!sources.length || !sources.every(src => src.id === wakeupId)) continue;
      this.dequeueDelivery(delivery, 'cancelled');
      cancelled++;
    }
    return cancelled;
  }

  enqueue(botId, event, matches, waits, deliveries = this.deliveriesFor(event.id)) {
    if (event.type !== 'message' && !this.store.get('platform-events', event.id)) {
      this.store.save('platform-events', event);
    }
    const previous = deliveries.find(item => item.bot_id === botId && item.event_id === event.id);
    const match_sources = unique([...(previous?.match_sources || []), ...matches], item => keyOf(item.id, item.revision, item.kind));
    const wait_refs = unique([...(previous?.wait_refs || []), ...waits], item => item.id);
    if (previous && match_sources.length === (previous.match_sources?.length || 0) && wait_refs.length === (previous.wait_refs?.length || 0)) return previous;
    const roomId = deliveryRoomId(event);
    const saved = this.store.save(deliveryRecords, {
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
    this.onEnqueue?.();
    return saved;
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
}
