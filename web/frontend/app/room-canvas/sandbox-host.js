import {
  activeNodeId, isSummonHubRoom, isArchivedRoom, roomById, ui, composerKey, newClientId, roomPath,
} from '../state.js';
import {
  installCanvasSplitResizer, isCanvasChatCollapsed, readSplitChatWidth,
  renderCanvasChatFab, setCanvasChatCollapsed, syncAutoCollapseLeftSidebar,
} from './split-pane.js';
import { disposeRoomCanvas, mountRoomCanvas } from './canvas-mount.js';
import {
  cacheKeyOf, pendingCanvasSendByRoom, activeMounts, collectThemeSnapshot, viewModeByRoom,
  clearPendingCanvasSend,
} from './canvas-state.js';
import {
  getRoomCanvasCatalog, isRoomCanvasActive, probeRoomCanvas, getRoomCanvasViewState, resolveDefaultCanvasFile,
  historyForFile, readHomePref, writeHomePref, writeSessionView,
} from './catalog.js';
import { esc, icon, $ } from '../dom.js';
import { roomFilesCache, roomWorkspaceIdOf, fetchWorkspaceRaw } from './canvas-files.js';
import { selectRoom, render, api, toast, closeFloatingMenus } from '../commands.js';
import { setComposerEditorValue } from '../composer.js';
import { resizeComposer } from '../input-size.js';
import { resolveCanvasDesignLeadId } from './canvas-rpc.js';
import { DEFAULT_WORKBENCH_HTML } from './workbench-template.js';

export { roomWorkspaceIdOf } from './canvas-files.js';
export { getRoomCanvasCatalog, getRoomCanvasViewState, isRoomCanvasActive, probeRoomCanvas } from './catalog.js';
export { resolveCanvasDesignLeadId } from './canvas-rpc.js';
export { disposeRoomCanvas, disposeAllCanvasesExcept, mountRoomCanvas } from './canvas-mount.js';
export { installCanvasSplitResizer, isCanvasChatCollapsed, syncAutoCollapseLeftSidebar } from './split-pane.js';

export function isRoomChatVisible(roomId, nodeId = activeNodeId()) {
  if (!isRoomCanvasActive(roomId, nodeId)) return true;
  if (ui.detailOpen) return false;
  return !isCanvasChatCollapsed(roomId, nodeId);
}

const probeTimers = new Map(); // cacheKey -> timeoutId

function patchCanvasNotice(refs, key, showCanvas, catalog, viewState) {
  if (refs.canvasNotice) {
    const pendingSend = showCanvas ? pendingCanvasSendByRoom.get(key) : null;
    const fileHist = historyForFile(catalog, viewState.file || 'index.html');
    const parts = [];
    if (viewState.crashNotice) {
      parts.push(`<div class="canvas-recovery-banner" role="alert">
        <span>${esc(viewState.crashNotice)}</span>
        <div class="canvas-recovery-actions">
          <button type="button" class="secondary-button small-button" data-action="canvas-retry">重试</button>
          ${fileHist.length ? '<button type="button" class="secondary-button small-button" data-action="canvas-rollback">回滚上一版</button>' : ''}
          <button type="button" class="secondary-button small-button" data-action="canvas-design-start">改页面</button>
          <button type="button" class="icon-button" data-action="canvas-dismiss-notice" aria-label="关闭提示">${icon('close', 14)}</button>
        </div>
      </div>`);
    }
    if (showCanvas && viewState.updateAvailable && viewState.updateAvailable.file === viewState.file) {
      parts.push(`<div class="canvas-update-banner" role="status">
        <span>画布已有新版本</span>
        <div class="canvas-recovery-actions">
          <button type="button" class="primary-button small-button" data-action="canvas-reload">立即刷新</button>
          <button type="button" class="icon-button" data-action="canvas-dismiss-update" aria-label="忽略更新">${icon('close', 14)}</button>
        </div>
      </div>`);
    }
    if (pendingSend) {
      const compact = pendingSend.text.replace(/\s+/g, ' ');
      const previewHtml = compact.length > 120
        ? `<details class="canvas-send-confirm-details"><summary>${esc(compact.slice(0, 120))}…（展开全文）</summary><pre class="canvas-send-confirm-full">${esc(pendingSend.text)}</pre></details>`
        : `<small>${esc(compact)}</small>`;
      parts.push(`<div class="canvas-send-confirm-banner" role="region" aria-label="确认画布发送指令">
        <div class="canvas-send-confirm-copy">
          <strong>画布请求定向发给 @${esc(pendingSend.targetName)}</strong>
          ${previewHtml}
        </div>
        <div class="canvas-recovery-actions">
          <button type="button" class="primary-button small-button" data-action="canvas-confirm-send">确认发送</button>
          <button type="button" class="secondary-button small-button" data-action="canvas-prefill-send">填到输入框</button>
          <button type="button" class="secondary-button small-button" data-action="canvas-cancel-send">取消</button>
        </div>
      </div>`);
    }
    const noticeHtml = parts.join('');
    if (refs._canvasNoticeSig !== noticeHtml) {
      refs._canvasNoticeSig = noticeHtml;
      refs.canvasNotice.innerHTML = noticeHtml;
    }
  }
}

