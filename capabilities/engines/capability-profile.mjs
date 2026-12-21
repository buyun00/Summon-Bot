import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { acpBridgeScriptPath } from './service.mjs';
import { probeAcpCapabilities } from './acp-bridge.mjs';
import { isVerifiedNativeToolRecord, supportsSearchSource } from '../services/web-search.mjs';
import { reject } from '../platform/contract.mjs';
import { parseFourQuadrantAnswer, pickCanaryQuad, quadMatches } from '../shared/vision-probe.mjs';
import {
  atomicWriteJson, capabilitiesMemoryPath, capabilityRecord, legacyCapabilityProfilePath,
  readCapabilityMemory, readLegacyProfile,
} from './capability-memory.mjs';
import { codexInputModalities, normalizeDiscoveredTools, scanEngineResources, scanSkillsDirectory } from './capability-catalog.mjs';
import {
  applyNativeToolUpdate, availableSearchSources, connectionProfiles, supportsCachedSearch,
} from './capability-connections.mjs';
import { hostToolEntry, hostToolInventory, hostToolKey, observedShellTools, trimHostTools } from './capability-host-tools.mjs';
import { acpProtocolPatch, probeEnvironment, runVisionProbe } from './capability-probe.mjs';

export { capabilitiesMemoryPath, scanSkillsDirectory };

export class CapabilityProfile {
  constructor(platform) {
    this.platform = platform;
    this.dataRoot = resolve(platform.dataRoot);
    this.filePath = capabilitiesMemoryPath(this.dataRoot);
    this.legacyFilePath = legacyCapabilityProfilePath(this.dataRoot);
    this.cache = null;
    this.connectionGenerations = new Map();
  }

  connectionGeneration(connectionId) {
    if (!connectionId) return 0;
    return this.connectionGenerations.get(connectionId) || 0;
  }

  bumpConnectionGeneration(connectionId) {
    if (!connectionId) return 0;
    const next = (this.connectionGenerations.get(connectionId) || 0) + 1;
    this.connectionGenerations.set(connectionId, next);
    return next;
  }

  invalidateConnection(connectionId, { write = true } = {}) {
    if (connectionId) this.bumpConnectionGeneration(connectionId);
    const current = this.read();
    if (connectionId && current.connections?.[connectionId]) {
      const nextConns = { ...current.connections };
      delete nextConns[connectionId];
      this.cache = { ...current, connections: nextConns };
    }
    return this.refreshConnections({ write });
  }

  migrateLegacyIfNeeded() {
    if (existsSync(this.filePath) || !existsSync(this.legacyFilePath)) return null;
    try {
      const migrated = readLegacyProfile(this.legacyFilePath);
      if (!migrated) return null;
      this.write(migrated);
      try { rmSync(this.legacyFilePath, { force: true }); } catch {}
      return this.cache;
    } catch {
      return null;
    }
  }

  read({ fresh = false } = {}) {
    if (this.cache && !fresh) return this.cache;
    if (!existsSync(this.filePath) && existsSync(this.legacyFilePath)) {
      const migrated = this.migrateLegacyIfNeeded();
      if (migrated) return migrated;
    }
    if (existsSync(this.filePath)) {
      try {
        const record = readCapabilityMemory(this.filePath);
        if (record) {
          this.cache = record;
          return this.cache;
        }
      } catch {}
    }
    this.cache = { version: 2, updated_at: null, signature: '', engines: {}, connections: {}, platform_skills: [], host_tools: {}, discovered_tools: [] };
    return this.cache;
  }

  write(profile) {
    const next = capabilityRecord(profile);
    this.platform.nerves?.suppressSelfWrite?.(this.filePath, 15_000);
    atomicWriteJson(this.filePath, next);
    this.cache = next;
    return next;
  }

  fingerprint() {
    return this.read().signature || '';
  }

  activeStandardModelForEngine(engineId) {
    try {
      const tiers = this.platform.models?.engineTiers?.(engineId);
      return tiers?.standard?.model || Object.values(tiers || {})[0]?.model || '';
    } catch {
      return '';
    }
  }

