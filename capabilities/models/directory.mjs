import { readFile } from 'node:fs/promises';
import { modelChoices, modelConnection, connectionRuntime, modelPurposes, resolveBotModelSelection,
  localCodexAuthPath, localGrokAuthPath, localGrokLogin, codexCredential, decodeModelToken } from '../../bot/src/agent/connections.mjs';
import { validThinkingLevel } from './routing.mjs';

export async function fetchJson(url, headers, signal) {
  const timeout = AbortSignal.timeout(8000);
  const response = await fetch(url, { headers: { Accept: 'application/json', ...headers },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' });
  if (!response.ok) throw new Error(`额度或目录查询返回 HTTP ${response.status}`);
  try { return await response.json(); } catch { throw new Error('供应商未返回有效的 JSON'); }
}

export async function connectionChoices(pathToCatalog, credentials, id, discover) {
  const connection = modelConnection({ connectionStore: pathToCatalog }, id);
  const builtins = modelChoices(connection.kind, connection.provider);
  if (!discover || connection.kind !== 'api') return { models: builtins, source: 'catalog' };
  const runtime = connectionRuntime(connection, credentials), resolved = await runtime.models.getAuth(id);
  if (!resolved) throw new Error('请先配置 API Key');
  const path = connection.baseUrl.replace(/\/+$/, '') + (connection.api === 'anthropic-messages' && !connection.baseUrl.endsWith('/v1') ? '/v1/models' : '/models');
  const headers = connection.api === 'anthropic-messages' ? { 'x-api-key': resolved.auth.apiKey, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${resolved.auth.apiKey}` };
  let result;
  try {
    result = await fetchJson(path, headers);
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
    const rawServerTools = entry?.capabilities?.server_tools;
    const serverTools = rawServerTools && typeof rawServerTools === 'object'
      ? {
          ...(typeof rawServerTools.web_search?.supported === 'boolean' ? { web_search: rawServerTools.web_search.supported } : {}),
          ...(typeof rawServerTools.x_search?.supported === 'boolean' ? { x_search: rawServerTools.x_search.supported } : {}),
        }
      : null;
    return {
      id,
      name: entry.display_name || entry.name || id,
      thinkingLevels: Array.isArray(levels) ? levels.filter(level => typeof level === 'string' && validThinkingLevel(level)) : hints.get(id),
      ...(serverTools && Object.keys(serverTools).length ? { serverTools } : {}),
    };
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

export async function cachedConnectionModels(entry, cache, choices, vision, { fresh = false } = {}) {
  const now = Date.now();
  const cached = !fresh && cache.get(entry.id);
  if (cached && now - cached.at < 300_000) return cached.models;
  let models = [];
  try {
    const discovered = await Promise.race([
      choices(entry.id, entry.kind === 'api'),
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
    const v = vision.status(entry, id);
    return {
      id,
      name: name || id,
      ...(thinkingLevels?.length ? { thinkingLevels } : {}),
      ...(v?.status ? { vision: v.status } : {}),
    };
  });
  cache.set(entry.id, { at: now, models: clean });
  return clean;
}

export async function localLogins() {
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

export async function localSubscription(kind) {
  if (!['codex', 'grok'].includes(kind)) throw new Error('请选择 Codex 或 Grok');
  const name = kind === 'codex' ? 'Codex' : 'Grok', authMode = `${kind}-local`;
  const authFile = kind === 'codex' ? localCodexAuthPath() : localGrokAuthPath();
  let value; try { value = JSON.parse(await readFile(authFile, 'utf8')); } catch { throw new Error(`无法读取本机 ${name} 登录，请在这台机器上登录，或使用订阅授权`); }
  let identity, authScope;
  if (kind === 'codex') { const credential = codexCredential(value); identity = decodeModelToken(value.tokens.id_token || credential.access).email || '本机 Codex 账号'; }
  else { const login = localGrokLogin(value); identity = login.identity; authScope = login.authScope; }
  return { name, authMode, authFile, identity, authScope };
}

export async function engineOverview(eng, engines, stamina, tiers) {
  let discovered = { source: 'preset', models: [] };
  try { discovered = await engines.discoverModels(eng.id, { fresh: false }); } catch {}
  return {
    id: eng.id,
    name: eng.name,
    short_label: eng.short_label || eng.name,
    runtime_shape: eng.runtime_shape || 'session',
    summary: eng.summary,
    installed: eng.installed,
    available: eng.available,
    stamina: stamina(),
    tiers: tiers(),
    modelSource: discovered.source,
    models: discovered.models,
  };
}

export function settingsSnapshot(catalog, summary, connections, enabledEngines, localSubscriptions, { effectiveDeepTrack = null } = {}) {
  const mapChoice = ({ id, name, contextWindow, maxTokens, thinkingLevels }) => ({ id, name, contextWindow, maxTokens, thinkingLevels });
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
    deepDiscuss: catalog.deepDiscuss || { mode: 'auto' },
    ...(effectiveDeepTrack ? { effectiveDeepTrack } : {}),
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
