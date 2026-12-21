import { readFileSync, existsSync } from 'node:fs';
import { readFile, writeFile, open, mkdir, rename, unlink, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createModels, createProvider, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import { xaiProvider } from '@earendil-works/pi-ai/providers/xai';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import { opencodeProvider } from '@earendil-works/pi-ai/providers/opencode';
import { withOpenCodeSessionHeader } from '@earendil-works/pi-ai/providers/opencode-headers';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { openAICodexResponsesApi } from '@earendil-works/pi-ai/api/openai-codex-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { readVisionCacheEntry } from '../../../capabilities/shared/vision-cache.mjs';
import { redactText } from '../../../capabilities/shared/redaction.mjs';

export const DEFAULT_IMAGE_RESIZE_LIMITS = Object.freeze({
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: 4_500_000,
  jpegQuality: 82,
});

export const connectionPath = dataRoot => join(resolve(dataRoot), 'config', 'model-connections.json');
export const localCodexAuthPath = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json');
export const localGrokAuthPath = () => process.env.GROK_AUTH_PATH || join(process.env.GROK_HOME || join(homedir(), '.grok'), 'auth.json');
export function grokProxyHeaders(connection = {}) {
  // Grok's proxy gates clients by wire version. Prefer the installed CLI's version;
  // the bundled protocol baseline follows x.ai/cli/stable when this adapter is updated.
  let version = '1.0.70';
  try { const local = JSON.parse(readFileSync(join(dirname(connection.authFile || localGrokAuthPath()), 'version.json'), 'utf8')).version;
    if (typeof local === 'string' && /^\d+\.\d+\.\d+$/.test(local)) version = local;
  } catch {}
  return { 'X-XAI-Token-Auth': 'xai-grok-cli', 'x-authenticateresponse': 'authenticate-response',
    'x-grok-client-version': version, 'x-grok-client-mode': 'headless', 'x-grok-client-identifier': 'summon-bot',
    ...(connection.model ? { 'x-grok-model-override': connection.model } : {}) };
}
const factories = { codex: openaiCodexProvider, grok: xaiProvider, deepseek: deepseekProvider, openai: openaiProvider, anthropic: anthropicProvider, xai: xaiProvider, 'opencode-go': opencodeGoProvider, opencode: opencodeProvider };
const apis = { 'openai-completions': openAICompletionsApi, 'openai-responses': openAIResponsesApi,
  'openai-codex-responses': openAICodexResponsesApi, 'anthropic-messages': anthropicMessagesApi };
export function isOpenCodeBaseUrl(baseUrl) {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai');
  } catch { return false; }
}
export function isOpenCodeConnection(connection, baseUrl = connection?.baseUrl) {
  if (!connection || connection.kind !== 'api') return false;
  return connection.provider === 'opencode-go' || connection.provider === 'opencode' || isOpenCodeBaseUrl(baseUrl);
}
export function isOpenCodeGoConnection(connection, baseUrl = connection?.baseUrl) {
  if (!connection || connection.kind !== 'api') return false;
  if (connection.provider === 'opencode-go') return true;
  if (!isOpenCodeBaseUrl(baseUrl)) return false;
  try { return /\/(?:inference|zen)\/go(?:\/|$)/i.test(new URL(baseUrl).pathname); }
  catch { return false; }
}
const openAIExplicitCacheModels = new Set([
  'gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra',
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna',
  'gpt-6.2-sol', 'gpt-6.2-astra',
]);
// The direct API window includes input and output. The bundled Responses
// catalog reports 272K for these entries and omits newer 6.1/6.2 entries.
const openAILongContextModels = new Set(['gpt-5.4', 'gpt-5.5', ...openAIExplicitCacheModels]);
const openAILongContextBudget = { contextWindow: 1050000, maxTokens: 128000 };
const terraThinkingMap = Object.freeze({ off: 'none', minimal: null, low: 'low', medium: null, high: 'high', max: 'max' });
const solAstraOpenAIMap = Object.freeze({ off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
const solAstraCodexMap = Object.freeze({ off: null, minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
// Pi emits strict:false for ordinary function tools when the Responses endpoint supports the flag.
const openAISupplementalModels = Object.freeze([
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', api: 'openai-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: openAILongContextBudget.contextWindow, maxTokens: openAILongContextBudget.maxTokens,
    thinkingLevelMap: terraThinkingMap, compat: { supportsStrictMode: true, supportsExplicitPromptCacheMode: true } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', api: 'openai-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: openAILongContextBudget.contextWindow, maxTokens: openAILongContextBudget.maxTokens,
    thinkingLevelMap: solAstraOpenAIMap, compat: { supportsStrictMode: true, supportsExplicitPromptCacheMode: true } },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', api: 'openai-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: openAILongContextBudget.contextWindow, maxTokens: openAILongContextBudget.maxTokens,
    thinkingLevelMap: solAstraOpenAIMap, compat: { supportsStrictMode: true, supportsExplicitPromptCacheMode: true } },
]);
const codexSupplementalModels = Object.freeze([
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', api: 'openai-codex-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: 500000, maxTokens: 128000, thinkingLevelMap: terraThinkingMap,
    compat: { supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true, supportsMidConvoSystemMessages: true } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', api: 'openai-codex-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: 500000, maxTokens: 128000, thinkingLevelMap: solAstraCodexMap,
    compat: { supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true, supportsMidConvoSystemMessages: true } },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', api: 'openai-codex-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: 500000, maxTokens: 128000, thinkingLevelMap: solAstraCodexMap,
    compat: { supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true, supportsMidConvoSystemMessages: true } },
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', api: 'openai-codex-responses', type: 'chat', reasoning: true, input: ['text', 'image'],
    contextWindow: 500000, maxTokens: 128000, thinkingLevelMap: solAstraCodexMap,
    compat: { supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true, supportsMidConvoSystemMessages: true } },
]);

export const modelPurposes = Object.freeze(['fast_read', 'task_observer', 'room_dream', 'conversation', 'pi_session', 'reflection']);
export const workStyles = Object.freeze(['balanced', 'economy', 'deep']);
// #7: Keep task_observer & compression forced lowest, while fast_read & room_dream preserve explicit user thinking_level choices!
export const INTERNAL_MANAGED_PURPOSES = Object.freeze(new Set(['task_observer', 'compression']));
export const engineTiers = Object.freeze(['standard', 'deep', 'fast']);

