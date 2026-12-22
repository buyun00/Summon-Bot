import { toolObservation } from '../context/projection.mjs';

export function inboundAttachments(engine, currentInboundEvents) {
  const inboundById = new Map();
  for (const ev of currentInboundEvents) {
    if (!ev || ev.type !== 'message' || !ev.id) continue;
    const atts = Array.isArray(ev.attachments) && ev.attachments.length
      ? ev.attachments
      : (engine.platform.store?.get?.('messages', ev.id)?.attachments || []);
    const imgAtts = atts.filter(att => {
      if (!att || typeof att !== 'object' || !att.id) return false;
      if (att.previewUrl) return true;
      if (typeof att.mimeType === 'string' && att.mimeType.toLowerCase().startsWith('image/')) return true;
      return /\.(?:png|jpe?g|webp|gif)$/i.test(String(att.name || ''));
    });
    if (imgAtts.length) inboundById.set(ev.id, imgAtts);
  }
  return inboundById;
}

export async function injectInboundImages(engine, workingMessages, inboundById, images, platformCtx, resizeOpts) {
  // 1. Auto-inject image attachments on current-Run inbound messages (max 4/message, max 6 total)
  const MAX_INBOUND_PER_MSG = 4;
  const MAX_INBOUND_TOTAL = 6;
  let totalInboundInjected = 0;
  const injectedEvents = new Set();
  const nextMessages = [];
  for (const msg of workingMessages) {
    if (msg.role !== 'user' || msg.room_input_pointer || !Array.isArray(msg.content)) {
      nextMessages.push(msg);
      continue;
    }
    const matchedEventId = (msg.public_event_id && inboundById.has(msg.public_event_id) && msg.public_event_id)
      || (Array.isArray(msg.origin_event_ids) && msg.origin_event_ids.find(id => inboundById.has(id)))
      || null;
    if (!matchedEventId || injectedEvents.has(matchedEventId)) {
      nextMessages.push(msg);
      continue;
    }
    injectedEvents.add(matchedEventId);
    const imgAtts = inboundById.get(matchedEventId);
    const loadedBlocks = [];
    const skippedIds = [];
    const failedIds = [];
    let perMsgCount = 0;
    for (const att of imgAtts) {
      if (perMsgCount >= MAX_INBOUND_PER_MSG || totalInboundInjected >= MAX_INBOUND_TOTAL) {
        skippedIds.push(att.id);
        continue;
      }
      const loaded = await engine.platform.files.loadAttachmentImage(att.id, platformCtx, resizeOpts);
      if (loaded?.image) {
        loadedBlocks.push(loaded.image);
        images.push(loaded.refRecord);
        perMsgCount++;
        totalInboundInjected++;
      } else {
        failedIds.push(att.id);
      }
    }
    if (loadedBlocks.length || skippedIds.length || failedIds.length) {
      // Prepend images & status notes BEFORE original msg.content so content.at(-1)
      // stays the exact text string used by OpenAI explicit prompt cache breakpoints.
      const prefix = [...loadedBlocks];
      if (skippedIds.length) {
        prefix.push({
          type: 'text',
          text: `[本消息其余 ${skippedIds.length} 张图片因达到本轮自动直注配额上限未附带，如需查看请调 read: ${skippedIds.map(id => `file:${id}`).join(', ')}]`,
        });
      }
      if (failedIds.length) {
        prefix.push({
          type: 'text',
          text: `[警告：本消息有 ${failedIds.length} 张图片附件未能自动加载（${failedIds.map(id => `file:${id}`).join(', ')}），严禁凭文件名猜测画面；请尝试调 read 查看或告知用户图片读取失败]`,
        });
      }
      nextMessages.push({ ...msg, content: [...prefix, ...msg.content] });
    } else {
      nextMessages.push(msg);
    }
  }
  return nextMessages;
}

function readImageDescriptor(result) {
  if (!result || typeof result !== 'object') return { target: null, version: null, mimeType: null, size: null };
  const target = result.path
    ? (result.workspace_id ? `${result.workspace_id}:${result.path}` : result.path)
    : (result.name || (result.ref?.kind && result.ref?.id ? `${result.ref.kind}:${result.ref.id}` : (result.id || null)));
  const version = result.revision ?? result.version ?? result.mtime_ms ?? null;
  return {
    target,
    version,
    mimeType: result.mimeType || null,
    size: result.size ?? null,
  };
}

