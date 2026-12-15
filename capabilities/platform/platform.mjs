import { botMaintenanceLeadId, eggbotRole } from '../bot-management/roles.mjs';
import { BotManager, botRecords } from '../bot-management/service.mjs';
import { EngineManager } from '../engines/service.mjs';
import { CapabilityProfile } from '../engines/capability-profile.mjs';
import { CapabilityManager } from '../skills/service.mjs';
import { KnowledgeManager } from '../knowledge/service.mjs';
import { Files } from '../filesystem/files.mjs';
import { runWebSearch } from '../services/web-search.mjs';
import { localWebBridge, manageHub } from './hub-settings.mjs';
import { compactEnginesSnapshot, compactModelsSettingsSnapshot } from './model-engine-settings.mjs';
import { Calls } from './calls.mjs';
import { user } from './contract.mjs';
import { Deliveries } from './delivery.mjs';
import { Executions } from './executions.mjs';
import { HostResources } from './resources.mjs';
import { TaskManager } from './tasks.mjs';
import { WebhookManager } from './webhooks.mjs';
import { RoomWork } from './room-work.mjs';
import { AttentionField } from './attention-field.mjs';
import { ActivationNerves } from './activation-nerves.mjs';
import { CognitionStore } from './cognition-store.mjs';
import { CognitionResolver } from './cognition-resolver.mjs';
import { AttentionScheduler } from './attention-scheduler.mjs';
import { userDisplayName } from './user-profile.mjs';
import { SelfUpdateService } from '../services/self-update.mjs';
import * as toolArguments from './tool-arguments.mjs';
import * as resourceQueries from './resource-queries.mjs';
import * as visibility from './resource-visibility.mjs';
import * as roomActivity from './room-activity.mjs';
import * as hostSettings from './host-settings.mjs';
import * as projectWorkspaces from './project-workspaces.mjs';
import * as executionLifecycle from './execution-lifecycle.mjs';
import * as toolExecution from './tool-execution.mjs';
import * as startup from './platform-startup.mjs';
import * as roomAdmin from './room-administration.mjs';
import * as authority from './platform-access.mjs';
import * as notifications from './room-notifications.mjs';
import * as fieldActions from './field-actions.mjs';
import * as summon from './summon-notifications.mjs';
import * as preparation from './session-preparation.mjs';

const inactiveSessions = new Set(['completed', 'failed', 'stopped', 'unsupported', 'cancelled', 'not_submitted', 'idle']);
const activeSessionWhere = `kind='platform-sessions' AND COALESCE(json_extract(data,'$.status'),'') NOT IN (${[...inactiveSessions].map(s => `'${s}'`).join(',')})
  AND NOT (json_extract(data,'$.status') IS 'unknown' AND json_extract(data,'$.safe_to_disconnect') IS 1)`;

