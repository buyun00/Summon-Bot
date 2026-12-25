import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { posix } from 'node:path';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { resolveSemanticThinkingLevel } from '../agent/connections.mjs';
import { reject } from '../../../capabilities/platform/contract.mjs';
import { getVisualShelfSummary, recordVisualInspection, shelfAssetKey, visualShelfRecords } from '../../../capabilities/platform/visual-shelf.mjs';
import { probeImageDimensions, rasterType } from '../../../capabilities/shared/media-image.mjs';

export { visualShelfRecords, shelfAssetKey, getVisualShelfSummary };
const MAX_TARGETS_PER_INSPECT = 8;
// Strict full-input in-flight coalescing registry (per-caller abort isolation; opt-out via args.independent === true).
const inFlightVisualInspections = new Map();

function buildInFlightCoalesceKey({ model, thinking, detail, question, extraContext, loaded }) {
  return JSON.stringify([
    model.connectionId || model.provider || '',
    model.id || '',
    thinking || '',
    detail || 'high',
    question,
    extraContext,
    loaded.map(item => [
      item.assetKey || '',
      item.revision ?? null,
      item.mtimeMs ?? null,
      item.size ?? null,
      item.label || '',
    ]),
  ]);
}

const VISUAL_INSPECTOR_SYSTEM_PROMPT = [
  'You are an objective, high-fidelity multimodal visual reviewer running inside a clean, ephemeral side-channel inspection.',
  'Examine every supplied image carefully with your own eyes and answer the caller’s exact question directly in the language of the question.',
  'Be concrete and specific: point out visible layout, typography, alignment, overlapping/clipping, contrast, visual polish, color/style match against any supplied reference image, readable text, UI states, or rendering defects.',
  'If multiple images are supplied, explicitly compare them by their labels.',
  'Never invent details you cannot actually see; if something is too small, blurry, cropped, or occluded, state that honestly.',
  'Output plain text/Markdown directly (no tool calls, no meta boilerplate).',
].join('\n');

function isVisionCapableModel(m) {
  return Boolean(m && m.id && Array.isArray(m.input) && m.input.includes('image') && m.visionStatus !== 'unsupported');
}

