import {
  captureDisplayDiagnostics, changeDisplayPreference, displayDefaults, displayDiagnosticSnapshot,
  displayMode, displayPreferences, setThemePreference,
} from '../appearance.js';
import {
  act, api, openModal, openSettingsModal, refresh, refreshOpenSettingsBody, render, renderTopbar,
  toast,
} from '../commands.js';
import { $ } from '../dom.js';
import { ownerIdentity, userProfileErrorMessage } from '../identity.js';
import { closeFloatingMenus, openHomeEntryContextMenu } from '../menus.js';
import { closeModal, field } from '../modals.js';
import { navigate, selectRoom } from '../navigation.js';
import { openUserProfileModal } from '../profile.js';
import {
  archiveRoom, dismissPromoteSuggestion, promoteRoom, restoreRoom, setRoomShelfPolicy,
  shelveRoom, unshelveRoom,
} from '../room-editor.js';
import {
  createHomeFolder, deleteHomeFolder, homeOrg, isPinnedEntry, moveEntryToFolder, persistClientSession,
  renameHomeFolder, setPinEntryLocal, toggleFolderCollapsed,
} from '../session.js';
import {
  BOT_MAINTENANCE_ROOM_ID, isArchivedRoom, isFocusRoom, isSummonHubRoom, roomById, roomPath,
  roomShelfPolicy, state, ui,
} from '../state.js';

function toggleAppsAction({ action }) {
  const menu = action === 'toggle-draft-workspace' ? 'draft-workspace' : action === 'toggle-attach-menu' ? 'attach' : action.slice(7);
  ui.menu = ui.menu === menu ? null : menu; return render();
}

