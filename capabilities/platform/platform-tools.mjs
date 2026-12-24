import { find, read } from './resource-queries.mjs';
import { ToolExecutor } from './tool-execution.mjs';
import { ToolFileWrites } from './tool-files.mjs';
import { RoomMessageTool } from './tool-messages.mjs';

// Search and read share visibility rules and resolve room and file services after attachment.
export function createResourceQueries(host) {
  const { store, dataRoot, models, engines, capabilities, capabilityProfile, manager, knowledge,
    executions, calls, deliveries, projects, field, roomWork, visibility } = host;
  const sources = {
    store, dataRoot, models, engines, capabilities, capabilityProfile, manager, knowledge,
    executions, calls, deliveries, projects, field, roomWork, visibility,
    get room() { return host.room; },
    get files() { return host.files; },
    get secrets() { return host.secrets; },
    visibleBot: (bot, context) => host.visibleBot(bot, context),
    actorLabel: id => host.actorLabel(id),
    workEngines: options => host.workEngines(options),
    audience: {
      store,
      roomMembers: id => host.roomMembers(id),
      canReadRoomHistory: (actor, space) => visibility.canReadRoomHistory(actor, space),
    },
    cognitionStore: host.cognitionStore,
    cognitionResolver: host.cognitionResolver,
    tasks: host.tasks,
  };
  return {
    find: (args, context) => find(sources, args, context),
    read: (args, context) => read(sources, args, context),
    inspect_visual: (args, context) => host.runtime.inspectVisual(args, context),
  };
}

export function createToolExecutor(host) {
  const { store, calls, authority, activity, toolArguments, queries, visibility, projects, tasks, manager,
    dataRoot, models, selfUpdate, hostSettings, webhooks, capabilityProfile, nerves, executions, deliveries,
    resources, engines, knowledge, capabilities, lifecycle, redact, attentionSurface } = host;
  const emit = (...args) => host.emit(...args);
  const getRoom = () => host.room;
  const getRuntime = () => host.runtime;
  const getFiles = () => host.files;
  const rebuildKnowledgeIndex = () => host.rebuildKnowledgeIndex();
  const messages = new RoomMessageTool({
    store, calls, tasks, resources, deliveries, nerves, visibility, getRoom, getRuntime,
    cognitionStore: host.cognitionStore,
    tensionSupervisor: host.tensionSupervisor,
    resourceSource: context => host.resourceSource(context),
    isSurfaceMuted: (labels, options) => host.isSurfaceMuted(labels, options),
    surfaceToSummon: input => host.surfaceToSummon(input),
  });
  const fileWrites = new ToolFileWrites({
    store, dataRoot, calls, manager, engines, knowledge, capabilities, nerves, redact,
    emit, rebuildKnowledgeIndex, projects, visibility, getRoom, getFiles,
    cognitionStore: host.cognitionStore, tasks, deliveries,
  });
  return new ToolExecutor({
    store, calls, authority, activity, toolArguments, queries, fileWrites, isDraining: () => host.draining,
    sessions: { executions, tasks, deliveries, emit, isRoomArchived: id => host.isRoomArchived(id) },
    admin: {
      dataRoot, hostSettings, selfUpdate, getSecrets: () => host.secrets,
      manageField: (args, context) => host.manageField(args, context),
      webhooks: {
        store, webhooks,
        canReadRoomHistory: (actor, space) => visibility.canReadRoomHistory(actor, space),
        canParticipateInSpace: (actor, space, options) => visibility.canParticipateInSpace(actor, space, options),
      },
      search: { models, capabilityProfile, nerves, workEngines: () => host.workEngines() },
      memory: {
        store, dataRoot, emit, nerves, rebuildKnowledgeIndex,
        cognitionStore: host.cognitionStore,
        canReadSpace: (actor, space, context) => visibility.canReadSpace(actor, space, context),
        canWriteSpace: (actor, space, context) => visibility.canWriteSpace(actor, space, context),
      },
    },
    changes: {
      store, calls, manager, models, authority, deliveries, executions, tasks, emit, lifecycle, messages, attentionSurface,
      getRoom, getRuntime, getFiles,
      configureWorkspace: args => projects.configure(args),
      revokeSessions: ref => host.revokeSessions(ref),
    },
  });
}