const LOWEST_ORDER = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const HIGHEST_NON_MAX_ORDER = Object.freeze(['xhigh', 'high', 'medium', 'low', 'minimal']);
const SEMANTIC_TIER_PRIORITIES = Object.freeze({
  lowest: ['off', 'low', 'minimal', 'medium', 'high'],
  light: ['low', 'minimal', 'medium', 'high'],
  balanced: ['medium', 'high', 'low'],
  work_standard: ['high', 'medium', 'low'],
  deep_chat: ['high', 'xhigh', 'medium'],
  deep_discuss_high: ['xhigh', 'high', 'medium'],
  deep_discuss_max: ['max', 'xhigh', 'high', 'medium'],
});

export function normalizeWorkStyle(style) {
  const s = typeof style === 'string' ? style.trim().toLowerCase() : '';
  return workStyles.includes(s) ? s : 'balanced';
}

export function semanticTierForPurpose(purpose = 'conversation', { workStyle = 'balanced', sessionTier = null } = {}) {
  if (INTERNAL_MANAGED_PURPOSES.has(purpose)) return 'lowest';
  const style = normalizeWorkStyle(workStyle);
  if (purpose === 'fast_read') return 'lowest';
  if (purpose === 'room_dream') return style === 'deep' ? 'balanced' : 'light';
  if (purpose === 'deep_discuss') {
    return style === 'economy' ? 'work_standard' : 'deep_discuss_max';
  }
  if (purpose === 'pi_session') {
    if (String(sessionTier || '').trim().toLowerCase() === 'fast') return 'light';
    return style === 'economy' ? 'balanced' : 'work_standard';
  }
  if (purpose === 'reflection') {
    if (style === 'economy') return 'light';
    if (style === 'deep') return 'deep_chat';
    return 'balanced';
  }
  if (style === 'economy') return 'light';
  if (style === 'deep') return 'deep_chat';
  return 'balanced';
}

