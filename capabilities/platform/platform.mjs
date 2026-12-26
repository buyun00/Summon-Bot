import { BotManager, botRecords } from '../bot-management/service.mjs';
import { EngineManager } from '../engines/service.mjs';
import { CapabilityManager } from '../skills/service.mjs';
import { KnowledgeManager } from '../knowledge/service.mjs';
import { Files } from '../filesystem/files.mjs';
import { recoverCalls } from './platform-startup.mjs';
import { user } from './contract.mjs';
import { HostResources } from './resources.mjs';
import { userDisplayName } from './user-profile.mjs';
import { createCallRouting } from './call-routing.mjs';
import { createAttentionServices, createAccessServices, createHostSettings, createRoomServices, createHostIntegrations, createWorkServices } from './platform-services.mjs';
import { activeSessionRecords, indexActiveSessions, isActiveSession } from './execution-records.mjs';
import { ToolArguments } from './tool-arguments.mjs';
import { createResourceQueries, createToolExecutor } from './platform-tools.mjs';
import { RoomActivity } from './room-activity.mjs';
import { ProjectWorkspaces } from './project-workspaces.mjs';
import * as roomAdmin from './room-administration.mjs';
import * as fieldActions from './field-actions.mjs';
import * as summon from './summon-notifications.mjs';
import { prepareSession } from './session-preparation.mjs';

export class SummonPlatform {
  constructor({ store, dataRoot, releaseRoot, models, attachments, workspaces = [], emit = () => {}, redact = null }) {
    Object.assign(this, { store, dataRoot, releaseRoot, models, attachments, emit, redact });
    indexActiveSessions(store.db);
    this.draining = false;
    this.resources = new HostResources({ store });
    this.manager = new BotManager({ store, dataRoot, releaseRoot, models, canUseModel: (actor, id) => this.canUseModel(actor, id) });
    this.engines = new EngineManager({ store, dataRoot, releaseRoot });
    this.capabilities = new CapabilityManager({ dataRoot, releaseRoot });
    this.knowledge = new KnowledgeManager({ dataRoot });
    this.projects = new ProjectWorkspaces({
      store, dataRoot, releaseRoot, workspaces, emit,
      assertRunAllowed: context => this.assertRunAllowed(context),
      getFiles: () => this.files,
    });
    const routing = createCallRouting({
      store, manager: this.manager, emit,
      getRoom: () => this.room, getRuntime: () => this.runtime,
      record: ref => this.executions.record(ref),
      retainUndelivered: (event, botId) => this.executions.retainUndelivered(event, botId),
      canReadEvent: (event, context) => this.canReadEvent(event, context),
      canReadWait: (wait, target) => this.visibility.canReadReturnWait(wait, target),
      canReadReference: (ref, context) => this.canReadReference(ref, context),
      canReadTarget: (call, target, context) => this.visibility.canReadCallResult(call, target, context),
      canReadRoomHistory: (actor, space) => this.canReadRoomHistory(actor, space),
      canReadSession: (actor, target, context) => this.executions.canRead(target, this.executions.record(target), context),
    });
    this.deliveries = routing.deliveries;
    this.calls = routing.calls;
    Object.assign(this, createWorkServices(this));
    Object.assign(this, createAttentionServices(this));
    Object.assign(this, createHostIntegrations(this));
    Object.assign(this, createAccessServices(this));
    Object.assign(this, createHostSettings(this));
    Object.assign(this, createRoomServices(this));
    this.activity = new RoomActivity({
      store, actorLabel: id => this.actorLabel(id),
      listRoomMetadata: roomId => this.files.listRoomMetadata(roomId),
      notify: (roomId, entry) => this.runtime?.notifyRoomActivity?.(roomId, entry),
      finishConflict: (id, conflict) => this.calls.finish(id, 'completed', conflict),
    });
    this.toolArguments = new ToolArguments({
      store, calls: this.calls, tasks: this.tasks, executions: this.executions, deliveries: this.deliveries,
      workspaceRecords: () => this.workspaceRecords(),
      workspaceAvailable: (id, actor, context) => this.workspaceAvailable(id, actor, context),
      canReadEvent: (event, context) => this.canReadEvent(event, context),
      canReadRoomHistory: (actor, space) => this.canReadRoomHistory(actor, space),
      canReadReference: (ref, context) => this.canReadReference(ref, context),
      isActiveSession,
    });
    this.queries = createResourceQueries(this);
    this.tools = createToolExecutor(this);
  }

