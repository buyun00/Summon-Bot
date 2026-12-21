import { readList } from './client.js';
import { api, loadCurrent, openSettingsModal, refresh, render } from './commands.js';
import { $ } from './dom.js';
import { queueLocalMessage, sendLocalMessage } from './outbox.js';
import { recordRoomOpenedPresence } from './presence.js';
import { loadRoomMessages, restoreRoomMessages } from './room-data.js';
import { DRAFT_ROOM_ID, botById, composerKey, isFocusRoom, roomById, state, ui } from './state.js';

export async function navigate(view) {
  if (view === 'models') return openSettingsModal('models');
  if (view === 'wakeups') return openSettingsModal('wakeups');
  if (view === 'connections') return openSettingsModal('connection');
  if (!['chat', 'overview', 'usage'].includes(view)) view = 'chat';
  ui.navigationSeq++; ui.menu = null; ui.view = view; location.hash = view;
  if (view !== 'chat') { ui.creatingRoom = false; ui.lastPanelView = view; }
  if (view === 'chat' && !ui.creatingRoom) await restoreRoomMessages(ui.roomId);
  render();
  await loadCurrent();
  render();
}

export async function openNewGroupDraft() {
  ui.navigationSeq++;
  ui.creatingRoom = true;
  ui.view = 'chat';
  ui.mobileRoom = true;
  ui.menu = null;
  ui.detailOpen = false;
  ui.profileBotId = null;
  ui.avatarEditing = false;
  ui.openRoomExecution = null;
  location.hash = 'chat';
  if ((!Array.isArray(state.workspaces) || !state.workspaces.length) && ui.protocolReady) {
    void readList('/api/workspaces').then(list => {
      if (Array.isArray(list)) {
        state.workspaces = list;
        if (ui.creatingRoom) render();
      }
    }).catch(() => {});
  }
  render();
  if (!matchMedia('(pointer: coarse)').matches) $('#message-input')?.focus();
}

export async function submitDraftGroupMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || !ui.protocolReady || ui.creatingRoomBusy) return;
  ui.creatingRoomBusy = true;
  render();
  const generation = ui.nodeGeneration;
  const attachedWorkspaces = Array.isArray(ui.draftWorkspaceIds) ? ui.draftWorkspaceIds.filter(Boolean) : [];
  try {
    const room = await api('/api/rooms', 'POST', {
      members: [],
      mode: 'group',
      auto_title: true,
      skip_welcome: true,
      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces } : {}),
    });
    if (generation !== ui.nodeGeneration) return;
    const latestBots = await readList('/api/bots').catch(() => null);
    if (generation !== ui.nodeGeneration) return;
    if (latestBots) state.bots = latestBots;
    if (!state.rooms.some(item => item.id === room.id)) state.rooms.push(room);
    ui.creatingRoom = false;
    ui.creatingRoomBusy = false;
    ui.draftWorkspaceIds = [];
    ui.drafts[composerKey(DRAFT_ROOM_ID)] = '';
    ui.navigationSeq++;
    ui.roomId = room.id;
    ui.view = 'chat';
    ui.mobileRoom = true;
    ui.menu = null;
    ui.detailOpen = false;
    ui.profileBotId = null;
    ui.avatarEditing = false;
    ui.messagesRoomId = room.id;
    ui.messages = [];
    ui.historyCursor = null;
    ui.roomSuspendedRuns = [];
    ui.roomActivities = [];
    ui.roomTasks = [];
    ui.roomDrawerMode = 'plan';
    ui.openRoomExecution = null;
    ui.activityTickerIndex = 0;
    location.hash = 'chat';
    const leadId = (room.lead_bot_id && room.members.includes(room.lead_bot_id))
      ? room.lead_bot_id
      : (room.members || []).map(botById).find(b => b?.role_id === 'group-lead' && b.enabled)?.id || null;
    const lead = leadId ? botById(leadId) : null;
    const mentions = leadId && (!lead || lead.enabled) ? [leadId] : [];
    const entry = queueLocalMessage(room.id, { text, mentions, references: [], attachments: [] }, []);
    await sendLocalMessage(entry, true);
    await loadCurrent();
    render();
  } catch (error) {
    if (generation !== ui.nodeGeneration) return;
    ui.creatingRoomBusy = false;
    ui.drafts[composerKey(DRAFT_ROOM_ID)] = text;
    render();
    throw error;
  }
}

