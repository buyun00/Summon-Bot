import { avatar } from './avatars.js';
import { esc, formatTime } from './dom.js';
import { renderHubIdeaBubble, renderHubNotificationBubble, renderHubQuestionBubble } from './hub-feed.js';
import { botAvatar, messagePreview, nameOf, ownerName, serverUserProfile } from './identity.js';
import { extractMentionsFromText, isMentionBoundaryAfter } from './input-size.js';
import { collectMessageMedia, renderMessageAttachments, renderMessageImageGallery } from './media.js';
import { botMention, renderDelivery, renderReference, richText } from './message-parts.js';
import { renderMessagePrompt } from './prompt-card.js';
import { botById, roomById, state, ui } from './state.js';
import { renderMessageAcks, renderTaskHandoffList } from './timeline.js';

function formatBubbleContent(raw, room) {
  const html = richText(raw);
  if (!html || !/[@＠]/.test(raw || '')) return html;
  const memberSet = new Set(room?.members || []);
  const bots = [...(state.bots || [])]
    .filter(b => b && b.name)
    .sort((a, b) => {
      const lenDiff = b.name.length - a.name.length;
      if (lenDiff !== 0) return lenDiff;
      return (memberSet.has(b.id) ? 1 : 0) - (memberSet.has(a.id) ? 1 : 0);
    });
  if (!bots.length) return html;
  const parts = html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<a\b[\s\S]*?<\/a>|<[^>]+>)/g);
  return parts.map((segment, index) => {
    if (index % 2 === 1 || !/[@＠]/.test(segment)) return segment;
    let out = '';
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i];
      let matched = null;
      if ((ch === '@' || ch === '＠') && (i === 0 || !/[A-Za-z0-9._-]/.test(segment[i - 1]))) {
        for (const bot of bots) {
          const escapedName = esc(bot.name);
          if (segment.slice(i + 1, i + 1 + escapedName.length) === escapedName) {
            const nextChar = segment[i + 1 + escapedName.length] || '';
            if (isMentionBoundaryAfter(bot.name, nextChar)) {
              matched = { bot, len: escapedName.length };
              break;
            }
          }
        }
      }
      if (matched) {
        const b = matched.bot;
        out += `<button type="button" class="inline-bubble-mention" data-action="open-bot-details" data-id="${esc(b.id)}" style="--member-color:${esc(botAvatar(b).color || 'var(--accent)')}">${avatar(b.id, 16, '')}<span>${esc(b.name)}</span></button>`;
        i += matched.len;
      } else {
        out += ch;
      }
    }
    return out;
  }).join('');
}

function renderMentionChip(id) {
  return id === 'user'
    ? `<span class="bot-mention is-user-mention">@${esc(ownerName())}</span>`
    : botMention(id);
}

function renderMentionAvatar(id) {
  if (id === 'user') {
    const label = ownerName() || '我';
    return `<span class="mention-stack-dot is-user" title="${esc(label)}">${esc(label.slice(0, 1))}</span>`;
  }
  const bot = botById(id);
  const color = bot ? botAvatar(bot).color : 'var(--accent)';
  return `<span class="mention-stack-dot" style="--member-color:${esc(color)}">${avatar(id, 16, '')}</span>`;
}

function renderTopMentions(message, rawTopMentions, msgRoom) {
  const unique = [...new Set(rawTopMentions || [])].filter(Boolean);
  if (!unique.length) return '';
  const members = Array.isArray(msgRoom?.members) ? msgRoom.members : [];
  const otherMembers = members.filter(id => id && id !== message.senderId && id !== 'system' && id !== 'platform');
  const isAllMembers = otherMembers.length >= 3 && otherMembers.every(id => unique.includes(id));
  const shouldCollapse = isAllMembers || unique.length > 2;
  const expanded = Boolean(ui.expandedMentionMessages?.has(message.id));

  if (!shouldCollapse) {
    return `<div class="bubble-target">${unique.map(renderMentionChip).join('')}</div>`;
  }

  if (!expanded) {
    const firstId = unique[0];
    const firstName = firstId === 'user' ? ownerName() : (botById(firstId)?.name || nameOf(firstId));
    const stackIds = unique.slice(0, 3);
    const label = isAllMembers
      ? `@全体成员`
      : `@${firstName} 等 ${unique.length} 人`;
    const countSuffix = isAllMembers ? `<span class="mention-summary-count">${unique.length}人</span>` : '';
    return `<div class="bubble-target is-collapsed"><button type="button" class="mention-summary-trigger" data-action="toggle-mentions" data-id="${esc(message.id)}" aria-expanded="false">
      <span class="mention-avatar-stack" aria-hidden="true">${stackIds.map(renderMentionAvatar).join('')}</span>
      <span class="mention-summary-label">${esc(label)}</span>${countSuffix}
      <span class="mention-summary-chevron" aria-hidden="true">▾</span>
    </button></div>`;
  }

  return `<div class="bubble-target is-expanded">${unique.map(renderMentionChip).join('')}<button type="button" class="mention-collapse-btn" data-action="toggle-mentions" data-id="${esc(message.id)}" aria-expanded="true">收起 ▴</button></div>`;
}

