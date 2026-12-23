import { readConnectionCatalog } from '../../bot/src/agent/connections.mjs';
import { reject } from '../platform/contract.mjs';
import { runBasicFallbackSearch } from './web-search-fallback.mjs';
import { resolveSearchSurface, evaluateToolBinding } from './search-surface.mjs';
import { executeNativeSearch } from './search-native.mjs';
import { formatUnavailableOptions } from './search-options.mjs';

export { supportsSearchSource, resolveSearchSurface } from './search-surface.mjs';
export { isVerifiedNativeToolRecord } from './web-search-protocols.mjs';

function cleanQuery(raw) {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > 500) reject('invalid_arguments', 'web_search query must be 1–500 characters');
  return s;
}

function cleanOptionalUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') reject('invalid_arguments', 'web_search url must be a string');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) reject('invalid_arguments', 'web_search url must start with http:// or https://');
  return trimmed;
}

export async function runWebSearch(platform, args = {}, context = null) {
  const query = cleanQuery(args.query);
  const source = args.source === 'x' ? 'x' : 'web';
  const url = cleanOptionalUrl(args.url);
  const recency = typeof args.recency === 'string' ? args.recency.trim().slice(0, 64) : '';
  const maxResults = Math.max(1, Math.min(10, Number.isSafeInteger(args.max_results) ? args.max_results : 5));
  const requestedConn = typeof (args.connection ?? args.connection_id) === 'string'
    ? String(args.connection ?? args.connection_id).trim()
    : '';
  const toolKey = source === 'x' ? 'x_search' : 'web_search';
  const internalEngineCall = Boolean(context?.internalEngineCall);

  let catalog;
  try { catalog = readConnectionCatalog(platform.models.path); }
  catch {
    return {
      ok: false,
      source,
      query,
      degraded: true,
      tool_executed: false,
      code: 'no_model_catalog',
      message: '未读取到宿主机模型连接目录，无法发起联网搜索。',
    };
  }

  const boundModel = context?.boundModel || null;
  const surface = resolveSearchSurface(platform, {
    connectionId: boundModel?.connection_id || null,
    modelId: boundModel?.model_id || null,
    thinkingLevel: boundModel?.thinking_level ?? null,
    hasCustomTools: false,
    catalog,
  });
  const selection = selectSearchConnection({ catalog, toolKey, requestedConn, platform, boundModel, source, query, surface, internalEngineCall });
  if (selection.ok === false) return selection;
  const { targetConn, targetModelId } = selection;

  // If no explicit connection was pinned, evaluate the bound model's native search capability.
  const targetEvaluation = targetConn
    ? evaluateToolBinding(targetConn, targetModelId, source, {
        profile: platform.capabilityProfile?.refreshConnections?.({ write: false }) || { connections: {} },
        searchRouting: catalog.searchRouting || {},
        hasCustomTools: false,
      })
    : null;

  const blocked = checkSearchRouting({ requestedConn, targetEvaluation, source, internalEngineCall, surface, query, targetConn, targetModelId, toolKey });
  if (blocked) return blocked;

  // If current bound connection+model has a usable native search adapter, run isolated native search on it ONLY.
  if (targetConn && targetEvaluation?.usable && targetEvaluation.adapterObject) {
    return await executeNativeSearch({ targetEvaluation, url, platform, targetConn, source, query, targetModelId, recency, maxResults, context, toolKey, surface, internalEngineCall, requestedConn });
  }

  // Work engines calling host internal native-search MUST NEVER trigger engine re-dispatch or basic fallback recursion.
  return await searchWithoutAdapter({ internalEngineCall, source, surface, targetEvaluation, targetModelId, query, targetConn, toolKey, url, maxResults, context });
}

