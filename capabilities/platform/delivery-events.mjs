import { keyOf } from './contract.mjs';
import { wakeupRecords, wakeupRunRecords, platformAuthor } from './delivery-records.mjs';

export class WakeupEvents {
  constructor({ store, emit, canReadReference, enqueue, cancelRulePendingDeliveries, noteRoomActivity }) {
    this.store = store;
    this.emit = emit;
    this.canReadReference = canReadReference;
    this.enqueue = enqueue;
    this.cancelRulePendingDeliveries = cancelRulePendingDeliveries;
    this.noteRoomActivity = noteRoomActivity;
    this.wakeupRunsByRule = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeup-runs'
      AND json_extract(data,'$.wakeup_id')=? ORDER BY rowid DESC LIMIT 5`);
    this.dueWakeups = store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
      AND json_extract(data,'$.rule.kind')='time' AND CAST(json_extract(data,'$.next_due') AS REAL)<=?
      AND json_extract(data,'$.enabled') AND json_extract(data,'$.archived') IS NOT 1 ORDER BY created_at,rowid`);
  }

  recentRunsFor(wakeupId) {
    return this.wakeupRunsByRule.all(wakeupId).map(row => JSON.parse(row.data));
  }

  recordWakeupRun(wakeup, event, { scheduledAt = null, misfired = false } = {}) {
    if (!wakeup || wakeup.rule?.kind === 'room_base') return null;
    const nowIso = new Date().toISOString();
    const id = keyOf('wakeup_run', wakeup.id, event.id);
    if (this.store.get(wakeupRunRecords, id)) return this.store.get(wakeupRunRecords, id);
    return this.store.save(wakeupRunRecords, {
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

  recordWakeupOutcome(eventId, botId, { outcome, outcome_ref = null, error = null } = {}) {
    const nowIso = new Date().toISOString();
    let updated = 0;
    for (const run of this.store.list(wakeupRunRecords)) {
      if (run.event_id !== eventId || (botId && run.bot_id !== botId)) continue;
      if (run.outcome !== 'pending' && outcome === 'quiet_no_action') continue;
      this.store.save(wakeupRunRecords, {
        id: run.id,
        consumed_at: run.consumed_at || nowIso,
        outcome,
        ...(outcome_ref ? { outcome_ref } : {}),
        ...(error ? { error } : {}),
      });
      updated++;
    }
    if (updated) this.emit('wakeup');
    return updated;
  }

  tickTime() {
    const preNow = Date.now();
    if (!this.dueWakeups.all(preNow).length) return;
    this.store.transaction(() => {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      for (const row of this.dueWakeups.all(now)) {
        const wakeup = JSON.parse(row.data);
        const { bot_id, rule } = wakeup;
        const scheduledMs = wakeup.next_due;
        const scheduledIso = new Date(scheduledMs).toISOString();
        if (rule.expires_at && Number.isFinite(Date.parse(rule.expires_at)) && Date.parse(rule.expires_at) <= now) {
          this.store.save(wakeupRecords, { id: wakeup.id, enabled: false, archived: true, next_due: null, disabled_reason: 'expired' });
          continue;
        }
        const next_due = rule.interval_ms ? scheduledMs + (Math.floor((now - scheduledMs) / rule.interval_ms) + 1) * rule.interval_ms : null;
        const targetBot = this.store.get('platform-bots', bot_id);
        if (!targetBot || !targetBot.enabled || targetBot.archivedAt) {
          this.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
          continue;
        }
        if (rule.scope?.kind === 'room' && this.store.get('rooms', rule.scope.id)?.archivedAt) {
          this.store.save(wakeupRecords, { id: wakeup.id, next_due, ...(!rule.interval_ms ? { enabled: false, archived: true } : {}) });
          continue;
        }
        if (rule.scope && !this.canReadReference(rule.scope, { actor: { kind: 'bot', id: bot_id } })) {
          this.store.save(wakeupRecords, {
            id: wakeup.id,
            enabled: false,
            next_due: null,
            disabled_reason: 'scope_unavailable',
            disabled_at: nowIso,
            revision: (wakeup.revision || 0) + 1,
          });
          this.emit('wakeup', { id: wakeup.id, disabled_reason: 'scope_unavailable' });
          continue;
        }
        // Built-in minimal misfire policy: recurring skips missed cycles and records stats; one-shot fires once marked misfired.
        if (rule.interval_ms) {
          const lagMs = now - scheduledMs;
          const graceMs = Math.min(60000, rule.interval_ms);
          if (lagMs > graceMs) {
            const skipped = Math.floor(lagMs / rule.interval_ms) + 1;
            this.store.save(wakeupRecords, {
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
        if (space.kind === 'room') this.noteRoomActivity(space.id, 'wakeup_time');
        const event = this.store.save('platform-events', {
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
        this.recordWakeupRun(wakeup, event, { scheduledAt: scheduledIso, misfired });
        this.enqueue(bot_id, event, [{ id: wakeup.id, revision: wakeup.revision, kind: 'time' }], []);
        this.store.save(wakeupRecords, {
          id: wakeup.id,
          next_due,
          last_event_id: event.id,
          ...(!rule.interval_ms ? { enabled: false, archived: true } : {}),
        });
      }
    });
  }

  listRoomTimeWakeups(roomId) {
    if (!roomId) return [];
    const nowMs = Date.now();
    const rows = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-wakeups'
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

  pauseRoomTimeWakeups(roomId, { taskId = null, taskIds = null, reason = 'stopped_by_user' } = {}) {
    if (!roomId) return [];
    const targetIds = taskIds ? new Set(taskIds) : (taskId ? new Set([taskId]) : null);
    const active = this.listRoomTimeWakeups(roomId);
    const paused = [];
    this.store.transaction(() => {
      for (const item of active) {
        if (targetIds && !targetIds.has(item.task_id)) continue;
        const current = this.store.get(wakeupRecords, item.id);
        if (!current || !current.enabled) continue;
        this.store.save(wakeupRecords, {
          id: current.id,
          enabled: false,
          disabled_reason: reason,
          revision: (current.revision ?? 0) + 1,
        });
        this.cancelRulePendingDeliveries(current.id, current.bot_id);
        paused.push({ id: current.id, bot_id: current.bot_id, note: item.note });
      }
    });
    if (paused.length) {
      this.emit('wakeup', { room_id: roomId, paused_count: paused.length });
      this.emit('room', { id: roomId });
    }
    return paused;
  }
}
