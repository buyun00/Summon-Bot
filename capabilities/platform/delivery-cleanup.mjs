import { waitRecords } from './calls.mjs';
import { wakeupRecords, roomControlRecords } from './delivery-records.mjs';

export class DeliveryCleanup {
  constructor({ store, ledger, onWaitSettled, onPurgeAffected = null, emit }) {
    this.store = store;
    this.ledger = ledger;
    this.onWaitSettled = onWaitSettled;
    this.onPurgeAffected = onPurgeAffected;
    this.emit = emit;
  }

  purgePausedDeliveries(botId = null) {
    let purged = 0;
    this.store.transaction(() => {
      for (const item of this.ledger.active()) {
        if (botId && item.bot_id !== botId) continue;
        if (item.wait_refs?.length) continue;
        const bot = this.store.get('platform-bots', item.bot_id);
        if (bot && bot.enabled && !bot.archivedAt) continue;
        this.ledger.dequeueDelivery(item, 'skipped_while_paused');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  purgeArchivedRoomDeliveries(roomId) {
    let purged = 0;
    this.store.transaction(() => {
      for (const item of this.ledger.active()) {
        if (item.room_id !== roomId) continue;
        if (item.wait_refs?.length) continue;
        this.ledger.dequeueDelivery(item, 'skipped_while_paused');
        purged++;
      }
    });
    if (purged) this.emit('delivery');
    return purged;
  }

  purgeStoppedRoomDeliveries(roomId) {
    let purged = 0;
    const affectedBotIds = new Set();
    const cancelledWaitIds = new Set();
    const cancelledEventIds = new Set();
    this.store.transaction(() => {
      const roomConvIds = new Set(
        this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-conversations'
          AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id)
      );
      const roomSessionIds = new Set([
        ...this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?`).all(roomId).map(r => r.id),
        ...this.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id),
      ]);
      for (const row of this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
          AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
        const wait = JSON.parse(row.data);
        const inRoom = (wait.conversation_id && roomConvIds.has(wait.conversation_id))
          || (wait.target?.kind === 'session' && roomSessionIds.has(wait.target.id));
        if (!inRoom) continue;
        this.onWaitSettled?.(wait, 'cancelled');
        this.store.remove(waitRecords, wait.id);
        if (wait.bot_id) affectedBotIds.add(wait.bot_id);
        cancelledWaitIds.add(wait.id);
        purged++;
      }
      for (const item of this.ledger.active()) {
        const inRoom = item.room_id === roomId
          || item.origin_room?.id === roomId
          || (item.owner_conversation_id && roomConvIds.has(item.owner_conversation_id))
          || (item.target?.kind === 'session' && roomSessionIds.has(item.target.id));
        if (!inRoom) continue;
        if (item.bot_id) affectedBotIds.add(item.bot_id);
        if (item.event_id) cancelledEventIds.add(item.event_id);
        this.ledger.dequeueDelivery(item, 'cancelled');
        purged++;
      }
    });
    if (affectedBotIds.size) {
      try {
        this.onPurgeAffected?.({
          roomId,
          botIds: [...affectedBotIds],
          waitIds: [...cancelledWaitIds],
          eventIds: [...cancelledEventIds],
        });
      } catch {}
    }
    if (purged) this.emit('delivery');
    return purged;
  }

  roomStopEpoch(roomId) {
    if (!roomId) return 0;
    const rec = this.store.get(roomControlRecords, roomId);
    return Number.isSafeInteger(rec?.stop_epoch) ? rec.stop_epoch : 0;
  }

  isRoomStopped(roomId) {
    if (!roomId) return false;
    const rec = this.store.get(roomControlRecords, roomId);
    return rec?.stopped_by_user === true;
  }

  clearRoomStopped(roomId) {
    if (!roomId) return false;
    const rec = this.store.get(roomControlRecords, roomId);
    if (!rec?.stopped_by_user) return false;
    this.store.save(roomControlRecords, {
      id: roomId,
      stopped_by_user: false,
      resumed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    return true;
  }

  bumpRoomStopEpoch(roomId) {
    if (!roomId) return 0;
    const next = this.roomStopEpoch(roomId) + 1;
    const nowIso = new Date().toISOString();
    this.store.save(roomControlRecords, {
      id: roomId,
      stop_epoch: next,
      stopped_by_user: true,
      stopped_at: nowIso,
      updated_at: nowIso,
    });
    return next;
  }

  purgeTaskDeliveries(roomId, taskIds = [], sessionIds = []) {
    const taskSet = new Set(Array.isArray(taskIds) ? taskIds : [taskIds].filter(Boolean));
    const sessionSet = new Set(Array.isArray(sessionIds) ? sessionIds : []);
    if (!taskSet.size && !sessionSet.size) return 0;
    let purged = 0;
    const affectedBotIds = new Set();
    const cancelledWaitIds = new Set();
    const cancelledEventIds = new Set();
    this.store.transaction(() => {
      if (sessionSet.size) {
        for (const row of this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
            AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
          const wait = JSON.parse(row.data);
          if (wait.target?.kind === 'session' && sessionSet.has(wait.target.id)) {
            this.onWaitSettled?.(wait, 'cancelled');
            this.store.remove(waitRecords, wait.id);
            if (wait.bot_id) affectedBotIds.add(wait.bot_id);
            cancelledWaitIds.add(wait.id);
            purged++;
          }
        }
      }
      for (const item of this.ledger.active()) {
        const matchesTask = Boolean(item.task_id && taskSet.has(item.task_id))
          || Boolean(item.parent_task_id && taskSet.has(item.parent_task_id));
        const matchesSession = Boolean(item.target?.kind === 'session' && sessionSet.has(item.target.id))
          || Boolean(item.session_id && sessionSet.has(item.session_id));
        if (!matchesTask && !matchesSession) continue;
        if (roomId && item.room_id && item.room_id !== roomId) continue;
        if (item.bot_id) affectedBotIds.add(item.bot_id);
        if (item.event_id) cancelledEventIds.add(item.event_id);
        this.ledger.dequeueDelivery(item, 'cancelled');
        purged++;
      }
    });
    if (affectedBotIds.size) {
      try {
        this.onPurgeAffected?.({
          roomId,
          botIds: [...affectedBotIds],
          waitIds: [...cancelledWaitIds],
          eventIds: [...cancelledEventIds],
          sessionIds: [...sessionSet],
        });
      } catch {}
    }
    if (purged) this.emit('delivery');
    return purged;
  }

  removeAllForBot(botId) {
    this.store.transaction(() => {
      for (const wakeup of this.store.list(wakeupRecords)) {
        if (wakeup.bot_id === botId) this.store.remove(wakeupRecords, wakeup.id);
      }
    });
    this.purgePausedDeliveries(botId);
  }
}
