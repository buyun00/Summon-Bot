import { waitRecords } from './calls.mjs';
import { wakeupRecords, roomControlRecords } from './delivery-records.mjs';

export function purgePausedDeliveries(deliveryQueue, botId = null) {
  let purged = 0;
  deliveryQueue.store.transaction(() => {
    for (const row of deliveryQueue.activeDeliveries.all()) {
      const item = JSON.parse(row.data);
      if (botId && item.bot_id !== botId) continue;
      if (item.wait_refs?.length) continue;
      const bot = deliveryQueue.store.get('platform-bots', item.bot_id);
      if (bot && bot.enabled && !bot.archivedAt) continue;
      deliveryQueue.dequeueDelivery(item, 'skipped_while_paused');
      purged++;
    }
  });
  if (purged) deliveryQueue.emit('delivery');
  return purged;
}

export function purgeArchivedRoomDeliveries(deliveryQueue, roomId) {
  let purged = 0;
  deliveryQueue.store.transaction(() => {
    for (const row of deliveryQueue.activeDeliveries.all()) {
      const item = JSON.parse(row.data);
      if (item.room_id !== roomId) continue;
      if (item.wait_refs?.length) continue;
      deliveryQueue.dequeueDelivery(item, 'skipped_while_paused');
      purged++;
    }
  });
  if (purged) deliveryQueue.emit('delivery');
  return purged;
}

