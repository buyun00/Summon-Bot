import { readHostExperience, writeHostExperience } from '../bot-management/folders.mjs';
import { discoverLocalTools } from './local-history-scanner.mjs';
import { reject } from './contract.mjs';

function mutateHostExperience(dataRoot, { text = '', section = '', replaces = '', remove = false } = {}) {
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim().replace(/^(?:[-*•]\s*)+/, '').trim().slice(0, 240);
  const cleanReplaces = String(replaces || '').replace(/\s+/g, ' ').trim();
  const snap = readHostExperience(dataRoot);
  const sections = new Map([
    ['用户取向与资源原则', []],
    ['工具实操与避坑经验', []],
  ]);
  let activeSec = '工具实操与避坑经验';
  for (const rawLine of snap.content.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('##')) {
      const title = line.replace(/^#+\s*/, '').trim();
      activeSec = /取向|偏好|套餐|额度|资源|pref/i.test(title) ? '用户取向与资源原则' : '工具实操与避坑经验';
      continue;
    }
    if (line.startsWith('#')) continue;
    const normalized = line.replace(/^(?:[-*•]\s*)+/, '').trim();
    if (!normalized) continue;
    const entryLine = `- ${normalized}`;
    const list = sections.get(activeSec);
    if (!list.some(l => l.toLowerCase() === entryLine.toLowerCase())) list.push(entryLine);
  }

  if (remove) {
    const needle = (cleanReplaces || cleanText).toLowerCase();
    if (!needle) reject('invalid_arguments', '删除本机活经验时请提供 replaces 或 experience_text 关键字');
    let removed = 0;
    for (const [k, list] of sections.entries()) {
      const kept = list.filter(l => !l.toLowerCase().includes(needle));
      removed += list.length - kept.length;
      sections.set(k, kept);
    }
    const out = [];
    for (const [title, list] of sections.entries()) {
      if (list.length) out.push(`## ${title}`, ...list, '');
    }
    const saved = writeHostExperience(dataRoot, out.join('\n').trim());
    return { removed, ...saved };
  }

  if (!cleanText) reject('invalid_arguments', '请提供 experience_text 内容');
  const targetSec = /取向|偏好|套餐|额度|资源|pref/i.test(String(section || ''))
    ? '用户取向与资源原则'
    : '工具实操与避坑经验';
  const list = sections.get(targetSec);
  const entry = `- ${cleanText}`;
  let replaced = false;
  if (cleanReplaces && cleanReplaces.length >= 2) {
    const needle = cleanReplaces.toLowerCase();
    for (const [secKey, secList] of sections.entries()) {
      const idx = secList.findIndex(l => l.toLowerCase().includes(needle));
      if (idx >= 0) {
        if (secKey === targetSec) secList[idx] = entry;
        else {
          secList.splice(idx, 1);
          list.push(entry);
        }
        replaced = true;
        break;
      }
    }
  }
  if (!replaced && !list.some(l => l.toLowerCase().includes(cleanText.toLowerCase()))) {
    list.push(entry);
  }
  const renderSections = () => {
    const out = [];
    for (const [title, items] of sections.entries()) {
      if (items.length) out.push(`## ${title}`, ...items, '');
    }
    return out.join('\n').trim();
  };
  for (const [, items] of sections.entries()) {
    if (items.length > 16) items.splice(0, items.length - 16);
  }
  // Trim whole oldest bullets (never slice mid-sentence!) until within 3200 chars
  while (renderSections().length > 3200) {
    const longest = [...sections.values()].sort((a, b) => b.length - a.length)[0];
    if (!longest || longest.length <= 1) break;
    longest.shift();
  }
  return writeHostExperience(dataRoot, renderSections());
}

