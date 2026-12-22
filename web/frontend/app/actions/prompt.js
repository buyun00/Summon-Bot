import { render, toast } from '../commands.js';
import { $ } from '../dom.js';
import { isExecPromptSecret, skipExecPromptCard, submitExecPromptCard } from '../execution-prompts.js';
import { getPromptDraft, openSecretPromptModal, resolvePromptTarget, skipPromptCard, submitPromptCard } from '../prompts.js';
import { loadOlderMessages } from '../room-data.js';
import { ui } from '../state.js';

export const promptActions = {
  'prompt-select-all'({ element }) {
    const msgId = element.dataset.msgId, qid = element.dataset.qid;
    const targetRoomId = element.dataset.targetRoom || null;
    if (!msgId || !qid) return;
    const resolved = resolvePromptTarget(msgId, targetRoomId);
    const q = resolved?.message?.prompt?.questions?.find(item => item.id === qid);
    if (!q?.options?.length) return;
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    const allIds = q.options.map(opt => opt.id);
    const allSelected = allIds.every(id => qDraft.selected.includes(id));
    qDraft.selected = allSelected ? [] : allIds;
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    render();
    return;
  },
  'prompt-toggle'({ element }) {
    const msgId = element.dataset.msgId, qid = element.dataset.qid, optId = element.dataset.optId, mode = element.dataset.mode;
    if (!msgId || !qid || !optId) return;
    const instant = element.dataset.instant === '1' && mode !== 'multi';
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    if (mode === 'multi') {
      const idx = qDraft.selected.indexOf(optId);
      if (idx >= 0) qDraft.selected.splice(idx, 1);
      else qDraft.selected.push(optId);
    } else if (instant) {
      qDraft.selected = [optId];
      qDraft.custom = '';
    } else {
      qDraft.selected = qDraft.selected[0] === optId ? [] : [optId];
      if (qDraft.selected.length) qDraft.custom = '';
    }
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    if (instant) {
      return submitPromptCard(msgId, element.dataset.targetRoom || null);
    }
    render();
    return;
  },
  'prompt-dock-collapse'({ element }) {
    const key = element.dataset.dockKey;
    if (key) {
      ui.collapsedPromptDocks.add(key);
      ui.expandedPromptDocks.delete(key);
    }
    return render();
  },
  'prompt-dock-expand'({ element }) {
    const key = element.dataset.dockKey;
    if (key) ui.collapsedPromptDocks.delete(key);
    return render();
  },
  'prompt-dock-toggle-form'({ element }) {
    const key = element.dataset.dockKey;
    if (key) {
      ui.collapsedPromptDocks.delete(key);
      if (ui.expandedPromptDocks.has(key)) ui.expandedPromptDocks.delete(key);
      else ui.expandedPromptDocks.add(key);
    }
    return render();
  },
  async 'jump-to-prompt-msg'({ element }) {
    const msgId = element.dataset.msgId;
    if (!msgId) return;
    const findAnchor = () => $('.messages [data-message-id="' + CSS.escape(msgId) + '"]');
    let anchor = findAnchor();
    if (!anchor && ui.historyCursor) {
      for (let attempt = 0; attempt < 2 && !anchor && ui.historyCursor; attempt++) {
        try { await loadOlderMessages(); } catch { break; }
        anchor = findAnchor();
      }
    }
    if (anchor) {
      anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
      anchor.classList.add('is-flash-highlight');
      setTimeout(() => anchor.classList.remove('is-flash-highlight'), 1400);
    } else {
      toast(ui.historyCursor ? '目标消息在更早历史中，请继续点击「更早的消息」加载' : '未在当前群历史中找到该消息');
    }
    return;
  },
  'prompt-secret-open'({ element }) {
    return openSecretPromptModal(element.dataset.msgId, element.dataset.targetRoom || null);
  },
  'prompt-submit'({ element }) {
    return submitPromptCard(element.dataset.msgId, element.dataset.targetRoom || null);
  },
  'prompt-skip'({ element }) {
    return skipPromptCard(element.dataset.msgId, element.dataset.targetRoom || null);
  },
  'exec-prompt-toggle-secret'({ element }) {
    const key = element.dataset.execKey;
    if (!key) return;
    const next = !isExecPromptSecret(key, element.dataset.question || '');
    ui.execPromptMasked.set(key, next);
    return render();
  },
  'exec-prompt-select'({ element }) {
    const key = element.dataset.execKey, choiceId = element.dataset.choiceId;
    if (!key || !choiceId) return;
    ui.execPromptDrafts.set(key, choiceId);
    return submitExecPromptCard(key, choiceId);
  },
  'exec-prompt-submit'({ element }) {
    return submitExecPromptCard(element.dataset.execKey);
  },
  'exec-prompt-skip'({ element }) {
    return skipExecPromptCard(element.dataset.execKey);
  },
};