export function patchRoomCanvasStage(refs, room) {
  if (!refs?.canvasStage || !refs?.messages || !room) return;
  const nodeId = activeNodeId();
  if (isSummonHubRoom(room) || isArchivedRoom(room)) {
    disposeRoomCanvas(room.id, nodeId);
    syncAutoCollapseLeftSidebar(false);
    refs.layout?.classList.remove('has-canvas-split');
    refs.conversation?.classList.remove('is-canvas-split', 'is-canvas-chat-collapsed');
    refs.canvasStage.hidden = true;
    if (refs.canvasResizer) refs.canvasResizer.hidden = true;
    if (refs.chatPaneHead) refs.chatPaneHead.hidden = true;
    refs.messages.hidden = false;
    if (refs.canvasNotice && refs._canvasNoticeSig !== '') {
      refs._canvasNoticeSig = '';
      refs.canvasNotice.innerHTML = '';
    }
    if (refs.canvasChatFab && refs._canvasChatFabSig !== '') {
      refs._canvasChatFabSig = '';
      refs.canvasChatFab.innerHTML = '';
    }
    return;
  }
  const key = cacheKeyOf(room.id, nodeId);
  const catalog = getRoomCanvasCatalog(room.id, nodeId);
  if (ui.protocolReady && ((!catalog.checkedAt && !catalog.failedAt) || refs._probedCanvasKey !== key) && !catalog.loading) {
    refs._probedCanvasKey = key;
    void probeRoomCanvas(room, { force: false, nodeId });
  }
  const viewState = getRoomCanvasViewState(room.id, nodeId);
  const activeFile = resolveDefaultCanvasFile(catalog, viewState.file);
  if (catalog.files.length && viewState.file !== activeFile) {
    viewState.file = activeFile;
  }
  const showCanvas = viewState.mode === 'canvas';
  const chatCollapsed = showCanvas && isCanvasChatCollapsed(room.id, nodeId);
  const detailCoversChat = showCanvas && Boolean(ui.detailOpen);
  const showRightChatPane = showCanvas && !chatCollapsed && !detailCoversChat;

  syncAutoCollapseLeftSidebar(showRightChatPane);
  refs.layout?.classList.toggle('has-canvas-split', showCanvas);
  refs.conversation?.classList.toggle('is-canvas-split', showCanvas);
  refs.conversation?.classList.toggle('is-canvas-chat-collapsed', showCanvas && (chatCollapsed || detailCoversChat));
  refs.canvasStage.hidden = !showCanvas;
  if (refs.canvasResizer) refs.canvasResizer.hidden = !showRightChatPane;
  if (refs.chatPaneHead) refs.chatPaneHead.hidden = !showRightChatPane;
  refs.messages.hidden = false;
  if (showCanvas && refs.split && !refs.split.style.getPropertyValue('--canvas-chat-width')) {
    refs.split.style.setProperty('--canvas-chat-width', `${readSplitChatWidth()}px`);
  }

  patchCanvasNotice(refs, key, showCanvas, catalog, viewState);

  if (refs.canvasChatFab) {
    const fabHtml = showCanvas && chatCollapsed && !detailCoversChat ? renderCanvasChatFab(room) : '';
    if (refs._canvasChatFabSig !== fabHtml) {
      refs._canvasChatFabSig = fabHtml;
      refs.canvasChatFab.innerHTML = fabHtml;
    }
  }

  if (showCanvas) {
    const fresh = Boolean(viewState.fresh);
    delete viewState.fresh;
    void mountRoomCanvas(refs.canvasStage, room, { file: viewState.file || 'index.html', nodeId, fresh });
  }
}