export function renderChatMessage(message, timeline, grouped, isGroup, previous = null, workingBotIds = null, roomId = ui.roomId, attachedHandoffs = [], ctx = null) {
  if (message?._hubVirtual === 'question') return renderHubQuestionBubble(message);
  if (message?._hubVirtual === 'idea') return renderHubIdeaBubble(message);
  if (message?.card) return renderHubNotificationBubble(message, roomId);
  const sender = message.senderId, own = sender === 'user', platform = ['system', 'platform'].includes(sender);
  const senderLabel = own ? (serverUserProfile()?.displayName || nameOf(sender)) : (message.senderName || nameOf(sender));
  const rawParent = message.replyTo ? (ctx?.byId ? ctx.byId.get(message.replyTo) : timeline.find(item => item.id === message.replyTo)) : null;
  const showReplyQuote = Boolean(message.replyTo && message.replyTo !== previous?.id && !rawParent?.promptResponse);
  const parent = showReplyQuote ? rawParent : null;
  const mentions = message.mentions || [];
  const identity = own || grouped || (!isGroup && !platform) ? '' : `<div class="message-identity"><strong>${esc(senderLabel)}</strong><time datetime="${esc(message.createdAt)}" title="${esc(formatTime(message.createdAt,true))}">${formatTime(message.createdAt)}</time></div>`;
  const ownTime = own && message.createdAt ? `<time class="outgoing-time" datetime="${esc(message.createdAt)}" title="${esc(formatTime(message.createdAt,true))}">${formatTime(message.createdAt)}</time>` : '';
  const msgAvatarKey = `msg:${roomId || ''}:${message.id}`;
  const isSenderWorking = Boolean(workingBotIds?.has(sender));
  const liveMsgKey = isSenderWorking || window.SummonAvatars?.has?.(msgAvatarKey) ? msgAvatarKey : '';
  const avatarSlot = own || (!isGroup && !platform) ? '' : grouped ? '<span class="message-avatar-spacer"></span>' : botById(sender)
    ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(sender)}" aria-label="查看 ${esc(nameOf(sender))}">${avatar(sender,36,liveMsgKey,isSenderWorking ? 'work' : 'idle')}</button>`
    : `<span class="message-avatar">${avatar(sender,36,'')}</span>`;
  const reply = showReplyQuote ? `<button type="button" class="reply-quote" data-action="open-reference" data-kind="event" data-id="${esc(message.replyTo)}">
    <strong>${esc(parent ? nameOf(parent.senderId) : '引用消息')}</strong><span>${esc(parent ? messagePreview(parent) : '查看原文')}</span></button>` : '';
  const promptHtml = !own ? renderMessagePrompt(message, timeline, { ctx }) : '';
  const detailsHtml = message.details
    ? `<details class="msg-details"><summary>展开技术明细</summary><div class="msg-details-body">${richText(message.details)}</div></details>`
    : '';
  const handoffsHtml = attachedHandoffs.length
    ? `<details class="msg-task-handoffs"><summary>协作过程（${attachedHandoffs.length} 条内部交接）</summary>${renderTaskHandoffList(attachedHandoffs)}</details>`
    : '';
  const { images, fileAttachments, nonImageRefs } = collectMessageMedia(message);
  const msgRoom = roomById(roomId);
  const inlineMentionIds = new Set(extractMentionsFromText(msgRoom, message.content || '', []));
  const topMentions = mentions.filter(id => !inlineMentionIds.has(id));
  const formattedContent = message.content ? formatBubbleContent(message.content, msgRoom) : '';
  const hasStructuredMarkdown = Boolean(formattedContent && /class="md-h\b|<table\b|<hr\b/i.test(formattedContent));
  const isArticle = !own && !platform && !message.compact && (message.presentation === 'article' || (message.presentation !== 'bubble' && hasStructuredMarkdown));
  const supersededInfo = ctx?.supersededBy?.get(message.id) || null;
  const supersededBanner = supersededInfo
    ? `<div class="msg-superseded-banner" role="note"><span><strong>已由 ${esc(supersededInfo.senderName)} 更正</strong>${supersededInfo.note ? `：${esc(supersededInfo.note)}` : ''}</span><button type="button" class="msg-correction-jump" data-action="jump-to-prompt-msg" data-msg-id="${esc(supersededInfo.messageId)}">查看新版</button></div>`
    : '';
  const supersedesBadge = message.supersedes
    ? `<div class="msg-supersedes-badge" role="note"><span>${message.correctionNote ? `更正：${esc(message.correctionNote)}` : '更正了早先消息'}</span><button type="button" class="msg-correction-jump" data-action="jump-to-prompt-msg" data-msg-id="${esc(message.supersedes)}">定位旧消息</button></div>`
    : '';
  if (message.compact && !message.prompt) {
    const compactLabel = own ? '画布 / 页面调整指令' : `${senderLabel} · 页面操作记录`;
    const compactPreview = messagePreview(message).slice(0, 72);
    return `<article data-message-id="${esc(message.id)}" data-motion-key="message:${esc(message.clientId || message.id)}"
        class="chat-message ${own ? 'outgoing' : 'incoming'} is-compact-op">
      <div class="bubble-column"><div class="message-bubble"><details class="compact-op-details">
        <summary><span>${esc(compactLabel)}</span>${compactPreview ? `<span>· ${esc(compactPreview)}</span>` : ''}</summary>
        <div class="compact-op-body">${formattedContent ? `<div class="message-content">${formattedContent}</div>` : ''}${detailsHtml}${renderMessageImageGallery(images)}${renderMessageAttachments(fileAttachments)}${nonImageRefs.length ? `<div class="reference-list">${nonImageRefs.map(ref => renderReference(ref)).join('')}</div>` : ''}</div>
      </details></div>${renderDelivery(message)}</div></article>`;
  }
  const msgResultMeta = message.delivery_meta?.result_id ? message.delivery_meta : null;
  const msgResultItems = Array.isArray(message.delivery_metas) && message.delivery_metas.length
    ? message.delivery_metas.filter(m => m?.result_id)
    : null;
  const resultAttrs = `${msgResultMeta ? ` data-result-id="${esc(msgResultMeta.result_id)}" data-result-revision="${esc(msgResultMeta.result_revision || 1)}"` : ''}${msgResultItems ? ` data-result-items="${esc(JSON.stringify(msgResultItems))}"` : ''}`;
  return `<article data-message-id="${esc(message.id)}" data-motion-key="message:${esc(message.clientId || message.id)}"${resultAttrs}
      class="chat-message ${own ? 'outgoing' : 'incoming'} ${isGroup ? 'in-group' : 'direct-message'} ${grouped ? 'continuation' : ''} ${platform ? 'system-message' : ''} ${isArticle ? 'is-article' : ''} ${supersededInfo ? 'is-superseded' : ''}"
      style="--member-color:${own || platform ? 'var(--accent)' : esc(botAvatar(sender).color)}">
    ${avatarSlot}
    <div class="bubble-column">${identity}<div class="message-bubble" tabindex="0">${supersededBanner}${supersedesBadge}${reply}
      ${renderTopMentions(message, topMentions, msgRoom)}
      ${formattedContent ? `<div class="message-content">${formattedContent}</div>` : ''}
      ${detailsHtml}
      ${promptHtml}
      ${renderMessageImageGallery(images)}
      ${renderMessageAttachments(fileAttachments)}
      ${nonImageRefs.length ? `<div class="reference-list">${nonImageRefs.map(ref => renderReference(ref)).join('')}</div>` : ''}
      ${renderMessageAcks(message, timeline, ctx)}
      ${ownTime}
    </div>${handoffsHtml}${renderDelivery(message)}</div></article>`;
}