  attach({ room, runtime, exec, secrets = null }) {
    Object.assign(this, { room, runtime, exec, ...(secrets ? { secrets } : {}) });
    this.attachments ??= room?.attachments;
    this.files = new Files({ store: this.store, room, attachments: this.attachments, dataRoot: this.dataRoot,
      canReadSpace: (actor, space, context) => this.canReadSpace(actor, space, context),
      canReadRoomHistory: (actor, space) => this.canReadRoomHistory(actor, space),
      canWriteSpace: (actor, space, context) => this.canWriteSpace(actor, space, context),
      canReadReference: (ref, context) => this.canReadReference(ref, context),
      projectFileAccess: (ref, context, write) => this.projects.fileAccess(ref, context, write),
      projectFileDirectories: () => this.projects.protectedDirectories(),
      assertShareable: (ref, options) => this.assertShareable(ref, options),
      notify: event => {
        if (event?.type === 'file.revised' && event.ref?.id) {
          try {
            const savedFile = this.files?.get?.(event.ref.id);
            if (savedFile) this.cognitionStore?.indexFile?.(savedFile);
          } catch {}
        }
        this.deliveries.queueEvent(event);
      } });
    this.nerves.start();
  }

  rebuildKnowledgeIndex() {
    return this.startup.rebuildKnowledgeIndex();
  }

  initializeDefaults() {
    return this.startup.initializeDefaults();
  }

  checkWorkEngine(engineId, options = {}) {
    return this.startup.checkWorkEngine(engineId, options);
  }

  onboardingState(catalog) {
    return this.hostSettings.onboardingState(catalog);
  }

  startOnboarding(options = {}) {
    return this.hostSettings.startOnboarding(options);
  }

  finishOnboarding() {
    return this.hostSettings.finishOnboarding();
  }

  readUiPreferences() {
    return this.hostSettings.readUiPreferences();
  }

  writeUiPreferences(input = {}) {
    return this.hostSettings.writeUiPreferences(input);
  }

  currentRoomActivitySeq(roomId) {
    return this.activity.currentSequence(roomId);
  }

  recentRoomActivities(roomId, afterSeq = 0, excludeActorId = null, excludeCallIds = null) {
    return this.activity.recent(roomId, afterSeq, excludeActorId, excludeCallIds);
  }

  isRoomArchived(roomId) {
    if (!roomId) return false;
    return Boolean(this.store.get('rooms', roomId)?.archivedAt);
  }

  roomSharedResults(roomId, options = {}) {
    return this.activity.sharedResults(roomId, options);
  }

  actorLabel(actorId) {
    if (!actorId || actorId === 'user') return userDisplayName(this.dataRoot);
    return this.store.get(botRecords, actorId)?.name || actorId;
  }

  recordRoomMessageActivity(message) {
    return this.activity.recordMessage(message);
  }

  getBot(id) { return this.manager.get(id); }
  listBots() { return this.manager.list(); }

  workEngines(options = {}) {
    const available = this.engines.available(options);
    const catalog = (() => { try { return this.models.catalog(); } catch { return null; } })();
    return available.map(engine => {
      const tiers = this.models.engineTiers?.(engine.id) || null;
      const stamina = this.models.engineStaminaSummary?.(engine, catalog) || null;
      return {
        ...engine,
        ...(tiers && Object.keys(tiers).length ? { tiers } : {}),
        ...(stamina ? { stamina } : {}),
      };
    });
  }