export class SummonPlatform {
  constructor({ store, dataRoot, releaseRoot, models, attachments, workspaces = [], emit = () => {}, redact = null }) {
    Object.assign(this, { store, dataRoot, releaseRoot, models, attachments, emit, redact });
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_active_sessions ON records(created_at) WHERE ${activeSessionWhere}`);
    this.draining = false;
    this.roomActivitySeq = new Map();
    this.roomActivityLog = new Map();
    this.resources = new HostResources();
    this.manager = new BotManager({ store, dataRoot, releaseRoot, models, canUseModel: (actor, id) => this.canUseModel(actor, id) });
    this.engines = new EngineManager({ store, dataRoot, releaseRoot });
    this.capabilities = new CapabilityManager({ dataRoot, releaseRoot });
    this.knowledge = new KnowledgeManager({ dataRoot });
    this.deliveries = new Deliveries({ store, resources: this.resources, manager: this.manager, emit, chatroom: () => this.room,
      onEnqueue: () => this.scheduleFlush(),
      onWaitSettled: (wait, status, pos, availability) => this.calls?.recordSettledWait?.(wait, status, pos, availability),
      canReadEvent: (botId, event) => this.canReadEvent(event, { actor: { kind: 'bot', id: botId } }),
      canReadWait: (wait, event) => this.canReadReturnWait(wait, event.target),
      canReadReference: (ref, context) => this.canReadReference(ref, context) });
    this.calls = new Calls({ store, deliver: (event, waits, matchWakeups) => {
      for (const botId of new Set(waits.map(wait => wait.bot_id))) this.executions.retainUndelivered(event, botId);
      this.deliveries.queueEvent(event, waits, matchWakeups);
    },
      canReadTarget: (actor, ref, context, call) => this.canReadCallResult(call, ref, { ...context, actor }),
      inSharedRoom: (actor, rooms) => rooms.some(id => this.roomMembers(id).includes(actor.id)),
      resolveTargetOwner: target => {
        if (!target) return null;
        if (target.kind === 'session') return this.executions.record(target)?.execution_actor?.id ?? null;
        if (target.kind === 'conversation') return this.executions.record(target)?.bot_id ?? null;
        return null;
      },
      spaceFor: ref => ['session', 'conversation'].includes(ref?.kind) ? this.executions.record(ref)?.space : ref,
      sessionMeta: ref => {
        if (ref?.kind !== 'session') return null;
        const session = this.executions.record(ref);
        if (!session) return null;
        return {
          origin_room: session.origin_room ?? null,
          origin_message_id: session.origin_message_id ?? null,
          owner_conversation_id: session.owner_conversation_id ?? null,
        };
      },
      resolveMessage: id => this.room?.projectMessage?.(this.room.messageRow.get(id)) || null });
    this.executions = new Executions({ store, platform: this, calls: this.calls, resources: this.resources });
    this.roomWork = new RoomWork(this);
    this.tasks = new TaskManager(this);
    this.webhooks = new WebhookManager(this);
    this.field = new AttentionField({ store, dataRoot, emit });
    this.cognitionStore = new CognitionStore({ store, emit });
    this.cognitionResolver = new CognitionResolver({ platform: this, cognitionStore: this.cognitionStore });
    this.attentionScheduler = new AttentionScheduler({ platform: this, cognitionStore: this.cognitionStore, cognitionResolver: this.cognitionResolver });
    this.resources.setForegroundHook(info => this.attentionScheduler.preemptForForeground(info));
    this.nerves = new ActivationNerves(this);
    this.capabilityProfile = new CapabilityProfile(this);
    this.selfUpdate = new SelfUpdateService({ dataRoot, releaseRoot, platform: this });
    this.workspaces = workspaces;
  }

  attach({ room, runtime, exec, secrets = null }) {
    Object.assign(this, { room, runtime, exec, ...(secrets ? { secrets } : {}) });
    this.attachments ??= room?.attachments;
    this.files = new Files({ store: this.store, room, attachments: this.attachments, dataRoot: this.dataRoot,
      canReadSpace: (actor, space, context) => this.canReadSpace(actor, space, context),
      canWriteSpace: (actor, space, context) => this.canWriteSpace(actor, space, context),
      canReadReference: (ref, context) => this.canReadReference(ref, context),
      projectFileAccess: (ref, context, write) => this.projectFileAccess(ref, context, write),
      projectFileDirectories: () => this.projectFileDirectories(),
      assertShareable: (ref, options) => this.assertShareable(ref, options), notify: event => this.deliveries.queueEvent(event) });
    this.nerves.start();
  }

  ensureDefaultWorkspace() {
    return projectWorkspaces.ensureDefaultWorkspace(this);
  }

  rebuildKnowledgeIndex() {
    return startup.rebuildKnowledgeIndex(this);
  }

  initializeDefaults() {
    return startup.initializeDefaults(this);
  }

  checkWorkEngine(engineId, options = {}) {
    return startup.checkWorkEngine(this, engineId, options);
  }

  onboardingState(catalog) {
    return hostSettings.onboardingState(this, catalog);
  }

  startOnboarding(options = {}) {
    return hostSettings.startOnboarding(this, options);
  }

  finishOnboarding() {
    return hostSettings.finishOnboarding(this);
  }

  readUiPreferences() {
    return hostSettings.readUiPreferences(this);
  }

  writeUiPreferences(input = {}) {
    return hostSettings.writeUiPreferences(this, input);
  }

  currentRoomActivitySeq(roomId) {
    return roomActivity.currentRoomActivitySeq(this, roomId);
  }

  recentRoomActivities(roomId, afterSeq = 0, excludeActorId = null, excludeCallIds = null) {
    return roomActivity.recentRoomActivities(this, roomId, afterSeq, excludeActorId, excludeCallIds);
  }

  isRoomArchived(roomId) {
    if (!roomId) return false;
    return Boolean(this.store.get('rooms', roomId)?.archivedAt);
  }

  roomSharedResults(roomId, options = {}) {
    return roomActivity.roomSharedResults(this, roomId, options);
  }

  actorLabel(actorId) {
    if (!actorId || actorId === 'user') return userDisplayName(this.dataRoot);
    return this.store.get(botRecords, actorId)?.name || actorId;
  }

  recordRoomActivity(roomId, entry) {
    return roomActivity.recordRoomActivity(this, roomId, entry);
  }

  recordRoomMessageActivity(message) {
    return roomActivity.recordRoomMessageActivity(this, message);
  }

  describeRoomWriteActivity(name, args) {
    return roomActivity.describeRoomWriteActivity(name, args);
  }

  guardRoomWriteActivity(name, args, context, record) {
    return roomActivity.guardRoomWriteActivity(this, name, args, context, record);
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

  canConfigureEngine(actor) {
    return actor?.kind === 'user' || (actor?.kind === 'bot' && actor.id === botMaintenanceLeadId);
  }

  canWriteGlobalMemory(actor, roomId = null) {
    return roomAdmin.canWriteGlobalMemory(this, actor, roomId);
  }

  recordMemory(args, context) {
    return roomAdmin.recordMemory(this, args, context);
  }

  canConfigureCapability(actor, capabilityId) {
    if (this.canConfigureEngine(actor)) return true;
    if (this.capabilities.isBundled(capabilityId)) return false;
    if (actor?.kind !== 'bot') return false;
    const caller = this.store.get(botRecords, actor.id);
    if (caller?.built_in_role?.id === eggbotRole) return true;
    const existing = this.capabilities.readEntry(capabilityId, { lookupBot: id => this.store.get(botRecords, id) });
    if (!existing) return true;
    return !existing.owner_bot || existing.owner_bot === actor.id || existing.owner_alive === false;
  }

  applyAutoGroupNaming(roomId, botId, options = {}) {
    return roomAdmin.applyAutoGroupNaming(this, roomId, botId, options);
  }

  ensureRoomBase(botId, roomId) { return this.deliveries.ensureBase(botId, roomId); }
  removeRoomBase(botId, roomId) { return this.deliveries.removeBase(botId, roomId); }
  queueMessage(event) { return this.deliveries.queueMessage(event); }
  messageDeliveries(eventId) { return this.deliveries.messageDeliveries(eventId); }

  surfaceToSummon(input = {}) {
    return summon.surfaceToSummon(this, input);
  }

  readSurfacePreferences() {
    return summon.readSurfacePreferences(this);
  }

  isSurfaceMuted(labels = [], options = {}) {
    return summon.isSurfaceMuted(this, labels, options);
  }

  addSurfacePreference(rawRule) {
    return summon.addSurfacePreference(this, rawRule);
  }

  removeSurfacePreference(rawRule) {
    return summon.removeSurfacePreference(this, rawRule);
  }

  hostMessageDeliveries(eventId) {
    return this.messageDeliveries(eventId).map(item => ({ ...item, ...this.runtime.roomDeliveryDetails(item.bot_id, eventId) }));
  }
  eventDeliveries(eventId) {
    return this.hostMessageDeliveries(eventId).map(delivery => ({
      ...delivery, runs: this.runtime.deliveryRuns(delivery.bot_id, eventId),
    }));
  }
  scheduleFlush() {
    if (this.flushScheduled || !this.runtime) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      if (this.runtime && !this.runtime.closed) {
        this.deliveries.flush(this.runtime).catch(() => {});
      }
    });
  }

  consumeDelivery(botId, id, receipt) {
    this.deliveries.consume(botId, id, receipt);
    this.checkUnansweredFallbacks();
  }
  recordReceipt(callId, facts, sessionId) { return this.executions.receipt(sessionId, callId, facts); }
  roomMembers(id) { return this.deliveries.roomMembers(id); }

  accessFor(actor) {
    return authority.accessFor(this, actor);
  }

  botModelConnectionId(bot, purpose = 'conversation') {
    return authority.botModelConnectionId(this, bot, purpose);
  }

  modelAccessBlocker(actor, id) {
    return authority.modelAccessBlocker(this, actor, id);
  }

  canUseModel(actor, id) {
    return authority.canUseModel(this, actor, id);
  }

  visibleBot(bot, context) {
    if (!bot) return false;
    if (context.actor.kind === 'user') return true;
    return !bot.archivedAt;
  }

  canFindTeam(context) {
    return context.actor.kind === 'user' || context.actor.kind === 'bot';
  }

  canReadRoomHistory(actor, space) {
    return visibility.canReadRoomHistory(this, actor, space);
  }

  canReadSpace(actor, space, context = {}) {
    return visibility.canReadSpace(this, actor, space, context);
  }

  canWriteSpace(actor, space, context = {}) {
    return visibility.canWriteSpace(this, actor, space, context);
  }

  canReadReturnWait(wait, target) {
    return visibility.canReadReturnWait(this, wait, target);
  }

  canReadCallResult(call, target, context) {
    return visibility.canReadCallResult(this, call, target, context);
  }

  canReadEvent(event, context) {
    return visibility.canReadEvent(this, event, context);
  }

  canReadReference(ref, context) {
    return visibility.canReadReference(this, ref, context);
  }

  assertShareable(ref, options) {
    return visibility.assertShareable(this, ref, options);
  }

  workspaceRecords() {
    return projectWorkspaces.workspaceRecords(this);
  }

  projectRoom(context) {
    return projectWorkspaces.projectRoom(this, context);
  }

  bindRoomWorkspace(value, actor, mode) {
    return projectWorkspaces.bindRoomWorkspace(this, value, actor, mode);
  }

  protectedRuntimeDirectories() {
    return projectWorkspaces.protectedRuntimeDirectories(this);
  }

  authorizedDirectory(path) {
    return projectWorkspaces.authorizedDirectory(this, path);
  }

  workspaceAvailable(id) {
    return projectWorkspaces.workspaceAvailable(this, id);
  }

  workspace(pathOrRef, context) {
    return projectWorkspaces.workspace(this, pathOrRef, context);
  }

  projectFileAccess(ref, context, write = false) {
    return projectWorkspaces.projectFileAccess(this, ref, context, write);
  }

  projectFileDirectories() {
    return projectWorkspaces.projectFileDirectories(this);
  }

  configureWorkspace(input) {
    return projectWorkspaces.configureWorkspace(this, input);
  }

  async localWebBridge() {
    return localWebBridge(this.dataRoot);
  }

  manageWebhooks(args, context) {
    return roomAdmin.manageWebhooks(this, args, context);
  }

  async manageHub(args) {
    return manageHub(await this.localWebBridge(), args);
  }

  async compactModelsSettingsSnapshot() {
    return compactModelsSettingsSnapshot(this.models);
  }

  async compactEnginesSnapshot(options = {}) {
    return compactEnginesSnapshot(this, options);
  }

  async manageSettings(args, context) {
    return hostSettings.manageSettings(this, args, context);
  }

  async webSearch(args) {
    return runWebSearch(this, args);
  }

  manageField(args, context) {
    return fieldActions.manageField(this, args, context);
  }

  configureAccess(id, input, context) {
    return authority.configureAccess(this, id, input, context);
  }

  canUseResources(actor, refs, context = {}) {
    return authority.canUseResources(this, actor, refs, context);
  }

  assertSessionAuthority(session) {
    return authority.assertSessionAuthority(this, session);
  }

  assertCanSubmit(context, session) {
    return authority.assertCanSubmit(this, context, session);
  }

  prepareSession(args, context, call, options) {
    return preparation.prepareSession(this, args, context, call, options);
  }

  activeSessions(exclude) {
    return this.store.db.prepare(`SELECT count(*) AS n FROM records INDEXED BY platform_active_sessions WHERE ${activeSessionWhere} AND id IS NOT ?`).get(exclude ?? null).n;
  }

  activeSessionRecords() {
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_sessions WHERE ${activeSessionWhere} ORDER BY created_at,rowid`).all().map(row => JSON.parse(row.data));
  }

  isActiveSession(session) {
    return !inactiveSessions.has(session.status) && (session.status !== 'unknown' || session.safe_to_disconnect !== true);
  }

  context(context) {
    return authority.context(this, context);
  }

  assertRunAllowed(input, options = {}) {
    return authority.assertRunAllowed(this, input, options);
  }

  executionView(input) {
    return authority.executionView(this, input);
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
    return toolExecution.invoke(this, name, args, input);
  }

  stripHandlePrefix(value) {
    return toolArguments.stripHandlePrefix(value);
  }

  resolveHandle(value, kind, context, options = {}) {
    return toolArguments.resolveHandle(this, value, kind, context, options);
  }

  resolveExecutionTarget(rawTarget, actionKind, context, currentRoomId) {
    return toolArguments.resolveExecutionTarget(this, rawTarget, actionKind, context, currentRoomId);
  }

  normalizeToolArgs(name, rawArgs, context) {
    return toolArguments.normalizeToolArgs(this, name, rawArgs, context);
  }

  async executeTool(name, rawArgs, input) {
    return toolExecution.executeTool(this, name, rawArgs, input);
  }

  write(name, args, context, call, workspaceFile) {
    return toolExecution.write(this, name, args, context, call, workspaceFile);
  }

  sessionReceiptPreview(session, context) {
    return resourceQueries.sessionReceiptPreview(this, session, context);
  }

  searchableTexts(kind, item, context) {
    return resourceQueries.searchableTexts(this, kind, item, context);
  }

  async find(args, context) {
    return resourceQueries.find(this, args, context);
  }

  workspaceEntries(args, context) {
    return projectWorkspaces.workspaceEntries(this, args, context);
  }

  async streamWorkspaceFile(workspaceId, path, context, options = {}) {
    return projectWorkspaces.streamWorkspaceFile(this, workspaceId, path, context, options);
  }

  async read(args, context) {
    return resourceQueries.read(this, args, context);
  }

  async stopBotExternalSessions(botId, actor = user) {
    return executionLifecycle.stopBotExternalSessions(this, botId, actor);
  }

  stripRemovedFromSharedSessions(roomId, removedIds) {
    return executionLifecycle.stripRemovedFromSharedSessions(this, roomId, removedIds);
  }

  async archiveBot(id, revision, actor = user) {
    return executionLifecycle.archiveBot(this, id, revision, actor);
  }

  async restoreBot(id, revision, actor = user) {
    return executionLifecycle.restoreBot(this, id, revision, actor);
  }

  async deleteBot(id, revision, actor = user) {
    return executionLifecycle.deleteBot(this, id, revision, actor);
  }

  async archiveRoom(roomId, revision, actor = user) {
    return executionLifecycle.archiveRoom(this, roomId, revision, actor);
  }

  async restoreRoom(roomId, revision, actor = user) {
    return executionLifecycle.restoreRoom(this, roomId, revision, actor);
  }

  async stopRoom(roomId, actor = user, options = {}) {
    return executionLifecycle.stopRoom(this, roomId, actor, options);
  }

  retryExecution(request, actor = user) {
    return executionLifecycle.retryExecution(this, request, actor);
  }

  async settleBot(id, control) {
    return executionLifecycle.settleBot(this, id, control);
  }

  sessionDependsOn(session, ref) {
    return executionLifecycle.sessionDependsOn(this, session, ref);
  }

  async revokeSessions(affected) {
    return executionLifecycle.revokeSessions(this, affected);
  }

  async stopRevoked(session, call) {
    return executionLifecycle.stopRevoked(this, session, call);
  }

  deliverSessionAlert(sessionId, alert) {
    return notifications.deliverSessionAlert(this, sessionId, alert);
  }

  deliverResultToHost(input) {
    return notifications.deliverResultToHost(this, input);
  }

  naturalFallbackBot(room) {
    return notifications.naturalFallbackBot(this, room);
  }

  roomMessageStatus(roomId, message) {
    return notifications.roomMessageStatus(this, roomId, message);
  }

  checkUnansweredFallbacks() {
    return notifications.checkUnansweredFallbacks(this);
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
    return startup.recoverCalls(this);
  }
}
