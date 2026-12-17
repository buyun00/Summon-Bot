import { connectionModel, modelConnection, readConnectionCatalog, resolveBotModelSelection, resolveSemanticThinkingLevel } from './connections.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';

function selectedConnection(config, selection, purpose) {
  const resolved = config.connectionStore && selection && (selection.mode || !selection.connection_id)
    ? resolveBotModelSelection(readConnectionCatalog(config.connectionStore), selection, purpose)
    : selection;
  if (typeof resolved?.connection_id !== 'string' || !resolved.connection_id)
    throw runtimeFailure('connection_unconfigured', 'An explicit model connection is required', 409);
  const current = modelConnection(config, resolved.connection_id);
  const model = resolved.id ?? current.model;
  const thinkingLevel = resolved.thinking_level !== undefined ? resolved.thinking_level : (current.thinkingLevel ?? null);
  return {
    ...current,
    model,
    thinkingLevel,
    userThinkingLevel: resolved.user_thinking_level ?? null,
    policyThinkingLevel: resolved.policy_thinking_level ?? null,
  };
}

// Bind the actual model and routing facts. Credential material remains in the host catalog.
export function bindModel(config, selection, purpose = 'conversation') {
  if (!selection) throw runtimeFailure('connection_unconfigured', 'An explicit model connection is required', 409);
  const connection = selectedConnection(config, selection, purpose);
  const model = connectionModel(connection);
  if ((purpose === 'conversation' || purpose === 'deep_discuss' || purpose === 'pi_session') && model.visionStatus === 'unsupported') {
    throw runtimeFailure(
      'vision_unsupported_for_chat',
      `当前${purpose === 'pi_session' ? ' Pi 工作会话' : purpose === 'deep_discuss' ? '深度方案讨论' : '主聊天'}模型「${model.id}」实测不支持看图，已按多模态门禁停止盲跑，请在模型设置中更换支持看图的模型。`,
      422,
    );
  }
  return {
    connection_id: connection.id, model_id: model.id, provider: connection.provider ?? null,
    kind: connection.kind, api: model.api, base_url: model.baseUrl ?? null,
    reasoning: connection.reasoning !== false, thinking_level: connection.thinkingLevel,
    ...(connection.userThinkingLevel !== null ? { user_thinking_level: connection.userThinkingLevel } : {}),
    ...(connection.policyThinkingLevel !== null ? { policy_thinking_level: connection.policyThinkingLevel } : {}),
    context_window: model.contextWindow,
    max_tokens: model.maxTokens, output_token_limit: model.outputTokenLimit,
  };
}

export function lowestThinkingLevel(model) {
  if (!model?.reasoning) return 'off';
  if (Array.isArray(model.thinkingLevels) && model.thinkingLevels.length) {
    return resolveSemanticThinkingLevel(model.thinkingLevels, 'lowest', { fallbackLevel: 'off', reasoning: true }) || 'off';
  }
  const map = model.thinkingLevelMap;
  if (map && typeof map === 'object') {
    const supported = Object.entries(map).filter(([, mapped]) => mapped !== null).map(([level]) => level);
    if (supported.length) {
      return resolveSemanticThinkingLevel(supported, 'lowest', { fallbackLevel: 'off', reasoning: true }) || 'off';
    }
  }
  return 'off';
}

export function auxiliaryOutputBudget(model, { targetOutputTokens = 1024, reasoningHeadroom = 4096, cap = 32768, reasoning = null } = {}) {
  const level = reasoning ?? model?.thinkingLevel ?? lowestThinkingLevel(model);
  const needsReasoningHeadroom = Boolean(model?.reasoning) && level !== 'off';
  const headroom = needsReasoningHeadroom
    ? (['high', 'xhigh', 'max'].includes(level) ? Math.max(reasoningHeadroom, 12288) : reasoningHeadroom)
    : 0;
  const desired = Math.max(256, Math.floor(targetOutputTokens + headroom));
  const modelCeiling = Math.min(
    model?.maxTokens || desired,
    model?.outputTokenLimit || model?.maxTokens || desired,
    Math.max(1024, Math.floor((model?.contextWindow || 64000) * 0.25)),
  );
  return Math.max(128, Math.min(modelCeiling, Math.max(targetOutputTokens, cap), desired));
}

export function boundModel(config, binding) {
  const connection = modelConnection(config, binding.connection_id);
  const actual = connectionModel({ ...connection, model: binding.model_id, reasoning: binding.reasoning,
    thinkingLevel: binding.thinking_level, contextWindow: binding.context_window, maxTokens: binding.max_tokens });
  if (connection.kind !== binding.kind || (connection.provider ?? null) !== binding.provider ||
      actual.api !== binding.api || (actual.baseUrl ?? null) !== binding.base_url) {
    throw runtimeFailure('model_binding_changed', 'The bound model connection is no longer available for this execution', 403);
  }
  return {
    ...actual,
    // #7: Expose bound thinkingLevel directly on the model object so fast_read / peer_watch / auxiliaryOutputBudget read the exact bound effort!
    thinkingLevel: binding.thinking_level ?? null,
    maxTokens: binding.max_tokens,
    outputTokenLimit: binding.output_token_limit,
    ...(binding.user_thinking_level !== undefined ? { user_thinking_level: binding.user_thinking_level } : {}),
    ...(binding.policy_thinking_level !== undefined ? { policy_thinking_level: binding.policy_thinking_level } : {}),
  };
}
