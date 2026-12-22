import { api, closeFloatingMenus, render, selectRoom, toast } from '../commands.js';
import { setComposerEditorValue } from '../composer.js';
import { $, esc, icon } from '../dom.js';
import { activeRoomPendingRequests, collectRoomPendingActions } from '../execution-prompts.js';
import { nameOf } from '../identity.js';
import { resizeComposer } from '../input-size.js';
import {
  activeNodeId, botById, composerKey, isArchivedRoom, isSummonHubRoom,
  mergedRoomMessages, newClientId, protocolVersion, roomById, roomPath, state, ui,
} from '../state.js';
import { currentRoomTasks, currentRoomWorkState } from '../work-state.js';
import { buildCanvasSdkScript } from './sdk.js';
import {
  installCanvasSplitResizer, isCanvasChatCollapsed, readSplitChatWidth,
  renderCanvasChatFab, setCanvasChatCollapsed, syncAutoCollapseLeftSidebar,
} from './split-pane.js';
import { DEFAULT_WORKBENCH_HTML } from './workbench-template.js';

export { installCanvasSplitResizer, isCanvasChatCollapsed, syncAutoCollapseLeftSidebar } from './split-pane.js';

export function isRoomChatVisible(roomId, nodeId = activeNodeId()) {
  if (!isRoomCanvasActive(roomId, nodeId)) return true;
  if (ui.detailOpen) return false;
  return !isCanvasChatCollapsed(roomId, nodeId);
}

const HOME_PREF_PREFIX = 'summon:canvas-home:v1:';
const BOOT_SENTINEL_PREFIX = 'summon:canvas-boot:v1:';
const SAFE_DATA_NAME_RE = /^[A-Za-z0-9._-]{1,120}$/;
const READY_TIMEOUT_MS = 8000;
const PROBE_THROTTLE_MS = 5000;

let mountGeneration = 0;
let focusProbeInstalled = false;
let windowBridgeInstalled = false;

// In-memory canvas directory cache & live iframe registry per node+room
const catalogCache = new Map(); // cacheKey -> { checkedAt, loading, files: [{name,path,mtime,size}], history: [{name,path,mtime}], error }
const activeMounts = new Map(); // cacheKey -> { gen, nodeGen, iframe, port, port2, portTransferred, pendingHtml, mountId, file, timer, controller, roomId, nodeId, loading, ready, failed }
const viewModeByRoom = new Map(); // cacheKey -> { mode: 'chat'|'canvas', file: string, crashNotice?: string, updateAvailable?: {file,mtime,size} }
const dataRevisions = new Map(); // `${cacheKey}::${name}` -> number|null
const roomFilesCache = new Map(); // cacheKey -> { items: [], fetchedAt: number }
const pendingCanvasSendByRoom = new Map(); // cacheKey -> { id, roomId, nodeId, text, targetBotId, targetName, quiet, resolve, reject }
const probeTimers = new Map(); // cacheKey -> timeoutId

function cacheKeyOf(roomId, nodeId = activeNodeId()) {
  return `${nodeId || 'local'}::${roomId || ''}`;
}

export function roomWorkspaceIdOf(room) {
  if (!room) return '';
  return room.room_workspace?.id || `ws-room-${room.id}`;
}

function isDirectoryEntry(entry) {
  if (!entry) return false;
  return entry.kind ? entry.kind === 'directory' : entry.type === 'directory';
}

