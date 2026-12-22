import { avatar, groupAvatar } from './avatars.js';
import { executionError, executionLabel, formatBotModelSummary, openFileEdit, renderBotControls } from './bot-editor.js';
import { mountOrPatchChat } from './chat.js';
import { api, refresh, refreshOpenSettingsBody, renderTopbar, toast } from './commands.js';
import { markCurrentRoomRead } from './conversation-list.js';
import { $, esc, formatTime, icon } from './dom.js';
import { nameOf } from './identity.js';
import { formatMemoryScope, renderReference } from './message-parts.js';
import { selectRoom } from './navigation.js';
import {
  disposeAllCanvasesExcept, isRoomChatVisible, syncAutoCollapseLeftSidebar,
} from './room-canvas/sandbox-host.js';
import { schedulePersistClientSession } from './session.js';
import {
  DRAFT_ROOM_ID, botById, executionPath, isArchivedRoom, labels, refKey, roomById, sameRef,
  state, ui,
} from './state.js';
import { syncBotActivityDock } from './work-band.js';
import { LIVE_EXEC_STATUSES } from './work-state.js';

function canvasOverviewContext() {
  return {
    state, esc, icon, avatar, groupAvatar, labels, LIVE_EXEC_STATUSES,
    executionLabel, executionError, executionPath, refKey, sameRef,
    moreExecutions: Boolean(ui.listPages?.executions?.next_cursor),
    roomById, botById, nameOf, formatTime, formatMemoryScope, formatBotModelSummary,
    renderReference, renderBotControls, openFileEdit, api, toast, refresh, selectRoom,
  };
}
let pendingRenderFrame = 0;
export function scheduleRender() {
  if (pendingRenderFrame) return;
  pendingRenderFrame = requestAnimationFrame(() => {
    pendingRenderFrame = 0;
    render();
  });
}
export function render() {
  if (pendingRenderFrame) { cancelAnimationFrame(pendingRenderFrame); pendingRenderFrame = 0; }
  schedulePersistClientSession();
  const activeChatKey = ui.creatingRoom ? DRAFT_ROOM_ID : ui.roomId;
  const navigation = window.SummonMotion?.captureNavigation(ui.view === 'chat' ? (ui.mobileRoom ? 'chat:' + activeChatKey : 'list') : ui.view);
  renderTopbar();
  globalThis.SummonCanvasOverview?.setContext(canvasOverviewContext());
  const main = $('#main-content');
  if (ui.view === 'overview') {
    disposeAllCanvasesExcept(null);
    syncAutoCollapseLeftSidebar(false);
    const key = 'overview:canvas';
    if (main.dataset.viewKey !== key || !main.querySelector('[data-cv-host]')) {
      $('.messages', main)?._summonChatScroll?.stop();
      main.innerHTML = globalThis.SummonCanvasOverview.renderShell();
      main._usageSig = null;
      main.dataset.viewKey = key;
      main.scrollTop = 0;
    }
    globalThis.SummonCanvasOverview.mount(main);
    refreshOpenSettingsBody();
    window.SummonMotion?.finishNavigation(navigation);
    return;
  }
  if (ui.view === 'usage') {
    disposeAllCanvasesExcept(null);
    syncAutoCollapseLeftSidebar(false);
    const key = 'usage:';
    const html = globalThis.SummonUsage.render({ esc, icon });
    if (main.dataset.viewKey !== key || main._usageSig !== html) {
      $('.messages', main)?._summonChatScroll?.stop();
      const prevTop = main.dataset.viewKey === key ? main.scrollTop : 0;
      main.innerHTML = html;
      main._usageSig = html;
      main.dataset.viewKey = key;
      main.scrollTop = prevTop;
      window.SummonAvatars?.hydrate?.(main);
    }
    refreshOpenSettingsBody();
    syncDocumentTitle();
    window.SummonMotion?.finishNavigation(navigation);
    return;
  }
  mountOrPatchChat(main, activeChatKey);
  if (isRoomChatVisible(ui.roomId)) markCurrentRoomRead();
  syncBotActivityDock();
  refreshOpenSettingsBody();
  syncDocumentTitle();
  window.SummonMotion?.finishNavigation(navigation);
}

function syncDocumentTitle() {
  const allRooms = [...(state.rooms || []), ...(state.shelvedRooms || [])];
  const hasConfirm = allRooms.some(r => !isArchivedRoom(r) && ['confirm', 'permission', 'secret'].includes(r.pending_prompt?.kind));
  const hasReply = !hasConfirm && allRooms.some(r => !isArchivedRoom(r) && Boolean(r.pending_prompt));
  const next = hasConfirm ? '[待你确认] Summon Bot' : hasReply ? '[等你回复] Summon Bot' : 'Summon Bot';
  if (document.title !== next) document.title = next;
}
