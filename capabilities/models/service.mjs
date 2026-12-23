import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { connectionPath, readConnectionCatalog, saveModelJson, modelConnection, connectionModel, connectionRuntime,
  ModelCredentialStore, localCodexAuthPath, localGrokAuthPath, modelError, modelPurposes,
  defaultEngineTiers, resolveConnectionPurpose, resolveBotModelSelection, resolveTaskObserverSelection, resolveRoomDreamerSelection } from '../../bot/src/agent/connections.mjs';
import { setDefaultVisionCachePath, visionCachePath } from '../shared/vision-cache.mjs';
import { buildQuotaTanks, formatEngineStamina, selectPrimaryEngineId, selectSidebarSlots } from './quota-summary.mjs';
import { accountUsage, supportsQuota } from './account-usage.mjs';
import { requireConnection, engineTiersFor, modelBinding, routingChange, routingVisionTargets,
  applyRouting, selectActiveConnection } from './routing.mjs';
import { initialCatalog, catalogUpdate, connectionIdForSave, initialModelLookup, requestInitialModel, discoveredModelId, prepareConnection,
  planActivation, activationError, applyConnectionSave, reportActivationError } from './connection-settings.mjs';
import { connectionChoices, cachedConnectionModels, engineOverview, settingsSnapshot, localLogins, localSubscription } from './directory.mjs';
import { recommendRouting, applyRecommendation } from './recommendation.mjs';
import { DeepBurnTracker, describeDeepTrackSummary, evaluateTankPolicy, resolveDeepTrackTarget } from './deep-resolver.mjs';
import { ModelVision } from './vision.mjs';

const WORKSPACE_PLACEHOLDER_ENTRIES = new Set(['.git', '.ds_store', 'thumbs.db', 'desktop.ini', 'node_modules']);

export function workspaceHasInspectableFiles(wsPath, { maxDepth = 3, maxEntries = 64 } = {}) {
  if (typeof wsPath !== 'string' || !wsPath.trim() || !existsSync(wsPath)) return false;
  let scanned = 0;
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const entry of entries) {
      if (++scanned > maxEntries) return true;
      const name = entry?.name;
      if (!name || WORKSPACE_PLACEHOLDER_ENTRIES.has(name.toLowerCase())) continue;
      if (entry.isFile()) return true;
      if (entry.isDirectory() && depth < maxDepth) {
        if (walk(join(dir, name), depth + 1)) return true;
      }
    }
    return false;
  };
  return walk(wsPath, 0);
}

export function roomHasInspectableAttachedWorkspace(platform, roomId) {
  if (!platform || !roomId) return false;
  try {
    const roomWs = platform.roomWorkspaces?.(roomId);
    const attached = Array.isArray(roomWs?.attachedWorkspaces) ? roomWs.attachedWorkspaces : [];
    if (attached.length) {
      return attached.some(ws => workspaceHasInspectableFiles(ws?.path));
    }
    const room = platform.store?.get?.('rooms', roomId);
    const ids = Array.isArray(room?.attached_workspaces) ? room.attached_workspaces : [];
    for (const id of ids) {
      const rec = platform.store?.get?.('workspaces', id);
      if (workspaceHasInspectableFiles(rec?.path)) return true;
    }
  } catch {}
  return false;
}

const requireEntry = (catalog, id) => { const entry = catalog.connections.find(item => item.id === id); if (!entry) throw new Error('找不到这个模型连接'); return entry; };
const unavailable = { name: '模型设置暂不可用', configured: false, usage: { status: 'unavailable' } };