function fileStem(name) {
  return String(name || 'index.html').replace(/\.html?$/i, '');
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function historyForFile(catalog, file = 'index.html') {
  const re = new RegExp(`^${escapeRegExp(fileStem(file))}\\.\\d{4}-\\d{2}-\\d{2}T`, 'i');
  return (catalog?.history || []).filter(item => re.test(String(item?.name || '')));
}

function resolveDefaultCanvasFile(catalog, preferredFile = null) {
  const files = catalog?.files || [];
  if (files.length) {
    if (preferredFile && files.some(f => f.name === preferredFile)) return preferredFile;
    if (files.some(f => f.name === 'index.html')) return 'index.html';
    return files[0].name;
  }
  return preferredFile || 'index.html';
}

function readHomePref(roomId, nodeId = activeNodeId()) {
  try {
    const raw = localStorage.getItem(`${HOME_PREF_PREFIX}${cacheKeyOf(roomId, nodeId)}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

function writeHomePref(roomId, value, nodeId = activeNodeId()) {
  try {
    const key = `${HOME_PREF_PREFIX}${cacheKeyOf(roomId, nodeId)}`;
    if (!value) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function readBootSentinel(roomId, nodeId = activeNodeId()) {
  try {
    const raw = localStorage.getItem(`${BOOT_SENTINEL_PREFIX}${cacheKeyOf(roomId, nodeId)}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeBootSentinel(roomId, value, nodeId = activeNodeId()) {
  try {
    const key = `${BOOT_SENTINEL_PREFIX}${cacheKeyOf(roomId, nodeId)}`;
    if (!value) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function collectThemeSnapshot() {
  const dark = document.documentElement.classList.contains('dark');
  const style = getComputedStyle(document.documentElement);
  const pick = name => style.getPropertyValue(name).trim();
  const vars = {};
  for (const name of ['--bg', '--surface', '--ink', '--ink-2', '--muted', '--faint', '--line', '--accent', '--hover']) {
    const val = pick(name);
    if (val) vars[name] = val;
  }
  return { dark, vars };
}

function injectCanvasCspAndSdk(rawHtml, mountId, theme) {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src blob:; font-src data: blob:; connect-src 'none'; form-action 'none';">`;
  const sdkTag = buildCanvasSdkScript(mountId, theme);
  const html = String(rawHtml || '');
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n${cspMeta}\n${sdkTag}\n`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${sdkTag}</head><body>${html}</body></html>`;
}

function resolveAllowedWorkspace(room, wsHandle) {
  const roomWsId = roomWorkspaceIdOf(room);
  if (!wsHandle || wsHandle === 'room' || wsHandle === roomWsId) return roomWsId;
  const attached = (room.attached_workspaces || []).find(w => w && (w.id === wsHandle || w.name === wsHandle));
  if (attached) return attached.id;
  throw new Error(`工作区 ${wsHandle} 不属于当前群聊`);
}

export function resolveCanvasDesignLeadId(room) {
  if (!room) return null;
  const members = (room.members || []).filter(id => id !== 'user');
  if (room.lead_bot_id && members.includes(room.lead_bot_id)) return room.lead_bot_id;
  const bots = members.map(botById).filter(Boolean);
  const lead = bots.find(b => b.role_id === 'group-lead') || bots.find(b => b.role_id === 'eggbot');
  if (lead) return lead.id;
  if (members.length === 1) return members[0];
  return null;
}

async function listAllWorkspaceDir(workspaceId, directory = '.', nodeId = activeNodeId(), maxPages = 200) {
  const cleanDir = String(directory || '').replace(/^\/+|\/+$/g, '') || '.';
  const items = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const qs = `?directory=${encodeURIComponent(cleanDir)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}${qs}`, 'GET', undefined, { nodeId });
    const batch = Array.isArray(res?.items) ? res.items : (Array.isArray(res?.entries) ? res.entries : []);
    items.push(...batch);
    if (!res?.next_cursor || !batch.length) {
      return { directory: cleanDir, items, next_cursor: res?.next_cursor || null };
    }
    cursor = res.next_cursor;
  }
  return { directory: cleanDir, items, next_cursor: cursor };
}

async function fetchWorkspaceRaw(workspaceId, relPath, nodeId = activeNodeId(), { preview = false, signal = null } = {}) {
  const apiRel = `/api/workspaces/${encodeURIComponent(workspaceId)}/file?path=${encodeURIComponent(relPath)}${preview ? '&preview=1' : ''}`;
  const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-Summon-Protocol': String(protocolVersion) },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`读取文件失败（${res.status}）`), { status: res.status });
  }
  const mimeType = res.headers.get('content-type') || 'application/octet-stream';
  const revRaw = res.headers.get('x-summon-revision');
  const revision = revRaw && Number.isFinite(Number(revRaw)) ? Number(revRaw) : null;
  const bytes = await res.arrayBuffer();
  return { bytes, mimeType, size: bytes.byteLength, revision };
}

async function ensureRoomFilesLoaded(room, nodeId = activeNodeId()) {
  const key = cacheKeyOf(room.id, nodeId);
  const cached = roomFilesCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < 30000) return cached.items;
  try {
    const res = await api(`/api/files?room=${encodeURIComponent(room.id)}`, 'GET', undefined, { nodeId });
    const items = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
    roomFilesCache.set(key, { items, fetchedAt: Date.now() });
    return items;
  } catch {
    return cached?.items || [];
  }
}

async function fetchRoomFileOrAttachmentRaw(room, params, nodeId = activeNodeId()) {
  const kind = params.kind || (params.ws === 'file' ? 'file' : (params.ws === 'attachment' ? 'attachment' : null));
  const id = String(params.id || params.path || '').trim();
  if (!id) throw new Error('缺少文件或附件 ID');
  const roomMessages = ui.messagesRoomId === room.id ? ui.messages : (ui.messageCache.get(room.id)?.messages || []);
  const findMessageAttachment = () => {
    for (let i = roomMessages.length - 1; i >= 0; i--) {
      const att = (roomMessages[i]?.attachments || []).find(a => a?.id === id || a?.ref?.id === id);
      if (att) return att;
    }
    return null;
  };
  const matchedAtt = findMessageAttachment();
  const isBackedByRoomFile = kind === 'file' || Boolean(matchedAtt?.url?.startsWith('/api/files/'));

  if (isBackedByRoomFile) {
    const knownRoomFiles = [
      ...(roomFilesCache.get(cacheKeyOf(room.id, nodeId))?.items || []),
      ...(ui.roomId === room.id && Array.isArray(ui.roomFiles) ? ui.roomFiles : []),
      ...(state.files || []).filter(f => f?.space?.kind === 'room' && f.space.id === room.id),
    ];
    const inRoomList = knownRoomFiles.some(f => f?.id === id);
    const inRoomMessages = Boolean(matchedAtt) || roomMessages.some(m =>
      (m?.references || []).some(r => r?.kind === 'file' && r?.id === id)
    );
    if (!inRoomList && !inRoomMessages) {
      const list = await ensureRoomFilesLoaded(room, nodeId);
      if (!list.some(f => f?.id === id)) throw new Error('该群文件不属于当前群聊');
    }
    const revVal = params.revision ?? matchedAtt?.revision ?? null;
    const rev = revVal != null && revVal !== '' ? `&revision=${encodeURIComponent(revVal)}` : '';
    const apiRel = `/api/files/${encodeURIComponent(id)}/download?preview=1${rev}`;
    const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
    const res = await fetch(url, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    if (!res.ok) throw Object.assign(new Error(`读取群文件失败（${res.status}）`), { status: res.status });
    const headerMime = res.headers.get('content-type') || 'application/octet-stream';
    const mimeType = headerMime === 'application/octet-stream' && matchedAtt?.mimeType ? matchedAtt.mimeType : headerMime;
    const bytes = await res.arrayBuffer();
    return { id, kind: 'file', mimeType, size: bytes.byteLength, bytes };
  }
  if (kind === 'attachment') {
    if (!matchedAtt) throw new Error('该附件不在当前群消息记录中');
    const isImageAtt = Boolean(matchedAtt.previewUrl) || String(matchedAtt.mimeType || '').toLowerCase().startsWith('image/');
    const apiRel = isImageAtt
      ? `/api/attachments/${encodeURIComponent(id)}/preview`
      : `/api/attachments/${encodeURIComponent(id)}`;
    const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
    let res = await fetch(url, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    if (!res.ok && isImageAtt) {
      const fallbackUrl = window.SummonHub?.apiPath?.(`/api/attachments/${encodeURIComponent(id)}`, nodeId) || `/api/attachments/${encodeURIComponent(id)}`;
      res = await fetch(fallbackUrl, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    }
    if (!res.ok) throw Object.assign(new Error(`读取附件失败（${res.status}）`), { status: res.status });
    const headerMime = res.headers.get('content-type') || 'application/octet-stream';
    const mimeType = headerMime === 'application/octet-stream' && matchedAtt.mimeType ? matchedAtt.mimeType : headerMime;
    const bytes = await res.arrayBuffer();
    return { id, kind: 'attachment', mimeType, size: bytes.byteLength, bytes };
  }
  throw new Error('不支持的文件来源类型');
}

export function getRoomCanvasCatalog(roomId, nodeId = activeNodeId()) {
  return catalogCache.get(cacheKeyOf(roomId, nodeId)) || { checkedAt: 0, loading: false, files: [], history: [], error: '' };
}

export function getRoomCanvasViewState(roomId, nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  let current = viewModeByRoom.get(key);
  if (!current) {
    const pref = readHomePref(roomId, nodeId);
    const sentinel = readBootSentinel(roomId, nodeId);
    const catalog = catalogCache.get(key);
    if (pref?.mode === 'canvas') {
      const targetFile = resolveDefaultCanvasFile(catalog, pref.file || 'index.html');
      if (sentinel && sentinel.state === 'mounting' && sentinel.file === targetFile) {
        writeBootSentinel(roomId, null, nodeId);
        current = { mode: 'chat', file: targetFile, crashNotice: `上次加载画布「${targetFile}」时异常中断，已自动安全打开群聊。` };
      } else {
        current = { mode: 'canvas', file: targetFile };
      }
    } else {
      current = { mode: 'chat', file: resolveDefaultCanvasFile(catalog, 'index.html') };
    }
    viewModeByRoom.set(key, current);
  }
  return current;
}

export function isRoomCanvasActive(roomId, nodeId = activeNodeId()) {
  const room = roomById(roomId);
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) return false;
  return getRoomCanvasViewState(roomId, nodeId).mode === 'canvas';
}

function transferMountPort(mount) {
  if (!mount || mount.portTransferred || mount.failed || !mount.iframe?.contentWindow || !mount.port2) return;
  const key = cacheKeyOf(mount.roomId, mount.nodeId);
  if (activeMounts.get(key) !== mount) return;
  mount.portTransferred = true;
  try {
    mount.iframe.contentWindow.postMessage(
      { summonCanvasInit: mount.mountId, theme: collectThemeSnapshot() },
      '*',
      [mount.port2],
    );
    mount.port2 = null;
  } catch (err) {
    mount.failed = true;
    const liveRoom = roomById(mount.roomId);
    if (liveRoom) handleCanvasFailure(liveRoom, mount.nodeId, mount.file, err?.message || '通道初始化失败', mount.gen);
  }
}

function installCanvasWindowMessageBridgeOnce() {
  if (windowBridgeInstalled || typeof window === 'undefined') return;
  windowBridgeInstalled = true;
  window.addEventListener('message', event => {
    const data = event?.data;
    if (!data || typeof data !== 'object') return;
    if (!data.summonCanvasFrameReady && !data.summonCanvasSdkBooted) return;
    for (const mount of activeMounts.values()) {
      if (!mount.iframe || mount.iframe.contentWindow !== event.source) continue;
      if (data.summonCanvasFrameReady === true && typeof mount.pendingHtml === 'string') {
        const html = mount.pendingHtml;
        mount.pendingHtml = null;
        try {
          mount.iframe.contentWindow.postMessage({ summonCanvasHtml: html }, '*');
        } catch (err) {
          mount.failed = true;
          const liveRoom = roomById(mount.roomId);
          if (liveRoom) handleCanvasFailure(liveRoom, mount.nodeId, mount.file, err?.message || '画布写入失败', mount.gen);
        }
        return;
      }
      if (data.summonCanvasSdkBooted === mount.mountId) {
        transferMountPort(mount);
        return;
      }
    }
  });
}

function installFocusProbeOnce() {
  if (focusProbeInstalled || typeof document === 'undefined') return;
  focusProbeInstalled = true;
  const checkActiveRoom = () => {
    if (document.hidden || ui.view !== 'chat' || !ui.roomId) return;
    const room = roomById(ui.roomId);
    if (room && !isSummonHubRoom(room) && !isArchivedRoom(room)) {
      void probeRoomCanvas(room, { force: false });
    }
  };
  document.addEventListener('visibilitychange', checkActiveRoom);
  window.addEventListener('focus', checkActiveRoom);
}

export async function probeRoomCanvas(room, { force = false, nodeId = activeNodeId() } = {}) {
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room) || !ui.protocolReady) return null;
  installFocusProbeOnce();
  const key = cacheKeyOf(room.id, nodeId);
  const existing = catalogCache.get(key);
  if (!force && existing && (existing.loading || Date.now() - existing.checkedAt < PROBE_THROTTLE_MS)) return existing;
  const entry = existing || { checkedAt: 0, loading: false, files: [], history: [], error: '' };
  entry.loading = true;
  catalogCache.set(key, entry);
  const roomWsId = roomWorkspaceIdOf(room);
  const prevFiles = new Map((entry.files || []).map(f => [f.name, `${f.mtime}:${f.size}`]));
  try {
    const listing = await listAllWorkspaceDir(roomWsId, 'canvas', nodeId);
    const htmlFiles = (listing.items || [])
      .filter(it => it && !isDirectoryEntry(it) && /\.html?$/i.test(it.name || it.path || ''))
      .map(it => ({
        name: it.name || String(it.path || '').split('/').pop(),
        path: it.path || `canvas/${it.name}`,
        mtime: Number(it.mtime_ms ?? it.mtime ?? 0),
        size: Number(it.size ?? 0),
      }))
      .sort((a, b) => (a.name === 'index.html' ? -1 : b.name === 'index.html' ? 1 : a.name.localeCompare(b.name)));
    let history = [];
    try {
      const histListing = await listAllWorkspaceDir(roomWsId, 'canvas/.history', nodeId);
      history = (histListing.items || [])
        .filter(it => it && !isDirectoryEntry(it) && /\.html?$/i.test(it.name || it.path || ''))
        .map(it => ({
          name: it.name || String(it.path || '').split('/').pop(),
          path: it.path || `canvas/.history/${it.name}`,
          mtime: Number(it.mtime_ms ?? it.mtime ?? 0),
        }))
        .sort((a, b) => b.name.localeCompare(a.name));
    } catch {}
    entry.files = htmlFiles;
    entry.history = history;
    entry.error = '';
    entry.checkedAt = Date.now();
    entry.loading = false;

    const viewState = getRoomCanvasViewState(room.id, nodeId);
    if (htmlFiles.length && !htmlFiles.some(f => f.name === viewState.file)) {
      viewState.file = resolveDefaultCanvasFile(entry, viewState.file);
    }

    // Only check whether the CURRENTLY mounted file changed on disk; show non-destructive update banner.
    const mount = activeMounts.get(key);
    if (mount && !mount.loading && mount.ready) {
      const updated = htmlFiles.find(f => f.name === mount.file);
      const prevSig = prevFiles.get(mount.file);
      const nextSig = updated ? `${updated.mtime}:${updated.size}` : null;
      if (updated && prevSig && nextSig && prevSig !== nextSig) {
        viewState.updateAvailable = { file: mount.file, mtime: updated.mtime, size: updated.size };
      }
    }
    if (ui.roomId === room.id && activeNodeId() === nodeId) render();
    return entry;
  } catch (error) {
    entry.files = [];
    entry.history = [];
    entry.error = error?.status === 404 ? '' : (error?.message || '');
    entry.checkedAt = Date.now();
    entry.loading = false;
    if (ui.roomId === room.id && activeNodeId() === nodeId) render();
    return entry;
  }
}

function clearPendingCanvasSend(key, reason = '已取消发送') {
  const pending = pendingCanvasSendByRoom.get(key);
  if (!pending) return;
  pendingCanvasSendByRoom.delete(key);
  try { pending.reject(new Error(reason)); } catch {}
}

export function disposeRoomCanvas(roomId, nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  clearPendingCanvasSend(key, '画布已关闭');
  const mount = activeMounts.get(key);
  if (mount) {
    clearTimeout(mount.timer);
    try { mount.controller?.abort?.(); } catch {}
    try { mount.port?.close?.(); } catch {}
    try { mount.port2?.close?.(); } catch {}
    try { mount.iframe?.remove?.(); } catch {}
    activeMounts.delete(key);
  }
  writeBootSentinel(roomId, null, nodeId);
}

export function disposeAllCanvasesExcept(keepRoomId = null, keepNodeId = activeNodeId()) {
  const keepKey = keepRoomId ? cacheKeyOf(keepRoomId, keepNodeId) : null;
  for (const [key, mount] of [...activeMounts.entries()]) {
    if (key !== keepKey) disposeRoomCanvas(mount.roomId, mount.nodeId);
  }
  for (const [key] of [...pendingCanvasSendByRoom.entries()]) {
    if (key !== keepKey) clearPendingCanvasSend(key, '已切换会话');
  }
}

function buildRoomSnapshotForCanvas(room, loadedRoomFiles = null) {
  const members = (room.members || []).filter(id => id !== 'user').map(id => {
    const bot = botById(id);
    return { id, name: bot?.name || nameOf(id), role_id: bot?.role_id || null, duty: bot?.public_duty || '' };
  });
  const tasks = currentRoomTasks(room);
  const workState = currentRoomWorkState(room);
  const pending = collectRoomPendingActions(room).map(it => ({
    type: it.type,
    title: it.message?.prompt?.title || it.message?.title || (it.type === 'reply' ? `${it.message?.senderName || '伙伴'} 等你回复` : (it.task?.title || '待处理')),
    text: it.message?.content || it.message?.preview || it.task?.waiting_reason || '',
    messageId: it.message?.id || null,
    taskId: it.task?.id || null,
  }));
  const roomRemoteMessages = ui.messagesRoomId === room.id
    ? (ui.messages || [])
    : (ui.messageCache.get(room.id)?.messages || []);
  const recentMessages = mergedRoomMessages(room.id, roomRemoteMessages)
    .filter(m => !m.internalOnly && !m.promptResponse)
    .slice(-40)
    .map(m => ({
      id: m.id,
      sequence: m.sequence,
      senderId: m.senderId,
      senderName: m.senderName || nameOf(m.senderId),
      content: m.content || '',
      createdAt: m.createdAt,
      presentation: m.presentation || null,
      supersedes: m.supersedes || null,
      correctionNote: m.correctionNote || null,
      quiet: Boolean(m.quiet),
      attachments: (m.attachments || []).map(a => ({
        id: a.id,
        kind: a.url?.startsWith('/api/files/') ? 'file' : 'attachment',
        revision: a.revision ?? null,
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
      })),
    }));
  const roomFiles = Array.isArray(loadedRoomFiles)
    ? loadedRoomFiles
    : (ui.roomId === room.id && Array.isArray(ui.roomFiles) && ui.roomFiles.length
      ? ui.roomFiles
      : (state.files || []).filter(f => f?.space?.kind === 'room' && f.space.id === room.id));
  return {
    room: {
      id: room.id,
      name: room.name,
      room_workspace: room.room_workspace || { id: roomWorkspaceIdOf(room) },
      attached_workspaces: room.attached_workspaces || [],
      pins: room.pins || [],
    },
    members,
    tasks,
    workState,
    openPrompts: pending,
    pendingRequests: ui.roomId === room.id ? activeRoomPendingRequests().length : 0,
    recentMessages,
    files: roomFiles,
    workspaces: [
      { id: roomWorkspaceIdOf(room), role: 'room', name: room.room_workspace?.name || '群默认工作区' },
      ...(room.attached_workspaces || []).map(w => ({ id: w.id, role: 'attached', name: w.name || w.id })),
    ],
    theme: collectThemeSnapshot(),
  };
}

async function handleCanvasRpc(roomId, nodeId, mount, method, params = {}) {
  const key = cacheKeyOf(roomId, nodeId);
  if (activeMounts.get(key) !== mount || ui.nodeGeneration !== mount.nodeGen || activeNodeId() !== nodeId) {
    throw new Error('画布实例已过期');
  }
  const room = roomById(roomId);
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) {
    throw new Error('当前群聊不可操作画布');
  }
  const roomWsId = roomWorkspaceIdOf(room);

  if (method === 'getRoomState') {
    const files = await ensureRoomFilesLoaded(room, nodeId);
    return { result: buildRoomSnapshotForCanvas(room, files) };
  }
  if (method === 'listFiles') {
    const wsId = resolveAllowedWorkspace(room, params.ws || 'room');
    const dir = String(params.dir || '').replace(/^\/+|\/+$/g, '') || '.';
    if (params.all === true) {
      const data = await listAllWorkspaceDir(wsId, dir, nodeId);
      return { result: data };
    }
    const qs = `?directory=${encodeURIComponent(dir)}${params.cursor ? `&cursor=${encodeURIComponent(params.cursor)}` : ''}`;
    const data = await api(`/api/workspaces/${encodeURIComponent(wsId)}${qs}`, 'GET', undefined, { nodeId });
    return { result: data };
  }
  if (method === 'readFile') {
    if (params.kind === 'file' || params.kind === 'attachment' || params.ws === 'file' || params.ws === 'attachment') {
      const loaded = await fetchRoomFileOrAttachmentRaw(room, params, nodeId);
      return { result: loaded, transfer: [loaded.bytes] };
    }
    const wsId = resolveAllowedWorkspace(room, params.ws || 'room');
    const relPath = String(params.path || '').trim();
    if (!relPath) throw new Error('缺少文件路径');
    const { bytes, mimeType, size, revision } = await fetchWorkspaceRaw(wsId, relPath, nodeId, { preview: true });
    return { result: { path: relPath, mimeType, size, revision, bytes }, transfer: [bytes] };
  }
  if (method === 'readData') {
    const name = String(params.name || '').trim();
    if (!SAFE_DATA_NAME_RE.test(name)) throw new Error('无效的数据文件名');
    const dataKey = `${key}::${name}`;
    try {
      const { bytes, revision } = await fetchWorkspaceRaw(roomWsId, `canvas/data/${name}`, nodeId);
      const text = new TextDecoder().decode(bytes);
      const parsed = /\.json$/i.test(name) ? JSON.parse(text) : text;
      dataRevisions.set(dataKey, revision);
      return { result: parsed };
    } catch (err) {
      if (err?.status === 404) {
        dataRevisions.delete(dataKey);
        return { result: null };
      }
      throw err;
    }
  }
  if (method === 'writeData') {
    const name = String(params.name || '').trim();
    if (!SAFE_DATA_NAME_RE.test(name)) throw new Error('无效的数据文件名（禁止路径分隔符）');
    const dataKey = `${key}::${name}`;
    const content = typeof params.data === 'string' ? params.data : JSON.stringify(params.data ?? {}, null, 2);
    const expectedRev = params.revision !== undefined ? params.revision : dataRevisions.get(dataKey);
    const saved = await api('/api/files', 'POST', {
      space: { kind: 'workspace', id: roomWsId },
      path: `canvas/data/${name}`,
      content_or_source: content,
      ...(expectedRev != null ? { revision: expectedRev } : {}),
    }, { nodeId, clientId: newClientId() });
    if (saved?.revision != null) dataRevisions.set(dataKey, saved.revision);
    return { result: { ok: true, path: `canvas/data/${name}`, revision: saved?.revision ?? null, saved } };
  }
  if (method === 'sendToBot') {
    if (document.hidden || ui.roomId !== room.id || activeNodeId() !== nodeId || !isRoomCanvasActive(room.id, nodeId)) {
      throw new Error('当前画布未处于前台可见状态，已拒绝发送消息');
    }
    if (params.userActivated === false) {
      throw new Error('仅允许由你的明确点击触发向伙伴发消息，已拦截页面自动发送');
    }
    const text = String(params.text || '').trim();
    if (!text) throw new Error('消息内容不能为空');
    const tasks = currentRoomTasks(room).filter(t => ['active', 'waiting'].includes(t.status));
    let targetBotId = null;
    if (params.targetBot && params.targetBot !== 'auto') {
      if (!(room.members || []).includes(params.targetBot) || params.targetBot === 'user') {
        throw new Error('指定的目标伙伴不在当前群聊中');
      }
      targetBotId = params.targetBot;
    } else if (tasks.length === 1 && tasks[0].owner_bot_id && (room.members || []).includes(tasks[0].owner_bot_id)) {
      targetBotId = tasks[0].owner_bot_id;
    } else {
      targetBotId = resolveCanvasDesignLeadId(room);
    }
    if (!targetBotId) {
      throw new Error('当前群未找到可定向的负责伙伴，请改用底部输入框手动 @ 指定伙伴');
    }
    const targetName = nameOf(targetBotId);
    // Require a lightweight host-side confirmation click (or prefill into composer) so canvas scripts never silently speak as the user.
    clearPendingCanvasSend(key, '已被新的发送请求替换');
    return await new Promise((resolve, reject) => {
      pendingCanvasSendByRoom.set(key, {
        id: newClientId(),
        roomId: room.id,
        nodeId,
        text,
        targetBotId,
        targetName,
        quiet: Boolean(params.quiet),
        resolve: payload => resolve({ result: payload }),
        reject,
      });
      render();
    });
  }
  throw new Error(`不支持的画布方法：${method}`);
}

function handleCanvasFailure(room, nodeId, file, reason, gen = null) {
  const key = cacheKeyOf(room.id, nodeId);
  const currentMount = activeMounts.get(key);
  if (gen != null && currentMount && currentMount.gen !== gen) return;
  disposeRoomCanvas(room.id, nodeId);
  viewModeByRoom.set(key, {
    mode: 'chat',
    file,
    crashNotice: `画布「${file}」运行异常（${reason}），已自动退回群聊；底层任务仍在继续。`,
  });
  if (ui.roomId === room.id && activeNodeId() === nodeId) render();
}

export async function mountRoomCanvas(stageEl, room, { file = 'index.html', nodeId = activeNodeId() } = {}) {
  if (!stageEl || !room || isSummonHubRoom(room) || isArchivedRoom(room)) return;
  installCanvasWindowMessageBridgeOnce();
  const key = cacheKeyOf(room.id, nodeId);
  const existing = activeMounts.get(key);
  if (existing && existing.file === file && !existing.failed && (existing.loading || (existing.iframe && stageEl.contains(existing.iframe)))) {
    return;
  }
  disposeRoomCanvas(room.id, nodeId);

  const gen = ++mountGeneration;
  const mountId = newClientId();
  const controller = new AbortController();
  const nodeGen = ui.nodeGeneration;
  const mount = {
    gen, nodeGen, iframe: null, port: null, port2: null, portTransferred: false, pendingHtml: null,
    mountId, file, roomId: room.id, nodeId, loading: true, ready: false, failed: false, timer: null, controller,
  };
  activeMounts.set(key, mount);
  stageEl.innerHTML = `<div class="room-canvas-loading"><span class="loading-ring"></span><span>正在安全装载画布 ${esc(file)}…</span></div>`;
  writeBootSentinel(room.id, { file, state: 'mounting', at: Date.now() }, nodeId);

  mount.timer = setTimeout(() => {
    if (!mount.ready && activeMounts.get(key) === mount) {
      mount.failed = true;
      handleCanvasFailure(room, nodeId, file, '启动超时（8 秒未就绪）', gen);
    }
  }, READY_TIMEOUT_MS);

  const roomWsId = roomWorkspaceIdOf(room);
  let rawHtml;
  try {
    const res = await fetchWorkspaceRaw(roomWsId, `canvas/${file}`, nodeId, { signal: controller.signal });
    rawHtml = new TextDecoder().decode(res.bytes);
  } catch (error) {
    if (controller.signal.aborted || activeMounts.get(key) !== mount || mount.gen !== gen) return;
    mount.failed = true;
    handleCanvasFailure(room, nodeId, file, error?.message || '文件无法读取', gen);
    return;
  }

  // Room, node, or mode may have changed while fetching
  if (
    activeMounts.get(key) !== mount
    || mount.gen !== gen
    || ui.nodeGeneration !== nodeGen
    || ui.roomId !== room.id
    || activeNodeId() !== nodeId
    || !isRoomCanvasActive(room.id, nodeId)
  ) {
    if (activeMounts.get(key) === mount) disposeRoomCanvas(room.id, nodeId);
    return;
  }

  if (!String(rawHtml || '').trim()) {
    mount.failed = true;
    handleCanvasFailure(room, nodeId, file, '画布文件为空白内容', gen);
    return;
  }

  const channel = new MessageChannel();
  const port = channel.port1;
  const iframe = document.createElement('iframe');
  iframe.className = 'room-canvas-frame';
  iframe.title = `${room.name || '群聊'} · ${file}`;
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');

  const injectedHtml = injectCanvasCspAndSdk(rawHtml, mountId, collectThemeSnapshot());
  mount.iframe = iframe;
  mount.port = port;
  mount.port2 = channel.port2;
  mount.loading = false;

  port.onmessage = async event => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    if (activeMounts.get(key) !== mount || ui.nodeGeneration !== mount.nodeGen || activeNodeId() !== nodeId) return;
    if (msg.kind === 'ready' && msg.mountId === mountId) {
      mount.ready = true;
      clearTimeout(mount.timer);
      writeBootSentinel(room.id, { file, state: 'ready', at: Date.now() }, nodeId);
      const loadingEl = $('.room-canvas-loading', stageEl);
      if (loadingEl) loadingEl.remove();
      return;
    }
    if (msg.kind === 'runtime_error' && msg.mountId === mountId) {
      mount.failed = true;
      handleCanvasFailure(room, nodeId, file, msg.message || '脚本异常', gen);
      return;
    }
    if (msg.kind === 'rpc' && msg.id) {
      try {
        const { result, transfer } = await handleCanvasRpc(room.id, nodeId, mount, msg.method, msg.params);
        if (activeMounts.get(key) === mount && ui.nodeGeneration === mount.nodeGen) {
          port.postMessage({ kind: 'rpc_result', id: msg.id, ok: true, result }, transfer || []);
        }
      } catch (err) {
        if (activeMounts.get(key) === mount && ui.nodeGeneration === mount.nodeGen) {
          port.postMessage({ kind: 'rpc_result', id: msg.id, ok: false, error: err?.message || '操作失败' });
        }
      }
    }
  };

  if (window.__SUMMON_LITE_RELEASE__) {
    // Lite shell enforces script-src 'nonce-...'; load via same-origin sandbox bootstrap route with independent CSP.
    mount.pendingHtml = injectedHtml;
    iframe.src = '/__canvas_frame';
  } else {
    iframe.srcdoc = injectedHtml;
    iframe.addEventListener('load', () => transferMountPort(mount), { once: true });
  }

  stageEl.append(iframe);
}

