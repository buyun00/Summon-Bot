import { changeDisplayPreference } from './appearance.js';
import { addAttachments, addDraftReference, matchAuthorizedWorkspaceFile } from './attachments.js';
import { readList } from './client.js';
import { render, renderTopbar, toast } from './commands.js';
import {
  closeComposerMentionPopover, composerMentionState, insertInlineMention,
  renderComposerMentionPopover, syncComposerMentionPopover,
} from './composer.js';
import { $, $$ } from './dom.js';
import { submitExecPromptCard } from './execution-prompts.js';
import { composerFormOf, getComposerText, isRichComposer, readComposerEditor, resizeComposer } from './input-size.js';
import { reportComposingSignal } from './presence.js';
import { isPromptReady } from './prompt-card.js';
import { getPromptDraft, resolvePromptTarget, submitPromptCard, syncPromptSubmitButton } from './prompts.js';
import { persistClientSession, schedulePersistClientSession } from './session.js';
import { attachmentMaxBytes, composerKey, mergedRoomMessages, state, ui } from './state.js';
import { findPromptAnswer } from './timeline.js';

function onEditorInput(event) {
  if (event.target.id === 'display-zoom') return changeDisplayPreference('zoom', Number(event.target.value));
  if (event.target.id === 'display-font') return changeDisplayPreference('font', Number(event.target.value));
  if (event.target.id === 'create-bot-name') $('#create-bot-submit').disabled = !event.target.value.trim();
  if (event.target.id === 'message-input') {
    const el = event.target;
    const form = composerFormOf(el);
    if (isRichComposer(el)) {
      const read = readComposerEditor(el);
      if (!read.text && !read.mentionIds.length && el.innerHTML) el.innerHTML = '';
      if (form?.dataset.roomId) {
        ui.drafts[composerKey(form.dataset.roomId)] = read.text;
        reportComposingSignal(form.dataset.roomId, Boolean(read.text.trim()));
      }
      syncComposerMentionPopover(el);
    } else if (form?.dataset.roomId) {
      ui.drafts[composerKey(form.dataset.roomId)] = el.value;
      reportComposingSignal(form.dataset.roomId, Boolean(el.value.trim()));
    }
    resizeComposer(el);
    schedulePersistClientSession(500);
  }
  if (event.target.id === 'room-search') { ui.roomQuery = event.target.value; renderTopbar(); }
  if (event.target.matches('.prompt-custom-input')) {
    const msgId = event.target.dataset.msgId, qid = event.target.dataset.qid, mode = event.target.dataset.mode;
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    qDraft.custom = event.target.value;
    if (mode === 'single' && qDraft.custom.trim()) {
      qDraft.selected = [];
      const card = event.target.closest('.prompt-card');
      for (const btn of $$('.prompt-option.selected', event.target.closest('.prompt-question') || card)) {
        btn.classList.remove('selected');
        btn.setAttribute('aria-pressed', 'false');
      }
    }
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    syncPromptSubmitButton(msgId, event.target.closest('.prompt-card'), event.target.dataset.targetRoom || null);
  }
  if (event.target.matches('.exec-prompt-input')) {
    const key = event.target.dataset.execKey;
    ui.execPromptDrafts.set(key, event.target.value);
    const card = event.target.closest('.exec-pending-card');
    const submitBtn = card?.querySelector('[data-action="exec-prompt-submit"]');
    if (submitBtn) submitBtn.disabled = !ui.protocolReady || ui.execPromptBusy.has(key) || !event.target.value.trim();
  }
}

function onEditorMousedown(event) {
  const mentionBtn = event.target?.closest?.('[data-action="pick-inline-mention"]');
  if (mentionBtn) {
    event.preventDefault();
    return;
  }
  if (composerMentionState.open && !event.target?.closest?.('.composer-mention-popover') && event.target?.id !== 'message-input' && !event.target?.closest?.('#message-input')) {
    closeComposerMentionPopover();
  }
}

function handleMentionKey(event, target) {
  if (!composerMentionState.open || !composerMentionState.candidates.length) return false;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    composerMentionState.activeIndex = (composerMentionState.activeIndex + 1) % composerMentionState.candidates.length;
    renderComposerMentionPopover(target);
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    composerMentionState.activeIndex = (composerMentionState.activeIndex - 1 + composerMentionState.candidates.length) % composerMentionState.candidates.length;
    renderComposerMentionPopover(target);
    return true;
  }
  if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault();
    const chosen = composerMentionState.candidates[composerMentionState.activeIndex];
    if (chosen) insertInlineMention(target, chosen);
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    closeComposerMentionPopover();
    return true;
  }
  return false;
}

