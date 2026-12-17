import { openCreateBot } from '../avatars.js';
import {
  archiveBotConfirm, checkWorkEngine, deleteBotConfirm, editWorkspace, openBotEdit,
  openBotFolderFileModal, openEngineFileModal, openEngineFilesModal, openFileEdit,
} from '../bot-editor.js';
import { api, loadCurrent, refresh, render, toast } from '../commands.js';
import { $ } from '../dom.js';
import { navigate, openNewGroupDraft, selectRoom, submitDraftGroupMessage } from '../navigation.js';
import { openReference } from '../references.js';
import { loadOlderMessages, loadRoomExecutionPage, loadSummonDetail } from '../room-data.js';
import { deleteGroup, openRoomEdit, stopCurrentRoom } from '../room-editor.js';
import { loadSettingsTabData } from '../settings.js';
import { NEW_GROUP_SUGGESTIONS, botById, isSummonHubRoom, setListPage, state, ui } from '../state.js';
import { openWakeupEdit, wakeupById, wakeupRequest } from '../wakeups.js';

async function toggleDetailsAction({ action, id }) {
  if (!ui.roomId && action === 'open-bot-details') {
    await navigate('overview');
    return globalThis.SummonCanvasOverview.focusBot(id);
  }
  ui.detailOpen = action === 'open-bot-details' || !ui.detailOpen;
  ui.profileBotId = action === 'open-bot-details' ? id : null;
  ui.detailTab = ui.profileBotId ? 'details' : 'members'; ui.avatarEditing = false; ui.roomFiles = [];
  render(); await loadCurrent(); return render();
}

function openExecutionHistory() {
  ui.detailOpen = true; ui.detailTab = 'executions'; ui.profileBotId = null; ui.openRoomExecution = null;
  return loadRoomExecutionPage(ui.roomId);
}

export const roomActions = {
  async 'back-to-room-details'() { ui.profileBotId = null; ui.detailTab = 'members'; ui.avatarEditing = false; render(); await loadCurrent(); return render(); },
  'select-room'({ element, id }) { return selectRoom(id, element.dataset.nodeId || null); },
  'room-back'() { ui.mobileRoom = false; ui.detailOpen = false; return render(); },
  'new-room'() { return openNewGroupDraft(); },
  'draft-suggestion'({ id }) {
    const item = NEW_GROUP_SUGGESTIONS.find(s => s.id === id);
    if (!item) return;
    return submitDraftGroupMessage(item.prompt);
  },
  'select-draft-workspace'({ id }) {
    if (!id) {
      ui.draftWorkspaceIds = [];
      ui.menu = null;
      return render();
    }
    const list = Array.isArray(ui.draftWorkspaceIds) ? [...ui.draftWorkspaceIds] : [];
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(id);
    ui.draftWorkspaceIds = list;
    return render();
  },
  'clear-draft-workspace'() {
    ui.draftWorkspaceIds = [];
    ui.menu = null;
    return render();
  },
  'edit-room'() { return openRoomEdit(); },
  'stop-room'() { return stopCurrentRoom(); },
  'delete-group'() { return deleteGroup(); },
  'older-messages'() { return loadOlderMessages(); },
  'toggle-details': toggleDetailsAction,
  'open-bot-details': toggleDetailsAction,
  'close-details'() { ui.detailOpen = false; ui.profileBotId = null; return render(); },
  'room-execution-history': openExecutionHistory,
  'more-room-executions'() { return loadRoomExecutionPage(ui.roomId, true); },
  async 'detail-tab'({ element }) {
    if (element.dataset.tab === 'executions') return openExecutionHistory();
    ui.detailTab = element.dataset.tab;
    ui.avatarEditing = false;
    render();
    await loadCurrent();
    return render();
  },
};