export function resolveSemanticThinkingLevel(thinkingLevels, semanticTier = 'balanced', { fallbackLevel = null, reasoning = true } = {}) {
  if (reasoning === false) return 'off';
  const levels = Array.isArray(thinkingLevels)
    ? [...new Set(thinkingLevels.filter(level => typeof level === 'string' && level.trim()).map(level => level.trim().toLowerCase()))]
    : [];
  if (!levels.length) return fallbackLevel ?? null;
  const priority = SEMANTIC_TIER_PRIORITIES[semanticTier] || SEMANTIC_TIER_PRIORITIES.balanced;
  for (const candidate of priority) {
    if (levels.includes(candidate)) return candidate;
  }
  const lowestSupported = LOWEST_ORDER.find(level => levels.includes(level)) || levels[0];
  const nonOff = levels.filter(level => level !== 'off');
  if (semanticTier === 'lowest' || semanticTier === 'light') {
    return lowestSupported;
  }
  if (semanticTier === 'balanced') {
    return LOWEST_ORDER.find(level => level !== 'off' && levels.includes(level)) || lowestSupported;
  }
  if (semanticTier === 'work_standard') {
    const nonMax = nonOff.filter(level => level !== 'max');
    if (nonMax.length) return HIGHEST_NON_MAX_ORDER.find(level => nonMax.includes(level)) || nonMax[0];
    if (nonOff.length === 1 && nonOff[0] === 'max') return 'max';
    return lowestSupported;
  }
  if (semanticTier === 'deep_chat') {
    return HIGHEST_NON_MAX_ORDER.find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  if (semanticTier === 'deep_discuss_max') {
    return ['max', ...HIGHEST_NON_MAX_ORDER].find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  if (semanticTier === 'deep_discuss_high') {
    return HIGHEST_NON_MAX_ORDER.find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  return lowestSupported;
}

export function resolveModelSemanticThinking(connection, modelId, purpose = 'conversation', { workStyle = 'balanced', sessionTier = null } = {}) {
  if (!connection) return null;
  const targetModelId = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : connection.model;
  const tier = semanticTierForPurpose(purpose, { workStyle, sessionTier });
  try {
    const info = connectionModel({ ...connection, model: targetModelId });
    const levels = Array.isArray(info.thinkingLevels) && info.thinkingLevels.length
      ? info.thinkingLevels
      : (info.thinkingLevelMap && typeof info.thinkingLevelMap === 'object'
        ? Object.entries(info.thinkingLevelMap).filter(([, mapped]) => mapped !== null).map(([level]) => level)
        : []);
    const fallbackLevel = INTERNAL_MANAGED_PURPOSES.has(purpose)
      ? (info.reasoning === false ? 'off' : null)
      : (connection.thinkingLevel ?? null);
    return resolveSemanticThinkingLevel(levels, tier, { fallbackLevel, reasoning: info.reasoning !== false });
  } catch {
    if (INTERNAL_MANAGED_PURPOSES.has(purpose)) return 'off';
    return connection.thinkingLevel ?? null;
  }
}

const DEFAULT_ENGINE_TIERS = Object.freeze({
  agy: {
    standard: { model: 'gemini-4-hydrogen', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'gemini-4-neon', effort: 'xhigh', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'gemini-3.8-flash', effort: 'low', when: '极速轻量采样、小脚本或简单文件整理' },
  },
  codex: {
    standard: { model: 'gpt-6.2-sol', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'gpt-6.2-astra', effort: 'xhigh', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'gpt-6.1-terra', effort: 'low', when: '极速轻量采样或单文件小改' },
  },
  'claude-code': {
    standard: { model: 'claude-sonnet-4-5', effort: 'high', when: '常规现场摸底、排障与日常开发（默认）' },
    deep: { model: 'claude-opus-4-1', effort: 'high', when: '复杂多文件开发与深度架构攻关' },
  },
  'grok-build': {
    standard: { model: 'grok-4', effort: 'high', when: '常规现场摸底、排障与脚本任务（默认）' },
  },
  opencode: {
    standard: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'opencode-go/deepseek-v4-pro', effort: 'high', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'low', when: '极速轻量采样、小脚本或简单文件整理' },
  },
});

export function defaultEngineTiers(engineId) {
  const preset = DEFAULT_ENGINE_TIERS[engineId];
  return preset ? structuredClone(preset) : {};
}

function defaultRoleSlot(entry, purpose, workStyle = 'balanced') {
  if (!entry) return null;
  const thinking = INTERNAL_MANAGED_PURPOSES.has(purpose)
    ? resolveModelSemanticThinking(entry, entry.model, purpose, { workStyle })
    : null;
  return { connection_id: entry.id, model: entry.model, thinking_level: thinking };
}

function cleanTierEntry(raw, fallbackWhen = '', engineId = '') {
  if (!raw || typeof raw !== 'object') return null;
  let model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!model) return null;
  let effort = typeof raw.effort === 'string' && raw.effort.trim() ? raw.effort.trim().toLowerCase() : null;
  if (engineId === 'agy' && !/orchestrator/i.test(model)) {
    const match = model.match(/-(low|medium|high|xhigh|max)$/i);
    if (match) {
      model = model.slice(0, -match[0].length);
      if (!effort) effort = match[1].toLowerCase();
    }
  }
  const when = typeof raw.when === 'string' && raw.when.trim() ? raw.when.trim().slice(0, 120) : fallbackWhen;
  return { model, effort, when };
}

export function normalizeModelCatalog(catalog) {
  const connections = Array.isArray(catalog?.connections) ? catalog.connections : [];
  const connById = new Map(connections.map(c => [c.id, c]));
  const workStyle = normalizeWorkStyle(catalog?.workStyle);
  let activeId = catalog?.activeId && connById.has(catalog.activeId) ? catalog.activeId : null;
  const rawRoles = catalog?.roleRouting && typeof catalog.roleRouting === 'object' && !Array.isArray(catalog.roleRouting)
    ? catalog.roleRouting : {};
  const roleRouting = {};
  for (const purpose of modelPurposes) {
    const slot = rawRoles[purpose];
    if (slot && typeof slot === 'object' && slot.connection_id && connById.has(slot.connection_id) && typeof slot.model === 'string' && slot.model.trim()) {
      const modelId = slot.model.trim();
      const thinkingLevel = INTERNAL_MANAGED_PURPOSES.has(purpose)
        ? resolveModelSemanticThinking(connById.get(slot.connection_id), modelId, purpose, { workStyle })
        : (slot.thinking_level === '' || slot.thinking_level === undefined ? null : slot.thinking_level);
      roleRouting[purpose] = {
        connection_id: slot.connection_id,
        model: modelId,
        thinking_level: thinkingLevel,
      };
    } else if (purpose === 'task_observer' || purpose === 'room_dream') {
      // Null means "follow fast_read" (default behavior unless explicitly overridden).
      roleRouting[purpose] = null;
    } else if (activeId) {
      roleRouting[purpose] = defaultRoleSlot(connById.get(activeId), purpose, workStyle);
    } else {
      roleRouting[purpose] = null;
    }
  }
  if (!activeId && roleRouting.conversation?.connection_id && connById.has(roleRouting.conversation.connection_id)) {
    activeId = roleRouting.conversation.connection_id;
  }

  const engineRouting = {};
  const rawEngines = catalog?.engineRouting && typeof catalog.engineRouting === 'object' && !Array.isArray(catalog.engineRouting)
    ? catalog.engineRouting : {};
  for (const [engineId, cfg] of Object.entries(rawEngines)) {
    if (!engineId || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const cleaned = {};
    const defaults = defaultEngineTiers(engineId);
    for (const tier of engineTiers) {
      const item = cleanTierEntry(cfg[tier], defaults[tier]?.when || '', engineId);
      if (item) cleaned[tier] = item;
    }
    if (Object.keys(cleaned).length) engineRouting[engineId] = cleaned;
  }

  const searchRouting = {};
  const rawSearch = catalog?.searchRouting && typeof catalog.searchRouting === 'object' && !Array.isArray(catalog.searchRouting)
    ? catalog.searchRouting : {};
  for (const toolKey of ['web_search', 'x_search']) {
    const cfg = rawSearch[toolKey];
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const cleanIds = list => [...new Set((Array.isArray(list) ? list : [])
      .filter(id => typeof id === 'string' && connById.has(id.trim()))
      .map(id => id.trim()))];
    const disable = cleanIds(cfg.disable);
    const disableSet = new Set(disable);
    const prefer = cleanIds(cfg.prefer).filter(id => !disableSet.has(id));
    const disableFallback = toolKey === 'web_search' && (cfg.disable_fallback === true || cfg.disableFallback === true);
    if (prefer.length || disable.length || disableFallback) {
      searchRouting[toolKey] = {
        ...(prefer.length ? { prefer } : {}),
        ...(disable.length ? { disable } : {}),
        ...(disableFallback ? { disable_fallback: true } : {}),
      };
    }
  }

  const rawAuto = catalog?.autoConfig && typeof catalog.autoConfig === 'object' ? catalog.autoConfig : {};
  const autoConfig = {
    customized: rawAuto.customized === true,
    updatedAt: typeof rawAuto.updatedAt === 'string' ? rawAuto.updatedAt : null,
    source: typeof rawAuto.source === 'string' ? rawAuto.source : null,
    rationale: typeof rawAuto.rationale === 'string' ? rawAuto.rationale.slice(0, 600) : '',
  };

  let deepDiscuss = { mode: 'auto' };
  const rawDeep = catalog?.deepDiscuss;
  if (rawDeep && typeof rawDeep === 'object' && !Array.isArray(rawDeep)) {
    const mode = typeof rawDeep.mode === 'string' ? rawDeep.mode.trim().toLowerCase() : 'auto';
    if (mode === 'off') {
      deepDiscuss = { mode: 'off' };
    } else if (mode === 'chat' && typeof rawDeep.connection_id === 'string' && connById.has(rawDeep.connection_id.trim())) {
      const connection_id = rawDeep.connection_id.trim();
      const model = typeof rawDeep.model === 'string' && rawDeep.model.trim() ? rawDeep.model.trim() : null;
      const thinking_level = typeof rawDeep.thinking_level === 'string' && rawDeep.thinking_level.trim()
        ? rawDeep.thinking_level.trim().toLowerCase() : null;
      deepDiscuss = { mode: 'chat', connection_id, ...(model ? { model } : {}), thinking_level };
    } else if (mode === 'engine' && typeof rawDeep.engine_id === 'string' && rawDeep.engine_id.trim()) {
      const engine_id = rawDeep.engine_id.trim();
      const model = typeof rawDeep.model === 'string' && rawDeep.model.trim() ? rawDeep.model.trim() : null;
      const effort = typeof rawDeep.effort === 'string' && rawDeep.effort.trim() ? rawDeep.effort.trim().toLowerCase() : null;
      deepDiscuss = { mode: 'engine', engine_id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    }
  }

  const { fastId, purposeDefaults, connectionPurposes, externalEngines, primaryEngineId: _ignoredPrimary, ...rest } = catalog || {};
  return {
    ...rest,
    schemaVersion: 3,
    workStyle,
    activeId,
    connections,
    autoGrantPurposeConnections: catalog?.autoGrantPurposeConnections !== false,
    roleRouting,
    engineRouting,
    searchRouting,
    deepDiscuss,
    autoConfig,
  };
}
export function readConnectionCatalog(path) {
  let catalog;
  try { catalog = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('无法解析模型连接配置（JSON 格式错误）');
    throw error;
  }
  if (!Array.isArray(catalog?.connections)) throw new Error('The model connections catalog is unavailable');
  return normalizeModelCatalog(catalog);
}
async function retryFileOperation(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 7) throw error;
      await delay(Math.min(25 * 2 ** attempt, 400));
    }
  }
}

