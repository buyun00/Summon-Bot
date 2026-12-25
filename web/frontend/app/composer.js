import { renderAttachmentDrafts } from './attachments.js';
import { avatar } from './avatars.js';
import { $, $$, esc, icon } from './dom.js';
import { renderRoomExecutionDrawer } from './execution-drawer.js';
import { activeRoomPendingRequests, collectRoomPendingActions, renderPendingPromptDock } from './execution-prompts.js';
import { botAvatar, messagePreview, nameOf } from './identity.js';
import { renderComposerSpeedButton, renderComposerSpeedPopover, syncComposerSendSpeed } from './inference-speed.js';
import {
  composerFormOf, getComposerText, isMentionBoundaryAfter, isRichComposer, resizeComposer,
  roomMentionBots, updateComposerButton,
} from './input-size.js';
import { renderReference, renderRoomSuspendedBanner } from './message-parts.js';
import { schedulePersistClientSession } from './session.js';
import {
  DRAFT_ROOM_ID, attachmentDrafts, attachmentLimit, composerKey, isSummonHubRoom, roomById,
  roomPresentation, ui,
} from './state.js';
import { renderUnifiedWorkBand } from './work-band.js';
import { collectRoomActivityItems, currentRoomWorkState, selectedRoomTask, summarizeRoomWork } from './work-state.js';

