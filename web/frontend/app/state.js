export const UI_BUILD = '2026.11.30';
export const labels = {
  queued:'待投递', pending:'待确认', sending:'传输中', submitted:'已提交', accepted:'已受理', received:'Bot 已接收',
  processed:'本轮已处理', running:'正在运行', waiting:'等待结果',
  needs_input:'待输入', completed:'执行已结束', failed:'失败',
  cancelled:'已取消', interrupted:'已中断', active:'启用', idle:'空闲', paused:'已暂停', stopping:'停止中',
  stopped:'已停止', unknown:'状态未知', reception_unknown:'接收情况未知', unsupported:'连接不支持', limited:'达到资源限额',
  revoked:'访问已撤销', access_revoked:'访问已撤销', retry:'等待重试', suspended:'运行已挂起', not_submitted:'未提交',
};
export const tabs = [
  { id:'chat', title:'消息', icon:'chat' },
  { id:'overview', title:'工作总览', icon:'layers' },
  { id:'usage', title:'Token 用量', icon:'layers' },
];
export const protocolVersion = 3;
export const DRAFT_ROOM_ID = '__new_group__';
export const BOT_MAINTENANCE_ROOM_ID = 'room-default-bot-maintenance';
export const BOT_MAINTENANCE_LEAD_ID = 'bot-lead-room-default-bot-maintenance';
export const SUMMON_HUB_ROOM_ID = 'room-default-summon';
export const isSummonHubRoom = room => (typeof room === 'string' ? room : room?.id) === SUMMON_HUB_ROOM_ID;
export const NEW_GROUP_SUGGESTIONS = [
  {
    id: 'dev',
    title: '软件与网页开发',
    desc: '写代码、做网页或应用，按需配前端与测试专员',
    prompt: '我想建一个软件与网页开发群，用来推进架构、代码和界面实现，先帮我配好团队并确认要绑定的项目目录。',
  },
  {
    id: 'schedule',
    title: '个人日程与事务',
    desc: '排差旅、管待办，个人习惯说一遍永久记住',
    prompt: '我想建一个个人日程与日常事务群，帮我整理待办、规划行程并长期记住我的习惯偏好。',
  },
  {
    id: 'ops',
    title: '服务器运维排障',
    desc: '查日志、盯告警，高风险操作主动拦住',
    prompt: '我想建一个线上服务运维与排障群，负责查日志、处理故障并长期维护运维手册。',
  },
  {
    id: 'research',
    title: '专题研究与写作',
    desc: '查资料、磨方案，把讨论沉淀成活文档',
    prompt: '我想建一个专题研究与方案写作群，用来收集资料、推演方案并长期维护专业文档。',
  },
];
export const state = { bots: [], archivedBots: [], engines: [], roles: [], rooms: [], shelvedRooms: [], archivedRooms: [], executions: [], files: [], wakeups: [], workspaces: [], hostProfile: { content: '', updated_at: null, loaded: false }, userProfile: null, proactiveSettings: null, openIdeas: [], fieldSummary: { active_tensions: 0, open_ideas: 0 }, fieldOverview: null };
export const ui = {
  view:'chat', lastPanelView:'overview', settingsTab:'general', returnToSettingsTab:null, hostProfileSaving:false, userProfileSaving:false, fieldModalLoading:false, fieldOverviewTab:'all', roomId:null, creatingRoom:false, creatingRoomBusy:false, draftWorkspaceIds:[],
  hubFilter:'all', summonDetail:null, summonDetailLoading:false, hubShowWebhooks:false, focusDropdownOpen:true, lastSentHubMessageId:null, handledFocusDetaches:new Set(),
  exitingHubItems:new Map(), hubIdeaBusy:new Set(), hubCrossReply:null, draftIdeaTweak:null,
  messages:[], roomActivities:[], roomTasks:[], roomWorkState:null, roomStopEpochByRoom:{}, workMenuOpen:false, expandedDoneStagesByTask:{}, workDrawerScrollTopByRoom:{}, selectedTaskIdByRoom:{}, draftTaskByRoom:{}, roomDrawerMode:'plan', optimisticRoomWork:{}, roomWorkEpoch:{}, roomSuspendedRuns:[], activityTickerIndex:0, mobileRoom:false, draftReplies:{}, drafts:{}, draftTargets:{}, draftAttachments:{},
  draftReferences:{}, localMessages:{}, loading:true, refreshing:false, streamConnected:false, connectionNotice:'',
  detailOpen:false, detailTab:'details', profileBotId:null, avatarEditing:false, avatarDraft:null, avatarTab:'bot',
  roomMemory:null, roomMemoryDraft:null, roomMemoryOpen:false, roomMemorySaving:false,
  avatarSelectionRevision:0, searchOpen:false, roomQuery:'', archiveDrawerOpen:false, menu:null, sendingRooms:new Set(), navigationSeq:0,
  messageCache:new Map(), roomReads:new Map(),
  dismissingRooms:new Set(), promptDrafts:new Map(), promptSubmitting:new Set(), execPromptDrafts:new Map(), execPromptBusy:new Set(), execPromptMasked:new Map(),
  collapsedPromptDocks:new Set(), expandedPromptDocks:new Set(), expandedMentionMessages:new Set(),
  nodeGeneration:0, historyEpoch:null, historyGeneration:0, retiredHistoryEpochs:new Set(), desktopUpdate:null,
  speedPanelData:{}, speedPanelLoading:false, speedBusy:false, speedPendingSync:{},
  canvasDesignModeByRoom:{}, canvasPrefillByRoom:{},
};
export const activeNodeId = () => window.SummonHub?.state?.activeNodeId ?? null;
export const composerKey = (roomId, nodeId = activeNodeId()) => JSON.stringify([nodeId, roomId]);