  applyAutoGroupNaming(roomId, botId, options = {}) {
    return roomAdmin.applyAutoGroupNaming({ store: this.store, room: this.room }, roomId, botId, options);
  }

  ensureRoomBase(botId, roomId) { return this.deliveries.ensureBase(botId, roomId); }
  removeRoomBase(botId, roomId) { return this.deliveries.removeBase(botId, roomId); }
  queueMessage(event) { return this.deliveries.queueMessage(event); }
  messageDeliveries(eventId) { return this.deliveries.messageDeliveries(eventId); }

  surfaceToSummon(input = {}) {
    const { store, room, nerves, cognitionStore } = this;
    return summon.surfaceToSummon({ store, room, nerves, cognitionStore }, input);
  }

  readSurfacePreferences() {
    return summon.readSurfacePreferences(this.dataRoot);
  }

  isSurfaceMuted(labels = [], options = {}) {
    return summon.isSurfaceMuted(this.dataRoot, labels, options);
  }

  addSurfacePreference(rawRule, meta = {}) {
    return summon.addSurfacePreference(this.dataRoot, this.emit, rawRule, meta);
  }

  removeSurfacePreference(rawRule) {
    return summon.removeSurfacePreference(this.dataRoot, this.emit, rawRule);
  }

  eventDeliveries(eventId) {
    return this.messageDeliveries(eventId)
      .map(item => ({ ...item, ...this.runtime.roomDeliveryDetails(item.bot_id, eventId) }))
      .map(delivery => ({
        ...delivery, runs: this.runtime.deliveryRuns(delivery.bot_id, eventId),
      }));
  }
  consumeDelivery(botId, id, receipt) {
    this.deliveries.consume(botId, id, receipt);
    this.checkUnansweredFallbacks();
  }
  recordReceipt(callId, facts, sessionId) {
    return this.executions.receipt(sessionId, callId, facts);
  }
  roomMembers(id) { return this.deliveries.roomMembers(id); }

  accessFor(actor) {
    return this.authority.accessFor(actor);
  }

  botModelConnectionId(bot, purpose = 'conversation') {
    return this.authority.botModelConnectionId(bot, purpose);
  }

  modelAccessBlocker(actor, id) {
    return this.authority.modelAccessBlocker(actor, id);
  }

  canUseModel(actor, id) {
    return this.authority.canUseModel(actor, id);
  }

  visibleBot(bot, context) {
    if (!bot) return false;
    if (context.actor.kind === 'user') return true;
    return !bot.archivedAt;
  }

  canReadRoomHistory(actor, space) {
    return this.visibility.canReadRoomHistory(actor, space);
  }

  canParticipateInSpace(actor, space, options = {}) {
    return this.visibility.canParticipateInSpace(actor, space, options);
  }

  canWriteSpace(actor, space, context = {}) {
    return this.visibility.canWriteSpace(actor, space, context);
  }

  canDeliverToOriginRoom(owner, originRoom) {
    return this.visibility.canDeliverToOriginRoom(owner, originRoom);
  }

  canReadSpace(actor, space, context = {}) {
    return this.visibility.canReadSpace(actor, space, context);
  }

  canReadEvent(event, context) {
    return this.visibility.canReadEvent(event, context);
  }

  resolveRead(ref, context, audience = null) {
    return this.visibility.resolveRead(ref, context, audience);
  }

  canReadReference(ref, context) {
    return this.visibility.canReadReference(ref, context);
  }

  assertShareable(ref, options) {
    return this.visibility.assertShareable(ref, options);
  }

  commitExplicitShare(ref, options) {
    return this.visibility.commitExplicitShare(ref, options);
  }

  workspaceRecords() {
    return this.projects.records();
  }

  ensureRoomWorkspace(roomOrId) {
    return this.projects.ensureRoomWorkspace(roomOrId);
  }

  roomWorkspaces(roomOrId) {
    return this.projects.roomWorkspaces(roomOrId);
  }