function buildMentionChipElement(bot) {
  const chip = document.createElement('span');
  chip.className = 'inline-mention-chip';
  chip.contentEditable = 'false';
  chip.dataset.mentionId = bot.id;
  chip.dataset.mentionName = bot.name;
  chip.style.setProperty('--member-color', botAvatar(bot).color || 'var(--accent)');
  chip.innerHTML = `${avatar(bot.id, 18, '')}<span class="inline-mention-name">${esc(bot.name)}</span>`;
  return chip;
}
export function setComposerEditorValue(el, text, room) {
  if (!el) return;
  const raw = String(text || '');
  if (!isRichComposer(el)) {
    el.value = raw;
    return;
  }
  el.innerHTML = '';
  if (!raw) return;
  const bots = roomMentionBots(room).sort((a, b) => b.name.length - a.name.length);
  const frag = document.createDocumentFragment();
  let buf = '';
  const flushBuf = () => {
    if (!buf) return;
    const lines = buf.split('\n');
    lines.forEach((line, idx) => {
      if (idx > 0) frag.appendChild(document.createElement('br'));
      if (line) frag.appendChild(document.createTextNode(line));
    });
    buf = '';
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    let matched = null;
    if ((ch === '@' || ch === '＠') && (i === 0 || !/[A-Za-z0-9._-]/.test(raw[i - 1]))) {
      for (const bot of bots) {
        if (!bot.name) continue;
        if (raw.slice(i + 1, i + 1 + bot.name.length) === bot.name) {
          const nextChar = raw[i + 1 + bot.name.length] || '';
          if (isMentionBoundaryAfter(bot.name, nextChar)) {
            matched = bot;
            break;
          }
        }
      }
    }
    if (matched) {
      flushBuf();
      frag.appendChild(buildMentionChipElement(matched));
      i += matched.name.length;
    } else {
      buf += ch;
    }
  }
  flushBuf();
  el.appendChild(frag);
  window.SummonAvatars?.hydrate?.(el);
}
export const composerMentionState = {
  open: false,
  roomId: null,
  query: '',
  node: null,
  start: 0,
  end: 0,
  candidates: [],
  activeIndex: 0,
};
export function closeComposerMentionPopover() {
  composerMentionState.open = false;
  composerMentionState.node = null;
  composerMentionState.candidates = [];
  composerMentionState.activeIndex = 0;
  for (const host of $$('.composer-mention-popover-host')) {
    if (host.innerHTML) host.innerHTML = '';
  }
}
function detectComposerMentionRange(el) {
  if (!isRichComposer(el)) return null;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const node = sel.anchorNode;
  if (!node || !el.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
  const offset = sel.anchorOffset;
  const before = (node.nodeValue || '').slice(0, offset);
  const match = before.match(/(?:^|[^A-Za-z0-9._-])([@＠]([^\s@＠]{0,24}))$/);
  if (!match) return null;
  return {
    node,
    start: offset - match[1].length,
    end: offset,
    query: match[2] || '',
  };
}
export function renderComposerMentionPopover(el) {
  const host = el?.closest('.composer-shell-wrap')?.querySelector('.composer-mention-popover-host');
  if (!host) return;
  if (!composerMentionState.open || !composerMentionState.candidates.length) {
    if (host.innerHTML) host.innerHTML = '';
    return;
  }
  const html = `<div class="composer-mention-popover" role="listbox" aria-label="选择要 @ 的 Bot">${composerMentionState.candidates.map((bot, idx) => {
    const color = botAvatar(bot).color || 'var(--accent)';
    const roleLabel = bot.role_id && bot.role_id !== 'custom' ? (bot.role_id === 'eggbot' ? '群助手' : bot.role_id) : '';
    return `<button type="button" class="composer-mention-item ${idx === composerMentionState.activeIndex ? 'is-active' : ''}" role="option" aria-selected="${idx === composerMentionState.activeIndex}" data-action="pick-inline-mention" data-id="${esc(bot.id)}" style="--member-color:${esc(color)}">
      ${avatar(bot.id, 28, '')}
      <span class="composer-mention-item-copy"><strong>${esc(bot.name)}</strong>${roleLabel ? `<small>${esc(roleLabel)}</small>` : ''}</span>
    </button>`;
  }).join('')}</div>`;
  host.innerHTML = html;
  window.SummonAvatars?.hydrate?.(host);
  const active = $('.composer-mention-item.is-active', host);
  active?.scrollIntoView?.({ block: 'nearest' });
}
export function syncComposerMentionPopover(el) {
  if (!el || !isRichComposer(el) || el._composing) return;
  const form = composerFormOf(el);
  const roomId = form?.dataset.roomId;
  const room = roomId && roomId !== DRAFT_ROOM_ID ? roomById(roomId) : null;
  if (!room) { closeComposerMentionPopover(); return; }
  const found = detectComposerMentionRange(el);
  if (!found) { closeComposerMentionPopover(); return; }
  const q = found.query.trim().toLowerCase();
  const candidates = roomMentionBots(room).filter(bot => {
    if (!q) return true;
    return String(bot.name || '').toLowerCase().includes(q)
      || String(bot.role_id || '').toLowerCase().includes(q)
      || String(bot.id || '').toLowerCase().includes(q);
  });
  if (!candidates.length) { closeComposerMentionPopover(); return; }
  const prevId = composerMentionState.open ? composerMentionState.candidates[composerMentionState.activeIndex]?.id : null;
  const nextIndex = prevId ? Math.max(0, candidates.findIndex(b => b.id === prevId)) : 0;
  composerMentionState.open = true;
  composerMentionState.roomId = room.id;
  composerMentionState.query = found.query;
  composerMentionState.node = found.node;
  composerMentionState.start = found.start;
  composerMentionState.end = found.end;
  composerMentionState.candidates = candidates;
  composerMentionState.activeIndex = nextIndex;
  renderComposerMentionPopover(el);
}
export function insertInlineMention(el, bot) {
  if (!el || !bot || !isRichComposer(el)) return;
  const form = composerFormOf(el);
  const roomId = form?.dataset.roomId;
  const node = composerMentionState.node;
  const chip = buildMentionChipElement(bot);
  const space = document.createTextNode(' ');
  const sel = window.getSelection();
  if (node && el.contains(node) && node.nodeType === Node.TEXT_NODE) {
    const val = node.nodeValue || '';
    const before = val.slice(0, composerMentionState.start);
    const after = val.slice(composerMentionState.end);
    const parent = node.parentNode;
    if (before) parent.insertBefore(document.createTextNode(before), node);
    parent.insertBefore(chip, node);
    const trailing = document.createTextNode(' ' + after.replace(/^\s/, ''));
    parent.insertBefore(trailing, node);
    parent.removeChild(node);
    if (sel) {
      const range = document.createRange();
      range.setStart(trailing, 1);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } else {
    el.appendChild(chip);
    el.appendChild(space);
    if (sel) {
      const range = document.createRange();
      range.setStart(space, 1);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  window.SummonAvatars?.hydrate?.(chip);
  closeComposerMentionPopover();
  if (roomId) {
    ui.drafts[composerKey(roomId)] = getComposerText(el);
    schedulePersistClientSession(500);
  }
  resizeComposer(el);
  el.focus();
}

export function selectedMentions(room) {
  const value = ui.draftTargets[composerKey(room.id)];
  return (Array.isArray(value) ? value : value ? [value] : []).filter(id => room.members.includes(id));
}

function composerQuotes(room, selectedReply, anchoredTask) {
  const inlineQuoteItems = [];
  const canvasDesign = ui.canvasDesignModeByRoom?.[composerKey(room.id)] || null;
  const canvasPrefill = ui.canvasPrefillByRoom?.[composerKey(room.id)] || null;
  if (canvasDesign) {
    const recipient = canvasDesign.leadId ? `@${nameOf(canvasDesign.leadId)}` : '主对话';
    inlineQuoteItems.push(`<div class="composer-inline-quote is-canvas-design">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">改页面</span>
        <span class="composer-quote-text">调整画布（canvas/${esc(canvasDesign.file || 'index.html')}）· 定向交给 ${esc(recipient)}，不刷群聊流</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="canvas-design-cancel" aria-label="退出改页面模式">${icon('close', 14)}</button>
    </div>`);
  } else if (canvasPrefill) {
    inlineQuoteItems.push(`<div class="composer-inline-quote is-canvas-design">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">画布指令</span>
        <span class="composer-quote-text">定向发给 @${esc(canvasPrefill.targetName || nameOf(canvasPrefill.targetBotId))}（不串用原草稿）</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="canvas-prefill-cancel" aria-label="取消画布预填并恢复原草稿">${icon('close', 14)}</button>
    </div>`);
  }
  if (anchoredTask) {
    inlineQuoteItems.push(`<div class="composer-inline-quote is-task">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">任务</span>
        <span class="composer-quote-text">针对「${esc(anchoredTask.title)}」补充/纠偏</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-task-anchor" aria-label="取消任务关联">${icon('close', 14)}</button>
    </div>`);
  }
  if (isSummonHubRoom(room) && ui.hubCrossReply) {
    const cr = ui.hubCrossReply;
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">回原群</span>
        <span class="composer-quote-author">${esc(cr.roomName)} · ${esc(cr.senderName)}：</span>
        <span class="composer-quote-text">${esc(cr.preview)}</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon('close', 14)}</button>
    </div>`);
  }
  if (isSummonHubRoom(room) && ui.draftIdeaTweak) {
    const tw = ui.draftIdeaTweak;
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-idea-tweak">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">微调建议</span>
        <span class="composer-quote-text">${esc(tw.title || tw.summary || 'Summon 建议')}</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-idea-tweak" aria-label="取消微调建议">${icon('close', 14)}</button>
    </div>`);
  }
  if (selectedReply) {
    const replyLabel = selectedReply.card
      ? (selectedReply.card.source_room_name || selectedReply.card.title || '动态卡片')
      : nameOf(selectedReply.senderId);
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply">
      <button type="button" class="composer-quote-jump" data-action="jump-to-prompt-msg" data-msg-id="${esc(selectedReply.id)}" data-no-press-scale title="定位到原消息">
        ${selectedReply.card ? '' : avatar(selectedReply.senderId, 16, '')}
        <span class="composer-quote-author">${esc(replyLabel)}：</span>
        <span class="composer-quote-text">${esc(messagePreview(selectedReply))}</span>
      </button>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-reply" aria-label="取消回复">${icon('close', 14)}</button>
    </div>`);
  }
  const hasInlineContext = inlineQuoteItems.length > 0;
  const inlineContext = hasInlineContext ? `<div class="composer-context">${inlineQuoteItems.join('')}</div>` : '';
  return { hasInlineContext, inlineContext };
}

function composerReplyState(room, selectedReply, work) {
  const pendingItems = collectRoomPendingActions(room);
  const hasStructuredPrompt = pendingItems.some(it => it.type === 'prompt');
  const pendingPromptDock = hasStructuredPrompt ? renderPendingPromptDock(room) : '';
  const topPendingReply = pendingItems.find(it => it.type === 'reply');
  const task = roomPresentation(room) === 'companion' ? null : selectedRoomTask(room);
  const hasTaskWaitingUser = pendingItems.some(it => it.type === 'task_waiting') || Boolean(
    task && !task.gate?.locked && !task.user_replied_at && !task.runtime_status && (
      task.awaiting_user ||
      task.status === 'awaiting_user' ||
      (task.status === 'waiting' && (
        task.has_prompt ||
        (Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user'))
      ))
    )
  );
  const awaitingReplyGlow = !hasStructuredPrompt && !activeRoomPendingRequests().length && Boolean(
    topPendingReply || hasTaskWaitingUser || work?.hasWaitingInput
  );
  const dismissWaitingBtn = awaitingReplyGlow && Boolean(topPendingReply || hasTaskWaitingUser)
    ? `<button type="button" class="composer-dismiss-wait" data-action="dismiss-awaiting-reply" ${ui.dismissingRooms.has(composerKey(ui.roomId)) ? 'disabled' : ''} ${topPendingReply ? `data-msg-id="${esc(topPendingReply.message.id)}"` : ''} title="关闭等待回复（告诉 Bot 不用等）" aria-label="关闭等待回复"><span>不回复</span>${icon('close', 13)}</button>`
    : '';
  const canvasDesign = ui.canvasDesignModeByRoom?.[composerKey(room.id)] || null;
  const canvasPrefill = ui.canvasPrefillByRoom?.[composerKey(room.id)] || null;
  const composerPlaceholder = canvasDesign
    ? `说说想怎么调整画布 ${canvasDesign.file || 'index.html'} 的布局、数据或交互…`
    : canvasPrefill
      ? `编辑后定向发送给 ${canvasPrefill.targetName || '负责伙伴'}…`
      : isSummonHubRoom(room) && ui.hubCrossReply
        ? `直接回复到「${ui.hubCrossReply.roomName}」…`
    : isSummonHubRoom(room) && ui.draftIdeaTweak
      ? '说说想怎么调整这条建议…'
      : selectedReply
        ? `回复 ${selectedReply.card ? (selectedReply.card.source_room_name || selectedReply.card.title || '该动态') : nameOf(selectedReply.senderId)}…`
        : topPendingReply
          ? `回复 ${topPendingReply.message.senderName || nameOf(topPendingReply.message.senderId)}…`
          : hasTaskWaitingUser
            ? '输入回复以继续任务…'
            : isSummonHubRoom(room)
              ? '随手问点什么、搜动态，或说“几天后提醒我…”'
              : `给 ${room.name} 发消息`;
  return { hasStructuredPrompt, pendingPromptDock, awaitingReplyGlow, dismissWaitingBtn, composerPlaceholder };
}

function patchComposerBanners(refs, suspendedBanner, pendingPromptDock, references) {
  const refsHtml = references.length
    ? `<div class="reference-list draft-references">${references.map(ref => `<span>${renderReference(ref)}
      <button type="button" class="icon-button" aria-label="移除引用" data-action="remove-reference" data-kind="${esc(ref.kind)}" ${ref.kind === 'workspace_file' ? `data-workspace-id="${esc(ref.workspace_id)}" data-path="${esc(ref.path)}"` : `data-id="${esc(ref.id)}"`}>${icon('close',14)}</button></span>`).join('')}</div>`
    : '';
  const bannersHtml = `${suspendedBanner}${pendingPromptDock}${renderAttachmentDrafts()}${refsHtml}`;
  const activeInPromptDock = document.activeElement?.matches?.('.prompt-custom-input') && refs.banners.contains(document.activeElement);
  if (!activeInPromptDock && refs._bannersSig !== bannersHtml) {
    refs._bannersSig = bannersHtml;
    refs.banners.innerHTML = bannersHtml;
    window.SummonAvatars?.hydrate?.(refs.banners);
  }
}

function patchAttachmentMenu(refs, room, sending) {
  if (refs.plusBtn.disabled !== sending) refs.plusBtn.disabled = sending;
  const attachOpen = ui.menu === 'attach' && !sending;
  refs.plusBtn.setAttribute('aria-expanded', String(attachOpen));
  if (refs.attachMenuHost) {
    const atLimit = attachmentDrafts(room.id).length >= attachmentLimit;
    const attachMenuHtml = attachOpen
      ? `<div class="context-menu composer-attach-menu" role="menu">
          <button type="button" role="menuitem" data-action="attach-image" ${atLimit ? 'disabled' : ''}>${icon('image', 17)}<span>图片</span></button>
          <button type="button" role="menuitem" data-action="attach-file" ${atLimit ? 'disabled' : ''}>${icon('folder', 17)}<span>文件</span></button>
        </div>`
      : '';
    if (refs._attachMenuSig !== attachMenuHtml) {
      refs._attachMenuSig = attachMenuHtml;
      refs.attachMenuHost.innerHTML = attachMenuHtml;
      if (attachOpen) {
        const m = $('.composer-attach-menu', refs.attachMenuHost);
        if (m) window.SummonMotion?.animateMenuIn?.(m);
      }
    }
  }
}

function syncComposerInput(input, room, ck, composerPlaceholder) {
  if (isRichComposer(input)) {
    if (input.dataset.placeholder !== composerPlaceholder) input.dataset.placeholder = composerPlaceholder;
  } else if (input.placeholder !== composerPlaceholder) {
    input.placeholder = composerPlaceholder;
  }
  const desiredDraft = ui.drafts[ck] || '';
  if (!input._composing && getComposerText(input) !== desiredDraft) {
    setComposerEditorValue(input, desiredDraft, room);
    resizeComposer(input);
  } else {
    updateComposerButton(input);
  }
}

export function patchChatComposer(refs, room, members, liveWorkItems, liveWork) {
  const ck = composerKey(room.id);
  const items = liveWorkItems ?? collectRoomActivityItems(room, members);
  const work = liveWork !== undefined ? liveWork : summarizeRoomWork(room, items);
  const drawerOpen = ui.openRoomExecution === room.id;
  const drawer = drawerOpen ? renderRoomExecutionDrawer(room, items) : '';
  const workBand = renderUnifiedWorkBand(room, items, work, drawerOpen);
  const hasWorkShell = Boolean(workBand || drawer);
  const wsSummary = currentRoomWorkState(room)?.summary || null;
  const workStateClass = (wsSummary?.visible ? (wsSummary.tone === 'warn' ? 'is-waiting' : '') : (work?.hasWaitingInput ? 'is-waiting' : work?.isQuiet ? 'is-quiet' : ''));

  const references = ui.draftReferences[ck] || [];
  const selectedReply = ui.draftReplies[ck];
  const anchoredTask = ui.draftTaskByRoom[ck];
  const { hasInlineContext, inlineContext } = composerQuotes(room, selectedReply, anchoredTask);
  const suspendedBanner = renderRoomSuspendedBanner();
  const { hasStructuredPrompt, pendingPromptDock, awaitingReplyGlow, dismissWaitingBtn, composerPlaceholder }
    = composerReplyState(room, selectedReply, work);
  patchComposerBanners(refs, suspendedBanner, pendingPromptDock, references);

  // Shell classes (GPU glow halo & ring toggled purely via class!)
  refs.shellWrap.classList.toggle('has-expanded-radius', hasWorkShell || hasInlineContext);
  refs.shellWrap.classList.toggle('is-awaiting-reply', awaitingReplyGlow);
  refs.shell.classList.toggle('has-work', hasWorkShell);
  refs.shell.classList.toggle('has-context', hasInlineContext);
  refs.shell.classList.toggle('drawer-open', drawerOpen);
  refs.shell.classList.toggle('is-waiting', workStateClass === 'is-waiting');
  refs.shell.classList.toggle('is-quiet', workStateClass === 'is-quiet');
  refs.shell.classList.toggle('has-pending-prompt', hasStructuredPrompt);
  refs.shell.classList.toggle('is-awaiting-reply', awaitingReplyGlow);

  // Top slot (drawer + work band + inline context): ignore live ticking elapsed strings in sig!
  const topHtml = `${drawer}${workBand}${inlineContext}`;
  const topSig = topHtml.replace(/(data-live-timer[^>]*>)[^<]*/g, '$1').replace(/(data-live-quiet-duration[^>]*>)[^<]*/g, '$1');
  if (refs._composerTopSig !== topSig) {
    const prevScrollEl = refs.composerTop.querySelector('.work-goals-scroll');
    const savedScrollTop = prevScrollEl
      ? prevScrollEl.scrollTop
      : (drawerOpen ? (Number(ui.workDrawerScrollTopByRoom[room.id]) || 0) : 0);
    if (prevScrollEl && drawerOpen) ui.workDrawerScrollTopByRoom[room.id] = prevScrollEl.scrollTop;
    refs._composerTopSig = topSig;
    refs.composerTop.innerHTML = topHtml;
    const nextScrollEl = refs.composerTop.querySelector('.work-goals-scroll');
    if (nextScrollEl) {
      const clampAndRestore = () => {
        const target = savedScrollTop > 0
          ? Math.min(savedScrollTop, Math.max(0, nextScrollEl.scrollHeight - nextScrollEl.clientHeight))
          : 0;
        nextScrollEl.scrollTop = target;
      };
      clampAndRestore();
      requestAnimationFrame(clampAndRestore);
      nextScrollEl.addEventListener('scroll', () => {
        ui.workDrawerScrollTopByRoom[room.id] = nextScrollEl.scrollTop;
      }, { passive: true });
    }
    window.SummonAvatars?.hydrate?.(refs.composerTop);
  }

  // Keep the form and editor mounted during updates.
  patchAttachmentMenu(refs, room, ui.sendingRooms.has(ck));
  syncComposerSendSpeed(refs.sendBtn, room);
  syncComposerInput(refs.input, room, ck, composerPlaceholder);

  // Tools slot (speed toggle replaces the old manual privacy-input button; vault remains in Settings)
  const toolsHtml = `${dismissWaitingBtn}${renderComposerSpeedButton(room)}`;
  if (refs._toolsSig !== toolsHtml) {
    refs._toolsSig = toolsHtml;
    refs.tools.innerHTML = toolsHtml;
  }

  // Composer-anchored speed popover (mounted outside .composer-shell to avoid backdrop-filter fixed-sheet clipping)
  if (refs.speedPopoverHost) {
    const speedPopoverHtml = renderComposerSpeedPopover(room);
    if (refs._speedPopoverSig !== speedPopoverHtml) {
      refs._speedPopoverSig = speedPopoverHtml;
      refs.speedPopoverHost.innerHTML = speedPopoverHtml;
    }
  }
}