  resolveEffectiveModalities({ verifiedMods, verifiedModel, activeModel, protocolMods }) {
    const clean = list => [...new Set((Array.isArray(list) ? list : []).map(v => String(v || '').trim().toLowerCase()).filter(Boolean))];
    const verifiedFresh = Array.isArray(verifiedMods) && verifiedMods.length > 0
      && (!verifiedModel || !activeModel || verifiedModel === activeModel);
    if (verifiedFresh) {
      const out = clean(['text', ...verifiedMods]);
      return out.length ? out : ['text'];
    }
    const proto = clean(protocolMods);
    if (proto.length) return clean(['text', ...proto]);
    // Do NOT promote ACP transport_modalities directly to model input_modalities until model vision is verified!
    return ['text'];
  }

  probeEngineSync(engine) {
    const existing = this.read().engines?.[engine.id] || {};
    const { skills, mcpServers } = scanEngineResources(engine);
    const acpCaps = engine.protocol === 'acp' && engine.installed ? (existing.acp_capabilities || null) : null;
    const verifiedCaps = Array.isArray(existing.verified_capabilities) ? existing.verified_capabilities : [];
    const caps = new Set(verifiedCaps);
    if (acpCaps?.mcpCapabilities?.http || acpCaps?.mcpCapabilities?.sse) caps.add('mcp');

    const activeModel = this.activeStandardModelForEngine(engine.id);
    const verifiedMods = Array.isArray(existing.verified_modalities) ? existing.verified_modalities : [];
    const verifiedModel = typeof existing.verified_model === 'string' ? existing.verified_model : '';
    let protocolMods = Array.isArray(existing.protocol_modalities) ? existing.protocol_modalities : [];
    const cachedDisc = this.platform.engines?.cachedModels?.(engine.id);
    if (cachedDisc?.source === 'codex_app_server' && Array.isArray(cachedDisc.models) && cachedDisc.models.length) {
      protocolMods = codexInputModalities(cachedDisc, activeModel) || protocolMods;
    }
    const transportMods = [];
    if (acpCaps?.promptCapabilities?.image || acpCaps?.promptCapabilities?.audio) {
      transportMods.push('text');
      if (acpCaps.promptCapabilities.image) transportMods.push('image');
      if (acpCaps.promptCapabilities.audio) transportMods.push('audio');
    } else if (Array.isArray(existing.transport_modalities) && existing.transport_modalities.length && engine.protocol === 'acp' && engine.installed) {
      transportMods.push(...existing.transport_modalities);
    }
    const modalities = this.resolveEffectiveModalities({
      verifiedMods,
      verifiedModel,
      activeModel,
      protocolMods,
      transportMods,
    });
    const bestFor = typeof existing.verified_best_for === 'string' && existing.verified_best_for.trim()
      ? existing.verified_best_for.trim()
      : '';
    return {
      probed_at: new Date().toISOString(),
      protocol: engine.protocol || 'bridge',
      runtime_shape: engine.runtime_shape || 'session',
      installed: Boolean(engine.installed),
      available: Boolean(engine.available),
      ...(engine.detected_path ? { detected_path: engine.detected_path } : {}),
      capabilities: [...caps],
      input_modalities: modalities,
      ...(verifiedCaps.length ? { verified_capabilities: verifiedCaps } : {}),
      ...(verifiedMods.length ? { verified_modalities: verifiedMods } : {}),
      ...(verifiedModel ? { verified_model: verifiedModel } : {}),
      ...(protocolMods.length ? { protocol_modalities: protocolMods } : {}),
      ...(transportMods.length ? { transport_modalities: [...new Set(transportMods)] } : {}),
      ...(bestFor ? { verified_best_for: bestFor, best_for: bestFor } : {}),
      ...(acpCaps ? { acp_capabilities: acpCaps } : {}),
      skills,
      mcp_servers: mcpServers,
      verified_checks: Array.isArray(existing.verified_checks) ? existing.verified_checks.slice(-12) : [],
    };
  }

  async probeCodexEngineModalities(engine) {
    if (!engine || engine.model_discovery?.kind !== 'codex_app_server' || !engine.detected_path) return null;
    try {
      const discovered = await this.platform.engines.discoverModels(engine.id, { fresh: true });
      if (discovered?.source !== 'codex_app_server' || !Array.isArray(discovered.models) || !discovered.models.length) return null;
      const activeModel = this.activeStandardModelForEngine(engine.id);
      return codexInputModalities(discovered, activeModel);
    } catch {
      return null;
    }
  }