/** Model credentials and account usage belong to the existing host, outside Bot conversation history. */
export class ModelConnections {
  constructor({ dataRoot, model, emit = () => {} }) {
    this.dataRoot = dataRoot; this.initialModel = model; this.emit = emit;
    this.path = connectionPath(dataRoot);
    setDefaultVisionCachePath(visionCachePath(dataRoot));
    this.credentials = new ModelCredentialStore(this.path); this.logins = new Map(); this.usage = Object.create(null); this.configured = Object.create(null); this.pendingUsage = new Map(); this.writeChain = Promise.resolve();
    this.vision = new ModelVision({ dataRoot, credentials: this.credentials,
      refreshProfile: () => this.platform?.capabilityProfile?.refreshConnections?.({ write: true }) });
    this.usagePath = join(dataRoot, 'config', 'model-usage.json');
    this.engines = null;
    this.platform = null;
    this.getUsageDb = null;
    this.connModelsCache = new Map();
    this.autoRecommendInFlight = null;
    this.deepBurn = new DeepBurnTracker();
    this._recentEngineStatsCache = null;
    this._engineStatsIndexed = false;
  }
  attach({ engines = null, platform = null, getUsageDb = null } = {}) {
    if (engines) this.engines = engines;
    if (platform) {
      this.platform = platform;
      this.ensureEngineStatsIndex();
    }
    if (getUsageDb) this.getUsageDb = getUsageDb;
  }
  ensureEngineStatsIndex() {
    if (this._engineStatsIndexed) return;
    const db = this.platform?.store?.db;
    if (!db) return;
    try {
      db.exec(`CREATE INDEX IF NOT EXISTS platform_sessions_engine_stats ON records(
        created_at, json_extract(data,'$.engine'), json_extract(data,'$.work_engine.id')
      ) WHERE kind='platform-sessions'`);
      this._engineStatsIndexed = true;
    } catch {}
  }
  async initialize() {
    if (!existsSync(this.path)) {
      const original = this.initialModel;
      const catalog = initialCatalog(original);
      const { activeId } = catalog;
      await saveModelJson(this.path, catalog);
      if (activeId && original.apiKey) await this.credentials.modify(activeId, async () => ({ type: 'api_key', key: original.apiKey }));
    } else {
      try {
        const raw = JSON.parse(await readFile(this.path, 'utf8'));
        const normalized = catalogUpdate(raw);
        if (normalized) await saveModelJson(this.path, normalized);
      } catch {}
    }
    await this.credentials.pruneUnreferenced().catch(() => this.deferCredentialCleanup());
    try {
      const cached = JSON.parse(await readFile(this.usagePath, 'utf8'));
      if (cached && typeof cached === 'object' && !Array.isArray(cached)) {
        for (const [id, value] of Object.entries(cached)) {
          if (value && typeof value === 'object' && !Array.isArray(value)) this.usage[id] = value;
        }
      } else this.usageUnavailable = true;
    } catch (error) { this.usageUnavailable = error.code !== 'ENOENT'; }
    await this.syncConfigured().catch(() => {});
    return this;
  }
  async syncConfigured(catalog) {
    const current = catalog ?? this.catalog();
    const next = Object.create(null);
    await Promise.all(current.connections.map(async entry => {
      try { connectionModel(entry); } catch { next[entry.id] = false; return; }
      if (entry.allowNoKey === true) { next[entry.id] = true; return; }
      try { next[entry.id] = Boolean(await this.credentials.read(entry.id)); }
      catch { next[entry.id] = false; }
    }));
    this.configured = next;
    return next;
  }
  isConfigured(entry) {
    if (!entry) return false;
    if (typeof this.configured[entry.id] === 'boolean') return this.configured[entry.id];
    if (entry.allowNoKey === true) return true;
    if (['codex-local', 'grok-local'].includes(entry.authMode)) return Boolean(entry.authFile && existsSync(entry.authFile));
    return false;
  }

  async pauseUsage() {
    const pending = [...this.pendingUsage.values()];
    for (const { controller } of pending) controller.abort();
    await Promise.allSettled(pending.map(item => item.promise));
    await this.usageWrite?.catch(() => {});
  }
  catalog() { return readConnectionCatalog(this.path); }

