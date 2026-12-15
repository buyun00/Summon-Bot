import { join, resolve } from 'node:path';
import { readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import {
  activeRunStates, botRef, executionRef, runtimeFailure, runtimeRecords as R, sessionRef,
} from '../storage/runtime-records.mjs';
import { bindModel } from '../agent/model.mjs';
import { connectionPath } from '../agent/connections.mjs';
import { createRedactor } from './config.mjs';
import * as runContext from '../context/run-context.mjs';
import * as conversationInspection from './conversation-inspection.mjs';
import * as roomPresence from './room-presence.mjs';
import * as sessionInput from './session-input.mjs';
import * as deliveryDispatch from './dispatch.mjs';
import {
  alignBotOnEnable, checkInstallation, close, disposeBot, inbox, initialize, open,
  reclaimFreePages, stopBot,
} from './bot-lifecycle.mjs';
import { deliveryRuns, pump, receive, retainReturnWait, roomDeliveryDetails, wake } from './delivery-scheduling.mjs';
import {
  activeRoomMainJob, applyFastReadDirective, notifyRoomActivity, roomIdForConversation,
} from './room-activity.mjs';
import {
  dismissSuspendedRuns, purgeArchivedRoom, stopConversation, stopRoom, stopRoomBots,
} from './room-shutdown.mjs';
import { createRunJob } from './run-job.mjs';
import { launch } from './run-launch.mjs';
import {
  reconcileOrphanPiSessions, reconcileReturnWaits, recoverCalls, resumeAuthorizedRuns,
  resumeRecoveredRuns, retrySuspended, runMatchesRecoveryScope,
} from './run-recovery.mjs';

export class BotRuntime {
  constructor({ dataRoot, model = { connectionStore: connectionPath(dataRoot) }, platform, emit = () => {}, releaseRoot, clean = null }) {
    this.dataRoot = resolve(dataRoot);
    this.releaseRoot = releaseRoot || platform.releaseRoot;
    this.model = model;
    this.platform = platform;
    this.emit = emit;
    this.clean = typeof clean === 'function' ? clean : createRedactor({ model, configDir: join(this.dataRoot, 'config') });
    this.inboxes = new Map();
    this.deliveryCheckpoints = new WeakMap();
    this.platformChanges = platform.store.db.prepare('SELECT total_changes() AS local,data_version AS external FROM pragma_data_version');
    this.active = new Map();
    this.liveActivities = new Map();
    this.conversationActivities = new Map();
    this.starting = new Map();
    this.opening = new Map();
    this.recoveringInputs = new Map();
    this.missingRecoveryInboxes = new Set();
    this.draining = false;
    this.closed = false;
    this.pi = { start: options => this.startPi(options), inspect: (session, options) => this.inspectPi(session, options),
      submit: options => this.submitInput(options, true), stop: ({ session, suppressReceipt = false }) => this.stopConversation(session.conversation_id || session.id, { suppressReceipt }) };
  }

  async initialize() {
    return initialize(this);
  }

  async inbox(botId, { create = true } = {}) {
    return inbox(this, botId, { create });
  }

  async open(botId, create) {
    return open(this, botId, create);
  }

  reconcileReturnWaits(inbox) {
    return reconcileReturnWaits(this, inbox);
  }

  reconcileOrphanPiSessions() {
    return reconcileOrphanPiSessions(this);
  }

  inputWriterFinished(pid) {
    return sessionInput.inputWriterFinished(this, pid);
  }

  recoverInputs() {
    return sessionInput.recoverInputs(this);
  }

  async receive(delivery) {
    return receive(this, delivery);
  }

  async inboxReceipt(botId, deliveryId) { return (await this.inbox(botId, { create: false }))?.receipt(deliveryId) || null; }

  retainReturnWait(wait, delivery, inboxChecked) {
    return retainReturnWait(this, wait, delivery, inboxChecked);
  }

  deliveryRuns(botId, eventId) {
    return deliveryRuns(this, botId, eventId);
  }

  roomDeliveryDetails(botId, eventId) {
    return roomDeliveryDetails(this, botId, eventId);
  }

  wake() {
    return wake(this);
  }

  async pump() {
    return pump(this);
  }

  registered(conversation) {
    return this.platform.executions.record(executionRef(conversation.id));
  }

  register(inbox, conversation) {
    const current = this.platform.executions.registerConversation(conversation);
    return inbox.putConversation({ ...conversation, registered: true, control: current.control });
  }

  syncConversationControl(inbox, conversation) {
    if (!conversation) return;
    const control = this.registered(conversation)?.control;
    if (!control || JSON.stringify(control) === JSON.stringify(conversation.control)) return;
    inbox.store.transaction(() => {
      inbox.putConversation({ id: conversation.id, control });
      if (control.state !== 'active') return;
      for (const run of inbox.runs(conversation.id)) {
        if (activeRunStates.has(run.state) && run.control_version !== control.control_version)
          inbox.putRun({ id: run.id, control_version: control.control_version });
      }
    });
  }

  controlChanged(record) {
    const inbox = this.inboxes.get(record.bot_id);
    if (inbox) this.syncConversationControl(inbox, inbox.conversation(record.id));
  }

  async dispatch(inbox, bot) {
    return deliveryDispatch.dispatch(this, inbox, bot);
  }

  waitReady(inbox, run) {
    return deliveryDispatch.waitReady(this, inbox, run);
  }

  routePaused(inbox, route) {
    return deliveryDispatch.routePaused(this, inbox, route);
  }

  routeReady(inbox, route) {
    return deliveryDispatch.routeReady(this, inbox, route);
  }

  supersededProgress(inbox, route) {
    return deliveryDispatch.supersededProgress(this, inbox, route);
  }

  settledProgress(inbox, route) {
    return deliveryDispatch.settledProgress(this, inbox, route);
  }

  deadWaitRoute(inbox, route) {
    return deliveryDispatch.deadWaitRoute(this, inbox, route);
  }

  deadPiInputRoute(inbox, route) {
    return deliveryDispatch.deadPiInputRoute(this, inbox, route);
  }

  runMatchesRecoveryScope(inbox, conversation, run, bot, scope) {
    return runMatchesRecoveryScope(this, inbox, conversation, run, bot, scope);
  }

  resumeAuthorizedRuns(inbox, conversation, bot, recoveryScope = null) {
    return resumeAuthorizedRuns(this, inbox, conversation, bot, recoveryScope);
  }

  resumeRecoveredRuns(scope = null) {
    return resumeRecoveredRuns(this, scope);
  }

  conversationActive(conversation) {
    const control = this.registered(conversation)?.control || conversation.control;
    return control.state === 'active' && !this.targetPaused(conversation.session_id && sessionRef(conversation.session_id));
  }

  targetPaused(target) { return Boolean(target && this.platform.executions.record(target)?.control?.state === 'paused'); }
  localCallTarget(inbox, callId) {
    if (!callId) return undefined;
    const result = inbox.store.getRecord(R.call, callId)?.result;
    if (result?.target || result?.execution_ref) return result.target || result.execution_ref;
    const platformCall = this.platform.store.get('platform-calls', callId);
    return platformCall?.target || platformCall?.result?.execution_ref;
  }

  discard(inbox, routes, status) {
    return deliveryDispatch.discard(this, inbox, routes, status);
  }

  consumeDeliveries(inbox, eventIds) {
    return deliveryDispatch.consumeDeliveries(this, inbox, eventIds);
  }

  findCompletedRoomReply(botId, roomId, eventId) {
    return deliveryDispatch.findCompletedRoomReply(this, botId, roomId, eventId);
  }

  reconcileRoomReply(inbox, event) {
    return deliveryDispatch.reconcileRoomReply(this, inbox, event);
  }

  reconcileDeliveries(inbox) {
    return deliveryDispatch.reconcileDeliveries(this, inbox);
  }

  syncDelivery(inbox, receipt) {
    return deliveryDispatch.syncDelivery(this, inbox, receipt);
  }

  binding(bot, conversation) {
    if (conversation.binding) return conversation.binding;
    const purpose = conversation.kind === 'fast_read' ? 'fast_read' : 'conversation';
    const resolved = this.platform.models.resolveForBot(bot, purpose);
    const blocker = this.platform.modelAccessBlocker(botRef(bot.id), resolved?.connection_id);
    if (blocker) throw runtimeFailure('connection_forbidden', blocker.message, 403);
    return { name: bot.name, instructions: readBotInstructions(this.dataRoot, bot), public_duty: bot.public_duty || '', revision: bot.revision,
      built_in_role: bot.built_in_role ?? null, model: bindModel(this.model, resolved, purpose) };
  }

  activeRoomMainJob(botId, roomId) {
    return activeRoomMainJob(this, botId, roomId);
  }

  roomLivePresence(roomId) {
    return roomPresence.roomLivePresence(this, roomId);
  }

  applyFastReadDirective(botId, roomId, { runId, action, reason, source = 'fast_read' } = {}) {
    return applyFastReadDirective(this, botId, roomId, { runId, action, reason, source });
  }

  notifyRoomActivity(roomId, activity) {
    return notifyRoomActivity(this, roomId, activity);
  }

  launch(inbox, conversation, run, bot) {
    return launch(this, inbox, conversation, run, bot);
  }

  job(inbox, conversation, run, bot, binding, controller) {
    return createRunJob(this, inbox, conversation, run, bot, binding, controller);
  }

  authorizationView(context, conversation, inbox, run) {
    return runContext.authorizationView(this, context, conversation, inbox, run);
  }

  canReadPiInput(event, session) {
    return runContext.canReadPiInput(this, event, session);
  }

  async contextBoundary(job) {
    return runContext.contextBoundary(this, job);
  }

  sessionHistory(inbox, conversation, runId, view) {
    return runContext.sessionHistory(inbox, conversation, runId, view);
  }

  async readFor(job, ref) {
    try { return await this.platform.invoke('read', { ref }, job.context()); }
    catch (error) { if (error.status === 404 || error.status === 403) return null; throw error; }
  }

  async recoverCalls(job) {
    return recoverCalls(this, job);
  }

  async firstRun(session) {
    return sessionInput.firstRun(this, session);
  }

  async startPi(options) {
    return sessionInput.startPi(this, options);
  }

  async submitConversation(options) {
    return sessionInput.submitConversation(this, options);
  }

  async submitInput(options, forSession) {
    return sessionInput.submitInput(this, options, forSession);
  }

  acceptInput(destination, call, input, kind, runId) {
    return sessionInput.acceptInput(destination, call, input, kind, runId);
  }

  stageInputs(inbox, conversation, runId, status, result, options) {
    return sessionInput.stageInputs(this, inbox, conversation, runId, status, result, options);
  }

  stageInput(inbox, conversation, input, status, result, options) {
    return sessionInput.stageInput(inbox, conversation, input, status, result, options);
  }

  flushInputs(inbox) {
    return sessionInput.flushInputs(this, inbox);
  }

  locate(id) {
    return conversationInspection.locate(this, id);
  }

  inspectConversation(id, options) {
    return conversationInspection.inspectConversation(this, id, options);
  }

  conversationSummary(id) {
    return conversationInspection.conversationSummary(this, id);
  }

  inputRun(inbox, conversation, runs) {
    return conversationInspection.inputRun(this, inbox, conversation, runs);
  }

  latestRun(runs, id) {
    return conversationInspection.latestRun(this, runs, id);
  }

  runSummary(id, run) {
    return conversationInspection.runSummary(this, id, run);
  }

  async inspectPi(session, options) {
    return conversationInspection.inspectPi(this, session, options);
  }

  piAtRest(session) {
    return conversationInspection.piAtRest(this, session);
  }

  localInputState(inbox, conversation, sessionInput, last = this.inputRun(inbox, conversation)) {
    return conversationInspection.localInputState(this, inbox, conversation, sessionInput, last);
  }

  collectSelfClones(inbox, currentConversation, activeRoomId = null, originRoomId = null) {
    return conversationInspection.collectSelfClones(this, inbox, currentConversation, activeRoomId, originRoomId);
  }

  inspectCloneInternal(inbox, conversation, options = {}) {
    return conversationInspection.inspectCloneInternal(this, inbox, conversation, options);
  }

  inspectLocal(inbox, conversation, options = {}) {
    return conversationInspection.inspectLocal(this, inbox, conversation, options);
  }

  async stopConversation(id, { suppressReceipt = false } = {}) {
    return stopConversation(this, id, { suppressReceipt });
  }

  async stopRoomBots(roomId, botIds = []) {
    return stopRoomBots(this, roomId, botIds);
  }

  async stopRoom(roomId, memberIds = []) {
    return stopRoom(this, roomId, memberIds);
  }

  async dismissSuspendedRuns(roomId, { runId = null, botId = null } = {}) {
    return dismissSuspendedRuns(this, roomId, { runId, botId });
  }

  async purgeArchivedRoom(roomId, memberIds = []) {
    return purgeArchivedRoom(this, roomId, memberIds);
  }

  stopBot(id) {
    return stopBot(this, id);
  }

  async disposeBot(id) {
    return disposeBot(this, id);
  }

  async alignBotOnEnable(botId) {
    return alignBotOnEnable(this, botId);
  }

  retrySuspended(conversationId, runId) {
    return retrySuspended(this, conversationId, runId);
  }

  messageActivity(roomId, messageId) {
    return roomPresence.messageActivity(this, roomId, messageId);
  }

  roomIdForConversation(conversation) {
    return roomIdForConversation(this, conversation);
  }

  setLiveActivity(botId, roomId, options = {}) {
    return roomPresence.setLiveActivity(this, botId, roomId, options);
  }

  clearLiveActivity(botId, roomId, phases = null, conversation_id = null) {
    return roomPresence.clearLiveActivity(this, botId, roomId, phases, conversation_id);
  }

  conversationLiveProgress(conversationId) {
    return roomPresence.conversationLiveProgress(this, conversationId);
  }

  roomActivities(roomId, sessions) {
    return roomPresence.roomActivities(this, roomId, sessions);
  }

  roomHasActiveWork(roomId) {
    return roomPresence.roomHasActiveWork(this, roomId);
  }

  botActivityState(bot, sessions) {
    return roomPresence.botActivityState(this, bot, sessions);
  }

  suspendedRunsForRoom(roomId) {
    return roomPresence.suspendedRunsForRoom(this, roomId);
  }

  setDraining(value) { this.draining = value; if (!value) this.wake(); }
  beginDrain() {
    this.setDraining(true);
    return {
      running: [...this.active.values()].map(job => job.runId),
      fast_read: this.fastRead ? this.fastRead.drainActive().map(item => item.id) : [],
      pulse_glance: this.pulseGlance ? this.pulseGlance.drainActive().map(item => item.id) : [],
      reflection: this.reflection ? this.reflection.activeList().map(item => item.id) : [],
    };
  }

  drainStatus() {
    const active = [
      ...this.activeRuns().map(job => ({ ...job, id: job.run_id, kind: 'run', status: 'running' })),
      ...(this.fastRead ? this.fastRead.drainActive() : []),
      ...(this.pulseGlance ? this.pulseGlance.drainActive() : []),
      ...(this.reflection ? this.reflection.activeList() : []),
    ];
    if (this.pumping) active.push({ id: 'bot-runtime', kind: 'runtime', status: 'writing' });
    for (const inbox of this.inboxes.values()) {
      this.flushInputs(inbox);
      for (const input of inbox.list(R.input, 'receipt_pending', 'pending')) active.push({ id: input.id, kind: 'call_receipt', status: 'pending' });
    }
    for (const id of this.opening.keys()) active.push({ id, kind: 'bot', status: 'opening' });
    return { active };
  }

  activeRuns() { return [...this.active.values()].map(job => ({ run_id: job.runId, bot_id: job.inbox.botId, conversation_id: job.conversation.id })); }

  async checkInstallation() {
    return checkInstallation(this);
  }

  reclaimFreePages(maxPages = 128) {
    return reclaimFreePages(this, maxPages);
  }

  async close() {
    return close(this);
  }
}