export function patchRoomCanvasStage(refs, room) {
  if (!refs?.canvasStage || !refs?.messages || !room) return;
  const nodeId = activeNodeId();
  if (isSummonHubRoom(room) || isArchivedRoom(room)) {
    disposeRoomCanvas(room.id, nodeId);
    syncAutoCollapseLeftSidebar(false);
    refs.layout?.classList.remove('has-canvas-split');
    refs.conversation?.classList.remove('is-canvas-split', 'is-canvas-chat-collapsed');
    refs.canvasStage.hidden = true;
    if (refs.canvasResizer) refs.canvasResizer.hidden = true;
    if (refs.chatPaneHead) refs.chatPaneHead.hidden = true;
    refs.messages.hidden = false;
    if (refs.canvasNotice && refs._canvasNoticeSig !== '') {
      refs._canvasNoticeSig = '';
      refs.canvasNotice.innerHTML = '';
    }
    if (refs.canvasChatFab && refs._canvasChatFabSig !== '') {
      refs._canvasChatFabSig = '';
      refs.canvasChatFab.innerHTML = '';
    }
    return;
  }
  const key = cacheKeyOf(room.id, nodeId);
  const catalog = getRoomCanvasCatalog(room.id, nodeId);
  if ((!catalog.checkedAt || refs._probedCanvasKey !== key) && !catalog.loading) {
    refs._probedCanvasKey = key;
    void probeRoomCanvas(room, { force: false, nodeId });
  }
  const viewState = getRoomCanvasViewState(room.id, nodeId);
  const activeFile = resolveDefaultCanvasFile(catalog, viewState.file);
  if (catalog.files.length && viewState.file !== activeFile) {
    viewState.file = activeFile;
  }
  const showCanvas = viewState.mode === 'canvas';
  const chatCollapsed = showCanvas && isCanvasChatCollapsed(room.id, nodeId);
  const detailCoversChat = showCanvas && Boolean(ui.detailOpen);
  const showRightChatPane = showCanvas && !chatCollapsed && !detailCoversChat;

  syncAutoCollapseLeftSidebar(showRightChatPane);
  refs.layout?.classList.toggle('has-canvas-split', showCanvas);
  refs.conversation?.classList.toggle('is-canvas-split', showCanvas);
  refs.conversation?.classList.toggle('is-canvas-chat-collapsed', showCanvas && (chatCollapsed || detailCoversChat));
  refs.canvasStage.hidden = !showCanvas;
  if (refs.canvasResizer) refs.canvasResizer.hidden = !showRightChatPane;
  if (refs.chatPaneHead) refs.chatPaneHead.hidden = !showRightChatPane;
  refs.messages.hidden = false;
  if (showCanvas && refs.split && !refs.split.style.getPropertyValue('--canvas-chat-width')) {
    refs.split.style.setProperty('--canvas-chat-width', `${readSplitChatWidth()}px`);
  }

  if (refs.canvasNotice) {
    const pendingSend = showCanvas ? pendingCanvasSendByRoom.get(key) : null;
    const fileHist = historyForFile(catalog, viewState.file || 'index.html');
    const parts = [];
    if (viewState.crashNotice) {
      parts.push(`<div class="canvas-recovery-banner" role="alert">
        <span>${esc(viewState.crashNotice)}</span>
        <div class="canvas-recovery-actions">
          <button type="button" class="secondary-button small-button" data-action="canvas-retry">重试</button>
          ${fileHist.length ? '<button type="button" class="secondary-button small-button" data-action="canvas-rollback">回滚上一版</button>' : ''}
          <button type="button" class="secondary-button small-button" data-action="canvas-design-start">改页面</button>
          <button type="button" class="icon-button" data-action="canvas-dismiss-notice" aria-label="关闭提示">${icon('close', 14)}</button>
        </div>
      </div>`);
    }
    if (showCanvas && viewState.updateAvailable && viewState.updateAvailable.file === viewState.file) {
      parts.push(`<div class="canvas-update-banner" role="status">
        <span>画布「${esc(viewState.file)}」已有新版更新</span>
        <div class="canvas-recovery-actions">
          <button type="button" class="primary-button small-button" data-action="canvas-reload">立即刷新</button>
          <button type="button" class="icon-button" data-action="canvas-dismiss-update" aria-label="忽略更新">${icon('close', 14)}</button>
        </div>
      </div>`);
    }
    if (pendingSend) {
      const compact = pendingSend.text.replace(/\s+/g, ' ');
      const previewHtml = compact.length > 120
        ? `<details class="canvas-send-confirm-details"><summary>${esc(compact.slice(0, 120))}…（展开全文）</summary><pre class="canvas-send-confirm-full">${esc(pendingSend.text)}</pre></details>`
        : `<small>${esc(compact)}</small>`;
      parts.push(`<div class="canvas-send-confirm-banner" role="region" aria-label="确认画布发送指令">
        <div class="canvas-send-confirm-copy">
          <strong>画布请求定向发给 @${esc(pendingSend.targetName)}</strong>
          ${previewHtml}
        </div>
        <div class="canvas-recovery-actions">
          <button type="button" class="primary-button small-button" data-action="canvas-confirm-send">确认发送</button>
          <button type="button" class="secondary-button small-button" data-action="canvas-prefill-send">填到输入框</button>
          <button type="button" class="secondary-button small-button" data-action="canvas-cancel-send">取消</button>
        </div>
      </div>`);
    }
    const noticeHtml = parts.join('');
    if (refs._canvasNoticeSig !== noticeHtml) {
      refs._canvasNoticeSig = noticeHtml;
      refs.canvasNotice.innerHTML = noticeHtml;
    }
  }

  if (refs.canvasChatFab) {
    const fabHtml = showCanvas && chatCollapsed && !detailCoversChat ? renderCanvasChatFab(room) : '';
    if (refs._canvasChatFabSig !== fabHtml) {
      refs._canvasChatFabSig = fabHtml;
      refs.canvasChatFab.innerHTML = fabHtml;
    }
  }

  if (showCanvas) {
    void mountRoomCanvas(refs.canvasStage, room, { file: viewState.file || 'index.html', nodeId });
  }
}

