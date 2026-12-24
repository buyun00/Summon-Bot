import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { botMaintenanceLeadId, botMaintenanceRoomId } from '../../capabilities/bot-management/roles.mjs';

const base = new URL('../../capabilities/platform/', import.meta.url).href;
const tag = process.env.NODE_TEST_CONTEXT === 'child-v8' ? '' : '?isolated-host';
const fake = new Map([
  ['../memory/store.mjs', 'export const readHostProfile = () => ({ content: "" }), readHostExperience = () => "demo";'],
  ['./user-profile.mjs', 'export const readUserProfile = () => ({}), writeUserProfile = (_, profile) => profile;'],
  ['./hub-settings.mjs', 'export const localWebBridge = async () => { throw new Error("offline"); }, manageHub = () => {};'],
  ['./local-history-scanner.mjs', `
    export const detectAvailableTools = options => options.engines.map(e => e.id);
    export const quickPreview = options => options;
    export const readProjectDeep = projects => ({ projects });
    export const discoverLocalTools = () => ['demo'];
  `],
  ['./executions.mjs', 'export const sessionRecords = "platform-sessions", conversationRecords = "platform-conversations";'],
  ['../bot-management/service.mjs', 'export const botRecords = "platform-bots";'],
]);

async function loadServices() {
  const installed = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!context.parentURL?.startsWith(base) || !context.parentURL.endsWith(tag)) return next(specifier, context);
      if (fake.has(specifier)) {
        installed.add(specifier);
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(fake.get(specifier)) };
      }
      const found = next(specifier, context);
      return specifier === './model-engine-settings.mjs' ? { ...found, url: found.url + tag } : found;
    },
  });
  try {
    const host = await import(base + 'host-settings.mjs' + tag);
    const startup = await import(base + 'platform-startup.mjs' + tag);
    for (const name of fake.keys()) assert.ok(installed.has(name), 'Missing substitute for ' + name);
    return [host, startup];
  } finally {
    hooks.deregister();
  }
}
const [settings, boot] = await loadServices();

function services(deps, attached) {
  const {
    store, releaseRoot, models, emit, manager, projects, engines, capabilities, knowledge, deliveries,
    nerves, capabilityProfile, dataRoot, selfUpdate, workspaceRecords, revokeSessions, calls,
  } = deps;
  const getSecrets = () => attached.secrets;
  const getRuntime = () => attached.runtime;
  const startup = new boot.PlatformStartup({
    store, releaseRoot, models, emit, manager, projects, engines, capabilities, knowledge,
    deliveries, nerves, capabilityProfile, getRoom: () => attached.room, getRuntime, getSecrets,
  });
  const host = new settings.HostSettings({
    store, dataRoot, models, emit, engines, deliveries, capabilityProfile, nerves, selfUpdate,
    startup, getRuntime, getSecrets, workspaceRecords, revokeSessions,
  });
  const recover = () => boot.recoverCalls({ store, calls, manager, deliveries, getExec: () => attached.exec });
  return { host, startup, recover };
}

function fixture() {
  const log = [], saved = new Map();
  const note = name => (...args) => log.push([name, ...args]);
  const engine = { id: 'demo', enabled_override: false, available: true, protocol: 'acp' };
  const catalog = { activeId: 'm', connections: [{ id: 'm', name: 'Model', kind: 'grok', model: 'g' }] };
  const store = {
    get: (kind, id) => saved.get(kind + ':' + id),
    save(kind, item) { note('save')(kind, item.id); saved.set(kind + ':' + item.id, { ...store.get(kind, item.id), ...item }); },
    transaction(fn) { log.push(['begin']); const result = fn(); log.push(['commit']); return result; },
    list: () => [],
    db: { prepare: () => ({ all: () => [] }) },
  };
  const attached = {
    room: {
      ensureMaintenanceRoom: note('maintenance'), ensureSummonHubRoom: note('hub'),
      send: (...args) => { note('send')(...args); return { message: { id: 'sent' } }; },
    },
    runtime: { wake: note('wake'), resumeRecoveredRuns: note('resume') },
  };
  const deps = {
    store, emit: note('emit'), dataRoot: 'unused', releaseRoot: 'release',
    manager: { list: () => [], ensureDefaults: () => ({ changed: true }), settleStop: note('settle') },
    models: {
      catalog: () => catalog, snapshot: () => catalog, isConfigured: item => Boolean(item),
      engineTiersFor: () => ({}), refreshUsage: async () => ({}),
    },
    projects: { ensureDefault: () => ({ id: 'project' }) },
    engines: {
      get: () => engine, list: () => [engine], setEnabled: note('enabled'), ensureDefaults: note('engines'),
      clearRuntimeFault: note('clear'), discoverModels: async () => ({ models: [] }),
    },
    capabilities: { ensureDefaults: note('capabilities') },
    capabilityProfile: {
      refreshConnections: () => ({ connections: { m: { native_tools: { x_search: { status: 'unsupported' } } } } }),
      probeAll: note('probe'), probeEngine: () => ({ skills: [] }), probeEngineVisionCanary: async () => note('vision')(),
    },
    knowledge: { ensureRoot: note('root'), rebuildIndex: value => { note('index')(value); return value; } },
    deliveries: {
      syncObserverMemberships: note('memberships'), purgePausedDeliveries: note('purge'),
      list: () => [{ rule: { kind: 'room_base' } }, { rule: { kind: 'time' } }],
    },
    nerves: {
      setupDeclarationWatchers: note('watch'), onEngineChanged: note('changed'),
      onHostInitialized: note('onboarding'), onConnectionChanged: note('connection'),
    },
    selfUpdate: { execute: async () => { throw new Error('no updates'); } },
    calls: { bind: note('bind'), finish: note('finish') },
    workspaceRecords: () => [{ id: 'w', private: true }], revokeSessions: note('revoke'),
  };
  return { ...services(deps, attached), deps, attached, catalog, engine, log, names: () => log.map(row => row[0]) };
}

