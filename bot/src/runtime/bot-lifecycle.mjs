import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assertInstallationWritable, readInstallationState } from '../../../scripts/installation/installation-state.mjs';
import { botStateDbPath } from '../../../capabilities/bot-management/folders.mjs';
import { archiveColdBotTranscripts } from '../../../capabilities/shared/cold-archive.mjs';
import { BotStore } from '../storage/store.mjs';
import { UsageLedger } from '../agent/usage.mjs';
import { Inbox } from '../storage/inbox.mjs';
import { runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';

function boxId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw runtimeFailure('invalid_identity', 'Invalid Bot identity', 400);
  return id;
}

export class RuntimeGate {
  draining = false;
  closed = false;

  constructor({ dataRoot, beginDrain }) {
    this.dataRoot = dataRoot;
    this.beginDrain = beginDrain;
  }

  async checkInstallation() {
    const state = await readInstallationState(this.dataRoot);
    if (state && ['prepared', 'draining', 'converting', 'data_ready'].includes(state.phase)) this.beginDrain();
    if (this.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
  }
}

export class BotInboxes {
  inboxes = new Map();
  opening = new Map();

  constructor({ dataRoot, releaseRoot, platform, gate, controls, reconcileReturnWaits, emit }) {
    this.dataRoot = dataRoot;
    this.releaseRoot = releaseRoot;
    this.platform = platform;
    this.gate = gate;
    this.controls = controls;
    this.reconcileReturnWaits = reconcileReturnWaits;
    this.emit = emit;
  }

  openUsage() {
    try { this.usage = new UsageLedger(join(this.dataRoot, 'usage.sqlite')); }
    catch { console.error('The local usage report is unavailable'); }
  }

  async inbox(botId, { create = true } = {}) {
    const existing = this.inboxes.get(botId);
    if (existing) return existing;
    if (this.gate.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closed', 503);
    if (this.opening.has(botId)) {
      const pending = await this.opening.get(botId);
      return pending || (create ? this.inbox(botId) : null);
    }
    const opening = this.open(boxId(botId), create);
    this.opening.set(botId, opening);
    try { return await opening; } finally { this.opening.delete(botId); }
  }

  async open(botId, create) {
    const state = await readInstallationState(this.dataRoot);
    if (state?.phase === 'prepared' || state?.phase === 'draining') {
      if (state.intake_closed) throw runtimeFailure('updating', 'Installation is no longer accepting events', 503);
    } else await assertInstallationWritable(this.dataRoot, this.releaseRoot);
    const file = botStateDbPath(this.dataRoot, botId);
    let inbox, store;
    try {
      if (!create) {
        try { await stat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      } else {
        await mkdir(dirname(file), { recursive: true });
      }
      store = new BotStore(file);
      const resolvePlatformEvent = eventId => {
        const ev = this.platform.store.get('platform-events', eventId);
        if (ev) return ev;
        const msg = this.platform.room?.getMessage?.(eventId);
        return msg ? this.platform.room.messageEventFor(msg) : null;
      };
      inbox = new Inbox(store, botId, { resolvePlatformEvent });
      store.transaction(() => {
        for (const run of inbox.list(R.run, 'state', 'running')) inbox.putRun({ id: run.id, state: 'interrupted' });
        for (const conversation of store.listRecords(R.conversation)) this.controls.syncConversationControl(inbox, conversation);
        this.reconcileReturnWaits(inbox);
      });
    } catch (error) {
      try { store?.close(); } catch {}
      throw Object.assign(runtimeFailure('bot_inbox_unavailable', 'The Bot inbox could not be opened', 503), { cause: error });
    }
    this.inboxes.set(botId, inbox);
    try { this.usage?.recoverBot(botId); }
    catch {
      this.usageRecoveryFailed = true;
      this.emit('engine.usage_unavailable', { bot_id: botId });
    }
    return inbox;
  }

  runMaintenance() {
    try { this.usage?.rollupOldUsage?.({ maxAgeDays: 30 }); } catch {}
    for (const inbox of this.inboxes.values()) {
      try { archiveColdBotTranscripts(inbox.store, inbox.store.path); } catch {}
    }
  }

  reclaimFreePages(maxPages = 128, options = undefined) {
    this.usage?.reclaimFreePages?.(maxPages, options);
    for (const inbox of this.inboxes.values()) inbox.store.reclaimFreePages(maxPages, options);
  }

  async dispose(id) {
    const pendingOpen = this.opening.get(id);
    if (pendingOpen) await pendingOpen.catch(() => {});
    const inbox = this.inboxes.get(id);
    if (inbox) {
      this.inboxes.delete(id);
      try { inbox.store.close(); } catch {}
    }
    try {
      await rm(join(this.dataRoot, 'bots', boxId(id)), { recursive: true, force: true });
    } catch {}
  }

  close() {
    this.reclaimFreePages(256);
    for (const inbox of this.inboxes.values()) inbox.store.close();
    this.usage?.close();
  }
}
