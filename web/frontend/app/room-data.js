import { applyServerUiPreferences } from './appearance.js';
import { readList, showConnection } from './client.js';
import { api, render, scheduleRefresh, scheduleRender, scheduleRoomRead, syncActiveView, toast } from './commands.js';
import { defaultGroupRoom } from './conversation-list.js';
import { $ } from './dom.js';
import { reconcileOptimisticRoomWork } from './outbox.js';
import { notifyRoomCanvasDataChanged } from './room-canvas/sandbox-host.js';
import { clientSessionSnapshot, persistClientSession, restoreClientSession, updateDraftKey } from './session.js';
import {
  SUMMON_HUB_ROOM_ID, activeNodeId, directRoom, isProjectPlaybookRoom, isSummonHubRoom, profileBot,
  reconcileRoomMessages, roomById, roomPath, setListPage, state, ui,
} from './state.js';

export async function loadCurrent() {
  const nav = ui.navigationSeq;
  const current = () => nav === ui.navigationSeq;
  if (!ui.protocolReady) return;
  if (ui.view === 'usage') return globalThis.SummonUsage.load(api);
  if (ui.view === 'overview') {
    const [execPage, filesPage, workspaces] = await Promise.allSettled([
      api('/api/executions?order=recent'),
      api('/api/files'),
      state.workspaces?.length ? Promise.resolve(state.workspaces) : readList('/api/workspaces'),
    ]);
    if (!current()) return;
    if (execPage.status === 'fulfilled') setListPage('executions', execPage.value);
    if (filesPage.status === 'fulfilled') setListPage('files', filesPage.value);
    if (workspaces.status === 'fulfilled' && Array.isArray(workspaces.value)) state.workspaces = workspaces.value;
    return;
  }
  if (ui.view !== 'chat' || !ui.roomId) return;
  const id = ui.roomId;
  await Promise.all([loadRoomMessages(id), loadRoomDetails(id)]);
}

export function loadRoomMessages(id) {
  const reads = ui.roomReads, existing = reads.get(id);
  if (existing) { existing.again = true; return existing.promise; }
  const entry = { again:false };
  reads.set(id, entry);
  entry.promise = readRoomMessages(id).catch(error => {
    if (ui.roomReads === reads && ui.roomId === id) {
      showConnection('暂时无法同步此会话。' + error.message);
      scheduleRoomRead(1500);
    }
  }).finally(() => {
    reads.delete(id);
    if (entry.again && ui.roomReads === reads && ui.roomId === id) scheduleRoomRead(0);
  });
  return entry.promise;
}

