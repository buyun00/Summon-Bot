import { supportsSearchSource } from '../services/web-search.mjs';
import { connectionModel } from '../../bot/src/agent/connections.mjs';
import { readVisionCacheByKey, visionCacheKey } from '../shared/vision-cache.mjs';

function defaultConnectionProfile(conn, dataRoot = null) {
  const kind = String(conn?.kind || '').toLowerCase();
  const webStatus = supportsSearchSource(conn, 'web') ? 'unknown' : 'unsupported';
  const xStatus = supportsSearchSource(conn, 'x') ? 'unknown' : 'unsupported';
  let resolvedApi = conn?.api || '';
  let resolvedBaseUrl = conn?.baseUrl || '';
  let vision = null;
  try {
    const effective = connectionModel(conn, { visionStatus: null });
    resolvedApi = effective.api || resolvedApi;
    resolvedBaseUrl = effective.baseUrl || resolvedBaseUrl;
    if (dataRoot) {
      vision = readVisionCacheByKey(dataRoot, visionCacheKey(conn, effective.id, resolvedApi, resolvedBaseUrl));
    }
  } catch {}
  const modalities = vision?.status === 'supported' ? ['text', 'image'] : ['text'];
  return {
    provider: conn?.provider || kind || 'unknown',
    api: resolvedApi,
    model: conn?.model || '',
    native_tools: {
      web_search: { status: webStatus, checked_at: null },
      x_search: { status: xStatus, checked_at: null },
    },
    vision: vision ? { status: vision.status, checked_at: vision.checked_at || null } : { status: 'unprobed', checked_at: null },
    input_modalities: modalities,
  };
}

export function connectionProfiles(models, connections, previous, dataRoot) {
  const nextConns = {};
  for (const conn of (connections || [])) {
    const prev = previous?.[conn.id];
    const base = defaultConnectionProfile(conn, dataRoot);
    const mergedTools = { ...base.native_tools };
    if (prev?.native_tools && typeof prev.native_tools === 'object') {
      for (const toolName of ['web_search', 'x_search']) {
        const prevTool = prev.native_tools[toolName];
        const sameModel = !prevTool?.model || !base.model || prevTool.model === base.model;
        if (prevTool && sameModel && prev.provider === base.provider && prev.api === base.api && prev.model === base.model) {
          mergedTools[toolName] = prevTool;
        }
      }
    }
    nextConns[conn.id] = {
      ...base,
      native_tools: mergedTools,
      configured: models.isConfigured(conn),
    };
  }
  return nextConns;
}

export function nativeToolRecord(entry, toolName, { model, status, error_code }) {
  const boundModel = String(model || entry.model || '').slice(0, 120);
  return {
    ...(entry.native_tools || {}),
    [toolName]: {
      status: ['supported', 'unsupported', 'unknown'].includes(status) ? status : 'unknown',
      checked_at: new Date().toISOString(),
      ...(boundModel ? { model: boundModel } : {}),
      ...(error_code ? { error_code: String(error_code).slice(0, 80) } : {}),
    },
  };
}

export function supportsCachedSearch(profile, conn, source) {
  const toolKey = source === 'x' ? 'x_search' : 'web_search';
  const cached = profile.connections?.[conn.id]?.native_tools?.[toolKey];
  if (cached?.status === 'unsupported') {
    if (!cached.model || !conn.model || cached.model === conn.model) return false;
  }
  return true;
}

export function availableSearchSources(profile) {
  const conns = Object.entries(profile.connections || {}).filter(([, c]) => c.configured !== false);
  const webCapable = conns.some(([, c]) => c.native_tools?.web_search?.status !== 'unsupported');
  const xCapable = conns.some(([, c]) => c.native_tools?.x_search?.status !== 'unsupported');
  return {
    web_search: webCapable,
    x_search: xCapable,
  };
}