export async function saveModelJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value, null, 2)); } finally { await handle.close(); }
    await retryFileOperation(() => rename(temporary, path));
  } catch (error) {
    await retryFileOperation(() => unlink(temporary)).catch(cleanup => { if (cleanup.code !== 'ENOENT') error.cause = cleanup; });
    throw error;
  }
}
export function modelConnection(config, id) {
  if (!config.connectionStore) return { kind: 'api', id: config.provider || 'api', ...config };
  const catalog = readConnectionCatalog(config.connectionStore);
  const selected = catalog.connections.find(item => item.id === (id || catalog.activeId));
  if (!selected) throw new Error('请先在模型与引擎设置中选择聊天模型');
  return { ...selected, connectionStore: config.connectionStore, environmentFile: selected.environmentFile ?? catalog.environmentFile };
}
export function officialDeepSeekCompletions(connection, api, baseUrl) {
  try {
    return connection.kind === 'api' && connection.provider === 'deepseek' && api === 'openai-completions' &&
      Boolean(baseUrl) && new URL(baseUrl).hostname === 'api.deepseek.com' &&
      Boolean(connection.model) && !['deepseek-chat', 'deepseek-reasoner'].includes(connection.model);
  } catch { return false; }
}
export function terraResponses(connection, api, model = connection.model) {
  return (connection.kind === 'codex' && api === 'openai-codex-responses' ||
    connection.kind === 'api' && connection.provider === 'openai' && api === 'openai-responses') &&
    typeof model === 'string' && model.includes('terra');
}
export function supportsOpenAIRoomCache(connection, model) {
  return connection.kind === 'api' && connection.provider === 'openai' && model.api === 'openai-responses' &&
    model.baseUrl?.replace(/\/+$/, '') === 'https://api.openai.com/v1' &&
    (model.compat?.supportsExplicitPromptCacheMode === true || openAIExplicitCacheModels.has(model.id) || /^gpt-[6-9]/.test(model.id || ''));
}
export function connectionModel(connection, options = {}) {
  const openCode = isOpenCodeConnection(connection, connection.baseUrl);
  const openCodeGo = isOpenCodeGoConnection(connection, connection.baseUrl);
  const nativeProviderId = connection.kind === 'api'
    ? (factories[connection.provider] ? connection.provider : (openCode ? (openCodeGo ? 'opencode-go' : 'opencode') : connection.provider))
    : connection.kind;
  const native = factories[nativeProviderId]?.();
  const requestedApi = connection.kind === 'codex' ? 'openai-codex-responses' : connection.kind === 'grok' ? 'openai-responses' : connection.api || 'openai-completions';
  const rawBaseUrl = connection.kind === 'grok' ? 'https://cli-chat-proxy.grok.com/v1' : connection.baseUrl || native?.baseUrl;
  const deepseek = officialDeepSeekCompletions(connection, requestedApi, rawBaseUrl);
  const supplemental = connection.kind === 'codex' ? codexSupplementalModels
    : connection.kind === 'api' && connection.provider === 'openai' && requestedApi === 'openai-responses' ? openAISupplementalModels : [];
  const nativeModels = native?.getModels() || [];
  const known = nativeModels.find(model => model.api === requestedApi &&
    (model.id === connection.model || deepseek && model.id === 'deepseek-flash' && connection.model.startsWith('deepseek-v4-flash'))) ||
    (openCode ? nativeModels.find(model => model.id === connection.model && Object.hasOwn(apis, model.api)) : null) ||
    supplemental.find(model => model.api === requestedApi && model.id === connection.model);
  const api = openCode && known && Object.hasOwn(apis, known.api) ? known.api : requestedApi;
  const useKnownOpenCodeUrl = openCode && known?.baseUrl && (!connection.baseUrl || isOpenCodeBaseUrl(connection.baseUrl));
  const baseUrl = connection.kind === 'grok'
    ? 'https://cli-chat-proxy.grok.com/v1'
    : useKnownOpenCodeUrl ? known.baseUrl : (connection.baseUrl || known?.baseUrl || native?.baseUrl);
  const directOpenAI = connection.kind === 'api' && connection.provider === 'openai' && api === 'openai-responses' &&
    baseUrl?.replace(/\/+$/, '') === 'https://api.openai.com/v1' && openAILongContextModels.has(connection.model);
  // The official Completions schema gives exact powers of two. Pi's bundled
  // DeepSeek catalog uses the rounded marketing figures and sends a limit.
  const nativeWindow = deepseek ? 1048576 : directOpenAI ? openAILongContextBudget.contextWindow : known?.contextWindow;
  const nativeOutput = deepseek ? 393216 : directOpenAI ? openAILongContextBudget.maxTokens : known?.maxTokens;
  const context = Number(connection.contextWindow ?? (nativeWindow || 128000));
  const customOutput = connection.maxTokens == null ? null : Number(connection.maxTokens);
  const contextWindow = context;
  if (!Number.isSafeInteger(context) || context < 4096 || customOutput !== null &&
    (!Number.isSafeInteger(customOutput) || customOutput < 128 || customOutput >= context)) throw new Error('模型上下文与输出上限设置不正确');
  const thinking = connection.thinkingLevel ?? null;
  const nativeDefault = deepseek ? (thinking === 'off' ? 8192 : thinking === 'max' ? 131072 : 65536) : nativeOutput || 8192;
  const outputTokenLimit = Math.min(customOutput ?? nativeOutput ?? nativeDefault, contextWindow - 1);
  const maxTokens = Math.min(customOutput ?? nativeDefault, outputTokenLimit);
  const budgetSource = { contextWindow: connection.contextWindow != null ? 'configured' : nativeWindow ? 'catalog' : 'default',
    maxTokens: customOutput != null ? 'configured' : nativeOutput ? 'catalog' : 'default' };
  const rawThinkingMap = known?.thinkingLevelMap ?? (terraResponses(connection, api) ? terraThinkingMap : undefined);
  const overrideDeepSeekFlashOff = Boolean(
    rawThinkingMap
    && rawThinkingMap.off === null
    && known?.compat?.thinkingFormat === 'deepseek'
    && /^deepseek-v4(?:\.\d+)?-flash$/i.test(connection.model || ''),
  );
  const resolvedThinkingMap = overrideDeepSeekFlashOff
    ? (({ off: _removedOff, ...rest }) => rest)(rawThinkingMap)
    : rawThinkingMap;
  const probe = known ? { ...known, ...(resolvedThinkingMap ? { thinkingLevelMap: resolvedThinkingMap } : {}) } : null;
  const staticInput = known && known.id === connection.model ? (known.input ?? ['text']) : ['text'];
  const visionEntry = Object.hasOwn(options, 'visionStatus')
    ? (options.visionStatus ? { status: options.visionStatus } : null)
    : readVisionCacheEntry(connection, connection.model, api, baseUrl);
  let resolvedInput = [...staticInput];
  if (visionEntry?.status === 'supported') {
    if (!resolvedInput.includes('image')) resolvedInput.push('image');
  } else if (visionEntry?.status === 'unsupported') {
    resolvedInput = resolvedInput.filter(item => item !== 'image');
    if (!resolvedInput.length) resolvedInput = ['text'];
  }
  const hasImage = resolvedInput.includes('image');
  const existingResize = known?.inputLimits?.images?.resize;
  const inputLimits = hasImage && !existingResize
    ? { ...(known?.inputLimits || {}), images: { ...(known?.inputLimits?.images || {}), resize: DEFAULT_IMAGE_RESIZE_LIMITS } }
    : known?.inputLimits;
  return { ...known, id: connection.model, name: known?.name || connection.model, type: 'chat', api,
    provider: connection.id || connection.provider, baseUrl,
    ...(connection.kind === 'grok' ? { headers: { ...known?.headers, ...grokProxyHeaders(connection) } } : {}),
    reasoning: connection.reasoning !== false, input: resolvedInput,
    ...(inputLimits ? { inputLimits } : {}),
    visionStatus: visionEntry?.status || 'unprobed',
    contextWindow, maxTokens, outputTokenLimit, budgetSource,
    thinkingLevels: probe?.reasoning !== undefined ? getSupportedThinkingLevels(probe) : undefined,
    ...(resolvedThinkingMap ? { thinkingLevelMap: resolvedThinkingMap } : {}),
    cost: connection.kind === 'api' ? known?.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(api === 'openai-completions' && !known ? { compat: { supportsStore: false, supportsDeveloperRole: false, supportsStrictMode: false, maxTokensField: 'max_tokens' } } : {}) };
}
export function validateModelPurpose(connection, modelId, thinkingLevel, field = 'thinking_level') {
  if (thinkingLevel !== null && thinkingLevel !== undefined) {
    if (typeof thinkingLevel !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/i.test(thinkingLevel)) {
      throw Object.assign(new Error(`${field} 思考档格式无效`), { status: 400, code: 'invalid_thinking_level',
        details: { field, model: modelId, thinking_level: thinkingLevel } });
    }
  }
  return connectionModel({ ...connection, model: modelId, thinkingLevel: thinkingLevel ?? null });
}
function resolveEffectiveThinkingForSelection(normalized, connectionId, modelId, rawThinking, purpose, options = {}) {
  const entry = normalized.connections.find(item => item.id === connectionId);
  if (!entry) return rawThinking ?? null;
  const workStyle = normalized.workStyle || 'balanced';
  const sessionTier = options?.sessionTier || options?.tier || null;
  const requestedEffort = typeof options?.requestedEffort === 'string' && options.requestedEffort.trim()
    ? options.requestedEffort.trim().toLowerCase()
    : null;
  // P3.4: Support autonomous member effort escalation & unlock fast_read from hardcoded 'lowest' when explicit/critical effort is requested.
  if (requestedEffort) {
    try {
      const info = connectionModel({ ...entry, model: modelId });
      const levels = info.thinkingLevels;
      if (!Array.isArray(levels) || !levels.length || levels.includes(requestedEffort)) {
        return requestedEffort;
      }
      // Clamp down to nearest supported level if exact requested level is unsupported by this model.
      const order = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'off'];
      const startIdx = order.indexOf(requestedEffort);
      if (startIdx >= 0) {
        for (let i = startIdx; i < order.length; i++) {
          if (levels.includes(order[i])) return order[i];
        }
      }
    } catch {
      return requestedEffort;
    }
  }
  if (INTERNAL_MANAGED_PURPOSES.has(purpose)) {
    // Allow explicit user-configured thinking level on fast_read (no longer hard-locked to 'lowest'), defaulting to low-latency 'lowest' when unset.
    if (purpose === 'fast_read' && rawThinking && rawThinking !== 'off' && options?.critical !== false && options?.allowConfiguredFastRead !== false) {
      try {
        const info = connectionModel({ ...entry, model: modelId });
        const levels = info.thinkingLevels;
        if (!Array.isArray(levels) || !levels.length || levels.includes(rawThinking)) {
          return rawThinking;
        }
      } catch {}
    }
    return resolveModelSemanticThinking(entry, modelId, purpose, { workStyle });
  }
  if (purpose === 'pi_session' && String(sessionTier || '').trim().toLowerCase() === 'fast') {
    return resolveModelSemanticThinking(entry, modelId, 'pi_session', { workStyle, sessionTier: 'fast' });
  }
  if (rawThinking !== null && rawThinking !== undefined && rawThinking !== '') {
    try {
      const info = connectionModel({ ...entry, model: modelId });
      const levels = info.thinkingLevels;
      if (!Array.isArray(levels) || !levels.length || levels.includes(rawThinking)) {
        return rawThinking;
      }
    } catch {
      return rawThinking;
    }
  }
  return resolveModelSemanticThinking(entry, modelId, purpose, { workStyle, sessionTier });
}

