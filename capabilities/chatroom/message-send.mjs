import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { detectPlaintextSecret, redactText } from '../shared/redaction.mjs';
import { idOf, identity } from '../platform/contract.mjs';
import { list, identifier, references, normalizeDeliveryMeta, normalizeCard, enrichAttachmentMedia, rowMessage } from './message-data.mjs';
import { normalizePrompt, normalizePromptResponse } from './prompts.mjs';

function readMessageContent(service, input, actor, room, userName) {
  let content = input.text === undefined ? '' : input.text;
  if (typeof content !== 'string' || content.length > 16000) fail('消息正文须为不超过 16000 个字符的文本');
  let details = input.details === undefined || input.details === null ? '' : input.details;
  if (typeof details !== 'string' || details.length > 64000) fail('技术明细须为不超过 64000 个字符的文本');
  const prompt = normalizePrompt(input.prompt);
  const promptRes = normalizePromptResponse(input.prompt_response, room, msgId => rowMessage(service.messageRow.get(msgId), userName));
  if (actor === 'user') {
    const checkSecret = sample => (
      typeof sample === 'string' && sample
        ? (service.redact?.detectSecret
          ? service.redact.detectSecret(sample, { strict: true })
          : detectPlaintextSecret(sample, { strict: true }))
        : null
    );
    let hit = checkSecret(content);
    if (!hit && promptRes?.value?.answers) {
      for (const ans of promptRes.value.answers) {
        if (!ans?.redacted && typeof ans?.custom_text === 'string' && ans.custom_text) {
          hit = checkSecret(ans.custom_text);
          if (hit) break;
        }
      }
    }
    if (hit) {
      throw Object.assign(
        new Error(`检测到明文凭据（${hit.label}），已拦截以防进入 AI 对话历史；请点击输入框旁「凭据保险箱 / 隐私输入」安全提交。`),
        { status: 400, code: 'plaintext_secret_blocked' },
      );
    }
  } else if (actor !== 'user') {
    const scrub = s => (typeof service.redact?.string === 'function' ? service.redact.string(s) : redactText(s));
    if (content) content = scrub(content);
    if (details) details = scrub(details);
  }
  const trimmedDetails = details.trim();
  return { content, trimmedDetails, prompt, promptRes };
}

function resolveAttachments(service, input, actor, room, id) {
  const attachmentRefs = references(input.attachments, '附件', 'file');
  return service.attachments.resolve(attachmentRefs, (ref, file) => {
    const sameRoom = service.attachmentRooms(ref.id).some(source => source.id === id);
    const owned = file?.ownerId === actor;
    if (file && (sameRoom || owned)) return { ...service.attachments.project(file), grants_room_access: true };
    const sharedFile = service.assertShareable(ref, room, actor);
    if (file) return { ...service.attachments.project(file), grants_room_access: false };
    if (!sharedFile?.name && !sharedFile?.path) fail('附件不存在', 404);
    return enrichAttachmentMedia({
      id: ref.id,
      ref,
      name: sharedFile.name ?? sharedFile.path,
      size: sharedFile.size,
      ...(sharedFile.revision !== undefined ? { revision: sharedFile.revision } : {}),
      url: sharedFile.url || `/api/files/${encodeURIComponent(ref.id)}/download`,
    });
  });
}

function prepareMessage(service, { input, actor, room, userName, id, card }) {
  const { content, trimmedDetails, prompt, promptRes } = readMessageContent(service, input, actor, room, userName);
  const rawMentions = list(input.mentions, '@成员').map(member => identity(member).id);
  if (promptRes && promptRes.promptMsg.senderId !== 'user' && promptRes.promptMsg.senderId !== 'system' &&
      room.members.includes(promptRes.promptMsg.senderId) && !rawMentions.includes(promptRes.promptMsg.senderId)) {
    rawMentions.push(promptRes.promptMsg.senderId);
  }
  const mentions = [...new Set(rawMentions)];
  if (mentions.some(member => !room.members.includes(member))) fail('@对象必须是会话的当前成员');
  const replyTarget = input.reply_to !== undefined ? input.reply_to : promptRes?.value.prompt_message_id;
  const [reply] = replyTarget === undefined ? [] : references([replyTarget], '回复', 'event');
  let parent;
  if (reply) {
    parent = rowMessage(service.messageRow.get(reply.id), userName);
    if (parent?.roomId !== id) fail('回复对象必须是同一会话的消息');
  }
  const refs = references(input.references, '消息引用');
  for (const ref of refs) service.assertShareable(ref, room, actor);
  const attachments = resolveAttachments(service, input, actor, room, id);
  if (!content.trim() && !trimmedDetails && !attachments.length && !refs.length && !prompt && !promptRes && !card) fail('请填写正文或技术明细，或添加附件、引用或选择框');
  if (actor !== 'user' && actor !== 'system' && (Boolean(prompt) || input.awaiting_reply === true) && !content.trim()) {
    fail('发送交互选择框（prompt）或等待用户回复（awaiting_reply: true）时，必须在 text 中填写 1–2 句面向用户的简明背景或结论，不要留空或把摘要藏在折叠的 details 里');
  }
  const forSessionId = input.for_session_id ? identifier(input.for_session_id, '关联会话 ID') : null;
  const [originRef] = input.origin_message_id === undefined ? [] : references([input.origin_message_id], '关联原消息', 'event');
  const originMessageId = originRef?.id ?? parent?.originMessageId ?? (parent?.senderId === 'user' ? parent.id : null);
  const internalOnly = !content.trim() && Boolean(trimmedDetails) && !attachments.length && !prompt && !promptRes && !card;
  const taskId = input.task_id ? identifier(input.task_id, '关联任务 ID') : (parent?.taskId ?? null);
  const awaitingReply = !internalOnly && (input.awaiting_reply === true || Boolean(prompt));
  return {
    content, trimmedDetails, prompt, promptRes, mentions, parent, refs, attachments,
    forSessionId, originMessageId, internalOnly, taskId, awaitingReply,
  };
}

