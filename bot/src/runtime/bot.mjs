import { join, resolve } from 'node:path';
import { assertInstallationWritable } from '../../../scripts/installation/installation-state.mjs';
import { inspectServiceLock } from '../../../scripts/installation/service-lock.mjs';
import { botRef, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';
import { protectedEvent } from '../context/run-context.mjs';
import { connectionPath } from '../agent/connections.mjs';
import { createRedactor } from './config.mjs';
import { BotInboxes, RuntimeGate } from './bot-lifecycle.mjs';
import { BotWorkers } from './bot-workers.mjs';
import { ConversationControls } from './conversation-controls.mjs';
import { ConversationInspector } from './conversation-inspection.mjs';
import { DeliveryLedger } from './delivery-ledger.mjs';
import { DeliveryScheduler } from './delivery-scheduling.mjs';
import { DeliveryDispatcher } from './dispatch.mjs';
import { DeepEngineRunner } from './deep-engine-runner.mjs';
import { RoomDeepTrackState } from './deep-track-state.mjs';
import { RunningJobs } from './room-activity.mjs';
import { RoomPresence } from './room-presence.mjs';
import { RoomShutdown } from './room-shutdown.mjs';
import { RunFailures } from './run-failure.mjs';
import { RunJobFactory } from './run-job.mjs';
import { RunLauncher } from './run-launch.mjs';
import { RunRecovery } from './run-recovery.mjs';
import { InputReceipts, SessionInputs } from './session-input.mjs';
import { inspectVisual } from './visual-inspector.mjs';

export class BotRuntime {
  constructor({ dataRoot, model = { connectionStore: connectionPath(dataRoot) }, platform, emit = () => {}, releaseRoot, clean = null }) {
    this.dataRoot = resolve(dataRoot);
    this.releaseRoot = releaseRoot || platform.releaseRoot;
    this.model = model;
    this.platform = platform;
    this.emit = emit;
    this.clean = typeof clean === 'function' ? clean : createRedactor({ model, configDir: join(this.dataRoot, 'config') });

    this.workers = new BotWorkers();
    const gate = new RuntimeGate({ dataRoot: this.dataRoot, beginDrain: () => this.beginDrain() });
    const jobs = new RunningJobs();
    const controls = new ConversationControls({ platform });
    const directory = new BotInboxes({
      dataRoot: this.dataRoot, releaseRoot: this.releaseRoot, platform, gate, controls, emit,
      reconcileReturnWaits: inbox => this.recovery.reconcileReturnWaits(inbox),
    });
    const { inboxes } = directory;
    const { active } = jobs;
    const fastRead = () => this.fastRead;
    const taskObserver = () => this.taskObserver;
    const wake = () => this.wake();
    const ledger = new DeliveryLedger({ platform, inboxes, active, controls });
    const receipts = new InputReceipts({ platform, emit, clean: this.clean });
    const presence = new RoomPresence({ platform, active, inboxes, emit, fastRead });
    const deepTrack = new RoomDeepTrackState();
    const deepEngineRunner = new DeepEngineRunner({
      platform, runtime: this, deepTrack, presence, ledger, emit, clean: this.clean,
    });
    const inspection = new ConversationInspector({ platform, dataRoot: this.dataRoot, directory, jobs });
    const factory = new RunJobFactory({
      platform, model, dataRoot: this.dataRoot, gate, controls, ledger, presence, inspection, inboxes, deepTrack,
    });
    const recovery = new RunRecovery({
      platform, inboxes, controls, receipts, inspection, wake, readFor: (job, ref) => factory.readFor(job, ref),
    });
    const inputs = new SessionInputs({
      platform, model, gate, jobs, directory, controls, inspection, factory, wake, emit, clean: this.clean,
    });
    const failures = new RunFailures({
      platform, ledger, controls, receipts, taskObserver, deepTrack, wake, emit, clean: this.clean,
    });
    const launcher = new RunLauncher({
      platform, gate, jobs, factory, recovery, presence, ledger, receipts, failures,
      engine: () => this.engine, taskObserver, deepTrack, emit,
    });
    const dispatcher = new DeliveryDispatcher({
      platform, jobs, controls, ledger, recovery, launcher, fastRead,
      pulseGlance: () => this.pulseGlance,
      deepTrack,
      deepEngineRunner: () => this.deepEngineRunner,
    });
    this.scheduler = new DeliveryScheduler({
      platform, gate, clean: this.clean, emit, inboxes, inputs, receipts, ledger, dispatcher,
    });
    this.shutdown = new RoomShutdown({
      platform, directory, active, inspection, controls, receipts, ledger, fastRead,
      reflection: () => this.reflection,
      tensionSupervisor: () => this.tensionSupervisor,
      deepEngineRunner: () => this.deepEngineRunner,
      deepTrack,
    });
    this.deepTrack = deepTrack;
    this.deepEngineRunner = deepEngineRunner;
    this.gate = gate;
    this.jobs = jobs;
    this.controls = controls;
    this.directory = directory;
    this.inspection = inspection;
    this.presence = presence;
    this.ledger = ledger;
    this.recovery = recovery;
    this.inputs = inputs;
    this.receipts = receipts;
    this.pi = {
      start: async options => inputs.startPi(options),
      inspect: async (session, options) => inspection.inspectPi(session, options),
      submit: async options => inputs.submitInput(options, true),
      stop: ({ session, suppressReceipt = false }) =>
        this.stopConversation(session.conversation_id || session.id, { suppressReceipt }),
    };
  }

  get active() { return this.jobs.active; }
  get inboxes() { return this.directory.inboxes; }
  get usage() { return this.directory.usage; }
  get usageRecoveryFailed() { return this.directory.usageRecoveryFailed; }
  get closed() { return this.gate.closed; }
  get engine() { return this.workers.engine; }
  get usageIncomplete() { return this.workers.usageIncomplete; }
  get fastRead() { return this.workers.fastRead; }
  get pulseGlance() { return this.workers.pulseGlance; }
  get reflection() { return this.workers.reflection; }
  get taskObserver() { return this.workers.taskObserver; }
  get roomDreamer() { return this.workers.roomDreamer; }

  inspectVisual(args, context) {
    return inspectVisual(this, args, context);
  }
  get tensionSupervisor() { return this.workers.tensionSupervisor; }
  get quotaAdvisor() { return this.workers.quotaAdvisor; }
  get disambiguateGateRelease() { return this.workers.disambiguateGateRelease; }

  async initialize() {
    await assertInstallationWritable(this.dataRoot, this.releaseRoot);
    this.directory.openUsage();
    try { this.usage?.recoverAllPending?.(); } catch {}
    this.workers.start({
      model: this.model, platform: this.platform, usage: this.usage, emit: this.emit, clean: this.clean,
      gate: this.gate, jobs: this.jobs, presence: this.presence, ledger: this.ledger,
      deepTrack: this.deepTrack, wake: () => this.wake(),
    });
    const submissions = this.platform.executions.pendingPiSubmissions();
    if (submissions.length) {
      try { this.inputs.ownsGateway = (await inspectServiceLock(this.dataRoot, 'gateway'))?.pid === process.pid; }
      catch { this.inputs.ownsGateway = false; }
    }
    for (const item of submissions) {
      this.inputs.recoveringInputs.set(item.call_id, { ...item, writer_finished: this.inputs.inputWriterFinished(item.writer_pid) });
    }
    const recoveringBots = new Set(submissions.map(item => item.bot_id));
    for (const bot of this.platform.manager.list()) {
      try {
        const inbox = await this.directory.inbox(bot.id, { create: false });
        if (!inbox && recoveringBots.has(bot.id)) this.inputs.missingRecoveryInboxes.add(bot.id);
      }
      catch (error) {
        if (error.code !== 'bot_inbox_unavailable') throw error;
        this.emit('engine.inbox_unavailable', { bot_id: bot.id });
      }
    }
    this.inputs.recoverInputs();
    this.recovery.reconcileOrphanPiSessions();
    this.interval = setInterval(() => this.wake(), 1000);
    this.interval.unref();
    this.wake();
    return this;
  }

  async receive(delivery) {
    if (this.closed) return { accepted: false, retryable: true, code: 'runtime_closed' };
    this.platform.getBot(delivery.bot_id);
    const inbox = this.inboxes.get(delivery.bot_id) || await this.directory.inbox(delivery.bot_id);
    if (protectedEvent(delivery.event) &&
        !this.platform.canReadEvent(delivery.event, { actor: botRef(delivery.bot_id) }))
      return { accepted: false, retryable: false, code: 'access_revoked' };
    const receipt = inbox.receive(delivery);
    if (receipt.processed || receipt.waits.length) setImmediate(() => {
      if (!this.closed) this.ledger.consumeDeliveries(this.inboxes.get(delivery.bot_id), [receipt.event_id]);
    });
    this.wake();
    return receipt;
  }

  async inboxReceipt(botId, deliveryId) {
    return (await this.directory.inbox(botId, { create: false }))?.receipt(deliveryId) || null;
  }

  retainReturnWait(wait, delivery, inboxChecked) {
    return this.ledger.retainReturnWait(wait, delivery, inboxChecked);
  }

  deliveryRuns(botId, eventId) {
    return this.ledger.deliveryRuns(botId, eventId);
  }

  roomDeliveryDetails(botId, eventId) {
    return this.ledger.roomDeliveryDetails(botId, eventId);
  }

  wake() {
    this.scheduler.wake();
  }

  controlChanged(record) {
    const inbox = this.inboxes.get(record.bot_id);
    if (inbox) this.controls.syncConversationControl(inbox, inbox.conversation(record.id));
  }

  resumeRecoveredRuns(scope = null) {
    if (scope?.kind === 'model') this.deepTrack?.clearAll?.();
    return this.recovery.resumeRecoveredRuns(scope);
  }

  notifyRoomActivity(roomId, activity) {
    if (!roomId || !activity || this.closed || this.gate.draining) return;
    // No blind stream aborts on peer chat messages: fast_read governs live coordination.
    // When a peer launches a non-exec work session (pi/codex/agy), let active room main bots'
    // fast_read inspect the live room state and optionally hint/interrupt their own work.
    if (activity.tool === 'open_session' && activity.engine && activity.engine !== 'exec') {
      this.fastRead?.watchPeerActivity?.(roomId, activity);
    }
  }

  async submitConversation(options) {
    return this.inputs.submitConversation(options);
  }

  inspectConversation(id, options) {
    return this.inspection.inspectConversation(id, options);
  }

  conversationSummary(id) {
    return this.inspection.conversationSummary(id);
  }

  inspectCloneInternal(inbox, conversation, options = {}) {
    return this.inspection.inspectCloneInternal(inbox, conversation, options);
  }

  async stopConversation(id, { suppressReceipt = false } = {}) {
    return this.shutdown.stopConversation(id, { suppressReceipt });
  }

  async stopRoomBots(roomId, botIds = []) {
    return this.shutdown.stopRoomBots(roomId, botIds);
  }

  async stopRoom(roomId, memberIds = []) {
    return this.shutdown.stopRoom(roomId, memberIds);
  }

  async dismissSuspendedRuns(roomId, { runId = null, botId = null } = {}) {
    return this.shutdown.dismissSuspendedRuns(roomId, { runId, botId });
  }

  async purgeArchivedRoom(roomId, memberIds = []) {
    return this.shutdown.purgeArchivedRoom(roomId, memberIds);
  }

  stopBot(id) {
    const jobs = [...this.active.values()].filter(job => job.inbox.botId === id);
    for (const job of jobs) job.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped'));
    return Promise.all([
      ...jobs.map(job => job.done),
      this.fastRead?.stopBot(id),
      this.pulseGlance?.stopBot(id),
      this.deepEngineRunner?.stopBot(id),
    ]).then(() => ({ status: 'stopped' }));
  }

  async disposeBot(id) {
    await this.stopBot(id);
    if (this.scheduler.pumpTask) await this.scheduler.pumpTask.catch(() => {});
    return this.directory.dispose(id);
  }

  async alignBotOnEnable(botId) {
    const inbox = await this.directory.inbox(botId, { create: false }).catch(() => null);
    if (!inbox) return;
    const now = new Date().toISOString();
    const cancelledEventIds = [];
    inbox.store.transaction(() => {
      for (const item of inbox.pending()) {
        if (item.wait_id || item.event?.type === 'call.receipt') continue;
        const { event, ...route } = item;
        inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
        cancelledEventIds.push(route.event_id);
      }
      for (const room of this.platform.room.rooms(botId)) {
        const latest = this.platform.room.lastSavedMessage.get(room.id);
        if (!latest) continue;
        const prior = inbox.store.getRecord(R.fastRead, room.id);
        if ((prior?.read_through_sequence ?? 0) >= latest.sequence) continue;
        inbox.store.putRecord(R.fastRead, {
          ...prior,
          id: room.id,
          bot_id: botId,
          room_id: room.id,
          read_through_id: latest.id,
          read_through_sequence: latest.sequence,
          updated_at: now,
        });
      }
    });
    if (cancelledEventIds.length) this.ledger.consumeDeliveries(inbox, cancelledEventIds);
  }

  retrySuspended(conversationId, runId) {
    return this.recovery.retrySuspended(conversationId, runId);
  }

  reconcileBotWaits(botIds) {
    for (const botId of botIds || []) {
      const inbox = this.inboxes.get(botId);
      if (inbox) {
        try { this.recovery.reconcileReturnWaits(inbox); } catch {}
      }
    }
  }

  reconcilePurgedDeliveries({ botIds = [], waitIds = [], eventIds = [] } = {}) {
    const waitSet = new Set(waitIds);
    const eventSet = new Set(eventIds);
    const ts = new Date().toISOString();
    let changed = false;
    for (const botId of botIds) {
      const inbox = this.inboxes.get(botId);
      if (!inbox) continue;
      try {
        inbox.store.transaction(() => {
          const touchedRunIds = new Set();
          for (const waitId of waitSet) {
            const wait = inbox.wait(waitId);
            if (wait && !['inline', 'access_revoked', 'completed', 'failed', 'cancelled', 'stopped'].includes(wait.status)) {
              inbox.store.putRecord(R.wait, { ...wait, status: 'cancelled', result_position: wait.result_position || 'cancelled' });
              if (wait.run_id) touchedRunIds.add(wait.run_id);
              changed = true;
            }
            for (const route of inbox.list(R.route, 'wait_id', waitId)) {
              if (route.state === 'pending') {
                inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts, purge_cleanup: true });
                if (route.run_id) touchedRunIds.add(route.run_id);
                changed = true;
              }
            }
          }
          for (const eventId of eventSet) {
            for (const route of inbox.list(R.route, 'event_id', eventId)) {
              if (route.state === 'pending') {
                inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts, purge_cleanup: true });
                if (route.run_id) touchedRunIds.add(route.run_id);
                changed = true;
              }
            }
          }
          this.recovery.reconcileReturnWaits(inbox, [...touchedRunIds]);
        });
      } catch {}
    }
    if (changed && !this.closed) this.wake();
  }

  messageActivity(roomId, messageId) {
    return this.presence.messageActivity(roomId, messageId);
  }

  conversationLiveProgress(conversationId) {
    return this.presence.conversationLiveProgress(conversationId);
  }

  roomActivities(roomId, sessions) {
    return this.presence.roomActivities(roomId, sessions);
  }

  botActivityState(bot, sessions) {
    return this.presence.botActivityState(bot, sessions);
  }

  suspendedRunsForRoom(roomId) {
    return this.presence.suspendedRunsForRoom(roomId);
  }

  setDraining(value) { this.gate.draining = value; if (!value) this.wake(); }
  beginDrain() {
    this.setDraining(true);
    return {
      running: [...this.active.values()].map(job => job.runId),
      ...this.workers.drainSnapshot(),
    };
  }

  drainStatus() {
    const active = [
      ...this.activeRuns().map(job => ({ ...job, id: job.run_id, kind: 'run', status: 'running' })),
      ...this.workers.drainActive(),
    ];
    if (this.scheduler.pumping) active.push({ id: 'bot-runtime', kind: 'runtime', status: 'writing' });
    for (const inbox of this.inboxes.values()) {
      this.receipts.flushInputs(inbox);
      for (const input of inbox.list(R.input, 'receipt_pending', 'pending')) active.push({ id: input.id, kind: 'call_receipt', status: 'pending' });
    }
    for (const id of this.directory.opening.keys()) active.push({ id, kind: 'bot', status: 'opening' });
    return { active };
  }

  activeRuns() {
    return this.jobs.activeRuns();
  }

  runMaintenance() {
    this.directory.runMaintenance?.();
  }

  reclaimFreePages(maxPages = 128, options = undefined) {
    this.directory.reclaimFreePages(maxPages, options);
  }

  async close() {
    this.gate.draining = true;
    this.gate.closed = true;
    clearInterval(this.interval);
    clearImmediate(this.scheduler.scheduled);
    for (const job of this.active.values()) job.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    const closing = this.workers.close();
    await Promise.allSettled([
      this.scheduler.pumpTask, this.deepEngineRunner?.close?.(), ...closing, ...this.directory.opening.values(), ...this.jobs.starting.values(),
    ]);
    this.directory.close();
  }
}