function withEffortAudit(normalized, connectionId, modelId, rawThinking, effectiveThinking, purpose, options = {}) {
  const entry = normalized.connections.find(item => item.id === connectionId);
  const workStyle = normalized.workStyle || 'balanced';
  const sessionTier = options?.sessionTier || options?.tier || null;
  const policyThinking = entry ? resolveModelSemanticThinking(entry, modelId, purpose, { workStyle, sessionTier }) : null;
  const userThinking = (typeof options?.requestedEffort === 'string' && options.requestedEffort.trim())
    ? options.requestedEffort.trim().toLowerCase()
    : (rawThinking !== null && rawThinking !== undefined && rawThinking !== '' ? String(rawThinking).trim().toLowerCase() : null);
  return {
    thinking_level: effectiveThinking,
    user_thinking_level: userThinking,
    policy_thinking_level: policyThinking,
  };
}

export function resolveConnectionPurpose(catalog, connectionId, purpose = 'conversation', options = {}) {
  const normalized = normalizeModelCatalog(catalog);
  const entry = normalized.connections.find(item => item.id === connectionId);
  if (!entry) return null;
  const fallback = defaultRoleSlot(entry, purpose, normalized.workStyle);
  const thinking_level = resolveEffectiveThinkingForSelection(normalized, entry.id, fallback.model, fallback.thinking_level, purpose, options);
  return {
    connection_id: entry.id,
    id: fallback.model,
    ...withEffortAudit(normalized, entry.id, fallback.model, fallback.thinking_level, thinking_level, purpose, options),
    source: 'connection_default',
  };
}
export function resolveTaskObserverSelection(catalog) {
  const normalized = normalizeModelCatalog(catalog);
  const direct = normalized.roleRouting?.task_observer;
  if (direct && direct.connection_id && direct.model && normalized.connections.some(c => c.id === direct.connection_id)) {
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, direct.connection_id, direct.model, direct.thinking_level, 'task_observer');
    return { connection_id: direct.connection_id, id: direct.model, thinking_level, source: 'task_observer_override' };
  }
  const fast = normalized.roleRouting?.fast_read;
  if (fast && fast.connection_id && fast.model && normalized.connections.some(c => c.id === fast.connection_id)) {
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, fast.connection_id, fast.model, fast.thinking_level, 'task_observer');
    return { connection_id: fast.connection_id, id: fast.model, thinking_level, source: 'follow_fast_read' };
  }
  return normalized.activeId ? resolveConnectionPurpose(normalized, normalized.activeId, 'task_observer') : null;
}

