import { PlatformAccess } from './platform-access.mjs';
import { ResourceVisibility } from './resource-visibility.mjs';
import { HostSettings } from './host-settings.mjs';
import { PlatformStartup } from './platform-startup.mjs';
import { ExecutionLifecycle } from './execution-lifecycle.mjs';
import { RoomNotifications } from './room-notifications.mjs';
import { CapabilityProfile } from '../engines/capability-profile.mjs';
import { SelfUpdateService } from '../services/self-update.mjs';
import { ActivationNerves } from './activation-nerves.mjs';
import { AttentionField } from './attention-field.mjs';
import { AttentionScheduler } from './attention-scheduler.mjs';
import { AttentionSurface } from './attention-surface.mjs';
import { TensionSupervisorService } from './tension-supervisor.mjs';
import { CognitionResolver } from './cognition-resolver.mjs';
import { CognitionStore } from './cognition-store.mjs';
import { Executions } from './executions.mjs';
import { isActiveSession } from './execution-records.mjs';
import { RoomWork } from './room-work.mjs';
import { TaskManager } from './tasks.mjs';
import { WebhookManager } from './webhooks.mjs';
import { InferenceSpeedService } from './inference-speed.mjs';

// These factories are the composition boundary. Only the named dependencies go to each
// service. Getters are for cycles, live state and bindings supplied later by attach().
export function createWorkServices(host) {
  const { store, dataRoot, models, emit, calls, resources, deliveries } = host;
  const activeSessionRecords = () => host.activeSessionRecords();
  const actorLabel = id => host.actorLabel(id);
  const roomMembers = id => host.roomMembers(id);
  const canReadSpace = (actor, space, context) => host.canReadSpace(actor, space, context);
  const canParticipateInSpace = (actor, space, options) => host.canParticipateInSpace(actor, space, options);
  const canDeliverToOriginRoom = (owner, originRoom) => host.canDeliverToOriginRoom(owner, originRoom);
  const canReadReference = (ref, context) => host.canReadReference(ref, context);
  const cognitionStore = new CognitionStore({ store, emit });
  const roomWork = new RoomWork({
    store, deliveries, roomMembers, canReadSpace, canParticipateInSpace, canReadReference, cognitionStore,
    canReadRoomHistory: (actor, space) => host.canReadRoomHistory(actor, space),
    get exec() { return host.exec; },
  });
  const executions = new Executions({
    store, calls, resources,
    platform: {
      store, dataRoot, models, emit, deliveries, roomWork, cognitionStore,
      activeSessionRecords, isActiveSession, actorLabel, roomMembers, canReadSpace, canParticipateInSpace, canDeliverToOriginRoom, canReadReference,
      get runtime() { return host.runtime; },
      get exec() { return host.exec; },
      get room() { return host.room; },
      get files() { return host.files; },
      get draining() { return host.draining; },
      get tasks() { return tasks; },
      get cognitionResolver() { return cognitionResolver; },
      get attentionScheduler() { return host.attentionScheduler; },
      get tensionSupervisor() { return host.tensionSupervisor; },
      workspaceRecords: () => host.workspaceRecords(),
      getBot: id => host.getBot(id),
      canReadRoomHistory: (actor, space) => host.canReadRoomHistory(actor, space),
      assertCanSubmit: (context, session) => host.assertCanSubmit(context, session),
      assertRunAllowed: (input, options) => host.assertRunAllowed(input, options),
      assertSessionAuthority: session => host.assertSessionAuthority(session),
      prepareSession: (args, context, call, options) => host.prepareSession(args, context, call, options),
      resourceSource: (context, session) => host.resourceSource(context, session),
      deliverResultToHost: input => host.deliverResultToHost(input),
    },
  });
  const tasks = new TaskManager({
    store, models, emit, deliveries, executions, calls, cognitionStore,
    activeSessionRecords, isActiveSession, actorLabel,
    get runtime() { return host.runtime; },
    get exec() { return host.exec; },
    get room() { return host.room; },
    get draining() { return host.draining; },
    get nerves() { return host.nerves; },
    get inferenceSpeed() { return inferenceSpeed; },
    get cognitionResolver() { return cognitionResolver; },
    get tensionSupervisor() { return host.tensionSupervisor; },
  });
  const inferenceSpeed = new InferenceSpeedService({
    store,
    models,
    engines: host.engines,
    emit,
    getRoom: () => host.room,
    getTasks: () => tasks,
    getExecutions: () => executions,
    getRuntime: () => host.runtime,
    getNerves: () => host.nerves,
    getField: () => host.field,
    canUseModel: (actor, id) => host.canUseModel(actor, id),
    activeSessionRecords,
  });
  const cognitionResolver = new CognitionResolver({
    cognitionStore,
    platform: {
      store, dataRoot, deliveries, tasks, canReadReference, canParticipateInSpace, isActiveSession,
      canReadRoomHistory: (actor, space) => host.canReadRoomHistory(actor, space),
      resolveRead: (ref, ctx, aud) => host.resolveRead(ref, ctx, aud),
      get queries() { return host.queries; },
      get room() { return host.room; },
      get files() { return host.files; },
      get attachments() { return host.attachments; },
      get field() { return host.field; },
      get tensionSupervisor() { return host.tensionSupervisor; },
    },
  });
  return { executions, roomWork, tasks, cognitionStore, cognitionResolver, inferenceSpeed };
}

