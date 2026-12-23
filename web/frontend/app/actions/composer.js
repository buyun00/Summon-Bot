import { chooseAttachments, removeAttachment, uploadAttachment } from '../attachments.js';
import { openModal, refresh, render, toast } from '../commands.js';
import { insertInlineMention } from '../composer.js';
import { $, esc, formatTime } from '../dom.js';
import { nameOf } from '../identity.js';
import { closeImageLightbox, openImageLightbox, stepImageLightbox, syncCarouselState } from '../media.js';
import { discardLocalMessage, sendLocalMessage } from '../outbox.js';
import { addReference, configurePin, openReference, restoreMessageDraft } from '../references.js';
import { persistClientSession } from '../session.js';
import { attachmentDrafts, botById, composerKey, mergedRoomMessages, roomById, sameRef, ui } from '../state.js';
import { currentRoomTasks } from '../work-state.js';

async function pinAction({ action, ref }) { await configurePin(ref,action === 'unpin'); return refresh(); }

export const composerActions = {
  'pick-inline-mention'({ id }) {
    const bot = botById(id);
    const input = $('#message-input');
    if (bot && input) insertInlineMention(input, bot);
    return;
  },
  'add-reference'() { return addReference(); },
  'open-secret-input'({ element }) {
    const rawEnvNames = element.dataset.envNames || '';
    const envNames = rawEnvNames ? rawEnvNames.split(',').map(v => v.trim()).filter(Boolean) : null;
    return window.SummonSecretInput?.openStandalone?.({
      tab: element.dataset.secretTab || (envNames?.length ? 'env' : 'vault'),
      envNames,
    });
  },
  'remove-reference'({ ref }) { ui.draftReferences[composerKey(ui.roomId)] = ui.draftReferences[composerKey(ui.roomId)].filter(item => !sameRef(item,ref)); return render(); },
  'open-reference'({ ref }) { return openReference(ref); },
  'reply-message'({ element, id }) {
    const roomId = element.dataset.room || element.closest('.chat-layout')?.dataset.roomId || ui.roomId;
    if (!roomId || roomId !== ui.roomId || !id || id.startsWith('local-')) return;
    const message = mergedRoomMessages(roomId,ui.messages).find(item => item.id === id && !item._delivery);
    ui.draftReplies[composerKey(roomId)] = message ?? { id,roomId,content:'原消息' };
    persistClientSession();
    render(); $('#message-input')?.focus(); return;
  },
  'cancel-reply'() { delete ui.draftReplies[composerKey(ui.roomId)]; persistClientSession(); return render(); },
  'cancel-task-anchor'() { delete ui.draftTaskByRoom[composerKey(ui.roomId)]; return render(); },
  'anchor-task-reply'({ element }) {
    if (!ui.roomId) return;
    const taskId = element.dataset.taskId;
    const task = currentRoomTasks(roomById(ui.roomId)).find(t => t.id === taskId);
    if (!task) return;
    ui.draftTaskByRoom[composerKey(ui.roomId)] = { id: task.id, title: task.title };
    ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = task.id;
    ui.openRoomExecution = null;
    render();
    setTimeout(() => { $('#message-input')?.focus(); }, 30);
    return;
  },
  'retry-message'({ id }) { return sendLocalMessage(ui.localMessages[composerKey(ui.roomId)]?.[id]); },
  'restore-message-draft'({ id }) { return restoreMessageDraft(ui.localMessages[composerKey(ui.roomId)]?.[id]); },
  'cancel-local-message'({ id }) { return discardLocalMessage(id); },
  'toggle-mentions'({ id }) {
    if (!id) return;
    if (!ui.expandedMentionMessages) ui.expandedMentionMessages = new Set();
    if (ui.expandedMentionMessages.has(id)) ui.expandedMentionMessages.delete(id);
    else ui.expandedMentionMessages.add(id);
    return render();
  },
  'attach-image'() { return chooseAttachments('image/*'); },
  'attach-file'() { return chooseAttachments(''); },
  'remove-attachment'({ id }) { return removeAttachment(id); },
  'retry-attachment'({ id }) {
    const item = attachmentDrafts().find(item => item.key === id);
    if (ui.protocolReady && item?.file && ['error','staged'].includes(item.status)) return uploadAttachment(ui.roomId,item);
    return;
  },
  'pin': pinAction,
  'unpin': pinAction,
  async 'copy-conversation'() {
    const text = ui.messages.map(message => nameOf(message.senderId) + ' · ' + formatTime(message.createdAt,true) + '\n' + message.content).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      return toast('已复制当前加载的会话文字');
    } catch {
      return openModal('复制已加载的会话文字', '', `<textarea class="execution-output" rows="10" aria-label="已加载的会话文字" readonly>${esc(text)}</textarea>`);
    }
  },
};

function carouselPrevAction({ action, element }) {
  const carousel = element.closest('[data-media-carousel]');
  if (carousel) {
    const cur = Number(carousel.dataset.index) || 0;
    syncCarouselState(carousel, cur + (action === 'carousel-next' ? 1 : -1));
  }
  return;
}

export const mediaActions = {
  async 'copy-code'({ element }) {
    const code = element.closest('.code-block')?.querySelector('pre code')?.textContent || '';
    await navigator.clipboard?.writeText(code);
    const before = element.textContent; element.textContent = '✓ 已复制';
    setTimeout(() => { if (element.isConnected) element.textContent = before; }, 1400);
    return;
  },
  async 'copy-message'({ element }) {
    const msgEl = element.closest('[data-message-id]');
    const msgId = msgEl?.dataset.messageId;
    const raw = msgId ? mergedRoomMessages(ui.roomId, ui.messages).find(item => item.id === msgId)?.content : '';
    const contentEl = element.closest('.bubble-column')?.querySelector('.message-content');
    const text = raw || contentEl?.innerText || contentEl?.textContent || '';
    await navigator.clipboard?.writeText(text);
    return toast('已复制消息文字');
  },
  'preview-image'({ element }) {
    let items = [];
    if (element.dataset.gallery) {
      try { items = JSON.parse(element.dataset.gallery); } catch {}
    }
    if (!Array.isArray(items) || !items.length) {
      items = [{ src: element.dataset.src, download: element.dataset.download || element.dataset.src, name: element.dataset.name || '图片预览' }];
    }
    const idx = Math.max(0, Math.min(items.length - 1, Number(element.dataset.index) || 0));
    openImageLightbox(items, idx);
    return;
  },
  'lightbox-prev'() { stepImageLightbox(-1); return; },
  'lightbox-next'() { stepImageLightbox(1); return; },
  'close-lightbox'() { closeImageLightbox(); return; },
  'carousel-prev': carouselPrevAction,
  'carousel-next': carouselPrevAction,
};