  async probeEngineVisionCanary(engineId, { timeoutMs = 45_000 } = {}) {
    let engine;
    try { engine = this.platform.engines.get(engineId, { fresh: true }); }
    catch { return { status: 'unknown', detail: `未找到工作引擎 ${engineId}` }; }
    if (!engine.installed || !engine.detected_path || !engine.script_ready) {
      return { status: 'unknown', detail: `工作引擎 ${engine.name} 尚未安装或不可用` };
    }
    const bridgeScript = engine.protocol === 'acp'
      ? (engine.script ? this.platform.engines.scriptPath(engine.id, engine.script) : acpBridgeScriptPath)
      : this.platform.engines.scriptPath(engine.id, engine.script);
    const activeModel = this.activeStandardModelForEngine(engine.id);
    const probeDir = join(this.dataRoot, 'capabilities', 'engine-probes');
    mkdirSync(probeDir, { recursive: true });
    const context = { engine, bridgeScript, probeDir, activeModel, timeoutMs };

    const firstPick = pickCanaryQuad('');
    const first = await runVisionProbe(context, firstPick.quad);
    if (!first.ok && !first.text) {
      return { status: 'unknown', model: activeModel, detail: first.error || '工作引擎探测调用失败' };
    }
    const p1 = parseFourQuadrantAnswer(first.text);
    const persistResult = (supported, detail) => {
      const existing = this.read().engines?.[engine.id] || {};
      const existingNonImage = (Array.isArray(existing.verified_modalities) ? existing.verified_modalities : [])
        .filter(m => m && m !== 'image' && m !== 'text');
      const nextMods = supported ? ['text', 'image', ...existingNonImage] : ['text', ...existingNonImage];
      this.recordVerifiedEngineCheck(engine.id, {
        input_modalities: nextMods,
        verified_model: activeModel || undefined,
        check: { capability: 'vision_canary', ok: supported, ...(activeModel ? { model: activeModel } : {}) },
      });
      return { status: supported ? 'supported' : 'unsupported', model: activeModel, input_modalities: nextMods, detail };
    };
    if (quadMatches(p1, firstPick.quad)) {
      return persistResult(true, '端到端视觉四色格实测通过');
    }
    if (p1.refusal) {
      return persistResult(false, '引擎明确表示不支持看图');
    }
    const secondPick = pickCanaryQuad(firstPick.sig);
    const second = await runVisionProbe(context, secondPick.quad);
    if (!second.ok && !second.text) {
      return { status: 'unknown', model: activeModel, detail: second.error || '工作引擎视觉复测失败' };
    }
    const p2 = parseFourQuadrantAnswer(second.text);
    if (quadMatches(p2, secondPick.quad)) {
      return persistResult(true, '端到端视觉四色格复测通过');
    }
    return persistResult(false, '连续两次端到端视觉四色格校验均未识别出图像内容');
  }

  async probeAcpEngineCapabilities(engine) {
    if (!engine || engine.protocol !== 'acp' || !engine.detected_path) return null;
    try {
      const env = probeEnvironment();
      const caps = await probeAcpCapabilities({
        command: engine.detected_path,
        args: engine.args?.length ? engine.args : ['acp'],
        cwd: this.dataRoot,
        env,
        timeoutMs: 8_000,
      });
      return caps;
    } catch {
      return null;
    }
  }

  refreshConnections({ write = true } = {}) {
    const current = this.read();
    let catalog;
    try { catalog = this.platform.models.catalog(); } catch { return current; }
    const nextConns = connectionProfiles(this.platform.models, catalog.connections, current.connections, this.dataRoot);
    const updated = { ...current, connections: nextConns };
    return write ? this.write(updated) : updated;
  }

  probeEngine(engineId, { write = true } = {}) {
    let engine;
    try { engine = this.platform.engines.get(engineId, { fresh: true }); }
    catch { return null; }
    const current = this.read();
    const entry = this.probeEngineSync(engine);
    const updated = {
      ...current,
      engines: { ...current.engines, [engine.id]: entry },
      platform_skills: scanSkillsDirectory(join(this.dataRoot, 'skills'), 'summon'),
    };
    const saved = write ? this.write(updated) : updated;
    // Fire async Codex app-server protocol discovery if applicable
    if (engine.model_discovery?.kind === 'codex_app_server' && engine.detected_path) {
      void this.probeCodexEngineModalities(engine).then(protoMods => {
        if (!protoMods) return;
        this.recordProtocolModalities(engine.id, { protocol_modalities: protoMods });
      }).catch(() => {});
    }
    // Fire async ACP handshake probe if applicable without blocking callers
    if (engine.protocol === 'acp' && engine.detected_path) {
      void this.probeAcpEngineCapabilities(engine).then(acpCaps => {
        if (!acpCaps) return;
        const latest = this.read().engines?.[engine.id] || entry;
        this.recordProtocolModalities(engine.id, acpProtocolPatch(latest, acpCaps));
      }).catch(() => {});
    }
    return saved.engines[engine.id];
  }

