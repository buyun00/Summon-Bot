import { commonThinkingLevels, kinds, roleMeta, thinkingChoices, tierMeta, view } from './state.js';

const defaults = kind => ({
  kind,
  name: kind === 'api' ? '' : kinds[kind],
  model: kind === 'codex' ? 'gpt-6.1-terra' : kind === 'grok' ? 'grok-4.7' : '',
  provider: kind === 'api' ? 'openai-compatible' : kind === 'grok' ? 'xai' : 'openai-codex',
  api: kind === 'api' ? 'openai-completions' : kind === 'grok' ? 'openai-responses' : 'openai-codex-responses',
  baseUrl: '',
  thinkingLevel: null,
  apiKey: '',
  allowNoKey: false,
});

function connectionsOfKind(data, kind) {
  return (data?.connections || []).filter(item => item.kind === kind);
}

function pickDefaultChatTab(data) {
  const active = (data?.connections || []).find(item => item.id === data?.activeId);
  if (active?.kind) return active.kind;
  if (data?.connections?.[0]?.kind) return data.connections[0].kind;
  const sources = data?.localSubscriptions?.sources || [];
  if (sources.some(s => s.kind === 'codex' && s.available)) return 'codex';
  if (sources.some(s => s.kind === 'grok' && s.available)) return 'grok';
  return 'api';
}

function selectTabEditor(data, kind) {
  const list = connectionsOfKind(data, kind);
  const chosen = list.find(item => item.id === data.activeId) || list[0] || null;
  if (chosen) return { ...chosen, apiKey: '' };
  return kind === 'api' ? defaults('api') : null;
}

function reconcileEditor(data) {
  if (!view.chatTab || !['codex', 'grok', 'api'].includes(view.chatTab)) {
    view.chatTab = pickDefaultChatTab(data);
  }
  if (view.editor?.id) {
    const updated = (data?.connections || []).find(item => item.id === view.editor.id);
    if (updated) {
      view.chatTab = updated.kind;
      view.editor = { ...updated, apiKey: '' };
      return;
    }
  }
  if (view.editor && !view.editor.id && view.editor.kind === view.chatTab) return;
  view.editor = selectTabEditor(data, view.chatTab);
}

function modelsForConnection(data, connId) {
  const conn = (data?.connections || []).find(c => c.id === connId);
  if (!conn) return [];
  const live = view.connModelsCache[connId] || conn.availableModels || [];
  const catalog = conn.kind === 'codex'
    ? (data.codexModels || [])
    : (data.presets?.find(p => p.id === conn.provider)?.models || []);
  const byId = new Map();
  for (const m of catalog) byId.set(m.id, { ...m });
  for (const m of live) {
    const prev = byId.get(m.id);
    byId.set(m.id, {
      id: m.id,
      name: m.name || prev?.name || m.id,
      thinkingLevels: m.thinkingLevels?.length ? m.thinkingLevels : prev?.thinkingLevels,
      vision: m.vision || prev?.vision,
    });
  }
  if (conn.model && !byId.has(conn.model)) {
    byId.set(conn.model, { id: conn.model, name: conn.model, thinkingLevels: conn.thinkingLevels, vision: conn.vision?.status });
  } else if (conn.model && conn.vision?.status && byId.has(conn.model) && !byId.get(conn.model).vision) {
    byId.get(conn.model).vision = conn.vision.status;
  }
  return [...byId.values()];
}

function thinkingLevelsForModel(data, connId, modelId) {
  const list = modelsForConnection(data, connId);
  const matched = list.find(m => m.id === modelId);
  const conn = (data?.connections || []).find(c => c.id === connId);
  const raw = matched?.thinkingLevels || (modelId === conn?.model ? conn?.thinkingLevels : null);
  return Array.isArray(raw) && raw.length ? raw : null;
}

function thinkingForRole(data, connId, modelId, current) {
  const levels = thinkingLevelsForModel(data, connId, modelId) || ['off', ...commonThinkingLevels];
  return [...new Set([...levels, current].filter(v => v !== undefined && v !== null && v !== ''))];
}

