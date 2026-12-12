import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { idOf, reject } from '../platform/contract.mjs';
import { connectionPath, readConnectionCatalog, saveModelJson, modelConnection, connectionModel, connectionRuntime,
  ModelCredentialStore, localCodexAuthPath, localGrokAuthPath, localGrokLogin, grokProxyHeaders, codexCredential, decodeModelToken, modelChoices, modelError,
  modelPurposes, workStyles, normalizeWorkStyle, INTERNAL_MANAGED_PURPOSES, resolveSemanticThinkingLevel, resolveModelSemanticThinking,
  engineTiers, defaultEngineTiers, normalizeModelCatalog, isOpenCodeGoConnection,
  validateModelPurpose, resolveConnectionPurpose, resolveBotModelSelection, resolveTaskObserverSelection } from '../../bot/src/agent/connections.mjs';
import { invalidateVisionCacheEntry, pruneVisionCacheForConnection, readVisionCacheByKey, setDefaultVisionCachePath, visionCacheKey, visionCachePath } from '../shared/vision-cache.mjs';
import { probeChatModelVision, visionRejectionMessage } from '../shared/vision-probe.mjs';

const VISION_REQUIRED_PURPOSES = new Set(['conversation', 'pi_session']);

const number = value => value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
const clamp = value => Math.min(100, Math.max(0, value));
const epoch = value => typeof value === 'number' ? value * (value < 1e12 ? 1000 : 1) : Date.parse(value);
const date = value => { const ms = epoch(value); return Number.isFinite(ms) ? new Date(ms).toISOString() : null; };
const at = (value, path) => String(path || '').split('.').filter(Boolean).reduce((item, key) => item?.[key], value);
const windowLabel = minutes => minutes === 10080 ? '每周' : minutes === 300 ? '每 5 小时' : minutes === 1440 ? '每日' : minutes ? `${minutes} 分钟` : '订阅额度';
const amount = (value, currency) => number(value) === null ? null : { amount: number(value), currency };
const requireEntry = (catalog, id) => { const entry = catalog.connections.find(item => item.id === id); if (!entry) throw new Error('找不到这个模型连接'); return entry; };
const validModelId = id => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f]/.test(id);
const validThinkingLevel = level => level === null || typeof level === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(level);
const unavailable = { name: '模型设置暂不可用', configured: false, usage: { status: 'unavailable' } };

