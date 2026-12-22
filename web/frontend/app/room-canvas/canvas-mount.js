import { buildCanvasSdkScript } from './sdk.js';
import {
  cacheKeyOf, activeMounts, collectThemeSnapshot, clearPendingCanvasSend, pendingCanvasSendByRoom,
  viewModeByRoom,
} from './canvas-state.js';
import { roomById, activeNodeId, ui, isSummonHubRoom, isArchivedRoom, newClientId } from '../state.js';
import {
  writeBootSentinel, writeSessionView, isRoomCanvasActive, getRoomCanvasCatalog,
  cachedPages, canvasScope, sameCanvasVersion, probeRoomCanvas,
} from './catalog.js';
import { render } from '../commands.js';
import { $ } from '../dom.js';
import { face, botAvatar } from '../identity.js';
import { roomWorkspaceIdOf, fetchWorkspaceRaw } from './canvas-files.js';
import { handleCanvasRpc, resolveCanvasDesignLeadId } from './canvas-rpc.js';

const FILE_IDLE_MS = 60000;
const READY_TIMEOUT_MS = 8000;
let mountGeneration = 0;
let windowBridgeInstalled = false;

function showCanvasLoader(stageEl, room, mountId) {
  const id = resolveCanvasDesignLeadId(room) || room.members?.find(member => member !== 'user');
  const appearance = window.SummonAvatars ? botAvatar(id) : {};
  const head = face(appearance, 76, { key: `canvas-loading:${mountId}`, state: 'think' });
  stageEl.innerHTML = `<div class="room-canvas-loading" role="status">
    <span class="canvas-loading-bot" aria-hidden="true">${head}</span>
    <span data-canvas-progress>正在读取画布…</span>
  </div>`;
  window.SummonAvatars?.hydrate?.(stageEl);
  return $('[data-canvas-progress]', stageEl);
}

function waitForReconnect(signal, delay) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
  });
}

