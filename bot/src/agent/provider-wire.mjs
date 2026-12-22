import { CODEX_STATIC_INSTRUCTIONS, budgetThinkingLevels, wireReasoningEffort } from './provider-settings.mjs';
import { modelConnection, officialDeepSeekCompletions, isOpenCodeGoConnection, connectionRuntime,
  supportsOpenAIRoomCache } from './connections.mjs';

function serializedReasoning(payload) {
  const fields = [['reasoning.effort', payload?.reasoning?.effort], ['reasoning_effort', payload?.reasoning_effort],
    ['output_config.effort', payload?.output_config?.effort], ['thinking', typeof payload?.thinking === 'string' ? payload.thinking : undefined]];
  const [source, topLevel] = fields.find(([, value]) => value !== undefined) || [];
  if (payload?.thinking?.type === 'disabled') return { effort: 'disabled', topLevel, source: 'thinking.type' };
  if (topLevel === undefined) {
    const toggles = [['enable_thinking', payload?.enable_thinking], ['reasoning.enabled', payload?.reasoning?.enabled],
      ['chat_template_kwargs.enable_thinking', payload?.chat_template_kwargs?.enable_thinking],
      ['chat_template_args.enable_thinking', payload?.chat_template_args?.enable_thinking]];
    const disabled = toggles.find(([, value]) => value === false);
    if (disabled) return { effort: 'disabled', topLevel, source: disabled[0] };
  }
  return { effort: topLevel, topLevel, source };
}

function hasReasoningDialect(payload) {
  return ['reasoning', 'reasoning_effort', 'thinking', 'enable_thinking', 'chat_template_kwargs', 'chat_template_args'].some(key => Object.hasOwn(payload, key));
}

function providerDefaults(payload) {
  const { reasoning, reasoning_effort, thinking, enable_thinking, output_config, ...body } = payload;
  if (output_config) {
    const { effort, ...config } = output_config;
    if (Object.keys(config).length) body.output_config = config;
  }
  for (const key of ['chat_template_kwargs', 'chat_template_args']) {
    if (body[key] && Object.hasOwn(body[key], 'enable_thinking')) {
      const { enable_thinking, ...settings } = body[key];
      body[key] = settings;
    }
  }
  return body;
}

function countWireImages(parts) {
  if (!Array.isArray(parts)) return 0;
  let count = 0;
  for (const part of parts) {
    if (['input_image', 'image_url', 'image'].includes(part?.type)) count++;
    else count += countWireImages(part?.content) + countWireImages(part?.output);
  }
  return count;
}

function roomCacheRequest(payload, roomCache) {
  if (!Array.isArray(payload?.input) || payload.prompt_cache_options?.mode === 'explicit') return null;
  const remaining = new Set([roomCache.current, roomCache.previous].filter(Boolean));
  let changed = false;
  const input = payload.input.map(message => {
    if (message?.role !== 'user' || !Array.isArray(message.content)) return message;
    const last = message.content.at(-1);
    if (last?.type !== 'input_text' || !remaining.has(last.text)) return message;
    remaining.delete(last.text);
    if (last.prompt_cache_breakpoint) return message;
    changed = true;
    return { ...message, content: [...message.content.slice(0, -1), { ...last, prompt_cache_breakpoint: { mode: 'explicit', ttl: '30m' } }] };
  });
  return {
    payload: changed ? { ...payload, input } : payload,
    throughMessageId: remaining.has(roomCache.current) ? undefined : roomCache.throughMessageId,
  };
}