function selectSearchConnection({ catalog, toolKey, requestedConn, platform, boundModel, source, query, surface, internalEngineCall }) {
  const configured = (catalog.connections || []).filter(conn => platform.models.isConfigured(conn));
  const routingRule = catalog.searchRouting?.[toolKey] || {};
  const disableSet = new Set(Array.isArray(routingRule.disable) ? routingRule.disable : []);

  let targetConn = null;
  let targetModelId = null;

  if (requestedConn) {
    targetConn = configured.find(c => c.id === requestedConn) || null;
    if (!targetConn) {
      const nameMatches = configured.filter(c => c.name?.toLowerCase() === requestedConn.toLowerCase());
      if (nameMatches.length > 1) {
        return {
          ok: false,
          source,
          query,
          requested_connection: requestedConn,
          degraded: true,
          tool_executed: false,
          code: 'ambiguous_connection',
          message: `存在多个同名连接「${requestedConn}」，为避免误扣错账号已停止调用，请改用精确的 connection ID。`,
          matched_connections: nameMatches.map(c => ({ id: c.id, name: c.name, kind: c.kind, model: c.model })),
        };
      }
      targetConn = nameMatches[0] || null;
    }
    if (!targetConn) {
      return {
        ok: false,
        source,
        query,
        requested_connection: requestedConn,
        degraded: true,
        tool_executed: false,
        code: 'connection_not_found',
        message: `未找到已配置的模型连接「${requestedConn}」，已按要求直接返回、未自动切换其他账号。`,
        ...formatUnavailableOptions(surface, { internalEngineCall }),
      };
    }
    if (disableSet.has(targetConn.id)) {
      return {
        ok: false,
        source,
        query,
        provider_connection_id: targetConn.id,
        provider_connection_name: targetConn.name,
        degraded: true,
        tool_executed: false,
        code: 'blocked_by_search_routing',
        message: `指定连接「${targetConn.name}」（${targetConn.id}）已在搜索路由 searchRouting.${toolKey}.disable 中禁用；已遵守用户禁用设置，未执行调用或切换其他账号。如需放行请通过 summon_manage_settings({ action: "set_model_routing", search_routing: ... }) 调整。`,
        ...formatUnavailableOptions(surface, { internalEngineCall }),
      };
    }
    targetModelId = (boundModel?.connection_id === targetConn.id && boundModel?.model_id)
      ? boundModel.model_id
      : targetConn.model;
  } else {
    // Strictly bind to the current turn's connection & model — NEVER iterate over other accounts!
    const currentId = surface.current_model.connection_id;
    targetConn = currentId ? configured.find(c => c.id === currentId) || null : null;
    targetModelId = surface.current_model.model_id || targetConn?.model || null;
  }
  return { targetConn, targetModelId };
}

function checkSearchRouting({ requestedConn, targetEvaluation, source, internalEngineCall, surface, query, targetConn, targetModelId, toolKey }) {
  if (requestedConn && (!targetEvaluation || !targetEvaluation.usable)) {
    const reasonCode = targetEvaluation?.mode === 'no_adapter'
      ? 'adapter_unavailable'
      : targetEvaluation?.mode === 'temporarily_unavailable'
        ? 'temporarily_unavailable'
        : targetEvaluation?.mode === 'unsupported'
          ? 'connection_unsupported'
          : 'search_unavailable';
    return {
      ok: false,
      source,
      query,
      provider_connection_id: targetConn.id,
      provider_connection_name: targetConn.name,
      model: targetModelId,
      degraded: true,
      tool_executed: false,
      code: reasonCode,
      capability_status: targetEvaluation?.status || 'unknown',
      ...(targetEvaluation?.availability ? { availability: targetEvaluation.availability } : {}),
      ...(targetEvaluation?.cooldown_until ? { cooldown_until: targetEvaluation.cooldown_until } : {}),
      message: reasonCode === 'adapter_unavailable'
        ? `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）本机暂未实现该协议的原生 ${toolKey} 适配器（能力状态保持未知）；已直接返回，未静默切换其他账号。`
        : reasonCode === 'temporarily_unavailable'
          ? `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）当前处于临时不可用冷却期（${targetEvaluation.availability}${targetEvaluation.availability_error ? `：${targetEvaluation.availability_error}` : ''}，预计冷却至 ${targetEvaluation.cooldown_until}）；已保留原有能力状态并直接返回，未静默切换其他账号。`
          : `指定连接「${targetConn.name}」（${targetConn.id} / ${targetModelId}）不支持原生 ${toolKey}；已直接返回，未静默切换其他账号。`,
      ...formatUnavailableOptions(surface, { internalEngineCall }),
    };
  }

  // Current bound connection is disabled by user searchRouting.
  // If basic fallback is explicitly eligible (source === 'web', not internalEngineCall, zero work engines, fallback not disabled),
  // fall through cleanly to basic fallback so resolveSearchSurface and runWebSearch stay strictly aligned.
  if (!requestedConn && targetEvaluation?.mode === 'disabled' && !(source === 'web' && !internalEngineCall && surface.basic_fallback.eligible)) {
    return {
      ok: false,
      source,
      query,
      provider_connection_id: targetConn.id,
      provider_connection_name: targetConn.name,
      model: targetModelId,
      degraded: true,
      tool_executed: false,
      code: 'blocked_by_search_routing',
      message: `当前绑定连接「${targetConn.name}」（${targetConn.id}）已在 searchRouting.${toolKey}.disable 中禁用；已遵守用户设置，未自动切换到其他账号。${!internalEngineCall && surface.dispatchable_work_engines.length ? '可直接派发已启用的工作引擎联网查证。' : ''}`,
      ...formatUnavailableOptions(surface, { internalEngineCall }),
    };
  }
}