export const newClientId = () => globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const roomPath = id => '/api/rooms/' + encodeURIComponent(id);
export const workspaceById = id => {
  if (!id) return null;
  const host = (state.workspaces || []).find(item => item.id === id);
  if (host) return host;
  for (const r of [...(state.rooms || []), ...(state.shelvedRooms || []), ...(state.archivedRooms || [])]) {
    if (r?.room_workspace?.id === id) return r.room_workspace;
    const att = (r?.attached_workspaces || []).find(item => item?.id === id);
    if (att) return att;
  }
  return null;
};
export const refKey = ref => ref && JSON.stringify([ref.kind, ref.id]);
export const sameRef = (left, right) => !!left && !!right && left.kind === right.kind &&
  (left.kind === 'workspace_file' ? left.workspace_id === right.workspace_id && left.path === right.path : left.id === right.id);
export const executionPath = ref => '/api/executions/' + encodeURIComponent(ref.kind) + '/' + encodeURIComponent(ref.id);
export const filePath = id => '/api/files/' + encodeURIComponent(id);

export const ROOM_INITIATIVE_LABELS = {
  important_only: '重要变化',
  ambient: '自然间隙',
  off: '关闭探索',
};
export const ROOM_PRESENTATION_LABELS = {
  work: '工作模式',
  companion: '随身陪伴',
};
export const ROOM_SHELF_POLICY_LABELS = {
  auto: '自动收纳',
  pinned: '置顶常驻',
  quiet_background: '后台静默',
};
export function roomShelfPolicy(room) {
  const p = room?.shelf_policy;
  if (['auto', 'pinned', 'quiet_background'].includes(p)) return p;
  return (isSummonHubRoom(room) || room?.id === BOT_MAINTENANCE_ROOM_ID) ? 'pinned' : 'auto';
}
export function roomInitiativePolicy(room) {
  const p = room?.initiative_policy;
  if (['important_only', 'ambient', 'off'].includes(p)) return p;
  return isSummonHubRoom(room) ? 'ambient' : 'important_only';
}
export function roomPresentation(room) {
  const p = room?.room_presentation;
  if (['work', 'companion'].includes(p)) return p;
  return isSummonHubRoom(room) ? 'companion' : 'work';
}

export function botById(id) {
  const local = state.bots.find(bot => bot.id === id);
  if (local || !window.SummonHub?.state?.nodeSnapshots) return local;
  for (const snap of window.SummonHub.state.nodeSnapshots.values()) {
    const found = (snap.bots || []).find(bot => bot.id === id);
    if (found) return found;
  }
  return undefined;
}

export function isArchivedRoom(room) { return Boolean(room?.archived_at); }

export function isShelvedRoom(room) { return Boolean(room?.shelved_at && !room?.archived_at); }

export function isFocusRoom(room) { return room?.room_lifecycle === 'focus'; }

export function roomById(id) {
  return state.rooms.find(room => room.id === id)
    || (state.shelvedRooms || []).find(room => room.id === id)
    || (state.archivedRooms || []).find(room => room.id === id);
}

export function currentBot() {
  const room = roomById(ui.roomId);
  return directRoom(room) ? botById(room.members.find(id => id !== 'user')) : null;
}

export function profileBot() { return ui.profileBotId ? botById(ui.profileBotId) : currentBot(); }

export function directRoom(room) { return room?.mode ? room.mode === 'direct' : room?.members?.length === 2 && room.members.includes('user'); }

export function isBuiltinGroupBot(bot) {
  return bot?.role_id === 'eggbot';
}

export const isProjectPlaybookRoom = room => Boolean(room && !directRoom(room) && !isSummonHubRoom(room) && !isFocusRoom(room) && room.id !== BOT_MAINTENANCE_ROOM_ID);

export const refType = { room:'会话', event:'消息', file:'文件', workspace_file:'工作区活文件', bot:'Bot', session:'执行会话', conversation:'内部对话', call:'调用', wakeup:'订阅' };

export const roomRef = id => ({ kind:'room', id });

export const messageRef = id => ({ kind:'event', id });