async function readRoomMessages(id) {
  const generation = ui.nodeGeneration, nav = ui.navigationSeq;
  const baseline = ui.messageCache.get(id);
  const synced = await requestSyncedSnapshot(roomPath(id) + '/messages', baseline);
  if (generation !== ui.nodeGeneration || !synced || (!roomById(id) && ui.roomId !== id)) return;
  const unchanged = Boolean(baseline && synced.snapshot === baseline.snapshot && synced.cursor === baseline.cursor);
  if (unchanged && ui.messagesRoomId === id && ui.roomId === id && ui.view === 'chat') return;
  const { messages, activities = [], suspendedRuns = [], tasks = [], work_state = null, inference_speed = null, cursor } = synced.snapshot;
  const previous = ui.messageCache.get(id) || baseline;
  const boundary = messages.length ? previous?.messages?.findIndex(item => item.id === messages[0].id) : -1;
  const earlier = boundary > 0 ? previous.messages.slice(0, boundary) : [];
  const historyCursor = earlier.length ? previous.historyCursor : cursor;
  const cached = { ...synced, earlier, historyCursor, messages: [...earlier, ...messages], _liveSynced: true };
  ui.messageCache.set(id, cached);
  if (!unchanged) void globalThis.SummonCache?.writeRoom(id, synced);
  reconcileRoomMessages(id, messages);
  if (ui.roomId !== id || nav !== ui.navigationSeq || ui.view !== 'chat') return;
  const knownEpoch = ui.roomStopEpochByRoom[id] ?? 0;
  const incomingEpoch = Number.isSafeInteger(work_state?.stop_epoch) ? work_state.stop_epoch : null;
  const staleWorkState = incomingEpoch !== null && incomingEpoch < knownEpoch;
  if (incomingEpoch !== null && incomingEpoch > knownEpoch) {
    ui.roomStopEpochByRoom[id] = incomingEpoch;
  }
  ui.messagesRoomId = id; ui.messages = cached.messages; ui.historyCursor = cached.historyCursor;
  ui.roomSuspendedRuns = Array.isArray(suspendedRuns) ? suspendedRuns : [];
  if (!staleWorkState) {
    const nextTasks = Array.isArray(work_state?.tasks) ? work_state.tasks : (Array.isArray(tasks) ? tasks : []);
    const nextExecs = Array.isArray(work_state?.live_executions) ? work_state.live_executions : (synced.activeExecutions || []);
    ui.roomExecutions = nextExecs;
    ui.roomActivities = Array.isArray(activities) ? activities : [];
    ui.roomTasks = nextTasks;
    ui.roomWorkState = work_state ? { ...work_state, _roomId: id } : null;
    if (ui.openRoomExecution === id && work_state && !work_state.summary?.visible) {
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
    }
    if (inference_speed) {
      if (!ui.speedPanelData) ui.speedPanelData = {};
      const prevPanel = ui.speedPanelData[id];
      ui.speedPanelData[id] = {
        ...(prevPanel?.quotas ? { quotas: prevPanel.quotas } : {}),
        ...(prevPanel?.chat_capabilities !== undefined ? { chat_capabilities: prevPanel.chat_capabilities } : {}),
        ...inference_speed,
      };
      if (!inference_speed.active && ui.speedPendingSync?.[id]) delete ui.speedPendingSync[id];
    }
    projectRoomSnapshot(synced.snapshot, { includeSpeed: true });
  }
  reconcileOptimisticRoomWork(id, cached.messages, ui.roomActivities, ui.roomSuspendedRuns);
  render();
  notifyRoomCanvasDataChanged(id, 'data.changed');
  if (isSummonHubRoom(id) && previous?._liveSynced && previous.messages?.length && !unchanged) {
    const prevIds = new Set(previous.messages.map(item => item?.id).filter(Boolean));
    const newSignpost = [...messages].reverse().find(item => {
      const card = item?.card;
      if (card?.kind !== 'focus_handoff' || !card.target_room_id || prevIds.has(item.id)) return false;
      if (ui.handledFocusDetaches.has(card.target_room_id)) return false;
      const folded = Array.isArray(card.folded_message_ids) ? card.folded_message_ids : [];
      return (card.trigger_message_id && (prevIds.has(card.trigger_message_id) || ui.lastSentHubMessageId === card.trigger_message_id))
        || folded.some(fid => prevIds.has(fid));
    });
    if (newSignpost?.card?.target_room_id) {
      const card = newSignpost.card;
      queueMicrotask(() => syncActiveView({
        type: 'focus_detached',
        source_room_id: SUMMON_HUB_ROOM_ID,
        target_room_id: card.target_room_id,
        title: card.title,
        trigger_message_id: card.trigger_message_id || null,
        trigger_created_at: card.trigger_created_at || null,
        folded_message_ids: Array.isArray(card.folded_message_ids) ? card.folded_message_ids : [],
      }));
    }
  }
}

export async function loadRoomMemory(id, { silent = false, force = false } = {}) {
  const room = roomById(id);
  if (!isProjectPlaybookRoom(room)) return;
  try {
    const res = await api(roomPath(id) + '/memory');
    if (ui.roomId !== id) return;
    const prev = ui.roomMemory?.roomId === id && ui.roomMemory.loaded ? ui.roomMemory : null;
    const hasUnsavedDraft = Boolean(prev && ui.roomMemoryDraft?.roomId === id && ui.roomMemoryDraft.content !== prev.content);
    if (!force && hasUnsavedDraft) {
      return;
    }
    ui.roomMemory = {
      roomId: id,
      content: String(res?.content || ''),
      updated_at: res?.updated_at || null,
      mtime_ms: Number(res?.mtime_ms) || 0,
      entry_count: Number(res?.entry_count) || 0,
      loaded: true,
    };
    const editingForm = $('#room-memory-form');
    const editingActive = editingForm && document.activeElement && editingForm.contains(document.activeElement);
    if (!editingActive && ui.roomMemoryDraft?.roomId === id && ui.roomMemoryDraft.content === ui.roomMemory.content) {
      ui.roomMemoryDraft = null;
    }
    if (!editingActive) scheduleRender();
  } catch (error) {
    if (!silent) toast(error?.message || '读取项目活规矩失败', true);
  }
}

