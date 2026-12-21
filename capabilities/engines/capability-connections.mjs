import { connectionModel } from '../../bot/src/agent/connections.mjs';
import { readVisionCacheByKey, visionCacheKey } from '../shared/vision-cache.mjs';
import { isVerifiedNativeToolRecord, resolveEffectiveConnectionEndpoint, resolveNativeSearchAdapter } from '../services/web-search-protocols.mjs';

function credentialFingerprint(conn) {
  if (!conn) return '';
  if (conn.allowNoKey === true) return 'keyless';
  if (conn.authMode === 'codex-local' || conn.authMode === 'grok-local') return `${conn.authMode}:${conn.authFile || ''}:${conn.authScope || ''}`;
  return String(conn.credentialId || conn.apiKeyEnv || conn.authMode || 'default');
}

export function defaultToolRecord(conn, modelId, toolName, { verifiedSupported = false } = {}) {
  const source = toolName === 'x_search' ? 'x' : 'web';
  const eff = resolveEffectiveConnectionEndpoint(conn, modelId);
  const adapter = resolveNativeSearchAdapter(conn, eff.modelId, source, { verifiedSupported });
  const status = !adapter && source === 'x' ? 'unsupported' : 'unknown';
  const method = !adapter ? 'none' : (adapter.mode === 'isolated_only' ? 'isolated' : 'inline');
  const inlineWithTools = !adapter
    ? 'unsupported'
    : adapter.requiresThinkingForInlineWithTools
      ? 'requires_thinking'
      : adapter.mode === 'isolated_only'
        ? 'unsupported'
        : 'unknown';
  return {
    status,
    method,
    adapter: adapter?.id || null,
    inline_with_tools: inlineWithTools,
    availability: 'unknown',
    evidence: adapter ? 'none' : 'no_adapter',
    model: eff.modelId || '',
    api: eff.api || '',
    base_url: eff.baseUrl || '',
    checked_at: null,
  };
}

function defaultConnectionProfile(conn, dataRoot = null) {
  const eff = resolveEffectiveConnectionEndpoint(conn, conn?.model);
  let vision = null;
  try {
    const effective = connectionModel(conn, { visionStatus: null });
    if (dataRoot) {
      vision = readVisionCacheByKey(dataRoot, visionCacheKey(conn, effective.id, eff.api, eff.baseUrl));
    }
  } catch {}
  const modalities = vision?.status === 'supported' ? ['text', 'image'] : ['text'];
  const defaultModel = eff.modelId || '';
  const webDefault = defaultToolRecord(conn, defaultModel, 'web_search');
  const xDefault = defaultToolRecord(conn, defaultModel, 'x_search');
  const modelTools = defaultModel
    ? { [defaultModel]: { web_search: webDefault, x_search: xDefault } }
    : {};
  return {
    kind: eff.kind || 'api',
    provider: conn?.provider || eff.kind || 'unknown',
    api: eff.api,
    base_url: eff.baseUrl,
    auth_mode: conn?.authMode || (conn?.kind === 'api' ? 'api_key' : 'oauth'),
    credential_fingerprint: credentialFingerprint(conn),
    model: defaultModel,
    model_tools: modelTools,
    native_tools: {
      web_search: webDefault,
      x_search: xDefault,
    },
    vision: vision ? { status: vision.status, checked_at: vision.checked_at || null } : { status: 'unprobed', checked_at: null },
    input_modalities: modalities,
  };
}

function isSameConnectionIdentity(prev, base) {
  if (!prev || typeof prev !== 'object') return false;
  if (prev.kind && prev.kind !== base.kind) return false;
  if (prev.provider !== base.provider) return false;
  if (prev.api !== base.api) return false;
  if (prev.base_url !== undefined && prev.base_url !== base.base_url) return false;
  if (prev.auth_mode !== undefined && prev.auth_mode !== base.auth_mode) return false;
  if (prev.credential_fingerprint !== undefined && prev.credential_fingerprint !== base.credential_fingerprint) return false;
  return true;
}