/**
 * Independent model selection for background room memory consolidation (P2: decoupled from TaskObserver).
 */
export function resolveRoomDreamerSelection(catalog) {
  const normalized = normalizeModelCatalog(catalog);
  const direct = normalized.roleRouting?.room_dream;
  if (direct && direct.connection_id && direct.model && normalized.connections.some(c => c.id === direct.connection_id)) {
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, direct.connection_id, direct.model, direct.thinking_level, 'room_dream');
    return { connection_id: direct.connection_id, id: direct.model, thinking_level, source: 'room_dream_override' };
  }
  const fast = normalized.roleRouting?.fast_read;
  if (fast && fast.connection_id && fast.model && normalized.connections.some(c => c.id === fast.connection_id)) {
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, fast.connection_id, fast.model, fast.thinking_level, 'room_dream');
    return { connection_id: fast.connection_id, id: fast.model, thinking_level, source: 'room_dream_fast_read' };
  }
  const conv = normalized.roleRouting?.conversation;
  if (conv && conv.connection_id && conv.model && normalized.connections.some(c => c.id === conv.connection_id)) {
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, conv.connection_id, conv.model, conv.thinking_level, 'room_dream');
    return { connection_id: conv.connection_id, id: conv.model, thinking_level, source: 'room_dream_conversation' };
  }
  return normalized.activeId ? resolveConnectionPurpose(normalized, normalized.activeId, 'room_dream') : null;
}

