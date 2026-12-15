import { groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { cleanError } from '../storage/runtime-records.mjs';

export class DeliveryScheduler {
  constructor({ platform, gate, clean, emit, inboxes, inputs, receipts, ledger, dispatcher }) {
    this.platform = platform;
    this.gate = gate;
    this.clean = clean;
    this.emit = emit;
    this.inboxes = inboxes;
    this.inputs = inputs;
    this.receipts = receipts;
    this.ledger = ledger;
    this.dispatcher = dispatcher;
    this.deliveryCheckpoints = new WeakMap();
    this.platformChanges = platform.store.db.prepare('SELECT total_changes() AS local,data_version AS external FROM pragma_data_version');
  }

  wake() {
    if (this.gate.closed || this.gate.draining || this.platform.draining || this.pumpTask) return;
    if (!this.scheduled) {
      this.scheduled = setImmediate(() => {
        this.scheduled = null;
        this.pumpTask = this.pump().catch(error => this.emit('engine.runtime_error', this.clean.error(cleanError(error))))
          .finally(() => { this.pumpTask = null; });
      });
    }
  }

  async pump() {
    if (this.pumping || this.gate.closed || this.gate.draining || this.platform.draining) return;
    this.pumping = true;
    try {
      await this.gate.checkInstallation();
      this.inputs.recoverInputs();
      // Dispatch group-lead bots before specialists so lead fast_read runs first in the same tick
      // and updates live room presence before peer fast_read evaluates.
      const ordered = [...this.inboxes.values()].map(inbox => ({ inbox, bot: this.platform.store.get('platform-bots', inbox.botId) }))
        .sort((a, b) => Number(b.bot?.built_in_role?.id === groupLeadRole) - Number(a.bot?.built_in_role?.id === groupLeadRole));
      const shared = this.platformChanges.get();
      for (const { inbox, bot } of ordered) {
        try {
          this.receipts.flushInputs(inbox);
          const local = inbox.changes.get(), previous = this.deliveryCheckpoints.get(inbox);
          // Accepted receipts are also consumed when their routes settle. Recheck on a
          // database change, on restart, and periodically for an in-memory job transition.
          const stamp = [shared.local, shared.external, local.local, local.external].join('/');
          if (previous?.stamp !== stamp || Date.now() >= previous.nextCheck) {
            this.ledger.reconcileDeliveries(inbox);
            this.deliveryCheckpoints.set(inbox, { stamp, nextCheck: Date.now() + 15000 });
          }
          if (bot?.enabled) await this.dispatcher.dispatch(inbox, bot);
        } catch (error) {
          this.emit('engine.runtime_error', { bot_id: inbox.botId, ...this.clean.error(cleanError(error)) });
        }
      }
    } catch (error) {
      if (error.code !== 'updating') throw error;
    } finally { this.pumping = false; }
  }
}
