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
import { closeFloatingMenus } from '../menus.js';
import { closeModal, field } from '../modals.js';
import { navigate, selectRoom } from '../navigation.js';
import { openUserProfileModal } from '../profile.js';
import { archiveRoom, restoreRoom } from '../room-editor.js';
import {
  createHomeFolder, deleteHomeFolder, homeOrg, moveEntryToFolder, persistClientSession,
  renameHomeFolder, toggleFolderCollapsed, togglePinEntry,
} from '../session.js';
import { state, ui } from '../state.js';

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
  'home-pin'({ element }) { return togglePinEntry(element.dataset.key); },
  'home-move'({ element }) { return moveEntryToFolder(element.dataset.key, element.dataset.folder || null); },
  'open-archive-assistant'() {
    $('.app-shell')?.classList.remove('sidebar-collapsed');
    ui.archiveDrawerOpen = true;
    return renderTopbar();
  },
  'close-archive-assistant'() {
    ui.archiveDrawerOpen = false;
    return renderTopbar();
  },
  'archive-room'({ element, id }) { return archiveRoom(id || element.dataset.room); },
  'restore-room'({ element, id }) { return restoreRoom(id || element.dataset.room); },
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
    const roomId = element.dataset.room, botId = element.dataset.bot;
    if (roomId) {
      await selectRoom(roomId);
      ui.detailOpen = true; ui.profileBotId = null;
      return render();
    }
    if (botId) return act('open-bot-details', { dataset: { id: botId } });
    return;
  },
  'toggle-sidebar'() { $('.app-shell')?.classList.toggle('sidebar-collapsed'); return; },
};