export function notifyRoomCanvasDataChanged(roomId, reason = 'data.changed', nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  const mount = activeMounts.get(key);
  if (mount?.ready && mount.port) {
    try { mount.port.postMessage({ kind: 'event', type: reason, payload: { roomId } }); } catch {}
  }
}

export function notifyRoomCanvasEvent(roomId, type, payload = null) {
  const nodeId = activeNodeId();
  const room = roomById(roomId);
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) return;
  const key = cacheKeyOf(roomId, nodeId);
  if (['file', 'message', 'change', 'state'].includes(type)) {
    roomFilesCache.delete(key);
  }
  if (['message', 'execution', 'file', 'room', 'change', 'state'].includes(type)) {
    clearTimeout(probeTimers.get(key));
    const timer = setTimeout(() => {
      probeTimers.delete(key);
      const liveRoom = roomById(roomId);
      if (liveRoom && !isArchivedRoom(liveRoom)) {
        void probeRoomCanvas(liveRoom, { force: true, nodeId });
      }
    }, type === 'file' ? 250 : 700);
    probeTimers.set(key, timer);
  }
}

export function notifyAllCanvasesThemeChanged() {
  const theme = collectThemeSnapshot();
  for (const mount of activeMounts.values()) {
    if (mount.ready && mount.port) {
      try { mount.port.postMessage({ kind: 'event', type: 'theme.changed', payload: theme }); } catch {}
    }
  }
}