  roomWorkspaceDocs(roomOrId, options = {}) {
    return this.projects.roomWorkspaceDocs(roomOrId, options);
  }

  projectRoom(context) {
    return this.projects.projectRoom(context);
  }

  bindAttachedWorkspaces(values, actor, mode) {
    return this.projects.bindAttached(values, actor, mode);
  }

  authorizedDirectory(path) {
    return this.projects.authorizedDirectory(path);
  }

  workspaceAvailable(id, actor = null, context = null) {
    return this.projects.available(id, actor, context);
  }

  workspace(pathOrRef, context) {
    return this.projects.workspace(pathOrRef, context);
  }

  configureWorkspace(input) {
    return this.projects.configure(input);
  }

  manageField(args, context) {
    const { store, nerves, field, cognitionStore, manager, tasks, deliveries, room, runtime, executions, attentionSurface, attentionScheduler, tensionSupervisor } = this;
    return fieldActions.manageField({
      store, nerves, field, cognitionStore, manager, tasks, deliveries, room, runtime, executions,
      attentionSurface, attentionScheduler, tensionSupervisor,
      roomMembers: id => this.roomMembers(id),
      roomWorkspaces: id => this.roomWorkspaces(id),
      workspaceRecords: () => this.workspaceRecords(),
      surfaceToSummon: input => this.surfaceToSummon(input),
    }, args, context);
  }

  configureAccess(id, input, context) {
    return this.authority.configureAccess(id, input, context);
  }

  canUseResources(actor, refs, context = {}) {
    return this.authority.canUseResources(actor, refs, context);
  }

  assertSessionAuthority(session) {
    return this.authority.assertSessionAuthority(session);
  }

  assertCanSubmit(context, session) {
    return this.authority.assertCanSubmit(context, session);
  }

  prepareSession(args, context, call, options) {
    const { store, room, emit, calls, draining, deliveries, tasks, roomWork, models, cognitionStore, resources, attentionScheduler } = this;
    return prepareSession({
      store, room, emit, calls, draining, deliveries, tasks, roomWork, models, cognitionStore, resources, attentionScheduler,
      getBot: id => this.getBot(id),
      roomMembers: id => this.roomMembers(id),
      canUseModel: (actor, id) => this.canUseModel(actor, id),
      canReadReference: (ref, ctx) => this.canReadReference(ref, ctx),
      projectRoom: ctx => this.projectRoom(ctx),
      ensureRoomWorkspace: roomOrId => this.ensureRoomWorkspace(roomOrId),
      roomWorkspaces: roomOrId => this.roomWorkspaces(roomOrId),
      workspace: (selection, ctx) => this.workspace(selection, ctx),
      workspaceRecords: () => this.workspaceRecords(),
      workEngines: () => this.workEngines(),
    }, args, context, call, options);
  }

  activeSessionRecords() {
    return activeSessionRecords(this.store.db);
  }

  isActiveSession(session) {
    return isActiveSession(session);
  }

  context(context) {
    return this.authority.context(context);
  }

  assertRunAllowed(input, options = {}) {
    return this.authority.assertRunAllowed(input, options);
  }

  executionView(input) {
    return this.authority.executionView(input);
  }

  async installDrain(state) {
    this.draining = ['prepared', 'draining'].includes(state?.phase);
    this.runtime.setDraining(this.draining);
    if (!this.draining) return { active: [], ready: true };
    const native = await this.exec.drainStatus();
    const active = native.active.filter(item => item.safe_to_disconnect !== true)
      .map(item => ({ kind: item.kind, id: item.id, status: item.status }));
    const jobs = await this.runtime.drainStatus();
    active.push(...jobs.active);
    for (const item of this.resources.recordCurrentUsage().pending) {
      if (item.resource === 'models') active.push({ kind: item.resource, id: item.id, status: 'running' });
    }
    if (this.deliveries.flushing) active.push({ kind: 'delivery', id: 'outbox', status: 'writing' });
    return { active, ready: active.length === 0 };
  }