test('startup preserves default transactions, model search visibility and late room and vault attachment', () => {
  const { startup, attached, log, names } = fixture();
  attached.room = { ...attached.room, ensureMaintenanceRoom: options => log.push(['late-room', options]) };
  attached.secrets = { listVaultCatalog: () => ({ items: ['catalog'] }) };
  startup.initializeDefaults();
  assert.deepEqual(names(), ['engines', 'capabilities', 'root', 'begin', 'commit', 'begin', 'save', 'commit', 'late-room', 'hub',
    'begin', 'memberships', 'commit', 'probe', 'watch', 'index', 'emit']);
  assert.deepEqual(log[8][1], { defaultWorkspaceId: 'project' });
  assert.deepEqual(log[15][1].vaultItems, ['catalog']);
  assert.deepEqual(log[15][1].searchConnections, [{ id: 'm', name: 'Model', web_search: true, x_search: false }]);
});

test('catalog and watcher failures degrade locally without aborting remaining startup work', () => {
  const { startup, deps, names } = fixture();
  deps.models.catalog = () => { throw new Error('no catalog'); };
  deps.capabilityProfile.probeAll = () => { throw new Error('unavailable'); };
  startup.initializeDefaults();
  assert.deepEqual(names().slice(-2), ['index', 'emit']);
  assert.deepEqual(startup.rebuildKnowledgeIndex().searchConnections, []);
  deps.knowledge.rebuildIndex = () => { throw new Error('offline'); };
  assert.equal(startup.rebuildKnowledgeIndex(), null);
});

test('engine checks distinguish background notification from a real room wake and respect archived rooms', () => {
  const { startup, deps, attached, names } = fixture();
  deps.store.save('rooms', { id: 'room', lead_bot_id: 'lead' });
  deps.store.save('platform-bots', { id: 'lead', name: 'Demo' });
  const background = startup.checkWorkEngine('demo', { roomId: 'room', background: true });
  assert.equal(background.background, true);
  assert.equal(background.wake_message_id, null);
  assert.deepEqual(names().slice(-3), ['clear', 'vision', 'changed']);
  const wakes = [];
  attached.runtime = { wake: () => wakes.push('late') };
  assert.equal(startup.checkWorkEngine('demo', { roomId: 'room' }).wake_message_id, 'sent');
  deps.store.save('rooms', { id: 'room', archivedAt: 'now' });
  assert.equal(startup.checkWorkEngine('demo', { roomId: 'room' }).wake_message_id, null);
  assert.deepEqual(wakes, ['late']);
});