function mergeCachedTool(baseTool, prevTool) {
  if (!prevTool || typeof prevTool !== 'object') return baseTool;
  // If an adapter is now available where previously there was none (or vice versa), discard stale 'no_adapter' record.
  if (baseTool.adapter && prevTool.evidence === 'no_adapter') return baseTool;
  if (!baseTool.adapter && prevTool.adapter) return baseTool;
  if (prevTool.api && baseTool.api && prevTool.api !== baseTool.api) return baseTool;
  if (prevTool.base_url && baseTool.base_url && prevTool.base_url !== baseTool.base_url) return baseTool;
  const merged = {
    ...baseTool,
    ...(prevTool.status && ['supported', 'unsupported', 'unknown'].includes(prevTool.status) ? { status: prevTool.status } : {}),
    ...(prevTool.method && ['inline', 'isolated', 'none'].includes(prevTool.method) ? { method: prevTool.method } : {}),
    ...(prevTool.inline_with_tools ? { inline_with_tools: prevTool.inline_with_tools } : {}),
    ...(prevTool.availability ? { availability: prevTool.availability } : {}),
    ...(prevTool.availability_error ? { availability_error: prevTool.availability_error } : {}),
    ...(prevTool.availability_at ? { availability_at: prevTool.availability_at } : {}),
    ...(prevTool.evidence ? { evidence: prevTool.evidence } : {}),
    ...(prevTool.error_code ? { error_code: prevTool.error_code } : {}),
    ...(prevTool.checked_at ? { checked_at: prevTool.checked_at } : {}),
  };
  // Do not carry forward legacy heuristic unsupported records that had no checked_at or evidence when an adapter exists now!
  if (baseTool.adapter && merged.status === 'unsupported' && !prevTool.checked_at && !prevTool.evidence) {
    return baseTool;
  }
  return merged;
}

export function connectionProfiles(models, connections, previous, dataRoot) {
  const nextConns = {};
  for (const conn of (connections || [])) {
    const prev = previous?.[conn.id];
    const base = defaultConnectionProfile(conn, dataRoot);
    const configured = models.isConfigured(conn);
    const sameIdentity = configured && isSameConnectionIdentity(prev, base);
    const nextModelTools = { ...base.model_tools };

    if (sameIdentity) {
      // Preserve verified/observed per-model tool records for ALL models used under this connection (e.g. roleRouting models).
      if (prev.model_tools && typeof prev.model_tools === 'object') {
        for (const [modelKey, prevPair] of Object.entries(prev.model_tools)) {
          if (!modelKey || !prevPair || typeof prevPair !== 'object') continue;
          const pair = {};
          for (const toolName of ['web_search', 'x_search']) {
            const prevRec = prevPair[toolName];
            const verifiedSupported = isVerifiedNativeToolRecord(prevRec);
            const baseTool = defaultToolRecord(conn, modelKey, toolName, { verifiedSupported });
            pair[toolName] = mergeCachedTool(baseTool, prevRec);
          }
          nextModelTools[modelKey] = pair;
        }
      }
      // Migrate legacy top-level native_tools if checked_at was set and model matches.
      if (prev.native_tools && typeof prev.native_tools === 'object') {
        for (const toolName of ['web_search', 'x_search']) {
          const prevTool = prev.native_tools[toolName];
          const targetModel = prevTool?.model || prev.model || base.model;
          if (!prevTool || !targetModel) continue;
          if (!prev.model_tools?.[targetModel]?.[toolName]) {
            const verifiedSupported = isVerifiedNativeToolRecord(prevTool);
            const baseTool = defaultToolRecord(conn, targetModel, toolName, { verifiedSupported });
            nextModelTools[targetModel] = {
              ...(nextModelTools[targetModel] || {
                web_search: defaultToolRecord(conn, targetModel, 'web_search'),
                x_search: defaultToolRecord(conn, targetModel, 'x_search'),
              }),
              [toolName]: mergeCachedTool(baseTool, prevTool),
            };
          }
        }
      }
    }

    const defaultPair = base.model && nextModelTools[base.model]
      ? nextModelTools[base.model]
      : base.native_tools;

    nextConns[conn.id] = {
      ...base,
      model_tools: nextModelTools,
      native_tools: {
        web_search: defaultPair.web_search,
        x_search: defaultPair.x_search,
      },
      configured,
    };
  }
  return nextConns;
}