export async function loadRoomDetails(id) {
  if (!ui.detailOpen) return;
  const nav = ui.navigationSeq, tab = ui.detailTab, profile = ui.profileBotId;
  const current = () => nav === ui.navigationSeq && ui.detailOpen && tab === ui.detailTab && profile === ui.profileBotId;
  const room = roomById(id);
  if (!room) return;
  const roomRef = encodeURIComponent(id);
  const roomDetails = [];
  if (ui.detailOpen && !ui.profileBotId && isProjectPlaybookRoom(room)) {
    roomDetails.push(loadRoomMemory(id, { silent: true }));
  }
  if (ui.detailOpen && !ui.profileBotId && isSummonHubRoom(id)) {
    roomDetails.push(api('/api/summon/detail').then(detail => {
      if (ui.roomId !== id || !current()) return;
      ui.summonDetail = detail;
      if (detail?.proactive_settings) state.proactiveSettings = detail.proactive_settings;
    }).catch(() => {}));
    if (ui.hubShowWebhooks) {
      roomDetails.push(api(roomPath(id) + '/webhooks').then(res => {
        if (ui.roomId !== id || !current()) return;
        ui.roomWebhooks = Array.isArray(res?.items) ? res.items : [];
      }).catch(() => { if (ui.roomId === id && current()) ui.roomWebhooks = []; }));
    }
  } else if (ui.detailOpen && !ui.profileBotId && ui.detailTab === 'details') {
    roomDetails.push(readList('/api/wakeups').then(items => {
      if (ui.roomId !== id || !current()) return;
      ui.roomWakeups = items.filter(item => room.members.includes(item.bot_id) && (item.rule.room === id ||
        item.rule.scope?.kind === 'room' && item.rule.scope.id === id || item.rule.kind === 'event' && !item.rule.room &&
        (!item.rule.ref || item.rule.ref.kind !== 'room' || item.rule.ref.id === id)));
    }));
    roomDetails.push(api(roomPath(id) + '/webhooks').then(res => {
      if (ui.roomId !== id || !current()) return;
      ui.roomWebhooks = Array.isArray(res?.items) ? res.items : [];
    }).catch(() => { if (ui.roomId === id && current()) ui.roomWebhooks = []; }));
  }
  const detailBot = profileBot();
  if (ui.detailOpen && detailBot?.id) {
    const targetBotId = detailBot.id;
    const cacheKey = `${activeNodeId()}:${targetBotId}`;
    roomDetails.push(api('/api/bots/' + encodeURIComponent(targetBotId)).then(detail => {
      if (!ui.botDetails) ui.botDetails = new Map();
      if (detail?.id) ui.botDetails.set(cacheKey, detail);
    }).catch(() => {}));
  }
  if (ui.detailOpen && ui.detailTab === 'library') {
    const bot = profileBot();
    const scope = bot ? 'bot=' + encodeURIComponent(bot.id) : 'room=' + roomRef;
    roomDetails.push(readList('/api/files?' + scope).then(items => { if (ui.roomId === id && current()) ui.roomFiles = items; }));
  }
  if (ui.detailOpen && !ui.profileBotId && ui.detailTab === 'executions' && ui.roomHistoryPage?.id !== id) {
    roomDetails.push(loadRoomExecutionPage(id));
  }
  await Promise.all(roomDetails);
  if (ui.roomId === id && current()) scheduleRender();
}