/** Model credentials and account usage belong to the existing host, outside Bot conversation history. */
export class ModelConnections {
  constructor({ dataRoot, model, emit = () => {} }) {
    this.dataRoot = dataRoot; this.initialModel = model; this.emit = emit;
    this.path = connectionPath(dataRoot);
    setDefaultVisionCachePath(visionCachePath(dataRoot));
    this.credentials = new ModelCredentialStore(this.path); this.logins = new Map(); this.usage = Object.create(null); this.configured = Object.create(null); this.pendingUsage = new Map(); this.writeChain = Promise.resolve();
    this.usagePath = join(dataRoot, 'config', 'model-usage.json');
    this.engines = null;
    this.platform = null;
    this.getUsageDb = null;
    this.connModelsCache = new Map();
    this.autoRecommendInFlight = null;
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
      const configured = original?.baseUrl && original.model;
      const activeId = configured ? 'api-deepseek' : null;
      const connections = configured ? [{ id: activeId, kind: 'api', name: original.provider === 'deepseek' ? 'DeepSeek' : '现有 API',
        provider: original.provider || 'openai-compatible', api: original.api || 'openai-completions', baseUrl: original.baseUrl, model: original.model,
        apiKeyEnv: original.apiKeyEnv, allowNoKey: original.allowNoKey, contextWindow: original.contextWindow,
        maxTokens: original.maxTokens, thinkingLevel: original.thinkingLevel ?? null }] : [];
      await saveModelJson(this.path, normalizeModelCatalog({ schemaVersion: 3, activeId, environmentFile: join(this.dataRoot, 'config', 'runtime.env'), connections }));
      if (activeId && original.apiKey) await this.credentials.modify(activeId, async () => ({ type: 'api_key', key: original.apiKey }));
    } else {
      try {
        const raw = JSON.parse(await readFile(this.path, 'utf8'));
        const missingWorkStyle = Boolean(raw && typeof raw === 'object' && !Object.hasOwn(raw, 'workStyle'));
        if (Array.isArray(raw?.connections) && (raw.schemaVersion !== 3 || !raw.roleRouting || missingWorkStyle || Object.hasOwn(raw, 'purposeDefaults') || Object.hasOwn(raw, 'connectionPurposes') || Object.hasOwn(raw, 'externalEngines') || Object.hasOwn(raw, 'primaryEngineId'))) {
          const normalized = normalizeModelCatalog(raw);
          if (missingWorkStyle) {
            for (const purpose of ['conversation', 'pi_session']) {
              if (normalized.roleRouting?.[purpose]) {
                normalized.roleRouting[purpose] = { ...normalized.roleRouting[purpose], thinking_level: null };
              }
            }
          }
          await saveModelJson(this.path, normalized);
        }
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
  requireConnection(catalog, id) {
    const entry = catalog.connections.find(item => item.id === id);
    if (!entry) reject('connection_not_found', 'Model connection is unavailable', 404);
    return entry;
  }
  resolveTaskObserver() {
    try { return resolveTaskObserverSelection(this.catalog()); }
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
  engineTiersFor(catalog, engineId) {
    const saved = catalog?.engineRouting?.[engineId];
    if (saved && typeof saved === 'object' && Object.keys(saved).length) return structuredClone(saved);
    return defaultEngineTiers(engineId);
  }
  engineTiers(engineId) {
    try { return this.engineTiersFor(this.catalog(), engineId); }
    catch { return defaultEngineTiers(engineId); }
  }
  effectivePurposes(entry, catalog) {
    return Object.fromEntries(modelPurposes.map(purpose => [purpose, resolveConnectionPurpose(catalog, entry.id, purpose)]));
  }
  selectBinding(selection) {
    if (selection === undefined) return { mode: 'follow_default' };
    if (selection === null) return null;
    if (typeof selection === 'object' && !Array.isArray(selection) && selection.mode === 'follow_default') {
      return { mode: 'follow_default' };
    }
    const catalog = this.catalog();
    if (typeof selection === 'string' || (typeof selection === 'object' && !Array.isArray(selection) && selection.kind === 'connection')) {
      const connectionId = idOf(selection, 'connection');
      this.requireConnection(catalog, connectionId);
      return { mode: 'follow_connection', connection_id: connectionId };
    }
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
      reject('invalid_model_binding', 'Choose a valid model binding');
    }
    if (selection.mode === 'follow_connection') {
      const connectionId = idOf(selection.connection_id, 'connection');
      this.requireConnection(catalog, connectionId);
      return { mode: 'follow_connection', connection_id: connectionId };
    }
    if (selection.mode !== undefined && selection.mode !== 'custom') {
      reject('invalid_model_binding', 'Unsupported model binding mode');
    }
    const connectionId = idOf(selection.connection_id, 'connection');
    const entry = this.requireConnection(catalog, connectionId);
    const id = selection.id === undefined || selection.id === null || selection.id === '' ? undefined : String(selection.id).trim();
    if (id !== undefined && !validModelId(id)) reject('invalid_model_id', 'Choose a valid model ID');
    const thinking_level = selection.thinking_level === undefined || selection.thinking_level === '' ? null : selection.thinking_level;
    if (!validThinkingLevel(thinking_level)) reject('invalid_thinking_level', 'Choose a valid reasoning level');
    if (id !== undefined || thinking_level !== null) {
      try { validateModelPurpose(entry, id || entry.model, thinking_level); }
      catch (error) { reject('invalid_thinking_level', error.message); }
    }
    let purposes;
    if (selection.purposes && typeof selection.purposes === 'object' && !Array.isArray(selection.purposes)) {
      const next = {};
      for (const purpose of modelPurposes) {
        const item = selection.purposes[purpose];
        if (!item || typeof item !== 'object') continue;
        const targetConnId = item.connection_id ? idOf(item.connection_id, 'connection') : connectionId;
        const targetConn = this.requireConnection(catalog, targetConnId);
        const targetId = item.id === undefined || item.id === null || item.id === '' ? undefined : String(item.id).trim();
        if (targetId !== undefined && !validModelId(targetId)) reject('invalid_model_id', 'Choose a valid model ID');
        const targetThinking = item.thinking_level === undefined ? undefined : (item.thinking_level === '' ? null : item.thinking_level);
        if (targetThinking !== undefined && !validThinkingLevel(targetThinking)) reject('invalid_thinking_level', 'Choose a valid reasoning level');
        if (targetConnId === connectionId && targetId === undefined && targetThinking === undefined) continue;
        const probeModel = targetId || resolveConnectionPurpose(catalog, targetConnId, purpose)?.id || targetConn.model;
        if (targetThinking !== undefined) {
          try { validateModelPurpose(targetConn, probeModel, targetThinking); }
          catch (error) { reject('invalid_thinking_level', error.message); }
        }
        next[purpose] = {
          ...(item.connection_id ? { connection_id: targetConnId } : {}),
          ...(targetId !== undefined ? { id: targetId } : {}),
          ...(targetThinking !== undefined ? { thinking_level: targetThinking } : {}),
        };
      }
      if (Object.keys(next).length) purposes = next;
    }
    return {
      mode: 'custom',
      connection_id: connectionId,
      ...(id !== undefined ? { id } : {}),
      thinking_level,
      ...(purposes ? { purposes } : {}),
    };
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
    const effectiveVision = this.visionStatusFor(entry, entry.model);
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
  visionStatusFor(entry, modelId = entry?.model) {
    if (!entry || !modelId) return null;
    try {
      const m = connectionModel({ ...entry, model: modelId }, { visionStatus: null });
      const key = visionCacheKey(entry, m.id, m.api, m.baseUrl);
      const cached = readVisionCacheByKey(this.dataRoot, key);
      if (!cached) return null;
      return { status: cached.status, detail: cached.detail || '', checked_at: cached.checked_at || null };
    } catch {
      return null;
    }
  }
  async probeVision(entry, modelId = entry?.model, { tempApiKey = null, force = false, timeoutMs = 15_000, signal = null } = {}) {
    const result = await probeChatModelVision({
      dataRoot: this.dataRoot,
      connection: entry,
      modelId,
      credentials: this.credentials,
      tempApiKey,
      force,
      timeoutMs,
      signal,
    });
    if (result?.status === 'supported' || result?.status === 'unsupported') {
      try { this.platform?.capabilityProfile?.refreshConnections?.({ write: true }); } catch {}
    }
    return result;
  }
  async ensureVisionForChat(entry, modelId = entry?.model, { tempApiKey = null, force = false, roleLabel = '主聊天' } = {}) {
    const vision = await this.probeVision(entry, modelId, { tempApiKey, force });
    if (vision.status === 'supported') return vision;
    const publicVision = { status: vision.status, detail: vision.detail || '', checked_at: vision.checked_at || null };
    if (vision.status === 'unsupported') {
      reject('vision_unsupported_for_chat', visionRejectionMessage(modelId, vision), 422, {
        connection_id: entry.id,
        model: modelId,
        role: roleLabel,
        vision: publicVision,
      });
    }
    reject(
      'vision_probe_inconclusive',
      `无法完成模型「${modelId}」的视觉能力实测（${vision.detail || '连接失败'}），暂未用于${roleLabel}；请检查网络、代理或凭据后重试。`,
      422,
      { connection_id: entry.id, model: modelId, role: roleLabel, vision: publicVision },
    );
  }
  async ensureBotModelVision(binding, catalog = null) {
    if (!binding || binding.mode === 'follow_default') return;
    const cat = catalog || this.catalog();
    const checked = new Set();
    for (const purpose of ['conversation', 'pi_session']) {
      const resolved = resolveBotModelSelection(cat, binding, purpose);
      if (!resolved?.connection_id || !resolved.id) continue;
      const dedup = `${resolved.connection_id}|${resolved.id}`;
      if (checked.has(dedup)) continue;
      checked.add(dedup);
      const conn = cat.connections.find(c => c.id === resolved.connection_id);
      if (!conn || !this.isConfigured(conn)) continue;
      await this.ensureVisionForChat(conn, resolved.id, {
        roleLabel: purpose === 'pi_session' ? 'Pi 工作会话' : 'Bot 主对话',
      });
    }
  }
  handleRuntimeVisionFailure({ connectionId, modelId, api, baseUrl } = {}) {
    if (!connectionId || !modelId || this.closing) return;
    try {
      const key = visionCacheKey({ id: connectionId }, modelId, api, baseUrl);
      invalidateVisionCacheEntry(this.dataRoot, key);
      const entry = this.catalog().connections.find(c => c.id === connectionId);
      if (!entry || !this.isConfigured(entry)) return;
      void this.probeVision(entry, modelId, { force: true }).then(res => {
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
    const targets = [];
    const seen = new Set();
    const pushTarget = (connId, modelId) => {
      if (!connId || !modelId) return;
      const conn = catalog.connections.find(c => c.id === connId);
      if (!conn || !this.isConfigured(conn)) return;
      const key = `${conn.id}|${modelId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const cached = this.visionStatusFor(conn, modelId);
      if (cached && (cached.status === 'supported' || cached.status === 'unsupported')) return;
      targets.push({ conn, modelId });
    };
    if (catalog.roleRouting?.conversation) pushTarget(catalog.roleRouting.conversation.connection_id, catalog.roleRouting.conversation.model);
    if (catalog.roleRouting?.pi_session) pushTarget(catalog.roleRouting.pi_session.connection_id, catalog.roleRouting.pi_session.model);
    if (catalog.activeId) {
      const activeConn = catalog.connections.find(c => c.id === catalog.activeId);
      if (activeConn) pushTarget(activeConn.id, activeConn.model);
    }
    if (!targets.length) return;
    let changed = false;
    await Promise.allSettled(targets.map(async ({ conn, modelId }) => {
      if (this.closing) return;
      const res = await this.probeVision(conn, modelId, { force: false });
      if (res?.status === 'supported' || res?.status === 'unsupported') changed = true;
    }));
    if (changed && !this.closing) {
      this.emit('models.changed', { reason: 'startup_vision_probe' });
    }
  }
  chatVisionWarning(catalog) {
    if (!catalog) return null;
    const checks = [
      catalog.roleRouting?.conversation ? { role: '主聊天', connId: catalog.roleRouting.conversation.connection_id, model: catalog.roleRouting.conversation.model } : null,
      catalog.roleRouting?.pi_session ? { role: 'Pi 工作会话', connId: catalog.roleRouting.pi_session.connection_id, model: catalog.roleRouting.pi_session.model } : null,
      catalog.activeId ? (() => {
        const c = catalog.connections.find(x => x.id === catalog.activeId);
        return c ? { role: '默认聊天连接', connId: c.id, model: c.model } : null;
      })() : null,
    ].filter(Boolean);
    for (const item of checks) {
      const conn = catalog.connections.find(c => c.id === item.connId);
      if (!conn || !this.isConfigured(conn)) continue;
      const v = this.visionStatusFor(conn, item.model);
      if (v?.status === 'unsupported') {
        return {
          role: item.role,
          connection_id: conn.id,
          model: item.model,
          detail: v.detail || '',
          message: `${item.role}当前使用的模型「${item.model}」实测不支持看图，请尽快在模型设置中更换支持多模态的模型。`,
        };
      }
    }
    return null;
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
  supportsQuota(entry) {
    if (!entry) return false;
    if (['codex', 'grok'].includes(entry.kind)) return true;
    if (isOpenCodeGoConnection(entry, entry.baseUrl)) return true;
    if (entry.balancePath && entry.balanceField) return true;
    try {
      const host = new URL(entry.baseUrl).hostname;
      return entry.provider === 'deepseek' && host === 'api.deepseek.com' || entry.provider === 'openrouter' && host === 'openrouter.ai';
    } catch { return false; }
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
  shortBrandLabel(entry) {
    if (!entry) return 'API';
    if (isOpenCodeGoConnection(entry, entry.baseUrl)) return 'Go';
    if (entry.provider === 'opencode') return 'OpenCode';
    if (entry.kind === 'codex') return 'Codex';
    if (entry.kind === 'grok') return 'Grok';
    if (entry.provider === 'deepseek') return 'DeepSeek';
    if (entry.provider === 'openrouter') return 'OpenRouter';
    if (entry.provider === 'anthropic') return 'Claude';
    if (entry.provider === 'openai') return 'OpenAI';
    if (entry.provider === 'xai') return 'xAI';
    return String(entry.name || entry.provider || 'API').trim().slice(0, 12);
  }
  formatBalanceLabel(usage) {
    if (!usage) return null;
    const fmt = item => {
      if (!item || !Number.isFinite(Number(item.amount))) return null;
      const val = Number(item.amount);
      const cur = String(item.currency || 'USD').toUpperCase();
      const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : cur === 'EUR' ? '€' : `${cur} `);
      const text = Math.abs(val) >= 100 ? val.toFixed(0) : (Math.abs(val) >= 10 ? val.toFixed(1) : val.toFixed(2));
      return `${sym}${text}`;
    };
    if (Array.isArray(usage.balances) && usage.balances.length) {
      const preferred = usage.balances.find(b => Number(b.amount) > 0) || usage.balances[0];
      return fmt(preferred);
    }
    if (usage.balance) return fmt(usage.balance);
    if (Number.isFinite(Number(usage.credits))) return fmt({ amount: usage.credits, currency: 'USD' });
    return null;
  }
  buildQuotaTanks(catalog, availableEngines = this.engines?.available?.() || []) {
    const enginesList = Array.isArray(availableEngines) ? availableEngines : (this.engines?.available?.() || []);
    const activeSessions = this.platform?.activeSessionRecords?.() || [];
    const activeEngineIds = new Set(activeSessions.filter(s => s.engine && s.engine !== 'pi' && s.engine !== 'exec').map(s => s.engine));
    const roleConnIds = new Set();
    if (catalog.activeId) roleConnIds.add(catalog.activeId);
    for (const slot of Object.values(catalog.roleRouting || {})) {
      if (slot?.connection_id) roleConnIds.add(slot.connection_id);
    }

    const tanksByKey = new Map();
    const mergeTank = (dedupKey, candidate) => {
      const existing = tanksByKey.get(dedupKey);
      if (!existing) {
        tanksByKey.set(dedupKey, {
          dedupKey,
          shortLabel: candidate.shortLabel,
          name: candidate.name,
          identity: candidate.identity || null,
          uses: [...candidate.uses],
          connectionIds: [...candidate.connectionIds],
          engineIds: [...candidate.engineIds],
          activeNow: Boolean(candidate.activeNow),
          cooldown: candidate.cooldown || null,
          usage: candidate.usage || null,
          usageId: candidate.usageId || null,
        });
        return;
      }
      for (const u of candidate.uses) {
        if (!existing.uses.some(x => x.kind === u.kind && x.id === u.id)) existing.uses.push(u);
      }
      for (const cid of candidate.connectionIds) {
        if (!existing.connectionIds.includes(cid)) existing.connectionIds.push(cid);
      }
      for (const eid of candidate.engineIds) {
        if (!existing.engineIds.includes(eid)) existing.engineIds.push(eid);
      }
      if (candidate.activeNow) existing.activeNow = true;
      if (!existing.identity && candidate.identity) existing.identity = candidate.identity;
      if (candidate.cooldown && (!existing.cooldown || (candidate.cooldown.remaining_ms || 0) > (existing.cooldown.remaining_ms || 0))) {
        existing.cooldown = candidate.cooldown;
      }
      const rankUsage = u => !u ? 0 : u.status === 'ready' ? 3 : u.status === 'loading' ? 2 : u.checkedAt ? 1 : 0;
      const curRank = rankUsage(existing.usage);
      const nextRank = rankUsage(candidate.usage);
      if (nextRank > curRank || (nextRank === curRank && (Date.parse(candidate.usage?.checkedAt || 0) || 0) > (Date.parse(existing.usage?.checkedAt || 0) || 0))) {
        existing.usage = candidate.usage;
        existing.usageId = candidate.usageId || existing.usageId;
      }
    };

    const normalizePath = p => {
      try { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; }
      catch { return String(p || '').toLowerCase(); }
    };

    // 1. Quota-capable configured model connections
    for (const entry of (catalog.connections || [])) {
      if (!this.isConfigured(entry) || !this.supportsQuota(entry)) continue;
      const usage = this.usageFor(entry.id);
      if (usage?.status === 'unsupported') continue;
      const identity = usage?.identity || entry.identity || null;
      let dedupKey = `conn:${entry.id}`;
      if (entry.kind === 'codex') {
        if (usage?.accountId) dedupKey = `codex:acct:${usage.accountId}`;
        else if (entry.authMode === 'codex-local') dedupKey = `codex:local:${normalizePath(entry.authFile || localCodexAuthPath())}`;
      } else if (entry.kind === 'grok') {
        if (identity) dedupKey = `grok:id:${String(identity).toLowerCase()}`;
        else if (entry.authMode === 'grok-local') dedupKey = `grok:local:${normalizePath(entry.authFile || localGrokAuthPath())}`;
      }
      const isActiveChat = entry.id === catalog.activeId || roleConnIds.has(entry.id);
      mergeTank(dedupKey, {
        shortLabel: this.shortBrandLabel(entry),
        name: entry.name || this.shortBrandLabel(entry),
        identity,
        uses: [{ kind: 'chat', id: entry.id, label: entry.id === catalog.activeId ? '聊天主脑' : (isActiveChat ? '聊天路由' : '模型连接'), active: isActiveChat }],
        connectionIds: [entry.id],
        engineIds: [],
        activeNow: isActiveChat,
        cooldown: null,
        usage,
        usageId: entry.id,
      });
    }

    // 2. Enabled quota-capable or cooling-down work engines
    for (const eng of enginesList) {
      const target = this.engineUsageTarget(eng);
      const cooldown = this.platform?.exec?.engineCooldown?.(eng.id) || null;
      if (!target && !cooldown) continue;
      const usage = target ? this.usageFor(target.id) : null;
      if (usage?.status === 'unsupported' && !cooldown) continue;
      const identity = usage?.identity || null;
      let dedupKey = `engine:${eng.id}`;
      if (target?.id === 'executor:codex') {
        if (usage?.accountId) dedupKey = `codex:acct:${usage.accountId}`;
        else dedupKey = `codex:local:${normalizePath(localCodexAuthPath())}`;
      } else if (target?.id === 'executor:grok') {
        if (identity) dedupKey = `grok:id:${String(identity).toLowerCase()}`;
        else dedupKey = `grok:local:${normalizePath(localGrokAuthPath())}`;
      } else if (usage?.matchedConnectionId) {
        dedupKey = `conn:${usage.matchedConnectionId}`;
      } else if (identity) {
        dedupKey = `${eng.id}:id:${String(identity).toLowerCase()}`;
      }
      const isRunning = activeEngineIds.has(eng.id);
      mergeTank(dedupKey, {
        shortLabel: eng.short_label || target?.shortLabel || eng.name || eng.id,
        name: eng.name || eng.id,
        identity,
        uses: [{ kind: 'engine', id: eng.id, label: eng.short_label || eng.name || eng.id, active: isRunning }],
        connectionIds: [],
        engineIds: [eng.id],
        activeNow: isRunning,
        cooldown,
        usage,
        usageId: target?.id || null,
      });
    }

    // Disambiguate duplicate brand labels across distinct accounts (e.g. company vs personal Codex)
    const labelCounts = new Map();
    for (const t of tanksByKey.values()) {
      labelCounts.set(t.shortLabel, (labelCounts.get(t.shortLabel) || 0) + 1);
    }

    const tanks = [];
    for (const t of tanksByKey.values()) {
      const usage = t.usage;
      const windows = Array.isArray(usage?.windows) ? usage.windows : [];
      const hasWindows = windows.length > 0;
      const balanceLabel = this.formatBalanceLabel(usage);
      const primaryPercent = hasWindows
        ? Math.round(Math.min(...windows.map(w => clamp(Number(w.remainingPercent ?? 0)))))
        : null;
      const status = t.cooldown
        ? 'cooling_down'
        : (usage?.status || (t.usageId ? 'loading' : 'ready'));
      const stale = Boolean(usage?.stale || (usage?.status === 'error' && usage?.checkedAt));
      const kind = t.cooldown
        ? 'cooldown'
        : (hasWindows ? 'window' : (balanceLabel ? 'balance' : (status === 'loading' ? 'loading' : 'error')));
      const alert = Boolean(t.cooldown || (primaryPercent !== null && primaryPercent <= 15) || usage?.status === 'error');
      let displayLabel = t.shortLabel;
      if ((labelCounts.get(t.shortLabel) || 0) > 1) {
        const tag = t.identity
          ? String(t.identity).split('@')[0].slice(0, 8)
          : (t.name && t.name !== t.shortLabel ? t.name.slice(0, 8) : '');
        if (tag) displayLabel = `${t.shortLabel}·${tag}`;
      }
      tanks.push({
        id: t.dedupKey,
        shortLabel: displayLabel,
        brand: t.shortLabel,
        name: t.name,
        identity: t.identity,
        kind,
        status,
        stale,
        alert,
        activeNow: t.activeNow,
        primaryPercent,
        balanceLabel,
        checkedAt: usage?.checkedAt || null,
        error: usage?.error || null,
        cooldown: t.cooldown,
        uses: t.uses,
        connectionIds: t.connectionIds,
        engineIds: t.engineIds,
        usage: usage || null,
      });
    }

    const priorityOf = tank => {
      if (tank.status === 'cooling_down') return 0;
      if (tank.primaryPercent !== null && tank.primaryPercent <= 15) return 1;
      if (tank.activeNow) return 2;
      if (tank.status === 'error') return 3;
      return 4;
    };
    tanks.sort((a, b) => {
      const pa = priorityOf(a);
      const pb = priorityOf(b);
      if (pa !== pb) return pa - pb;
      if (a.primaryPercent !== null && b.primaryPercent !== null && a.primaryPercent !== b.primaryPercent) {
        return a.primaryPercent - b.primaryPercent;
      }
      return a.shortLabel.localeCompare(b.shortLabel) || a.id.localeCompare(b.id);
    });
    return tanks;
  }
  engineStaminaSummary(engine, catalog = null, precomputedTanks = null) {
    if (!engine) return null;
    if (engine.runtime_error) {
      return { state: 'needs_auth', text: `needs_auth (${String(engine.runtime_error).slice(0, 80)})` };
    }
    const cooldown = this.platform?.exec?.engineCooldown?.(engine.id) || null;
    if (cooldown) {
      const mins = Math.max(1, Math.ceil((cooldown.remaining_ms || 0) / 60_000));
      const dur = mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ''}` : `${mins}m`;
      return { state: 'cooling_down', text: `cooling_down 剩 ${dur}`, cooldown };
    }
    if (!engine.available) {
      return { state: engine.installed ? 'disabled' : 'missing', text: engine.installed ? 'disabled' : 'not_installed' };
    }
    const cat = catalog || this.catalog();
    const tanks = Array.isArray(precomputedTanks) ? precomputedTanks : this.buildQuotaTanks(cat, [engine]);
    const tank = tanks.find(t => t.engineIds.includes(engine.id)) || null;
    if (!tank) return { state: 'ready', text: 'ready' };
    const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows : [];
    if (windows.length) {
      const fmtReset = iso => {
        if (!iso) return '';
        const diffMs = Date.parse(iso) - Date.now();
        if (!Number.isFinite(diffMs) || diffMs <= 0) return '';
        const mins = Math.ceil(diffMs / 60_000);
        if (mins < 60) return `${mins}m后重置`;
        const h = Math.round(mins / 60);
        return h < 48 ? `${h}h后重置` : `${Math.round(h / 24)}d后重置`;
      };
      const parts = windows.slice(0, 2).map(w => {
        const pct = Math.round(clamp(Number(w.remainingPercent ?? 0)));
        const tag = w.durationMinutes === 300 ? '5h余' : w.durationMinutes === 10080 ? '周余' : w.durationMinutes === 43200 ? '月余' : '余';
        const reset = pct <= 20 ? fmtReset(w.resetsAt) : '';
        return reset ? `${tag} ${pct}%（${reset}）` : `${tag} ${pct}%`;
      });
      const staleMark = tank.stale ? ' · 缓存' : '';
      return { state: 'ready', text: `ready · ${parts.join(' / ')}${staleMark}`, primaryPercent: tank.primaryPercent };
    }
    if (tank.balanceLabel) {
      return { state: 'ready', text: `ready · 余额 ${tank.balanceLabel}${tank.stale ? ' · 缓存' : ''}` };
    }
    if (tank.status === 'error') {
      return { state: 'ready', text: 'ready · 额度查询暂不可用' };
    }
    return { state: 'ready', text: 'ready' };
  }
  recentEngineStats() {
    const nowMs = Date.now();
    if (this._recentEngineStatsCache && nowMs - this._recentEngineStatsCache.at < 30_000) {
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
  selectPrimaryEngineId(enginesList, tanks, recentStats) {
    const engines = Array.isArray(enginesList) ? enginesList : [];
    if (!engines.length) return null;
    const activeSessions = this.platform?.activeSessionRecords?.() || [];
    const activeEngineIds = new Set(activeSessions.filter(s => s.engine && s.engine !== 'pi' && s.engine !== 'exec').map(s => s.engine));
    const tankEngineIds = new Set(tanks.flatMap(t => t.engineIds || []));
    const preferredOrder = ['agy', 'codex', 'opencode', 'claude-code', 'grok-build'];
    const rankOf = id => {
      const i = preferredOrder.indexOf(id);
      return i >= 0 ? i : preferredOrder.length;
    };
    const candidates = engines.filter(e => tankEngineIds.has(e.id));
    const pool = candidates.length ? candidates : engines;
    const sorted = [...pool].sort((a, b) => {
      const ca = recentStats.get(a.id)?.count || 0;
      const cb = recentStats.get(b.id)?.count || 0;
      if (ca !== cb) return cb - ca;
      const aa = activeEngineIds.has(a.id) ? 1 : 0;
      const ab = activeEngineIds.has(b.id) ? 1 : 0;
      if (aa !== ab) return ab - aa;
      const la = recentStats.get(a.id)?.lastAt || '';
      const lb = recentStats.get(b.id)?.lastAt || '';
      if (la !== lb) return lb.localeCompare(la);
      const ra = rankOf(a.id), rb = rankOf(b.id);
      if (ra !== rb) return ra - rb;
      return String(a.id).localeCompare(String(b.id));
    });
    return sorted[0]?.id || null;
  }
  selectSidebarSlots(tanks, catalog, primaryEngineId, recentStats) {
    if (!tanks.length) return [];
    const engineUsageOf = tank => (tank.engineIds || []).reduce((sum, id) => sum + (recentStats.get(id)?.count || 0), 0);
    const chatTank = (catalog?.activeId ? tanks.find(t => (t.connectionIds || []).includes(catalog.activeId)) : null)
      || tanks.find(t => (t.uses || []).some(u => u.kind === 'chat' && u.active))
      || null;
    const engineTank = (primaryEngineId ? tanks.find(t => (t.engineIds || []).includes(primaryEngineId)) : null)
      || [...tanks].filter(t => (t.engineIds || []).length > 0).sort((a, b) => engineUsageOf(b) - engineUsageOf(a))[0]
      || null;

    const slots = [];
    const usedIds = new Set();
    const pushSlot = (tank, roleLabel) => {
      if (!tank || usedIds.has(tank.id) || slots.length >= 2) return;
      usedIds.add(tank.id);
      slots.push({ tankId: tank.id, roleLabel });
    };

    if (chatTank && engineTank && chatTank.id === engineTank.id) {
      pushSlot(chatTank, '聊天·引擎');
    } else {
      if (chatTank) pushSlot(chatTank, '聊天');
      if (engineTank) pushSlot(engineTank, '主引擎');
    }

    if (slots.length < 2) {
      const remaining = tanks.filter(t => !usedIds.has(t.id));
      const pickNext = remaining.find(t => t.status === 'cooling_down')
        || remaining.find(t => t.primaryPercent !== null && t.primaryPercent <= 15)
        || [...remaining].filter(t => (t.engineIds || []).length > 0).sort((a, b) => engineUsageOf(b) - engineUsageOf(a))[0]
        || remaining[0];
      if (pickNext) {
        const label = pickNext.status === 'cooling_down'
          ? '冷却'
          : (pickNext.primaryPercent !== null && pickNext.primaryPercent <= 15
              ? '偏低'
              : (pickNext.engineIds?.length ? '引擎' : (pickNext.kind === 'balance' ? '余额' : '路由')));
        pushSlot(pickNext, label);
      }
    }

    // Annotate featured role badges for the popover
    for (const tank of tanks) {
      const isChat = Boolean(chatTank && tank.id === chatTank.id);
      const isEng = Boolean(engineTank && tank.id === engineTank.id);
      tank.sidebarRole = isChat && isEng ? '聊天·引擎' : isChat ? '聊天' : isEng ? '主引擎' : null;
    }
    return slots;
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
      const primaryEngineId = this.selectPrimaryEngineId(enginesList, tanks, recentStats);
      const sidebarSlots = this.selectSidebarSlots(tanks, catalog, primaryEngineId, recentStats);
      const chatVisionWarning = this.chatVisionWarning(catalog);
      return { activeId, primaryEngineId, sidebarSlots, chat, tanks, ...(chatVisionWarning ? { chatVisionWarning } : {}) };
    } catch { return { activeId: null, primaryEngineId: null, sidebarSlots: [], chat: unavailable, tanks: [] }; }
  }
  async cachedConnectionModels(entry, { fresh = false } = {}) {
    const now = Date.now();
    const cached = !fresh && this.connModelsCache.get(entry.id);
    if (cached && now - cached.at < 300_000) return cached.models;
    let models = [];
    try {
      const discovered = await Promise.race([
        this.choices(entry.id, entry.kind === 'api'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000)),
      ]);
      models = discovered?.models || [];
    } catch {
      models = modelChoices(entry.kind, entry.provider);
    }
    if (entry.model && !models.some(m => m.id === entry.model)) {
      models = [{ id: entry.model, name: entry.model }, ...models];
    }
    const clean = models.map(({ id, name, thinkingLevels }) => {
      const v = this.visionStatusFor(entry, id);
      return {
        id,
        name: name || id,
        ...(thinkingLevels?.length ? { thinkingLevels } : {}),
        ...(v?.status ? { vision: v.status } : {}),
      };
    });
    this.connModelsCache.set(entry.id, { at: now, models: clean });
    return clean;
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
      const availableModels = ok ? await this.cachedConnectionModels(entry).catch(() => []) : [];
      return { ...summary, configured: ok, availableModels };
    }));
    const rawEnabled = this.engines?.available?.() || [];
    const summary = this.summary(catalog, rawEnabled);
    const mapChoice = ({ id, name, contextWindow, maxTokens, thinkingLevels }) => ({ id, name, contextWindow, maxTokens, thinkingLevels });
    const [enabledEngines, localSubscriptions] = await Promise.all([
      Promise.all(rawEnabled.map(async eng => {
        let discovered = { source: 'preset', models: [] };
        try { discovered = await this.engines.discoverModels(eng.id, { fresh: false }); } catch {}
        return {
          id: eng.id,
          name: eng.name,
          short_label: eng.short_label || eng.name,
          runtime_shape: eng.runtime_shape || 'session',
          summary: eng.summary,
          installed: eng.installed,
          available: eng.available,
          stamina: this.engineStaminaSummary(eng, catalog),
          tiers: this.engineTiersFor(catalog, eng.id),
          modelSource: discovered.source,
          models: discovered.models,
        };
      })),
      this.localLogins().catch(() => ({ scope: 'host', sources: [] })),
    ]);
    const resolvedRoleThinking = Object.fromEntries(modelPurposes.map(purpose => {
      try {
        const resolved = resolveBotModelSelection(catalog, { mode: 'follow_default' }, purpose);
        return [purpose, resolved?.thinking_level ?? null];
      } catch {
        return [purpose, null];
      }
    }));
    return {
      ...summary,
      chat: { ...summary.chat, configured: connections.some(entry => entry.active && entry.configured) },
      connections,
      localSubscriptions,
      workStyle: catalog.workStyle || 'balanced',
      resolvedRoleThinking,
      roleRouting: catalog.roleRouting,
      engineRouting: catalog.engineRouting,
      searchRouting: catalog.searchRouting || {},
      enabledEngines,
      autoConfig: catalog.autoConfig,
      autoGrantPurposeConnections: catalog.autoGrantPurposeConnections,
      codexModels: modelChoices('codex', 'openai-codex').map(mapChoice),
      presets: [{ id: 'opencode-go', name: 'OpenCode Go', baseUrl: 'https://opencode.ai/inference/go/v1', api: 'openai-completions', defaultModel: 'deepseek-v4.1-flash' },
        { id: 'opencode', name: 'OpenCode Zen', baseUrl: 'https://opencode.ai/inference/v1', api: 'openai-completions', defaultModel: 'deepseek-v4.1-flash' },
        { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', api: 'openai-completions' },
        { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' },
        { id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' },
        { id: 'xai', name: 'xAI', baseUrl: 'https://api.x.ai/v1', api: 'openai-responses' },
        { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', api: 'openai-completions' },
        { id: 'openai-compatible', name: '其他 / 自定义地址', baseUrl: '', api: 'openai-completions' }].map(preset => ({ ...preset,
          models: modelChoices('api', preset.id).map(mapChoice) })),
    };
  }
  async saveRouting(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject('invalid_model_routing', '角色模型配置格式无效');
    const merge = input.merge === true;
    const rawWorkStyle = input.workStyle !== undefined ? input.workStyle : input.work_style;
    let nextWorkStyle = null;
    if (rawWorkStyle !== undefined) {
      const normalizedStyle = typeof rawWorkStyle === 'string' ? rawWorkStyle.trim().toLowerCase() : '';
      if (!workStyles.includes(normalizedStyle)) {
        reject('invalid_model_routing', `工作风格无效，可选：${workStyles.join(' / ')}`);
      }
      nextWorkStyle = normalizedStyle;
    }
    if (input.roleRouting !== undefined) {
      if (!input.roleRouting || typeof input.roleRouting !== 'object' || Array.isArray(input.roleRouting)) {
        reject('invalid_model_routing', '聊天角色路由格式无效');
      }
      const preCatalog = this.catalog();
      const probedKeys = new Set();
      for (const purpose of ['conversation', 'pi_session']) {
        if (!Object.hasOwn(input.roleRouting, purpose)) continue;
        const slot = input.roleRouting[purpose];
        if (!slot) continue;
        const existing = preCatalog.roleRouting?.[purpose];
        const connId = typeof slot.connection_id === 'string' && slot.connection_id.trim()
          ? slot.connection_id.trim()
          : (merge ? existing?.connection_id || preCatalog.activeId || '' : '');
        const conn = this.requireConnection(preCatalog, connId);
        const modelId = typeof slot.model === 'string' && slot.model.trim()
          ? slot.model.trim()
          : (merge && existing?.connection_id === conn.id ? existing.model : conn.model || '');
        const modelChanged = existing?.connection_id !== conn.id || existing?.model !== modelId;
        let thinking = slot.thinking_level === undefined
          ? (merge && !modelChanged ? existing?.thinking_level ?? null : null)
          : (slot.thinking_level === '' || slot.thinking_level === null ? null : slot.thinking_level);
        if (!validModelId(modelId)) reject('invalid_model_id', `角色 ${purpose} 需填写有效的模型 ID`);
        if (!validThinkingLevel(thinking)) reject('invalid_thinking_level', `角色 ${purpose} 的思考强度无效`);
        if (thinking !== null && modelChanged) {
          try {
            const info = connectionModel({ ...conn, model: modelId });
            if (Array.isArray(info.thinkingLevels) && info.thinkingLevels.length && !info.thinkingLevels.includes(thinking)) {
              thinking = null;
            }
          } catch {}
        }
        validateModelPurpose(conn, modelId, thinking, `roleRouting.${purpose}.thinking_level`);
        const dedup = `${conn.id}|${modelId}`;
        if (!probedKeys.has(dedup)) {
          probedKeys.add(dedup);
          await this.ensureVisionForChat(conn, modelId, {
            roleLabel: purpose === 'pi_session' ? 'Pi 工作会话' : '主聊天',
          });
        }
      }
    }
    await this.mutate(catalog => {
      const styleChanged = nextWorkStyle !== null && nextWorkStyle !== catalog.workStyle;
      if (nextWorkStyle !== null) {
        catalog.workStyle = nextWorkStyle;
      }
      const effectiveStyle = normalizeWorkStyle(catalog.workStyle);
      if (styleChanged) {
        for (const purpose of ['conversation', 'pi_session']) {
          const explicitOverrideInCall = Boolean(
            input.roleRouting &&
            Object.hasOwn(input.roleRouting, purpose) &&
            input.roleRouting[purpose] &&
            input.roleRouting[purpose].thinking_level !== undefined,
          );
          if (!explicitOverrideInCall && catalog.roleRouting?.[purpose]) {
            catalog.roleRouting[purpose] = { ...catalog.roleRouting[purpose], thinking_level: null };
          }
        }
      }
      if (input.autoGrantPurposeConnections !== undefined) {
        catalog.autoGrantPurposeConnections = input.autoGrantPurposeConnections !== false;
      }
      if (input.roleRouting !== undefined) {
        if (!input.roleRouting || typeof input.roleRouting !== 'object' || Array.isArray(input.roleRouting)) {
          reject('invalid_model_routing', '聊天角色路由格式无效');
        }
        for (const purpose of modelPurposes) {
          if (!Object.hasOwn(input.roleRouting, purpose)) continue;
          const slot = input.roleRouting[purpose];
          if (!slot) { catalog.roleRouting[purpose] = null; continue; }
          const existing = catalog.roleRouting?.[purpose];
          const connId = typeof slot.connection_id === 'string' && slot.connection_id.trim()
            ? slot.connection_id.trim()
            : (merge ? existing?.connection_id || catalog.activeId || '' : '');
          const conn = this.requireConnection(catalog, connId);
          const modelId = typeof slot.model === 'string' && slot.model.trim()
            ? slot.model.trim()
            : (merge && existing?.connection_id === conn.id ? existing.model : conn.model || '');
          if (!validModelId(modelId)) reject('invalid_model_id', `角色 ${purpose} 需填写有效的模型 ID`);
          let thinking;
          if (INTERNAL_MANAGED_PURPOSES.has(purpose)) {
            thinking = resolveModelSemanticThinking(conn, modelId, purpose, { workStyle: effectiveStyle });
          } else {
            const modelChanged = existing?.connection_id !== conn.id || existing?.model !== modelId;
            thinking = slot.thinking_level === undefined
              ? (merge && !modelChanged && !styleChanged ? existing?.thinking_level ?? null : null)
              : (slot.thinking_level === '' || slot.thinking_level === null ? null : slot.thinking_level);
            if (!validThinkingLevel(thinking)) reject('invalid_thinking_level', `角色 ${purpose} 的思考强度无效`);
            if (thinking !== null && modelChanged) {
              try {
                const info = connectionModel({ ...conn, model: modelId });
                if (Array.isArray(info.thinkingLevels) && info.thinkingLevels.length && !info.thinkingLevels.includes(thinking)) {
                  thinking = null;
                }
              } catch {}
            }
          }
          validateModelPurpose(conn, modelId, thinking, `roleRouting.${purpose}.thinking_level`);
          catalog.roleRouting[purpose] = { connection_id: conn.id, model: modelId, thinking_level: thinking };
        }
        if (catalog.roleRouting.conversation?.connection_id) {
          catalog.activeId = catalog.roleRouting.conversation.connection_id;
        }
      }
      if (input.engineRouting !== undefined) {
        if (!input.engineRouting || typeof input.engineRouting !== 'object' || Array.isArray(input.engineRouting)) {
          reject('invalid_model_routing', '工作引擎模型配置格式无效');
        }
        for (const [engineId, rawTiers] of Object.entries(input.engineRouting)) {
          if (!rawTiers || typeof rawTiers !== 'object' || Array.isArray(rawTiers)) continue;
          const defaults = defaultEngineTiers(engineId);
          const cleaned = merge ? this.engineTiersFor(catalog, engineId) : {};
          for (const tier of engineTiers) {
            if (!Object.hasOwn(rawTiers, tier)) continue;
            const item = rawTiers[tier];
            if (item === null) {
              delete cleaned[tier];
              continue;
            }
            if (!item || typeof item !== 'object') continue;
            const prevTier = cleaned[tier];
            const modelId = item.model === undefined && merge ? (prevTier?.model || '') : (typeof item.model === 'string' ? item.model.trim() : '');
            if (!modelId) {
              delete cleaned[tier];
              continue;
            }
            if (!validModelId(modelId)) reject('invalid_model_id', `引擎 ${engineId} 的 ${tier} 档模型 ID 无效`);
            const effort = item.effort === undefined && merge
              ? (prevTier?.effort ?? null)
              : (item.effort === '' || item.effort === undefined || item.effort === null ? null : String(item.effort).trim().toLowerCase());
            if (effort !== null && !validThinkingLevel(effort)) reject('invalid_thinking_level', `引擎 ${engineId} 的 ${tier} 档思考深度无效`);
            const when = typeof item.when === 'string' && item.when.trim()
              ? item.when.trim().slice(0, 120)
              : (prevTier?.when || defaults[tier]?.when || '');
            cleaned[tier] = { model: modelId, effort, when };
          }
          if (!cleaned.standard) reject('invalid_model_routing', `引擎 ${engineId} 必须配置「常规默认档」模型`);
          catalog.engineRouting[engineId] = cleaned;
        }
      }
      const rawSearchInput = input.searchRouting ?? input.search_routing;
      if (rawSearchInput !== undefined) {
        if (rawSearchInput === null) {
          catalog.searchRouting = {};
        } else if (!rawSearchInput || typeof rawSearchInput !== 'object' || Array.isArray(rawSearchInput)) {
          reject('invalid_model_routing', '搜索路由 search_routing 格式无效');
        } else {
          const nextSearch = merge ? structuredClone(catalog.searchRouting || {}) : {};
          for (const toolKey of ['web_search', 'x_search']) {
            if (!Object.hasOwn(rawSearchInput, toolKey)) continue;
            const cfg = rawSearchInput[toolKey];
            if (cfg === null) {
              delete nextSearch[toolKey];
              continue;
            }
            if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
              reject('invalid_model_routing', `search_routing.${toolKey} 格式无效`);
            }
            const validateList = (rawList, fieldName) => {
              if (rawList === undefined) return undefined;
              if (!Array.isArray(rawList)) reject('invalid_model_routing', `search_routing.${toolKey}.${fieldName} 必须是连接 ID 数组`);
              return [...new Set(rawList.map(rawId => {
                const connId = typeof rawId === 'string' ? rawId.trim() : '';
                if (!connId) reject('invalid_model_routing', `search_routing.${toolKey}.${fieldName} 包含空连接 ID`);
                this.requireConnection(catalog, connId);
                return connId;
              }))];
            };
            const prevCfg = nextSearch[toolKey] || {};
            const disable = validateList(cfg.disable, 'disable') ?? (merge ? (prevCfg.disable || []) : []);
            const disableSet = new Set(disable);
            const prefer = (validateList(cfg.prefer, 'prefer') ?? (merge ? (prevCfg.prefer || []) : []))
              .filter(id => !disableSet.has(id));
            if (prefer.length || disable.length) {
              nextSearch[toolKey] = {
                ...(prefer.length ? { prefer } : {}),
                ...(disable.length ? { disable } : {}),
              };
            } else {
              delete nextSearch[toolKey];
            }
          }
          catalog.searchRouting = nextSearch;
        }
      }
      catalog.autoConfig = {
        ...catalog.autoConfig,
        customized: input.markCustomized !== false,
        updatedAt: new Date().toISOString(),
        ...(input.markCustomized !== false ? { source: 'manual' } : {}),
      };
    });
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return this.snapshot();
  }
  heuristicRecommend(chatInventory, engineInventory, catalog) {
    const isVisionEligible = m => m?.vision !== 'unsupported';
    const pickChatModel = (conn, role) => {
      const allModels = conn.models || [];
      const models = VISION_REQUIRED_PURPOSES.has(role)
        ? (allModels.filter(isVisionEligible).length ? allModels.filter(isVisionEligible) : allModels)
        : allModels;
      const ids = models.map(m => m.id);
      const findRe = re => models.find(m => re.test(m.id));
      let chosen = null;
      if (role === 'fast_read') {
        chosen = findRe(/flash|mini|haiku|terra|fast/i) || models.find(m => m.id === conn.currentModel) || models[0];
      } else if (role === 'pi_session') {
        chosen = findRe(/reasoner|sol|opus|pro|sonnet|flash|terra/i) || models.find(m => m.id === conn.currentModel) || models[0];
      } else {
        chosen = models.find(m => m.id === conn.currentModel) || findRe(/terra|sonnet|flash|chat|grok-4/i) || models[0];
      }
      const modelId = chosen?.id || conn.currentModel || ids[0] || '';
      const rawConn = catalog.connections.find(c => c.id === conn.id);
      const thinking = INTERNAL_MANAGED_PURPOSES.has(role)
        ? (rawConn
          ? resolveModelSemanticThinking(rawConn, modelId, role, { workStyle: catalog.workStyle })
          : resolveSemanticThinkingLevel(chosen?.thinkingLevels, 'lowest'))
        : null;
      return { connection_id: conn.id, model: modelId, thinking_level: thinking };
    };
    const visionConns = chatInventory.filter(c => c.vision !== 'unsupported' || (c.models || []).some(isVisionEligible));
    const activeConn = visionConns.find(c => c.id === catalog.activeId) || visionConns[0] || chatInventory.find(c => c.id === catalog.activeId) || chatInventory[0] || null;
    const fastConn = chatInventory.find(c => c.provider === 'deepseek' || c.provider === 'opencode-go' || c.models?.some(m => /flash|mini|haiku/i.test(m.id))) || activeConn;
    const roleRouting = {};
    if (activeConn) {
      roleRouting.fast_read = pickChatModel(fastConn || activeConn, 'fast_read');
      roleRouting.task_observer = null;
      roleRouting.conversation = pickChatModel(activeConn, 'conversation');
      roleRouting.pi_session = pickChatModel(activeConn, 'pi_session');
    }
    const engineRouting = {};
    for (const eng of engineInventory) {
      const models = eng.models || [];
      const findRe = re => models.find(m => re.test(m.id));
      const effortOf = (m, fallback) => {
        const match = m?.id?.match(/-(low|medium|high|xhigh|max)$/i);
        if (match) return match[1].toLowerCase();
        if (m?.efforts?.includes(fallback)) return fallback;
        return m?.efforts?.[0] || fallback || null;
      };
      const preset = defaultEngineTiers(eng.id);
      let std = null, deep = null, fast = null;
      if (eng.id === 'agy') {
        std = findRe(/^gemini-4-hydrogen$/i) || findRe(/hydrogen|neon|sonnet/i) || models[0];
        deep = findRe(/^gemini-4-neon$/i) || findRe(/neon|opus/i) || std;
        fast = findRe(/^gemini-3\.8-flash$/i) || findRe(/flash/i) || std;
      } else if (eng.id === 'codex') {
        std = findRe(/gpt-6\.2-sol|sol/i) || findRe(/terra/i);
        deep = findRe(/gpt-6\.2-astra|astra/i) || std;
        fast = findRe(/terra|mini/i);
      } else if (eng.id === 'claude-code') {
        std = findRe(/sonnet/i);
        deep = findRe(/opus/i);
        fast = findRe(/haiku/i);
      } else if (eng.id === 'opencode') {
        std = findRe(/deepseek-v4\.1-flash/i) || findRe(/flash|sonnet|k3|qwen/i) || models[0];
        deep = findRe(/deepseek-v4-pro/i) || findRe(/pro|max|opus|k3/i) || std;
        fast = findRe(/deepseek-v4\.1-flash/i) || findRe(/flash|mini|haiku/i) || std;
      } else {
        std = findRe(/high|medium|sonnet|sol|grok-4/i) || models[0];
        deep = findRe(/xhigh|max|opus|astra|pro/i);
        fast = findRe(/flash|mini|haiku|fast|low/i);
      }
      const tiers = {};
      if (std?.id || preset.standard?.model) {
        tiers.standard = {
          model: std?.id || preset.standard.model,
          effort: effortOf(std, preset.standard?.effort || 'high'),
          when: preset.standard?.when || '常规现场摸底、排障、脚本与中等修改（默认）',
        };
      }
      if (deep?.id || preset.deep?.model) {
        tiers.deep = {
          model: deep?.id || preset.deep.model,
          effort: effortOf(deep, preset.deep?.effort || 'xhigh'),
          when: preset.deep?.when || '复杂多文件开发、深度架构设计与疑难根因攻关',
        };
      }
      if (fast?.id || preset.fast?.model) {
        tiers.fast = {
          model: fast?.id || preset.fast.model,
          effort: effortOf(fast, preset.fast?.effort || 'low'),
          when: preset.fast?.when || '极速轻量采样、小脚本或简单文件整理',
        };
      }
      if (Object.keys(tiers).length) engineRouting[eng.id] = tiers;
    }
    return {
      roleRouting,
      engineRouting,
      rationale: '已根据当前已接入聊天模型与已启用工作引擎的实时目录完成分档匹配：快读与监督由系统托管最低思考档，主对话与独立 Pi 自动跟随当前工作风格语义映射，工作引擎常规档兼顾速度与质量、深度档专攻复杂工程。',
    };
  }
  async autoRecommend({ apply = true, onlyMissingEngines = false, reason = 'manual' } = {}) {
    if (this.autoRecommendInFlight && reason !== 'manual') return this.autoRecommendInFlight;
    const task = (async () => {
      const catalog = this.catalog();
      await this.syncConfigured(catalog).catch(() => {});
      const configuredConns = catalog.connections.filter(c => this.isConfigured(c));
      const chatInventory = await Promise.all(configuredConns.map(async conn => {
        let models = [];
        try {
          const discovered = await Promise.race([
            this.choices(conn.id, conn.kind === 'api'),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
          ]);
          models = discovered?.models || [];
        } catch {
          models = modelChoices(conn.kind, conn.provider);
        }
        if (!models.some(m => m.id === conn.model)) {
          models = [{ id: conn.model, name: conn.model }, ...models];
        }
        return {
          id: conn.id,
          name: conn.name,
          kind: conn.kind,
          provider: conn.provider,
          active: conn.id === catalog.activeId,
          currentModel: conn.model,
          thinkingLevel: conn.thinkingLevel ?? null,
          vision: this.visionStatusFor(conn, conn.model)?.status || 'unprobed',
          models: models.slice(0, 30).map(m => {
            const mv = this.visionStatusFor(conn, m.id)?.status;
            return {
              id: m.id,
              name: m.name || m.id,
              ...(m.thinkingLevels?.length ? { thinkingLevels: m.thinkingLevels } : {}),
              ...(mv ? { vision: mv } : {}),
            };
          }),
        };
      }));

      const enabledList = this.engines?.available?.({ fresh: reason === 'manual' }) || [];
      const engineInventory = await Promise.all(enabledList.map(async eng => {
        let discovered = { source: 'preset', models: [] };
        try { discovered = await this.engines.discoverModels(eng.id, { fresh: reason === 'manual' }); } catch {}
        return { id: eng.id, name: eng.name, summary: eng.summary, source: discovered.source, models: discovered.models.slice(0, 40) };
      }));

      const fallback = this.heuristicRecommend(chatInventory, engineInventory, catalog);
      let aiResult = null;
      let source = 'heuristic';

      const runnerConn = configuredConns.find(c => c.id === catalog.activeId) || configuredConns[0] || null;
      if (runnerConn && (chatInventory.length || engineInventory.length)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('AI 自动配置超时')), 25_000);
        try {
          const model = connectionModel({ ...runnerConn, thinkingLevel: 'off' });
          const runtime = connectionRuntime(runnerConn, this.credentials, model);
          const resolved = await runtime.models.getAuth(runnerConn.id, { signal: controller.signal });
          if (resolved || runnerConn.allowNoKey) {
            const apiKey = resolved?.auth?.apiKey ?? 'no-key';
            const wireModel = runnerConn.kind === 'grok'
              ? { ...model, headers: { ...model.headers, ...grokProxyHeaders(runnerConn) } }
              : model;
            const promptPayload = {
              chat_connections: chatInventory,
              enabled_work_engines: engineInventory,
            };
            const systemPrompt = [
              '你是 Summon Bot 的模型与工作引擎配置顾问。请根据用户当前**真实已接入的聊天连接**与**真实已启用的工作引擎**及其最新模型目录，为每个角色挑选最合理的模型与思考深度。',
              '硬规则：',
              '1. 只能从输入 JSON 提供的 connection_id 和 model id 中选择，严禁编造不存在的模型或连接。',
              '2. 聊天角色（roleRouting）：',
              '   - fast_read：高频快读路由，优先速度最快/成本最低的模型，thinking_level 交由系统托管最低档（设 null 即可）。',
              '   - task_observer：任务轻观察轨（可选，默认设为 null 以自动跟随 fast_read；仅当有更合适的高性价比轻量模型时可单独指定，思考档同样由系统托管）。',
              '   - conversation：群聊主脑，必须支持图片视觉输入（严禁选择 vision="unsupported" 的纯文本模型），优先平衡对话理解、工具调用与缓存命中率，优先尊重当前 active 连接，thinking_level 设 null 以自动跟随用户「工作风格」语义映射。',
              '   - pi_session：独立轻量 Pi 工作会话（轻量多步小任务、日志/状态/CI 核查、截图验图与资料整理），同样必须支持图片视觉输入（严禁选择 vision="unsupported" 的模型），thinking_level 设 null 以自动按工作风格与会话 tier（fast/standard）语义映射（上限 high，不自动推 max）。',
              '3. 工作引擎分档（engineRouting，按每个已启用引擎的 id 分别配置）：',
              '   - standard（必填，默认档）：用于日常现场摸底、排障、脚本与常规改代码——**绝不要把最慢的 xhigh/max 档设为 standard**，优先选速度与能力兼顾的中高档（例如 AGY 选 gemini-4-hydrogen + effort "high"）。',
              '   - deep（可选）：用于复杂多文件工程、架构设计与疑难根因死磕，选最强思考档（例如 AGY 选 gemini-4-neon + effort "xhigh"，Codex 选 gpt-6.2-astra + effort "xhigh"）。',
              '   - fast（可选）：用于极速轻量采样/简单文件整理，选最快的 flash/mini/haiku/low 档（例如 AGY 选 gemini-3.8-flash + effort "low"）。',
              '   - 每个档位给一句 8–28 字简洁中文 when 说明适用场景。',
              '4. 仅输出一个合法 JSON 对象，不要输出任何额外解释或 markdown 围栏外文本，格式：',
              '{"roleRouting":{"fast_read":{"connection_id":"","model":"","thinking_level":null},"conversation":{"connection_id":"","model":"","thinking_level":null},"pi_session":{"connection_id":"","model":"","thinking_level":null}},"engineRouting":{"<engineId>":{"standard":{"model":"","effort":"","when":""},"deep":{"model":"","effort":"","when":""},"fast":{"model":"","effort":"","when":""}}},"rationale":"1-2句简洁中文说明分配理由"}',
            ].join('\n');
            const stream = runtime.models.streamSimple(wireModel, {
              systemPrompt,
              messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(promptPayload) }], timestamp: Date.now() }],
            }, {
              apiKey,
              maxTokens: 1400,
              signal: controller.signal,
              timeoutMs: 24_000,
              sessionId: `summon-auto-recommend-${runnerConn.id}`,
              maxRetries: 0,
              ...(model.thinkingLevels?.includes('off') ? { reasoning: 'off' } : {}),
              ...(runnerConn.kind === 'codex' ? { transport: 'sse' } : {}),
            });
            let text = '';
            for await (const event of stream) {
              if (event?.type === 'text_delta' && typeof event.delta === 'string') text += event.delta;
              if (event?.type === 'done') break;
            }
            const trimmed = text.trim();
            const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]);
              if (parsed && typeof parsed === 'object') {
                aiResult = parsed;
                source = 'ai';
              }
            }
          }
        } catch {}
        finally { clearTimeout(timer); }
      }

