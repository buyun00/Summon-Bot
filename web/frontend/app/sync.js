import { applyServerUiPreferences } from './appearance.js';
import { loadFieldOverview } from './attention.js';
import { protocolMessage, readList, showConnection } from './client.js';
import { api, loadCurrent, refreshOpenSettingsBody, render, scheduleRender, toast } from './commands.js';
import { defaultGroupRoom } from './conversation-list.js';
import { $ } from './dom.js';
import { loadRoomSpeedPanel } from './inference-speed.js';
import { getComposerText } from './input-size.js';
import { selectRoom } from './navigation.js';
import {
  loadRoomDetails, loadRoomMemory, loadRoomMessages, loadSummonDetail, projectRoomSnapshot,
  requestSyncedSnapshot, restoreRoomMessages,
} from './room-data.js';
import { notifyRoomCanvasEvent } from './room-canvas/sandbox-host.js';
import { homeOrg, persistClientSession, saveHomeOrg } from './session.js';
import { renderModelsView } from './settings.js';
import {
  BOT_MAINTENANCE_ROOM_ID, SUMMON_HUB_ROOM_ID, activeNodeId, attachmentDrafts, composerKey, directRoom, isFocusRoom,
  isSummonHubRoom, mergedRoomMessages, protocolVersion, roomById, roomPath, roomShelfPolicy, state, ui,
} from './state.js';
import { displayMedia } from './viewport.js';

let roomTimer, refreshTimer, syncRetryAt = 0, syncRetryDelay = 0;
let activeRefreshPromise = null;
let pendingFocusFollowRoomId = null;
const migratingPinNodes = new Set();

function pinMigrationStorageKey(nodeId) {
  return `summon:pinMigrated:v1:${nodeId || 'local'}`;
}

function isPinMigrated(nodeId) {
  try { return localStorage.getItem(pinMigrationStorageKey(nodeId)) === '1'; } catch { return false; }
}

function markPinMigrated(nodeId) {
  try { localStorage.setItem(pinMigrationStorageKey(nodeId), '1'); } catch {}
}

function syncLocalPinsWithServer(rooms = [], shelvedRooms = []) {
  if (!ui.protocolReady) return;
  const nodeId = activeNodeId() || 'local';
  const allRooms = [...(rooms || []), ...(shelvedRooms || [])];
  const byId = new Map(allRooms.filter(r => r?.id).map(r => [r.id, r]));

  if (!isPinMigrated(nodeId)) {
    if (migratingPinNodes.has(nodeId)) return;
    const pinnedSet = new Set(Array.isArray(homeOrg.pinnedKeys) ? homeOrg.pinnedKeys : []);
    const toMigrate = [];
    for (const room of allRooms) {
      if (!room?.id || room.is_hub || room.is_maintenance || room.id === BOT_MAINTENANCE_ROOM_ID || isFocusRoom(room)) continue;
      const matchesLocalPin = pinnedSet.has(`room:${room.id}`) || (nodeId !== 'local' && pinnedSet.has(`room:${nodeId}:${room.id}`));
      if (matchesLocalPin && roomShelfPolicy(room) === 'auto') {
        toMigrate.push(room);
      }
    }
    if (!toMigrate.length) {
      markPinMigrated(nodeId);
    } else {
      migratingPinNodes.add(nodeId);
      void Promise.allSettled(
        toMigrate.map(room => api(roomPath(room.id) + '/shelf-policy', 'PATCH', { shelf_policy: 'pinned', revision: room.revision })),
      ).then(results => {
        migratingPinNodes.delete(nodeId);
        if (results.every(r => r.status === 'fulfilled')) {
          markPinMigrated(nodeId);
          scheduleRefresh(150);
        }
      });
      return;
    }
  }

  // After one-shot migration, server shelf_policy is the source of truth for pinned state;
  // prune stale local pinnedKeys for rooms on this node that are no longer pinned on server.
  if (Array.isArray(homeOrg.pinnedKeys) && homeOrg.pinnedKeys.length) {
    let changed = false;
    const nextKeys = homeOrg.pinnedKeys.filter(key => {
      if (!key.startsWith('room:')) return true;
      const parts = key.split(':');
      const keyNode = parts.length === 3 ? parts[1] : null;
      const keyRoomId = parts.at(-1);
      if (keyNode && keyNode !== nodeId) return true;
      const room = byId.get(keyRoomId);
      if (!room) return true;
      if (roomShelfPolicy(room) !== 'pinned') {
        changed = true;
        return false;
      }
      return true;
    });
    if (changed) {
      homeOrg.pinnedKeys = nextKeys;
      saveHomeOrg();
    }
  }
}