  recordProtocolModalities(engineId, patch = {}) {
    if (!engineId) return null;
    const current = this.read();
    const prev = current.engines?.[engineId] || { capabilities: [], input_modalities: ['text'], skills: [], mcp_servers: [], verified_checks: [] };
    const protocolMods = Array.isArray(patch.protocol_modalities) ? [...new Set(patch.protocol_modalities)] : (prev.protocol_modalities || []);
    const transportMods = Array.isArray(patch.transport_modalities) ? [...new Set(patch.transport_modalities)] : (prev.transport_modalities || []);
    const activeModel = this.activeStandardModelForEngine(engineId);
    const effectiveMods = this.resolveEffectiveModalities({
      verifiedMods: prev.verified_modalities,
      verifiedModel: prev.verified_model || '',
      activeModel,
      protocolMods,
      transportMods,
    });
    const nextEntry = {
      ...prev,
      ...(Array.isArray(patch.capabilities) ? { capabilities: [...new Set(patch.capabilities)] } : {}),
      ...(protocolMods.length ? { protocol_modalities: protocolMods } : {}),
      ...(transportMods.length ? { transport_modalities: transportMods } : {}),
      ...(patch.acp_capabilities ? { acp_capabilities: patch.acp_capabilities } : {}),
      input_modalities: effectiveMods,
      probed_at: new Date().toISOString(),
    };
    current.engines[engineId] = nextEntry;
    this.write(current);
    return nextEntry;
  }

  probeAll({ write = true, discoveredTools = null } = {}) {
    const current = this.read();
    const engines = {};
    const list = this.platform.engines?.list?.({ fresh: false }) || [];
    for (const eng of list) {
      engines[eng.id] = this.probeEngineSync(eng);
    }
    const platformSkills = scanSkillsDirectory(join(this.dataRoot, 'skills'), 'summon');
    const withConns = this.refreshConnections({ write: false });
    const next = {
      ...withConns,
      engines,
      platform_skills: platformSkills,
      discovered_tools: Array.isArray(discoveredTools) ? discoveredTools : (current.discovered_tools || []),
    };
    const saved = write ? this.write(next) : next;
    if (write) {
      for (const eng of list) {
        if (eng.model_discovery?.kind === 'codex_app_server' && eng.detected_path && eng.available) {
          void this.probeCodexEngineModalities(eng).then(protoMods => {
            if (protoMods) this.recordProtocolModalities(eng.id, { protocol_modalities: protoMods });
          }).catch(() => {});
        }
      }
    }
    return saved;
  }

  setDiscoveredTools(tools = []) {
    const current = this.read();
    const clean = normalizeDiscoveredTools(tools);
    return this.write({ ...current, discovered_tools: clean });
  }

  discoveredTools() {
    return this.read().discovered_tools || [];
  }

  markConnectionNativeTool(connectionId, toolName, patch = {}) {
    if (!connectionId || !['web_search', 'x_search'].includes(toolName)) return null;
    const current = this.refreshConnections({ write: false });
    let conn = null;
    try {
      const catalog = this.platform.models?.catalog?.();
      conn = catalog?.connections?.find(c => c.id === connectionId) || null;
    } catch {}
    if (!conn || !this.platform.models?.isConfigured?.(conn)) return null;
    const entry = current.connections?.[connectionId] || {
      kind: conn.kind || 'api',
      provider: conn.provider || conn.kind || 'unknown',
      api: conn.api || '',
      base_url: conn.baseUrl || '',
      model: conn.model || '',
      model_tools: {},
      native_tools: {},
      input_modalities: ['text'],
      configured: true,
    };
    const updatedEntry = applyNativeToolUpdate(entry, toolName, patch, conn);
    current.connections[connectionId] = updatedEntry;
    this.write(current);
    return updatedEntry;
  }