export function notifyRoomCanvasDataChanged(roomId, reason = 'data.changed', nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  const mount = activeMounts.get(key);
  if (mount?.ready && mount.port) {
    try { mount.port.postMessage({ kind: 'event', type: reason, payload: { roomId } }); } catch {}
  }
}

export function notifyRoomCanvasEvent(roomId, type, payload = null) {
  const nodeId = activeNodeId();
  const room = roomById(roomId);
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) return;
  const key = cacheKeyOf(roomId, nodeId);
  if (['file', 'message', 'change', 'state'].includes(type)) {
    roomFilesCache.delete(key);
  }
  if (['message', 'execution', 'file', 'room', 'change', 'state'].includes(type)) {
    clearTimeout(probeTimers.get(key));
    const timer = setTimeout(() => {
      probeTimers.delete(key);
      const liveRoom = roomById(roomId);
      if (liveRoom && activeNodeId() === nodeId && !isArchivedRoom(liveRoom) && !getRoomCanvasCatalog(roomId, nodeId).loading) {
        void probeRoomCanvas(liveRoom, { force: true, nodeId });
      }
    }, type === 'file' ? 250 : 700);
    probeTimers.set(key, timer);
  }
}

export function notifyAllCanvasesThemeChanged() {
  const theme = collectThemeSnapshot();
  for (const mount of activeMounts.values()) {
    if (mount.ready && mount.port) {
      try { mount.port.postMessage({ kind: 'event', type: 'theme.changed', payload: theme }); } catch {}
    }
  }
}