      // Validate & merge AI output with deterministic fallback so nothing invalid ever slips in
      const connMap = new Map(chatInventory.map(c => [c.id, c]));
      const nextRoleRouting = {};
      for (const purpose of modelPurposes) {
        const candidate = aiResult?.roleRouting?.[purpose];
        const fb = fallback.roleRouting[purpose] || null;
        if (candidate && typeof candidate === 'object' && connMap.has(candidate.connection_id) && typeof candidate.model === 'string' && candidate.model.trim()) {
          const connInfo = connMap.get(candidate.connection_id);
          const rawConn = catalog.connections.find(c => c.id === connInfo.id);
          const modelId = candidate.model.trim();
          const modelAllowed = connInfo.models.some(m => m.id === modelId);
          const thinking = INTERNAL_MANAGED_PURPOSES.has(purpose)
            ? resolveModelSemanticThinking(rawConn, modelId, purpose, { workStyle: catalog.workStyle })
            : null;
          if (modelAllowed && rawConn && validThinkingLevel(thinking)) {
            const mv = this.visionStatusFor(rawConn, modelId)?.status;
            if (!VISION_REQUIRED_PURPOSES.has(purpose) || mv !== 'unsupported') {
              try {
                validateModelPurpose(rawConn, modelId, thinking);
                nextRoleRouting[purpose] = { connection_id: rawConn.id, model: modelId, thinking_level: thinking };
                continue;
              } catch {}
            }
          }
        }
        nextRoleRouting[purpose] = fb;
      }

