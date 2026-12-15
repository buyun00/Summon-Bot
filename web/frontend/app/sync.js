import { applyServerUiPreferences } from './appearance.js';
import { loadFieldOverview } from './attention.js';
import { protocolMessage, readList, showConnection } from './client.js';
import { api, loadCurrent, refreshOpenSettingsBody, render, scheduleRender, toast } from './commands.js';
import { defaultGroupRoom } from './conversation-list.js';
import { $ } from './dom.js';
import {
  loadRoomDetails, loadRoomMemory, loadRoomMessages, loadSummonDetail, projectRoomSnapshot,
  requestSyncedSnapshot, restoreRoomMessages,
} from './room-data.js';
import { persistClientSession } from './session.js';
import { renderModelsView } from './settings.js';
import { directRoom, isSummonHubRoom, protocolVersion, roomById, state, ui } from './state.js';

let roomTimer, refreshTimer, syncRetryAt = 0, syncRetryDelay = 0;

export function scheduleRoomRead(delay = 60) {
  if (ui.view !== 'chat' || !ui.roomId || !ui.protocolReady || !navigator.onLine) return;
  if (delay === 0) {
    clearTimeout(roomTimer?.timer); roomTimer = null;
    void loadRoomMessages(ui.roomId);
    return;
  }
  if (roomTimer && roomTimer.delay <= delay && roomTimer.id === ui.roomId) return;
  clearTimeout(roomTimer?.timer);
  const id = ui.roomId;
  roomTimer = { id, delay, timer: setTimeout(() => {
    roomTimer = null;
    if (ui.view === 'chat' && ui.roomId === id) void loadRoomMessages(id);
  }, delay) };
}

export function syncActiveView(change) {
  if (!change?.roomId || change.roomId === ui.roomId) scheduleRoomRead();
  scheduleRefresh(change?.roomId ? 1500 : 350);
}

export function scheduleRefresh(delay = 350) {
  if (refreshTimer || !navigator.onLine) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(false, false); }, Math.max(delay, syncRetryAt - Date.now()));
}

function applyStateSnapshot(synced, activeID, generation) {
  const prevFieldSig = JSON.stringify({ fieldSummary: state.fieldSummary, openIdeas: state.openIdeas, proactiveSettings: state.proactiveSettings });
  const prevModelSig = JSON.stringify({ modelSettings: state.modelSettings, engines: state.engines, hostExperience: state.hostExperience?.updated_at });
  ui.stateSnapshot = synced.snapshot; ui.stateCursor = synced.cursor;
  Object.assign(state, synced.snapshot, {
    rooms:[...synced.snapshot.rooms],
    archivedRooms:[...(synced.snapshot.archivedRooms || [])],
    openIdeas:[...(synced.snapshot.openIdeas || [])],
  });
  const latestRoom = ui.messageCache.get(activeID);
  if (activeID === ui.roomId && latestRoom) projectRoomSnapshot(latestRoom.snapshot);
  const nextFieldSig = JSON.stringify({ fieldSummary: state.fieldSummary, openIdeas: state.openIdeas, proactiveSettings: state.proactiveSettings });
  if (prevFieldSig !== nextFieldSig) {
    const modal = $('#modal');
    if (modal?.open && modal.classList.contains('field-modal')) {
      void loadFieldOverview({ silent: true });
    }
  }
  if (state.uiPreferences) applyServerUiPreferences(state.uiPreferences);
  window.SummonHub?.syncActiveSnapshot?.(state);
  if (!Array.isArray(state.workspaces) || !state.workspaces.length) {
    void readList('/api/workspaces').then(list => { if (generation === ui.nodeGeneration && Array.isArray(list)) state.workspaces = list; }).catch(() => {});
  }
  globalThis.SummonModels.sync(state.modelSettings);
  globalThis.SummonModels.syncEngines?.(state.engines);
  if (state.hostExperience) globalThis.SummonModels.syncHostExperience?.(state.hostExperience);
  globalThis.SummonModels.start({ api, render: renderModelsView, toast, refresh });
  const nextModelSig = JSON.stringify({ modelSettings: state.modelSettings, engines: state.engines, hostExperience: state.hostExperience?.updated_at });
  if (prevModelSig !== nextModelSig) {
    globalThis.SummonModels.invalidate?.();
    const settingsModal = $('#modal');
    if (settingsModal?.open && settingsModal.classList.contains('settings-modal') && ui.settingsTab === 'models') {
      void globalThis.SummonModels.reload(api, renderModelsView, toast, refresh).then(() => refreshOpenSettingsBody());
    }
  }
  window.SummonOnboarding?.syncState?.(state.onboarding);
}

