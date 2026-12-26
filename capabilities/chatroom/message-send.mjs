import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { detectPlaintextSecret, redactText } from '../shared/redaction.mjs';
import { identity } from '../platform/contract.mjs';
import { list, identifier, references, normalizeCard, normalizeDeliveryMeta, normalizeDelegatedBy, rowMessage } from './message-data.mjs';
import { normalizePrompt, normalizePromptResponse } from './prompts.mjs';

function readMessageContent(input, actor, room, readMessage, redact) {
  let content = input.text === undefined ? '' : input.text;
  if (typeof content !== 'string' || content.length > 16000) fail('消息正文须为不超过 16000 个字符的文本');
  let details = input.details === undefined || input.details === null ? '' : input.details;
  if (typeof details !== 'string' || details.length > 64000) fail('技术明细须为不超过 64000 个字符的文本');
  let correctionNoteRaw = input.correction_note === undefined || input.correction_note === null ? '' : input.correction_note;
  if (typeof correctionNoteRaw !== 'string' || correctionNoteRaw.length > 16000) fail('更正说明须为不超过 16000 个字符的文本');
  const prompt = normalizePrompt(input.prompt);
  const promptRes = normalizePromptResponse(input.prompt_response, room, readMessage);
  if (actor === 'user') {
    const checkSecret = sample => (
      typeof sample === 'string' && sample
        ? (redact?.detectSecret
          ? redact.detectSecret(sample, { strict: true })
          : detectPlaintextSecret(sample, { strict: true }))
        : null
    );
    let hit = checkSecret(content) || checkSecret(correctionNoteRaw);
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
    const scrub = s => (typeof redact?.string === 'function' ? redact.string(s) : redactText(s));
    if (content) content = scrub(content);
    if (details) details = scrub(details);
    if (correctionNoteRaw) correctionNoteRaw = scrub(correctionNoteRaw);
  }
  const trimmedDetails = details.trim();
  const correctionNote = correctionNoteRaw.trim() || null;
  return { content, trimmedDetails, correctionNote, prompt, promptRes };
}

export class MessageWriter {
  constructor({ store, messageRow, access, redact, currentUserName, resolveTask, recordActivity, queueMessage, deliveries }) {
    this.store = store;
    this.messageRow = messageRow;
    this.access = access;
    this.redact = redact;
    this.currentUserName = currentUserName;
    this.resolveTask = resolveTask;
    this.recordActivity = recordActivity;
    this.queueMessage = queueMessage;
    this.deliveries = deliveries;
  }