function resolvePrimaryConversationVisionModel(runtime, context) {
  const models = runtime.platform?.models;
  try {
    const catalog = models?.catalog?.();
    const candidates = [];
    // Prefer the room lead's primary conversation model when room context exists
    const roomId = context?.conversation?.space?.kind === 'room'
      ? context.conversation.space.id
      : (context?.session?.origin_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
    if (roomId && models?.resolveForBot) {
      const room = runtime.platform?.store?.get?.('rooms', roomId);
      const leadId = room?.lead_bot_id || null;
      const leadBot = leadId ? runtime.platform?.store?.get?.('platform-bots', leadId) : null;
      if (leadBot) {
        const leadConv = models.resolveForBot(leadBot, 'conversation');
        if (leadConv?.connection_id && (leadConv.id || leadConv.model)) {
          candidates.push({
            connection_id: leadConv.connection_id,
            id: leadConv.id || leadConv.model,
            thinking_level: leadConv.thinking_level || 'medium',
          });
        }
      }
    }
    const convSlot = catalog?.roleRouting?.conversation;
    if (convSlot?.connection_id && (convSlot.model || convSlot.id)) {
      candidates.push({
        connection_id: convSlot.connection_id,
        id: convSlot.model || convSlot.id,
        thinking_level: convSlot.thinking_level || 'medium',
      });
    }
    const activeConn = catalog?.connections?.find(c => c.id === catalog.activeId && models.isConfigured?.(c));
    if (activeConn) {
      candidates.push({
        connection_id: activeConn.id,
        id: activeConn.model,
        thinking_level: activeConn.thinkingLevel || 'medium',
      });
    }
    const reflSlot = catalog?.roleRouting?.reflection;
    if (reflSlot?.connection_id && (reflSlot.model || reflSlot.id)) {
      candidates.push({
        connection_id: reflSlot.connection_id,
        id: reflSlot.model || reflSlot.id,
        thinking_level: reflSlot.thinking_level || 'medium',
      });
    }
    for (const cand of candidates) {
      try {
        const sel = bindModel(runtime.model, cand, 'visual_inspect');
        const m = boundModel(runtime.model, sel);
        if (isVisionCapableModel(m)) return { model: m, source: 'primary_conversation' };
      } catch {}
    }
  } catch {}
  return null;
}

function resolveSameOrPrimaryVisionModel(runtime, context) {
  // Auxiliary callers (TensionSupervisor / TaskObserver / RoomDreamer / PulseGlance) MUST prefer the
  // host/room primary multimodal model instead of downgrading to a cheap auxiliary model!
  if (context?.isAuxCaller) {
    const primary = resolvePrimaryConversationVisionModel(runtime, context);
    if (primary) return primary;
    if (isVisionCapableModel(context?.auxFallbackModel)) {
      return { model: context.auxFallbackModel, source: 'aux_fallback' };
    }
    return null;
  }
  // 1. Exact live model of foreground caller (same-model visual inspection, never downgrading!)
  if (isVisionCapableModel(context?.liveModel)) {
    return { model: context.liveModel, source: 'caller_live' };
  }
  // 2. Caller's bound model selection (e.g. from tool-invocation)
  const callerBound = context?.boundModel;
  if (callerBound?.connection_id && (callerBound.model_id || callerBound.id)) {
    try {
      const sel = bindModel(runtime.model, {
        connection_id: callerBound.connection_id,
        id: callerBound.model_id || callerBound.id,
        thinking_level: callerBound.thinking_level ?? null,
      }, 'visual_inspect');
      const m = boundModel(runtime.model, sel);
      if (isVisionCapableModel(m)) return { model: m, source: 'caller_bound' };
    } catch {}
  }
  // 3. Fallback ONLY upward/laterally to the host's primary conversation multimodal model
  return resolvePrimaryConversationVisionModel(runtime, context);
}

function pickInspectionThinking(model) {
  if (!model?.reasoning) return 'off';
  const levels = Array.isArray(model.thinkingLevels) && model.thinkingLevels.length
    ? model.thinkingLevels
    : (model.thinkingLevelMap && typeof model.thinkingLevelMap === 'object'
      ? Object.entries(model.thinkingLevelMap).filter(([, v]) => v !== null).map(([k]) => k)
      : []);
  if (levels.length) {
    return resolveSemanticThinkingLevel(levels, 'balanced', {
      fallbackLevel: lowestThinkingLevel(model),
      reasoning: true,
    }) || lowestThinkingLevel(model);
  }
  return model.thinkingLevel || lowestThinkingLevel(model);
}

function makeVisualCanReadRef(platform, context) {
  return ref => {
    if (!ref || typeof ref !== 'object') return false;
    if (typeof platform.canReadReference === 'function') {
      return Boolean(platform.canReadReference(ref, context));
    }
    if (ref.kind === 'file' && ref.id) return Boolean(platform.files?.canRead?.(ref.id, context));
    if (ref.kind === 'workspace_file' && ref.workspace_id) {
      try { return Boolean(platform.projects?.fileAccess?.({ kind: 'workspace', id: ref.workspace_id }, context, false)); }
      catch { return false; }
    }
    return false;
  };
}

function makeVisualCanReadRoom(platform, context) {
  return rid => {
    if (!rid) return true;
    if (typeof platform.canReadRoomHistory === 'function') {
      return Boolean(platform.canReadRoomHistory(context.actor, { kind: 'room', id: rid }));
    }
    return Boolean(platform.canReadSpace?.(context.actor, { kind: 'room', id: rid }, context));
  };
}

async function loadTargetForInspection(platform, rawTarget, context, resizeOpts) {
  const files = platform.files;
  if (!files) reject('files_unavailable', 'File service is unavailable', 503);
  const label = typeof rawTarget?.label === 'string' && rawTarget.label.trim() ? rawTarget.label.trim() : null;
  const canReadRef = makeVisualCanReadRef(platform, context);
  const canReadRoom = makeVisualCanReadRoom(platform, context);

  if (rawTarget?.kind === 'workspace_file' || (rawTarget?.kind === 'workspace' && typeof rawTarget?.path === 'string')) {
    const wsId = rawTarget.workspace_id || rawTarget.id;
    const relPath = String(rawTarget.path || '').trim();
    if (!wsId || !relPath) {
      return { ok: false, error: 'workspace_file target requires workspace_id and path', raw: rawTarget };
    }
    const wsRef = { kind: 'workspace', id: wsId };
    try {
      // Strictly enforce files.mjs & projects.fileAccess authorization!
      const workspace = platform.projects.fileAccess(wsRef, context, false);
      const collected = await files.collectWorkspaceFile(wsRef, relPath, workspace, platform.projects.protectedDirectories());
      const detected = rasterType(collected.bytes);
      if (!detected) {
        return { ok: false, ref: { kind: 'workspace_file', workspace_id: wsId, path: relPath }, error: 'Target is not a supported raster image (PNG/JPEG/WebP/GIF)' };
      }
      const dims = probeImageDimensions(collected.bytes, detected);
      const mtimeMs = Number.isFinite(collected.revision) ? Math.round(collected.revision / 1000) : null;
      const imageBlock = await files.modelImage({
        image_source: 'workspace',
        ref: wsRef,
        workspace_id: wsId,
        path: collected.path,
        revision: collected.revision,
        mimeType: detected,
      }, context, resizeOpts);
      const canonicalRef = { kind: 'workspace_file', workspace_id: wsId, path: collected.path };
      const assetKey = shelfAssetKey(canonicalRef);
      const callerRoomId = context?.conversation?.space?.kind === 'room'
        ? context.conversation.space.id
        : (context?.session?.origin_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
      const priorNotes = getVisualShelfSummary(platform.store, assetKey, {
        currentMtimeMs: mtimeMs,
        currentRevision: collected.revision,
        currentSize: collected.bytes.length,
        limit: 3,
        roomId: callerRoomId,
        canReadRef,
        canReadRoom,
      });
      return {
        ok: true,
        assetKey,
        ref: canonicalRef,
        label: label || posix.basename(collected.path) || collected.path,
        name: posix.basename(collected.path) || collected.path,
        mimeType: imageBlock.mimeType || detected,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        size: collected.bytes.length,
        revision: collected.revision,
        mtimeMs,
        imageBlock,
        priorNotes,
      };
    } catch (err) {
      return {
        ok: false,
        ref: { kind: 'workspace_file', workspace_id: wsId, path: relPath },
        code: err?.code || 'image_load_failed',
        error: err?.message || String(err),
      };
    }
  }

  if (rawTarget?.kind === 'file' && rawTarget?.id) {
    const fileId = String(rawTarget.id).trim();
    try {
      // Strictly enforce files.mjs canRead & getProjection authorization!
      const { file, projection } = files.getProjection(fileId, context);
      const loaded = await files.loadAttachmentImage(fileId, context, resizeOpts);
      if (!loaded?.image) {
        return { ok: false, ref: { kind: 'file', id: fileId }, code: 'not_an_image', error: 'File is unavailable or not a supported raster image' };
      }
      let mtimeMs = Date.parse(projection.updated_at || projection.created_at || 0) || null;
      if (!mtimeMs && !file && files.attachments?.directory) {
        try {
          const st = statSync(`${files.attachments.directory(fileId)}/data`);
          mtimeMs = st.mtimeMs;
        } catch {}
      }
      const canonicalRef = { kind: 'file', id: fileId };
      const assetKey = shelfAssetKey(canonicalRef);
      const callerRoomId = context?.conversation?.space?.kind === 'room'
        ? context.conversation.space.id
        : (context?.session?.origin_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
      const priorNotes = getVisualShelfSummary(platform.store, assetKey, {
        currentMtimeMs: mtimeMs,
        currentRevision: projection.revision || 1,
        currentSize: projection.size ?? null,
        limit: 3,
        roomId: callerRoomId,
        canReadRef,
        canReadRoom,
      });
      return {
        ok: true,
        assetKey,
        ref: canonicalRef,
        label: label || projection.name || fileId.slice(0, 8),
        name: projection.name || fileId,
        mimeType: loaded.image.mimeType || loaded.refRecord?.mimeType || projection.mimeType || 'image/png',
        width: projection.width ?? null,
        height: projection.height ?? null,
        size: projection.size ?? null,
        revision: projection.revision || 1,
        mtimeMs,
        imageBlock: loaded.image,
        priorNotes,
      };
    } catch (err) {
      return {
        ok: false,
        ref: { kind: 'file', id: fileId },
        code: err?.code || 'image_load_failed',
        error: err?.message || String(err),
      };
    }
  }

  return { ok: false, error: 'Unsupported target format; pass {kind:"file", id} or {kind:"workspace_file", workspace_id, path}', raw: rawTarget };
}

export async function inspectVisual(runtime, args, context) {
  const provider = runtime?.engine?.provider;
  const platform = runtime?.platform;
  if (!provider || !platform) reject('runtime_unavailable', 'Visual inspection runtime is unavailable', 503);

  const rawTargets = Array.isArray(args?.targets) ? args.targets : [];
  if (!rawTargets.length) {
    reject('invalid_arguments', 'inspect_visual requires at least one image target in targets[]');
  }
  if (rawTargets.length > MAX_TARGETS_PER_INSPECT) {
    reject('invalid_arguments', `inspect_visual accepts at most ${MAX_TARGETS_PER_INSPECT} images per call`);
  }

  const resolved = resolveSameOrPrimaryVisionModel(runtime, context);
  if (!resolved?.model) {
    reject(
      'vision_model_unavailable',
      '当前未配置支持图像输入的主力多模态模型，无法执行旁路审图；请在模型设置中启用支持视觉的主模型，或通过 open_session(resource_refs) 委派给支持视觉的工作引擎。',
      422,
    );
  }
  const visionModel = resolved.model;
  const baseResize = visionModel.inputLimits?.images?.resize || {};
  const resizeOpts = args?.detail === 'standard'
    ? { ...baseResize, maxEdge: Math.min(baseResize.maxEdge || 1280, 1280) }
    : baseResize;

  const loaded = [];
  const failed = [];
  for (const t of rawTargets) {
    if (context?.signal?.aborted) {
      reject('execution_interrupted', 'Visual inspection was aborted', 409);
    }
    const res = await loadTargetForInspection(platform, t, context, resizeOpts);
    if (res.ok) loaded.push(res);
    else failed.push(res);
  }
  if (context?.signal?.aborted) {
    reject('execution_interrupted', 'Visual inspection was aborted', 409);
  }
  if (!loaded.length) {
    return {
      inspected: false,
      error: 'None of the requested image targets could be loaded for visual inspection.',
      failed_targets: failed,
    };
  }

  const question = typeof args?.question === 'string' && args.question.trim()
    ? args.question.trim()
    : '请客观、细致地审视上述图片，描述画面核心内容、排版/质感/可读性、任何明显缺陷或违和点；若有多张图，请逐项对比差异。';
  const extraContext = typeof args?.context === 'string' && args.context.trim() ? args.context.trim() : '';

  const userContent = [];
  for (let i = 0; i < loaded.length; i++) {
    const item = loaded[i];
    const dimText = item.width && item.height ? `${item.width}x${item.height}` : item.mimeType;
    const updatedText = item.mtimeMs ? `, updated ${new Date(item.mtimeMs).toISOString()}` : '';
    const refText = item.ref.kind === 'file' ? `file:${item.ref.id}` : `${item.ref.workspace_id}:${item.ref.path}`;
    userContent.push({
      type: 'text',
      text: `[Image ${i + 1}] ${item.label} (${refText}, ${dimText}${updatedText})`,
    });
    userContent.push(item.imageBlock);
  }

  const promptParts = [];
  if (extraContext) promptParts.push(`Background / criteria:\n${extraContext}`);
  promptParts.push(`Inspection request:\n${question}`);
  userContent.push({ type: 'text', text: promptParts.join('\n\n') });

  const messages = [
    { role: 'system', timestamp: Date.now(), content: VISUAL_INSPECTOR_SYSTEM_PROMPT },
    { role: 'user', timestamp: Date.now(), content: userContent },
  ];

  const roomId = context?.conversation?.space?.kind === 'room'
    ? context.conversation.space.id
    : (context?.session?.origin_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
  const botId = context?.actor?.kind === 'bot' ? context.actor.id : 'platform-visual';
  const inspectionId = `vis_${randomUUID().slice(0, 10)}`;
  const isAutonomous = Boolean(context?.isAuxCaller);
  const thinking = pickInspectionThinking(visionModel);
  const detailLevel = args?.detail === 'standard' ? 'standard' : 'high';
  const independent = args?.independent === true;
  const coalesceKey = !independent
    ? buildInFlightCoalesceKey({ model: visionModel, thinking, detail: detailLevel, question, extraContext, loaded })
    : null;

  const reverifyCallerAccess = () => {
    const canReadRef = makeVisualCanReadRef(platform, context);
    const canReadRoom = makeVisualCanReadRoom(platform, context, roomId);
    for (const item of loaded) {
      if (!canReadRef(item.ref)) {
        reject('resource_forbidden', 'Access to one or more inspected targets was revoked before completion', 403);
      }
      // Re-filter historical priorNotes with live permissions so revoked cross-image / cross-room notes never leak after waiting!
      if (Array.isArray(item.priorNotes) && item.priorNotes.length) {
        const priorIds = new Set(item.priorNotes.map(n => n.inspection_id).filter(Boolean));
        const liveNotes = getVisualShelfSummary(platform.store, item.assetKey, {
          currentMtimeMs: item.mtimeMs,
          currentRevision: item.revision,
          currentSize: item.size,
          limit: Math.max(6, item.priorNotes.length + 3),
          roomId,
          canReadRef,
          canReadRoom,
        });
        item.priorNotes = liveNotes.filter(n => !n.inspection_id || priorIds.has(n.inspection_id));
      }
    }
  };

  const waitWithSignal = (entry, callerSignal) => new Promise((resolve, rejectWait) => {
    const waiter = { aborted: false };
    entry.waiters.add(waiter);
    const onAbort = () => {
      waiter.aborted = true;
      entry.waiters.delete(waiter);
      if (entry.waiters.size === 0) {
        // Immediately detach from coalescing map so an immediate retry never attaches to an aborting request!
        if (entry.coalesceKey && inFlightVisualInspections.get(entry.coalesceKey) === entry) {
          inFlightVisualInspections.delete(entry.coalesceKey);
        }
        entry.controller.abort();
      }
      rejectWait(Object.assign(new Error('Visual inspection was aborted'), { code: 'execution_interrupted', status: 409 }));
    };
    if (callerSignal?.aborted) {
      onAbort();
      return;
    }
    callerSignal?.addEventListener?.('abort', onAbort, { once: true });
    entry.promise.then(
      val => {
        callerSignal?.removeEventListener?.('abort', onAbort);
        entry.waiters.delete(waiter);
        if (!waiter.aborted) resolve(val);
      },
      err => {
        callerSignal?.removeEventListener?.('abort', onAbort);
        entry.waiters.delete(waiter);
        if (!waiter.aborted) rejectWait(err);
      },
    );
  });

  if (coalesceKey && inFlightVisualInspections.has(coalesceKey)) {
    const sharedEntry = inFlightVisualInspections.get(coalesceKey);
    const shared = await waitWithSignal(sharedEntry, context?.signal);
    reverifyCallerAccess();
    return {
      ...shared,
      coalesced: true,
      targets: loaded.map(item => ({
        ref: item.ref,
        label: item.label,
        name: item.name,
        mimeType: item.mimeType,
        ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
        ...(item.size != null ? { size: item.size } : {}),
        revision: item.revision,
        ...(item.mtimeMs ? { file_updated_at: new Date(item.mtimeMs).toISOString() } : {}),
        ...(item.priorNotes?.length ? { prior_inspections: item.priorNotes } : {}),
      })),
      ...(failed.length ? { failed_targets: failed } : {}),
    };
  }

  const parentLeaseId = context?.origin?.parent_lease_id || null;
  let lease = null;
  if (isAutonomous && platform.resources?.checkAutonomousBudget) {
    const settings = platform.nerves?.readProactiveSettings?.() || {};
    const budget = platform.resources.checkAutonomousBudget({ settings, reserveTokens: 4000, parentLeaseId });
    if (!budget?.allowed) {
      return {
        inspected: false,
        code: budget?.code || 'autonomous_budget_exceeded',
        error: budget?.reason || 'Autonomous visual inspection budget limit reached',
      };
    }
  }
  if (context?.signal?.aborted) {
    reject('execution_interrupted', 'Visual inspection was aborted', 409);
  }
  if (platform.resources?.acquire) {
    try {
      const leaseActor = context?.submitted_by || context?.actor || { kind: 'platform', id: 'platform' };
      lease = platform.resources.acquire('models', {
        submitted_by: leaseActor,
        execution_actor: context?.actor || leaseActor,
        origin_bot: context?.actor?.kind === 'bot' ? context.actor.id : null,
        space: roomId ? { kind: 'room', id: roomId } : { kind: 'platform', id: 'visual_inspect' },
      }, {
        id: inspectionId,
        reserve_tokens: 4000,
        problem_id: roomId || inspectionId,
        purpose: 'visual_inspect',
        priority: isAutonomous ? 'autonomous' : 'foreground',
        ...(visionModel?.provider ? { connection_id: visionModel.provider } : {}),
        // Link to parent autonomous lease when nested inside Supervisor/Aux loop so concurrency=1 never deadlocks!
        ...(parentLeaseId ? { parent_lease_id: parentLeaseId } : {}),
        count_as_call: !(isAutonomous && parentLeaseId),
      });
    } catch (leaseErr) {
      if (isAutonomous) {
        return {
          inspected: false,
          code: leaseErr?.code || 'autonomous_budget_exceeded',
          error: leaseErr?.message || 'Autonomous visual inspection budget limit reached',
        };
      }
    }
  }

  const sharedController = new AbortController();
  const runUpstream = async () => {
    let answer;
    try {
      const stream = provider.stream(visionModel, { messages }, {
        signal: sharedController.signal,
        reasoning: thinking,
        usageContext: {
          purpose: 'visual_inspect',
          botId,
          roomId,
          sessionId: `visual-inspect:${inspectionId}`,
          runId: inspectionId,
          chargeAccount: 'host',
          ...(lease?.id ? { hostUsageId: lease.id } : {}),
          submittedBy: context?.submitted_by || context?.actor || { kind: 'platform', id: 'platform' },
        },
      });
      answer = await stream.result();
      const usageTokens = Number(answer?.usage?.totalTokens ?? ((answer?.usage?.input || 0) + (answer?.usage?.output || 0))) || null;
      const pricingKnown = answer?.generationBudget?.pricingKnown;
      const rawCost = pricingKnown === false
        ? null
        : (answer?.generationBudget?.costUsd !== undefined
            ? answer.generationBudget.costUsd
            : (answer?.usage?.cost?.total ?? answer?.usage?.cost ?? null));
      const measuredCostUsd = rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0
        ? Number(rawCost)
        : undefined;
      lease?.finish?.({
        tokens: usageTokens,
        ...(measuredCostUsd !== undefined ? { cost_usd: measuredCostUsd } : { cost_unknown: true }),
        outcome: answer?.stopReason || 'unknown',
      });
    } catch (err) {
      lease?.finish?.({ outcome: sharedController.signal.aborted ? 'aborted' : 'failed', cost_unknown: true });
      throw err;
    }

    if (sharedController.signal.aborted || answer?.stopReason === 'aborted') {
      reject('execution_interrupted', 'Visual inspection was aborted', 409);
    }
    if (answer?.providerFault?.code) {
      reject(answer.providerFault.code, answer.errorMessage || 'Vision model request failed', answer.providerFault.http_status || 502);
    }

    const verdict = (answer?.content || [])
      .filter(p => p?.type === 'text' && typeof p.text === 'string')
      .map(p => p.text)
      .join('')
      .trim();

    if (!verdict) {
      return {
        inspected: false,
        inspection_id: inspectionId,
        model: visionModel.id,
        model_source: resolved.source,
        error: `视觉模型（${visionModel.id}）未返回任何文字审图结论（stopReason=${answer?.stopReason || 'unknown'}），未写入审图记录，请重试或换用支持视觉的工作引擎。`,
      };
    }

    const inspectedAt = new Date().toISOString();
    const inspectorLabel = context?.actor?.kind === 'bot'
      ? (platform.actorLabel?.(context.actor.id) || context.actor.id)
      : (context?.origin?.conversation_kind || context?.actor?.kind || 'platform');
    const allLabels = loaded.map(item => ({ label: item.label, ref: item.ref }));
    const allTargetRefs = loaded.map(item => item.ref);

    for (const item of loaded) {
      const comparedWith = allLabels.length > 1
        ? allLabels.filter(x => x.ref !== item.ref).map(x => x.label)
        : [];
      recordVisualInspection(platform.store, item.assetKey, {
        inspectionId,
        inspectedAt,
        inspector: inspectorLabel,
        modelId: visionModel.id,
        roomId,
        question,
        verdict,
        fileMtimeMs: item.mtimeMs,
        fileRevision: item.revision,
        fileSize: item.size,
        ref: item.ref,
        comparedWith,
        targetRefs: allTargetRefs,
      });
      try {
        const savedShelf = platform.store.get(visualShelfRecords, item.assetKey);
        if (savedShelf) platform.cognitionStore?.indexVisualNote?.(savedShelf);
      } catch {}
    }

    return {
      inspected: true,
      inspection_id: inspectionId,
      inspected_at: inspectedAt,
      inspector: inspectorLabel,
      model: visionModel.id,
      model_source: resolved.source,
      verdict,
    };
  };

  const entry = {
    coalesceKey,
    controller: sharedController,
    waiters: new Set(),
    promise: null,
  };
  entry.promise = runUpstream().finally(() => {
    if (coalesceKey && inFlightVisualInspections.get(coalesceKey) === entry) {
      inFlightVisualInspections.delete(coalesceKey);
    }
  });
  // Attach inert rejection sink so aborting the sole waiter never produces an UnhandledPromiseRejection!
  entry.promise.catch(() => {});
  if (coalesceKey) inFlightVisualInspections.set(coalesceKey, entry);

  const outcome = await waitWithSignal(entry, context?.signal);
  reverifyCallerAccess();
  return {
    ...outcome,
    targets: loaded.map(item => ({
      ref: item.ref,
      label: item.label,
      name: item.name,
      mimeType: item.mimeType,
      ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
      ...(item.size != null ? { size: item.size } : {}),
      revision: item.revision,
      ...(item.mtimeMs ? { file_updated_at: new Date(item.mtimeMs).toISOString() } : {}),
      ...(item.priorNotes?.length ? { prior_inspections: item.priorNotes } : {}),
    })),
    ...(failed.length ? { failed_targets: failed } : {}),
  };
}