export async function refresh(force = false, syncRoom = true) {
  const wasReady = ui.protocolReady;
  if (syncRoom && wasReady) scheduleRoomRead(0);
  if (ui.refreshing) { ui.refreshAgain = true; return; }
  ui.refreshing = true;
  const generation = ui.nodeGeneration;
  try {
    if (!await handshake()) {
      if (generation !== ui.nodeGeneration) return;
      ui.loading = false;
      syncRetryAt = Date.now() + 3000;
      render();
      return;
    }
    if (!wasReady) scheduleRoomRead(0);
    const activeID = ui.roomId;
    if (force) ui.stateCursor = null;
    const prevStateSnap = ui.stateSnapshot, prevStateCursor = ui.stateCursor;
    const synced = await requestSyncedSnapshot('/api/state', { snapshot:ui.stateSnapshot, cursor:ui.stateCursor });
    if (!synced || generation !== ui.nodeGeneration) return;
    applyStateSnapshot(synced, activeID, generation);
    if (synced.snapshot !== prevStateSnap || synced.cursor !== prevStateCursor) {
      void globalThis.SummonCache?.writeState(synced);
    }
    if (!ui.creatingRoom && (!roomById(ui.roomId) || directRoom(roomById(ui.roomId)))) {
      const nextGroup = defaultGroupRoom();
      ui.roomId = nextGroup?.id ?? null;
      if (!ui.roomId) ui.creatingRoom = true;
      scheduleRoomRead(0);
      await restoreRoomMessages(ui.roomId);
      if (generation !== ui.nodeGeneration) return;
    }
    if (ui.archiveDrawerOpen && !(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
    const visibleRooms = new Set([...state.rooms, ...(state.archivedRooms || [])].map(room => room.id));
    for (const id of ui.messageCache.keys()) if (!visibleRooms.has(id)) {
      ui.messageCache.delete(id);
      void globalThis.SummonCache?.removeRoom(id);
    }
    ui.loading = false;
    syncRetryAt = syncRetryDelay = 0;
    showConnection(ui.protocolNotice || (ui.streamConnected ? '' : '正在同步会话'), { skipRender: true });
    render();
    if (ui.view !== 'chat') {
      await loadCurrent();
      if (generation === ui.nodeGeneration) scheduleRender();
    } else if (ui.detailOpen && ui.roomId) {
      await loadRoomDetails(ui.roomId);
    }
  } catch (error) {
    if (generation !== ui.nodeGeneration) return;
    syncRetryDelay = Math.min(30000, syncRetryDelay ? syncRetryDelay * 2 : 2000);
    syncRetryAt = Date.now() + syncRetryDelay;
    ui.loading = false;
    showConnection(ui.protocolNotice || '暂时无法同步。' + error.message, { skipRender: true });
    render();
  } finally {
    ui.refreshing = false;
    if (ui.refreshAgain || !ui.streamConnected) { ui.refreshAgain = false; scheduleRefresh(); }
  }
}

let loadedWebStamp = null;

async function handshake() {
  const generation = ui.nodeGeneration;
  const hub = window.SummonHub;
  if (hub?.state?.initialized) {
    if (hub.state.mode === 'hub' && !hub.state.authenticated) return false;
    if (!hub.onlineNodes().length || !hub.state.activeNodeId) {
      ui.protocolReady = false;
      ui.protocolNotice = '';
      ui.streamConnected = hub.state.sseConnected;
      return false;
    }
  }
  let startup;
  try { startup = await api('/api/bootstrap'); }
  catch (error) {
    if (generation !== ui.nodeGeneration) return false;
    if (error.status !== 404) throw error;
    setProtocol(false, protocolMessage('protocol_mismatch', {}));
    return false;
  }
  if (generation !== ui.nodeGeneration) return false;
  ui.releasesUrl = startup.releasesUrl;
  if (startup.protocolVersion !== protocolVersion) {
    setProtocol(false, protocolMessage('protocol_mismatch', startup));
    return false;
  }
  const serverStamp = startup.buildId || startup.version || null;
  if (hub?.state?.mode !== 'hub' && serverStamp && !startup.updating) {
    if (!loadedWebStamp) {
      loadedWebStamp = serverStamp;
    } else if (loadedWebStamp !== serverStamp) {
      let alreadyReloaded = false;
      try { alreadyReloaded = sessionStorage.getItem('summon:webReloadStamp') === serverStamp; } catch {}
      if (!alreadyReloaded) {
        try { sessionStorage.setItem('summon:webReloadStamp', serverStamp); } catch {}
        await persistClientSession();
        location.reload();
        return false;
      }
      loadedWebStamp = serverStamp;
    }
  }
  ui.protocolReady = true;
  ui.protocolNotice = startup.updating ? protocolMessage('updating', startup) : '';
  if (hub?.state?.initialized && hub.state.activeNodeId) {
    ui.streamConnected = hub.state.sseConnected;
  } else if (!stream) {
    stream = new EventSource('/api/stream?protocol=' + protocolVersion);
    stream.onopen = () => { ui.streamConnected = true; syncActiveView(); };
    const onStream = event => {
      let change;
      try { change = JSON.parse(event.data); } catch {}
      syncActiveView(change);
      window.SummonOnboarding?.notifyUpdate?.();
      if (event?.type === 'field' || event?.type === 'proactive_settings') {
        const modal = $('#modal');
        if (modal?.open && modal.classList.contains('field-modal')) {
          void loadFieldOverview({ silent: true });
        }
      }
      if (['host_profile', 'proactive_settings', 'change', 'state'].includes(event?.type) && ui.detailOpen && !ui.profileBotId && isSummonHubRoom(ui.roomId)) {
        void loadSummonDetail({ silent: true });
      }
      if ((event?.type === 'room_memory' || change?.type === 'room_memory') && ui.detailOpen && !ui.profileBotId && ui.roomId && (!change?.roomId || change.roomId === ui.roomId)) {
        void loadRoomMemory(ui.roomId, { silent: true });
      }
    };
    stream.onmessage = onStream;
    for (const type of ['change', 'state', 'message', 'room', 'room_memory', 'delivery', 'execution', 'onboarding', 'workspace', 'engine', 'user_profile', 'host_profile', 'host_experience', 'ui_preferences', 'field', 'proactive_settings']) stream.addEventListener(type, onStream);
    stream.onerror = () => { ui.streamConnected = false; scheduleRefresh(); };
  }
  return true;
}

let stream = null;

export function setProtocol(ready, notice = '') {
  ui.protocolReady = ready;
  ui.protocolNotice = notice;
  if (!ready) { stream?.close(); stream = null; ui.streamConnected = false; }
  showConnection(notice);
  if (!ui.loading) render();
}