export function renderRoomCanvasHeaderControls(room) {
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) return '';
  const nodeId = activeNodeId();
  const catalog = getRoomCanvasCatalog(room.id, nodeId);
  const viewState = getRoomCanvasViewState(room.id, nodeId);
  const hasCanvas = catalog.files.length > 0;
  const activeCanvas = viewState.mode === 'canvas';
  const targetFile = resolveDefaultCanvasFile(catalog, viewState.file);
  const fileHist = historyForFile(catalog, targetFile);
  const menuOpen = ui.menu === 'canvas-menu';
  const chatCollapsed = isCanvasChatCollapsed(room.id, nodeId);
  const homePref = readHomePref(room.id, nodeId);
  const isCanvasHome = homePref?.mode === 'canvas' && (homePref.file || 'index.html') === targetFile;

  const menuHtml = menuOpen
    ? `<div class="context-menu canvas-header-menu" role="menu">
        ${catalog.files.length > 1 ? catalog.files.map(f =>
          `<button type="button" role="menuitem" data-action="canvas-switch" data-file="${esc(f.name)}" class="${activeCanvas && viewState.file === f.name ? 'is-active' : ''}">
            <span>${esc(f.name.replace(/\.html?$/i, ''))}</span>${activeCanvas && viewState.file === f.name ? icon('check', 14) : ''}
          </button>`
        ).join('') + '<div class="context-menu-sep"></div>' : ''}
        ${activeCanvas ? `<button type="button" role="menuitem" data-action="canvas-chat-toggle">${icon('panel', 15)}<span>${chatCollapsed ? '展开右侧对话栏' : '收起对话栏（全屏看画布）'}</span></button>` : ''}
        <button type="button" role="menuitem" data-action="canvas-design-start">${icon('edit', 15)}<span>${hasCanvas ? '让 AI 改页面' : '让 AI 定制画布'}</span></button>
        <button type="button" role="menuitem" data-action="canvas-apply-workbench">${icon('layers', 15)}<span>套用工作台模板</span></button>
        ${hasCanvas ? `<button type="button" role="menuitem" data-action="canvas-set-home">${icon('pin', 15)}<span>${isCanvasHome ? '恢复群聊为默认首页' : '设此画布为本端首页'}</span></button>` : ''}
        ${activeCanvas ? `<button type="button" role="menuitem" data-action="canvas-reload">${icon('refresh', 15)}<span>重新加载画布</span></button>` : ''}
        ${fileHist.length ? `<button type="button" role="menuitem" data-action="canvas-rollback">${icon('back', 15)}<span>回滚上一版（${fileHist.length}）</span></button>` : ''}
      </div>`
    : '';

  if (hasCanvas || activeCanvas) {
    return `<div class="canvas-mode-group menu-anchor">
      <div class="canvas-mode-switch" role="tablist" aria-label="切换群聊与画布">
        <button type="button" role="tab" aria-selected="${!activeCanvas}" class="canvas-mode-btn ${!activeCanvas ? 'is-active' : ''}" data-action="canvas-mode-chat">群聊</button>
        <button type="button" role="tab" aria-selected="${activeCanvas}" class="canvas-mode-btn ${activeCanvas ? 'is-active' : ''}" data-action="canvas-mode-canvas" data-file="${esc(targetFile)}">画布</button>
      </div>
      <button type="button" class="icon-button canvas-more-btn ${menuOpen ? 'is-active' : ''}" data-action="canvas-menu-toggle" aria-expanded="${menuOpen}" title="画布选项" aria-label="画布选项">${icon('more', 16)}</button>
      ${menuHtml}
    </div>`;
  }

  return `<div class="canvas-mode-group menu-anchor">
    <button type="button" class="canvas-create-pill ${menuOpen ? 'is-active' : ''}" data-action="canvas-menu-toggle" aria-expanded="${menuOpen}" title="画布与工作台">${icon('layers', 14)}<span>画布</span></button>
    ${menuHtml}
  </div>`;
}

function captureNormalDraft(ck) {
  const fromDesign = ui.canvasDesignModeByRoom?.[ck]?.savedDraft;
  const fromPrefill = ui.canvasPrefillByRoom?.[ck]?.savedDraft;
  if (fromDesign) return fromDesign;
  if (fromPrefill) return fromPrefill;
  return {
    text: ui.drafts[ck] || '',
    targets: [...(ui.draftTargets[ck] || [])],
    references: [...(ui.draftReferences[ck] || [])],
    attachments: [...(ui.draftAttachments[ck] || [])],
    reply: ui.draftReplies[ck] || null,
    task: ui.draftTaskByRoom[ck] || null,
  };
}

function applySavedDraft(ck, saved) {
  if (!saved) return;
  ui.drafts[ck] = saved.text || '';
  ui.draftTargets[ck] = Array.isArray(saved.targets) ? saved.targets : [];
  ui.draftReferences[ck] = Array.isArray(saved.references) ? saved.references : [];
  ui.draftAttachments[ck] = Array.isArray(saved.attachments) ? saved.attachments : [];
  if (saved.reply) ui.draftReplies[ck] = saved.reply;
  else delete ui.draftReplies[ck];
  if (saved.task) ui.draftTaskByRoom[ck] = saved.task;
  else delete ui.draftTaskByRoom[ck];
}