async function searchWithoutAdapter({ internalEngineCall, source, surface, targetEvaluation, targetModelId, query, targetConn, toolKey, url, maxResults, context }) {
  if (internalEngineCall) {
    return {
      ok: false,
      source,
      query,
      ...(targetConn ? { provider_connection_id: targetConn.id, provider_connection_name: targetConn.name, model: targetModelId } : {}),
      degraded: true,
      tool_executed: false,
      code: 'native_search_unavailable',
      message: `宿主当前聊天连接不支持原生 ${toolKey}；工作引擎应直接使用自身的搜索、网页读取或命令行工具，禁止经宿主入口再次派工。`,
      ...(surface.other_search_connections.length ? { other_search_connections: surface.other_search_connections } : {}),
    };
  }

  // Basic keyless fallback: strictly ONLY for source:"web" when current model has no native search AND zero dispatchable work engines exist!
  if (source === 'web' && surface.basic_fallback.eligible) {
    return await runBasicFallbackSearch({
      query,
      url,
      maxResults,
      signal: context?.signal || null,
    });
  }

  // Current model has no usable native search, and either work engines are available or source is 'x'.
  const hasEngines = surface.dispatchable_work_engines.length > 0;
  const engineNames = surface.dispatchable_work_engines.map(e => e.id).join(' / ');
  const isTempUnavailable = targetEvaluation?.mode === 'temporarily_unavailable';
  const reasonDetail = isTempUnavailable
    ? `当前处于临时不可用冷却期：${targetEvaluation.availability}${targetEvaluation.cooldown_until ? `，预计至 ${targetEvaluation.cooldown_until}` : ''}`
    : targetEvaluation?.mode === 'no_adapter'
      ? '本机缺少该协议适配器，能力保持未知'
      : '不支持或未配置';
  const message = source === 'x'
    ? (hasEngines
        ? `当前聊天模型「${targetModelId || '未绑定'}」原生 x_search 暂不可用（${reasonDetail}）；可直接派发已启用的工作引擎（${engineNames}）查证，或仅在用户授权时显式指定支持 X 搜索的连接（connection）。`
        : `当前聊天模型原生 x_search 暂不可用（${reasonDetail}），且本机无可用工作引擎（基础公开网页搜索不可替代 X 原帖检索）；请接入 Grok/xAI 连接、等待恢复或启用相应工作引擎。`)
    : (hasEngines
        ? `当前聊天模型「${targetModelId || '未绑定'}」无可用原生 web_search（${reasonDetail}）；本机已启用工作引擎（${engineNames}）默认可直接承接联网任务，请直接调用 open_session 派工，勿尝试基础兜底或静默消费其他账号。`
        : `当前聊天模型无可用原生 web_search（${reasonDetail}），且本机无可用工作引擎或基础搜索已禁用，当前无法联网，请如实告知用户并引导配置支持搜索的模型或工作引擎。`);

  return {
    ok: false,
    source,
    query,
    ...(targetConn ? { provider_connection_id: targetConn.id, provider_connection_name: targetConn.name, model: targetModelId } : {}),
    degraded: true,
    tool_executed: false,
    code: isTempUnavailable
      ? 'temporarily_unavailable'
      : targetEvaluation?.mode === 'no_adapter'
        ? 'adapter_unavailable'
        : 'search_unavailable',
    capability_status: targetEvaluation?.status || 'unknown',
    ...(targetEvaluation?.availability ? { availability: targetEvaluation.availability } : {}),
    ...(targetEvaluation?.cooldown_until ? { cooldown_until: targetEvaluation.cooldown_until } : {}),
    message,
    ...formatUnavailableOptions(surface, { internalEngineCall }),
  };
}