export function setListPage(kind, page, append = false) {
  const pages = ui.listPages ||= {};
  const current = pages[kind];
  const key = item => item.execution_ref ? refKey(item.execution_ref) : item.id;
  if (append) {
    const unique = new Map([...state[kind], ...page.items].map(item => [key(item), item]));
    state[kind] = [...unique.values()];
    pages[kind] = { ...current, ...page, extended:true,
      next_cursor:page.next_cursor === current.next_cursor ? null : page.next_cursor };
    return;
  }
  const firstItems = new Set(page.items.map(key));
  if (current?.extended && current.firstCursor === page.next_cursor) {
    const retained = state[kind].filter(item => !current.firstItems.has(key(item)) && !firstItems.has(key(item)));
    state[kind] = [...page.items, ...retained];
    pages[kind] = { ...current, firstItems };
  } else {
    state[kind] = page.items;
    pages[kind] = { ...page, firstItems, firstCursor:page.next_cursor };
  }
}

export function groupRooms() {
  return state.rooms.filter(room => !directRoom(room) && room.members.includes('user'));
}

export function eggBotMember() {
  return state.bots.find(bot => bot.id === BOT_MAINTENANCE_LEAD_ID && bot.enabled)
    || state.bots.find(bot => bot.role_id === 'group-lead' && bot.enabled)
    || state.bots.find(bot => bot.role_id === 'eggbot' && bot.enabled)
    || state.bots.find(bot => bot.id === BOT_MAINTENANCE_LEAD_ID || bot.role_id === 'group-lead' || bot.role_id === 'eggbot')
    || null;
}

function localRoomMessages(roomId) { return Object.values(ui.localMessages[composerKey(roomId)] || {}); }

export function reconcileRoomMessages(roomId, remote) {
  const confirmed = new Set(remote.filter(item => item.senderId === 'user' && item.clientId).map(item => item.clientId));
  for (const entry of localRoomMessages(roomId)) if (confirmed.has(entry.clientId)) delete ui.localMessages[composerKey(roomId)][entry.clientId];
}

export function mergedRoomMessages(roomId, remote = []) {
  const known = new Set(remote.map(item => item.id));
  const pending = localRoomMessages(roomId)
    .filter(entry => !known.has(entry.message.id))
    .map(entry => ({
      ...entry.message,
      _delivery: entry.status === 'saved' ? null : entry.status,
      _retryId: entry.clientId,
      _sendError: entry.error,
    }));
  if (!pending.length) return remote;
  const inFlight = [];
  const chronological = [];
  for (const item of pending) {
    if (item._delivery === 'sending' || item._delivery === 'queued') inFlight.push(item);
    else chronological.push(item);
  }
  if (!chronological.length) return remote.concat(inFlight);
  const tsOf = item => {
    const ms = Date.parse(item?.createdAt || '');
    return Number.isFinite(ms) ? ms : 0;
  };
  const indexed = [
    ...remote.map((item, idx) => ({ item, ts: tsOf(item), isLocal: 0, idx })),
    ...chronological.map((item, idx) => ({ item, ts: tsOf(item), isLocal: 1, idx })),
  ];
  indexed.sort((a, b) => (a.ts - b.ts) || (a.isLocal - b.isLocal) || (a.idx - b.idx));
  return indexed.map(entry => entry.item).concat(inFlight);
}

function isBotPaused(bot) {
  return !bot || bot.enabled === false || bot.control?.state === 'paused' || bot.activity === 'paused';
}

export function preferredWorkingBotId(roomId, deliveries = [], mentions = []) {
  for (const d of deliveries || []) {
    const bot = botById(d?.bot_id);
    if (bot && !isBotPaused(bot)) return bot.id;
  }
  const room = roomById(roomId);
  if (!room) return null;
  for (const id of mentions || []) {
    if (!room.members?.includes(id)) continue;
    const bot = botById(id);
    if (bot && !isBotPaused(bot)) return bot.id;
  }
  if (room.lead_bot_id) {
    const lead = botById(room.lead_bot_id);
    if (lead && !isBotPaused(lead)) return lead.id;
  }
  const memberBots = (room.members || []).map(botById).filter(b => b && !isBotPaused(b));
  const primary = memberBots.find(b => !isBuiltinGroupBot(b));
  return (primary || memberBots[0])?.id || null;
}

export const attachmentLimit = 8, attachmentMaxBytes = 100 * 1024 * 1024, attachmentStreamThreshold = 5 * 1024 * 1024;

export const attachmentDrafts = (roomId = ui.roomId) => ui.draftAttachments[composerKey(roomId)] || [];

const attachmentBusy = (roomId = ui.roomId) => attachmentDrafts(roomId).some(item => item.status !== 'ready');

export const sendBusy = (roomId = ui.roomId) => !ui.protocolReady || ui.sendingRooms.has(composerKey(roomId)) || attachmentBusy(roomId);