export function createOnPayload({ context, onPayload, roomCache, beforeFetch, state, effectiveRequestedReasoning, deepseekThinking, openCodeGo,
  codex, responsesProtocol, completions, thinking, effort, cacheRoomHistory, recordSentWire,
  mergeNativeSearchPayload }) {
  return async (payload, model) => {
    const replacement = await onPayload?.(payload, model);
    const original = replacement ?? payload;
    let withReasoning = original;
    if (effectiveRequestedReasoning === null) withReasoning = providerDefaults(original);
    else if (responsesProtocol) withReasoning = { ...original, reasoning: { ...original.reasoning, effort } };
    else if (deepseekThinking) {
      const { reasoning_effort, ...body } = original;
      withReasoning = { ...body, thinking: { ...body.thinking, type: thinking ? 'enabled' : 'disabled' },
        ...(thinking ? { reasoning_effort: effort } : {}) };
    } else if (completions && !hasReasoningDialect(original)) withReasoning = { ...original, reasoning_effort: effort };
    const cached = cacheRoomHistory ? roomCacheRequest(withReasoning, roomCache) : null;
    let sent = cached?.payload ?? withReasoning;
    if (codex && Array.isArray(sent?.input) && typeof sent.instructions === 'string' &&
        sent.instructions.trim() && sent.instructions !== CODEX_STATIC_INSTRUCTIONS) {
      const leadingSystem = Array.isArray(context?.messages)
        ? context.messages.find(msg => msg?.role === 'system')
        : null;
      const rawSections = Array.isArray(leadingSystem?.systemSections)
        ? leadingSystem.systemSections.filter(part => typeof part === 'string' && part.trim())
        : [];
      const sanitize = text => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
      const devTexts = rawSections.length
        ? rawSections.map(sanitize)
        : [sent.instructions];
      const devMessages = devTexts.map(text => ({
        role: 'developer',
        content: [{ type: 'input_text', text }],
      }));
      sent = {
        ...sent,
        instructions: CODEX_STATIC_INSTRUCTIONS,
        input: [...devMessages, ...sent.input],
      };
    }
    if (openCodeGo && completions && Array.isArray(sent?.messages)) {
      let rewritten = false;
      const messages = sent.messages.map(msg => {
        if (msg?.role === 'assistant' && typeof msg.reasoning === 'string' && msg.reasoning.length > 0 && !msg.reasoning_content) {
          rewritten = true;
          const { reasoning: rawReasoning, ...rest } = msg;
          return { ...rest, reasoning_content: rawReasoning };
        }
        return msg;
      });
      if (rewritten) sent = { ...sent, messages };
    }
    if (state.nativeSearchActive) {
      sent = mergeNativeSearchPayload(sent);
    }
    if (state.activeSpeed?.wireParam === 'service_tier' && state.activeSpeed.wireValue) {
      sent = { ...sent, service_tier: state.activeSpeed.wireValue };
    } else if (state.activeSpeed?.wireParam === 'speed' && state.activeSpeed.wireValue) {
      sent = { ...sent, speed: state.activeSpeed.wireValue };
    } else if (state.activeSpeed?.wireParam === 'openrouter_throughput') {
      sent = { ...sent, provider: { ...(sent.provider || {}), sort: 'throughput' } };
    } else if (sent && typeof sent === 'object') {
      if (Object.hasOwn(sent, 'service_tier') && !state.activeSpeed) {
        const { service_tier: _dropTier, ...rest } = sent;
        sent = rest;
      }
      if (Object.hasOwn(sent, 'speed') && !state.activeSpeed) {
        const { speed: _dropSpeed, ...rest } = sent;
        sent = rest;
      }
    }
    state.roomCacheThroughMessageId = cached?.throughMessageId;
    if (codex && !state.beforeFetchDone) {
      await beforeFetch?.();
      state.beforeFetchDone = true;
    }
    recordSentWire(sent);
    return sent !== original ? sent : replacement;
  };
}

export function prepareWireModel({ provider, model, roomCache, requestedReasoning, streamOptions, state }) {
  const connection = modelConnection(provider.config, provider.config.connectionStore ? model.provider : undefined);
  const unsupportedLevel = requestedReasoning !== null && model.thinkingLevelMap
    && Object.hasOwn(model.thinkingLevelMap, requestedReasoning)
    && model.thinkingLevelMap[requestedReasoning] === null;
  const effectiveRequestedReasoning = unsupportedLevel ? null : requestedReasoning;
  state.failureTag = `${connection.name || connection.id} · ${model.id}${effectiveRequestedReasoning !== null ? ` · effort=${effectiveRequestedReasoning}` : ''}`;
  const deepseek = officialDeepSeekCompletions({ ...connection, model: model.id }, model.api, model.baseUrl);
  const deepseekThinking = deepseek || (model.api === 'openai-completions' && model.compat?.thinkingFormat === 'deepseek');
  const openCodeGo = isOpenCodeGoConnection(connection, model.baseUrl);
  const responses = model.api === 'openai-responses';
  const codex = model.api === 'openai-codex-responses';
  const responsesProtocol = responses || codex;
  const anthropic = model.api === 'anthropic-messages';
  const completions = model.api === 'openai-completions';
  const thinking = effectiveRequestedReasoning !== null && effectiveRequestedReasoning !== 'off';
  const useThinkingBudget = anthropic && !model.compat?.forceAdaptiveThinking && budgetThinkingLevels.has(effectiveRequestedReasoning);
  const effort = model.thinkingLevelMap?.[effectiveRequestedReasoning] ?? (effectiveRequestedReasoning === 'off' ? 'none'
    : anthropic && effectiveRequestedReasoning === 'minimal' ? 'low' : effectiveRequestedReasoning);
  // Pass named efforts through the SDK without rounding new provider levels.
  const wireModel = { ...model, reasoning: effectiveRequestedReasoning !== null || model.reasoning,
    compat: { ...model.compat, ...(responses || anthropic ? { supportsMidConvoEffort: false } : {}),
      ...(anthropic && thinking && !useThinkingBudget ? { forceAdaptiveThinking: true } : {}) },
    thinkingLevelMap: { ...model.thinkingLevelMap, low: effort, ...(effectiveRequestedReasoning === 'off' ? { off: effort } : {}) } };
  const runtime = connectionRuntime(connection, undefined, wireModel);
  const cacheRoomHistory = roomCache?.current && streamOptions.cacheRetention !== 'none' && supportsOpenAIRoomCache(connection, model);

  const reasoning = thinking ? (useThinkingBudget ? effectiveRequestedReasoning : 'low') : undefined;
  const firstProgressWaitMs = effectiveRequestedReasoning === 'off' ? 180000 : 300000;
  const streamIdleWaitMs = 120000;
  const explicitEffort = effectiveRequestedReasoning !== null && !useThinkingBudget;
  const validateReasoning = payload => {
    const result = serializedReasoning(payload);
    const disabled = effectiveRequestedReasoning === 'off' && result.effort === 'disabled';
    if (explicitEffort && result.effort !== effort && !disabled ||
        useThinkingBudget && (payload?.thinking?.type !== 'enabled' || !Number.isSafeInteger(payload.thinking.budget_tokens)))
      throw new Error(`Model ${model.id} did not serialize the configured reasoning effort ${effectiveRequestedReasoning}`);
    return result;
  };
  return { connection, unsupportedLevel, effectiveRequestedReasoning, deepseekThinking, openCodeGo, responses, codex,
  responsesProtocol, completions, thinking, effort, wireModel, runtime, cacheRoomHistory, reasoning,
  firstProgressWaitMs, streamIdleWaitMs, validateReasoning };
}

