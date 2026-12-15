import { botRecords } from '../bot-management/service.mjs';

const preservedModelSettings = '/api/model-settings';

function updateEngine(id, args, { platform, models, emit }) {
  let updated = platform.engines.get(id, { fresh: true });
  const wasEnabled = Boolean(updated.enabled);
  if (Object.hasOwn(args, 'enabled')) {
    updated = platform.engines.setEnabled(id, args.enabled === undefined ? null : args.enabled);
  }
  emit('engine');
  emit('models.changed');
  if (Object.hasOwn(args, 'enabled') && Boolean(updated.enabled) !== wasEnabled) {
    platform.nerves?.onEngineChanged?.(id, { reason: updated.enabled ? 'enabled' : 'disabled', enabled: Boolean(updated.enabled) });
  }
  if (updated?.available) models.ensureEngineRouting(id);
  return { ...updated, stamina: models.engineStaminaSummary?.(updated) || null };
}

function saveEngine(args, { platform, models, emit }) {
  const saved = platform.engines.saveAcpEngine(args);
  emit('engine');
  emit('models.changed');
  platform.nerves?.onEngineChanged?.(saved.id, { reason: 'acp_saved', enabled: Boolean(saved.enabled) });
  if (saved?.available) models.ensureEngineRouting(saved.id);
  return { ...saved, stamina: models.engineStaminaSummary?.(saved) || null };
}