test('onboarding publishes once, then checks the selected engine in a later microtask', async () => {
  const { host, catalog, names, deps } = fixture();
  catalog.activeId = null;
  assert.equal(host.startOnboarding().status, 'awaiting_model');
  catalog.activeId = 'm';
  const result = host.startOnboarding({ checkEngine: 'demo' });
  assert.deepEqual(result.preview, ['demo']);
  assert.equal(result.roomId, botMaintenanceRoomId);
  assert.deepEqual(names().slice(-5), ['enabled', 'emit', 'onboarding', 'save', 'emit']);
  await Promise.resolve();
  assert.equal(names().at(-1), 'changed');
  assert.equal(host.startOnboarding({ skipEngine: true }).startedAt, result.startedAt);
  assert.equal(names().filter(name => name === 'onboarding').length, 1);
  assert.equal(host.finishOnboarding().status, 'completed');
  assert.equal(deps.store.get('platform-settings', 'onboarding').roomId, botMaintenanceRoomId);
});

test('display preferences validate, clamp and reset both supported input spellings', async () => {
  const { host, names } = fixture();
  const result = await host.manageSettings({
    action: 'update_ui_preferences', theme: 'dark', desktop_zoom: '45', desktop_font: 130.8, mobile: { zoom: 180, font: 62 },
  }, {});
  assert.deepEqual(result.ui_preferences.desktop, { zoom: 50, font: 131 });
  assert.deepEqual(result.ui_preferences.mobile, { zoom: 160, font: 90 });
  assert.equal(host.writeUiPreferences({ resetDisplay: true }).desktop.zoom, 100);
  assert.equal(host.readUiPreferences().theme, 'dark');
  for (const input of [null, [], { theme: 'other' }, { mobile_font: 'bogus' }]) {
    assert.throws(() => host.writeUiPreferences(input), { code: 'invalid_ui_preferences' });
  }
  assert.deepEqual(names(), ['save', 'emit', 'save', 'emit']);
});

test('settings reads combine independent sections while suppressing hub and update outages', async () => {
  const { host, attached } = fixture();
  attached.secrets = { listEnvKeys: async () => ({ keys: ['TEST'] }), listVaultCatalog: () => ({ items: ['demo'] }) };
  const result = await host.manageSettings({ action: 'get' }, { session: {} });
  assert.deepEqual(Object.keys(result), ['action', 'section', 'general', 'models', 'engines', 'secrets', 'workspaces', 'wakeups', 'hub', 'updates']);
  assert.equal(result.models.active_id, 'm');
  assert.equal(result.engines.items[0].id, 'demo');
  assert.deepEqual(result.secrets, { keys: ['TEST'], vault_items: ['demo'] });
  assert.equal(Object.hasOwn(result.workspaces[0], 'private'), false);
  assert.deepEqual(result.wakeups, [{ rule: { kind: 'time' } }]);
  assert.deepEqual(result.hub, { available: false, error: 'offline' });
  assert.deepEqual(result.updates, { available: false, error: 'no updates' });
});

test('session write and bot deletion policy run before external effects', async () => {
  const { host, attached, names } = fixture();
  const remove = { action: 'delete_env_key', env_name: 'TEST' };
  await assert.rejects(host.manageSettings({ action: 'invalid' }, { session: {} }), { code: 'configuration_forbidden', status: 403 });
  await assert.rejects(host.manageSettings(remove, { actor: { kind: 'bot' } }), { code: 'configuration_forbidden' });
  const user = { actor: { kind: 'user' } };
  await assert.rejects(host.manageSettings(remove, user), { code: 'secrets_unavailable', status: 503 });
  attached.secrets = { deleteEnvSecret: name => ({ removed: name }) };
  assert.deepEqual(await host.manageSettings(remove, user), { action: 'delete_env_key', removed: 'TEST' });
  assert.deepEqual(names(), []);
});

test('model routing reads the current attached runtime after the awaited write and revokes only after removal', async () => {
  const { host, deps, attached, log } = fixture();
  deps.models.saveRouting = async args => {
    log.push(['save-routing', args]);
    attached.runtime = { resumeRecoveredRuns: scope => log.push(['late', scope]) };
    return {};
  };
  await host.manageSettings({ action: 'set_model_routing', search_routing: null }, {});
  deps.models.remove = async id => { log.push(['remove', id]); return {}; };
  await host.manageSettings({ action: 'remove_model_connection', connection_id: 'c' }, {});
  assert.deepEqual(log, [
    ['save-routing', { searchRouting: null, merge: true }], ['late', { kind: 'model', id: null }],
    ['remove', 'c'], ['revoke', { kind: 'model', id: 'c' }],
  ]);
});

