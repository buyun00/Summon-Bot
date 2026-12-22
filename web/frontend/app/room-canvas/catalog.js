import { activeNodeId, roomById, isSummonHubRoom, isArchivedRoom, ui } from '../state.js';
import { cacheKeyOf, catalogCache, viewModeByRoom, activeMounts } from './canvas-state.js';
import { roomWorkspaceIdOf, listAllWorkspaceDir } from './canvas-files.js';
import { render } from '../commands.js';

const HOME_PREF_PREFIX = 'summon:canvas-home:v1:';
const BOOT_SENTINEL_PREFIX = 'summon:canvas-boot:v1:';
const PROBE_THROTTLE_MS = 5000;
let focusProbeInstalled = false;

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

export function historyForFile(catalog, file = 'index.html') {
  const re = new RegExp(`^${escapeRegExp(fileStem(file))}\\.\\d{4}-\\d{2}-\\d{2}T`, 'i');
  return (catalog?.history || []).filter(item => re.test(String(item?.name || '')));
}

export function resolveDefaultCanvasFile(catalog, preferredFile = null) {
  const files = catalog?.files || [];
  if (files.length) {
    if (preferredFile && files.some(f => f.name === preferredFile)) return preferredFile;
    if (files.some(f => f.name === 'index.html')) return 'index.html';
    return files[0].name;
  }
  return preferredFile || 'index.html';
}

export function readHomePref(roomId, nodeId = activeNodeId()) {
  try {
    const raw = localStorage.getItem(`${HOME_PREF_PREFIX}${cacheKeyOf(roomId, nodeId)}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

export function writeHomePref(roomId, value, nodeId = activeNodeId()) {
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

export function writeBootSentinel(roomId, value, nodeId = activeNodeId()) {
  try {
    const key = `${BOOT_SENTINEL_PREFIX}${cacheKeyOf(roomId, nodeId)}`;
    if (!value) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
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
