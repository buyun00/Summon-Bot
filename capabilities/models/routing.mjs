import { idOf, reject } from '../platform/contract.mjs';
import { connectionModel, modelPurposes, workStyles, normalizeWorkStyle, INTERNAL_MANAGED_PURPOSES,
  resolveModelSemanticThinking, engineTiers, defaultEngineTiers, validateModelPurpose,
  resolveConnectionPurpose } from '../../bot/src/agent/connections.mjs';

export const validModelId = id => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f]/.test(id);
export const validThinkingLevel = level => level === null || typeof level === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(level);

export function requireConnection(catalog, id) {
  const entry = catalog.connections.find(item => item.id === id);
  if (!entry) reject('connection_not_found', 'Model connection is unavailable', 404);
  return entry;
}

export function engineTiersFor(catalog, engineId) {
  const saved = catalog?.engineRouting?.[engineId];
  if (saved && typeof saved === 'object' && Object.keys(saved).length) return structuredClone(saved);
  return defaultEngineTiers(engineId);
}

export function modelBinding(selection, readCatalog) {
  if (selection === undefined) return { mode: 'follow_default' };
  if (selection === null) return null;
  if (typeof selection === 'object' && !Array.isArray(selection) && selection.mode === 'follow_default') {
    return { mode: 'follow_default' };
  }
  const catalog = readCatalog();
  if (typeof selection === 'string' || (typeof selection === 'object' && !Array.isArray(selection) && selection.kind === 'connection')) {
    const connectionId = idOf(selection, 'connection');
    requireConnection(catalog, connectionId);
    return { mode: 'follow_connection', connection_id: connectionId };
  }
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    reject('invalid_model_binding', 'Choose a valid model binding');
  }
  if (selection.mode === 'follow_connection') {
    const connectionId = idOf(selection.connection_id, 'connection');
    requireConnection(catalog, connectionId);
    return { mode: 'follow_connection', connection_id: connectionId };
  }
  if (selection.mode !== undefined && selection.mode !== 'custom') {
    reject('invalid_model_binding', 'Unsupported model binding mode');
  }
  const connectionId = idOf(selection.connection_id, 'connection');
  const entry = requireConnection(catalog, connectionId);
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
    for (const purpose of [...modelPurposes, 'deep_discuss']) {
      const item = selection.purposes[purpose];
      if (!item || typeof item !== 'object') continue;
      const targetConnId = item.connection_id ? idOf(item.connection_id, 'connection') : connectionId;
      const targetConn = requireConnection(catalog, targetConnId);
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

export function routingChange(input) {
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
  }
  return { input, merge, nextWorkStyle };
}