export function applyNativeToolUpdate(entry, toolName, patch = {}, conn = null) {
  const nowIso = new Date().toISOString();
  const boundModel = String(patch.model || entry.model || '').slice(0, 120);
  const existingPair = (boundModel && entry.model_tools?.[boundModel]) || {};
  const priorTool = existingPair[toolName]
    || (boundModel === entry.model ? entry.native_tools?.[toolName] : null);
  const verifiedSupported = isVerifiedNativeToolRecord(patch) || isVerifiedNativeToolRecord(priorTool);
  const defaultWithMeta = conn ? defaultToolRecord(conn, boundModel, toolName, { verifiedSupported }) : null;
  const existingTool = priorTool
    || defaultWithMeta
    || {
      status: 'unknown',
      method: 'none',
      adapter: null,
      inline_with_tools: 'unknown',
      availability: 'unknown',
      evidence: 'none',
      model: boundModel,
      api: entry.api || '',
      base_url: entry.base_url || '',
      checked_at: null,
    };
  const resolvedAdapterPatch = (!existingTool.adapter && defaultWithMeta?.adapter && patch.adapter === undefined)
    ? {
        adapter: defaultWithMeta.adapter,
        ...(existingTool.method === 'none' ? { method: defaultWithMeta.method } : {}),
        ...(existingTool.inline_with_tools === 'unsupported' ? { inline_with_tools: defaultWithMeta.inline_with_tools } : {}),
      }
    : {};

  const nextTool = {
    ...existingTool,
    ...resolvedAdapterPatch,
    ...(patch.status && ['supported', 'unsupported', 'unknown'].includes(patch.status) ? { status: patch.status } : {}),
    ...(patch.method && ['inline', 'isolated', 'none'].includes(patch.method) ? { method: patch.method } : {}),
    ...(patch.adapter !== undefined ? { adapter: patch.adapter } : {}),
    ...(patch.inline_with_tools && ['unknown', 'supported', 'unsupported', 'requires_thinking'].includes(patch.inline_with_tools)
      ? { inline_with_tools: patch.inline_with_tools }
      : {}),
    ...(patch.availability ? { availability: patch.availability, availability_at: nowIso } : {}),
    ...(patch.availability === 'available' ? { availability_error: undefined } : {}),
    ...(patch.availability_error ? { availability_error: String(patch.availability_error).slice(0, 160), availability_at: nowIso } : {}),
    ...(patch.evidence ? { evidence: patch.evidence } : {}),
    ...(patch.error_code ? { error_code: String(patch.error_code).slice(0, 80) } : {}),
    ...(patch.status === 'supported' ? { error_code: undefined } : {}),
    ...(boundModel ? { model: boundModel } : {}),
    ...(patch.api ? { api: patch.api } : {}),
    ...(patch.base_url ? { base_url: patch.base_url } : {}),
    checked_at: nowIso,
  };
  if (nextTool.availability_error === undefined) delete nextTool.availability_error;
  if (nextTool.error_code === undefined) delete nextTool.error_code;

  const nextModelTools = { ...(entry.model_tools || {}) };
  if (boundModel) {
    nextModelTools[boundModel] = {
      ...(nextModelTools[boundModel] || {}),
      [toolName]: nextTool,
    };
  }
  const nextNativeTools = { ...(entry.native_tools || {}) };
  if (!boundModel || boundModel === entry.model) {
    nextNativeTools[toolName] = nextTool;
  }

  return {
    ...entry,
    model_tools: nextModelTools,
    native_tools: nextNativeTools,
  };
}

export function nativeToolRecord(entry, toolName, patch = {}) {
  return applyNativeToolUpdate(entry, toolName, patch).native_tools;
}

export function supportsCachedSearch(profile, conn, source = 'web', modelId = null) {
  const toolKey = source === 'x' ? 'x_search' : 'web_search';
  const effModel = modelId || conn?.model || '';
  const entry = profile?.connections?.[conn?.id];
  const cached = (effModel && entry?.model_tools?.[effModel]?.[toolKey]) || entry?.native_tools?.[toolKey];
  if (cached?.status === 'unsupported') {
    if (!cached.model || !effModel || cached.model === effModel) return false;
  }
  return true;
}

export function availableSearchSources(profile) {
  const conns = Object.entries(profile.connections || {}).filter(([, c]) => c.configured !== false);
  const toolUsable = (c, toolKey) => {
    const rec = c.native_tools?.[toolKey];
    if (rec && rec.adapter && rec.status !== 'unsupported') return true;
    for (const pair of Object.values(c.model_tools || {})) {
      const mRec = pair?.[toolKey];
      if (mRec && mRec.adapter && mRec.status !== 'unsupported') return true;
    }
    return false;
  };
  return {
    web_search: conns.some(([, c]) => toolUsable(c, 'web_search')),
    x_search: conns.some(([, c]) => toolUsable(c, 'x_search')),
  };
}
