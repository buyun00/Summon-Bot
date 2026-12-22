import { activeNodeId, roomById, isSummonHubRoom, isArchivedRoom, ui } from '../state.js';
import { cacheKeyOf, catalogCache, viewModeByRoom, activeMounts } from './canvas-state.js';
import { roomWorkspaceIdOf, listAllWorkspaceDir } from './canvas-files.js';
import { render } from '../commands.js';

const HOME_PREF_PREFIX = 'summon:canvas-home:v1:';
const SESSION_VIEW_PREFIX = 'summon:canvas-session-view:v1:';
const BOOT_SENTINEL_PREFIX = 'summon:canvas-boot:v1:';
const PROBE_THROTTLE_MS = 5000;
const RETRY_THROTTLE_MS = 2000;
const RETRY_DELAY_MS = 2500;
let focusProbeInstalled = false;
const retryTimers = new Map(); // cacheKey -> timeoutId
const pendingReads = new Map();

export function canvasScope(room, nodeId) {
  const hub = window.SummonHub?.state;
  if (nodeId !== activeNodeId() || (hub?.mode === 'hub' && !hub.user?.id)) return null;
  return JSON.stringify([hub?.user?.id ?? null, nodeId, ui.historyEpoch, room.id, roomWorkspaceIdOf(room)]);
}

export function cachedPages(room, nodeId) {
  const scope = canvasScope(room, nodeId);
  if (!scope || !window.SummonCache?.readCanvas) return Promise.resolve([]);
  if (!pendingReads.has(scope)) {
    const read = window.SummonCache.readCanvas(room.id, scope)
      .then(record => record?.pages || [], () => [])
      .finally(() => pendingReads.delete(scope));
    pendingReads.set(scope, read);
  }
  return pendingReads.get(scope);
}