// Resolve once before probing and again against the catalog inside the serialized write.
function roleSelection(catalog, purpose, slot, { merge, styleChanged = false, workStyle }) {
  const existing = catalog.roleRouting?.[purpose];
  const connId = typeof slot.connection_id === 'string' && slot.connection_id.trim()
    ? slot.connection_id.trim()
    : (merge ? existing?.connection_id || catalog.activeId || '' : '');
  const conn = requireConnection(catalog, connId);
  const modelId = typeof slot.model === 'string' && slot.model.trim()
    ? slot.model.trim()
    : (merge && existing?.connection_id === conn.id ? existing.model : conn.model || '');
  if (!validModelId(modelId)) reject('invalid_model_id', `角色 ${purpose} 需填写有效的模型 ID`);
  let thinking;
  if (INTERNAL_MANAGED_PURPOSES.has(purpose)) {
    thinking = resolveModelSemanticThinking(conn, modelId, purpose, { workStyle });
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
  return { conn, modelId, thinking };
}

export function* routingVisionTargets(catalog, change) {
  const { roleRouting } = change.input;
  const probedKeys = new Set();
  if (roleRouting && typeof roleRouting === 'object') {
    for (const purpose of ['conversation', 'pi_session']) {
      if (!Object.hasOwn(roleRouting, purpose) || !roleRouting[purpose]) continue;
      const { conn, modelId } = roleSelection(catalog, purpose, roleRouting[purpose], change);
      const dedup = `${conn.id}|${modelId}`;
      if (!probedKeys.has(dedup)) {
        probedKeys.add(dedup);
        yield { conn, modelId, roleLabel: purpose === 'pi_session' ? 'Pi 工作会话' : '主聊天' };
      }
    }
  }
  const deep = change.input.deepDiscuss ?? change.input.deep_discuss;
  if (deep && typeof deep === 'object' && String(deep.mode || '').trim().toLowerCase() === 'chat' && deep.connection_id) {
    const conn = requireConnection(catalog, String(deep.connection_id).trim());
    const modelId = typeof deep.model === 'string' && deep.model.trim() ? deep.model.trim() : conn.model;
    const dedup = `${conn.id}|${modelId}`;
    if (modelId && !probedKeys.has(dedup)) {
      probedKeys.add(dedup);
      yield { conn, modelId, roleLabel: '方案深思轨' };
    }
  }
}

function applyStyle(catalog, input, nextWorkStyle) {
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
  return { styleChanged, workStyle: effectiveStyle };
}

function applyRoleRouting(catalog, input, options) {
  if (!input.roleRouting || typeof input.roleRouting !== 'object' || Array.isArray(input.roleRouting)) {
    reject('invalid_model_routing', '聊天角色路由格式无效');
  }
  for (const purpose of modelPurposes) {
    if (!Object.hasOwn(input.roleRouting, purpose)) continue;
    const slot = input.roleRouting[purpose];
    if (!slot) { catalog.roleRouting[purpose] = null; continue; }
    const { conn, modelId, thinking } = roleSelection(catalog, purpose, slot, options);
    catalog.roleRouting[purpose] = { connection_id: conn.id, model: modelId, thinking_level: thinking };
  }
  if (catalog.roleRouting.conversation?.connection_id) {
    catalog.activeId = catalog.roleRouting.conversation.connection_id;
  }
}

function applyEngineRouting(catalog, input, merge) {
  if (!input.engineRouting || typeof input.engineRouting !== 'object' || Array.isArray(input.engineRouting)) {
    reject('invalid_model_routing', '工作引擎模型配置格式无效');
  }
  for (const [engineId, rawTiers] of Object.entries(input.engineRouting)) {
    if (!rawTiers || typeof rawTiers !== 'object' || Array.isArray(rawTiers)) continue;
    const defaults = defaultEngineTiers(engineId);
    const cleaned = merge ? engineTiersFor(catalog, engineId) : {};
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

function applySearchRouting(catalog, rawSearchInput, merge) {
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
          requireConnection(catalog, connId);
          return connId;
        }))];
      };
      const prevCfg = nextSearch[toolKey] || {};
      const disable = validateList(cfg.disable, 'disable') ?? (merge ? (prevCfg.disable || []) : []);
      const disableSet = new Set(disable);
      const prefer = (validateList(cfg.prefer, 'prefer') ?? (merge ? (prevCfg.prefer || []) : []))
        .filter(id => !disableSet.has(id));
      const rawDisableFallback = toolKey === 'web_search' ? (cfg.disable_fallback ?? cfg.disableFallback) : undefined;
      if (rawDisableFallback !== undefined && typeof rawDisableFallback !== 'boolean') {
        reject('invalid_model_routing', 'search_routing.web_search.disable_fallback 必须是布尔值');
      }
      const disableFallback = toolKey === 'web_search'
        ? (rawDisableFallback !== undefined ? rawDisableFallback : (merge ? Boolean(prevCfg.disable_fallback) : false))
        : false;
      if (prefer.length || disable.length || disableFallback) {
        nextSearch[toolKey] = {
          ...(prefer.length ? { prefer } : {}),
          ...(disable.length ? { disable } : {}),
          ...(disableFallback ? { disable_fallback: true } : {}),
        };
      } else {
        delete nextSearch[toolKey];
      }
    }
    catalog.searchRouting = nextSearch;
  }
}