test('history scans, profile updates and unknown actions are constrained to their own paths', async () => {
  const { host } = fixture();
  const manage = args => host.manageSettings(args, {});
  assert.deepEqual((await manage({ action: 'scan_local_history' })).sources, null);
  await assert.rejects(manage({ action: 'scan_local_history', stage: 'deep' }), { code: 'invalid_arguments' });
  const input = { action: 'scan_local_history', stage: 'deep', projects: ['example'] };
  assert.deepEqual(await manage(input), { ...input, mode: 'deep_read' });
  const updated = await manage({ action: 'update_profile', display_name: ' example ' });
  assert.equal(updated.cloud_synced, false);
  assert.equal(updated.user_profile.displayName, 'example');
  await assert.rejects(manage({ action: 'other' }), { code: 'invalid_settings_action' });
});

test('call recovery commits interrupted records before settling bots, recovering the current executor and purging', () => {
  const { deps, attached, recover, log, names } = fixture();
  const { store, manager } = deps;
  const rows = items => items.map(item => ({ data: JSON.stringify(item) }));
  const control = { state: 'paused', stop_status: 'pending', affected_targets: ['x'] };
  const batches = [
    rows([{ id: 'a', tool: 'create_bot', status: 'prepared' }, { id: 'b', tool: 'upload_attachment', status: 'prepared' },
      { id: 'c', tool: 'stop_session', status: 'submitted', result: { targets: [] } }, { id: 'd', tool: 'open_session', status: 'prepared' }]),
    rows([{ id: 'session', status: 'opening', latest_call_id: 'd', control }]), rows([{ id: 'conversation', control }]),
  ];
  store.db.prepare = () => ({ all: () => batches.shift() });
  store.save('platform-bots', { id: 'bot-a' });
  store.save('platform-calls', { id: 'd', status: 'not_submitted' });
  store.list = () => [{ id: 'role', built_in_role: { id: 'stale' } }];
  manager.view = bot => bot;
  manager.list = () => [{ id: botMaintenanceLeadId, control }];
  manager.settleStop = () => {
    log.push(['settle']);
    attached.exec = { recoverInterrupted: () => log.push(['recover']) };
  };
  log.length = 0;
  recover();
  assert.deepEqual(names(), ['begin', 'bind', 'finish', 'finish', 'finish', 'save', 'save', 'save', 'save', 'commit', 'settle', 'recover', 'purge']);
  assert.deepEqual(log.filter(([name]) => name === 'finish').map(([, id, status]) => [id, status]),
    [['a', 'completed'], ['c', 'completed'], ['d', 'not_submitted']]);
  assert.deepEqual(store.get('platform-sessions', 'session').control, { state: 'active', stop_status: 'stopped' });
  assert.equal(store.get('platform-bots', 'role').built_in_role, null);
});

test('subscription import and connection saving refresh defaults, notify changes and resume only after success', async () => {
  const { host, deps, log, names } = fixture();
  const manage = args => host.manageSettings(args, {});
  deps.models.importLocal = async (kind, options) => {
    assert.deepEqual([kind, options], ['codex', { activate: true }]);
    return { importedId: 'new', connections: [{ id: 'new', kind, configured: true }] };
  };
  const imported = await manage({ action: 'import_local_subscription', kind: 'codex', activate: true });
  assert.equal(imported.connection.configured, true);
  assert.deepEqual(names().slice(-3), ['emit', 'connection', 'resume']);
  log.length = 0;
  deps.models.save = async payload => {
    assert.deepEqual(payload, { kind: 'api', baseUrl: 'demo', maxTokens: 42, allowNoKey: false });
    return { savedId: 'api', connections: [{ id: 'api', kind: 'api' }] };
  };
  const saved = await manage({ action: 'save_model_connection', kind: 'api', base_url: 'demo', max_tokens: 42, allow_no_key: false });
  assert.equal(saved.needs_api_key, true);
  assert.deepEqual(log, [['connection', 'api', { reason: 'saved' }], ['resume', { kind: 'model', id: 'api' }]]);
  log.length = 0;
  deps.models.save = async () => { throw new Error('write-failed'); };
  await assert.rejects(manage({ action: 'save_model_connection', kind: 'api' }), /write-failed/);
  assert.deepEqual(log, []);
});

test('model selection, recommendation and discovery preserve defaults and list limits', async () => {
  const { host, deps, names } = fixture();
  const manage = (action, args = {}) => host.manageSettings({ action, ...args }, {});
  deps.models.select = async id => ({ activeId: id });
  deps.models.autoRecommend = async options => ({ autoRecommendation: options });
  deps.models.choices = async (id, discover) => ({ source: discover ? id : 'cache', models: Array(61).fill(id) });
  deps.models.testConnection = id => ({ checked: id });
  assert.equal((await manage('set_active_model')).active_id, null);
  assert.equal(names().at(-1), 'resume');
  assert.deepEqual((await manage('auto_recommend_models', { apply: false })).recommendation, { apply: false, reason: 'manual' });
  const found = await manage('discover_model_choices', { connection_id: 'm' });
  assert.equal(found.models.length, 60);
  assert.equal(found.source, 'm');
  assert.equal((await manage('test_model_connection', { connection_id: 'm' })).checked, 'm');
  await assert.rejects(manage('set_model_routing'), { code: 'invalid_arguments' });
});