  resourceSource(context, session) {
    return { submitted_by: context.submitted_by || context.actor, execution_actor: session?.execution_actor || context.actor,
      origin_bot: context.actor.kind === 'bot' ? context.actor.id : null, origin: context.origin,
      space: session?.space ?? context.conversation?.space ?? context.actor };
  }

  acquireModel(input, options = {}) {
    const context = this.assertRunAllowed(input);
    return this.resources.acquire('models', this.resourceSource(context, context.session), options);
  }

  async invoke(name, args, input) {
    return this.tools.invoke(name, args, input);
  }

  async executeTool(name, rawArgs, input) {
    return this.tools.executeTool(name, rawArgs, input);
  }

  async find(args, context) {
    return this.queries.find(args, context);
  }

  async streamWorkspaceFile(workspaceId, path, context, options = {}) {
    return this.projects.streamFile(workspaceId, path, context, options);
  }

  async read(args, context) {
    return this.queries.read(args, context);
  }

  get botStops() { return this.lifecycle.botStops; }

  async archiveBot(id, revision, actor = user) {
    return this.lifecycle.archiveBot(id, revision, actor);
  }

  async restoreBot(id, revision, actor = user) {
    return this.lifecycle.restoreBot(id, revision, actor);
  }

  async deleteBot(id, revision, actor = user) {
    return this.lifecycle.deleteBot(id, revision, actor);
  }

  async archiveRoom(roomId, revision, actor = user) {
    return this.lifecycle.archiveRoom(roomId, revision, actor);
  }

  async restoreRoom(roomId, revision, actor = user) {
    return this.lifecycle.restoreRoom(roomId, revision, actor);
  }

  promoteRoom(roomId, revision, actor = user) {
    return this.lifecycle.promoteRoom(roomId, revision, actor);
  }

  shelveRoom(roomId, revision, actor = user) {
    return this.lifecycle.shelveRoom(roomId, revision, actor);
  }

  unshelveRoom(roomId, revision, actor = user) {
    return this.lifecycle.unshelveRoom(roomId, revision, actor);
  }

  setRoomShelfPolicy(roomId, policy, revision, actor = user) {
    return this.lifecycle.setRoomShelfPolicy(roomId, policy, revision, actor);
  }

  dismissPromoteSuggestion(roomId, actor = user) {
    return this.lifecycle.dismissPromoteSuggestion(roomId, actor);
  }

  async stopRoom(roomId, actor = user, options = {}) {
    return this.lifecycle.stopRoom(roomId, actor, options);
  }

  retryExecution(request, actor = user) {
    return this.lifecycle.retryExecution(request, actor);
  }

  async revokeSessions(affected) {
    return this.lifecycle.revokeSessions(affected);
  }

  deliverSessionAlert(sessionId, alert) {
    return this.notifications.deliverSessionAlert(sessionId, alert);
  }

  deliverResultToHost(input) {
    return this.notifications.deliverResultToHost(input);
  }

  checkUnansweredFallbacks() {
    return this.notifications.checkUnansweredFallbacks();
  }

  async tick({ observations = true, deliveries = true } = {}) {
    this.selfUpdate?.onTick();
    if (!this.draining && observations) {
      this.deliveries.tickTime();
      this.checkUnansweredFallbacks();
      this.tasks.tick();
      this.nerves?.tick();
      this.attentionScheduler?.tick();
    }
    if (deliveries) await this.deliveries.flush(this.runtime);
  }

  recoverCalls() {
    return recoverCalls({
      store: this.store, calls: this.calls, manager: this.manager, deliveries: this.deliveries,
      cognitionStore: this.cognitionStore, resources: this.resources, attentionScheduler: this.attentionScheduler,
      activeSessionRecords: () => this.activeSessionRecords(),
      isRoomArchived: id => this.isRoomArchived(id),
      getExec: () => this.exec,
    });
  }
}