      // Live-verify vision support for recommended conversation / pi_session slots before applying
      if (!onlyMissingEngines) {
        const verifiedSlots = new Map();
        const checkSlotVision = async slot => {
          if (!slot?.connection_id || !slot.model) return false;
          const key = `${slot.connection_id}|${slot.model}`;
          if (verifiedSlots.has(key)) return verifiedSlots.get(key);
          const rawConn = catalog.connections.find(c => c.id === slot.connection_id);
          if (!rawConn) { verifiedSlots.set(key, false); return false; }
          const res = await this.probeVision(rawConn, slot.model, { force: false }).catch(() => ({ status: 'unknown' }));
          const ok = res?.status === 'supported';
          verifiedSlots.set(key, ok);
          return ok;
        };
        for (const purpose of ['conversation', 'pi_session']) {
          const chosen = nextRoleRouting[purpose];
          if (chosen && await checkSlotVision(chosen)) continue;
          // Try existing configured slot first, then other connections' current models
          const existingSlot = catalog.roleRouting?.[purpose];
          if (existingSlot && await checkSlotVision(existingSlot)) {
            nextRoleRouting[purpose] = existingSlot;
            continue;
          }
          let replacement = null;
          for (const rawConn of configuredConns) {
            const cand = { connection_id: rawConn.id, model: rawConn.model, thinking_level: chosen?.thinking_level ?? null };
            if (await checkSlotVision(cand)) {
              replacement = cand;
              break;
            }
          }
          nextRoleRouting[purpose] = replacement;
        }
      }