function isHubComposerIdle() {
  if (ui.hubCrossReply || ui.draftIdeaTweak) return false;
  const hubKey = composerKey(SUMMON_HUB_ROOM_ID);
  if (ui.draftReplies[hubKey]) return false;
  if ((ui.draftReferences[hubKey] || []).length > 0) return false;
  if (attachmentDrafts(SUMMON_HUB_ROOM_ID).length > 0) return false;
  if (ui.sendingRooms.has(hubKey)) return false;
  const inputEl = $('#message-input');
  if (inputEl?._composing) return false;
  const liveText = inputEl ? getComposerText(inputEl).trim() : '';
  const storedDraft = String(ui.drafts[hubKey] || '').trim();
  return !liveText && !storedDraft;
}

function resolveFocusDetachTrigger(change, messages) {
  const targetRoomId = change?.target_room_id || null;
  const triggerId = change?.trigger_message_id || null;
  const foldedIds = Array.isArray(change?.folded_message_ids) ? change.folded_message_ids.filter(Boolean) : [];
  const foldedSet = new Set(foldedIds);
  const triggerMsg = triggerId ? messages.find(m => m && m.id === triggerId) : null;
  const lastFoldedMsg = !triggerMsg && foldedIds.length
    ? [...messages].reverse().find(m => m && foldedSet.has(m.id))
    : null;
  const signpostMsg = targetRoomId
    ? messages.find(m => m?.card?.kind === 'focus_handoff' && m.card.target_room_id === targetRoomId)
    : null;
  const triggerCreatedAt = change?.trigger_created_at
    || signpostMsg?.card?.trigger_created_at
    || triggerMsg?.createdAt
    || lastFoldedMsg?.createdAt
    || null;
  return { targetRoomId, triggerId, foldedIds, foldedSet, triggerMsg, lastFoldedMsg, signpostMsg, triggerCreatedAt };
}

function canGentleAutoFollowHub(change, knownTriggerCreatedAt = null) {
  if (!change?.target_room_id) return false;
  if (ui.view !== 'chat' || ui.creatingRoom || !isSummonHubRoom(ui.roomId)) return false;
  if (displayMedia.matches && !ui.mobileRoom) return false;
  if (!isHubComposerIdle()) return false;
  const messages = mergedRoomMessages(SUMMON_HUB_ROOM_ID, ui.messages || []);
  const ctx = resolveFocusDetachTrigger(change, messages);
  const triggerCreatedAt = knownTriggerCreatedAt || ctx.triggerCreatedAt;
  if (!ctx.triggerId && !ctx.foldedIds.length) return false;
  const isRemainingUserMsg = m => m && m.senderId === 'user' && !m.foldedIntoRoomId
    && !ctx.foldedSet.has(m.id) && m.id !== ctx.triggerId;
  if (ctx.triggerId) {
    const idx = messages.findIndex(m => m && m.id === ctx.triggerId);
    if (idx >= 0) return !messages.slice(idx + 1).some(isRemainingUserMsg);
  }
  if (triggerCreatedAt) {
    return !messages.some(m => isRemainingUserMsg(m) && String(m.createdAt || '') > String(triggerCreatedAt));
  }
  if (ctx.signpostMsg) {
    const spIdx = messages.indexOf(ctx.signpostMsg);
    if (spIdx >= 0) return !messages.slice(spIdx + 1).some(isRemainingUserMsg);
  }
  if (ui.lastSentHubMessageId && ctx.triggerId && ui.lastSentHubMessageId === ctx.triggerId) {
    return !messages.some(isRemainingUserMsg);
  }
  return false;
}

async function ensureFreshStateForRoom(targetRoomId, generation) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (generation !== ui.nodeGeneration) return false;
    if (activeRefreshPromise) {
      try { await activeRefreshPromise; } catch {}
    }
    if (generation !== ui.nodeGeneration) return false;
    if (roomById(targetRoomId)) return true;
    await refresh(false, false);
    if (generation !== ui.nodeGeneration) return false;
    if (roomById(targetRoomId)) return true;
  }
  return Boolean(roomById(targetRoomId));
}

async function handleFocusDetached(change) {
  const targetRoomId = change?.target_room_id;
  if (!targetRoomId) return;
  if (ui.handledFocusDetaches.has(targetRoomId)) return;
  ui.handledFocusDetaches.add(targetRoomId);
  const startNavSeq = ui.navigationSeq;
  const startGen = ui.nodeGeneration;
  ui.focusDropdownOpen = true;
  const preMessages = mergedRoomMessages(SUMMON_HUB_ROOM_ID, ui.messages || []);
  const preCtx = resolveFocusDetachTrigger(change, preMessages);
  const shouldFollow = canGentleAutoFollowHub(change, preCtx.triggerCreatedAt);
  if (shouldFollow) {
    pendingFocusFollowRoomId = targetRoomId;
    if (roomTimer?.id === SUMMON_HUB_ROOM_ID) {
      clearTimeout(roomTimer.timer);
      roomTimer = null;
    }
  }
  let followed = false;
  try {
    const found = await ensureFreshStateForRoom(targetRoomId, startGen);
    if (!found || startGen !== ui.nodeGeneration) return;
    if (shouldFollow && ui.navigationSeq === startNavSeq && canGentleAutoFollowHub(change, preCtx.triggerCreatedAt) && roomById(targetRoomId)) {
      await loadRoomMessages(targetRoomId).catch(() => {});
      if (startGen === ui.nodeGeneration && ui.navigationSeq === startNavSeq && canGentleAutoFollowHub(change, preCtx.triggerCreatedAt) && roomById(targetRoomId)) {
        followed = true;
        await selectRoom(targetRoomId);
        // Quietly refresh Hub cache in the background so returning to Hub shows the folded signpost immediately.
        void loadRoomMessages(SUMMON_HUB_ROOM_ID);
      }
    }
  } finally {
    if (pendingFocusFollowRoomId === targetRoomId) pendingFocusFollowRoomId = null;
    if (!followed && startGen === ui.nodeGeneration && isSummonHubRoom(ui.roomId) && ui.view === 'chat') {
      scheduleRoomRead(0);
    }
  }
}