async function downloadCanvas(workspace, mount, progress, onProgress) {
  const { controller: { signal }, nodeId, file } = mount;
  let delay = 1000;
  while (!signal.aborted) {
    try {
      return await fetchWorkspaceRaw(workspace, `canvas/${file}`, nodeId, { signal, onProgress });
    } catch (error) {
      if (signal.aborted || ![502, 503, 504].includes(error?.status)) throw error;
      if (progress) progress.textContent = '正在等待主机恢复…';
      await waitForReconnect(signal, delay);
      delay = Math.min(delay * 2, 5000);
    }
  }
  throw signal.reason;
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

function handleCanvasFailure(room, nodeId, file, reason, gen = null) {
  const key = cacheKeyOf(room.id, nodeId);
  const currentMount = activeMounts.get(key);
  if (gen != null && currentMount && currentMount.gen !== gen) return;
  disposeRoomCanvas(room.id, nodeId);
  writeSessionView(room.id, { mode: 'chat', file }, nodeId);
  viewModeByRoom.set(key, {
    mode: 'chat',
    file,
    crashNotice: `画布未能打开（${reason}），已退回群聊。底层任务仍在继续。`,
  });
  if (ui.roomId === room.id && activeNodeId() === nodeId) render();
}

export async function mountRoomCanvas(stageEl, room, { file = 'index.html', nodeId = activeNodeId(), fresh = false } = {}) {
  if (!stageEl || !room || isSummonHubRoom(room) || isArchivedRoom(room)) return;
  installCanvasWindowMessageBridgeOnce();
  const key = cacheKeyOf(room.id, nodeId);
  const existing = activeMounts.get(key);
  if (!fresh && existing && existing.file === file && existing.scope === canvasScope(room, nodeId)
    && !existing.failed && existing.stageEl === stageEl
    && (existing.loading || (existing.iframe && stageEl.contains(existing.iframe)))) {
    return;
  }
  disposeRoomCanvas(room.id, nodeId);

  const gen = ++mountGeneration;
  const mountId = newClientId();
  const controller = new AbortController();
  const nodeGen = ui.nodeGeneration;
  const scope = canvasScope(room, nodeId);
  const mount = {
    gen, nodeGen, stageEl, iframe: null, port: null, port2: null, portTransferred: false, pendingHtml: null,
    mountId, file, roomId: room.id, nodeId, loading: true, ready: false, failed: false, timer: null, controller,
  };
  mount.scope = scope;
  mount.invalidate = () => {
    if (activeMounts.get(key) === mount) handleCanvasFailure(room, nodeId, file, '文件已移除或访问权限已变更', gen);
  };
  activeMounts.set(key, mount);
  const progress = showCanvasLoader(stageEl, room, mountId);
  writeBootSentinel(room.id, { file, state: 'mounting', at: Date.now() }, nodeId);

  const trackDownload = received => {
    if (activeMounts.get(key) !== mount) return;
    clearTimeout(mount.timer);
    mount.timer = setTimeout(() => {
      if (activeMounts.get(key) !== mount) return;
      const reason = received
        ? `下载停滞，已收到 ${received.toLocaleString()} 字节，连续 ${FILE_IDLE_MS / 1000} 秒没有新数据`
        : `读取超时，${FILE_IDLE_MS / 1000} 秒内未收到文件数据`;
      handleCanvasFailure(room, nodeId, file, reason, gen);
    }, FILE_IDLE_MS);
    if (progress && received) progress.textContent = `正在下载画布，已收到 ${received.toLocaleString()} 字节`;
  };

  const roomWsId = roomWorkspaceIdOf(room);
  let rawHtml;
  try {
    const pages = await cachedPages(room, nodeId);
    if (controller.signal.aborted || activeMounts.get(key) !== mount) return;
    const catalog = getRoomCanvasCatalog(room.id, nodeId);
    const item = catalog.files.find(entry => entry.name === file);
    const cached = !fresh && pages.find(page => page.file === file);
    if (cached && (!catalog.checkedAt || sameCanvasVersion(cached, item))) {
      rawHtml = cached.html;
      mount.fromCache = true;
      mount.version = { mtime: cached.mtime, size: cached.size };
      if (!catalog.loading) void probeRoomCanvas(room, { nodeId });
    } else {
      trackDownload(0);
      const res = await downloadCanvas(roomWsId, mount, progress, trackDownload);
      clearTimeout(mount.timer);
      rawHtml = new TextDecoder().decode(res.bytes);
      if (scope && res.revision != null) {
        mount.version = { mtime: Math.round(res.revision / 1000), size: res.size };
        // Store only the original source after a successful handshake. SDK, theme,
        // message ports and runtime data must be fresh on every mount.
        mount.saveSource = () => {
          const known = getRoomCanvasCatalog(room.id, nodeId);
          const keep = pages.filter(page => page.file !== file && (!known.checkedAt
            || known.files.some(entry => entry.name === page.file && sameCanvasVersion(page, entry))));
          void window.SummonCache?.writeCanvas?.(room.id, scope, [...keep, { file, html: rawHtml, ...mount.version }]);
        };
      }
    }
    if (progress) progress.textContent = '正在启动画布…';
  } catch (error) {
    if (controller.signal.aborted || activeMounts.get(key) !== mount || mount.gen !== gen) return;
    if ([401, 403, 404].includes(error?.status)) void window.SummonCache?.removeCanvas?.(room.id);
    mount.failed = true;
    handleCanvasFailure(room, nodeId, file, error?.message || '文件无法读取', gen);
    return;
  }

  // Room, node, or mode may have changed while fetching
  if (
    activeMounts.get(key) !== mount
    || mount.gen !== gen
    || ui.nodeGeneration !== nodeGen
    || canvasScope(room, nodeId) !== scope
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

  try {
    attachCanvasFrame(stageEl, room, mount, key, rawHtml);
  } catch (error) {
    if (activeMounts.get(key) === mount) {
      handleCanvasFailure(room, nodeId, file, error?.message || '画布初始化失败', gen);
    }
  }
}

function attachCanvasFrame(stageEl, room, mount, key, rawHtml) {
  const { file, mountId, nodeId, gen } = mount;
  const channel = new MessageChannel();
  const port = channel.port1;
  const iframe = document.createElement('iframe');
  iframe.className = 'room-canvas-frame';
  iframe.title = `${room.name || '群聊'} · 画布`;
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
    if (activeMounts.get(key) !== mount || ui.nodeGeneration !== mount.nodeGen || activeNodeId() !== nodeId
      || canvasScope(roomById(room.id) || room, nodeId) !== mount.scope) return;
    if (msg.kind === 'ready' && msg.mountId === mountId) {
      mount.ready = true;
      clearTimeout(mount.timer);
      writeBootSentinel(room.id, { file, state: 'ready', at: Date.now() }, nodeId);
      const loadingEl = $('.room-canvas-loading', stageEl);
      if (loadingEl) loadingEl.remove();
      mount.saveSource?.();
      mount.saveSource = null;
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

  // The frame's startup budget begins only after the complete file has arrived.
  mount.timer = setTimeout(() => {
    if (mount.ready || activeMounts.get(key) !== mount) return;
    const reason = mount.pendingHtml != null ? '画布沙盒启动超时'
      : mount.portTransferred ? '画布通信通道连接超时' : '画布脚本启动超时';
    handleCanvasFailure(room, nodeId, file, reason, gen);
  }, READY_TIMEOUT_MS);
  stageEl.append(iframe);
}