function removePreviousMention(event, target) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
  let chipToRemove = null;
  if (sel.anchorNode === target && sel.anchorOffset > 0) {
    const prev = target.childNodes[sel.anchorOffset - 1];
    if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('inline-mention-chip')) chipToRemove = prev;
  } else if (sel.anchorNode?.nodeType === Node.TEXT_NODE && sel.anchorOffset === 0) {
    const prev = sel.anchorNode.previousSibling;
    if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('inline-mention-chip')) chipToRemove = prev;
  }
  if (!chipToRemove) return;
  event.preventDefault();
  chipToRemove.remove();
  const form = composerFormOf(target);
  const read = readComposerEditor(target);
  if (!read.text && !read.mentionIds.length) target.innerHTML = '';
  if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = read.text;
  resizeComposer(target);
  syncComposerMentionPopover(target);
  schedulePersistClientSession(500);
}

function editorFor(event) {
  return event.target?.closest?.('#message-input, .prompt-custom-input, .exec-prompt-input');
}

function isCompositionKey(event, editor) {
  // WebKit can fire compositionend before the confirming keydown, leaving only 229.
  return event.isComposing || editor?._composing || event.keyCode === 229;
}

function onEditorKeydown(event) {
  if (window.SummonSecretInput?.isOpen?.()) return;
  const editor = editorFor(event);
  if (isCompositionKey(event, editor)) return;
  // Holding the confirmation key can produce ordinary Enter repeats after commit.
  if (event.key === 'Enter' && event.repeat && !event.shiftKey) {
    if (editor) event.preventDefault();
    return;
  }
  const target = editor || event.target;
  if (target?.id === 'message-input' && isRichComposer(target)) {
    if (handleMentionKey(event, target)) return;
    if (event.key === 'Backspace') {
      removePreviousMention(event, target);
      return;
    }
  }
  if (event.key !== 'Enter' || event.shiftKey) return;
  if (target?.id === 'message-input') {
    event.preventDefault();
    const button = $('#message-form button[type=submit]');
    if (!button?.disabled) $('#message-form')?.requestSubmit();
    return;
  }
  if (target.matches?.('.exec-prompt-input')) {
    event.preventDefault();
    void submitExecPromptCard(target.dataset.execKey).catch(error => toast(error.message, true));
    return;
  }
  if (target.matches?.('.prompt-custom-input')) {
    event.preventDefault();
    void submitPromptCard(target.dataset.msgId, target.dataset.targetRoom || null).catch(error => toast(error.message, true));
    return;
  }
  const execCard = target.closest?.('.exec-pending-card');
  if (execCard && !target.matches?.('[data-action="exec-prompt-skip"]')) {
    const key = execCard.dataset.execKey;
    if (key && String(ui.execPromptDrafts.get(key) ?? '').trim()) {
      event.preventDefault();
      void submitExecPromptCard(key).catch(error => toast(error.message, true));
      return;
    }
  }
  const promptCard = target.closest?.('.prompt-card[data-prompt-msg]:not(.is-answered)');
  if (promptCard && !target.matches?.('[data-action="prompt-skip"]')) {
    const msgId = promptCard.dataset.promptMsg;
    const targetRoomId = promptCard.dataset.targetRoom || null;
    const resolved = resolvePromptTarget(msgId, targetRoomId);
    if (resolved?.message?.prompt && isPromptReady(resolved.message.prompt, ui.promptDrafts.get(msgId))) {
      event.preventDefault();
      void submitPromptCard(msgId, targetRoomId).catch(error => toast(error.message, true));
      return;
    }
  }
  if (ui.activePromptMsgId && ui.view === 'chat' && !$('#modal')?.open &&
      (!target || target === document.body || target.matches?.('.messages, .message-bubble'))) {
    const msgId = ui.activePromptMsgId;
    const resolved = resolvePromptTarget(msgId, null);
    const timeline = resolved && !resolved.crossRoom ? mergedRoomMessages(ui.roomId, ui.messages) : [];
    if (resolved?.message?.prompt && (resolved.crossRoom || !findPromptAnswer(resolved.message, timeline)) && isPromptReady(resolved.message.prompt, ui.promptDrafts.get(msgId))) {
      event.preventDefault();
      void submitPromptCard(msgId, resolved.crossRoom ? resolved.room.id : null).catch(error => toast(error.message, true));
    }
  }
}