export const navigationActions = {
  'set-theme'({ element }) { return setThemePreference(element.dataset.theme); },
  async 'preview-onboarding'() {
    await closeModal($('#modal'), { suppressReturn: true });
    if (window.SummonDesktop?.previewDesktopIntro) {
      await window.SummonDesktop.previewDesktopIntro();
    } else {
      window.SummonOnboarding?.startPreview();
    }
    return;
  },
  async 'pick-workspace-dir'() {
    const picked = await window.SummonDesktop?.pickDirectory?.();
    if (picked) {
      const form = $('#modal-content form');
      if (form?.elements?.path) form.elements.path.value = picked;
      if (form?.elements?.name && !form.elements.name.value.trim()) {
        const base = picked.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || picked;
        form.elements.name.value = base;
      }
    }
    return;
  },
  'navigate'({ element }) { return navigate(element.dataset.view); },
  'refresh'() { return refresh(true); },
  'close-modal'() { return closeModal(); },
  'open-settings'({ element }) { return openSettingsModal(element.dataset.tab || 'general'); },
  'settings-tab'({ element }) { return openSettingsModal(element.dataset.tab || 'general'); },
  async 'settings-navigate'({ element }) { await closeModal($('#modal'), { suppressReturn: true }); return navigate(element.dataset.view); },
  'open-panel'() { return navigate(ui.lastPanelView || 'overview'); },
  async 'open-panel-room'({ element }) {
    await navigate('overview');
    if (element.dataset.room) globalThis.SummonCanvasOverview?.focusRoom(element.dataset.room);
    return;
  },
  'client-downloads'() { return openSettingsModal('updates', ui.releasesUrl); },
  'install-desktop-update'() {
    closeFloatingMenus();
    return window.SummonClients?.install?.();
  },
  'desktop-connection'() { return window.SummonDesktop?.openConnectionSettings(); },
  async 'update-app'() { await persistClientSession(); location.reload(); return; },
  'display-settings'() { return openSettingsModal('general'); },
  async 'copy-display-diagnostics'() {
    await navigator.clipboard.writeText(JSON.stringify({ beforeSettings:displayDiagnosticSnapshot,current:captureDisplayDiagnostics() },null,2));
    return toast('显示诊断已复制');
  },
  'display-preset'({ element }) { return changeDisplayPreference('zoom',Number(element.dataset.zoom)); },
  'display-reset'() { displayPreferences[displayMode()] = { ...displayDefaults[displayMode()] }; return changeDisplayPreference('zoom',displayDefaults[displayMode()].zoom); },
  'toggle-search'() { ui.searchOpen = !ui.searchOpen; if (!ui.searchOpen) ui.roomQuery = ''; renderTopbar(); $('#room-search')?.focus(); return; },
  async 'open-account-login'() {
    closeFloatingMenus();
    await closeModal($('#modal'), { suppressReturn: true });
    window.SummonHub?.openAuthOverlay?.({ mode: 'login', dismissible: window.SummonHub?.state?.mode === 'local' });
    return;
  },
  'edit-user-profile'() {
    ui.menu = null;
    openUserProfileModal();
    return;
  },
  async 'clear-owner-avatar'() {
    if (ui.userProfileSaving || !ui.protocolReady) return;
    ui.userProfileSaving = true;
    refreshOpenSettingsBody();
    try {
      if (window.SummonHub?.state?.authenticated) {
        await window.SummonHub.clearAvatar();
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      } else {
        const saved = await api('/api/user-profile/avatar', 'DELETE', {});
        state.userProfile = saved;
      }
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      render();
      toast('已恢复默认头像');
    } catch (error) {
      toast(userProfileErrorMessage(error, '恢复默认头像失败，请稍后重试'), true);
    } finally {
      ui.userProfileSaving = false;
      refreshOpenSettingsBody();
    }
    return;
  },
  'owner-click'() {
    const identity = ownerIdentity();
    const hasProfile = Boolean(identity.hasServerAvatar || (identity.name && identity.name !== '用户'));
    if (!identity.signedIn && !identity.localAccepted && !hasProfile && window.SummonHub?.openAuthOverlay) {
      window.SummonHub.openAuthOverlay({ mode: 'login', dismissible: true });
      return;
    }
    ui.menu = ui.menu === 'apps' ? null : 'apps';
    return render();
  },
  'toggle-apps': toggleAppsAction,
  'toggle-chat-menu': toggleAppsAction,
  'toggle-draft-workspace': toggleAppsAction,
  'toggle-attach-menu': toggleAppsAction,
};