export function createAttentionServices(host) {
  const { store, dataRoot, emit, engines, manager, models, resources, calls, deliveries,
    executions, cognitionStore, cognitionResolver } = host;
  const field = new AttentionField({ store, dataRoot, emit });
  const nerves = new ActivationNerves({
    store, dataRoot, emit, field, engines, manager, cognitionStore, deliveries,
    get runtime() { return host.runtime; },
    get draining() { return host.draining; },
    get capabilityProfile() { return capabilityProfile; },
    get inferenceSpeed() { return host.inferenceSpeed; },
    get attentionScheduler() { return attentionScheduler; },
    get attentionSurface() { return attentionSurface; },
    roomMembers: id => host.roomMembers(id),
    surfaceToSummon: input => host.surfaceToSummon(input),
    canUseModel: (actor, id) => host.canUseModel(actor, id),
    botModelConnectionId: (bot, purpose) => host.botModelConnectionId(bot, purpose),
  });
  const capabilityProfile = new CapabilityProfile({
    dataRoot, engines, models, nerves, workEngines: options => host.workEngines(options),
  });
  const attentionSurface = new AttentionSurface({
    store, field, cognitionStore,
    tasks: host.tasks,
    executions,
    getRoom: () => host.room,
    getRuntime: () => host.runtime,
    getNerves: () => nerves,
    emit,
  });
  const attentionScheduler = new AttentionScheduler({
    cognitionStore, cognitionResolver,
    platform: {
      store, dataRoot, models, engines, calls, resources, executions, nerves, field, attentionSurface, isActiveSession,
      deliveries,
      tasks: host.tasks,
      roomWorkspaces: id => host.roomWorkspaces(id),
      surfaceToSummon: input => host.surfaceToSummon(input),
      get tensionSupervisor() { return tensionSupervisor; },
      get inferenceSpeed() { return host.inferenceSpeed; },
      get capabilityProfile() { return capabilityProfile; },
      get room() { return host.room; },
      get runtime() { return host.runtime; },
      get draining() { return host.draining; },
    },
  });
  const tensionSupervisor = new TensionSupervisorService({
    store, dataRoot, emit, deliveries, executions, cognitionStore, nerves, field, attentionScheduler,
    tasks: host.tasks,
    actorLabel: id => host.actorLabel(id),
    roomWorkspaces: id => host.roomWorkspaces(id),
    surfaceToSummon: input => host.surfaceToSummon(input),
    get room() { return host.room; },
    get runtime() { return host.runtime; },
    get draining() { return host.draining; },
  });
  resources.setForegroundHook(info => attentionScheduler.preemptForForeground(info));
  return { field, attentionSurface, attentionScheduler, nerves, capabilityProfile, tensionSupervisor };
}