  recordConnectionMetadataCapabilities(connectionId, discoveredModels = []) {
    if (!connectionId || !Array.isArray(discoveredModels) || !discoveredModels.length) return null;
    let conn = null;
    try {
      const catalog = this.platform.models?.catalog?.();
      conn = catalog?.connections?.find(c => c.id === connectionId) || null;
    } catch {}
    if (!conn || !this.platform.models?.isConfigured?.(conn)) return null;
    const current = this.refreshConnections({ write: false });
    let entry = current.connections?.[connectionId];
    if (!entry) return null;
    let changed = false;
    for (const item of discoveredModels) {
      if (!item?.id || !item.serverTools || typeof item.serverTools !== 'object') continue;
      for (const toolName of ['web_search', 'x_search']) {
        const supported = item.serverTools[toolName];
        if (typeof supported !== 'boolean') continue;
        const existing = entry.model_tools?.[item.id]?.[toolName];
        // Never downgrade live verified tool_execution evidence with static metadata.
        if (existing?.evidence === 'tool_execution' && existing.status === 'supported' && supported) continue;
        entry = applyNativeToolUpdate(entry, toolName, {
          model: item.id,
          status: supported ? 'supported' : 'unsupported',
          evidence: 'provider_metadata',
        }, conn);
        changed = true;
      }
    }
    if (!changed) return entry;
    current.connections[connectionId] = entry;
    this.write(current);
    return entry;
  }

  recordVerifiedEngineCheck(engineId, patch = {}) {
    if (!engineId) return null;
    const current = this.read();
    const prev = current.engines?.[engineId] || { capabilities: [], input_modalities: ['text'], skills: [], mcp_servers: [], verified_checks: [] };
    const verifiedChecks = Array.isArray(prev.verified_checks) ? [...prev.verified_checks] : [];
    if (patch.check && typeof patch.check === 'object' && patch.check.capability) {
      verifiedChecks.push({
        capability: String(patch.check.capability).slice(0, 64),
        ok: Boolean(patch.check.ok),
        ...(patch.check.model ? { model: String(patch.check.model).slice(0, 120) } : {}),
        at: new Date().toISOString(),
      });
    }
    const cleanCaps = Array.isArray(patch.capabilities)
      ? [...new Set(patch.capabilities.map(v => String(v || '').trim()).filter(Boolean))]
      : null;
    const cleanMods = Array.isArray(patch.input_modalities)
      ? [...new Set(patch.input_modalities.map(v => String(v || '').trim()).filter(Boolean))]
      : null;
    const cleanBestFor = typeof patch.best_for === 'string' ? patch.best_for.trim().slice(0, 200) : null;
    const verifiedModel = typeof patch.verified_model === 'string' && patch.verified_model.trim()
      ? patch.verified_model.trim().slice(0, 120)
      : (cleanMods !== null ? this.activeStandardModelForEngine(engineId) : prev.verified_model || '');
    const nextEntry = {
      ...prev,
      ...(cleanCaps !== null ? { capabilities: cleanCaps, verified_capabilities: cleanCaps } : {}),
      ...(cleanMods !== null ? { input_modalities: cleanMods.length ? cleanMods : ['text'], verified_modalities: cleanMods } : {}),
      ...(verifiedModel ? { verified_model: verifiedModel } : {}),
      ...(cleanBestFor !== null ? { best_for: cleanBestFor, verified_best_for: cleanBestFor } : {}),
      ...(Array.isArray(patch.mcp_servers) ? { mcp_servers: [...new Set(patch.mcp_servers.map(String))] } : {}),
      ...(patch.acp_capabilities ? { acp_capabilities: patch.acp_capabilities } : {}),
      verified_checks: verifiedChecks.slice(-12),
      probed_at: new Date().toISOString(),
    };
    current.engines[engineId] = nextEntry;
    this.write(current);
    return nextEntry;
  }

  engineSummary(engineId) {
    let profile = this.read();
    if (!profile.engines?.[engineId]) {
      this.probeEngine(engineId, { write: true });
      profile = this.read();
    }
    const item = profile.engines?.[engineId];
    if (!item) return null;
    return {
      capabilities: (item.capabilities || []).slice(0, 8),
      input_modalities: (item.input_modalities || ['text']).slice(0, 6),
      ...(Array.isArray(item.transport_modalities) && item.transport_modalities.length ? { transport_modalities: item.transport_modalities.slice(0, 6) } : {}),
      best_for: item.best_for || '',
      skills: (item.skills || []).slice(0, 6).map(s => s.name),
      mcp_servers: (item.mcp_servers || []).slice(0, 8),
    };
  }