export function scheduleRoomRead(delay = 60) {
  if (ui.view !== 'chat' || !ui.roomId || !ui.protocolReady || !navigator.onLine) return;
  if (pendingFocusFollowRoomId && isSummonHubRoom(ui.roomId)) return;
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
  if (change?.type === 'focus_detached') {
    void handleFocusDetached(change);
    return;
  }
  if (!change?.roomId || change.roomId === ui.roomId) {
    scheduleRoomRead();
    const evType = change?.type || 'message';
    if (ui.roomId && ['message', 'room', 'execution', 'file', 'change', 'state'].includes(evType)) {
      notifyRoomCanvasEvent(ui.roomId, evType, change || null);
    }
  }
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
    shelvedRooms:[...(synced.snapshot.shelvedRooms || [])],
    archivedRooms:[...(synced.snapshot.archivedRooms || [])],
    openIdeas:[...(synced.snapshot.openIdeas || [])],
  });
  if (ui.speedPanelData) {
    for (const r of [...state.rooms, ...state.shelvedRooms, ...state.archivedRooms]) {
      if (!r?.id || !r.inference_speed) continue;
      if (!r.inference_speed.active && ui.speedPendingSync?.[r.id]) {
        delete ui.speedPendingSync[r.id];
      }
      const prevPanel = ui.speedPanelData[r.id];
      if (prevPanel) {
        ui.speedPanelData[r.id] = {
          ...(prevPanel.quotas ? { quotas: prevPanel.quotas } : {}),
          ...(prevPanel.chat_capabilities !== undefined ? { chat_capabilities: prevPanel.chat_capabilities } : {}),
          ...r.inference_speed,
        };
      }
    }
  }
  syncLocalPinsWithServer(state.rooms, state.shelvedRooms);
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
  let resolveRefresh;
  activeRefreshPromise = new Promise(resolve => { resolveRefresh = resolve; });
  try {
    if (!await handshake(force)) {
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
    if (ui.archiveDrawerOpen && !(state.shelvedRooms || []).length && !(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
    const visibleRooms = new Set([...state.rooms, ...(state.shelvedRooms || []), ...(state.archivedRooms || [])].map(room => room.id));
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
    activeRefreshPromise = null;
    resolveRefresh?.();
    if (ui.refreshAgain || !ui.streamConnected) { ui.refreshAgain = false; scheduleRefresh(); }
  }
}

let loadedWebStamp = null;
let lastHandshakeAt = 0;

async function handshake(force = false) {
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
  const streamReady = hub?.state?.initialized && hub.state.activeNodeId
    ? Boolean(hub.state.sseConnected)
    : Boolean(stream && ui.streamConnected);
  if (!force && ui.protocolReady && streamReady && !ui.protocolNotice && (Date.now() - lastHandshakeAt) < 60_000) {
    return true;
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
  lastHandshakeAt = Date.now();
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
      const speedMenuOpen = ui.menu === 'speed' || ui.menu === 'composer-speed';
      if (((event?.type === 'inference_speed' || change?.type === 'inference_speed') && ui.roomId && (!change?.roomId || change.roomId === ui.roomId))
          || ((event?.type === 'models.usage' || change?.type === 'models.usage') && speedMenuOpen && ui.roomId)) {
        if (speedMenuOpen) void loadRoomSpeedPanel(ui.roomId, { silent: true });
      }
    };
    stream.onmessage = onStream;
    for (const type of ['change', 'state', 'message', 'room', 'file', 'room_memory', 'inference_speed', 'models.usage', 'focus_detached', 'delivery', 'execution', 'onboarding', 'workspace', 'engine', 'user_profile', 'host_profile', 'host_experience', 'ui_preferences', 'field', 'proactive_settings']) stream.addEventListener(type, onStream);
    stream.onerror = () => { ui.streamConnected = false; scheduleRefresh(); };
  }
  return true;
}

let stream = null;

export function setProtocol(ready, notice = '') {
  ui.protocolReady = ready;
  ui.protocolNotice = notice;
  if (!ready) { stream?.close(); stream = null; ui.streamConnected = false; lastHandshakeAt = 0; }
  showConnection(notice);
  if (!ui.loading) render();
}
