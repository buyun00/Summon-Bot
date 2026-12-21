import { icon } from './dom.js';
import { DRAFT_ROOM_ID, attachmentDrafts, botById, composerKey, sendBusy, ui } from './state.js';

const supportsFieldSizing = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');

export function isRichComposer(el) {
  return Boolean(el && el.isContentEditable);
}

export function composerFormOf(el) {
  return el?.form || el?.closest?.('form') || null;
}

export function updateComposerButton(input) {
  const form = composerFormOf(input);
  const button = form?.querySelector('.composer-send');
  if (!button) return;
  const targetRoomId = form.dataset.roomId;
  const isDraft = targetRoomId === DRAFT_ROOM_ID;
  const textValue = getComposerText(input);
  const hasContent = Boolean(textValue.trim() || (!isDraft && (attachmentDrafts(targetRoomId).length || ui.draftReferences[composerKey(targetRoomId)]?.length)));
  const speedLabel = button.dataset.speedLabel || '';
  const label = isDraft ? '创建并发送' : (speedLabel ? `发送消息（${speedLabel} 加速）` : '发送消息');
  const iconSlot = button.querySelector('.composer-send-icon');
  if (iconSlot) {
    if (!iconSlot.firstElementChild) iconSlot.innerHTML = icon(button.dataset.sendIcon || 'send', 22);
  } else if (!button.firstElementChild) {
    button.innerHTML = icon('send', 22);
  }
  if (button.title !== label) {
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  const shouldDisable = (isDraft ? (!ui.protocolReady || ui.creatingRoomBusy) : sendBusy(targetRoomId)) || !hasContent;
  if (button.disabled !== shouldDisable) button.disabled = shouldDisable;
}

let composerResizeFrame = 0;

export function resizeComposer(input) {
  if (!input) return;
  updateComposerButton(input);
  if (isRichComposer(input) || supportsFieldSizing) return;
  if (composerResizeFrame) cancelAnimationFrame(composerResizeFrame);
  composerResizeFrame = requestAnimationFrame(() => {
    composerResizeFrame = 0;
    if (!input.isConnected) return;
    if (!input._cachedMaxHeight) input._cachedMaxHeight = parseFloat(getComputedStyle(input).maxHeight) || 180;
    input.style.height = 'auto';
    const height = input.scrollHeight, limit = input._cachedMaxHeight;
    input.style.height = `${Math.min(limit, height)}px`;
    input.style.overflowY = height > limit ? 'auto' : 'hidden';
  });
}

export function readComposerEditor(el) {
  if (!el) return { text: '', mentionIds: [] };
  if (!isRichComposer(el)) return { text: el.value || '', mentionIds: [] };
  const mentionIds = [];
  let text = '';
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.nodeValue || '').replace(/\u00A0/g, ' ');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.classList.contains('inline-mention-chip')) {
      const id = node.dataset.mentionId || '';
      const name = node.dataset.mentionName || '';
      if (id) mentionIds.push(id);
      if (name) text += '@' + name;
      return;
    }
    if (node.nodeName === 'BR') {
      text += '\n';
      return;
    }
    const isBlock = node.nodeName === 'DIV' || node.nodeName === 'P';
    if (isBlock && text.length && !text.endsWith('\n')) text += '\n';
    for (const child of node.childNodes) walk(child);
  };
  for (const child of el.childNodes) walk(child);
  if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR' && !mentionIds.length) {
    return { text: '', mentionIds: [] };
  }
  if (text.endsWith('\n') && el.lastChild?.nodeName === 'BR' && el.lastChild.previousSibling?.nodeName !== 'BR') {
    text = text.slice(0, -1);
  }
  return { text, mentionIds };
}

export function getComposerText(el) {
  return readComposerEditor(el).text;
}

export function isMentionBoundaryAfter(name, nextChar) {
  if (!nextChar) return true;
  if (/[\s\p{P}]/u.test(nextChar)) return true;
  if (/[A-Za-z0-9_]/.test(name.slice(-1)) && /[A-Za-z0-9_]/.test(nextChar)) return false;
  return true;
}

export function roomMentionBots(room) {
  if (!room) return [];
  return (room.members || []).map(id => botById(id)).filter(Boolean);
}

export function extractMentionsFromText(room, text, explicitIds = []) {
  const valid = new Set(room?.members || []);
  const result = [];
  for (const id of explicitIds || []) {
    if (valid.has(id) && !result.includes(id)) result.push(id);
  }
  const bots = roomMentionBots(room).sort((a, b) => b.name.length - a.name.length);
  const src = String(text || '');
  if (!src || !bots.length) return result;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch !== '@' && ch !== '＠') continue;
    if (i > 0 && /[A-Za-z0-9._-]/.test(src[i - 1])) continue;
    for (const bot of bots) {
      if (!bot.name) continue;
      if (src.slice(i + 1, i + 1 + bot.name.length) === bot.name) {
        const nextChar = src[i + 1 + bot.name.length] || '';
        if (isMentionBoundaryAfter(bot.name, nextChar)) {
          if (!result.includes(bot.id)) result.push(bot.id);
          i += bot.name.length;
          break;
        }
      }
    }
  }
  return result;
}