export async function compactModelsSettingsSnapshot(models) {
  const snap = await models.snapshot();
  return {
    active_id: snap.activeId ?? null,
    chat: snap.chat,
    tanks: snap.tanks || [],
    connections: (snap.connections || []).map(conn => ({
      id: conn.id,
      kind: conn.kind,
      name: conn.name,
      provider: conn.provider,
      api: conn.api,
      base_url: conn.baseUrl,
      model: conn.model,
      thinking_level: conn.thinkingLevel ?? null,
      allow_no_key: Boolean(conn.allowNoKey),
      configured: Boolean(conn.configured),
      active: Boolean(conn.active),
      auth_mode: conn.authMode || null,
      identity: conn.identity || null,
      context_window: conn.contextWindow ?? null,
      max_tokens: conn.maxTokens ?? null,
      balance_path: conn.balancePath || '',
      balance_field: conn.balanceField || '',
      balance_currency: conn.balanceCurrency || '',
      usage: conn.usage ?? null,
      vision: conn.vision ?? null,
      available_models: (conn.availableModels || []).slice(0, 40),
    })),
    ...(snap.chatVisionWarning ? { chat_vision_warning: snap.chatVisionWarning } : {}),
    local_subscriptions: snap.localSubscriptions?.sources || [],
    role_routing: snap.roleRouting,
    engine_routing: snap.engineRouting,
    enabled_engines: (snap.enabledEngines || []).map(eng => ({
      id: eng.id,
      name: eng.name,
      runtime_shape: eng.runtime_shape || 'session',
      installed: Boolean(eng.installed),
      available: Boolean(eng.available),
      ...(eng.stamina ? { stamina: eng.stamina.text } : {}),
      tiers: eng.tiers,
      model_source: eng.modelSource,
      models: (eng.models || []).slice(0, 40),
    })),
    auto_config: snap.autoConfig,
    presets: (snap.presets || []).map(({ id, name, baseUrl, api }) => ({ id, name, base_url: baseUrl, api })),
  };
}

export async function compactEnginesSnapshot(platform, { fresh = false } = {}) {
  const catalog = platform.models.catalog();
  const list = platform.engines.list({ fresh });
  return Promise.all(list.map(async item => {
    const tiers = platform.models.engineTiersFor(catalog, item.id);
    const cooldown = platform.exec?.engineCooldown?.(item.id) || null;
    const stamina = platform.models.engineStaminaSummary?.(item, catalog) || null;
    let discovered = { source: 'preset', models: [] };
    if (item.available || item.installed) {
      try { discovered = await platform.engines.discoverModels(item.id, { fresh: false }); } catch {}
    }
    return {
      id: item.id,
      name: item.name,
      short_label: item.short_label || item.name,
      runtime_shape: item.runtime_shape || 'session',
      summary: item.summary,
      protocol: item.protocol,
      command: item.command,
      args: item.args,
      custom: Boolean(item.custom),
      installed: item.installed,
      detected_path: item.detected_path,
      enabled: item.enabled,
      enabled_override: item.enabled_override,
      available: item.available,
      env_slots: item.env_slots,
      ...(item.runtime_error ? { runtime_error: item.runtime_error } : {}),
      ...(cooldown ? { cooldown } : {}),
      ...(stamina ? { stamina } : {}),
      tiers,
      model_source: discovered.source,
      models: (discovered.models || []).slice(0, 40),
    };
  }));
}