function clearTransientComposer(ck) {
  ui.drafts[ck] = '';
  ui.draftTargets[ck] = [];
  ui.draftReferences[ck] = [];
  ui.draftAttachments[ck] = [];
  delete ui.draftReplies[ck];
  delete ui.draftTaskByRoom[ck];
}

export function restoreCanvasDesignDraft(roomId) {
  const ck = composerKey(roomId);
  const design = ui.canvasDesignModeByRoom?.[ck];
  if (!design) return;
  const saved = design.savedDraft;
  delete ui.canvasDesignModeByRoom[ck];
  applySavedDraft(ck, saved);
}

export function restoreCanvasPrefillDraft(roomId) {
  const ck = composerKey(roomId);
  const prefill = ui.canvasPrefillByRoom?.[ck];
  if (!prefill) return;
  const saved = prefill.savedDraft;
  delete ui.canvasPrefillByRoom[ck];
  applySavedDraft(ck, saved);
}

export async function openRoomChatOnly(roomId, nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  disposeRoomCanvas(roomId, nodeId);
  const next = { mode: 'chat', file: 'index.html' };
  viewModeByRoom.set(key, next);
  writeSessionView(roomId, next, nodeId);
  await selectRoom(roomId, nodeId);
}

export const canvasActions = {
  'canvas-menu-toggle'() {
    ui.menu = ui.menu === 'canvas-menu' ? null : 'canvas-menu';
    render();
  },
  'canvas-mode-chat'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    if (!activeMounts.get(key)?.ready) disposeRoomCanvas(room.id);
    else clearPendingCanvasSend(key, '已切回群聊');
    const prev = getRoomCanvasViewState(room.id);
    const next = { ...prev, mode: 'chat' };
    viewModeByRoom.set(key, next);
    writeSessionView(room.id, next);
    ui.menu = null;
    render();
  },
  'canvas-mode-canvas'({ element }) {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const file = resolveDefaultCanvasFile(catalog, element?.dataset?.file || prev.file);
    const key = cacheKeyOf(room.id);
    const next = {
      mode: 'canvas',
      file,
      ...(prev.updateAvailable && prev.updateAvailable.file === file ? { updateAvailable: prev.updateAvailable } : {}),
    };
    viewModeByRoom.set(key, next);
    writeSessionView(room.id, next);
    ui.menu = null;
    render();
  },
  'canvas-switch'({ element }) {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const file = element?.dataset?.file || 'index.html';
    const key = cacheKeyOf(room.id);
    disposeRoomCanvas(room.id);
    const next = { mode: 'canvas', file };
    viewModeByRoom.set(key, next);
    writeSessionView(room.id, next);
    ui.menu = null;
    render();
  },
  'canvas-reload'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const prev = getRoomCanvasViewState(room.id);
    const file = prev.file || 'index.html';
    disposeRoomCanvas(room.id);
    const next = { mode: 'canvas', file, fresh: true };
    viewModeByRoom.set(cacheKeyOf(room.id), next);
    writeSessionView(room.id, next);
    ui.menu = null;
    render();
  },
  'canvas-dismiss-update'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const prev = getRoomCanvasViewState(room.id);
    delete prev.updateAvailable;
    render();
  },
  async 'canvas-confirm-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    const pending = pendingCanvasSendByRoom.get(key);
    if (!pending) return;
    pendingCanvasSendByRoom.delete(key);
    render();
    try {
      const payload = {
        text: pending.text,
        mentions: [pending.targetBotId],
        directed: true,
        compact: pending.compact,
        clientId: newClientId(),
      };
      const res = await api(roomPath(room.id) + '/messages', 'POST', payload, { nodeId: pending.nodeId, clientId: payload.clientId });
      toast(`已定向发送给 ${pending.targetName}`);
      pending.resolve({ ok: true, messageId: res?.message?.id || null });
    } catch (err) {
      toast(err?.message || '发送失败', true);
      pending.reject(err);
    }
  },
  'canvas-chat-collapse'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    setCanvasChatCollapsed(room.id, true);
    ui.menu = null;
    render();
  },
  'canvas-chat-expand'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    setCanvasChatCollapsed(room.id, false);
    if (ui.detailOpen) ui.detailOpen = false;
    ui.menu = null;
    render();
    requestAnimationFrame(() => {
      const msgEl = $('.messages');
      if (msgEl) msgEl.scrollTop = msgEl.scrollHeight;
      $('#message-input')?.focus();
    });
  },
  'canvas-chat-toggle'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const next = !isCanvasChatCollapsed(room.id);
    setCanvasChatCollapsed(room.id, next);
    if (!next && ui.detailOpen) ui.detailOpen = false;
    ui.menu = null;
    render();
  },
  'canvas-prefill-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    const pending = pendingCanvasSendByRoom.get(key);
    if (!pending) return;
    pendingCanvasSendByRoom.delete(key);
    if (isRoomCanvasActive(room.id)) {
      setCanvasChatCollapsed(room.id, false);
      if (ui.detailOpen) ui.detailOpen = false;
    }
    const ck = composerKey(room.id);
    const savedDraft = captureNormalDraft(ck);
    delete ui.canvasDesignModeByRoom[ck];
    clearTransientComposer(ck);
    ui.canvasPrefillByRoom[ck] = {
      targetBotId: pending.targetBotId,
      targetName: pending.targetName,
      directed: true,
      compact: pending.compact,
      savedDraft,
    };
    ui.drafts[ck] = pending.text;
    pending.reject(new Error('已填到底部输入框供编辑发送'));
    render();
    const input = $('#message-input');
    if (input) {
      setComposerEditorValue(input, pending.text, room);
      resizeComposer(input);
      input.focus();
    }
  },
  'canvas-prefill-cancel'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    restoreCanvasPrefillDraft(room.id);
    render();
  },
  'canvas-cancel-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    clearPendingCanvasSend(cacheKeyOf(room.id), '用户已取消发送');
    render();
  },
  'canvas-retry'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const prev = getRoomCanvasViewState(room.id);
    disposeRoomCanvas(room.id);
    const next = { mode: 'canvas', file: prev.file || 'index.html', fresh: true };
    viewModeByRoom.set(cacheKeyOf(room.id), next);
    writeSessionView(room.id, next);
    render();
  },
  'canvas-dismiss-notice'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const prev = getRoomCanvasViewState(room.id);
    viewModeByRoom.set(cacheKeyOf(room.id), { mode: prev.mode, file: prev.file });
    render();
  },
  'canvas-set-home'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const targetFile = resolveDefaultCanvasFile(catalog, prev.file);
    const currentHome = readHomePref(room.id);
    const same = currentHome?.mode === 'canvas' && (currentHome.file || 'index.html') === targetFile;
    if (same) {
      writeHomePref(room.id, { mode: 'chat' });
      toast('已恢复「群聊」为本端默认首页');
    } else {
      writeHomePref(room.id, { mode: 'canvas', file: targetFile });
      toast('已设当前画布为本端默认首页');
    }
    ui.menu = null;
    render();
  },
  'canvas-design-start'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const leadId = resolveCanvasDesignLeadId(room);
    if (!leadId) {
      toast('当前群未配置 Summon 群主，请在群成员中加入主对话后再使用「改页面」', true);
      return;
    }
    const ck = composerKey(room.id);
    if (isRoomCanvasActive(room.id)) {
      setCanvasChatCollapsed(room.id, false);
      if (ui.detailOpen) ui.detailOpen = false;
    }
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const targetFile = resolveDefaultCanvasFile(catalog, prev.file);
    if (!ui.canvasDesignModeByRoom[ck]) {
      const savedDraft = captureNormalDraft(ck);
      delete ui.canvasPrefillByRoom[ck];
      clearTransientComposer(ck);
      ui.canvasDesignModeByRoom[ck] = { file: targetFile, leadId, savedDraft };
    } else {
      ui.canvasDesignModeByRoom[ck].file = targetFile;
      ui.canvasDesignModeByRoom[ck].leadId = leadId;
    }
    ui.menu = null;
    render();
    $('#message-input')?.focus();
  },
  'canvas-design-cancel'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    restoreCanvasDesignDraft(room.id);
    render();
  },
  async 'canvas-apply-workbench'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const roomId = room.id;
    const nodeId = activeNodeId();
    closeFloatingMenus();
    const roomWsId = roomWorkspaceIdOf(room);
    try {
      // Server-side prepareWorkspaceWrite automatically backs up existing canvas/index.html to canvas/.history/.
      await api('/api/files', 'POST', {
        space: { kind: 'workspace', id: roomWsId },
        path: 'canvas/index.html',
        content_or_source: DEFAULT_WORKBENCH_HTML,
      }, { nodeId, clientId: newClientId() });
      const liveRoom = roomById(roomId) || room;
      await probeRoomCanvas(liveRoom, { force: true, nodeId });
      disposeRoomCanvas(roomId, nodeId);
      const next = { mode: 'canvas', file: 'index.html', fresh: true };
      viewModeByRoom.set(cacheKeyOf(roomId, nodeId), next);
      writeSessionView(roomId, next, nodeId);
      toast('已套用内置工作台模板，可随时点「改页面」定制');
      if (ui.roomId === roomId && activeNodeId() === nodeId) render();
    } catch (err) {
      toast(err?.message || '套用工作台模板失败，原画布未改动', true);
    }
  },
  async 'canvas-rollback'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const roomId = room.id;
    const nodeId = activeNodeId();
    const prev = getRoomCanvasViewState(roomId, nodeId);
    const initialCatalog = getRoomCanvasCatalog(roomId, nodeId);
    const targetFile = resolveDefaultCanvasFile(initialCatalog, prev.file);
    closeFloatingMenus();
    const catalog = await probeRoomCanvas(room, { force: true, nodeId });
    const latestBackup = historyForFile(catalog, targetFile)[0];
    if (!latestBackup) {
      toast(`画布「${targetFile}」暂无可回滚的历史快照`, true);
      return;
    }
    try {
      const roomWsId = roomWorkspaceIdOf(room);
      const { bytes } = await fetchWorkspaceRaw(roomWsId, latestBackup.path, nodeId);
      // Server-side prepareWorkspaceWrite automatically archives the overwritten version before replacing.
      await api('/api/files', 'POST', {
        space: { kind: 'workspace', id: roomWsId },
        path: `canvas/${targetFile}`,
        content_or_source: new TextDecoder().decode(bytes),
      }, { nodeId, clientId: newClientId() });
      const liveRoom = roomById(roomId) || room;
      await probeRoomCanvas(liveRoom, { force: true, nodeId });
      disposeRoomCanvas(roomId, nodeId);
      const next = { mode: 'canvas', file: targetFile, fresh: true };
      viewModeByRoom.set(cacheKeyOf(roomId, nodeId), next);
      writeSessionView(roomId, next, nodeId);
      toast(`已将 ${targetFile} 回滚至 ${latestBackup.name}`);
      if (ui.roomId === roomId && activeNodeId() === nodeId) render();
    } catch (err) {
      toast(err?.message || '回滚失败，原画布未改动', true);
    }
  },
  async 'open-room-chat-only'({ element }) {
    const roomId = element?.dataset?.room || element?.dataset?.id;
    const nodeId = element?.dataset?.nodeId || activeNodeId();
    closeFloatingMenus();
    if (roomId) await openRoomChatOnly(roomId, nodeId);
  },
};
