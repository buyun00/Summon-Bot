import { getCurrentTools, normalizeContext } from '@earendil-works/pi-ai';
import { boundModel } from './model.mjs';
import { contextTokens } from '../context/projection.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';
import { inboundAttachments, injectInboundImages, injectReadImages } from './model-images.mjs';
import { asError } from './tool-invocation.mjs';
import { eggbotRole } from '../../../capabilities/bot-management/roles.mjs';
import { resolveSearchSurface } from '../../../capabilities/services/web-search.mjs';

function usageRoom(engine, job, currentInboundEvents) {
  const inboundRoomId = () => {
    const candidates = Array.isArray(currentInboundEvents) && currentInboundEvents.length
      ? currentInboundEvents
      : (() => {
          const runRec = job.inbox.run(job.runId);
          const ids = [...new Set([...(runRec?.injected_event_ids || []), ...(runRec?.pending_event_ids || [])])];
          return ids.map(id => job.inbox.event(id)).filter(Boolean);
        })();
    for (const ev of candidates) {
      if (typeof ev?.roomId === 'string' && ev.roomId) return ev.roomId;
      if (ev?.space?.kind === 'room' && typeof ev.space.id === 'string' && ev.space.id) return ev.space.id;
      if (typeof ev?.origin_room?.id === 'string' && ev.origin_room.id) return ev.origin_room.id;
    }
    return null;
  };
  return job.conversation.space?.kind === 'room'
    ? job.conversation.space.id
    : (job.conversation.origin_room?.id
      || (job.conversation.session_id
        ? engine.platform.executions.record({ kind: 'session', id: job.conversation.session_id })?.origin_room?.id
        : null)
      || inboundRoomId()
      || null);
}

async function beforeModelFetch(engine, job, streamSignal, view, images, inject, onBeforeFetchError) {
  try {
    streamSignal.throwIfAborted();
    await job.checkInstallation();
    job.check();
    if ((await job.view()).view_revision !== view.view_revision)
      throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
    job.check();
    streamSignal.throwIfAborted();
    const currentModel = boundModel(engine.model, job.binding.model);
    if (images.length) {
      const current = engine.platform.context(job.context());
      if (!currentModel.input.includes('image')) {
        throw runtimeFailure('access_changed', 'The image input capability changed before model transport', 409);
      }
      for (const imgResult of images) {
        const stillValid = await engine.platform.files.verifyModelImage(imgResult, current);
        if (!stillValid) {
          throw runtimeFailure('access_changed', 'The image input or File revision changed before model transport', 409);
        }
      }
    }
    inject?.();
  } catch (error) {
    onBeforeFetchError?.(error);
    throw error;
  }
}