export function routeEngines({ method, path, params, args }, services) {
  const { platform, models, emit } = services;
  let match;
  if (path === '/api/engines') {
    if (method === 'GET') {
      const catalog = models.catalog();
      return {
        items: platform.engines.list({ fresh: true }).map(item => ({
          ...item,
          stamina: models.engineStaminaSummary?.(item, catalog) || null,
        })),
        discovered: platform.capabilityProfile?.discoveredTools?.() || [],
        known_tools: platform.capabilityProfile?.knownHostTools?.() || {},
      };
    }
    if (method === 'POST') return saveEngine(args, services);
  }
  if (path === '/api/capabilities' && method === 'GET') {
    return {
      dir: platform.capabilities.dir(),
      items: platform.capabilities.list({ lookupBot: id => platform.store.get(botRecords, id) }),
    };
  }
  if ((match = path.match(/^\/api\/capabilities\/([^/]+)$/)) && method === 'GET') {
    const id = decodeURIComponent(match[1]);
    return platform.capabilities.get(id, { lookupBot: id => platform.store.get(botRecords, id) });
  }
  if (path === '/api/knowledge' && method === 'GET') {
    return { dir: platform.knowledge.dir(), items: platform.knowledge.list() };
  }
  if (path === '/api/knowledge/file' && method === 'GET') {
    return platform.knowledge.read(params.get('path') || '');
  }
  if ((match = path.match(/^\/api\/engines\/([^/]+)\/file$/))) {
    const id = decodeURIComponent(match[1]);
    if (method === 'GET') {
      return { engine_id: id, ...platform.engines.readFile(id, params.get('path') || '') };
    }
    if (method === 'PUT' || method === 'POST') {
      const written = platform.engines.writeFile(id, args.path, args.content);
      emit('engine');
      return { engine_id: id, ...written };
    }
  }
  if ((match = path.match(/^\/api\/engines\/([^/]+)\/models$/)) && method === 'GET') {
    const id = decodeURIComponent(match[1]);
    return platform.engines.discoverModels(id, { fresh: params.get('fresh') === '1' });
  }
  if ((match = path.match(/^\/api\/engines\/([^/]+)\/check$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    return platform.checkWorkEngine(id, { roomId: args.room_id || args.roomId || null, wake: args.wake !== false });
  }
  if ((match = path.match(/^\/api\/engines\/([^/]+)$/))) {
    const id = decodeURIComponent(match[1]);
    if (method === 'GET') {
      const item = platform.engines.get(id, { fresh: true });
      return { ...item, stamina: models.engineStaminaSummary?.(item) || null };
    }
    if (method === 'PATCH') return updateEngine(id, args, services);
    if (method === 'DELETE') {
      const result = platform.engines.removeEngine(id);
      emit('engine');
      emit('models.changed');
      return result;
    }
  }
}

async function startOnboarding(args, { models, platform }) {
  if (args.connectionId) {
    await models.select(args.connectionId);
    platform.initializeDefaults();
    platform.runtime.resumeRecoveredRuns({ kind: 'model', id: args.connectionId });
  }
  return platform.startOnboarding({
    checkEngine: args.checkEngine || args.check_engine || null,
    skipEngine: args.skipEngine === true || args.skip_engine === true,
    chooseEngine: args.chooseEngine === true || args.choose_engine === true,
  });
}

async function removeConnection(id, { models, platform }) {
  const result = await models.remove(id);
  await platform.revokeSessions({ kind: 'model', id });
  return result;
}

function connectionAction(match, method, params, services) {
  const { models } = services;
  const [, encoded, action] = match;
  const id = decodeURIComponent(encoded);
  models.requireConnection(models.catalog(), id);
  if (method === 'DELETE' && !action) return removeConnection(id, services);
  if (action === 'models' && method === 'GET') return models.choices(id, params.get('discover') === '1');
  if (action === 'login' && method === 'GET') return models.loginStatus(id);
  if (action === 'login' && method === 'POST') return models.startLogin(id);
  if (action === 'login' && method === 'DELETE') { models.cancelLogin(id); return models.loginStatus(id); }
  if (action === 'test' && method === 'POST') return models.testConnection(id);
}

async function importLocal(args, { models, platform }) {
  const result = await models.importLocal(args.kind, { activate: args.activate === true });
  platform.initializeDefaults();
  platform.nerves?.onConnectionChanged?.(result?.importedId, { reason: 'import_local' });
  platform.runtime.resumeRecoveredRuns({ kind: 'model', id: result?.importedId || null });
  return result;
}

async function saveConnection(args, { models, platform }) {
  const result = await models.save(args);
  if (args.activate === true) platform.initializeDefaults();
  platform.nerves?.onConnectionChanged?.(result?.savedId || args?.id, { reason: 'saved' });
  platform.runtime.resumeRecoveredRuns({ kind: 'model', id: result?.savedId || args?.id || null });
  return result;
}

async function updateRouting(operation, platform) {
  const result = await operation;
  platform.runtime.resumeRecoveredRuns({ kind: 'model', id: null });
  return result;
}

async function selectConnection(id, { models, platform }) {
  const result = await models.select(id);
  platform.initializeDefaults();
  platform.runtime.resumeRecoveredRuns({ kind: 'model', id: id || null });
  return result;
}

export function routeModels({ method, path, params, args }, services) {
  const { platform, models } = services;
  let match;
  if (path === '/api/onboarding' && method === 'GET') return platform.onboardingState();
  if (path === '/api/onboarding/start' && method === 'POST') return startOnboarding(args, services);
  if (path === '/api/onboarding/finish' && method === 'POST') {
    return platform.finishOnboarding();
  }
  if (path === preservedModelSettings && method === 'GET') return models.snapshot();
  if (path === preservedModelSettings + '/local' && method === 'GET') return models.localLogins();
  if (path === preservedModelSettings + '/local/import' && method === 'POST') return importLocal(args, services);
  if (path === preservedModelSettings + '/connections' && method === 'POST') return saveConnection(args, services);
  if (path === preservedModelSettings + '/routing' && method === 'POST') {
    return updateRouting(models.saveRouting(args), platform);
  }
  if (path === preservedModelSettings + '/auto-recommend' && method === 'POST') {
    return updateRouting(models.autoRecommend({ apply: args.apply !== false, reason: 'manual' }), platform);
  }
  if (path === preservedModelSettings + '/active' && method === 'POST') return selectConnection(args.id, services);
  if (path === preservedModelSettings + '/usage' && method === 'POST') return models.refreshUsage(args.force === true);
  if (path === preservedModelSettings + '/usage' && method === 'GET') return models.summary();
  if ((match = path.match(/^\/api\/model-settings\/connections\/([^/]+)(?:\/(login|models|test))?$/))) {
    return connectionAction(match, method, params, services);
  }
}