export function resolveBotModelSelection(catalog, botModel, purpose = 'conversation', options = {}) {
  if (!botModel) return null;
  const normalized = normalizeModelCatalog(catalog);
  if (purpose === 'task_observer') {
    return resolveTaskObserverSelection(normalized);
  }
  if (botModel.mode === 'follow_default') {
    const routed = normalized.roleRouting?.[purpose];
    if (routed && routed.connection_id && routed.model && normalized.connections.some(c => c.id === routed.connection_id)) {
      const thinking_level = resolveEffectiveThinkingForSelection(normalized, routed.connection_id, routed.model, routed.thinking_level, purpose, options);
      return {
        connection_id: routed.connection_id,
        id: routed.model,
        ...withEffortAudit(normalized, routed.connection_id, routed.model, routed.thinking_level, thinking_level, purpose, options),
        source: 'role_routing',
      };
    }
    return normalized.activeId ? resolveConnectionPurpose(normalized, normalized.activeId, purpose, options) : null;
  }
  if (botModel.mode === 'follow_connection') {
    return botModel.connection_id ? resolveConnectionPurpose(normalized, botModel.connection_id, purpose, options) : null;
  }
  const override = botModel.purposes?.[purpose];
  if (override && (override.connection_id || override.id || override.thinking_level !== undefined)) {
    const connId = override.connection_id || botModel.connection_id;
    if (!connId) return null;
    const base = resolveConnectionPurpose(normalized, connId, purpose, options);
    const id = override.id || (override.connection_id ? base?.id : (botModel.id || base?.id));
    if (!id) return null;
    const rawThinking = override.thinking_level !== undefined ? override.thinking_level
      : override.id ? null : (override.connection_id ? (base?.thinking_level ?? null) : (botModel.thinking_level ?? base?.thinking_level ?? null));
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, connId, id, rawThinking, purpose, options);
    return {
      connection_id: connId,
      id,
      ...withEffortAudit(normalized, connId, id, rawThinking, thinking_level, purpose, options),
      source: 'bot_purpose_override',
    };
  }
  if (!botModel.connection_id) return null;
  const entry = normalized.connections.find(item => item.id === botModel.connection_id);
  if (!entry) return { connection_id: botModel.connection_id, id: botModel.id || '', thinking_level: botModel.thinking_level ?? null, source: 'bot_custom' };
  if (botModel.id) {
    const rawThinking = botModel.thinking_level ?? null;
    const thinking_level = resolveEffectiveThinkingForSelection(normalized, botModel.connection_id, botModel.id, rawThinking, purpose, options);
    return {
      connection_id: botModel.connection_id,
      id: botModel.id,
      ...withEffortAudit(normalized, botModel.connection_id, botModel.id, rawThinking, thinking_level, purpose, options),
      source: 'bot_custom',
    };
  }
  const base = resolveConnectionPurpose(normalized, botModel.connection_id, purpose, options);
  if (!base) return null;
  const rawThinking = botModel.thinking_level !== undefined && botModel.thinking_level !== null ? botModel.thinking_level : null;
  const thinking_level = resolveEffectiveThinkingForSelection(normalized, botModel.connection_id, base.id, rawThinking, purpose, options);
  return {
    ...base,
    ...withEffortAudit(normalized, botModel.connection_id, base.id, rawThinking, thinking_level, purpose, options),
    source: 'bot_custom',
  };
}
export function modelChoices(kind, provider) {
  const models = (factories[kind === 'api' ? provider : kind]?.().getModels() || []).filter(model => Object.hasOwn(apis, model.api));
  const supplemental = kind === 'codex' ? codexSupplementalModels : kind === 'api' && provider === 'openai' ? openAISupplementalModels : [];
  const catalog = [...models];
  for (const extra of supplemental) {
    if (!catalog.some(model => model.id === extra.id && model.api === extra.api)) catalog.push(extra);
  }
  if (kind === 'api' && (provider === 'opencode-go' || provider === 'opencode')) {
    const priority = ['deepseek-v4.1-flash', 'deepseek-v4-pro', 'qwen3.8-flash', 'qwen3.8-max', 'gpt-6-luna', 'kimi-k3', 'glm-5.3-flash', 'glm-5.3', 'claude-haiku-5-5'];
    catalog.sort((a, b) => {
      const ia = priority.indexOf(a.id), ib = priority.indexOf(b.id);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.id.localeCompare(b.id);
    });
  }
  return catalog.map(model => {
    const budget = connectionModel({ kind, provider, model: model.id, api: model.api, baseUrl: model.baseUrl });
    return { id: model.id, name: model.name, contextWindow: budget.contextWindow, maxTokens: budget.outputTokenLimit,
      api: model.api, thinkingLevels: budget.thinkingLevels };
  });
}
export function decodeModelToken(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch { return {}; }
}
export function codexCredential(value) {
  const tokens = value?.tokens;
  if (!tokens?.access_token || !tokens?.refresh_token) throw new Error('本机 Codex 尚未使用 ChatGPT 订阅登录，请先在 Codex 中登录');
  const claims = decodeModelToken(tokens.access_token), accountId = tokens.account_id || claims['https://api.openai.com/auth']?.chatgpt_account_id;
  if (!accountId) throw new Error('本机 Codex 登录信息缺少订阅账号，请重新登录 Codex');
  return { type: 'oauth', access: tokens.access_token, refresh: tokens.refresh_token,
    expires: typeof claims.exp === 'number' ? claims.exp * 1000 - 60000 : 0, accountId };
}
// Grok Build stores a map of issuer scopes, not the Codex token format.
export function localGrokLogin(value, scope) {
  const candidates = Object.entries(value || {}).filter(([key, entry]) => (!scope || key === scope)
    && entry && typeof entry.key === 'string' && entry.key && entry.auth_mode !== 'api_key'
    && entry.oidc_issuer === 'https://auth.x.ai');
  candidates.sort((a, b) => String(b[1].create_time || '').localeCompare(String(a[1].create_time || '')));
  const [authScope, entry] = candidates[0] || [];
  if (!entry) throw new Error('没有找到可导入的 Grok 订阅登录，请在 Grok 中登录，或使用订阅授权');
  const claims = decodeModelToken(entry.key);
  const expiresAt = entry.expires_at ? Date.parse(entry.expires_at) : typeof claims.exp === 'number' ? claims.exp * 1000 : Date.parse(entry.create_time) + 30 * 86400000;
  const refreshable = typeof entry.refresh_token === 'string' && entry.refresh_token && typeof entry.oidc_client_id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(entry.oidc_client_id);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() && !refreshable) throw new Error('本机 Grok 登录已过期，请重新登录或使用订阅授权');
  return { authScope, identity: typeof entry.email === 'string' ? entry.email : '本机 Grok 账号', credential: {
    type: 'oauth', access: entry.key, refresh: refreshable ? entry.refresh_token : '', expires: expiresAt - 60000,
    clientId: refreshable ? entry.oidc_client_id : null } };
}
async function refreshLocalGrok(credential, signal) {
  if (!credential.refresh || !credential.clientId) throw new Error('请在 Grok 中重新登录，然后再次导入');
  const response = await fetch('https://auth.x.ai/oauth2/token', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: credential.refresh, client_id: credential.clientId }) });
  if (!response.ok) throw new Error(`本机 Grok 登录刷新失败（HTTP ${response.status}），请重新登录或改用订阅授权`);
  const result = await response.json();
  if (typeof result.access_token !== 'string' || !result.access_token || !Number.isFinite(result.expires_in) || result.expires_in <= 0) throw new Error('Grok 未返回有效的登录信息，请重新授权');
  return { ...credential, access: result.access_token, refresh: result.refresh_token || credential.refresh, expires: Date.now() + result.expires_in * 1000 - 60000 };
}
async function readLocalModelAuth(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new Error('无法读取本机模型登录，请重新登录或使用订阅授权'); }
}
let vaultEnvResolver = null;
export function setVaultEnvResolver(resolver) {
  vaultEnvResolver = typeof resolver === 'function' ? resolver : null;
}

function envValue(name, file) {
  if (!name) return undefined;
  if (vaultEnvResolver) {
    try {
      const fromVault = vaultEnvResolver(name);
      if (typeof fromVault === 'string' && fromVault) return fromVault;
    } catch {}
  }
  if (process.env[name]) return process.env[name];
  if (!file || !existsSync(file)) return undefined;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match?.[1] === name) return match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