export async function streamModel(engine, job, model, context, { inject, neededView, onBeforeFetchError, currentInboundEvents = [], ...options }, maxTokens, purpose) {
  await job.checkInstallation();
  job.check();
  const origin = job.context().origin;
  const view = await job.view();
  if (neededView && neededView !== view.view_revision)
    throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
  const estimate = contextTokens(context.messages || []);
  const images = [];
  const platformCtx = engine.platform.context(job.context());
  const resizeOpts = model.inputLimits?.images?.resize || {};
  const liveBound = boundModel(engine.model, job.binding.model);
  if ((purpose === 'conversation' || purpose === 'deep_discuss' || purpose === 'pi_session') && liveBound.visionStatus === 'unsupported') {
    throw runtimeFailure(
      'vision_unsupported_for_chat',
      `当前${purpose === 'pi_session' ? ' Pi 工作会话' : purpose === 'deep_discuss' ? '深度方案讨论' : '主聊天'}模型「${liveBound.id}」已确认不支持看图，拒绝继续纯文本盲跑，请在模型设置中更换支持多模态的模型。`,
      422,
    );
  }
  const allowImageInput = Array.isArray(liveBound.input) && liveBound.input.includes('image');

  let workingMessages = context.messages || [];
  if (allowImageInput && (purpose === 'conversation' || purpose === 'deep_discuss' || purpose === 'pi_session') && Array.isArray(currentInboundEvents) && currentInboundEvents.length) {
    const attachments = inboundAttachments(engine, currentInboundEvents);
    if (attachments.size) {
      workingMessages = await injectInboundImages(engine, workingMessages, attachments, images, platformCtx, resizeOpts);
    }
  }
  if (workingMessages.some(msg => msg.role === 'toolResult' && msg.details?.content_status === 'image')) {
    workingMessages = await injectReadImages(engine, job, workingMessages, images, platformCtx, resizeOpts, { allowImageInput });
  }
  if (workingMessages !== context.messages) {
    context = { ...context, messages: workingMessages };
  }
  const reserveTokens = Math.max(0, Math.floor(estimate) + (Number.isSafeInteger(maxTokens) && maxTokens > 0 ? maxTokens : 0));
  const lease = engine.platform.acquireModel(job.context(), { reserve_tokens: reserveTokens });
  const usageRoomId = usageRoom(engine, job, currentInboundEvents);
  const isChatMainPurpose = purpose === 'conversation' || purpose === 'deep_discuss';
  const streamController = isChatMainPurpose ? new AbortController() : null;
  const streamSignal = streamController ? AbortSignal.any([job.signal, streamController.signal]) : job.signal;
  if (streamController) job.activeStream = { controller: streamController };
  let heartbeatTimer = null;
  if (purpose === 'deep_discuss' && typeof job.onThinkingHeartbeat === 'function') {
    heartbeatTimer = setInterval(() => {
      if (!streamSignal.aborted) {
        try { job.onThinkingHeartbeat(); } catch {}
      }
    }, 20_000);
    heartbeatTimer.unref?.();
  }
  const clearActiveStream = () => {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (streamController && job.activeStream?.controller === streamController) job.activeStream = null;
  };
  try {
    const requestedEffort = options.reasoning !== undefined ? options.reasoning : job.binding.model.thinking_level;
    const policyEffort = options.policyEffort ?? job.binding.model.policy_thinking_level ?? job.binding.model.thinking_level ?? null;
    const userRequestedEffort = options.userRequestedEffort ?? job.binding.model.user_thinking_level ?? null;
    let nativeSearch = null;
    const isEggBot = (job.binding?.built_in_role?.id || 'default') === eggbotRole;
    if (!isEggBot && (purpose === 'conversation' || purpose === 'deep_discuss' || purpose === 'pi_session') && options.disableInlineNativeSearch !== true) {
      try {
        const hasCustomTools = (Array.isArray(context?.tools) && context.tools.length > 0)
          || getCurrentTools(normalizeContext(context).messages).length > 0;
        const searchSurface = resolveSearchSurface(engine.platform, {
          connectionId: job.binding.model.connection_id,
          modelId: model.id,
          thinkingLevel: requestedEffort,
          hasCustomTools,
          purpose,
        });
        if (searchSurface.inline_native.active) {
          const boundConnId = job.binding.model.connection_id;
          const startGen = engine.platform.capabilityProfile?.connectionGeneration?.(boundConnId) ?? 0;
          const isStillFresh = id => {
            try {
              if ((engine.platform.capabilityProfile?.connectionGeneration?.(id) ?? 0) !== startGen) return false;
              const cat = engine.platform.models?.catalog?.();
              const live = cat?.connections?.find(c => c.id === id);
              return Boolean(live && engine.platform.models?.isConfigured?.(live));
            } catch {
              return false;
            }
          };
          nativeSearch = {
            tools: searchSurface.inline_native.tools,
            include: searchSurface.inline_native.include,
            isFresh: isStillFresh,
            onObserved: ({ connectionId, modelId, api, baseUrl, toolKey, adapter, hasCustomTools: turnHasCustomTools, evidence }) => {
              if (!isStillFresh(connectionId)) return;
              if (evidence?.tool_error || evidence?.tool_execution_status === 'error') {
                engine.platform.capabilityProfile?.markConnectionNativeTool?.(connectionId, toolKey, {
                  model: modelId,
                  api,
                  base_url: baseUrl,
                  adapter,
                  availability: 'unknown',
                  availability_error: String(evidence.tool_error || 'search_tool_error').slice(0, 140),
                });
                return;
              }
              if (evidence?.tool_execution_status !== 'completed') return;
              engine.platform.capabilityProfile?.markConnectionNativeTool?.(connectionId, toolKey, {
                status: 'supported',
                model: modelId,
                api,
                base_url: baseUrl,
                adapter,
                method: 'inline',
                ...(turnHasCustomTools ? { inline_with_tools: 'supported' } : {}),
                availability: 'available',
                evidence: 'tool_execution',
              });
            },
            onRejected: ({ connectionId, modelId, api, baseUrl, tools: injectedTools, hasCustomTools, status, classification }) => {
              if (!isStillFresh(connectionId)) return;
              for (const entry of (injectedTools || [])) {
                if (!entry?.toolKey) continue;
                if (classification?.inlineRestriction === 'requires_thinking') {
                  engine.platform.capabilityProfile?.markConnectionNativeTool?.(connectionId, entry.toolKey, {
                    model: modelId,
                    api,
                    base_url: baseUrl,
                    adapter: entry.adapter?.id || null,
                    inline_with_tools: 'requires_thinking',
                  });
                } else if (classification?.inlineRestriction === 'unsupported' || hasCustomTools) {
                  engine.platform.capabilityProfile?.markConnectionNativeTool?.(connectionId, entry.toolKey, {
                    model: modelId,
                    api,
                    base_url: baseUrl,
                    adapter: entry.adapter?.id || null,
                    inline_with_tools: 'unsupported',
                    method: 'isolated',
                  });
                } else if (classification?.capabilityStatus === 'unsupported') {
                  engine.platform.capabilityProfile?.markConnectionNativeTool?.(connectionId, entry.toolKey, {
                    status: 'unsupported',
                    model: modelId,
                    api,
                    base_url: baseUrl,
                    adapter: entry.adapter?.id || null,
                    evidence: 'protocol_rejected',
                    error_code: status ? `http_${status}` : 'unsupported',
                  });
                }
              }
            },
          };
        }
      } catch {}
    }
    const isForegroundRoomChat = job.conversation?.kind === 'room'
      && !job.conversation?.session_id
      && !(Array.isArray(currentInboundEvents) && currentInboundEvents.length > 0 && currentInboundEvents.every(ev => ['field.activate', 'dream'].includes(ev?.type)));
    const resolveLiveSpeed = () => (isForegroundRoomChat
      ? (engine.platform.inferenceSpeed?.resolveChatSpeed?.({
          roomId: usageRoomId,
          purpose,
          connectionId: job.binding.model.connection_id,
          modelId: model.id,
        }) || null)
      : null);
    const inferenceSpeed = resolveLiveSpeed();
    const result = engine.provider.stream(model, context, { ...options, signal: streamSignal, ...(maxTokens != null ? { maxTokens } : {}),
      reasoning: requestedEffort,
      ...(nativeSearch ? { nativeSearch } : {}),
      ...(inferenceSpeed ? { inferenceSpeed } : {}),
      resolveInferenceSpeed: resolveLiveSpeed,
      usageContext: { purpose, botId: origin.bot_id, roomId: usageRoomId,
        sessionId: origin.session_id || origin.conversation_id, runId: origin.run_id, parentCallId: job.conversation.open_call_id,
        chargeAccount: 'host', hostUsageId: lease.id, submittedBy: job.context().submitted_by,
        policyEffort, userRequestedEffort,
        pruneStage: job.lastPruneMeta?.stage ?? null },
      beforeFetch: () => beforeModelFetch(engine, job, streamSignal, view, images, inject, onBeforeFetchError),
    });
    void result.result().then(message => {
      lease.finish({ tokens: message.generationBudget?.input == null || message.generationBudget?.output == null ? undefined :
        message.generationBudget.input + message.generationBudget.output, outcome: message.stopReason });
    },
    () => lease.finish({ outcome: 'unknown' })).finally(() => {
      clearActiveStream();
    }).catch(error => engine.emit('engine.storage_error', engine.clean.error(asError(error))));
    return result;
  } catch (error) { clearActiveStream(); lease.finish({ outcome: 'failed' }); throw error; }
}