export function createHostIntegrations(host) {
  const { store, dataRoot, releaseRoot, emit, deliveries, resources, nerves, attentionSurface } = host;
  const webhooks = new WebhookManager({
    store, dataRoot, emit, deliveries, nerves, attentionSurface,
    get runtime() { return host.runtime; },
    get room() { return host.room; },
    get secrets() { return host.secrets; },
    isSurfaceMuted: (labels, options) => host.isSurfaceMuted(labels, options),
    surfaceToSummon: input => host.surfaceToSummon(input),
  });
  const selfUpdate = new SelfUpdateService({
    dataRoot, releaseRoot,
    platform: {
      store, deliveries, resources,
      get runtime() { return host.runtime; },
      get room() { return host.room; },
      get exec() { return host.exec; },
    },
  });
  return { webhooks, selfUpdate };
}

export function createRoomServices(host) {
  const { store, emit, manager, calls, executions, deliveries, tasks, cognitionResolver, cognitionStore, attentionSurface } = host;
  const getRoom = () => host.room;
  const getRuntime = () => host.runtime;
  const lifecycle = new ExecutionLifecycle({
    store, emit, manager, calls, executions, deliveries, tasks, cognitionResolver, cognitionStore, attentionSurface,
    tensionSupervisor: host.tensionSupervisor,
    getRoom, getRuntime, getNerves: () => host.nerves, getFiles: () => host.files, getExec: () => host.exec,
    assertSessionAuthority: session => host.assertSessionAuthority(session),
  });
  const notifications = new RoomNotifications({
    store, emit, tasks, executions, deliveries, getRoom, getRuntime,
    isDraining: () => host.draining,
    listBots: () => host.listBots(),
    canReadReference: (ref, context) => host.canReadReference(ref, context),
    canUseBotModel: bot => host.canUseModel({ kind: 'bot', id: bot.id }, host.botModelConnectionId(bot)),
  });
  return { lifecycle, notifications };
}

export function createHostSettings(host) {
  const { store, dataRoot, releaseRoot, models, emit, manager, projects, engines, capabilities,
    knowledge, deliveries, nerves, capabilityProfile, selfUpdate, cognitionStore, attentionScheduler } = host;
  const getRuntime = () => host.runtime;
  const getSecrets = () => host.secrets;
  const startup = new PlatformStartup({
    store, releaseRoot, models, emit, manager, projects, engines, capabilities, knowledge,
    deliveries, nerves, capabilityProfile, cognitionStore, attentionScheduler,
    getRoom: () => host.room, getRuntime, getSecrets,
  });
  const hostSettings = new HostSettings({
    store, dataRoot, models, emit, engines, deliveries, capabilityProfile, nerves, selfUpdate, startup, knowledge,
    inferenceSpeed: host.inferenceSpeed,
    getRuntime, getSecrets, workspaceRecords: () => host.workspaceRecords(),
    revokeSessions: affected => host.revokeSessions(affected),
    canReadRoomHistory: (actor, space) => host.canReadRoomHistory(actor, space),
    canParticipateInSpace: (actor, space, options) => host.canParticipateInSpace(actor, space, options),
  });
  return { startup, hostSettings };
}

export function createAccessServices(host) {
  const { store, models, calls, deliveries, executions, roomWork, engines, capabilities, knowledge, field } = host;
  const visibleBot = (bot, context) => host.visibleBot(bot, context);
  const visibility = new ResourceVisibility({
    store, calls, deliveries, executions, roomWork, engines, capabilities, knowledge, field, visibleBot,
    getFiles: () => host.files, getAttachments: () => host.attachments,
    roomMembers: id => host.roomMembers(id),
    projectRoom: context => host.projectRoom(context),
    workspaceAvailable: (id, actor, context) => host.workspaceAvailable(id, actor, context),
  });
  const authority = new PlatformAccess({
    store, models, calls, executions, visibleBot,
    getBot: id => host.getBot(id),
    workspaceRecords: () => host.workspaceRecords(),
    isDraining: () => host.draining,
    wake: () => host.runtime?.wake(),
    canReadReference: (ref, context) => visibility.canReadReference(ref, context),
    canReadSpace: (actor, space, context) => visibility.canReadSpace(actor, space, context),
    canParticipateInSpace: (actor, space, options) => visibility.canParticipateInSpace(actor, space, options),
    canReadEvent: (event, context) => visibility.canReadEvent(event, context),
    canReadReturnWait: (wait, target) => visibility.canReadReturnWait(wait, target),
  });
  return { visibility, authority };
}