export function renderRoomCanvasHeaderControls(room) {
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) return '';
  const nodeId = activeNodeId();
  const catalog = getRoomCanvasCatalog(room.id, nodeId);
  const viewState = getRoomCanvasViewState(room.id, nodeId);
  const hasCanvas = catalog.files.length > 0;
  const activeCanvas = viewState.mode === 'canvas';
  const targetFile = resolveDefaultCanvasFile(catalog, viewState.file);
  const fileHist = historyForFile(catalog, targetFile);
  const menuOpen = ui.menu === 'canvas-menu';
  const chatCollapsed = isCanvasChatCollapsed(room.id, nodeId);
  const homePref = readHomePref(room.id, nodeId);
  const isCanvasHome = homePref?.mode === 'canvas' && (homePref.file || 'index.html') === targetFile;

  const menuHtml = menuOpen
    ? `<div class="context-menu canvas-header-menu" role="menu">
        ${catalog.files.length > 1 ? catalog.files.map(f =>
          `<button type="button" role="menuitem" data-action="canvas-switch" data-file="${esc(f.name)}" class="${activeCanvas && viewState.file === f.name ? 'is-active' : ''}">
            <span>${esc(f.name.replace(/\.html?$/i, ''))}</span>${activeCanvas && viewState.file === f.name ? icon('check', 14) : ''}
          </button>`
        ).join('') + '<div class="context-menu-sep"></div>' : ''}
        ${activeCanvas ? `<button type="button" role="menuitem" data-action="canvas-chat-toggle">${icon('panel', 15)}<span>${chatCollapsed ? '展开右侧对话栏' : '收起对话栏（全屏看画布）'}</span></button>` : ''}
        <button type="button" role="menuitem" data-action="canvas-design-start">${icon('edit', 15)}<span>${hasCanvas ? '让 AI 改页面' : '让 AI 定制画布'}</span></button>
        <button type="button" role="menuitem" data-action="canvas-apply-workbench">${icon('layers', 15)}<span>套用工作台模板</span></button>
        ${hasCanvas ? `<button type="button" role="menuitem" data-action="canvas-set-home">${icon('pin', 15)}<span>${isCanvasHome ? '恢复群聊为默认首页' : '设此画布为本端首页'}</span></button>` : ''}
        ${activeCanvas ? `<button type="button" role="menuitem" data-action="canvas-reload">${icon('refresh', 15)}<span>重新加载画布</span></button>` : ''}
        ${fileHist.length ? `<button type="button" role="menuitem" data-action="canvas-rollback">${icon('back', 15)}<span>回滚上一版（${fileHist.length}）</span></button>` : ''}
      </div>`
    : '';

  if (hasCanvas || activeCanvas) {
    return `<div class="canvas-mode-group menu-anchor">
      <div class="canvas-mode-switch" role="tablist" aria-label="切换群聊与画布">
        <button type="button" role="tab" aria-selected="${!activeCanvas}" class="canvas-mode-btn ${!activeCanvas ? 'is-active' : ''}" data-action="canvas-mode-chat">群聊</button>
        <button type="button" role="tab" aria-selected="${activeCanvas}" class="canvas-mode-btn ${activeCanvas ? 'is-active' : ''}" data-action="canvas-mode-canvas" data-file="${esc(targetFile)}">画布</button>
      </div>
      <button type="button" class="icon-button canvas-more-btn ${menuOpen ? 'is-active' : ''}" data-action="canvas-menu-toggle" aria-expanded="${menuOpen}" title="画布选项" aria-label="画布选项">${icon('more', 16)}</button>
      ${menuHtml}
    </div>`;
  }

  return `<div class="canvas-mode-group menu-anchor">
    <button type="button" class="canvas-create-pill ${menuOpen ? 'is-active' : ''}" data-action="canvas-menu-toggle" aria-expanded="${menuOpen}" title="画布与工作台">${icon('layers', 14)}<span>画布</span></button>
    ${menuHtml}
  </div>`;
}