      const nextEngineRouting = {};
      for (const eng of engineInventory) {
        const aiEng = aiResult?.engineRouting?.[eng.id];
        const fbEng = fallback.engineRouting[eng.id] || {};
        const allowedIds = new Set(eng.models.map(m => m.id));
        const tiers = {};
        for (const tier of engineTiers) {
          const cand = aiEng?.[tier];
          const fb = fbEng[tier] || null;
          if (cand && typeof cand === 'object' && typeof cand.model === 'string' && allowedIds.has(cand.model.trim())) {
            const effort = cand.effort === '' || cand.effort === undefined || cand.effort === null ? null : String(cand.effort).trim().toLowerCase();
            tiers[tier] = {
              model: cand.model.trim(),
              effort: effort && validThinkingLevel(effort) ? effort : (fb?.effort ?? null),
              when: typeof cand.when === 'string' && cand.when.trim() ? cand.when.trim().slice(0, 120) : (fb?.when || ''),
            };
          } else if (fb) {
            tiers[tier] = fb;
          }
        }
        if (Object.keys(tiers).length) nextEngineRouting[eng.id] = tiers;
      }

      const rationale = typeof aiResult?.rationale === 'string' && aiResult.rationale.trim()
        ? aiResult.rationale.trim().slice(0, 600)
        : fallback.rationale;

