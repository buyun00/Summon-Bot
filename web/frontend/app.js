import { applyDisplayPreferences, installAppearance } from './app/appearance.js';
import { installAvatarEditor } from './app/avatars.js';
import { api } from './app/client.js';
import { connectApp } from './app/commands.js';
import { defaultGroupRoom } from './app/conversation-list.js';
import { act } from './app/dispatch.js';
import { renderPageNavBar, toast } from './app/dom.js';
import { installEditorEvents } from './app/editor-events.js';
import { installForms } from './app/forms.js';
import { saveLocalProfile } from './app/identity.js';
import { installMedia } from './app/media.js';
import { closeFloatingMenus, installMenus } from './app/menus.js';
import { openModal } from './app/modals.js';
import { openNewGroupDraft, resetNodeView, selectRoom } from './app/navigation.js';
import {
  flushVisibilitySnapshot, handleWindowPresenceChange, installPresence, isPresenceWindowFocused,
  readPendingVisibilityMap,
} from './app/presence.js';
import { render, scheduleRender } from './app/render.js';
import { loadCurrent, restoreCachedState } from './app/room-data.js';
import { installSessionPersistence, persistClientSession } from './app/session.js';
import { openSettingsModal, refreshOpenSettingsBody } from './app/settings.js';
import { renderTopbar } from './app/sidebar.js';
import { BOT_MAINTENANCE_ROOM_ID, roomById, tabs, ui } from './app/state.js';
import { refresh, scheduleRefresh, scheduleRoomRead, setProtocol, syncActiveView } from './app/sync.js';
import { installViewport } from './app/viewport.js';
import { installWorkBand } from './app/work-band.js';

connectApp({
  render, scheduleRender, renderTopbar, openSettingsModal, refreshOpenSettingsBody, openModal, toast,
  api, refresh, loadCurrent, scheduleRoomRead, scheduleRefresh, syncActiveView, setProtocol,
  act, closeFloatingMenus, selectRoom,
});

installAppearance();
installMedia();
installMenus();
installEditorEvents();
installSessionPersistence();
installForms();
installWorkBand();
installAvatarEditor();
installViewport();

window.SummonOpenSettings = openSettingsModal;
document.addEventListener('summon-desktop-update', event => {
  ui.desktopUpdate = event.detail || null;
  ui.lastSidebarHtml = null;
  renderTopbar();
});
window.SummonPageNav = renderPageNavBar;

const initialView = location.hash.slice(1);
if (tabs.some(tab => tab.id === initialView)) ui.view = initialView;
applyDisplayPreferences();
renderTopbar();
const hubCallbacks = {
  toast,
  onNodesUpdated: () => {
    ui.lastSidebarHtml = null;
    closeFloatingMenus();
    renderTopbar();
    refreshOpenSettingsBody();
    if (!window.SummonHub.onlineNodes().length) render();
  },
  onActiveNodeChanged: nextNodeId => {
    resetNodeView(nextNodeId);
    render();
    if (nextNodeId && ui.cacheReady) void refresh(true);
  },
  onActiveNodeEvent: change => syncActiveView(change),
  onUserProfileUpdated: () => {
    ui.lastSidebarHtml = null;
    ui.lastMainHtml = null;
    render();
    refreshOpenSettingsBody();
  },
  onStreamState: connected => {
    ui.streamConnected = connected;
    renderTopbar();
    if (connected) syncActiveView();
  },
  onAuthSuccess: () => {
    ui.stateSnapshot = null;
    ui.stateCursor = null;
    ui.lastSidebarHtml = null;
    refreshOpenSettingsBody();
    void refresh(true);
  },
  onChooseLocal: () => {
    saveLocalProfile({ localAccepted: true });
    ui.lastSidebarHtml = null;
    renderTopbar();
    toast('已切换为本地账户，随时可点左下角头像登录云端');
  },
};

async function enterOnboardingRoom({ preview = false, roomId = BOT_MAINTENANCE_ROOM_ID } = {}) {
  if (preview) return;
  await refresh(true);
  const targetId = roomById(roomId) ? roomId : (roomById(BOT_MAINTENANCE_ROOM_ID)?.id || defaultGroupRoom()?.id);
  if (targetId) await selectRoom(targetId);
  else await openNewGroupDraft();
}

async function startApp() {
  if (window.SummonHub) {
    const initResult = await window.SummonHub.init(hubCallbacks);
    if (initResult?.requiresAuth) {
      ui.loading = false;
      render();
      return;
    }
  }
  window.SummonSecretInput?.configure?.({
    api,
    toast,
    onAfterChange: () => void refresh(),
  });
  window.SummonOnboarding?.bind?.({
    api,
    toast,
    refresh,
    onRender: render,
    onEnterMaintenanceRoom: enterOnboardingRoom,
    onEnterNewGroup: enterOnboardingRoom,
  });
  window.SummonDesktop?.onPreviewOnboarding?.(() => {
    window.SummonOnboarding?.startPreview?.();
  });
  if (window.SummonDesktop?.isOnboardingWindow) {
    window.SummonOnboarding?.preopen?.(window.SummonDesktop.initialOnboardingStage || 'model');
  }
  await restoreCachedState();
  await refresh();
  if (isPresenceWindowFocused()) handleWindowPresenceChange(true);
  if (new URLSearchParams(location.search).get('onboarding') === 'preview') {
    window.SummonOnboarding?.startPreview?.();
  }
}

void startApp();
setInterval(() => { if (!ui.streamConnected && navigator.onLine && !document.hidden) syncActiveView(); }, 3000);
window.addEventListener('offline', () => { setProtocol(false, '当前离线。草稿和待确认的发送已保留。'); persistClientSession(); });
window.addEventListener('online', () => {
  syncActiveView();
  for (const rid of Object.keys(readPendingVisibilityMap())) void flushVisibilitySnapshot(rid);
});

installPresence();