export async function loadOlderMessages() {
  const id = ui.roomId, baseline = ui.messageCache.get(id), generation = ui.historyGeneration;
  const before = baseline?.historyCursor;
  if (!before) return;
  const response = await api(roomPath(id) + '/messages?taskSync=1&cursor=' + encodeURIComponent(before));
  if (generation !== ui.historyGeneration) return;
  if (response.historyEpoch !== ui.historyEpoch || response.historyEpoch !== baseline.snapshot.historyEpoch) {
    scheduleRefresh();
    return;
  }
  const current = ui.messageCache.get(id);
  if (!current || !roomById(id) || current.historyCursor !== before) return;
  const seen = new Set(current.messages.map(message => message.id));
  const older = response.messages.filter(message => !seen.has(message.id));
  current.earlier = [...older, ...(current.earlier || [])]; current.messages = [...older, ...current.messages];
  current.historyCursor = response.cursor;
  if (ui.roomId === id) {
    ui.messages = current.messages; ui.historyCursor = current.historyCursor;
    render();
  }
}

export async function restoreRoomMessages(id) {
  const generation = ui.historyGeneration;
  let cached = ui.messageCache.get(id);
  const nav = ui.navigationSeq;
  if (!cached && id) {
    const stored = await globalThis.SummonCache?.readRoom(id);
    if (stored && (stored.snapshot.historyEpoch ?? null) === ui.historyEpoch && generation === ui.historyGeneration)
      cached = ui.messageCache.get(id) || { ...stored, messages:stored.snapshot.messages, historyCursor:stored.snapshot.cursor };
  }
  if (ui.roomId !== id || generation !== ui.historyGeneration || nav !== ui.navigationSeq) return;
  cached = ui.messageCache.get(id) || cached;
  if (cached) ui.messageCache.set(id, cached);
  ui.messages = cached?.messages || []; ui.historyCursor = cached?.historyCursor; ui.messagesRoomId = cached ? id : null;
  ui.roomActivities = Array.isArray(cached?.snapshot.activities) ? cached.snapshot.activities : [];
  const cachedWs = cached?.snapshot?.work_state || roomById(id)?.work_state || null;
  ui.roomWorkState = cachedWs ? { ...cachedWs, _roomId: id } : null;
  ui.roomTasks = Array.isArray(cachedWs?.tasks) ? cachedWs.tasks : (Array.isArray(cached?.snapshot.tasks) ? cached.snapshot.tasks : (Array.isArray(roomById(id)?.tasks) ? roomById(id).tasks : []));
  ui.roomSuspendedRuns = cached?.snapshot.suspendedRuns || [];
  ui.roomDrawerMode = 'plan'; ui.roomHistoryPage = null; ui.workMenuOpen = false;
  ui.roomExecutions = Array.isArray(cachedWs?.live_executions) ? cachedWs.live_executions : (cached?.activeExecutions || []); ui.roomWakeups = []; ui.roomWebhooks = []; ui.roomFiles = [];
}

export async function loadRoomExecutionPage(id, more = false) {
  if (!id) return;
  const page = more ? ui.roomHistoryPage : { id, items:[], cursor:null };
  if (!page || page.id !== id || page.loading || more && !page.cursor) return;
  ui.roomHistoryPage = page;
  const generation = ui.nodeGeneration;
  page.loading = true;
  render();
  try {
    const next = await api('/api/executions?order=recent&room=' + encodeURIComponent(id) +
      (more ? '&cursor=' + encodeURIComponent(page.cursor) : ''));
    if (ui.roomHistoryPage !== page || ui.roomId !== id || generation !== ui.nodeGeneration) return;
    page.items.push(...next.items);
    page.cursor = next.next_cursor; page.error = '';
  } catch (error) {
    if (ui.roomHistoryPage !== page || generation !== ui.nodeGeneration) return;
    if (more && error.status === 409) return loadRoomExecutionPage(id);
    page.error = error.message;
  } finally { page.loading = false; if (ui.roomHistoryPage === page) render(); }
}

