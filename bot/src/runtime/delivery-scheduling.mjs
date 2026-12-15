import { groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import {
  activeRunStates, botRef, cleanError, recordKey, runtimeRecords as R, terminalCallStates,
} from '../storage/runtime-records.mjs';
import * as runContext from '../context/run-context.mjs';

export async function receive(runtime, delivery) {
  if (runtime.closed) return { accepted: false, retryable: true, code: 'runtime_closed' };
  runtime.platform.getBot(delivery.bot_id);
  const inbox = runtime.inboxes.get(delivery.bot_id) || await runtime.inbox(delivery.bot_id);
  if (runContext.protectedEvent(delivery.event) &&
      !runtime.platform.canReadEvent(delivery.event, { actor: botRef(delivery.bot_id) }))
    return { accepted: false, retryable: false, code: 'access_revoked' };
  const receipt = inbox.receive(delivery);
  if (receipt.processed || receipt.waits.length) setImmediate(() => {
    if (!runtime.closed) runtime.consumeDeliveries(runtime.inboxes.get(delivery.bot_id), [receipt.event_id]);
  });
  runtime.wake();
  return receipt;
}

export function retainReturnWait(runtime, wait, delivery, inboxChecked) {
  const inbox = runtime.inboxes.get(wait.bot_id);
  if (!inbox) return !inboxChecked;
  try {
    const owner = inbox.run(wait.run_id);
    if (owner && (activeRunStates.has(owner.state) || owner.state === 'suspended')) {
      const local = inbox.wait(wait.id);
      if (local?.status !== 'inline' && local?.status !== 'access_revoked' && !terminalCallStates.has(local?.status)) return true;
      if (local?.status === 'unknown' && local.latest_event_id !== wait.latest_event_id) return true;
    }
    if (inboxChecked || delivery.status !== 'unknown') return false;
    // A finished owner may already have processed this delivery before its acknowledgement was lost.
    const received = inbox.store.getRecord(R.delivery, delivery.id);
    return received?.state === 'received' && (received.revision ?? 1) >= (delivery.revision ?? 1);
  } catch {
    // A temporarily unreadable inbox still owns its outstanding receipts.
    return true;
  }
}

export function deliveryRuns(runtime, botId, eventId) {
  const inbox = runtime.inboxes.get(botId);
  if (!inbox) return [];
  const ids = new Set(inbox.list(R.route, 'event_id', eventId).map(route => route.run_id).filter(Boolean));
  for (const row of inbox.store.db.prepare('SELECT run_id FROM runtime_completed_events WHERE event_id=?').all(eventId)) {
    if (row.run_id) ids.add(row.run_id);
  }
  return [...ids].flatMap(id => {
    const run = inbox.run(id);
    return run ? [{ run_id: id, state: run.state, starts: run.start_count ?? null, first_started_at: run.first_started_at ?? null }] : [];
  });
}

export function roomDeliveryDetails(runtime, botId, eventId) {
  const route = runtime.inboxes.get(botId)?.store.getRecord(R.route, recordKey(eventId, 'observation'));
  return route?.fast_read_diagnostic ? { fast_read_diagnostic: route.fast_read_diagnostic } : {};
}

export function wake(runtime) {
  if (runtime.closed || runtime.draining || runtime.platform.draining || runtime.pumpTask) return;
  if (!runtime.scheduled) {
    runtime.scheduled = setImmediate(() => {
      runtime.scheduled = null;
      runtime.pumpTask = runtime.pump().catch(error => runtime.emit('engine.runtime_error', runtime.clean.error(cleanError(error))))
        .finally(() => { runtime.pumpTask = null; });
    });
  }
}

export async function pump(runtime) {
  if (runtime.pumping || runtime.closed || runtime.draining || runtime.platform.draining) return;
  runtime.pumping = true;
  try {
    await runtime.checkInstallation();
    runtime.recoverInputs();
    // Dispatch group-lead bots before specialists so lead fast_read runs first in the same tick
    // and updates live room presence before peer fast_read evaluates.
    const ordered = [...runtime.inboxes.values()].map(inbox => ({ inbox, bot: runtime.platform.store.get('platform-bots', inbox.botId) }))
      .sort((a, b) => Number(b.bot?.built_in_role?.id === groupLeadRole) - Number(a.bot?.built_in_role?.id === groupLeadRole));
    const shared = runtime.platformChanges.get();
    for (const { inbox, bot } of ordered) {
      try {
        runtime.flushInputs(inbox);
        const local = inbox.changes.get(), previous = runtime.deliveryCheckpoints.get(inbox);
        // Accepted receipts are also consumed when their routes settle. Recheck on a
        // database change, on restart, and periodically for an in-memory job transition.
        const stamp = [shared.local, shared.external, local.local, local.external].join('/');
        if (previous?.stamp !== stamp || Date.now() >= previous.nextCheck) {
          runtime.reconcileDeliveries(inbox);
          runtime.deliveryCheckpoints.set(inbox, { stamp, nextCheck: Date.now() + 15000 });
        }
        if (bot?.enabled) await runtime.dispatch(inbox, bot);
      } catch (error) {
        runtime.emit('engine.runtime_error', { bot_id: inbox.botId, ...runtime.clean.error(cleanError(error)) });
      }
    }
  } catch (error) {
    if (error.code !== 'updating') throw error;
  } finally { runtime.pumping = false; }
}