function resolveSemanticThinkingPreview(data, connId, modelId, roleKey, workStyle) {
  const levels = thinkingLevelsForModel(data, connId, modelId);
  if (!levels || !levels.length) {
    const savedSlot = data?.roleRouting?.[roleKey];
    if (savedSlot?.connection_id === connId && savedSlot?.model === modelId && (data?.workStyle || 'balanced') === workStyle && data?.resolvedRoleThinking?.[roleKey]) {
      return data.resolvedRoleThinking[roleKey];
    }
    return '';
  }
  const tier = roleKey === 'task_observer'
    ? 'lowest'
    : roleKey === 'fast_read' || roleKey === 'room_dream'
      ? (workStyle === 'deep' ? 'balanced' : 'light')
      : roleKey === 'pi_session'
        ? (workStyle === 'economy' ? 'balanced' : 'work_standard')
        : (workStyle === 'economy' ? 'light' : workStyle === 'deep' ? 'deep_chat' : 'balanced');
  const priorities = {
    lowest: ['off', 'low', 'minimal', 'medium', 'high'],
    light: ['low', 'minimal', 'medium', 'high'],
    balanced: ['medium', 'high', 'low'],
    work_standard: ['high', 'medium', 'low'],
    deep_chat: ['high', 'xhigh', 'medium'],
  };
  const lowestOrder = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const highestNonMax = ['xhigh', 'high', 'medium', 'low', 'minimal'];
  for (const candidate of (priorities[tier] || priorities.balanced)) {
    if (levels.includes(candidate)) return candidate;
  }
  const lowest = lowestOrder.find(lv => levels.includes(lv)) || levels[0];
  const nonOff = levels.filter(lv => lv !== 'off');
  if (tier === 'lowest' || tier === 'light') return lowest;
  if (tier === 'balanced') return lowestOrder.find(lv => lv !== 'off' && levels.includes(lv)) || lowest;
  if (tier === 'work_standard') {
    const nonMax = nonOff.filter(lv => lv !== 'max');
    if (nonMax.length) return highestNonMax.find(lv => nonMax.includes(lv)) || nonMax[0];
    if (nonOff.length === 1 && nonOff[0] === 'max') return 'max';
    return lowest;
  }
  if (tier === 'deep_chat') return highestNonMax.find(lv => levels.includes(lv)) || nonOff[0] || lowest;
  return lowest;
}

function syncRoutingDraft(data) {
  const configured = (data?.connections || []).filter(c => c.configured === true);
  const defaultConn = configured.find(c => c.id === data?.activeId) || configured[0] || null;
  const workStyle = ['balanced', 'economy', 'deep'].includes(data?.workStyle) ? data.workStyle : 'balanced';
  const roles = {};
  for (const { key, optionalFollowFast, managedThinking } of roleMeta) {
    const saved = data?.roleRouting?.[key];
    if (optionalFollowFast && (!saved || !saved.connection_id)) {
      roles[key] = { connection_id: '', model: '', thinking_level: '' };
      continue;
    }
    const conn = configured.find(c => c.id === saved?.connection_id) || defaultConn;
    if (conn) {
      const modelId = saved?.connection_id === conn.id && saved?.model ? saved.model : conn.model;
      const thinking = !managedThinking && saved?.connection_id === conn.id && saved?.thinking_level
        ? saved.thinking_level
        : '';
      roles[key] = { connection_id: conn.id, model: modelId, thinking_level: thinking };
    } else {
      roles[key] = { connection_id: '', model: '', thinking_level: '' };
    }
  }
  const engines = {};
  for (const eng of (data?.enabledEngines || [])) {
    const savedTiers = eng.tiers || {};
    engines[eng.id] = {};
    for (const { key } of tierMeta) {
      const t = savedTiers[key];
      engines[eng.id][key] = {
        model: t?.model || '',
        effort: t?.effort || '',
        when: t?.when || '',
      };
    }
  }
  const rawDeep = data?.deepDiscuss && typeof data.deepDiscuss === 'object' ? data.deepDiscuss : { mode: 'auto' };
  const deepMode = ['auto', 'off', 'chat', 'engine'].includes(rawDeep.mode) ? rawDeep.mode : 'auto';
  const deepConn = deepMode === 'chat'
    ? (configured.find(c => c.id === rawDeep.connection_id) || defaultConn)
    : defaultConn;
  const deepEngine = deepMode === 'engine'
    ? ((data?.enabledEngines || []).find(e => e.id === rawDeep.engine_id) || (data?.enabledEngines || [])[0] || null)
    : ((data?.enabledEngines || [])[0] || null);
  view.routingDraft = {
    workStyle,
    roles,
    engines,
    deepDiscuss: {
      mode: deepMode,
      connection_id: deepConn?.id || '',
      model: deepMode === 'chat' ? (rawDeep.model || deepConn?.model || '') : (deepMode === 'engine' ? (rawDeep.model || '') : ''),
      thinking_level: deepMode === 'chat' ? (rawDeep.thinking_level || '') : '',
      engine_id: deepEngine?.id || '',
      effort: deepMode === 'engine' ? (rawDeep.effort || '') : '',
    },
    autoGrantPurposeConnections: data?.autoGrantPurposeConnections !== false,
  };
}

function modelChoices(data, editor) {
  if (editor?.kind === 'codex') {
    return [...new Map([...(data.codexModels || []), ...view.choices].map(item => [item.id, item])).values()];
  }
  const preset = data.presets.find(item => item.id === editor?.provider);
  const savedConn = editor?.id ? data.connections.find(c => c.id === editor.id) : null;
  return [...new Map([...(preset?.models || []), ...(savedConn?.availableModels || []), ...view.choices].map(item => [item.id, item])).values()];
}

function editorThinkingChoices(choices, editor, selected) {
  const levels = choices.find(item => item.id === editor?.model)?.thinkingLevels
    ?? (editor?.model === selected?.model ? selected?.thinkingLevels : undefined);
  return thinkingChoices(levels, editor?.thinkingLevel);
}

export {
  connectionsOfKind, defaults, editorThinkingChoices, modelChoices, modelsForConnection,
  reconcileEditor, resolveSemanticThinkingPreview, selectTabEditor, syncRoutingDraft,
  thinkingForRole,
};