async function fileLock(path, action, signal) {
  const lock = `${path}.lock`;
  await mkdir(dirname(lock), { recursive: true });
  const ownerPath = join(lock, 'owner');
  const waitUntil = Date.now() + 15000;
  while (true) {
    signal?.throwIfAborted();
    if (Date.now() >= waitUntil) throw Object.assign(new Error('The model credential store is busy'), { code: 'credential_store_busy', status: 503 });
    try { await mkdir(lock); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = Number(await readFile(ownerPath, 'utf8').catch(() => '0'));
      if (Number.isSafeInteger(owner) && owner > 0 && owner <= 0x7fffffff) {
        try { process.kill(owner, 0); }
        catch (failure) {
          if (failure.code === 'ESRCH' && Number(await readFile(ownerPath, 'utf8').catch(() => '0')) === owner) {
            const removed = await unlink(ownerPath).then(() => true, () => false);
            if (removed) await rmdir(lock).catch(() => {});
          }
        }
      }
      await delay(60, undefined, { signal });
      continue;
    }
    try { await writeFile(ownerPath, String(process.pid)); }
    catch (error) { await rmdir(lock).catch(() => {}); throw error; }
    break;
  }
  try { return await action(); }
  finally { await unlink(ownerPath); await rmdir(lock); }
}
/** Credentials stay on the host. Local logins are referenced; removing a Summon connection does not log out the CLI. */
export class ModelCredentialStore {
  constructor(path, fallback) { this.catalogPath = path; this.path = path ? join(dirname(path), 'model-credentials.json') : null; this.fallback = fallback; this.memory = new Map(); }
  connection(id) { return this.catalogPath ? modelConnection({ connectionStore: this.catalogPath }, id) : this.fallback; }
  async saved() {
    if (!this.path) return Object.fromEntries(this.memory);
    try {
      const credentials = JSON.parse(await readFile(this.path, 'utf8'));
      if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) throw new Error('Model credentials are unavailable');
      return credentials;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      if (error instanceof SyntaxError) throw new Error('无法解析模型凭据配置（JSON 格式错误）');
      throw error;
    }
  }
  async read(id) {
    const connection = this.connection(id);
    if (connection.authMode === 'codex-local') return codexCredential(await readLocalModelAuth(connection.authFile));
    if (connection.authMode === 'grok-local') return localGrokLogin(await readLocalModelAuth(connection.authFile), connection.authScope).credential;
    const stored = (await this.saved())[connection.credentialId ?? id];
    if (stored) return stored;
    const key = connection.apiKey || envValue(connection.apiKeyEnv, connection.environmentFile);
    return key ? { type: 'api_key', key } : undefined;
  }
  async list() {
    const connections = this.catalogPath ? readConnectionCatalog(this.catalogPath).connections : [this.fallback];
    const output = [];
    for (const connection of connections) try { const value = await this.read(connection.id); if (value) output.push({ providerId: connection.id, type: value.type }); } catch {}
    return output;
  }
  async modify(id, fn, options = {}) {
    const update = async () => {
      const connection = this.connection(id), current = await this.read(id), next = await fn(current);
      if (!next || next === current) return current;
      if (connection.authMode === 'codex-local') {
        const latest = await readLocalModelAuth(connection.authFile);
        // A concurrently refreshed desktop login owns its newer credential.
        if (latest.tokens?.refresh_token !== current?.refresh) return codexCredential(latest);
        await saveModelJson(connection.authFile, { ...latest, tokens: { ...latest.tokens,
          access_token: next.access, refresh_token: next.refresh, account_id: next.accountId || latest.tokens.account_id }, last_refresh: new Date().toISOString() });
      } else if (connection.authMode === 'grok-local') {
        const latest = await readLocalModelAuth(connection.authFile);
        const entry = latest[connection.authScope], login = localGrokLogin(latest, connection.authScope);
        if (login.credential.refresh !== current?.refresh || login.credential.access !== current?.access) return login.credential;
        await saveModelJson(connection.authFile, { ...latest, [connection.authScope]: { ...entry,
          key: next.access, refresh_token: next.refresh, expires_at: new Date(next.expires + 60000).toISOString(), create_time: new Date().toISOString() } });
      } else if (this.path) await saveModelJson(this.path, { ...await this.saved(), [connection.credentialId ?? id]: next });
      else this.memory.set(id, next);
      return next;
    };
    return this.path ? fileLock(this.path, update, options.signal) : update();
  }
  async delete(id, options = {}) {
    if (!this.path) { this.memory.delete(id); return; }
    await fileLock(this.path, async () => {
      const key = this.connection(id).credentialId ?? id;
      const values = await this.saved();
      if (Object.hasOwn(values, key)) { delete values[key]; await saveModelJson(this.path, values); }
    }, options.signal);
  }
  async prune(catalog, values) {
    const retained = new Set(catalog.connections.map(entry => entry.credentialId ?? entry.id));
    if (Object.keys(values).every(key => retained.has(key))) return values;
    const next = Object.fromEntries(Object.entries(values).filter(([key]) => retained.has(key)));
    await saveModelJson(this.path, next);
    return next;
  }
  pruneUnreferenced() {
    return fileLock(this.path, async () => { await this.prune(readConnectionCatalog(this.catalogPath), await this.saved()); });
  }
  updateCatalog(change, newKey, deferCleanup) {
    return fileLock(this.path, async () => {
      const catalog = readConnectionCatalog(this.catalogPath);
      // Clean up interrupted changes before a removed connection ID can be reused.
      let values = await this.prune(catalog, await this.saved());
      await change(catalog);
      if (newKey) {
        const entry = catalog.connections.find(item => item.id === newKey.id);
        entry.credentialId = `key/${randomUUID()}`;
        delete entry.apiKeyEnv;
        values = { ...values, [entry.credentialId]: { type: 'api_key', key: newKey.key } };
        await saveModelJson(this.path, values);
      }
      try {
        // This atomic rename publishes the complete connection and its already-staged credential.
        await saveModelJson(this.catalogPath, normalizeModelCatalog(catalog));
      } catch (error) {
        if (newKey) await this.prune(readConnectionCatalog(this.catalogPath), values).catch(deferCleanup);
        throw error;
      }
      await this.prune(catalog, values).catch(deferCleanup);
    });
  }
}
export function connectionRuntime(connection, credentials = new ModelCredentialStore(connection.connectionStore, connection), model = connectionModel(connection)) {
  const native = factories[connection.kind]?.();
  const factory = apis[model.api]; if (!factory) throw new Error('不支持此模型协议');
  const openCode = isOpenCodeConnection(connection, model.baseUrl);
  const rawApi = factory();
  const openCodeApi = openCode ? withOpenCodeSessionHeader(rawApi) : null;
  const apiStreams = openCodeApi ? {
    ...openCodeApi,
    stream: (m, ctx, opts) => openCodeApi.stream(m, ctx, { ...opts, sessionId: opts?.sessionId || `summon-${connection.id || 'opencode'}` }),
    streamSimple: (m, ctx, opts) => openCodeApi.streamSimple(m, ctx, { ...opts, sessionId: opts?.sessionId || `summon-${connection.id || 'opencode'}` }),
  } : rawApi;
  const provider = createProvider({ id: model.provider, name: connection.name || connection.model, baseUrl: model.baseUrl,
    auth: connection.kind === 'codex' || connection.kind === 'grok' ? { oauth: connection.authMode === 'grok-local' ? { ...native.auth.oauth, refresh: refreshLocalGrok } : native.auth.oauth } : { apiKey: { name: 'API Key', resolve: async ({ credential }) => {
      const key = credential?.key || connection.apiKey || envValue(connection.apiKeyEnv, connection.environmentFile);
      return key || connection.allowNoKey ? { auth: { apiKey: key || 'summon-keyless' }, source: connection.apiKeyEnv || 'API Key' } : undefined;
    } } },
    models: [model], api: apiStreams });
  const models = createModels({ credentials }); models.setProvider(provider);
  return { model, models, provider, credentials };
}
export function modelError(error) {
  const text = redactText(String(error?.message || error));
  if (text.length <= 16384) return text;
  return `${text.slice(0, 10000)}\n…[truncated ${text.length - 16000} chars]…\n${text.slice(-6000)}`;
}