  recordHostTool({ name, path = '', version = '', status = 'available', note = '', source = 'bot_recorded' } = {}) {
    const strict = source !== 'auto_exec';
    const key = hostToolKey(name, strict);
    if (!key) return null;
    const current = this.read();
    const registeredEngineIds = new Set([
      ...Object.keys(current.engines || {}).map(k => k.toLowerCase()),
      ...((this.platform?.engines?.list?.({ fresh: false }) || []).map(e => String(e.id || '').toLowerCase())),
    ]);
    if (registeredEngineIds.has(key)) {
      if (strict) {
        reject('invalid_arguments', `「${key}」已是已注册的工作引擎，请使用 engine_id 更新引擎能力档案，不要重复记入 host_tools`);
      }
      return null;
    }
    const tools = { ...(current.host_tools || {}) };
    if (status === 'remove') {
      if (!tools[key]) return { name: key, status: 'removed', unchanged: true };
      delete tools[key];
      this.write({ ...current, host_tools: tools });
      return { name: key, status: 'removed' };
    }
    const prev = tools[key] || null;
    const nextEntry = hostToolEntry({ name, key, path, version, status, note, source }, prev);
    if (!nextEntry || nextEntry === prev) return nextEntry;
    tools[key] = nextEntry;
    trimHostTools(tools);
    this.write({ ...current, host_tools: tools });
    return nextEntry;
  }

  observeShellCommand(shellText) {
    if (typeof shellText !== 'string' || !shellText.trim()) return [];
    const profile = this.read();
    const engineIds = new Set(Object.keys(profile.engines || {}).map(k => k.toLowerCase()));
    const recorded = [];
    for (const tool of observedShellTools(shellText, this.dataRoot, engineIds)) {
      const entry = this.recordHostTool({ ...tool, status: 'available', source: 'auto_exec' });
      if (entry) recorded.push(entry);
    }
    return recorded;
  }

  knownHostTools() {
    const current = this.read();
    const { out, pruned } = hostToolInventory(current.host_tools || {});
    if (pruned) {
      try { this.write({ ...current, host_tools: pruned }); } catch {}
    }
    return out;
  }

  connectionSupportsSearch(conn, source = 'web', modelId = null) {
    if (!conn) return false;
    const profile = this.refreshConnections({ write: false });
    const toolKey = source === 'x' ? 'x_search' : 'web_search';
    const effModel = modelId || conn.model || '';
    const entry = profile?.connections?.[conn.id];
    const cached = (effModel && entry?.model_tools?.[effModel]?.[toolKey]) || entry?.native_tools?.[toolKey];
    const verifiedSupported = isVerifiedNativeToolRecord(cached);
    if (!supportsSearchSource(conn, source, modelId, { verifiedSupported })) return false;
    return supportsCachedSearch(profile, conn, source, modelId);
  }

  hostSearchCapabilities() {
    return availableSearchSources(this.refreshConnections({ write: false }));
  }

  hostCapabilities() {
    const search = this.hostSearchCapabilities();
    const knownTools = this.knownHostTools();
    return {
      ...search,
      ...(Object.keys(knownTools).length ? { known_tools: knownTools } : {}),
    };
  }

  compactCapabilityMap(platform = this.platform) {
    let profile = this.read();
    if (!profile.updated_at) profile = this.probeAll({ write: true });
    const enabledEngines = platform.workEngines?.() || [];
    const engines = enabledEngines.map(eng => {
      const p = profile.engines?.[eng.id] || this.probeEngineSync(eng);
      return {
        id: eng.id,
        runtime_shape: eng.runtime_shape || 'session',
        ...(p.capabilities?.length ? { capabilities: p.capabilities.slice(0, 6) } : {}),
        modalities: (p.input_modalities || ['text']).slice(0, 5),
        ...(p.best_for ? { best_for: p.best_for.slice(0, 90) } : {}),
        ...(p.skills?.length ? { skills: p.skills.slice(0, 5).map(s => s.name) } : {}),
        ...(p.mcp_servers?.length ? { mcp_servers: p.mcp_servers.slice(0, 5) } : {}),
      };
    });
    return {
      host_search: this.hostSearchCapabilities(),
      engines,
      ...(profile.discovered_tools?.length ? { discovered_tools: profile.discovered_tools.slice(0, 8).map(t => ({ id: t.id, name: t.name, runtime_shape: 'discovered' })) } : {}),
    };
  }
}