function captureNormalDraft(ck) {
  const fromDesign = ui.canvasDesignModeByRoom?.[ck]?.savedDraft;
  const fromPrefill = ui.canvasPrefillByRoom?.[ck]?.savedDraft;
  if (fromDesign) return fromDesign;
  if (fromPrefill) return fromPrefill;
  return {
    text: ui.drafts[ck] || '',
    targets: [...(ui.draftTargets[ck] || [])],
    references: [...(ui.draftReferences[ck] || [])],
    attachments: [...(ui.draftAttachments[ck] || [])],
    reply: ui.draftReplies[ck] || null,
    task: ui.draftTaskByRoom[ck] || null,
  };
}

function applySavedDraft(ck, saved) {
  if (!saved) return;
  ui.drafts[ck] = saved.text || '';
  ui.draftTargets[ck] = Array.isArray(saved.targets) ? saved.targets : [];
  ui.draftReferences[ck] = Array.isArray(saved.references) ? saved.references : [];
  ui.draftAttachments[ck] = Array.isArray(saved.attachments) ? saved.attachments : [];
  if (saved.reply) ui.draftReplies[ck] = saved.reply;
  else delete ui.draftReplies[ck];
  if (saved.task) ui.draftTaskByRoom[ck] = saved.task;
  else delete ui.draftTaskByRoom[ck];
}