  prepare({ input, actor, room, userName, id, card }) {
    const { content, trimmedDetails, correctionNote, prompt, promptRes } = readMessageContent(
      input, actor, room, msgId => rowMessage(this.messageRow.get(msgId), userName), this.redact,
    );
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
      parent = rowMessage(this.messageRow.get(reply.id), userName);
      if (parent?.roomId !== id) fail('回复对象必须是同一会话的消息');
    }
    const refs = references(input.references, '消息引用');
    for (const ref of refs) this.access.assertShareable(ref, room, actor);
    const attachments = this.access.resolveAttachments(input, actor, room, { existingRoomId: id });
    if (!content.trim() && !trimmedDetails && !attachments.length && !refs.length && !prompt && !promptRes && !card) fail('请填写正文或技术明细，或添加附件、引用或选择框');
    if (actor !== 'user' && actor !== 'system' && (Boolean(prompt) || input.awaiting_reply === true) && !content.trim()) {
      fail('发送交互选择框（prompt）或等待用户回复（awaiting_reply: true）时，必须在 text 中填写 1–2 句面向用户的简明背景或结论，不要留空或把摘要藏在折叠的 details 里');
    }
    const forSessionId = input.for_session_id ? identifier(input.for_session_id, '关联会话 ID') : null;
    const [originRef] = input.origin_message_id === undefined ? [] : references([input.origin_message_id], '关联原消息', 'event');
    const originMessageId = originRef?.id ?? parent?.originMessageId ?? (parent?.senderId === 'user' ? parent.id : null);
    const presentation = input.presentation === 'article' || input.presentation === 'bubble' ? input.presentation : null;
    const [supersedesRef] = input.supersedes === undefined || input.supersedes === null ? [] : references([input.supersedes], '更正目标', 'event');
    let supersedes = null;
    if (supersedesRef) {
      const targetMsg = rowMessage(this.messageRow.get(supersedesRef.id), userName);
      if (targetMsg?.roomId !== id) fail('更正对象必须是同一会话的消息');
      supersedes = targetMsg.id;
    }
    const directed = input.directed === true;
    const compact = input.compact === true;
    const canvasDesign = input.canvas_design === true;
    const internalOnly = !content.trim() && Boolean(trimmedDetails) && !attachments.length && !prompt && !promptRes && !card;
    const taskId = canvasDesign ? null : (input.task_id ? identifier(input.task_id, '关联任务 ID') : (parent?.taskId ?? null));
    const awaitingReply = !internalOnly && (input.awaiting_reply === true || Boolean(prompt));
    return {
      content, trimmedDetails, prompt, promptRes, mentions, parent, refs, attachments,
      forSessionId, originMessageId, internalOnly, taskId, awaitingReply,
      presentation, supersedes, correctionNote, directed, compact, canvasDesign,
    };
  }

  insert(draft, {
    id, actor, options, input, eventId, callId, clientId, card, excludeFromContext,
  }) {
    const {
      internalOnly, originMessageId, trimmedDetails, mentions, parent, forSessionId,
      prompt, promptRes, awaitingReply, content, attachments, refs,
      presentation, supersedes, correctionNote, directed, compact, canvasDesign,
    } = draft;
    const targetRoom = this.store.get('rooms', id);
    const attachmentShareRefs = (attachments || []).map(att => att?.ref || (att?.id ? { kind: 'file', id: att.id } : null)).filter(Boolean);
    this.access.commitShares([...(refs || []), ...attachmentShareRefs], targetRoom, actor);
    let { taskId } = draft;
    if (actor !== 'user' && actor !== 'system') {
      const resolvedTaskId = this.resolveTask(id, actor, {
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
        : this.store.get('platform-bots', actor)?.name || null;
    const deliveryMeta = normalizeDeliveryMeta(input.delivery_meta || card?.delivery_meta);
    const delegatedBy = actor === 'user'
      ? normalizeDelegatedBy(input.delegated_by ?? input.delegatedBy ?? options.delegatedBy)
      : undefined;
    const message = this.store.save('messages', {
      id: eventId, kind: 'message', roomId: id, senderId: actor,
      ...(senderName ? { senderName } : {}),
      author: actor === 'system' ? { kind: 'platform', id: 'platform' } : identity(actor),
      ...(delegatedBy ? { delegatedBy } : {}),
      content, ...(trimmedDetails ? { details: trimmedDetails } : {}),
      attachments, references: refs, mentions,
      replyTo: parent?.id ?? null, ...(parent ? { replyAuthorId: parent.senderId } : {}),
      ...(forSessionId ? { forSessionId } : {}),
      ...(originMessageId ? { originMessageId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(presentation ? { presentation } : {}),
      ...(supersedes ? { supersedes } : {}),
      ...(correctionNote ? { correctionNote } : {}),
      ...(directed ? { directed: true } : {}),
      ...(compact ? { compact: true } : {}),
      ...(canvasDesign ? { canvasDesign: true } : {}),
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

  enqueue(message, excludeFromContext = false, options = {}) {
    if (!excludeFromContext) this.recordActivity(message);
    if (!options.skipDelivery) this.queueMessage(message);
  }

  receipt(message) {
    return { message, deliveries: this.deliveries(message.id) };
  }

  #edit(messageId, changes, userName) {
    return this.store.transaction(() => {
      const row = this.messageRow.get(messageId);
      if (!row) return null;
      const patch = changes(JSON.parse(row.data));
      if (!patch) return null;
      this.store.save('messages', { id: messageId, ...patch });
      return this.access.project(this.messageRow.get(messageId), userName);
    });
  }

  updateCard(messageId, cardPatch, content) {
    const userName = this.currentUserName();
    return this.#edit(messageId, existing => {
      if (!existing?.card) return null;
      const card = normalizeCard({ ...existing.card, ...cardPatch });
      const patch = { card };
      if (typeof content === 'string') patch.content = content.slice(0, 16000);
      // Keep top-level delivery_meta / delivery_metas synced when folding updates card delivery metadata!
      if (cardPatch && Object.hasOwn(cardPatch, 'delivery_meta')) {
        patch.delivery_meta = cardPatch.delivery_meta || null;
      }
      if (cardPatch && Object.hasOwn(cardPatch, 'delivery_metas')) {
        patch.delivery_metas = Array.isArray(cardPatch.delivery_metas) ? cardPatch.delivery_metas : [];
      }
      return patch;
    }, userName);
  }

  acknowledge(roomId, messageId, botId, label) {
    return this.#edit(messageId, msg => {
      if (msg.roomId !== roomId || msg.senderId === botId) return null;
      const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
      // Bot-to-bot messages stay quiet unless explicitly @mentioned.
      if (msg.senderId !== 'user' && !mentions.includes(botId)) return null;
      const current = Array.isArray(msg.acks) ? msg.acks : [];
      if (current.some(item => item && item.botId === botId)) return null;
      const ack = { botId, label: String(label || '收到').slice(0, 16), at: new Date().toISOString() };
      return { acks: [...current, ack] };
    });
  }

  opening(opening_message, room, actor, included, id, { sourceRoomId = null } = {}) {
    let rawOpening = opening_message;
    if (typeof opening_message === 'string') {
      const trimmedOpening = opening_message.trim();
      let unwrapped = null;
      if (trimmedOpening.startsWith('{') && trimmedOpening.endsWith('}')) {
        try {
          const parsed = JSON.parse(trimmedOpening);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string') {
            unwrapped = parsed;
          }
        } catch {}
      }
      rawOpening = unwrapped || { text: opening_message };
    }
    const openingText = typeof rawOpening?.text === 'string' ? rawOpening.text : '';
    if (!openingText.trim() || openingText.length > 16000) fail('开场交接消息须为 1 至 16000 个字符的文本');
    const openingMentions = [...new Set(list(rawOpening.mentions, '@成员').map(member => identity(member).id))];
    if (openingMentions.some(member => !included.includes(member))) fail('开场交接消息的 @对象必须是新群成员');
    const openingRefs = references(rawOpening.references, '消息引用');
    for (const ref of openingRefs) this.access.assertShareable(ref, room, actor, included);
    const openingAttachments = this.access.resolveAttachments(rawOpening, actor, room, { members: included });
    const openingAttachmentRefs = (openingAttachments || []).map(att => att?.ref || (att?.id ? { kind: 'file', id: att.id } : null)).filter(Boolean);
    this.access.commitShares([...openingRefs, ...openingAttachmentRefs], room, actor, included);
    const senderName = actor === 'user' ? null : this.store.get('platform-bots', actor)?.name || null;
    const handoffSourceRoomId = sourceRoomId && sourceRoomId !== id ? sourceRoomId : null;
    const openId = randomUUID();
    this.store.save('messages', {
      id: openId,
      kind: 'message',
      roomId: id,
      senderId: actor,
      ...(senderName ? { senderName } : {}),
      author: identity(actor),
      content: openingText,
      attachments: openingAttachments,
      references: openingRefs,
      mentions: openingMentions,
      replyTo: null,
      roomKickoff: true,
      ...(handoffSourceRoomId ? { handoffSourceRoomId } : {}),
    });
    const userName = this.currentUserName();
    const savedOpening = rowMessage(this.messageRow.get(openId), userName);
    this.enqueue(savedOpening);
    return this.access.project(this.messageRow.get(openId), userName);
  }

  welcome(leadBotId, boundWorkspace, id) {
    const leadRecord = this.store.get('platform-bots', leadBotId);
    const wsLabel = boundWorkspace?.name || boundWorkspace?.path || '';
    const welcomeText = wsLabel
      ? `已绑定目录「${wsLabel}」，直接说你想做什么就行。`
      : '直接说你想做什么就行。';
    const openId = randomUUID();
    this.store.save('messages', {
      id: openId,
      kind: 'message',
      roomId: id,
      senderId: leadBotId,
      ...(leadRecord?.name ? { senderName: leadRecord.name } : {}),
      author: identity(leadBotId),
      content: welcomeText,
      attachments: [],
      references: [],
      mentions: [],
      replyTo: null,
    });
    return this.access.project(this.messageRow.get(openId));
  }
}