  requireConnection(catalog, id) { return requireConnection(catalog, id); }
  resolveTaskObserver() {
    try { return resolveTaskObserverSelection(this.catalog()); }
    catch { return null; }
  }
  resolveRoomDreamer() {
    try { return resolveRoomDreamerSelection(this.catalog()); }
    catch { return null; }
  }
  resolveForBot(botOrModel, purpose = 'conversation', options = {}) {
    const botModel = botOrModel && typeof botOrModel === 'object' && Object.hasOwn(botOrModel, 'model') ? botOrModel.model : botOrModel;
    if (!botModel) return null;
    try { return resolveBotModelSelection(this.catalog(), botModel, purpose, options); }
    catch { return null; }
  }
  resolveAllForBot(botOrModel, catalog) {
    const botModel = botOrModel && typeof botOrModel === 'object' && Object.hasOwn(botOrModel, 'model') ? botOrModel.model : botOrModel;
    if (!botModel) return { fast_read: null, conversation: null, pi_session: null };
    try {
      catalog ??= this.catalog();
      return Object.fromEntries(modelPurposes.map(purpose => [purpose, resolveBotModelSelection(catalog, botModel, purpose)]));
    } catch {
      return { fast_read: null, conversation: null, pi_session: null };
    }
  }
  resolveDeepTrack(bot = null, { roomId = null, hasWorkspace = null, hasImages = false, needsCodeInspection = false, originalsToInspect = null, allowEngine = true, catalog = null, availableEngines = null, tanks = null } = {}) {
    try {
      const cat = catalog || this.catalog();
      const enginesList = Array.isArray(availableEngines) ? availableEngines : (this.engines?.available?.() || []);
      const liveTanks = Array.isArray(tanks) ? tanks : this.buildQuotaTanks(cat, enginesList);
      let roomHasWorkspace = hasWorkspace;
      if (roomHasWorkspace === null && roomId) {
        roomHasWorkspace = roomHasInspectableAttachedWorkspace(this.platform, roomId);
      }
      const actor = bot?.id ? { kind: 'bot', id: bot.id } : null;
      const baseConv = bot ? this.resolveForBot(bot, 'conversation') : resolveBotModelSelection(cat, { mode: 'follow_default' }, 'conversation');
      return resolveDeepTrackTarget({
        catalog: cat,
        bot,
        roomId,
        baseConversationSelection: baseConv,
        hasWorkspace: Boolean(roomHasWorkspace),
        hasImages: Boolean(hasImages),
        needsCodeInspection: Boolean(needsCodeInspection),
        originalsToInspect,
        allowEngine: allowEngine !== false,
        configuredCheck: entry => this.isConfigured(entry),
        canBotUseConnection: connId => (!actor || !this.platform?.canUseModel ? true : this.platform.canUseModel(actor, connId)),
        visionStatus: (conn, modelId) => this.vision.status(conn, modelId),
        enginesList,
        engineTiersFor: (c, engId) => this.engineTiersFor(c, engId),
        tanks: liveTanks,
        burnTracker: this.deepBurn,
        connModelsMap: this.connModelsCache,
        getPolicyLease: info => this.platform?.tensionSupervisor?.resolveEffectivePolicyLease?.(info) || null,
        onPolicyBlocked: roomId
          ? (info => this.platform?.tensionSupervisor?.notifyModelPolicyChoice?.(info))
          : null,
      });
    } catch {
      return { mode: 'none', reason: 'resolve_error' };
    }
  }
  recordDeepBurn(tankId, beforePct, afterPct) {
    this.deepBurn.recordBurn(tankId, beforePct, afterPct);
  }
  markDeepCooldown(candidateKey, reason = 'unavailable', durationMs = 15 * 60_000) {
    this.deepBurn.markCooldown(candidateKey, reason, durationMs);
  }
  isDeepCoolingDown(candidateKey) {
    return this.deepBurn.isCoolingDown(candidateKey);
  }
  tankPercentFor(tankId, catalog = null) {
    if (!tankId) return null;
    try {
      const cat = catalog || this.catalog();
      const tanks = this.buildQuotaTanks(cat, this.engines?.available?.() || []);
      const tank = tanks.find(t => t.id === tankId);
      return tank && Number.isFinite(tank.primaryPercent) ? tank.primaryPercent : null;
    } catch { return null; }
  }
  canReuseStickyDeepTarget(target, { roomId = null, catalog = null } = {}) {
    if (!target) return false;
    try {
      if (target.candidate_key && this.isDeepCoolingDown(target.candidate_key)) return false;
      const cat = catalog || this.catalog();
      const mode = String(cat?.deepDiscuss?.mode || 'auto').trim().toLowerCase();
      if (mode === 'off') return false;
      if (mode === 'chat' && target.mode === 'engine') return false;
      if (mode === 'engine') {
        const pinnedEng = cat?.deepDiscuss?.engine_id || null;
        const needsFallbackAuth = target.mode === 'chat' || (pinnedEng && target.engine_id !== pinnedEng);
        if (needsFallbackAuth) {
          const fbLease = pinnedEng
            ? this.platform?.tensionSupervisor?.resolveEffectivePolicyLease?.({
                kind: 'engine_unavailable', engineId: pinnedEng, roomId,
              })
            : null;
          if (fbLease?.decision !== 'allow_engine_fallback') return false;
        }
      }
      if (mode === 'chat' && target.mode === 'chat' && cat?.deepDiscuss?.connection_id && target.connection_id !== cat.deepDiscuss.connection_id) {
        return false;
      }
      // Look up live tank by connection_id / engine_id FIRST (since tank.id can transition from local path to account ID after quota probe!)
      const tanks = this.buildQuotaTanks(cat, this.engines?.available?.() || []);
      const tank = (target.mode === 'chat' && target.connection_id
        ? tanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(target.connection_id))
        : (target.mode === 'engine' && target.engine_id
            ? tanks.find(t => Array.isArray(t.engineIds) && t.engineIds.includes(target.engine_id))
            : null))
        || (target.tank_id ? tanks.find(t => t.id === target.tank_id) : null)
        || null;
      if (tank) {
        const policyLease = this.platform?.tensionSupervisor?.resolveEffectivePolicyLease?.({
          kind: 'credits_deep', tankId: tank.id, roomId,
        }) || null;
        const policy = evaluateTankPolicy(tank, cat.workStyle, this.deepBurn, { policyLease });
        if (!policy.allowed) return false;
        const stickyEffort = String(target.thinking_level || target.effort || '').toLowerCase();
        if (policy.ceiling === 'high' && (stickyEffort === 'max' || stickyEffort === 'xhigh')) {
          return false;
        }
      }
      return true;
    } catch { return false; }
  }
  effectiveDeepTrackOverview(catalog, availableEngines, tanks) {
    const general = this.resolveDeepTrack(null, { hasWorkspace: false, catalog, availableEngines, tanks });
    const withWs = this.resolveDeepTrack(null, { hasWorkspace: true, catalog, availableEngines, tanks });
    const baseSummary = describeDeepTrackSummary(general, catalog);
    const wsSummary = describeDeepTrackSummary(withWs, catalog);
    if (baseSummary.mode === 'auto' && baseSummary.target && wsSummary.target &&
        (baseSummary.target.backend !== wsSummary.target.backend || baseSummary.target.model_id !== wsSummary.target.model_id)) {
      const fmt = t => t.backend === 'engine'
        ? `${t.engine_name} · ${t.model_id}${t.effort ? ` ${t.effort}` : ''}（只读热会话）`
        : `${t.connection_name} · ${t.model_id}${t.thinking_level ? ` ${t.thinking_level}` : ''}`;
      return {
        ...baseSummary,
        workspaceTarget: wsSummary.target,
        label: `自动托管（纯讨论：${fmt(baseSummary.target)}；代码项目群：${fmt(wsSummary.target)}）`,
      };
    }
    return {
      ...baseSummary,
      ...(wsSummary.target ? { workspaceTarget: wsSummary.target } : {}),
    };
  }
  engineTiersFor(catalog, engineId) { return engineTiersFor(catalog, engineId); }
  engineTiers(engineId) {
    try { return this.engineTiersFor(this.catalog(), engineId); }
    catch { return defaultEngineTiers(engineId); }
  }
  effectivePurposes(entry, catalog) {
    return Object.fromEntries(modelPurposes.map(purpose => [purpose, resolveConnectionPurpose(catalog, entry.id, purpose)]));
  }
  selectBinding(selection) {
    return modelBinding(selection, () => this.catalog());
  }

  deferCredentialCleanup() {
    if (this.cleanupTimer || this.closing) return;
    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null;
      this.cleanupTask = this.credentials.pruneUnreferenced().catch(() => this.deferCredentialCleanup());
    }, 5000);
    this.cleanupTimer.unref();
  }
  async mutate(fn, newKey, afterCommit) {
    const result = this.writeChain.catch(() => {}).then(async () => {
      await this.credentials.updateCatalog(fn, newKey, () => this.deferCredentialCleanup());
      afterCommit?.();
      await this.syncConfigured().catch(() => {});
      this.emit('models.changed', {});
    });
    this.writeChain = result; return result;
  }
  publicEntry(entry, activeId, catalog) {
    const { id, kind, name, model, provider, baseUrl, api, thinkingLevel, allowNoKey, balancePath, balanceField, balanceCurrency,
      contextWindow, maxTokens, authMode, identity } = entry;
    const effectiveVision = this.vision.status(entry, entry.model);
    const base = { id, kind, name, model, provider, baseUrl, api, thinkingLevel: thinkingLevel ?? null, allowNoKey, balancePath, balanceField, balanceCurrency,
      contextWindow, maxTokens, authMode, identity,
      active: id === activeId, usage: this.usageFor(id),
      vision: effectiveVision || { status: 'unprobed', detail: '', checked_at: null },
      ...(catalog ? { effectivePurposes: this.effectivePurposes(entry, catalog) } : {}) };
    try {
      const effective = connectionModel(entry);
      return { ...base, configured: this.isConfigured(entry), thinkingLevels: effective.thinkingLevels, effectiveBudget: { contextWindow: effective.contextWindow,
        maxTokens: effective.maxTokens, outputTokenLimit: effective.outputTokenLimit, source: effective.budgetSource } };
    } catch { return { ...base, configured: false, usage: { status: 'unavailable' } }; }
  }

  async ensureBotModelVision(binding, catalog = null) {
    if (!binding || binding.mode === 'follow_default') return;
    return this.vision.ensureBot(binding, catalog || this.catalog(), entry => this.isConfigured(entry));
  }
  handleRuntimeVisionFailure({ connectionId, modelId, api, baseUrl } = {}) {
    if (!connectionId || !modelId || this.closing) return;
    try {
      this.vision.invalidate(connectionId, modelId, api, baseUrl);
      const entry = this.catalog().connections.find(c => c.id === connectionId);
      if (!entry || !this.isConfigured(entry)) return;
      void this.vision.probe(entry, modelId, { force: true }).then(res => {
        if (res?.status === 'unsupported') {
          this.emit('models.changed', { id: connectionId, reason: 'vision_runtime_invalidated' });
        }
      }).catch(() => {});
    } catch {}
  }
  async probeActiveChatModelsOnStartup() {
    if (this.closing) return;
    let catalog;
    try { catalog = this.catalog(); } catch { return; }
    await this.syncConfigured(catalog).catch(() => {});
    const targets = this.vision.startupTargets(catalog, entry => this.isConfigured(entry));
    if (!targets.length) return;
    let changed = false;
    await Promise.allSettled(targets.map(async ({ conn, modelId }) => {
      if (this.closing) return;
      const res = await this.vision.probe(conn, modelId, { force: false });
      if (res?.status === 'supported' || res?.status === 'unsupported') changed = true;
    }));
    if (changed && !this.closing) {
      this.emit('models.changed', { reason: 'startup_vision_probe' });
    }
  }
  chatVisionWarning(catalog) {
    return this.vision.warning(catalog, entry => this.isConfigured(entry));
  }

  usageFor(id) {
    const usage = this.usage[id];
    if (this.pendingUsage.has(id) && !usage?.checkedAt) return { status: 'loading' };
    return usage ?? (this.usageUnavailable ? { status: 'unavailable' } : null);
  }
  clearUsage(id) {
    this.pendingUsage.get(id)?.controller.abort();
    this.pendingUsage.delete(id);
    this.connModelsCache.delete(id);
    delete this.usage[id];
  }
  engineUsageTarget(engine) {
    if (!engine) return null;
    const quotaMode = engine.quota_mode || (engine.id === 'codex' ? 'codex-local' : engine.id === 'grok-build' ? 'grok-local' : null);
    if (quotaMode === 'codex-local') {
      if (!existsSync(localCodexAuthPath())) return null;
      return { id: 'executor:codex', engineId: engine.id, kind: 'codex', shortLabel: engine.short_label || 'Codex', name: engine.name };
    }
    if (quotaMode === 'grok-local') {
      if (!existsSync(localGrokAuthPath())) return null;
      return { id: 'executor:grok', engineId: engine.id, kind: 'grok', shortLabel: engine.short_label || 'Grok', name: engine.name };
    }
    if (engine.quota_script) {
      return { id: `executor:${engine.id}`, engineId: engine.id, kind: engine.id, shortLabel: engine.short_label || engine.name, name: engine.name, hasQuotaScript: true };
    }
    return null;
  }
  activeQuotaEngineIds() {
    const activeSessions = this.platform?.activeSessionRecords?.() || [];
    return new Set(activeSessions.filter(s => s.engine && s.engine !== 'pi' && s.engine !== 'exec').map(s => s.engine));
  }
  buildQuotaTanks(catalog, availableEngines = this.engines?.available?.() || []) {
    const enginesList = Array.isArray(availableEngines) ? availableEngines : (this.engines?.available?.() || []);
    return buildQuotaTanks(catalog, enginesList, {
      activeEngineIds: this.activeQuotaEngineIds(),
      canTrackConnection: entry => this.isConfigured(entry) && supportsQuota(entry),
      usageFor: id => this.usageFor(id),
      engineUsageTarget: engine => this.engineUsageTarget(engine),
    });
  }
  engineStaminaSummary(engine, catalog = null, precomputedTanks = null) {
    if (!engine) return null;
    if (engine.runtime_error) {
      return { state: 'needs_auth', text: `needs_auth (${String(engine.runtime_error).slice(0, 80)})` };
    }
    if (!engine.available) {
      return { state: engine.installed ? 'disabled' : 'missing', text: engine.installed ? 'disabled' : 'not_installed' };
    }
    const cat = catalog || this.catalog();
    const tanks = Array.isArray(precomputedTanks) ? precomputedTanks : this.buildQuotaTanks(cat, [engine]);
    const tank = tanks.find(t => t.engineIds.includes(engine.id)) || null;
    return formatEngineStamina(tank);
  }
  recentEngineStats() {
    const nowMs = Date.now();
    if (this._recentEngineStatsCache && nowMs - this._recentEngineStatsCache.at < 120_000) {
      return this._recentEngineStatsCache.stats;
    }
    const stats = new Map();
    const db = this.platform?.store?.db;
    if (!db) return stats;
    try {
      this.ensureEngineStatsIndex();
      const since = new Date(nowMs - 14 * 86_400_000).toISOString();
      const rows = db.prepare(`
        SELECT json_extract(data,'$.engine') AS engine,
               json_extract(data,'$.work_engine.id') AS work_engine_id,
               COUNT(*) AS cnt,
               MAX(created_at) AS last_at
        FROM records ${this._engineStatsIndexed ? 'INDEXED BY platform_sessions_engine_stats' : ''}
        WHERE kind='platform-sessions' AND created_at>=?
        GROUP BY json_extract(data,'$.engine'), json_extract(data,'$.work_engine.id')
      `).all(since);
      for (const row of rows) {
        const engId = row.work_engine_id || (row.engine && row.engine !== 'exec' && row.engine !== 'pi' ? row.engine : null);
        if (!engId) continue;
        const prev = stats.get(engId) || { count: 0, lastAt: '' };
        prev.count += Number(row.cnt || 0);
        if (row.last_at && row.last_at > prev.lastAt) prev.lastAt = row.last_at;
        stats.set(engId, prev);
      }
      this._recentEngineStatsCache = { at: nowMs, stats };
    } catch {}
    return stats;
  }
  summary(catalog, availableEngines) {
    try {
      catalog ??= this.catalog();
      const enginesList = Array.isArray(availableEngines) ? availableEngines : (this.engines?.available?.() || []);
      const activeId = catalog.activeId ?? null;
      const chatEntry = activeId ? this.publicEntry(this.requireConnection(catalog, activeId), activeId, catalog) : null;
      const chat = chatEntry || { name: '尚未选择模型', configured: false, usage: { status: 'unconfigured' } };
      const tanks = this.buildQuotaTanks(catalog, enginesList);
      const recentStats = this.recentEngineStats();
      const primaryEngineId = Array.isArray(enginesList) && enginesList.length
        ? selectPrimaryEngineId(enginesList, tanks, recentStats, this.activeQuotaEngineIds())
        : null;
      const sidebarSlots = selectSidebarSlots(tanks, catalog, primaryEngineId, recentStats);
      const chatVisionWarning = this.chatVisionWarning(catalog);
      return { activeId, primaryEngineId, sidebarSlots, chat, tanks, ...(chatVisionWarning ? { chatVisionWarning } : {}) };
    } catch { return { activeId: null, primaryEngineId: null, sidebarSlots: [], chat: unavailable, tanks: [] }; }
  }

  async snapshot() {
    const catalog = this.catalog(), activeId = catalog.activeId;
    const connections = await Promise.all(catalog.connections.map(async entry => {
      const summary = this.publicEntry(entry, activeId, catalog);
      let ok = false;
      try {
        connectionModel(entry);
        ok = entry.allowNoKey === true ? true : Boolean(await this.credentials.read(entry.id));
      } catch { ok = false; }
      this.configured[entry.id] = ok;
      const availableModels = ok
        ? await cachedConnectionModels(entry, this.connModelsCache, this.choices.bind(this), this.vision).catch(() => [])
        : [];
      return { ...summary, configured: ok, availableModels };
    }));
    const rawEnabled = this.engines?.available?.() || [];
    const summary = this.summary(catalog, rawEnabled);
    const [enabledEngines, localSubscriptions] = await Promise.all([
      Promise.all(rawEnabled.map(eng => engineOverview(eng, this.engines,
        () => this.engineStaminaSummary(eng, catalog), () => this.engineTiersFor(catalog, eng.id)))),
      this.localLogins().catch(() => ({ scope: 'host', sources: [] })),
    ]);
    const effectiveDeepTrack = this.effectiveDeepTrackOverview(catalog, rawEnabled, summary.tanks);
    return settingsSnapshot(catalog, summary, connections, enabledEngines, localSubscriptions, { effectiveDeepTrack });
  }

  async saveRouting(input) {
    const change = routingChange(input);
    if (input.roleRouting !== undefined || input.deepDiscuss !== undefined || input.deep_discuss !== undefined) {
      for (const { conn, modelId, roleLabel } of routingVisionTargets(this.catalog(), change)) {
        await this.vision.ensure(conn, modelId, { roleLabel });
      }
    }
    await this.mutate(catalog => applyRouting(catalog, change));
    if (input.searchRouting !== undefined || input.search_routing !== undefined) {
      try { this.platform?.capabilityProfile?.refreshConnections?.({ write: true }); } catch {}
      try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    }
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return this.snapshot();
  }

  async autoRecommend({ apply = true, onlyMissingEngines = false, reason = 'manual' } = {}) {
    if (this.autoRecommendInFlight && reason !== 'manual') return this.autoRecommendInFlight;
    const task = (async () => {
      const catalog = this.catalog();
      await this.syncConfigured(catalog).catch(() => {});
      const configuredConns = catalog.connections.filter(c => this.isConfigured(c));
      const recommendation = await recommendRouting(catalog, configuredConns, { reason, onlyMissingEngines }, {
        choices: this.choices.bind(this), vision: this.vision, engines: this.engines, credentials: this.credentials,
      });
      if (apply) {
        await this.mutate(cat => applyRecommendation(cat, recommendation, onlyMissingEngines));
        if (!this.closing) void this.refreshUsage(false).catch(() => {});
      }
      const { source, rationale } = recommendation;
      const snap = await this.snapshot();
      return {
        ...snap,
        autoRecommendation: { source, rationale, applied: apply },
      };
    })();
    this.autoRecommendInFlight = task.finally(() => { if (this.autoRecommendInFlight === task) this.autoRecommendInFlight = null; });
    return this.autoRecommendInFlight;
  }
  ensureEngineRouting(engineId) {
    if (!engineId || this.closing) return;
    try {
      const cat = this.catalog();
      if (cat.engineRouting?.[engineId]?.standard) return;
    } catch { return; }
    void this.autoRecommend({ apply: true, onlyMissingEngines: true, reason: 'engine_enabled' }).catch(() => {});
  }

  async save(input) {
    const id = connectionIdForSave(input);
    let autoDiscoveredModel = '';
    if (input.kind === 'api' && !String(input.model || '').trim()) {
      const existing = this.catalog().connections.find(item => item.id === id);
      const lookup = initialModelLookup(input, existing);
      if (lookup?.builtin) autoDiscoveredModel = lookup.builtin;
      else if (lookup) {
        if (!lookup.key && existing) {
          try { lookup.key = (await this.credentials.read(existing.id))?.key || ''; } catch {}
        }
        try {
          const request = requestInitialModel(lookup, input.allowNoKey);
          if (request) autoDiscoveredModel = discoveredModelId(await request);
        } catch {}
      }
    }
    // Stay synchronous until a real credential read or probe is needed so an
    // immediately following update cannot enter the write queue before this save.
    const change = { input, id, autoDiscoveredModel };
    const catalog = this.catalog();
    const prepared = prepareConnection(change, catalog);
    const { candidate, previous, trimmedKey } = prepared;
    let hasCreds = Boolean(trimmedKey || candidate.allowNoKey);
    if (!hasCreds && previous) {
      try { hasCreds = Boolean(await this.credentials.read(previous.id)); } catch {}
    }
    const plan = planActivation(catalog, prepared, input.activate, hasCreds, () => this.platform?.manager?.list?.());
    const probeOptions = { tempApiKey: trimmedKey, force: Boolean(trimmedKey) };
    for (const { modelId, roleLabel } of plan.required) {
      await this.vision.ensure(candidate, modelId, { ...probeOptions, roleLabel });
    }
    const failure = plan.probeBeforeSave
      ? activationError(candidate, await this.vision.probe(candidate, candidate.model, probeOptions))
      : null;
    await this.mutate(current => applyConnectionSave(current, change, plan.wantsActivate && !failure),
      trimmedKey ? { id, key: trimmedKey } : null, () => {
        this.clearUsage(id);
        try { this.platform?.capabilityProfile?.invalidateConnection?.(id); } catch {}
      });
    reportActivationError(candidate, failure);
    if (!this.closing) {
      const savedEntry = this.catalog().connections.find(c => c.id === id);
      if (savedEntry) {
        if (plan.probeAfterSave) {
          void this.vision.probe(savedEntry, savedEntry.model, { force: Boolean(trimmedKey) })
            .then(res => { if (res?.status === 'supported' || res?.status === 'unsupported') this.emit('models.changed', { id }); })
            .catch(() => {});
        }
        // Zero-cost server tool metadata discovery on connect (e.g. Anthropic /v1/models capabilities.server_tools).
        if (savedEntry.kind === 'api' && savedEntry.api === 'anthropic-messages' && this.isConfigured(savedEntry)) {
          void this.choices(id, true).catch(() => {});
        }
      }
    }
    const afterCat = this.catalog();
    if (!this.closing && !afterCat.autoConfig?.customized && !afterCat.autoConfig?.updatedAt && afterCat.activeId) {
      void this.autoRecommend({ apply: true, reason: 'initial' }).catch(() => {});
    }
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return { ...await this.snapshot(), savedId: id };
  }

  async select(id) {
    if (id !== null) {
      const preCatalog = this.catalog();
      const entry = this.requireConnection(preCatalog, id);
      await this.vision.ensure(entry, entry.model, { roleLabel: '默认聊天' });
    }
    await this.mutate(catalog => selectActiveConnection(catalog, id));
    const afterCat = this.catalog();
    if (!this.closing && id && !afterCat.autoConfig?.customized) {
      void this.autoRecommend({ apply: true, reason: 'initial' }).catch(() => {});
    }
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return this.snapshot();
  }

  async remove(id) {
    await this.mutate(catalog => {
      this.requireConnection(catalog, id);
      catalog.connections = catalog.connections.filter(entry => entry.id !== id);
      if (catalog.activeId === id) {
        const fallbackConn = catalog.connections.find(c => this.vision.status(c, c.model)?.status === 'supported') || null;
        catalog.activeId = fallbackConn?.id ?? null;
      }
      for (const purpose of modelPurposes) {
        if (catalog.roleRouting?.[purpose]?.connection_id === id) {
          catalog.roleRouting[purpose] = null;
        }
      }
    }, null, () => {
      this.cancelLogin(id);
      this.clearUsage(id);
      this.vision.prune(id);
      try { this.platform?.capabilityProfile?.invalidateConnection?.(id); } catch {}
      try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    });
    return this.snapshot();
  }

  localLogins() { return localLogins(); }
  async importLocal(kind, { activate = false } = {}) {
    const { name, authMode, authFile, identity, authScope } = await localSubscription(kind);
    const beforeCatalog = this.catalog();
    const existing = beforeCatalog.connections.find(entry => entry.authMode === authMode);
    const id = existing?.id || authMode;
    if (!existing) await this.save({ kind, id, name: `本机 ${name} 订阅` });
    await this.mutate(catalog => { const entry = requireEntry(catalog, id);
      entry.authMode = authMode; entry.authFile = authFile; entry.identity = identity;
      if (kind === 'grok') { entry.authScope = authScope; entry.baseUrl = 'https://cli-chat-proxy.grok.com/v1'; } },
      null, () => {
        this.clearUsage(id);
        try { this.platform?.capabilityProfile?.invalidateConnection?.(id); } catch {}
      });
    const importedEntry = requireEntry(this.catalog(), id);
    if (activate || !beforeCatalog.activeId) {
      await this.vision.ensure(importedEntry, importedEntry.model, { roleLabel: '默认聊天' });
      await this.mutate(catalog => { catalog.activeId = id; });
    } else if (!this.closing) {
      void this.vision.probe(importedEntry, importedEntry.model, { force: false })
        .then(res => { if (res?.status === 'supported' || res?.status === 'unsupported') this.emit('models.changed', { id }); })
        .catch(() => {});
    }
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return { ...await this.snapshot(), importedId: id };
  }

  async testConnection(id) {
    const connection = modelConnection({ connectionStore: this.path }, id);
    return this.vision.test(connection, id, () => this.emit('models.changed', { id }));
  }

  loginStatus(id) {
    const login = this.logins.get(id);
    if (!login) return { id, status: 'idle' };
    const { controller, promise, ...publicStatus } = login; return publicStatus;
  }
  startLogin(id) {
    const connection = modelConnection({ connectionStore: this.path }, id);
    if (!['codex', 'grok'].includes(connection.kind) || ['codex-local', 'grok-local'].includes(connection.authMode)) throw new Error('这个连接不使用独立订阅授权');
    this.cancelLogin(id);
    const controller = new AbortController(), login = { id, status: 'starting', controller, startedAt: new Date().toISOString() };
    this.logins.set(id, login);
    const runtime = connectionRuntime(connection, this.credentials);
    login.promise = runtime.models.login(id, 'oauth', { signal: controller.signal,
      prompt: async prompt => { if (prompt.type === 'select' && prompt.options.some(option => option.id === 'device_code')) return 'device_code'; throw new Error('此授权需要设备码登录'); },
      notify: event => { if (this.logins.get(id) !== login) return;
        if (event.type === 'device_code') { login.status = 'waiting'; login.userCode = event.userCode; login.verificationUri = event.verificationUri;
          login.expiresAt = new Date(Date.now() + (event.expiresInSeconds || 600) * 1000).toISOString(); }
      } }, { agentName: 'Summon Bot' }).then(async () => {
        if (this.logins.get(id) !== login || controller.signal.aborted) return;
        login.status = 'completed'; delete login.userCode; delete login.verificationUri;
        this.clearUsage(id);
        await this.syncConfigured().catch(() => {});
        try { this.platform?.capabilityProfile?.invalidateConnection?.(id); } catch {}
        this.emit('models.changed', { id });
        if (!this.closing) void this.refreshUsage(false).catch(() => {});
      }).catch(error => { if (this.logins.get(id) === login) { login.status = controller.signal.aborted ? 'cancelled' : 'failed'; login.error = controller.signal.aborted ? null : modelError(error); delete login.userCode; delete login.verificationUri; } });
    return this.loginStatus(id);
  }
  cancelLogin(id) { const login = this.logins.get(id); if (login) { login.controller.abort(); login.status = 'cancelled'; delete login.userCode; delete login.verificationUri; } }

  async choices(id, discover = false) {
    const startGen = this.platform?.capabilityProfile?.connectionGeneration?.(id) ?? 0;
    const result = await connectionChoices(this.path, this.credentials, id, discover);
    const sameGen = (this.platform?.capabilityProfile?.connectionGeneration?.(id) ?? 0) === startGen;
    if (sameGen && result?.source === 'provider' && Array.isArray(result.models) && result.models.some(m => m?.serverTools)) {
      try { this.platform?.capabilityProfile?.recordConnectionMetadataCapabilities?.(id, result.models); } catch {}
    }
    return result;
  }

  refreshOne(id, force = false) {
    if (this.pendingUsage.has(id)) return this.pendingUsage.get(id).promise;
    const previous = this.usage[id];
    if (!force && Date.now() - Date.parse(previous?.attemptedAt || previous?.checkedAt) < 60000) return Promise.resolve(previous);
    const pending = { controller: new AbortController() };
    pending.promise = accountUsage(id, pending.controller.signal, {
      path: this.path, credentials: this.credentials, dataRoot: this.dataRoot,
      engines: this.engines, engineTiers: engineId => this.engineTiers(engineId),
      getCodexDaemon: () => this.platform?.exec?.codexDaemon || null,
    }).then(value => ({
      ...value, status: value.unsupported ? 'unsupported' : 'ready', checkedAt: value.checkedAt || new Date().toISOString(),
    }), error => ({ ...previous, status: 'error', error: modelError(error), attemptedAt: new Date().toISOString(), stale: Boolean(previous?.checkedAt) }))
      .then(usage => {
        if (this.pendingUsage.get(id) !== pending) return null;
        this.pendingUsage.delete(id);
        if (pending.controller.signal.aborted) return null;
        this.usage[id] = usage;
        this.emit('models.usage', {});
        return usage;
      });
    this.pendingUsage.set(id, pending);
    if (!previous?.checkedAt) this.emit('models.usage', {});
    return pending.promise;
  }
  async refreshUsage(force = false) {
    const catalog = this.catalog();
    await this.syncConfigured(catalog).catch(() => {});
    const ids = new Set();
    for (const entry of (catalog.connections || [])) {
      if (this.isConfigured(entry) && supportsQuota(entry)) ids.add(entry.id);
    }
    const availableEngines = this.engines?.available?.() || [];
    for (const eng of availableEngines) {
      const target = this.engineUsageTarget(eng);
      if (target?.id) ids.add(target.id);
    }
    if (!ids.size) return this.summary(catalog, availableEngines);
    await Promise.allSettled([...ids].map(id => this.refreshOne(id, force)));
    const commit = (this.usageWrite || Promise.resolve()).catch(() => {}).then(() => saveModelJson(this.usagePath, this.usage));
    this.usageWrite = commit;
    await commit.catch(() => {});
    return this.summary(catalog, availableEngines);
  }

  async close() {
    this.closing = true;
    clearTimeout(this.cleanupTimer);
    await this.cleanupTask;
    for (const id of this.logins.keys()) this.cancelLogin(id);
    await Promise.allSettled([...this.logins.values()].map(login => login.promise));
    await this.pauseUsage();
    await this.writeChain.catch(() => {});
  }
}