function onEditorCompositionChange(event) {
  const editor = editorFor(event);
  if (!editor) return;
  editor._composing = event.type === 'compositionstart';
  if (event.type !== 'compositionend' || editor.id !== 'message-input') return;
  const form = composerFormOf(editor);
  if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = getComposerText(editor);
  syncComposerMentionPopover(editor);
  resizeComposer(editor);
  schedulePersistClientSession(500);
}

function onEditorPaste(event) {
  if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
  const target = event.target;
  if (target && !target.closest?.('.conversation') && target.id !== 'message-input') return;
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    void addAttachments(ui.roomId, files);
    return;
  }
  const editor = target?.id === 'message-input' ? target : target?.closest?.('#message-input');
  if (editor && isRichComposer(editor)) {
    const plain = event.clipboardData?.getData('text/plain');
    if (typeof plain === 'string') {
      event.preventDefault();
      if (!document.execCommand?.('insertText', false, plain)) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const textNode = document.createTextNode(plain);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      const form = composerFormOf(editor);
      if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = getComposerText(editor);
      syncComposerMentionPopover(editor);
      resizeComposer(editor);
      schedulePersistClientSession(500);
    }
  }
}

function onEditorDrop(event) {
  if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
  if (!event.target?.closest?.('.conversation')) return;
  const files = [...(event.dataTransfer?.files || [])];
  if (!files.length) return;
  event.preventDefault();
  void addAttachments(ui.roomId, files);
}

async function onEditorNativeFileDrop(payload) {
  const roomId = ui.roomId, generation = ui.nodeGeneration;
  if (!roomId || ui.creatingRoom || ui.view !== 'chat') return;
  const items = Array.isArray(payload?.files) ? payload.files : [];
  if (!items.length) return;
  const target = typeof payload?.x === 'number' && typeof payload?.y === 'number'
    ? document.elementFromPoint(payload.x, payload.y)
    : null;
  if (target && !target.closest?.('.conversation') && document.querySelector('.conversation')) return;
  if (!Array.isArray(state.workspaces) || !state.workspaces.length) {
    try { state.workspaces = await readList('/api/workspaces'); } catch {}
    if (generation !== ui.nodeGeneration) return;
  }
  const filesToUpload = [];
  let linkedAny = false;
  for (const meta of items) {
    const wsRef = meta?.path ? matchAuthorizedWorkspaceFile(meta.path) : null;
    if (wsRef) {
      addDraftReference(roomId, wsRef);
      toast(`已关联工作区活文件：${wsRef.path}`);
      linkedAny = true;
      continue;
    }
    if (Number(meta?.size) > attachmentMaxBytes) {
      toast(`${meta?.name || '文件'} 超过 100 MB，请选择小一些的文件。`, true);
      continue;
    }
    try {
      const bytes = await window.SummonDesktop.readDroppedFile(meta.dropId);
      if (generation !== ui.nodeGeneration) return;
      const file = new File([new Uint8Array(bytes)], meta.name || 'file', { type: meta.mime || 'application/octet-stream' });
      window.SummonDesktop.registerFilePath?.(file, meta.path || '');
      filesToUpload.push(file);
    } catch (error) {
      toast(error?.message || `读取 ${meta?.name || '文件'} 失败`, true);
    }
  }
  if (linkedAny && !filesToUpload.length) {
    render();
    void persistClientSession();
  }
  if (filesToUpload.length) {
    void addAttachments(roomId, filesToUpload);
  }
}

export function installEditorEvents() {
  document.addEventListener('input', onEditorInput);
  document.addEventListener('mousedown', onEditorMousedown);
  document.addEventListener('keyup', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const editor = editorFor(event);
    if (isRichComposer(editor) && !isCompositionKey(event, editor)) syncComposerMentionPopover(editor);
  });
  document.addEventListener('mouseup', event => {
    const editor = event.target?.id === 'message-input' ? event.target : event.target?.closest?.('#message-input');
    if (editor && isRichComposer(editor)) {
      requestAnimationFrame(() => syncComposerMentionPopover(editor));
    }
  });
  document.addEventListener('keydown', onEditorKeydown);
  document.addEventListener('compositionstart', onEditorCompositionChange);
  document.addEventListener('compositionend', onEditorCompositionChange);
  document.addEventListener('focusout', onEditorCompositionChange);
  document.addEventListener('paste', onEditorPaste);
  document.addEventListener('dragover', event => {
    if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
    if (event.dataTransfer?.types?.includes('Files') && event.target?.closest?.('.conversation')) {
      event.preventDefault();
    }
  });
  document.addEventListener('drop', onEditorDrop);
  window.SummonDesktop?.onNativeFileDrop?.(onEditorNativeFileDrop);
}
