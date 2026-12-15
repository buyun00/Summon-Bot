import { randomUUID } from 'node:crypto';
import { reject } from '../platform/contract.mjs';
import { visionRejectionMessage } from '../shared/vision-probe.mjs';
import { modelChoices, normalizeModelCatalog, resolveBotModelSelection, validateModelPurpose } from '../../bot/src/agent/connections.mjs';
import { validModelId, validThinkingLevel } from './routing.mjs';
import { fetchJson } from './directory.mjs';

export function initialCatalog(original) {
  const configured = original?.baseUrl && original.model;
  const activeId = configured ? 'api-deepseek' : null;
  const connections = configured ? [{ id: activeId, kind: 'api', name: original.provider === 'deepseek' ? 'DeepSeek' : '现有 API',
    provider: original.provider || 'openai-compatible', api: original.api || 'openai-completions', baseUrl: original.baseUrl, model: original.model,
    apiKeyEnv: original.apiKeyEnv, allowNoKey: original.allowNoKey, contextWindow: original.contextWindow,
    maxTokens: original.maxTokens, thinkingLevel: original.thinkingLevel ?? null }] : [];
  return normalizeModelCatalog({ schemaVersion: 3, activeId, connections });
}

export function catalogUpdate(raw) {
  if (!Array.isArray(raw?.connections)) return null;
  const missingWorkStyle = !Object.hasOwn(raw, 'workStyle');
  const legacy = ['purposeDefaults', 'connectionPurposes', 'externalEngines', 'primaryEngineId'];
  if (raw.schemaVersion === 3 && raw.roleRouting && !missingWorkStyle && !legacy.some(key => Object.hasOwn(raw, key))) return null;
  const normalized = normalizeModelCatalog(raw);
  if (missingWorkStyle) {
    for (const purpose of ['conversation', 'pi_session']) {
      if (normalized.roleRouting?.[purpose]) {
        normalized.roleRouting[purpose] = { ...normalized.roleRouting[purpose], thinking_level: null };
      }
    }
  }
  return normalized;
}

export function connectionIdForSave(input) {
  if (!['api', 'codex', 'grok'].includes(input.kind)) throw new Error('请选择 Codex 订阅、Grok 订阅或通用 API');
  const id = input.id || `${input.kind}-${randomUUID()}`;
  if (!/^[A-Za-z0-9_:-]{1,200}$/.test(id)) throw new Error('无效的连接编号');
  if (input.apiKey !== undefined && input.apiKey !== '' && (input.kind !== 'api' || typeof input.apiKey !== 'string' || !input.apiKey.trim() || input.apiKey.length > 16000)) throw new Error('无效的 API Key');
  return id;
}

export function initialModelLookup(input, existing) {
  if (existing?.model) return null;
  const provider = String(input.provider || existing?.provider || 'openai-compatible');
  const builtin = modelChoices('api', provider)[0]?.id;
  if (builtin) return { builtin };
  const rawUrl = String(input.baseUrl || existing?.baseUrl || '').trim().replace(/\/+$/, '');
  const apiProto = input.api || existing?.api || 'openai-completions';
  const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  return { rawUrl, apiProto, key };
}

export function requestInitialModel({ rawUrl, apiProto, key }, allowNoKey) {
  if (!rawUrl || (!key && allowNoKey !== true)) return null;
  const endpoint = new URL(rawUrl);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) return null;
  const modelsUrl = rawUrl + (apiProto === 'anthropic-messages' && !rawUrl.endsWith('/v1') ? '/v1/models' : '/models');
  const headers = key
    ? (apiProto === 'anthropic-messages' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` })
    : {};
  return fetchJson(modelsUrl, headers, AbortSignal.timeout(5000));
}

export function discoveredModelId(response) {
  const list = response?.data || response?.models;
  const first = Array.isArray(list) ? list.find(item => typeof item?.id === 'string' || typeof item?.slug === 'string') : null;
  return first ? String(first.id || first.slug).trim() : '';
}

function buildEntry({ input, id, autoDiscoveredModel }, previous) {
  if (previous && previous.kind !== input.kind) throw new Error('请为不同类型建立新的连接');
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
}

function boundChatModels(preCatalog, prePrevious, candidate, listBots) {
  const id = candidate.id;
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
    const bots = listBots() || [];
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
  return chatModelsBoundToConn;
}

export function activationError(candidate, vision) {
  if (vision.status === 'supported') return null;
  const publicVision = { status: vision.status, detail: vision.detail || '', checked_at: vision.checked_at || null };
  return vision.status === 'unsupported'
    ? { code: 'vision_unsupported_for_chat', message: visionRejectionMessage(candidate.model, vision), vision: publicVision }
    : { code: 'vision_probe_inconclusive', message: `连接已保存，但无法完成模型「${candidate.model}」的视觉能力实测（${vision.detail || '连接失败'}），暂未设为默认聊天模型；请检查网络、代理或 API Key 后重试。`, vision: publicVision };
}

export function prepareConnection(change, catalog) {
  const previous = catalog.connections.find(item => item.id === change.id);
  const candidate = buildEntry(change, previous);
  const trimmedKey = typeof change.input.apiKey === 'string' ? change.input.apiKey.trim() || null : null;
  return { candidate, previous, trimmedKey };
}

// Bound model edits must succeed before the write. New connections may be saved
// even when activation fails, and the caller reports that failure after commit.
export function planActivation(catalog, { candidate, previous, trimmedKey }, activate, hasCreds, listBots) {
  const endpointChanged = !previous || previous.baseUrl !== candidate.baseUrl
    || previous.api !== candidate.api || Boolean(trimmedKey);
  const modelChanged = !previous || previous.model !== candidate.model;
  const bound = boundChatModels(catalog, previous, candidate, listBots);
  const boundEdit = bound.length > 0 && (endpointChanged || modelChanged);
  const wantsActivate = activate === true
    || (!catalog.activeId && candidate.kind === 'api' && (Boolean(trimmedKey) || candidate.allowNoKey));
  return {
    wantsActivate,
    required: boundEdit && hasCreds ? (endpointChanged ? bound : bound.filter(item => item.modelId === candidate.model)) : [],
    probeBeforeSave: hasCreds && wantsActivate && !boundEdit,
    probeAfterSave: hasCreds && !wantsActivate && !boundEdit,
  };
}

export function applyConnectionSave(catalog, change, allowActivate) {
  const { id } = change;
  const previous = catalog.connections.find(item => item.id === id);
  const entry = buildEntry(change, previous);
  if (previous) catalog.connections[catalog.connections.indexOf(previous)] = entry;
  else catalog.connections.push(entry);
  if (allowActivate) catalog.activeId = id;
}

export function reportActivationError(candidate, deferredVisionError) {
  if (!deferredVisionError) return;
  const { id } = candidate;
  reject(deferredVisionError.code, deferredVisionError.message, 422, {
    savedId: id,
    connection_id: id,
    model: candidate.model,
    vision: deferredVisionError.vision,
  });
}