export function applyRoomWorkState(roomId, workState) {
  if (!roomId || !workState) return;
  if (Number.isSafeInteger(workState.stop_epoch)) {
    const prevEpoch = ui.roomStopEpochByRoom[roomId] ?? 0;
    if (workState.stop_epoch < prevEpoch) return;
    ui.roomStopEpochByRoom[roomId] = workState.stop_epoch;
  }
  const tagged = { ...workState, _roomId: roomId };
  if (ui.roomId === roomId) {
    ui.roomWorkState = tagged;
    ui.roomTasks = Array.isArray(workState.tasks) ? workState.tasks : [];
    ui.roomExecutions = Array.isArray(workState.live_executions) ? workState.live_executions : [];
    if (!workState.summary?.visible) {
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
      ui.roomActivities = [];
    }
  }
  const activeIdx = state.rooms.findIndex(item => item.id === roomId);
  if (activeIdx >= 0) {
    state.rooms[activeIdx] = {
      ...state.rooms[activeIdx],
      tasks: Array.isArray(workState.tasks) ? workState.tasks : [],
      work_state: workState,
      ...(!workState.summary?.visible ? { activities: [] } : {}),
    };
  }
  const shelvedIdx = (state.shelvedRooms || []).findIndex(item => item.id === roomId);
  if (shelvedIdx >= 0) {
    state.shelvedRooms[shelvedIdx] = {
      ...state.shelvedRooms[shelvedIdx],
      tasks: Array.isArray(workState.tasks) ? workState.tasks : [],
      work_state: workState,
      ...(!workState.summary?.visible ? { activities: [] } : {}),
    };
  }
  const cached = ui.messageCache.get(roomId);
  if (cached?.snapshot) {
    cached.snapshot = { ...cached.snapshot, tasks: Array.isArray(workState.tasks) ? workState.tasks : [], work_state: workState };
    cached.activeExecutions = Array.isArray(workState.live_executions) ? workState.live_executions : [];
  }
}

export function projectRoomSnapshot({ room, activities, tasks, work_state, inference_speed }, { includeSpeed = false } = {}) {
  if (!room) return;
  const id = room.id;
  const nextTasks = Array.isArray(work_state?.tasks) ? work_state.tasks : tasks;
  const speedPatch = includeSpeed && inference_speed ? { inference_speed } : {};
  const activeIndex = state.rooms.findIndex(item => item.id === id);
  if (room && activeIndex >= 0 && room.revision >= state.rooms[activeIndex].revision) {
    state.rooms[activeIndex] = { ...state.rooms[activeIndex], ...room, activities, tasks: nextTasks, ...(work_state ? { work_state } : {}), ...speedPatch };
  }
  const shelvedIndex = (state.shelvedRooms || []).findIndex(item => item.id === id);
  if (room && shelvedIndex >= 0 && room.revision >= state.shelvedRooms[shelvedIndex].revision) {
    state.shelvedRooms[shelvedIndex] = { ...state.shelvedRooms[shelvedIndex], ...room, activities, tasks: nextTasks, ...(work_state ? { work_state } : {}), ...speedPatch };
  }
  const archivedIndex = (state.archivedRooms || []).findIndex(item => item.id === id);
  if (room && archivedIndex >= 0 && room.revision >= state.archivedRooms[archivedIndex].revision) {
    state.archivedRooms[archivedIndex] = { ...state.archivedRooms[archivedIndex], ...room, activities, tasks: nextTasks, ...(work_state ? { work_state } : {}), ...speedPatch };
  }
}

export async function acceptHistoryEpoch(response, generation) {
  if (!Object.hasOwn(response || {}, 'historyEpoch') && !Object.hasOwn(response?.snapshot || {}, 'historyEpoch')) return true;
  const epoch = response.historyEpoch ?? response.snapshot?.historyEpoch ?? null;
  if (generation !== ui.historyGeneration) return false;
  if (ui.historyEpoch === undefined) { ui.historyEpoch = epoch; return true; }
  if (epoch === ui.historyEpoch) return true;
  if (ui.retiredHistoryEpochs.has(epoch)) { scheduleRefresh(); return false; }
  ui.retiredHistoryEpochs.add(ui.historyEpoch); ui.historyEpoch = epoch; ui.historyGeneration++;
  ui.messages = []; ui.roomActivities = []; ui.roomTasks = []; ui.roomWorkState = null; ui.workMenuOpen = false; ui.roomSuspendedRuns = []; ui.messagesRoomId = null;
  ui.roomHistoryPage = null; ui.roomExecutions = [];
  ui.messageCache.clear(); ui.stateSnapshot = null; ui.stateCursor = null;
  await globalThis.SummonCache?.resetHistory(epoch, clientSessionSnapshot());
  scheduleRoomRead();
  return true;
}