      if (apply) {
        await this.mutate(cat => {
          if (!onlyMissingEngines) {
            for (const purpose of modelPurposes) {
              if (purpose === 'task_observer') {
                cat.roleRouting.task_observer = nextRoleRouting.task_observer || null;
              } else if (nextRoleRouting[purpose]) {
                cat.roleRouting[purpose] = nextRoleRouting[purpose];
              }
            }
            if (cat.roleRouting.conversation?.connection_id) {
              cat.activeId = cat.roleRouting.conversation.connection_id;
            }
          }
          for (const [engId, tiers] of Object.entries(nextEngineRouting)) {
            if (onlyMissingEngines && cat.engineRouting?.[engId]?.standard) continue;
            cat.engineRouting[engId] = tiers;
          }
          cat.autoConfig = {
            customized: onlyMissingEngines ? Boolean(cat.autoConfig?.customized) : false,
            updatedAt: new Date().toISOString(),
            source,
            rationale,
          };
        });
        if (!this.closing) void this.refreshUsage(false).catch(() => {});
      }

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
    if (!['api', 'codex', 'grok'].includes(input.kind)) throw new Error('请选择 Codex 订阅、Grok 订阅或通用 API');
    const id = input.id || `${input.kind}-${randomUUID()}`;
    if (!/^[A-Za-z0-9_:-]{1,200}$/.test(id)) throw new Error('无效的连接编号');
    if (input.apiKey !== undefined && input.apiKey !== '' && (input.kind !== 'api' || typeof input.apiKey !== 'string' || !input.apiKey.trim() || input.apiKey.length > 16000)) throw new Error('无效的 API Key');
    let autoDiscoveredModel = '';
    if (input.kind === 'api' && !String(input.model || '').trim()) {
      const existing = this.catalog().connections.find(item => item.id === id);
      if (!existing?.model) {
        const provider = String(input.provider || existing?.provider || 'openai-compatible');
        const builtinFirst = modelChoices('api', provider)[0]?.id || '';
        if (builtinFirst) {
          autoDiscoveredModel = builtinFirst;
        } else {
          const rawUrl = String(input.baseUrl || existing?.baseUrl || '').trim().replace(/\/+$/, '');
          const apiProto = input.api || existing?.api || 'openai-completions';
          let key = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
          if (!key && existing) {
            try { key = (await this.credentials.read(existing.id))?.key || ''; } catch {}
          }
          if (rawUrl && (key || input.allowNoKey === true)) {
            try {
              const endpoint = new URL(rawUrl);
              if (['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password) {
                const modelsUrl = rawUrl + (apiProto === 'anthropic-messages' && !rawUrl.endsWith('/v1') ? '/v1/models' : '/models');
                const headers = key
                  ? (apiProto === 'anthropic-messages' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` })
                  : {};
                const res = await this.fetchJson(modelsUrl, headers, AbortSignal.timeout(5000));
                const list = res?.data || res?.models;
                const first = Array.isArray(list) ? list.find(item => typeof item?.id === 'string' || typeof item?.slug === 'string') : null;
                if (first) autoDiscoveredModel = String(first.id || first.slug).trim();
              }
            } catch {}
          }
        }
      }
    }
    const preCatalog = this.catalog();
    const prePrevious = preCatalog.connections.find(item => item.id === id);
    if (prePrevious && prePrevious.kind !== input.kind) throw new Error('请为不同类型建立新的连接');
    const buildEntry = previous => {
      const name = String(input.name || previous?.name || (input.kind === 'api' ? 'API' : input.kind === 'codex' ? 'Codex 订阅' : 'Grok 订阅')).trim().slice(0, 80);
      const entry = { ...previous, id, kind: input.kind, name, model: String(input.model || previous?.model || autoDiscoveredModel || (input.kind === 'codex' ? 'gpt-6.1-terra' : input.kind === 'grok' ? 'grok-4.7' : '')).trim(),
        provider: input.kind === 'codex' ? 'openai-codex' : input.kind === 'grok' ? 'xai' : String(input.provider || previous?.provider || 'openai-compatible'),
        baseUrl: input.kind === 'codex' ? 'https://chatgpt.com/backend-api' : input.kind === 'grok' ? 'https://cli-chat-proxy.grok.com/v1' : String(input.baseUrl || previous?.baseUrl || '').trim().replace(/\/+$/, ''),
        api: input.kind === 'codex' ? 'openai-codex-responses' : input.kind === 'grok' ? 'openai-responses' : input.api || previous?.api || 'openai-completions',
        thinkingLevel: Object.hasOwn(input, 'thinkingLevel') ? input.thinkingLevel : previous?.thinkingLevel ?? null,
        allowNoKey: input.kind === 'api' && (input.allowNoKey ?? previous?.allowNoKey) === true,
        ...(input.kind === 'api' ? { balancePath: String(input.balancePath ?? previous?.balancePath ?? '').trim(), balanceField: String(input.balanceField ?? previous?.balanceField ?? '').trim(), balanceCurrency: String(input.balanceCurrency || previous?.balanceCurrency || 'USD').slice(0, 8) } : {}) };
      if (!validModelId(entry.model)) throw new Error(input.kind === 'api' ? '未能自动拉取模型列表，请展开「更多设置」填写一个默认模型 ID' : '请填写有效的模型 ID');
      if (!validThinkingLevel(entry.thinkingLevel)) throw new Error('无效的思考强度');
      const endpoint = new URL(entry.baseUrl);
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('请填写不含凭据、查询参数的模型 API 地址');
      if (!['openai-completions', 'openai-responses', 'anthropic-messages', 'openai-codex-responses'].includes(entry.api) || input.kind === 'api' && entry.api === 'openai-codex-responses') throw new Error('请选择有效的 API 协议');
      if (entry.balancePath && (!entry.balancePath.startsWith('/') || entry.balancePath.startsWith('//') || new URL(entry.balancePath, entry.baseUrl).origin !== endpoint.origin)) throw new Error('余额查询路径必须位于同一个 API 服务');
      for (const key of ['contextWindow', 'maxTokens']) {
        if (!Object.hasOwn(input, key)) continue;
        if (input[key] === null || input[key] === '') delete entry[key];
        else entry[key] = Number(input[key]);
      }
      validateModelPurpose(entry, entry.model, entry.thinkingLevel);
      return entry;
    };
    const candidate = buildEntry(prePrevious);
    const trimmedKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : null;
    let hasCreds = Boolean(trimmedKey || candidate.allowNoKey);
    if (!hasCreds && prePrevious) {
      try { hasCreds = Boolean(await this.credentials.read(prePrevious.id)); } catch { hasCreds = false; }
    }
    const endpointChanged = !prePrevious
      || prePrevious.baseUrl !== candidate.baseUrl
      || prePrevious.api !== candidate.api
      || Boolean(trimmedKey);
    const modelChanged = !prePrevious || prePrevious.model !== candidate.model;
    const chatModelsBoundToConn = [];
    const seenChatModel = new Set();
    const pushBoundModel = (modelId, roleLabel) => {
      if (!modelId || seenChatModel.has(modelId)) return;
      seenChatModel.add(modelId);
      chatModelsBoundToConn.push({ modelId, roleLabel });
    };
    if (prePrevious) {
      if (preCatalog.activeId === id) pushBoundModel(candidate.model, '默认聊天');
      if (preCatalog.roleRouting?.conversation?.connection_id === id) {
        const routed = preCatalog.roleRouting.conversation.model;
        pushBoundModel(routed === prePrevious.model ? candidate.model : routed, '主聊天');
      }
      if (preCatalog.roleRouting?.pi_session?.connection_id === id) {
        const routed = preCatalog.roleRouting.pi_session.model;
        pushBoundModel(routed === prePrevious.model ? candidate.model : routed, 'Pi 工作会话');
      }
      const bots = this.platform?.manager?.list?.() || [];
      for (const bot of bots) {
        if (!bot || bot.archivedAt || !bot.model || bot.model.mode === 'follow_default') continue;
        for (const purpose of ['conversation', 'pi_session']) {
          const resolved = resolveBotModelSelection(preCatalog, bot.model, purpose);
          if (resolved?.connection_id === id && resolved.id) {
            const effectiveId = resolved.id === prePrevious.model && bot.model.mode === 'follow_connection'
              ? candidate.model
              : resolved.id;
            pushBoundModel(effectiveId, `Bot「${bot.name}」${purpose === 'pi_session' ? 'Pi' : '主对话'}`);
          }
        }
      }
    }
    const isAlreadyChatActive = chatModelsBoundToConn.length > 0;
    const wantsActivate = input.activate === true
      || (!preCatalog.activeId && candidate.kind === 'api' && (Boolean(trimmedKey) || candidate.allowNoKey));

    let allowActivate = wantsActivate;
    let deferredVisionError = null;
    if (isAlreadyChatActive && (endpointChanged || modelChanged) && hasCreds) {
      // Editing a chat-bound connection's endpoint/protocol/key or default model: verify every bound chat/Pi/Bot model before mutating!
      const targetsToCheck = endpointChanged
        ? chatModelsBoundToConn
        : chatModelsBoundToConn.filter(item => item.modelId === candidate.model);
      for (const item of targetsToCheck) {
        await this.ensureVisionForChat(candidate, item.modelId, {
          tempApiKey: trimmedKey,
          force: Boolean(trimmedKey),
          roleLabel: item.roleLabel,
        });
      }
    } else if (wantsActivate && hasCreds) {
      const vision = await this.probeVision(candidate, candidate.model, {
        tempApiKey: trimmedKey,
        force: Boolean(trimmedKey),
      });
      if (vision.status !== 'supported') {
        allowActivate = false;
        const publicVision = { status: vision.status, detail: vision.detail || '', checked_at: vision.checked_at || null };
        deferredVisionError = vision.status === 'unsupported'
          ? { code: 'vision_unsupported_for_chat', message: visionRejectionMessage(candidate.model, vision), vision: publicVision }
          : { code: 'vision_probe_inconclusive', message: `连接已保存，但无法完成模型「${candidate.model}」的视觉能力实测（${vision.detail || '连接失败'}），暂未设为默认聊天模型；请检查网络、代理或 API Key 后重试。`, vision: publicVision };
      }
    }

    await this.mutate(catalog => {
      const previous = catalog.connections.find(item => item.id === id);
      if (previous && previous.kind !== input.kind) throw new Error('请为不同类型建立新的连接');
      const entry = buildEntry(previous);
      if (previous) catalog.connections[catalog.connections.indexOf(previous)] = entry; else catalog.connections.push(entry);
      if (allowActivate) {
        catalog.activeId = id;
      }
    }, trimmedKey ? { id, key: trimmedKey } : null, () => this.clearUsage(id));

    if (deferredVisionError) {
      reject(deferredVisionError.code, deferredVisionError.message, 422, {
        savedId: id,
        connection_id: id,
        model: candidate.model,
        vision: deferredVisionError.vision,
      });
    }
    if (!this.closing && hasCreds && !wantsActivate && !(isAlreadyChatActive && (endpointChanged || modelChanged))) {
      const savedEntry = this.catalog().connections.find(c => c.id === id);
      if (savedEntry) {
        void this.probeVision(savedEntry, savedEntry.model, { force: Boolean(trimmedKey) })
          .then(res => { if (res?.status === 'supported' || res?.status === 'unsupported') this.emit('models.changed', { id }); })
          .catch(() => {});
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
      await this.ensureVisionForChat(entry, entry.model, { roleLabel: '默认聊天' });
    }
    await this.mutate(catalog => {
      if (id !== null) this.requireConnection(catalog, id);
      catalog.activeId = id;
      if (id !== null) {
        const entry = catalog.connections.find(c => c.id === id);
        if (entry) {
          for (const purpose of modelPurposes) {
            const cur = catalog.roleRouting?.[purpose];
            if (!cur || !catalog.autoConfig?.customized || purpose === 'conversation') {
              const resolved = resolveConnectionPurpose(catalog, id, purpose);
              if (resolved) {
                catalog.roleRouting[purpose] = {
                  connection_id: id,
                  model: resolved.id,
                  thinking_level: INTERNAL_MANAGED_PURPOSES.has(purpose) ? resolved.thinking_level : null,
                };
              }
            }
          }
        }
      }
    });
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
        const fallbackConn = catalog.connections.find(c => this.visionStatusFor(c, c.model)?.status === 'supported') || null;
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
      try { pruneVisionCacheForConnection(this.dataRoot, id); } catch {}
    });
    return this.snapshot();
  }
  async localLogins() {
    const sources = await Promise.all(['codex', 'grok'].map(async kind => {
      const name = kind === 'codex' ? 'Codex' : 'Grok', path = kind === 'codex' ? localCodexAuthPath() : localGrokAuthPath();
      try {
        const raw = await readFile(path, 'utf8');
        let value; try { value = JSON.parse(raw); } catch { return { kind, name, available: false, status: 'unreadable', note: `${name} 登录文件无法读取，可以重新授权订阅。` }; }
        if (kind === 'codex') codexCredential(value); else localGrokLogin(value);
        return { kind, name, available: true, status: 'available', note: `找到可导入的 ${name} 登录。` };
      } catch (error) {
        return { kind, name, available: false, status: error.code === 'ENOENT' ? 'missing' : 'unavailable',
          note: error.code === 'ENOENT' ? `未找到可导入的 ${name} 登录。` : `${name} 登录暂不可导入，可以重新授权订阅。` };
      }
    }));
    return { scope: 'host', sources };
  }
  async importLocal(kind, { activate = false } = {}) {
    if (!['codex', 'grok'].includes(kind)) throw new Error('请选择 Codex 或 Grok');
    const name = kind === 'codex' ? 'Codex' : 'Grok', authMode = `${kind}-local`;
    const authFile = kind === 'codex' ? localCodexAuthPath() : localGrokAuthPath();
    let value; try { value = JSON.parse(await readFile(authFile, 'utf8')); } catch { throw new Error(`无法读取本机 ${name} 登录，请在这台机器上登录，或使用订阅授权`); }
    let identity, authScope;
    if (kind === 'codex') { const credential = codexCredential(value); identity = decodeModelToken(value.tokens.id_token || credential.access).email || '本机 Codex 账号'; }
    else { const login = localGrokLogin(value); identity = login.identity; authScope = login.authScope; }
    const beforeCatalog = this.catalog();
    const existing = beforeCatalog.connections.find(entry => entry.authMode === authMode);
    const id = existing?.id || authMode;
    if (!existing) await this.save({ kind, id, name: `本机 ${name} 订阅` });
    await this.mutate(catalog => { const entry = requireEntry(catalog, id);
      entry.authMode = authMode; entry.authFile = authFile; entry.identity = identity;
      if (kind === 'grok') { entry.authScope = authScope; entry.baseUrl = 'https://cli-chat-proxy.grok.com/v1'; }
      this.clearUsage(id); });
    const importedEntry = requireEntry(this.catalog(), id);
    if (activate || !beforeCatalog.activeId) {
      await this.ensureVisionForChat(importedEntry, importedEntry.model, { roleLabel: '默认聊天' });
      await this.mutate(catalog => { catalog.activeId = id; });
    } else if (!this.closing) {
      void this.probeVision(importedEntry, importedEntry.model, { force: false })
        .then(res => { if (res?.status === 'supported' || res?.status === 'unsupported') this.emit('models.changed', { id }); })
        .catch(() => {});
    }
    if (!this.closing) void this.refreshUsage(false).catch(() => {});
    return { ...await this.snapshot(), importedId: id };
  }
  async testConnection(id) {
    const connection = modelConnection({ connectionStore: this.path }, id);
    const started = Date.now();
    const vision = await this.probeVision(connection, connection.model, { force: true, timeoutMs: 18_000 });
    const publicVision = {
      status: vision.status,
      detail: vision.detail || '',
      checked_at: vision.checked_at || new Date().toISOString(),
    };
    if (vision.status === 'supported') {
      this.emit('models.changed', { id });
      return {
        ok: true,
        id,
        name: connection.name,
        model: connection.model,
        latencyMs: vision.latencyMs ?? (Date.now() - started),
        preview: vision.preview || 'OK',
        vision: publicVision,
      };
    }
    if (vision.status === 'unknown') {
      throw Object.assign(new Error(vision.detail || '模型连接检测失败'), { status: 400, code: 'model_test_failed', details: { vision: publicVision } });
    }
    // Vision explicitly unsupported — verify pure-text connectivity so user knows if fast_read/task_observer works
    const model = connectionModel(connection);
    const runtime = connectionRuntime(connection, this.credentials, model);
    const textStarted = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('连接检测超时，请检查网络或代理设置')), 15_000);
    try {
      const resolved = await runtime.models.getAuth(id, { signal: controller.signal });
      if (!resolved && !connection.allowNoKey) throw new Error('尚未完成授权或未填写 API Key');
      const apiKey = resolved?.auth?.apiKey ?? (connection.allowNoKey ? 'no-key' : '');
      const wireModel = connection.kind === 'grok'
        ? { ...model, headers: { ...model.headers, ...grokProxyHeaders(connection) } }
        : model;
      const context = {
        systemPrompt: 'Reply briefly with OK.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.' }], timestamp: Date.now() }],
      };
      const stream = runtime.models.streamSimple(wireModel, context, {
        apiKey,
        maxTokens: 16,
        signal: controller.signal,
        timeoutMs: 14_000,
        sessionId: `summon-test-${connection.id}`,
        maxRetries: 0,
        ...(connection.kind === 'codex' ? { transport: 'sse' } : {}),
      });
      let text = '';
      for await (const event of stream) {
        if (event?.type === 'text_delta' && typeof event.delta === 'string') text += event.delta;
        if (event?.type === 'error') {
          const msg = event.error?.errorMessage || event.error?.message || event.reason || '模型返回错误';
          throw new Error(msg);
        }
        if (event?.type === 'done') {
          if (event.message?.stopReason === 'error' || event.message?.errorMessage) {
            throw new Error(event.message.errorMessage || '模型调用失败');
          }
          break;
        }
      }
      this.emit('models.changed', { id });
      return {
        ok: true,
        id,
        name: connection.name,
        model: model.id,
        latencyMs: Date.now() - textStarted,
        preview: text.trim().slice(0, 40) || 'OK',
        vision: publicVision,
      };
    } catch (error) {
      const message = modelError(error) || error?.message || '模型连接检测失败';
      throw Object.assign(new Error(message), { status: 400, code: 'model_test_failed', details: { vision: publicVision } });
    } finally {
      clearTimeout(timer);
    }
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
        this.emit('models.changed', { id });
        if (!this.closing) void this.refreshUsage(false).catch(() => {});
      }).catch(error => { if (this.logins.get(id) === login) { login.status = controller.signal.aborted ? 'cancelled' : 'failed'; login.error = controller.signal.aborted ? null : modelError(error); delete login.userCode; delete login.verificationUri; } });
    return this.loginStatus(id);
  }
  cancelLogin(id) { const login = this.logins.get(id); if (login) { login.controller.abort(); login.status = 'cancelled'; delete login.userCode; delete login.verificationUri; } }
  async choices(id, discover = false) {
    const connection = modelConnection({ connectionStore: this.path }, id);
    const builtins = modelChoices(connection.kind, connection.provider);
    if (!discover || connection.kind !== 'api') return { models: builtins, source: 'catalog' };
    const runtime = connectionRuntime(connection, this.credentials), resolved = await runtime.models.getAuth(id);
    if (!resolved) throw new Error('请先配置 API Key');
    const path = connection.baseUrl.replace(/\/+$/, '') + (connection.api === 'anthropic-messages' && !connection.baseUrl.endsWith('/v1') ? '/v1/models' : '/models');
    const headers = connection.api === 'anthropic-messages' ? { 'x-api-key': resolved.auth.apiKey, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${resolved.auth.apiKey}` };
    let result;
    try {
      result = await this.fetchJson(path, headers);
    } catch (err) {
      if (builtins.length && ['opencode-go', 'opencode'].includes(connection.provider)) {
        return { models: builtins, source: 'catalog' };
      }
      throw err;
    }
    const entries = result.data || result.models;
    if (!Array.isArray(entries)) {
      if (builtins.length && ['opencode-go', 'opencode'].includes(connection.provider)) {
        return { models: builtins, source: 'catalog' };
      }
      throw new Error('供应商未返回可识别的模型目录，可直接填写模型 ID');
    }
    const hints = new Map(builtins.map(model => [model.id, model.thinkingLevels]));
    const discovered = entries.filter(entry => typeof entry?.id === 'string' || typeof entry?.slug === 'string').map(entry => {
      const id = entry.id || entry.slug;
      const levels = entry.thinkingLevels ?? entry.thinking_levels;
      return { id, name: entry.display_name || entry.name || id,
        thinkingLevels: Array.isArray(levels) ? levels.filter(level => typeof level === 'string' && validThinkingLevel(level)) : hints.get(id) };
    });
    if (builtins.length && ['opencode-go', 'opencode'].includes(connection.provider)) {
      const merged = new Map(builtins.map(m => [m.id, m]));
      for (const item of discovered) {
        if (!merged.has(item.id)) merged.set(item.id, item);
      }
      return { source: 'provider', models: [...merged.values()] };
    }
    return { source: 'provider', models: discovered };
  }
  async fetchJson(url, headers, signal) {
    const timeout = AbortSignal.timeout(8000);
    const response = await fetch(url, { headers: { Accept: 'application/json', ...headers },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' });
    if (!response.ok) throw new Error(`额度或目录查询返回 HTTP ${response.status}`);
    try { return await response.json(); } catch { throw new Error('供应商未返回有效的 JSON'); }
  }
  resolveUsageConnection(id) {
    if (id === 'executor:codex') {
      const connection = { id, kind: 'codex', name: 'Codex', provider: 'openai-codex', api: 'openai-codex-responses',
        baseUrl: 'https://chatgpt.com/backend-api', model: 'gpt-6.1-terra', authMode: 'codex-local', authFile: localCodexAuthPath() };
      return { connection, credentials: new ModelCredentialStore(null, connection) };
    }
    if (id === 'executor:grok') {
      const connection = { id, kind: 'grok', name: 'Grok', provider: 'xai', api: 'openai-responses',
        baseUrl: 'https://cli-chat-proxy.grok.com/v1', model: 'grok-4.7', authMode: 'grok-local', authFile: localGrokAuthPath() };
      return { connection, credentials: new ModelCredentialStore(null, connection) };
    }
    return { connection: modelConnection({ connectionStore: this.path }, id), credentials: this.credentials };
  }
  async accountUsage(id, signal) {
    if (id.startsWith('executor:') && !['executor:codex', 'executor:grok'].includes(id)) {
      const engineId = id.slice('executor:'.length);
      const engine = this.engines?.get?.(engineId);
      if (!engine?.quota_script) return { source: engine?.name || engineId, windows: [], unsupported: true };
      const scriptAbs = this.engines.scriptPath(engineId, engine.quota_script);
      const mod = await import(`${pathToFileURL(scriptAbs).href}?t=${Date.now()}`);
      if (typeof mod.readQuota !== 'function') return { source: engine.name, windows: [], unsupported: true };
      const tiers = this.engineTiers(engineId);
      const model = tiers.standard?.model || Object.values(tiers)[0]?.model || '';
      return await mod.readQuota({ engine, model, signal, dataRoot: this.dataRoot });
    }
    const { connection, credentials } = this.resolveUsageConnection(id);
    const runtime = connectionRuntime(connection, credentials);
    const resolved = await runtime.models.getAuth(id, { signal });
    signal.throwIfAborted();
    if (!resolved) throw new Error('尚未配置或授权');
    const key = resolved.auth.apiKey;
    if (connection.kind === 'codex') {
      const claims = decodeModelToken(key), accountId = claims['https://api.openai.com/auth']?.chatgpt_account_id;
      const identity = claims.email || claims['https://api.openai.com/profile']?.email || connection.identity || null;
      const usage = await this.fetchJson('https://chatgpt.com/backend-api/wham/usage', { Authorization: `Bearer ${key}`, ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}) }, signal);
      const buckets = [{ name: 'Codex', limitId: 'codex', value: usage.rate_limit }, ...(usage.additional_rate_limits || []).map(value => ({ name: value.limit_name || value.metered_feature || '模型', limitId: value.limit_name || value.metered_feature || 'extra', value: value.rate_limit }))];
      const windows = buckets.flatMap(bucket => ['primary_window', 'secondary_window'].flatMap(field => {
        const value = bucket.value?.[field], used = number(value?.used_percent);
        if (!value || used === null) return [];
        return [{ name: `${bucket.name} · ${windowLabel(number(value.limit_window_seconds) / 60)}`, limitId: bucket.limitId, durationMinutes: number(value.limit_window_seconds) === null ? null : number(value.limit_window_seconds) / 60,
          remainingPercent: clamp(100 - used), resetsAt: date(value.reset_at) }];
      }));
      return { source: 'ChatGPT 订阅', plan: usage.plan_type || null, windows, credits: usage.credits?.has_credits ? number(usage.credits.balance) : null,
        unlimited: usage.credits?.unlimited === true, accountId, ...(identity ? { identity } : {}) };
    }
    if (connection.kind === 'grok') {
      const headers = { Authorization: `Bearer ${key}`, ...grokProxyHeaders(connection) };
      const [billing, settings] = await Promise.all([this.fetchJson('https://cli-chat-proxy.grok.com/v1/billing?format=credits', headers, signal),
        this.fetchJson('https://cli-chat-proxy.grok.com/v1/settings', headers, signal).catch(() => null)]);
      const config = billing.config || billing, period = config.currentPeriod;
      const used = number(config.creditUsagePercent), resetsAt = date(period?.end || config.billingPeriodEnd);
      const prepaid = number(config.prepaidBalance?.val ?? config.prepaidBalance);
      const weekly = period?.type === 'USAGE_PERIOD_TYPE_WEEKLY' || period?.periodType === 'USAGE_PERIOD_TYPE_WEEKLY';
      let identity = settings?.email || settings?.user_email || connection.identity || null;
      if (!identity && connection.authMode === 'grok-local' && connection.authFile) {
        try { identity = localGrokLogin(JSON.parse(readFileSync(connection.authFile, 'utf8'))).identity || null; } catch {}
      }
      return { source: 'Grok 订阅', plan: settings?.subscription_tier_display || null,
        windows: used === null ? [] : [{ name: weekly ? '每周共享额度' : '共享额度', durationMinutes: weekly ? 10080 : null, remainingPercent: clamp(100 - used), resetsAt }],
        balance: prepaid === null ? null : amount(prepaid / 100, 'USD'), ...(identity ? { identity } : {}), note: used === null ? '供应商未返回已用比例' : null };
    }
    const headers = { Authorization: `Bearer ${key}` };
    if (isOpenCodeGoConnection(connection, connection.baseUrl)) {
      let result;
      try {
        result = await this.fetchJson('https://opencode.ai/inference/go/v1/usage', headers, signal);
      } catch {
        result = await this.fetchJson('https://opencode.ai/zen/go/v1/usage', headers, signal);
      }
      const root = result?.usage && typeof result.usage === 'object' ? result.usage : result;
      const parseWindow = (raw, name, limitId, durationMinutes) => {
        if (!raw || typeof raw !== 'object') return null;
        const used = number(raw.percent ?? raw.usagePercent);
        if (used === null) return null;
        const resetsAt = raw.resetsAt
          ? date(raw.resetsAt)
          : (number(raw.resetInSec) !== null ? new Date(Date.now() + number(raw.resetInSec) * 1000).toISOString() : null);
        return { name, limitId, durationMinutes, remainingPercent: clamp(100 - used), resetsAt };
      };
      const windows = [
        parseWindow(root?.rolling ?? root?.rolling5h, '每 5 小时', 'primary', 300),
        parseWindow(root?.weekly, '每周', 'primary', 10080),
        parseWindow(root?.monthly, '每月', 'monthly', 43200),
      ].filter(Boolean);
      return { source: 'OpenCode Go 订阅', windows };
    }
    if (connection.provider === 'deepseek' && new URL(connection.baseUrl).hostname === 'api.deepseek.com') {
      const result = await this.fetchJson('https://api.deepseek.com/user/balance', headers, signal);
      return { source: 'DeepSeek 余额', windows: [], balances: (result.balance_infos || []).flatMap(item => { const value = amount(item.total_balance, item.currency); return value ? [value] : []; }) };
    }
    if (connection.provider === 'openrouter' && new URL(connection.baseUrl).hostname === 'openrouter.ai') {
      const result = await this.fetchJson('https://openrouter.ai/api/v1/credits', headers, signal);
      const total = number(result.data?.total_credits), used = number(result.data?.total_usage);
      return { source: 'OpenRouter 余额', windows: [], balance: total !== null && used !== null ? amount(total - used, 'USD') : null };
    }
    if (connection.balancePath && connection.balanceField) {
      const result = await this.fetchJson(new URL(connection.balancePath, connection.baseUrl),
        connection.api === 'anthropic-messages' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : headers, signal);
      const balance = amount(at(result, connection.balanceField), connection.balanceCurrency || 'USD');
      if (!balance) throw new Error('余额接口未返回指定的数值字段');
      return { source: '供应商余额接口', windows: [], balance };
    }
    return { source: 'API', windows: [], unsupported: true, note: '此服务未配置余额查询接口，可在设置中补充' };
  }
  refreshOne(id, force = false) {
    if (this.pendingUsage.has(id)) return this.pendingUsage.get(id).promise;
    const previous = this.usage[id];
    if (!force && Date.now() - Date.parse(previous?.attemptedAt || previous?.checkedAt) < 60000) return Promise.resolve(previous);
    const pending = { controller: new AbortController() };
    pending.promise = this.accountUsage(id, pending.controller.signal).then(value => ({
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
      if (this.isConfigured(entry) && this.supportsQuota(entry)) ids.add(entry.id);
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
