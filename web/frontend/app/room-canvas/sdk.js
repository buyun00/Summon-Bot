// Generates the frozen window.SummonCanvas bridge injected into sandboxed srcdoc canvases.
export function buildCanvasSdkScript(mountId, initialTheme = {}) {
  const safeMountId = JSON.stringify(String(mountId || ''));
  const safeTheme = JSON.stringify(initialTheme || {});
  return `<script>
(() => {
  'use strict';
  const MOUNT_ID = ${safeMountId};
  let port = null;
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  const readyQueue = [];

  function applyTheme(theme) {
    if (!theme || typeof theme !== 'object') return;
    document.documentElement.classList.toggle('dark', Boolean(theme.dark));
    const vars = theme.vars || {};
    for (const [k, v] of Object.entries(vars)) {
      if (typeof k === 'string' && k.startsWith('--') && typeof v === 'string') {
        document.documentElement.style.setProperty(k, v);
      }
    }
  }
  applyTheme(${safeTheme});

  function sendRaw(msg) {
    if (port) port.postMessage(msg);
    else readyQueue.push(msg);
  }

  function callHost(method, params) {
    return new Promise((resolve, reject) => {
      const id = 'rc-' + (++seq);
      pending.set(id, { resolve, reject });
      sendRaw({ kind: 'rpc', id, method, params });
    });
  }

  function attachPort(nextPort) {
    port = nextPort;
    port.onmessage = event => {
      const msg = event?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.kind === 'rpc_result' && msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'Canvas host request failed'));
        return;
      }
      if (msg.kind === 'event') {
        if (msg.type === 'theme.changed') applyTheme(msg.payload);
        for (const fn of [...listeners]) {
          try { fn(msg); } catch {}
        }
      }
    };
    while (readyQueue.length) port.postMessage(readyQueue.shift());
  }

  window.addEventListener('message', event => {
    const msg = event?.data;
    if (!msg || msg.summonCanvasInit !== MOUNT_ID || !event.ports?.[0]) return;
    attachPort(event.ports[0]);
    if (msg.theme) applyTheme(msg.theme);
    sendRaw({ kind: 'ready', mountId: MOUNT_ID });
  });
  try { window.parent?.postMessage?.({ summonCanvasSdkBooted: MOUNT_ID }, '*'); } catch {}

  window.addEventListener('error', event => {
    sendRaw({ kind: 'runtime_error', mountId: MOUNT_ID, message: String(event?.message || 'Script error') });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event?.reason;
    sendRaw({ kind: 'runtime_error', mountId: MOUNT_ID, message: String(reason?.message || reason || 'Unhandled rejection') });
  });

  window.SummonCanvas = Object.freeze({
    getRoomState: () => callHost('getRoomState', {}),
    listFiles: (ws = 'room', dir = '.', opts = {}) => callHost('listFiles', { ws, dir, ...(opts && typeof opts === 'object' ? opts : {}) }),
    readFile: async (wsOrTarget = 'room', path = '', opts = {}) => {
      const params = wsOrTarget && typeof wsOrTarget === 'object'
        ? { ...wsOrTarget }
        : { ws: wsOrTarget, path, ...(opts && typeof opts === 'object' ? opts : {}) };
      const res = await callHost('readFile', params);
      if (res && res.bytes instanceof ArrayBuffer) {
        const blob = new Blob([res.bytes], { type: res.mimeType || 'application/octet-stream' });
        return { ...res, blob };
      }
      return res;
    },
    readData: name => callHost('readData', { name }),
    writeData: (name, data, opts = {}) => callHost('writeData', { name, data, ...(opts && typeof opts === 'object' ? opts : {}) }),
    sendToBot: options => {
      const payload = typeof options === 'string' ? { text: options } : (options && typeof options === 'object' ? { ...options } : {});
      if (typeof navigator !== 'undefined' && navigator.userActivation) {
        payload.userActivated = Boolean(navigator.userActivation.isActive);
      }
      return callHost('sendToBot', payload);
    },
    onRoomChange: listener => {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
})();
<` + `/script>`;
}
