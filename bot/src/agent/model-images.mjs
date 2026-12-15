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

export async function injectReadImages(engine, job, workingMessages, images, platformCtx, resizeOpts) {
  // 2. Dynamically attach read(file / workspace / workspace_file) toolResult images (retain most recent 6 per Run)
  const MAX_RECENT_READ_IMAGES = 6;
  const calls = new Map(job.inbox.calls(job.runId).filter(call => call.tool === 'read' && call.state === 'completed' &&
    call.result?.content_status === 'image')
    .map(call => [call.model_call_id, call.result]));
  const imageResultIndices = [];
  for (let i = 0; i < workingMessages.length; i++) {
    const msg = workingMessages[i];
    if (msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.has(msg.toolCallId)) {
      imageResultIndices.push(i);
    }
  }
  const keepIndices = new Set(imageResultIndices.slice(-MAX_RECENT_READ_IMAGES));
  const nextMessages = [];
  for (let i = 0; i < workingMessages.length; i++) {
    const msg = workingMessages[i];
    const result = msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.get(msg.toolCallId);
    if (!result) { nextMessages.push(msg); continue; }
    if (!keepIndices.has(i)) {
      nextMessages.push({
        ...msg,
        content: [...msg.content, { type: 'text', text: '[此前已查看的图片已折叠以控制上下文预算，如需重看请再次 read]' }],
      });
      continue;
    }
    try {
      const image = await engine.platform.files.modelImage(result, platformCtx, resizeOpts);
      images.push(result);
      nextMessages.push({ ...msg, content: [...msg.content, image] });
    } catch (error) {
      if (![403, 404, 409, 413].includes(error.status)) throw error;
      nextMessages.push({ ...msg, ...toolObservation(null, { content_status: 'unavailable', message: '原图当前不可读、体积超限或版本已更改。' }, true) });
    }
  }
  return nextMessages;
}