function sequenceConflict(service, id, actor, options, userName) {
  if (actor !== 'user' && Number.isSafeInteger(options.expectedSequence)) {
    const latestSeq = service.latestSequence(id);
    if (latestSeq > options.expectedSequence) {
      const ownCalls = options.ownRunCallIds instanceof Set ? options.ownRunCallIds : new Set();
      const newer = service.publicMessages.all(id, options.expectedSequence, latestSeq)
        .map(row => rowMessage(row, userName))
        .filter(msg => !msg.excludeFromContext && !(msg.senderId === actor && msg.callId && ownCalls.has(msg.callId)));
      if (newer.length) {
        return {
          sent: false,
          status: 'room_sequence_changed',
          expected_sequence: options.expectedSequence,
          latest_sequence: latestSeq,
          new_messages: newer.slice(-8).map(msg => ({
            id: msg.id,
            sequence: msg.sequence,
            sender_id: msg.senderId,
            author: msg.author,
            text: msg.content.slice(0, 8000),
            ...(msg.details ? { details: msg.details.slice(0, 8000) } : {}),
            ...(msg.internalOnly ? { internal_only: true } : {}),
            reply_to: msg.replyTo,
            mentions: msg.mentions,
            created_at: msg.createdAt,
          })),
          guidance: 'New room messages arrived while you were composing. Read them carefully: if the question is already fully answered and no correction or delta is needed, stay silent; otherwise send only the concise delta or correction.',
        };
      }
    }
  }
  return null;
}