function applyDeepDiscuss(catalog, rawDeep) {
  if (rawDeep === null || rawDeep === 'auto') {
    catalog.deepDiscuss = { mode: 'auto' };
    return;
  }
  if (rawDeep === 'off') {
    catalog.deepDiscuss = { mode: 'off' };
    return;
  }
  if (!rawDeep || typeof rawDeep !== 'object' || Array.isArray(rawDeep)) {
    reject('invalid_model_routing', '方案深思配置 deepDiscuss 格式无效');
  }
  const mode = typeof rawDeep.mode === 'string' ? rawDeep.mode.trim().toLowerCase() : 'auto';
  if (!['auto', 'off', 'chat', 'engine'].includes(mode)) {
    reject('invalid_model_routing', 'deepDiscuss.mode 无效，可选：auto / off / chat / engine');
  }
  if (mode === 'auto' || mode === 'off') {
    catalog.deepDiscuss = { mode };
    return;
  }
  if (mode === 'chat') {
    const connId = typeof rawDeep.connection_id === 'string' ? rawDeep.connection_id.trim() : '';
    const conn = requireConnection(catalog, connId);
    const modelId = typeof rawDeep.model === 'string' && rawDeep.model.trim() ? rawDeep.model.trim() : conn.model;
    if (!validModelId(modelId)) reject('invalid_model_id', '方案深思聊天模型 ID 无效');
    const thinking = rawDeep.thinking_level === undefined || rawDeep.thinking_level === '' || rawDeep.thinking_level === null
      ? null
      : String(rawDeep.thinking_level).trim().toLowerCase();
    if (!validThinkingLevel(thinking)) reject('invalid_thinking_level', '方案深思思考强度无效');
    validateModelPurpose(conn, modelId, thinking, 'deepDiscuss.thinking_level');
    catalog.deepDiscuss = { mode: 'chat', connection_id: conn.id, model: modelId, thinking_level: thinking };
    return;
  }
  const engineId = typeof rawDeep.engine_id === 'string' ? rawDeep.engine_id.trim() : '';
  if (!engineId) reject('invalid_model_routing', '指定工作引擎深思模式时必须填写 engine_id');
  const model = typeof rawDeep.model === 'string' && rawDeep.model.trim() ? rawDeep.model.trim() : null;
  if (model !== null && !validModelId(model)) reject('invalid_model_id', '方案深思引擎模型 ID 无效');
  const effort = rawDeep.effort === undefined || rawDeep.effort === '' || rawDeep.effort === null
    ? null
    : String(rawDeep.effort).trim().toLowerCase();
  if (effort !== null && !validThinkingLevel(effort)) reject('invalid_thinking_level', '方案深思引擎思考深度无效');
  catalog.deepDiscuss = { mode: 'engine', engine_id: engineId, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

export function applyRouting(catalog, { input, merge, nextWorkStyle }) {
  const style = applyStyle(catalog, input, nextWorkStyle);
  if (input.autoGrantPurposeConnections !== undefined) {
    catalog.autoGrantPurposeConnections = input.autoGrantPurposeConnections !== false;
  }
  if (input.roleRouting !== undefined) applyRoleRouting(catalog, input, { merge, ...style });
  if (input.engineRouting !== undefined) applyEngineRouting(catalog, input, merge);
  const search = input.searchRouting ?? input.search_routing;
  if (search !== undefined) applySearchRouting(catalog, search, merge);
  const deep = input.deepDiscuss ?? input.deep_discuss;
  if (deep !== undefined) applyDeepDiscuss(catalog, deep);
  catalog.autoConfig = {
    ...catalog.autoConfig,
    customized: input.markCustomized !== false,
    updatedAt: new Date().toISOString(),
    ...(input.markCustomized !== false ? { source: 'manual' } : {}),
  };
}

export function selectActiveConnection(catalog, id) {
  if (id !== null) requireConnection(catalog, id);
  catalog.activeId = id;
  if (id === null) return;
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