export const modelEngineSettingActions = new Map(Object.entries({
  async import_local_subscription(platform, args) {
    if (!['codex', 'grok'].includes(args.kind)) {
      reject('invalid_arguments', '导入本机订阅时 kind 必须是 "codex" 或 "grok"');
    }
    const result = await platform.models.importLocal(args.kind, { activate: args.activate === true });
    platform.initializeDefaults();
    platform.nerves?.onConnectionChanged?.(result?.importedId, { reason: 'import_local' });
    platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: result?.importedId || null });
    const imported = result.connections?.find(c => c.id === result.importedId) || null;
    return {
      imported_id: result.importedId,
      active_id: result.activeId ?? null,
      connection: imported ? {
        id: imported.id, kind: imported.kind, name: imported.name, model: imported.model,
        identity: imported.identity || null, configured: Boolean(imported.configured), active: Boolean(imported.active),
      } : null,
    };
  },

  async save_model_connection(platform, args) {
    const catalog = platform.models.catalog();
    const existing = args.connection_id ? catalog.connections.find(c => c.id === args.connection_id) : null;
    const kind = args.kind || existing?.kind;
    if (!['api', 'codex', 'grok'].includes(kind)) {
      reject('invalid_arguments', '请提供 kind ("codex" | "grok" | "api")，或提供已存在的 connection_id');
    }
    const payload = {
      ...(args.connection_id ? { id: args.connection_id } : {}),
      kind,
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.provider !== undefined ? { provider: args.provider } : {}),
      ...(args.api !== undefined ? { api: args.api } : {}),
      ...(args.base_url !== undefined ? { baseUrl: args.base_url } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.thinking_level !== undefined ? { thinkingLevel: args.thinking_level } : {}),
      ...(args.allow_no_key !== undefined ? { allowNoKey: args.allow_no_key } : {}),
      ...(args.context_window !== undefined ? { contextWindow: args.context_window } : {}),
      ...(args.max_tokens !== undefined ? { maxTokens: args.max_tokens } : {}),
      ...(args.balance_path !== undefined ? { balancePath: args.balance_path } : {}),
      ...(args.balance_field !== undefined ? { balanceField: args.balance_field } : {}),
      ...(args.balance_currency !== undefined ? { balanceCurrency: args.balance_currency } : {}),
      ...(args.activate !== undefined ? { activate: args.activate } : {}),
    };
    const result = await platform.models.save(payload);
    if (args.activate === true) platform.initializeDefaults();
    platform.nerves?.onConnectionChanged?.(result?.savedId || args.connection_id, { reason: 'saved' });
    platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: result?.savedId || args.connection_id || null });
    const saved = result.connections?.find(c => c.id === result.savedId) || null;
    const needsApiKey = Boolean(saved && saved.kind === 'api' && !saved.configured && !saved.allowNoKey);
    const needsOauth = Boolean(saved && saved.kind !== 'api' && !saved.configured);
    return {
      saved_id: result.savedId,
      active_id: result.activeId ?? null,
      connection: saved ? {
        id: saved.id, kind: saved.kind, name: saved.name, provider: saved.provider,
        api: saved.api, base_url: saved.baseUrl, model: saved.model,
        thinking_level: saved.thinkingLevel ?? null, allow_no_key: Boolean(saved.allowNoKey),
        configured: Boolean(saved.configured), active: Boolean(saved.active),
        vision: saved.vision ?? null,
      } : null,
      ...(needsApiKey ? {
        needs_api_key: true,
        next_step: '此连接尚未配置 API Key。请通过 send.prompt(kind:"secret", secret_target:{kind:"model_api_key", connection_id:"' + result.savedId + '", name:"' + (saved?.name || '') + '", activate:' + Boolean(args.activate) + '}) 弹出隐私输入窗让用户安全填写 API Key。',
      } : {}),
      ...(needsOauth ? {
        needs_oauth: true,
        next_step: '此订阅连接尚未授权。可调用 manage_settings({ action: "start_model_oauth", connection_id: "' + result.savedId + '" }) 获取授权链接与设备码，或改用 import_local_subscription 导入本机已有订阅。',
      } : {}),
    };
  },

  async set_active_model(platform, args) {
    const id = args.connection_id === undefined ? null : args.connection_id;
    const result = await platform.models.select(id);
    platform.initializeDefaults();
    platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: id || null });
    return { active_id: result.activeId ?? null, chat: result.chat, role_routing: result.roleRouting };
  },

  async remove_model_connection(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供要删除的 connection_id');
    const result = await platform.models.remove(args.connection_id);
    await platform.revokeSessions({ kind: 'model', id: args.connection_id });
    return { removed_id: args.connection_id, active_id: result.activeId ?? null, remaining_count: result.connections?.length ?? 0 };
  },

  test_model_connection(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供要测试的 connection_id');
    return platform.models.testConnection(args.connection_id);
  },

  async discover_model_choices(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供 connection_id');
    const result = await platform.models.choices(args.connection_id, args.discover !== false);
    return { connection_id: args.connection_id, source: result.source, models: (result.models || []).slice(0, 60) };
  },

  async start_model_oauth(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供 connection_id');
    platform.models.startLogin(args.connection_id);
    const deadline = Date.now() + 3000;
    let status = platform.models.loginStatus(args.connection_id);
    while (status.status === 'starting' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
      status = platform.models.loginStatus(args.connection_id);
    }
    return { login: status };
  },

  check_model_oauth(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供 connection_id');
    return { login: platform.models.loginStatus(args.connection_id) };
  },

  cancel_model_oauth(platform, args) {
    if (!args.connection_id) reject('invalid_arguments', '请提供 connection_id');
    platform.models.cancelLogin(args.connection_id);
    return { login: platform.models.loginStatus(args.connection_id) };
  },

  refresh_usage(platform, args) {
    return platform.models.refreshUsage(args.force !== false);
  },

  async set_model_routing(platform, args) {
    if (args.role_routing === undefined && args.engine_routing === undefined) {
      reject('invalid_arguments', '请至少提供 role_routing 或 engine_routing 之一');
    }
    const result = await platform.models.saveRouting({
      ...(args.role_routing !== undefined ? { roleRouting: args.role_routing } : {}),
      ...(args.engine_routing !== undefined ? { engineRouting: args.engine_routing } : {}),
      merge: args.merge !== false,
    });
    platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: null });
    return {
      active_id: result.activeId ?? null,
      role_routing: result.roleRouting,
      engine_routing: result.engineRouting,
    };
  },

  async auto_recommend_models(platform, args) {
    const result = await platform.models.autoRecommend({ apply: args.apply !== false, reason: 'manual' });
    platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: null });
    return {
      recommendation: result.autoRecommendation,
      active_id: result.activeId ?? null,
      role_routing: result.roleRouting,
      engine_routing: result.engineRouting,
    };
  },

  async set_engine_enabled(platform, args) {
    if (!args.engine_id) reject('invalid_arguments', '请提供工作引擎 engine_id');
    const updated = platform.engines.setEnabled(args.engine_id, args.enabled === undefined ? true : args.enabled);
    platform.emit('engine');
    platform.emit('models.changed');
    platform.nerves?.onEngineChanged?.(args.engine_id, { reason: updated.enabled ? 'enabled' : 'disabled', enabled: Boolean(updated.enabled) });
    if (updated?.available) platform.models.ensureEngineRouting(args.engine_id);
    if (!platform.models.closing) void platform.models.refreshUsage(false).catch(() => {});
    return {
      engine: { ...updated, cooldown: platform.exec?.engineCooldown?.(updated.id) || null },
    };
  },

  save_acp_engine(platform, args) {
    const saved = platform.engines.saveAcpEngine({
      id: args.engine_id || undefined,
      name: args.name,
      command: args.command,
      args: args.args,
      summary: args.summary,
      env_slots: args.env_slots,
      model_provider: args.provider,
    });
    platform.emit('engine');
    platform.emit('models.changed');
    platform.nerves?.onEngineChanged?.(saved.id, { reason: 'acp_saved', enabled: Boolean(saved.enabled) });
    if (saved?.available) platform.models.ensureEngineRouting(saved.id);
    return {
      engine: { ...saved, cooldown: platform.exec?.engineCooldown?.(saved.id) || null },
    };
  },

  async remove_engine(platform, args) {
    if (!args.engine_id) reject('invalid_arguments', '请提供要移除的工作引擎 engine_id');
    const result = platform.engines.removeEngine(args.engine_id);
    platform.emit('engine');
    platform.emit('models.changed');
    return result;
  },

  discover_engine_models(platform, args) {
    if (!args.engine_id) reject('invalid_arguments', '请提供工作引擎 engine_id');
    return platform.engines.discoverModels(args.engine_id, { fresh: args.fresh !== false });
  },

  check_work_engine(platform, args, context) {
    if (!args.engine_id) reject('invalid_arguments', '请提供工作引擎 engine_id');
    const roomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
    return { ...platform.checkWorkEngine(args.engine_id, { roomId, wake: args.wake === true }) };
  },

  async probe_capabilities(platform, args) {
    if (args.engine_id) {
      const profile = platform.capabilityProfile.probeEngine(args.engine_id, { write: true });
      if (args.verify_vision === true) {
        const vision_probe = await platform.capabilityProfile.probeEngineVisionCanary(args.engine_id);
        const updated = platform.capabilityProfile.read().engines?.[args.engine_id] || profile;
        return { engine_id: args.engine_id, profile: updated, vision_probe };
      }
      return { engine_id: args.engine_id, profile };
    }
    const discoveredTools = discoverLocalTools({ registeredEngines: platform.engines.list({ fresh: true }) });
    const profile = platform.capabilityProfile.probeAll({ write: true, discoveredTools });
    platform.nerves?.setupDeclarationWatchers?.();
    platform.rebuildKnowledgeIndex();
    return { profile };
  },

  record_capability_memory(platform, args) {
    const out = {};
    let didWork = false;

    if (args.discover === true) {
      const discoveredTools = discoverLocalTools({ registeredEngines: platform.engines.list({ fresh: true }) });
      const profile = platform.capabilityProfile.probeAll({ write: true, discoveredTools });
      platform.nerves?.setupDeclarationWatchers?.();
      out.discovered_tools = profile.discovered_tools || [];
      didWork = true;
    }

    if (args.experience_text !== undefined || args.remove === true) {
      out.host_experience = mutateHostExperience(platform.dataRoot, {
        text: args.experience_text || '',
        section: args.experience_section || '',
        replaces: args.replaces || '',
        remove: args.remove === true,
      });
      platform.emit('host_experience');
      didWork = true;
    }

    const toolName = args.tool_name || args.name || args.command;
    if (toolName && typeof toolName === 'string' && toolName.trim()) {
      const savedTool = platform.capabilityProfile.recordHostTool({
        name: toolName,
        path: args.tool_path || args.path || '',
        version: args.tool_version || '',
        status: args.tool_status || 'available',
        note: args.tool_note || args.summary || '',
        source: 'bot_recorded',
      });
      if (!savedTool) {
        reject('invalid_arguments', '无效的本机工具记录参数（路径不存在或工具名不合法）');
      }
      out.tool = savedTool;
      out.known_tools = platform.capabilityProfile.knownHostTools();
      didWork = true;
    }

    if (args.engine_id) {
      platform.nerves?.suppressSelfWrite?.(`engine:${args.engine_id}`, 30_000);
      out.engine_profile = platform.capabilityProfile.recordVerifiedEngineCheck(args.engine_id, {
        ...(Array.isArray(args.capabilities) ? { capabilities: args.capabilities } : {}),
        ...(Array.isArray(args.input_modalities) ? { input_modalities: args.input_modalities } : {}),
        ...(typeof args.best_for === 'string' ? { best_for: args.best_for } : {}),
        ...(Array.isArray(args.mcp_servers) ? { mcp_servers: args.mcp_servers } : {}),
        check: { capability: 'verified_check', ok: true },
      });
      platform.emit('engine');
      didWork = true;
    }

    if (!didWork) {
      reject('invalid_arguments', '请至少提供 experience_text、tool_name、engine_id 或 discover:true 之一');
    }
    platform.rebuildKnowledgeIndex();
    return out;
  },
}));