export function prepareWireHooks({ model, context, cacheSessionId, nativeSearch, state, persist, responsesProtocol, validateReasoning,
  customToolCount }) {
  state.beforeFetchDone = false;
  const recordSentWire = wire => {
    if (!wire) return;
    if (typeof wire.model === 'string' && wire.model !== model.id)
      throw new Error(`The provider serialized a different model for ${model.id}`);
    const efforts = validateReasoning(wire);
    if (context.messages?.some(msg => (msg.role === 'toolResult' || msg.role === 'user') && Array.isArray(msg.content) && msg.content.some(part => part?.type === 'image')))
      state.record.sentImageCount = countWireImages(wire.input ?? wire.messages);
    if (cacheSessionId || responsesProtocol) {
      state.record.sentPromptCacheKey = wire.prompt_cache_key ?? null;
      state.record.sentExplicitCacheBreakpoint = Array.isArray(wire.input) && wire.input.some(item =>
        Array.isArray(item?.content) && item.content.some(part => part?.prompt_cache_breakpoint?.mode === 'explicit'));
    }
    if (typeof wire.model === 'string') state.record.sentModel = wire.model;
    if (Array.isArray(wire.tools)) {
      state.record.toolNames = wire.tools.map(tool => tool.name ?? tool.function?.name ?? tool.type).filter(Boolean);
      state.record.toolCount = state.record.toolNames.length;
    }
    const limit = wire.max_tokens ?? wire.max_completion_tokens ?? wire.max_output_tokens;
    state.record.maxOutputTokens = Number.isSafeInteger(limit) ? limit : null;
    state.record.sentReasoningEffort = wireReasoningEffort(efforts.effort);
    state.record.sentReasoningEffortSource = state.record.sentReasoningEffort === null ? null : efforts.source;
    state.record.sentTopLevelReasoningEffort = wireReasoningEffort(efforts.topLevel);
    if (typeof wire.service_tier === 'string' && wire.service_tier) state.record.sentSpeed = wire.service_tier;
    else if (typeof wire.speed === 'string' && wire.speed) state.record.sentSpeed = wire.speed;
    else if (wire.provider?.sort === 'throughput') state.record.sentSpeed = 'throughput';
    persist();
  };
  state.nativeSearchActive = Boolean(nativeSearch && Array.isArray(nativeSearch.tools) && nativeSearch.tools.length);
  const hasCustomTools = (Array.isArray(context?.tools) && context.tools.length > 0) || customToolCount > 0;
  const mergeNativeSearchPayload = sent => {
    if (!state.nativeSearchActive || !sent || typeof sent !== 'object') return sent;
    const existing = Array.isArray(sent.tools) ? [...sent.tools] : [];
    const hasTool = candidate => existing.some(item =>
      item && item.type === candidate.type && (candidate.name ? item.name === candidate.name : !item.name));
    for (const entry of nativeSearch.tools) {
      if (entry?.tool && !hasTool(entry.tool)) existing.push(entry.tool);
    }
    const next = { ...sent, tools: existing };
    if (Array.isArray(nativeSearch.include) && nativeSearch.include.length) {
      const curInc = Array.isArray(sent.include) ? sent.include : [];
      next.include = [...new Set([...curInc, ...nativeSearch.include])];
    }
    return next;
  };
  return { recordSentWire, hasCustomTools, mergeNativeSearchPayload };
}