export const homeActions = {
  'toggle-folder'({ id }) { return toggleFolderCollapsed(id); },
  'toggle-focus-dropdown'() {
    ui.focusDropdownOpen = !(ui.focusDropdownOpen !== false);
    return renderTopbar();
  },
  'open-focus-menu'({ element }) {
    const key = element.dataset.homeKey;
    if (!key) return;
    const rect = element.getBoundingClientRect();
    openHomeEntryContextMenu(key, rect.right + 6, rect.top);
    return;
  },
  async 'home-pin'({ element, id }) {
    const key = element.dataset.key;
    const roomId = id || (key?.startsWith('room:') ? key.split(':').at(-1) : null);
    const nodeId = element.dataset.nodeId || null;
    const room = roomId ? roomById(roomId) : null;
    const canSyncPolicy = Boolean(room && !isArchivedRoom(room) && !isSummonHubRoom(room) && room.id !== BOT_MAINTENANCE_ROOM_ID && !isFocusRoom(room));
    const wasPinned = canSyncPolicy ? roomShelfPolicy(room) === 'pinned' : isPinnedEntry(key);
    const nextPinned = !wasPinned;
    setPinEntryLocal(key, nextPinned);
    renderTopbar();
    if (canSyncPolicy) {
      const nextPolicy = nextPinned ? 'pinned' : 'auto';
      if (roomShelfPolicy(room) !== nextPolicy) {
        try {
          await api(roomPath(room.id) + '/shelf-policy', 'PATCH', { shelf_policy: nextPolicy, revision: room.revision }, nodeId ? { nodeId } : undefined);
          await refresh();
        } catch (error) {
          setPinEntryLocal(key, wasPinned);
          renderTopbar();
          toast(error?.message || '更新置顶状态失败', true);
        }
      }
    }
    return;
  },
  'home-move'({ element }) { return moveEntryToFolder(element.dataset.key, element.dataset.folder || null); },
  'open-archive-assistant'() {
    $('.app-shell')?.classList.remove('sidebar-collapsed');
    ui.archiveDrawerOpen = true;
    return renderTopbar();
  },
  'close-archive-assistant'() {
    ui.archiveDrawerOpen = false;
    if (ui.roomQuery) ui.roomQuery = '';
    return renderTopbar();
  },
  async 'promote-room'({ element, id }) {
    const roomId = id || element.dataset.room, nodeId = element.dataset.nodeId || null;
    if (nodeId && window.SummonHub?.state?.activeNodeId && nodeId !== window.SummonHub.state.activeNodeId) {
      await selectRoom(roomId, nodeId);
    }
    return promoteRoom(roomId);
  },
  async 'shelve-room'({ element, id }) {
    const roomId = id || element.dataset.room, nodeId = element.dataset.nodeId || null;
    if (nodeId && window.SummonHub?.state?.activeNodeId && nodeId !== window.SummonHub.state.activeNodeId) {
      await selectRoom(roomId, nodeId);
    }
    return shelveRoom(roomId);
  },
  async 'unshelve-room'({ element, id }) {
    const roomId = id || element.dataset.room, nodeId = element.dataset.nodeId || null;
    if (nodeId && window.SummonHub?.state?.activeNodeId && nodeId !== window.SummonHub.state.activeNodeId) {
      await selectRoom(roomId, nodeId);
    }
    return unshelveRoom(roomId);
  },
  'set-shelf-policy'({ element, id }) { return setRoomShelfPolicy(id || element.dataset.room, element.dataset.policy); },
  'dismiss-promote'({ element, id }) { return dismissPromoteSuggestion(id || element.dataset.room); },
  async 'archive-room'({ element, id }) {
    const roomId = id || element.dataset.room, nodeId = element.dataset.nodeId || null;
    if (nodeId && window.SummonHub?.state?.activeNodeId && nodeId !== window.SummonHub.state.activeNodeId) {
      await selectRoom(roomId, nodeId);
    }
    return archiveRoom(roomId);
  },
  async 'restore-room'({ element, id }) {
    const roomId = id || element.dataset.room, nodeId = element.dataset.nodeId || null;
    if (nodeId && window.SummonHub?.state?.activeNodeId && nodeId !== window.SummonHub.state.activeNodeId) {
      await selectRoom(roomId, nodeId);
    }
    return restoreRoom(roomId);
  },
  'home-new-folder'({ element }) {
    const targetKey = element.dataset.key;
    return openModal('新建分组', '', field('分组名称', 'name', '', { placeholder: '如 Tech、工作', required: true }), data => {
      createHomeFolder(data.get('name'), targetKey);
    }, '创建');
  },
  'folder-rename'({ id }) {
    const folder = homeOrg.folders.find(f => f.id === id);
    if (!folder) return;
    return openModal('重命名分组', '', field('分组名称', 'name', folder.name, { required: true }), data => {
      renameHomeFolder(id, data.get('name'));
    }, '保存');
  },
  'folder-delete'({ id }) { return deleteHomeFolder(id); },
  async 'home-details'({ element }) {
    const roomId = element.dataset.room, botId = element.dataset.bot, nodeId = element.dataset.nodeId || null;
    if (roomId) {
      await selectRoom(roomId, nodeId);
      ui.detailOpen = true; ui.profileBotId = null;
      return render();
    }
    if (botId) return act('open-bot-details', { dataset: { id: botId } });
    return;
  },
  'toggle-sidebar'() { $('.app-shell')?.classList.toggle('sidebar-collapsed'); return; },
};
