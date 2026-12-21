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
  return `<article data-message-id="${esc(message.id)}" data-motion-key="message:${esc(message.clientId || message.id)}"
      class="chat-message ${own ? 'outgoing' : 'incoming'} ${isGroup ? 'in-group' : 'direct-message'} ${grouped ? 'continuation' : ''} ${platform ? 'system-message' : ''}"
      style="--member-color:${own || platform ? 'var(--accent)' : esc(botAvatar(sender).color)}">
    ${avatarSlot}
    <div class="bubble-column">${identity}<div class="message-bubble" tabindex="0">${reply}
      ${topMentions.length ? `<div class="bubble-target">${topMentions.map(id => id === 'user' ? `<span>@${esc(ownerName())}</span>` : botMention(id)).join('')}</div>` : ''}
      ${message.content ? `<div class="message-content">${formatBubbleContent(message.content, msgRoom)}</div>` : ''}
      ${detailsHtml}
      ${promptHtml}
      ${renderMessageImageGallery(images)}
      ${renderMessageAttachments(fileAttachments)}
      ${nonImageRefs.length ? `<div class="reference-list">${nonImageRefs.map(ref => renderReference(ref)).join('')}</div>` : ''}
      ${renderMessageAcks(message, timeline, ctx)}
      ${ownTime}
    </div>${handoffsHtml}${renderDelivery(message)}</div></article>`;
}