export async function requestSyncedSnapshot(path, previous) {
  const cache = globalThis.SummonCache, cursor = previous?.cursor;
  const generation = ui.historyGeneration, nodeGeneration = ui.nodeGeneration;
  const room = path.endsWith('/messages');
  const query = new URLSearchParams();
  if (room) query.set('active', '1');
  if (cache) {
    query.set('sync', '1'); query.set('pages', '1');
    if (room) query.set('taskDeltas', '1');
    if (cursor) query.set('since', cursor);
  }
  const response = await api(path + (query.size ? '?' + query : ''), 'GET', undefined, { sync:true });
  if (nodeGeneration !== ui.nodeGeneration || !await acceptHistoryEpoch(response, generation) || nodeGeneration !== ui.nodeGeneration) return null;
  if (!response.sync) return { snapshot:response, cursor:null, activeExecutions:response.activeExecutions };
  try { return { snapshot:cache.applySync(previous?.snapshot, response), cursor:response.sync.cursor, activeExecutions:response.activeExecutions }; }
  catch (error) { if (!cursor) throw error; return requestSyncedSnapshot(path, null); }
}

export async function restoreCachedState() {
  const cache = globalThis.SummonCache, generation = ui.nodeGeneration;
  try {
    await cache?.ready();
    const [cached, session] = await Promise.all([cache?.readState(), cache?.readSession()]);
    let savedUpdateSession;
    try { savedUpdateSession = JSON.parse(sessionStorage.getItem(updateDraftKey) || localStorage.getItem(updateDraftKey) || 'null'); } catch {}
    if (generation === ui.nodeGeneration && cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;
    restoreClientSession(session);
    if (savedUpdateSession) restoreClientSession({ ...session, ...savedUpdateSession, attachments: { ...session?.attachments, ...savedUpdateSession.attachments } });
    if (generation === ui.nodeGeneration && cached) {
      ui.stateSnapshot = cached.snapshot; ui.stateCursor = cached.cursor;
      Object.assign(state, cached.snapshot, {
        rooms:[...cached.snapshot.rooms],
        shelvedRooms:[...(cached.snapshot.shelvedRooms || [])],
        archivedRooms:[...(cached.snapshot.archivedRooms || [])],
      });
      if (state.uiPreferences) applyServerUiPreferences(state.uiPreferences);
      globalThis.SummonModels.sync(state.modelSettings);
      globalThis.SummonModels.syncEngines?.(state.engines);
      if (state.hostExperience) globalThis.SummonModels.syncHostExperience?.(state.hostExperience);
      if (!ui.creatingRoom && (!roomById(ui.roomId) || directRoom(roomById(ui.roomId)))) {
        ui.roomId = defaultGroupRoom()?.id ?? null;
        if (!ui.roomId) ui.creatingRoom = true;
      }
      await restoreRoomMessages(ui.roomId);
      ui.loading = false;
    }
  } catch { /* Initial network synchronization can recover. */ }
  finally {
    ui.cacheReady = true;
    const saved = await persistClientSession();
    if (saved && cache?.status.persistent) {
      try { sessionStorage.removeItem(updateDraftKey); localStorage.removeItem(updateDraftKey); } catch {}
    }
    if (!ui.loading) render();
  }
}

export async function loadSummonDetail({ silent = false } = {}) {
  if (!ui.protocolReady) return;
  ui.summonDetailLoading = true;
  if (!silent) render();
  try {
    const detail = await api('/api/summon/detail');
    ui.summonDetail = detail;
    if (detail?.proactive_settings) state.proactiveSettings = detail.proactive_settings;
  } catch (error) {
    if (!silent) toast(error.message || '读取 Summon 详情失败', true);
  } finally {
    ui.summonDetailLoading = false;
    render();
  }
}