function saveMessage(service, draft, {
  id, actor, options, input, eventId, callId, clientId, card, excludeFromContext,
}) {
  const {
    internalOnly, originMessageId, trimmedDetails, mentions, parent, forSessionId,
    prompt, promptRes, awaitingReply, content, attachments, refs,
  } = draft;
  let { taskId } = draft;
  if (actor !== 'user' && actor !== 'system' && service.platform.tasks?.resolveMessageTask) {
    const resolvedTaskId = service.platform.tasks.resolveMessageTask(id, actor, {
      explicitTaskId: taskId,
      isInternalOnly: internalOnly,
      originMessageId,
      details: trimmedDetails,
      mentions,
    });
    if (resolvedTaskId) taskId = resolvedTaskId;
  }
  const senderName = actor === 'user'
    ? null
    : actor === 'system'
      ? (options.senderName || options.webhookName || card?.source_room_name || card?.title || '系统动态')
      : service.store.get('platform-bots', actor)?.name || null;
  const deliveryMeta = normalizeDeliveryMeta(input.delivery_meta || card?.delivery_meta);
  const message = service.store.save('messages', {
    id: eventId, kind: 'message', roomId: id, senderId: actor, ...(senderName ? { senderName } : {}), author: actor === 'system' ? { kind: 'platform', id: 'platform' } : identity(actor), content, ...(trimmedDetails ? { details: trimmedDetails } : {}), attachments, references: refs, mentions,
    replyTo: parent?.id ?? null, ...(parent ? { replyAuthorId: parent.senderId } : {}),
    ...(forSessionId ? { forSessionId } : {}),
    ...(originMessageId ? { originMessageId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(options.webhookNotify !== undefined ? { webhookNotify: Boolean(options.webhookNotify) } : {}),
    ...(options.webhookName ? { webhookName: options.webhookName } : {}),
    ...(card ? { card } : {}),
    ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
    ...(excludeFromContext ? { excludeFromContext: true } : {}),
    ...(awaitingReply ? { awaitingReply: true } : {}),
    ...(prompt ? { prompt } : {}),
    ...(promptRes ? { promptResponse: promptRes.value } : {}),
    ...(clientId === undefined ? {} : { clientId }), ...(callId ? { callId } : {}),
  });
  return { message, taskId };
}

function updatePromptState(service, { id, actor, userName, eventId, promptRes, prompt, taskId, awaitingReply }) {
  let updatedPromptMessage = null;
  const supersededMessages = [];
  let shouldEmitRoomState = false;
  if (promptRes) {
    service.store.save('messages', {
      id: promptRes.promptMsg.id,
      awaitingReply: false,
      promptAnswer: {
        by: actor,
        messageId: eventId,
        answeredAt: new Date().toISOString(),
        ...(promptRes.value.skipped ? { skipped: true } : {}),
        ...(promptRes.value.secret_delivery ? { secret_delivery: promptRes.value.secret_delivery } : {}),
        answers: promptRes.value.answers,
      },
    });
    updatedPromptMessage = service.projectMessage(service.messageRow.get(promptRes.promptMsg.id), userName);
    shouldEmitRoomState = true;
  }
  if (actor !== 'user' && actor !== 'system' && prompt) {
    const nowIso = new Date().toISOString();
    for (const row of service.openPromptMessages.all(id)) {
      const prev = rowMessage(row, userName);
      if (!prev || prev.id === eventId || prev.promptAnswer) continue;
      const sameSender = prev.senderId === actor;
      const sameTask = Boolean(taskId && prev.taskId === taskId);
      if (!sameSender && !sameTask) continue;
      service.store.save('messages', {
        id: prev.id,
        awaitingReply: false,
        promptAnswer: {
          by: actor,
          answeredAt: nowIso,
          closed: true,
          reason: '已由新提问替代',
          answers: [],
        },
      });
      const projected = service.projectMessage(service.messageRow.get(prev.id), userName);
      if (projected) supersededMessages.push(projected);
    }
    for (const row of service.recentVisibleMessages.all(id)) {
      const prev = rowMessage(row, userName);
      if (!prev || prev.id === eventId || prev.prompt?.questions?.length || !prev.awaitingReply) continue;
      if (prev.senderId !== actor && !(taskId && prev.taskId === taskId)) continue;
      service.store.save('messages', { id: prev.id, awaitingReply: false });
      const projected = service.projectMessage(service.messageRow.get(prev.id), userName);
      if (projected) supersededMessages.push(projected);
    }
  }
  if (actor === 'user' || prompt || awaitingReply || supersededMessages.length) {
    shouldEmitRoomState = true;
  }
  return { updatedPromptMessage, supersededMessages, shouldEmitRoomState };
}

export function send(service, id, input, actor, options = {}) {
  id = idOf(id, 'room');
  actor = identity(actor).id;
  const clientId = input.clientId === undefined ? undefined : identifier(input.clientId, '客户端发送 ID');
  const callId = options.callId;
  let promptChanges;
  const result = service.store.transaction(() => {
    const card = normalizeCard(input.card ?? options.card);
    const excludeFromContext = Boolean(options.excludeFromContext || input.exclude_from_context);
    const room = actor === 'system' && (options.webhookNotify !== undefined || Boolean(card))
      ? service.store.get('rooms', id) || fail('会话不存在', 404)
      : service.room(id, actor);
    if (room.archivedAt) fail('该群聊已归档，请先移出归档后再发送消息', 409);
    const userName = service.currentUserName();
    const eventId = options.eventId || callId || randomUUID();
    const existing = rowMessage(service.messageRow.get(eventId), userName);
    if (existing) {
      if (existing.roomId !== id || existing.senderId !== actor || existing.callId !== callId) fail('发送身份已被占用', 409);
      return service.messageReceipt(existing);
    }
    if (clientId) {
      const previous = rowMessage(service.messageByClient.get(id, actor, clientId), userName);
      if (previous) return service.messageReceipt(previous);
    }
    const draft = prepareMessage(service, { input, actor, room, userName, id, card });
    const conflict = sequenceConflict(service, id, actor, options, userName);
    if (conflict) return conflict;
    const { message, taskId } = saveMessage(service, draft, {
      id, actor, options, input, eventId, callId, clientId, card, excludeFromContext,
    });
    const { prompt, promptRes, awaitingReply } = draft;
    promptChanges = updatePromptState(service, { id, actor, userName, eventId, promptRes, prompt, taskId, awaitingReply });
    const saved = rowMessage(service.messageRow.get(message.id), userName);
    if (!excludeFromContext) service.platform.recordRoomMessageActivity?.(saved);
    if (!options.skipDelivery) service.platform.queueMessage(saved);
    return service.messageReceipt(saved);
  });
  if (!promptChanges) return result;
  const { updatedPromptMessage, supersededMessages, shouldEmitRoomState } = promptChanges;
  if (updatedPromptMessage) service.emit('message', updatedPromptMessage);
  for (const msg of supersededMessages) {
    if (!msg.internalOnly) service.emit('message', msg);
  }
  if (!result.message.internalOnly) service.emit('message', result.message);
  if (shouldEmitRoomState) service.emit('room', { id });
  return result;
}