export function resetNodeView(nodeId) {
  ui.nodeGeneration++; ui.historyGeneration++; ui.navigationSeq++;
  ui.historyEpoch = undefined; ui.retiredHistoryEpochs.clear();
  ui.stateSnapshot = null; ui.stateCursor = null; ui.messageCache.clear(); ui.roomReads = new Map(); ui.roomHistoryPage = null;
  ui.messagesRoomId = null; ui.messages = []; ui.historyCursor = null; ui.listPages = {};
  ui.roomTasks = []; ui.roomWorkState = null; ui.roomStopEpochByRoom = {}; ui.workMenuOpen = false; ui.roomActivities = []; ui.roomSuspendedRuns = []; ui.roomExecutions = [];
  ui.roomWakeups = []; ui.roomWebhooks = []; ui.roomFiles = [];
  ui.optimisticRoomWork = {}; ui.roomWorkEpoch = {}; ui.protocolReady = false; ui.draftWorkspaceIds = [];
  ui.creatingRoomBusy = false;
  window.SummonSecretInput?.close();
  const snap = window.SummonHub?.state.nodeSnapshots.get(nodeId);
  state.rooms = snap?.rooms || []; state.shelvedRooms = snap?.shelvedRooms || []; state.archivedRooms = snap?.archivedRooms || []; state.bots = snap?.bots || [];
  ui.lastSentHubMessageId = null;
  ui.handledFocusDetaches.clear();
  state.workspaces = []; state.executions = []; state.files = []; state.wakeups = []; state.archivedBots = [];
  state.engines = []; state.roles = []; state.connections = []; state.userProfile = null; state.modelSettings = null;
  state.hostProfile = { content: '', updated_at: null, loaded: false };
  state.proactiveSettings = null; state.fieldSummary = { active_tensions: 0, open_ideas: 0 }; state.fieldOverview = null;
  globalThis.SummonUsage?.changeNode();
}

export async function selectRoom(id, nodeId = null, { highlightMessageId = null } = {}) {
  if (!id) return;
  const hub = window.SummonHub;
  const focusHighlightedMessage = () => {
    if (!highlightMessageId) return;
    requestAnimationFrame(() => {
      const anchor = $('.messages [data-message-id="' + CSS.escape(highlightMessageId) + '"]');
      if (anchor) {
        anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
        anchor.classList.add('is-flash-highlight');
        setTimeout(() => anchor.classList.remove('is-flash-highlight'), 1600);
      }
    });
  };
  if (nodeId && hub && nodeId !== hub.state.activeNodeId) {
    const switched = await hub.switchNode(nodeId, { refresh: false });
    if (!switched || nodeId !== hub.state.activeNodeId) return;
    resetNodeView(nodeId);
    ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;
  if (isFocusRoom(roomById(id))) ui.focusDropdownOpen = true;
    ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;
    ui.roomSuspendedRuns = []; ui.roomActivities = []; ui.roomTasks = []; ui.roomWorkState = null; ui.workMenuOpen = false; ui.roomDrawerMode = 'plan'; ui.openRoomExecution = null; ui.activityTickerIndex = 0;
    location.hash = 'chat';
    render();
    await refresh(true);
    recordRoomOpenedPresence(id);
    focusHighlightedMessage();
    return;
  }
  ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;
  if (isFocusRoom(roomById(id))) ui.focusDropdownOpen = true;
  ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;
  const targetWs = roomById(id)?.work_state || null;
  ui.roomSuspendedRuns = []; ui.roomActivities = []; ui.roomWorkState = targetWs ? { ...targetWs, _roomId: id } : null; ui.roomTasks = Array.isArray(targetWs?.tasks) ? targetWs.tasks : (Array.isArray(roomById(id)?.tasks) ? roomById(id).tasks : []); ui.roomDrawerMode = 'plan';
  ui.openRoomExecution = null; ui.workMenuOpen = false; ui.activityTickerIndex = 0;
  location.hash = 'chat';
  recordRoomOpenedPresence(id);
  const fresh = ui.protocolReady ? loadRoomMessages(id) : null;
  await restoreRoomMessages(id);
  render();
  await fresh;
  render();
  focusHighlightedMessage();
}
