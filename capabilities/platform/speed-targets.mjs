import { discoverSpeedCapabilities, readLocalCodexAccountId } from '../models/inference-speed.mjs';
import { projectTankQuota } from './speed-quota.mjs';

export function connectionMatchesLocalCodex(models, conn) {
  if (!conn || conn.kind !== 'codex') return false;
  if (conn.authMode === 'codex-local') return true;
  const localAcct = readLocalCodexAccountId();
  if (!localAcct) return false;
  const usageAcct = models.usageFor?.(conn.id)?.accountId || null;
  return Boolean(usageAcct && usageAcct === localAcct);
}

export function resolveRoomChatTarget(service, roomId, preferredBotId = null) {
  const room = roomId ? service.store.get('rooms', roomId) : null;
  const botId = preferredBotId
    || room?.lead_bot_id
    || (room?.members || []).find(m => m !== 'user')
    || null;
  const bot = botId ? service.store.get('platform-bots', botId) : null;
  let catalog;
  try { catalog = service.models.catalog(); } catch { return null; }
  const selection = bot
    ? service.models.resolveForBot(bot, 'conversation')
    : (catalog.roleRouting?.conversation || (catalog.activeId ? { connection_id: catalog.activeId, id: catalog.connections.find(c => c.id === catalog.activeId)?.model } : null));
  const connectionId = selection?.connection_id || catalog.activeId || null;
  const connection = connectionId ? catalog.connections.find(c => c.id === connectionId) : null;
  const modelId = selection?.id || selection?.model || connection?.model || null;
  if (!connection) return null;
  const discoveredModels = service.models.connModelsCache?.get?.(connection.id)?.models || [];
  const caps = discoverSpeedCapabilities({
    connection,
    modelId,
    discoveredModels,
    accountMatchesLocalCodex: connectionMatchesLocalCodex(service.models, connection),
  });
  return { botId: bot?.id || botId, connection, modelId, capabilities: caps };
}

export async function resolveEngineTarget(service, engineId = 'codex', { modelId = null, fresh = false } = {}) {
  const cleanEngine = String(engineId || 'codex').trim();
  const eng = service.engines?.get?.(cleanEngine, { fresh: false });
  let discoveredModels = [];
  if (eng && (eng.available || eng.installed)) {
    try {
      const res = await service.engines.discoverModels(cleanEngine, { fresh });
      discoveredModels = Array.isArray(res?.models) ? res.models : [];
    } catch {}
  }
  const tiers = service.models?.engineTiers?.(cleanEngine) || {};
  const effectiveModel = String(modelId || tiers.standard?.model || Object.values(tiers)[0]?.model || '').trim() || null;
  const caps = discoverSpeedCapabilities({ engineId: cleanEngine, modelId: effectiveModel, discoveredModels });
  return { engine: eng || null, engineId: cleanEngine, modelId: effectiveModel, capabilities: caps };
}

export function resolveTankForTarget(service, { connectionId = null, engineId = null, catalog = null, tanks = null } = {}) {
  try {
    const cat = catalog || service.models.catalog();
    const liveTanks = Array.isArray(tanks) ? tanks : service.models.buildQuotaTanks(cat, service.engines?.available?.() || []);
    if (connectionId) {
      const byConn = liveTanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(connectionId));
      if (byConn) return byConn;
    }
    if (engineId) {
      const byEng = liveTanks.find(t => Array.isArray(t.engineIds) && t.engineIds.includes(engineId));
      if (byEng) return byEng;
    }
    return null;
  } catch {
    return null;
  }
}

export async function capabilitiesForRoom(service, roomId, { botId = null, engineId = null, modelId = null } = {}) {
  const chatTarget = service.resolveRoomChatTarget(roomId, botId);
  const engineTargets = {};
  const engineList = engineId ? [engineId] : ['codex'];
  for (const engId of engineList) {
    const eng = service.engines?.get?.(engId, { fresh: false });
    if (eng?.available || eng?.installed || engId === engineId) {
      engineTargets[engId] = (await service.resolveEngineTarget(engId, { modelId: engId === engineId ? modelId : null })).capabilities;
    }
  }
  const catalog = (() => { try { return service.models.catalog(); } catch { return null; } })();
  const tanks = catalog ? service.models.buildQuotaTanks(catalog, service.engines?.available?.() || []) : [];
  const chatTank = chatTarget ? service.resolveTankForTarget({ connectionId: chatTarget.connection.id, catalog, tanks }) : null;
  const codexTank = service.resolveTankForTarget({ engineId: 'codex', catalog, tanks });
  return {
    room_id: roomId || null,
    chat: chatTarget ? {
      bot_id: chatTarget.botId,
      connection_id: chatTarget.connection.id,
      connection_name: chatTarget.connection.name,
      model_id: chatTarget.modelId,
      capabilities: chatTarget.capabilities,
      quota: chatTank ? projectTankQuota(service.windowSamples, chatTank) : null,
    } : null,
    engines: engineTargets,
    ...(codexTank ? { codex_quota: projectTankQuota(service.windowSamples, codexTank) } : {}),
  };
}

export function checkAuthForActor(service, actor, connectionId) {
  if (!actor || actor.kind === 'user' || actor.kind === 'platform' || !connectionId) return true;
  return service.canUseModel(actor, connectionId);
}