export const botActions = {
  'new-bot'() { return openCreateBot(); },
  'edit-bot'({ id }) { return openBotEdit(botById(id)); },
  async 'toggle-bot'({ id }) {
    const bot = botById(id);
    await api('/api/bots/' + encodeURIComponent(id),'PATCH',{ revision:bot.revision,enabled:!bot.enabled });
    return refresh();
  },
  'archive-bot'({ id }) { return archiveBotConfirm(botById(id)); },
  async 'restore-bot'({ id }) {
    const bot = (state.archivedBots || []).find(item => item.id === id) || botById(id);
    if (!bot) return;
    await api('/api/bots/' + encodeURIComponent(id) + '/restore', 'POST', { revision: bot.revision });
    toast(`已恢复 ${bot.name}`);
    return refresh();
  },
  'delete-bot'({ id }) {
    const bot = botById(id) || (state.archivedBots || []).find(item => item.id === id);
    return deleteBotConfirm(bot);
  },
};

function addWakeupAction({ element, id }) { return openWakeupEdit(wakeupById(id),element.dataset.room); }

export const resourcesActions = {
  'open-file'({ id }) { return openReference({ kind:'file',id }); },
  async 'open-attachment'({ element }) {
    const url = element?.dataset?.url || '';
    const view = element?.dataset?.view || '';
    const fileId = element?.dataset?.fileId || '';
    const name = element?.dataset?.name || 'file';
    if (window.SummonDesktop?.openAttachment && url) {
      try {
        await window.SummonDesktop.openAttachment({ url, name });
      } catch (error) {
        const message = String(error?.message || '').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim();
        toast(message || '无法使用默认程序打开文件', true);
      }
      return;
    }
    if (fileId) return openReference({ kind: 'file', id: fileId });
    if (view) { window.open(view, '_blank', 'noopener,noreferrer'); return; }
    if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
    return;
  },
  'add-file'({ element, kind }) { return openFileEdit(null, { kind, id:element.dataset.space }); },
  'add-wakeup': addWakeupAction,
  'edit-wakeup': addWakeupAction,
  async 'toggle-wakeup'({ id }) {
    const item = wakeupById(id);
    if (!item) return;
    await wakeupRequest(item,{ enabled:!item.enabled });
    await refresh();
    if ($('#modal')?.open && $('#modal')?.classList.contains('settings-modal') && ui.settingsTab === 'wakeups') void loadSettingsTabData('wakeups');
    return;
  },
  async 'delete-wakeup'({ id }) {
    const item = wakeupById(id) || (ui.summonDetail?.upcoming_reminders || []).find(w => w.id === id);
    if (!item || !confirm('确认删除这条订阅/提醒规则？')) return;
    await api('/api/wakeups/' + encodeURIComponent(item.id), 'DELETE', { revision: item.revision });
    toast('订阅规则已删除');
    await refresh();
    if ($('#modal')?.open && $('#modal')?.classList.contains('settings-modal') && ui.settingsTab === 'wakeups') void loadSettingsTabData('wakeups');
    if (ui.detailOpen && isSummonHubRoom(ui.roomId)) void loadSummonDetail({ silent: true });
    return;
  },
  async 'more-list'({ element, kind }) {
    const page = ui.listPages[kind], endpoint = element.dataset.endpoint, navigation = ui.navigationSeq;
    if (!page?.next_cursor) return;
    const next = await api(endpoint + (endpoint.includes('?') ? '&cursor=' : '?cursor=') + encodeURIComponent(page.next_cursor));
    if (navigation === ui.navigationSeq && ui.listPages[kind]?.next_cursor === page.next_cursor) { setListPage(kind,next,true); render(); }
    return;
  },
  'check-work-engine'({ id }) { return checkWorkEngine(id); },
  'open-engine-files'({ id }) { return openEngineFilesModal(id); },
  'open-engine-file'({ element }) { return openEngineFileModal(element.dataset.engineId, element.dataset.path); },
  'open-bot-folder-file'({ element }) { return openBotFolderFileModal(element.dataset.botId, element.dataset.path); },
  'new-bot-folder-file'({ element }) { return openBotFolderFileModal(element.dataset.botId, null); },
  'edit-workspace'({ id }) { return editWorkspace(state.workspaces.find(item => item.id === id)); },
};