function buildImageReloadNote(status, result) {
  const { target, version } = readImageDescriptor(result);
  const label = [target ? `对象: ${target}` : null, version != null ? `当时版本: ${version}` : null].filter(Boolean).join('，');
  const suffix = label ? `（${label}）` : '';
  if (status === 409) {
    return `[图片重载说明] 此前已成功读取该图片${suffix}，但原路径现已更新为新版本，旧版图像此刻不可重载；请区分“当时已看过旧版”与“新版尚未审阅”，勿把新版当作旧版证据，如需审阅新版请重新调用 read。`;
  }
  if (status === 404) {
    return `[图片重载说明] 此前已成功读取该图片${suffix}，但原文件现已删除或移动，此刻无法重新加载图像像素。`;
  }
  if (status === 413) {
    return `[图片重载说明] 此前已成功读取该图片${suffix}，但图像体积超出当前重载限制，此刻未附带图像像素。`;
  }
  return `[图片重载说明] 此前曾有该图片读取记录，但当前访问权限已撤销，无法重载图像或沿用旧缓存内容。`;
}

export async function injectReadImages(engine, job, workingMessages, images, platformCtx, resizeOpts, { allowImageInput = true } = {}) {
  // 2. Dynamically attach read(file / workspace / workspace_file) toolResult images with batch watermark folding
  // so reading additional images stays pure-append for Prompt Cache instead of sliding out 1 image every turn.
  const MAX_ACTIVE_READ_IMAGES = 8;
  const KEEP_AFTER_BATCH_FOLD = 4;
  const calls = new Map(job.inbox.calls(job.runId).filter(call => call.tool === 'read' && call.state === 'completed' &&
    call.result?.content_status === 'image')
    .map(call => [call.model_call_id, call.result]));
  const runRec = job?.inbox?.run?.(job.runId);
  const foldedImageIds = new Set(Array.isArray(runRec?.folded_image_call_ids) ? runRec.folded_image_call_ids : []);
  const presentImageIds = new Set();
  const activeImageEntries = [];
  for (let i = 0; i < workingMessages.length; i++) {
    const msg = workingMessages[i];
    if (msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.has(msg.toolCallId)) {
      presentImageIds.add(msg.toolCallId);
      if (!foldedImageIds.has(msg.toolCallId)) {
        activeImageEntries.push({ index: i, toolCallId: msg.toolCallId });
      }
    }
  }
  if (activeImageEntries.length > MAX_ACTIVE_READ_IMAGES) {
    const newlyFolded = activeImageEntries.slice(0, activeImageEntries.length - KEEP_AFTER_BATCH_FOLD);
    for (const item of newlyFolded) foldedImageIds.add(item.toolCallId);
    try {
      const retainedFolded = [...foldedImageIds].filter(id => presentImageIds.has(id));
      job?.inbox?.putRun?.({ id: job.runId, folded_image_call_ids: retainedFolded });
    } catch {}
  }
  const keepIndices = new Set(
    activeImageEntries
      .filter(item => !foldedImageIds.has(item.toolCallId))
      .map(item => item.index),
  );
  const nextMessages = [];
  for (let i = 0; i < workingMessages.length; i++) {
    const msg = workingMessages[i];
    const result = msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.get(msg.toolCallId);
    if (!result) { nextMessages.push(msg); continue; }
    if (!allowImageInput) {
      nextMessages.push({
        ...msg,
        content: [...msg.content, { type: 'text', text: '[图片重载说明] 此前已成功读取该图片，但当前模型不支持图像输入，此刻仅保留历史读取记录。' }],
      });
      continue;
    }
    if (!keepIndices.has(i)) {
      nextMessages.push({
        ...msg,
        content: [...msg.content, { type: 'text', text: '[此前已成功查看的图片已折叠以控制上下文预算，如需重看请再次 read]' }],
      });
      continue;
    }
    try {
      const image = await engine.platform.files.modelImage(result, platformCtx, resizeOpts);
      images.push(result);
      nextMessages.push({ ...msg, content: [...msg.content, image] });
    } catch (error) {
      if (![403, 404, 409, 413].includes(error.status)) throw error;
      const reloadReason = error.status === 409 ? 'version_changed'
        : error.status === 404 ? 'deleted_or_missing'
        : error.status === 413 ? 'too_large'
        : 'permission_revoked';
      const note = buildImageReloadNote(error.status, result);
      if (error.status === 403) {
        // Never allow cached metadata/previews to bypass revoked permissions, while still keeping historical status distinct from a past read error.
        nextMessages.push({
          ...msg,
          ...toolObservation(null, {
            historical_read_succeeded: true,
            content_status: 'permission_revoked',
            reload_status: reloadReason,
            message: note,
          }, false),
        });
      } else {
        const desc = readImageDescriptor(result);
        nextMessages.push({
          ...msg,
          isError: false,
          details: {
            ...(msg.details && typeof msg.details === 'object' ? msg.details : {}),
            historical_read_succeeded: true,
            read_version: desc.version,
            reload_status: reloadReason,
          },
          content: [...msg.content, { type: 'text', text: note }],
        });
      }
    }
  }
  return nextMessages;
}