test('authentication queries and usage refresh isolate read-only work sessions from mutations', async () => {
  const { host, deps } = fixture();
  const manage = (action, context = {}) => host.manageSettings({ action, connection_id: 'c' }, context);
  let status = 'idle';
  deps.models.startLogin = () => { status = 'waiting'; };
  deps.models.loginStatus = id => ({ id, status });
  deps.models.cancelLogin = () => { status = 'cancelled'; };
  deps.models.refreshUsage = force => ({ force });
  assert.deepEqual((await manage('start_model_oauth')).login, { id: 'c', status: 'waiting' });
  assert.equal((await manage('check_model_oauth', { session: {} })).login.status, 'waiting');
  await assert.rejects(manage('cancel_model_oauth', { session: {} }), { code: 'configuration_forbidden' });
  assert.equal((await manage('cancel_model_oauth')).login.status, 'cancelled');
  assert.equal((await manage('refresh_usage', { session: {} })).force, true);
  assert.deepEqual((await manage('list_env_keys', { session: {} })).keys, []);
});

test('engine changes preserve event ordering and only enable default routes for available engines', async () => {
  const { host, deps, log, names } = fixture();
  const manage = (action, args = {}) => host.manageSettings({ action, engine_id: 'e', ...args }, {});
  deps.engines.setEnabled = (id, enabled) => ({ id, enabled, available: true });
  deps.engines.saveAcpEngine = payload => ({ ...payload, available: false });
  deps.engines.removeEngine = id => ({ removed: id });
  deps.models.ensureEngineRouting = id => log.push(['route', id]);
  deps.models.refreshUsage = async force => log.push(['refresh', force]);
  assert.equal((await manage('set_engine_enabled')).engine.enabled, true);
  assert.deepEqual(names(), ['emit', 'emit', 'changed', 'route', 'refresh']);
  assert.deepEqual(log.slice(0, 2), [['emit', 'engine'], ['emit', 'models.changed']]);
  log.length = 0;
  const saved = await manage('save_acp_engine', { provider: 'demo' });
  assert.equal(saved.engine.model_provider, 'demo');
  assert.deepEqual(names(), ['emit', 'emit', 'changed']);
  assert.deepEqual((await manage('discover_engine_models')).models, []);
  assert.equal((await manage('remove_engine')).removed, 'e');
  const result = await host.manageSettings({ action: 'check_work_engine', engine_id: 'demo' }, {
    conversation: { space: { kind: 'room', id: 'current' } },
  });
  assert.equal(result.engine.id, 'demo');
  assert.equal(result.wake_message_id, null);
});

test('capability probes publish tool and engine observations before rebuilding the knowledge index', async () => {
  const { host, deps, names } = fixture();
  const manage = (action, args = {}) => host.manageSettings({ action, ...args }, {});
  deps.capabilityProfile.probeAll = () => ({ discovered_tools: ['demo'] });
  deps.capabilityProfile.read = () => ({ engines: { demo: { available: true } } });
  deps.capabilityProfile.recordHostTool = value => value;
  deps.capabilityProfile.knownHostTools = () => ({ demo: true });
  deps.capabilityProfile.recordVerifiedEngineCheck = (id, patch) => ({ id, ...patch });
  const first = await manage('probe_capabilities', { engine_id: 'demo', verify_vision: true });
  assert.deepEqual(first.profile, { available: true });
  assert.deepEqual((await manage('probe_capabilities')).profile.discovered_tools, ['demo']);
  const observed = await manage('record_capability_memory', { discover: true, tool_name: 'demo', engine_id: 'demo' });
  assert.deepEqual(observed.discovered_tools, ['demo']);
  assert.equal(observed.tool.source, 'bot_recorded');
  assert.deepEqual(observed.engine_profile.check, { capability: 'verified_check', ok: true });
  assert.deepEqual(names().slice(-3), ['watch', 'emit', 'index']);
  await assert.rejects(manage('record_capability_memory'), { code: 'invalid_arguments' });
});