export function sameCanvasVersion(page, item) {
  return page && item && page.mtime === item.mtime && page.size === item.size;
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

export function readSessionView(roomId, nodeId = activeNodeId()) {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(`${SESSION_VIEW_PREFIX}${cacheKeyOf(roomId, nodeId)}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.mode === 'chat' || parsed?.mode === 'canvas') return parsed;
    return null;
  } catch { return null; }
}

export function writeSessionView(roomId, value, nodeId = activeNodeId()) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const key = `${SESSION_VIEW_PREFIX}${cacheKeyOf(roomId, nodeId)}`;
    if (!value) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ mode: value.mode, file: value.file || 'index.html' }));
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
  const entry = catalogCache.get(cacheKeyOf(roomId, nodeId));
  const room = roomById(roomId);
  if (entry && room && entry.scope === canvasScope(room, nodeId)) return entry;
  return { checkedAt: 0, failedAt: 0, loading: false, files: [], history: [], error: '' };
}

export function getRoomCanvasViewState(roomId, nodeId = activeNodeId()) {
  const key = cacheKeyOf(roomId, nodeId);
  let current = viewModeByRoom.get(key);
  if (!current) {
    const initial = readSessionView(roomId, nodeId) || readHomePref(roomId, nodeId);
    const sentinel = readBootSentinel(roomId, nodeId);
    const catalog = getRoomCanvasCatalog(roomId, nodeId);
    if (initial?.mode === 'canvas') {
      const targetFile = resolveDefaultCanvasFile(catalog, initial.file || 'index.html');
      if (sentinel && sentinel.state === 'mounting' && sentinel.file === targetFile) {
        writeBootSentinel(roomId, null, nodeId);
        writeSessionView(roomId, { mode: 'chat', file: targetFile }, nodeId);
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

function clearProbeRetry(key) {
  const timer = retryTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(key);
  }
}

export async function probeRoomCanvas(room, { force = false, nodeId = activeNodeId() } = {}) {
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room) || !ui.protocolReady) return null;
  installFocusProbeOnce();
  const key = cacheKeyOf(room.id, nodeId);
  const scope = canvasScope(room, nodeId);
  if (!scope) return null;
  const previous = catalogCache.get(key);
  const existing = previous?.scope === scope ? previous : null;
  if (existing?.loading && !force) return existing;
  if (!force && existing) {
    if (existing.checkedAt && !existing.error && Date.now() - existing.checkedAt < PROBE_THROTTLE_MS) return existing;
    if (existing.failedAt && Date.now() - existing.failedAt < RETRY_THROTTLE_MS) return existing;
  }
  clearProbeRetry(key);
  const entry = { checkedAt: 0, failedAt: 0, files: [], history: [], error: '', ...existing, scope, loading: true };
  catalogCache.set(key, entry);
  const current = () => {
    if (catalogCache.get(key) !== entry) return false;
    if (canvasScope(room, nodeId) === scope) return true;
    catalogCache.delete(key);
    return false;
  };
  if (!entry.checkedAt && !entry.files.length && ui.roomId === room.id) {
    // Restore the tab even when the first remote directory request is still pending.
    void cachedPages(room, nodeId).then(pages => {
      if (!current() || entry.checkedAt || !pages.length || ui.roomId !== room.id) return;
      entry.files = pages.map(({ file, size, mtime }) => ({ name: file, path: `canvas/${file}`, size, mtime }));
      render();
    });
  }
  const roomWsId = roomWorkspaceIdOf(room);
  const prevFiles = new Map((entry.files || []).map(f => [f.name, `${f.mtime}:${f.size}`]));
  try {
    const listing = await listAllWorkspaceDir(roomWsId, 'canvas', nodeId);
    if (!current()) return null;
    const htmlFiles = (listing.items || [])
      .filter(it => it && !isDirectoryEntry(it) && /\.html?$/i.test(it.name || it.path || ''))
      .map(it => ({
        name: it.name || String(it.path || '').split('/').pop(),
        path: it.path || `canvas/${it.name}`,
        mtime: Number(it.mtime_ms ?? it.mtime ?? 0),
        size: Number(it.size ?? 0),
      }))
      .sort((a, b) => (a.name === 'index.html' ? -1 : b.name === 'index.html' ? 1 : a.name.localeCompare(b.name)));
    // Surface discovered canvases immediately before fetching .history so header controls appear without delay.
    entry.files = htmlFiles;
    entry.error = '';
    entry.failedAt = 0;
    entry.checkedAt = Date.now();

    const viewState = getRoomCanvasViewState(room.id, nodeId);
    if (htmlFiles.length && !htmlFiles.some(f => f.name === viewState.file)) {
      viewState.file = resolveDefaultCanvasFile(entry, viewState.file);
    }

    // Only check whether the CURRENTLY mounted file changed on disk; show non-destructive update banner.
    const mount = activeMounts.get(key);
    if (!htmlFiles.length && (existing?.files.length || mount?.fromCache)) {
      void window.SummonCache?.removeCanvas?.(room.id);
    }
    if (mount && !mount.loading && mount.scope === scope) {
      const updated = htmlFiles.find(f => f.name === mount.file);
      const prevSig = prevFiles.get(mount.file);
      const nextSig = updated ? `${updated.mtime}:${updated.size}` : null;
      if (!updated && mount.fromCache) {
        if (htmlFiles.length) void window.SummonCache?.removeCanvas?.(room.id);
        mount.invalidate?.();
      } else if (updated && prevSig !== nextSig && (mount.version ? !sameCanvasVersion(mount.version, updated) : prevSig)) {
        viewState.updateAvailable = { file: mount.file, mtime: updated.mtime, size: updated.size };
      }
    }
    if (ui.roomId === room.id && activeNodeId() === nodeId) render();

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
    if (!current()) return null;
    entry.history = history;
    entry.checkedAt = Date.now();
    entry.loading = false;
    if (ui.roomId === room.id && activeNodeId() === nodeId) render();
    return entry;
  } catch (error) {
    if (!current()) return null;
    entry.loading = false;
    if ([401, 403, 404].includes(error?.status)) {
      entry.files = [];
      entry.history = [];
      entry.error = '';
      entry.failedAt = 0;
      entry.checkedAt = Date.now();
      void window.SummonCache?.removeCanvas?.(room.id);
      activeMounts.get(key)?.invalidate?.();
    } else {
      // Transient failure (e.g. runtime restart / 502 / 503 / timeout): preserve any known files
      // and do not mark checkedAt healthy; retry automatically while the room stays active.
      entry.error = error?.message || '探测画布失败';
      entry.failedAt = Date.now();
      if (ui.roomId === room.id && activeNodeId() === nodeId && !retryTimers.has(key)) {
        const timer = setTimeout(() => {
          retryTimers.delete(key);
          const liveRoom = roomById(room.id);
          if (liveRoom && ui.roomId === room.id && activeNodeId() === nodeId && !isArchivedRoom(liveRoom)) {
            void probeRoomCanvas(liveRoom, { force: true, nodeId });
          }
        }, RETRY_DELAY_MS);
        retryTimers.set(key, timer);
      }
    }
    if (ui.roomId === room.id && activeNodeId() === nodeId) render();
    return entry;
  }
}