function clearTransientComposer(ck) {
  ui.drafts[ck] = '';
  ui.draftTargets[ck] = [];
  ui.draftReferences[ck] = [];
  ui.draftAttachments[ck] = [];
  delete ui.draftReplies[ck];
  delete ui.draftTaskByRoom[ck];
}

export function restoreCanvasDesignDraft(roomId) {
  const ck = composerKey(roomId);
  const design = ui.canvasDesignModeByRoom?.[ck];
  if (!design) return;
  const saved = design.savedDraft;
  delete ui.canvasDesignModeByRoom[ck];
  applySavedDraft(ck, saved);
}

export function restoreCanvasPrefillDraft(roomId) {
  const ck = composerKey(roomId);
  const prefill = ui.canvasPrefillByRoom?.[ck];
  if (!prefill) return;
  const saved = prefill.savedDraft;
  delete ui.canvasPrefillByRoom[ck];
  applySavedDraft(ck, saved);
}

export async function openRoomChatOnly(roomId, nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  disposeRoomCanvas(roomId, nodeId);
  viewModeByRoom.set(key, { mode: 'chat', file: 'index.html' });
  await selectRoom(roomId, nodeId);
}

export const canvasActions = {
  'canvas-menu-toggle'() {
    ui.menu = ui.menu === 'canvas-menu' ? null : 'canvas-menu';
    render();
  },
  'canvas-mode-chat'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    clearPendingCanvasSend(key, '已切回群聊');
    const prev = getRoomCanvasViewState(room.id);
    viewModeByRoom.set(key, { ...prev, mode: 'chat' });
    ui.menu = null;
    render();
  },
  'canvas-mode-canvas'({ element }) {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const file = resolveDefaultCanvasFile(catalog, element?.dataset?.file || prev.file);
    const key = cacheKeyOf(room.id);
    viewModeByRoom.set(key, {
      mode: 'canvas',
      file,
      ...(prev.updateAvailable && prev.updateAvailable.file === file ? { updateAvailable: prev.updateAvailable } : {}),
    });
    ui.menu = null;
    render();
  },
  'canvas-switch'({ element }) {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const file = element?.dataset?.file || 'index.html';
    const key = cacheKeyOf(room.id);
    disposeRoomCanvas(room.id);
    viewModeByRoom.set(key, { mode: 'canvas', file });
    ui.menu = null;
    render();
  },
  'canvas-reload'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const prev = getRoomCanvasViewState(room.id);
    const file = prev.file || 'index.html';
    disposeRoomCanvas(room.id);
    viewModeByRoom.set(cacheKeyOf(room.id), { mode: 'canvas', file });
    ui.menu = null;
    render();
  },
  'canvas-dismiss-update'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const prev = getRoomCanvasViewState(room.id);
    delete prev.updateAvailable;
    render();
  },
  async 'canvas-confirm-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    const pending = pendingCanvasSendByRoom.get(key);
    if (!pending) return;
    pendingCanvasSendByRoom.delete(key);
    render();
    try {
      const payload = {
        text: pending.text,
        mentions: [pending.targetBotId],
        directed: true,
        quiet: pending.quiet,
        clientId: newClientId(),
      };
      const res = await api(roomPath(room.id) + '/messages', 'POST', payload, { nodeId: pending.nodeId, clientId: payload.clientId });
      toast(`已定向发送给 ${pending.targetName}`);
      pending.resolve({ ok: true, messageId: res?.message?.id || null });
    } catch (err) {
      toast(err?.message || '发送失败', true);
      pending.reject(err);
    }
  },
  'canvas-chat-collapse'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    setCanvasChatCollapsed(room.id, true);
    ui.menu = null;
    render();
  },
  'canvas-chat-expand'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    setCanvasChatCollapsed(room.id, false);
    if (ui.detailOpen) ui.detailOpen = false;
    ui.menu = null;
    render();
    requestAnimationFrame(() => {
      const msgEl = $('.messages');
      if (msgEl) msgEl.scrollTop = msgEl.scrollHeight;
      $('#message-input')?.focus();
    });
  },
  'canvas-chat-toggle'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const next = !isCanvasChatCollapsed(room.id);
    setCanvasChatCollapsed(room.id, next);
    if (!next && ui.detailOpen) ui.detailOpen = false;
    ui.menu = null;
    render();
  },
  'canvas-prefill-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const key = cacheKeyOf(room.id);
    const pending = pendingCanvasSendByRoom.get(key);
    if (!pending) return;
    pendingCanvasSendByRoom.delete(key);
    if (isRoomCanvasActive(room.id)) {
      setCanvasChatCollapsed(room.id, false);
      if (ui.detailOpen) ui.detailOpen = false;
    }
    const ck = composerKey(room.id);
    const savedDraft = captureNormalDraft(ck);
    delete ui.canvasDesignModeByRoom[ck];
    clearTransientComposer(ck);
    ui.canvasPrefillByRoom[ck] = {
      targetBotId: pending.targetBotId,
      targetName: pending.targetName,
      directed: true,
      quiet: pending.quiet,
      savedDraft,
    };
    ui.drafts[ck] = pending.text;
    pending.reject(new Error('已填到底部输入框供编辑发送'));
    render();
    const input = $('#message-input');
    if (input) {
      setComposerEditorValue(input, pending.text, room);
      resizeComposer(input);
      input.focus();
    }
  },
  'canvas-prefill-cancel'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    restoreCanvasPrefillDraft(room.id);
    render();
  },
  'canvas-cancel-send'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    clearPendingCanvasSend(cacheKeyOf(room.id), '用户已取消发送');
    render();
  },
  'canvas-retry'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const prev = getRoomCanvasViewState(room.id);
    disposeRoomCanvas(room.id);
    viewModeByRoom.set(cacheKeyOf(room.id), { mode: 'canvas', file: prev.file || 'index.html' });
    render();
  },
  'canvas-dismiss-notice'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    const prev = getRoomCanvasViewState(room.id);
    viewModeByRoom.set(cacheKeyOf(room.id), { mode: prev.mode, file: prev.file });
    render();
  },
  'canvas-set-home'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const targetFile = resolveDefaultCanvasFile(catalog, prev.file);
    const currentHome = readHomePref(room.id);
    const same = currentHome?.mode === 'canvas' && (currentHome.file || 'index.html') === targetFile;
    if (same) {
      writeHomePref(room.id, { mode: 'chat' });
      toast('已恢复「群聊」为本端默认首页');
    } else {
      writeHomePref(room.id, { mode: 'canvas', file: targetFile });
      toast('已设当前画布为本端默认首页');
    }
    ui.menu = null;
    render();
  },
  'canvas-design-start'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const leadId = resolveCanvasDesignLeadId(room);
    if (!leadId) {
      toast('当前群未配置 Summon 群主，请在群成员中加入主对话后再使用「改页面」', true);
      return;
    }
    const ck = composerKey(room.id);
    if (isRoomCanvasActive(room.id)) {
      setCanvasChatCollapsed(room.id, false);
      if (ui.detailOpen) ui.detailOpen = false;
    }
    const catalog = getRoomCanvasCatalog(room.id);
    const prev = getRoomCanvasViewState(room.id);
    const targetFile = resolveDefaultCanvasFile(catalog, prev.file);
    if (!ui.canvasDesignModeByRoom[ck]) {
      const savedDraft = captureNormalDraft(ck);
      delete ui.canvasPrefillByRoom[ck];
      clearTransientComposer(ck);
      ui.canvasDesignModeByRoom[ck] = { file: targetFile, leadId, savedDraft };
    } else {
      ui.canvasDesignModeByRoom[ck].file = targetFile;
      ui.canvasDesignModeByRoom[ck].leadId = leadId;
    }
    ui.menu = null;
    render();
    $('#message-input')?.focus();
  },
  'canvas-design-cancel'() {
    const room = roomById(ui.roomId);
    if (!room) return;
    restoreCanvasDesignDraft(room.id);
    render();
  },
  async 'canvas-apply-workbench'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const roomId = room.id;
    const nodeId = activeNodeId();
    closeFloatingMenus();
    const roomWsId = roomWorkspaceIdOf(room);
    try {
      // Server-side prepareWorkspaceWrite automatically backs up existing canvas/index.html to canvas/.history/.
      await api('/api/files', 'POST', {
        space: { kind: 'workspace', id: roomWsId },
        path: 'canvas/index.html',
        content_or_source: DEFAULT_WORKBENCH_HTML,
      }, { nodeId, clientId: newClientId() });
      const liveRoom = roomById(roomId) || room;
      await probeRoomCanvas(liveRoom, { force: true, nodeId });
      disposeRoomCanvas(roomId, nodeId);
      viewModeByRoom.set(cacheKeyOf(roomId, nodeId), { mode: 'canvas', file: 'index.html' });
      toast('已套用内置工作台模板，可随时点「改页面」定制');
      if (ui.roomId === roomId && activeNodeId() === nodeId) render();
    } catch (err) {
      toast(err?.message || '套用工作台模板失败，原画布未改动', true);
    }
  },
  async 'canvas-rollback'() {
    const room = roomById(ui.roomId);
    if (!room || isArchivedRoom(room)) return;
    const roomId = room.id;
    const nodeId = activeNodeId();
    const prev = getRoomCanvasViewState(roomId, nodeId);
    const initialCatalog = getRoomCanvasCatalog(roomId, nodeId);
    const targetFile = resolveDefaultCanvasFile(initialCatalog, prev.file);
    closeFloatingMenus();
    const catalog = await probeRoomCanvas(room, { force: true, nodeId });
    const latestBackup = historyForFile(catalog, targetFile)[0];
    if (!latestBackup) {
      toast(`画布「${targetFile}」暂无可回滚的历史快照`, true);
      return;
    }
    try {
      const roomWsId = roomWorkspaceIdOf(room);
      const { bytes } = await fetchWorkspaceRaw(roomWsId, latestBackup.path, nodeId);
      // Server-side prepareWorkspaceWrite automatically archives the overwritten version before replacing.
      await api('/api/files', 'POST', {
        space: { kind: 'workspace', id: roomWsId },
        path: `canvas/${targetFile}`,
        content_or_source: new TextDecoder().decode(bytes),
      }, { nodeId, clientId: newClientId() });
      const liveRoom = roomById(roomId) || room;
      await probeRoomCanvas(liveRoom, { force: true, nodeId });
      disposeRoomCanvas(roomId, nodeId);
      viewModeByRoom.set(cacheKeyOf(roomId, nodeId), { mode: 'canvas', file: targetFile });
      toast(`已将 ${targetFile} 回滚至 ${latestBackup.name}`);
      if (ui.roomId === roomId && activeNodeId() === nodeId) render();
    } catch (err) {
      toast(err?.message || '回滚失败，原画布未改动', true);
    }
  },
  async 'open-room-chat-only'({ element }) {
    const roomId = element?.dataset?.room || element?.dataset?.id;
    const nodeId = element?.dataset?.nodeId || activeNodeId();
    closeFloatingMenus();
    if (roomId) await openRoomChatOnly(roomId, nodeId);
  },
};