export function purgeStoppedRoomDeliveries(deliveryQueue, roomId) {
  let purged = 0;
  deliveryQueue.store.transaction(() => {
    const roomConvIds = new Set(
      deliveryQueue.store.db.prepare(`SELECT id FROM records WHERE kind='platform-conversations'
        AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id)
    );
    const roomSessionIds = new Set([
      ...deliveryQueue.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?`).all(roomId).map(r => r.id),
      ...deliveryQueue.store.db.prepare(`SELECT id FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId).map(r => r.id),
    ]);
    for (const row of deliveryQueue.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
        AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
      const wait = JSON.parse(row.data);
      const inRoom = (wait.conversation_id && roomConvIds.has(wait.conversation_id))
        || (wait.target?.kind === 'session' && roomSessionIds.has(wait.target.id));
      if (!inRoom) continue;
      deliveryQueue.onWaitSettled?.(wait, 'cancelled');
      deliveryQueue.store.remove(waitRecords, wait.id);
      purged++;
    }
    for (const row of deliveryQueue.activeDeliveries.all()) {
      const item = JSON.parse(row.data);
      const inRoom = item.room_id === roomId
        || item.origin_room?.id === roomId
        || (item.owner_conversation_id && roomConvIds.has(item.owner_conversation_id))
        || (item.target?.kind === 'session' && roomSessionIds.has(item.target.id));
      if (!inRoom) continue;
      deliveryQueue.dequeueDelivery(item, 'cancelled');
      purged++;
    }
  });
  if (purged) deliveryQueue.emit('delivery');
  return purged;
}

export function roomStopEpoch(deliveryQueue, roomId) {
  if (!roomId) return 0;
  const rec = deliveryQueue.store.get(roomControlRecords, roomId);
  return Number.isSafeInteger(rec?.stop_epoch) ? rec.stop_epoch : 0;
}

export function bumpRoomStopEpoch(deliveryQueue, roomId) {
  if (!roomId) return 0;
  const next = deliveryQueue.roomStopEpoch(roomId) + 1;
  deliveryQueue.store.save(roomControlRecords, {
    id: roomId,
    stop_epoch: next,
    updated_at: new Date().toISOString(),
  });
  return next;
}

export function listRoomTimeWakeups(deliveryQueue, roomId) {
  if (!roomId) return [];
  const nowMs = Date.now();
  const rows = deliveryQueue.store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
    AND json_extract(data,'$.rule.kind')='time'
    AND json_extract(data,'$.enabled')=1
    AND COALESCE(json_extract(data,'$.archived'),0)=0
    AND COALESCE(json_extract(data,'$.member_active'),1)!=0
    ORDER BY CAST(json_extract(data,'$.next_due') AS REAL) ASC`).all();
  const out = [];
  for (const row of rows) {
    const w = JSON.parse(row.data);
    const scopeRoom = w.rule?.room || (w.rule?.scope?.kind === 'room' ? w.rule.scope.id : null);
    if (scopeRoom !== roomId) continue;
    const nextDue = Number(w.next_due);
    if (!Number.isFinite(nextDue)) continue;
    if (!w.rule?.interval_ms && nextDue < nowMs - 60_000) continue;
    out.push({
      id: w.id,
      bot_id: w.bot_id,
      task_id: w.task_id || null,
      note: typeof w.rule?.note === 'string' ? w.rule.note.trim() : '',
      interval_ms: w.rule?.interval_ms || null,
      next_due: nextDue,
      revision: w.revision ?? 1,
    });
  }
  return out;
}

export function pauseRoomTimeWakeups(deliveryQueue, roomId, { taskId = null, taskIds = null, reason = 'stopped_by_user' } = {}) {
  if (!roomId) return [];
  const targetIds = taskIds ? new Set(taskIds) : (taskId ? new Set([taskId]) : null);
  const active = deliveryQueue.listRoomTimeWakeups(roomId);
  const paused = [];
  deliveryQueue.store.transaction(() => {
    for (const item of active) {
      if (targetIds && !targetIds.has(item.task_id)) continue;
      const current = deliveryQueue.store.get(wakeupRecords, item.id);
      if (!current || !current.enabled) continue;
      deliveryQueue.store.save(wakeupRecords, {
        id: current.id,
        enabled: false,
        disabled_reason: reason,
        revision: (current.revision ?? 0) + 1,
      });
      deliveryQueue.cancelRulePendingDeliveries(current.id, current.bot_id, reason);
      paused.push({ id: current.id, bot_id: current.bot_id, note: item.note });
    }
  });
  if (paused.length) {
    deliveryQueue.emit('wakeup', { room_id: roomId, paused_count: paused.length });
    deliveryQueue.emit('room', { id: roomId });
  }
  return paused;
}

export function purgeTaskDeliveries(deliveryQueue, roomId, taskIds = [], sessionIds = []) {
  const taskSet = new Set(Array.isArray(taskIds) ? taskIds : [taskIds].filter(Boolean));
  const sessionSet = new Set(Array.isArray(sessionIds) ? sessionIds : []);
  if (!taskSet.size && !sessionSet.size) return 0;
  let purged = 0;
  deliveryQueue.store.transaction(() => {
    if (sessionSet.size) {
      for (const row of deliveryQueue.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_waits WHERE kind='platform-waits'
          AND json_extract(data,'$.status') IN ('waiting','pending_delivery','received') ORDER BY created_at,rowid`).all()) {
        const wait = JSON.parse(row.data);
        if (wait.target?.kind === 'session' && sessionSet.has(wait.target.id)) {
          deliveryQueue.onWaitSettled?.(wait, 'cancelled');
          deliveryQueue.store.remove(waitRecords, wait.id);
          purged++;
        }
      }
    }
    for (const row of deliveryQueue.activeDeliveries.all()) {
      const item = JSON.parse(row.data);
      const matchesTask = Boolean(item.task_id && taskSet.has(item.task_id))
        || Boolean(item.parent_task_id && taskSet.has(item.parent_task_id));
      const matchesSession = Boolean(item.target?.kind === 'session' && sessionSet.has(item.target.id))
        || Boolean(item.session_id && sessionSet.has(item.session_id));
      if (!matchesTask && !matchesSession) continue;
      if (roomId && item.room_id && item.room_id !== roomId) continue;
      deliveryQueue.dequeueDelivery(item, 'cancelled');
      purged++;
    }
  });
  if (purged) deliveryQueue.emit('delivery');
  return purged;
}

export function removeAllForBot(deliveryQueue, botId) {
  deliveryQueue.store.transaction(() => {
    for (const wakeup of deliveryQueue.store.list(wakeupRecords)) {
      if (wakeup.bot_id === botId) deliveryQueue.store.remove(wakeupRecords, wakeup.id);
    }
  });
  deliveryQueue.purgePausedDeliveries(botId);
}
