(() => {
  'use strict';

  const BOOT_CONTEXT_KEY = 'summon-lite:boot-context:v1';
  const NODE_SCOPED_KEYS = new Set([
    'summon:update-drafts',
    'summon:room-read-markers:v1',
    'summon:pending-visibility:v1',
    'summon:presence-room-opened:v1',
    'summon:presence-last-hidden:v1',
    'summon:ui-prefs-stamp:v1',
    'summon:webReloadStamp',
  ]);
  const USER_SCOPED_KEYS = new Set([
    'summon:hub:active-node:v1',
    'summon:homeOrg:v1',
    'summon:local-profile:v1',
  ]);

  document.documentElement.classList.add('is-lite');

  // Lite replaces clients.js. Enable its shared overlay styles before the first render.
  if (window.__SUMMON_LITE_MAC_INSET__) {
    const root = document.documentElement;
    root.classList.add('desktop-overlay');
    root.dataset.desktopPlatform = 'darwin';
    root.dataset.desktopEngine = 'tauri';
    root.style.setProperty('--window-controls-left', window.__SUMMON_LITE_MAC_INSET__ + 'px');
    root.style.setProperty('--window-controls-right', '0px');

    // Mark only direct hits on empty chrome, before Tauri's bubbling drag/double-click
    // handler. Re-rendered headers work without marking child buttons or login fields.
    const backgrounds = [
      '.sidebar-toolbar', '.contact-sidebar', '.floating-header', '.header-left',
      '.chat-header-actions', '.detail-panel-toolbar', '.page-nav-bar', '.usage-header',
      '.models-header', '.settings-main-header', '.connection-banner', '.initial-loading',
      '.hub-empty-online', '.hub-auth-overlay', '.hub-auth-head',
    ].join(', ');
    document.addEventListener('mousedown', event => {
      if (event.button === 0 && event.target.matches?.(backgrounds)) {
        event.target.setAttribute('data-tauri-drag-region', '');
      }
    }, true);
  }

  const rawGetItem = Storage.prototype.getItem;
  const rawSetItem = Storage.prototype.setItem;
  const rawRemoveItem = Storage.prototype.removeItem;

  function rawRead(storage, key) {
    try { return rawGetItem.call(storage, key); } catch { return null; }
  }
  function rawWrite(storage, key, value) {
    try { rawSetItem.call(storage, key, String(value)); return true; } catch { return false; }
  }
  function rawDelete(storage, key) {
    try { rawRemoveItem.call(storage, key); return true; } catch { return false; }
  }

  function parseBootContext(raw) {
    if (!raw) return { userId: null, nodeId: null };
    try {
      const parsed = JSON.parse(raw);
      return {
        userId: typeof parsed?.userId === 'string' && parsed.userId ? parsed.userId : null,
        nodeId: typeof parsed?.nodeId === 'string' && parsed.nodeId ? parsed.nodeId : null,
      };
    } catch {
      return { userId: null, nodeId: null };
    }
  }

  let scope = parseBootContext(rawRead(window.localStorage, BOOT_CONTEXT_KEY));
  let freezing = false;
  let installing = false;
  let updateDone = Promise.resolve(), finishUpdate;

  function activeNodeStorageKey(userId) {
    return `summon-lite:u:${encodeURIComponent(userId)}:active-node:v1`;
  }

  function pendingJumpStorageKey(userId, nodeId) {
    return `summon-lite:u:${encodeURIComponent(userId)}:n:${encodeURIComponent(nodeId)}:pending-room:v1`;
  }

  function resolveScopedKey(rawKey) {
    const key = String(rawKey ?? '');
    if (NODE_SCOPED_KEYS.has(key)) {
      if (!scope.userId || !scope.nodeId) return null;
      return `summon-lite:u:${encodeURIComponent(scope.userId)}:n:${encodeURIComponent(scope.nodeId)}:${key}`;
    }
    if (USER_SCOPED_KEYS.has(key)) {
      if (!scope.userId) return null;
      return `summon-lite:u:${encodeURIComponent(scope.userId)}:${key}`;
    }
    return key;
  }

  function isScopedKey(rawKey) {
    const key = String(rawKey ?? '');
    return NODE_SCOPED_KEYS.has(key) || USER_SCOPED_KEYS.has(key);
  }

  Storage.prototype.getItem = function getItemScoped(key) {
    const resolved = resolveScopedKey(key);
    if (resolved === null) return null;
    return rawGetItem.call(this, resolved);
  };

  Storage.prototype.setItem = function setItemScoped(key, value) {
    if (freezing && isScopedKey(key)) return;
    const resolved = resolveScopedKey(key);
    if (resolved === null) return;
    rawSetItem.call(this, resolved, value);
  };

  Storage.prototype.removeItem = function removeItemScoped(key) {
    if (freezing && isScopedKey(key)) return;
    const resolved = resolveScopedKey(key);
    if (resolved === null) return;
    rawRemoveItem.call(this, resolved);
  };

  // Track all open EventSource streams and in-flight fetch requests so node/account switches
  // immediately sever stale streams and prevent late responses from landing.
  const pageAbortController = new AbortController();
  const activeEventSources = new Set();
  const NativeEventSource = window.EventSource;
  const nativeFetch = window.fetch.bind(window);

  function parseRequestUrl(input) {
    try {
      if (input instanceof Request) return new URL(input.url, location.origin);
      if (input instanceof URL) return input;
      return new URL(String(input ?? ''), location.origin);
    } catch {
      return null;
    }
  }

  function forbiddenApiReason(parsed) {
    if (!parsed) return '无效的请求地址';
    if (parsed.origin !== location.origin) return 'Lite 仅允许访问同源中枢回环接口';
    if (parsed.pathname === '/api/__lite_no_active_node__') return '当前账号尚未连接在线工作电脑';
    if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
      return 'Lite 禁止直接请求裸 /api/* 接口';
    }
    return '';
  }

  function linkAbortSignals(callerSignal, pageSignal) {
    if (!callerSignal) return pageSignal;
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
      return AbortSignal.any([callerSignal, pageSignal]);
    }
    const merged = new AbortController();
    const abortFrom = source => {
      if (!merged.signal.aborted) merged.abort(source.reason);
    };
    if (callerSignal.aborted) abortFrom(callerSignal);
    else callerSignal.addEventListener('abort', () => abortFrom(callerSignal), { once: true });
    if (pageSignal.aborted) abortFrom(pageSignal);
    else pageSignal.addEventListener('abort', () => abortFrom(pageSignal), { once: true });
    return merged.signal;
  }

  window.fetch = function liteFetch(input, init) {
    if (freezing) {
      return Promise.reject(new DOMException('正在切换会话或电脑节点', 'AbortError'));
    }
    const parsed = parseRequestUrl(input);
    const reason = forbiddenApiReason(parsed);
    if (reason) {
      const noNode = parsed?.pathname === '/api/__lite_no_active_node__';
      return Promise.reject(Object.assign(new Error(reason), {
        status: noNode ? 503 : 403,
        code: noNode ? 'no_active_node' : 'bare_api_forbidden',
      }));
    }
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = linkAbortSignals(callerSignal, pageAbortController.signal);
    return nativeFetch(input, { ...(init || {}), signal });
  };

  if (typeof NativeEventSource === 'function') {
    class LiteEventSource extends NativeEventSource {
      constructor(url, eventSourceInitDict) {
        const parsed = parseRequestUrl(url);
        const reason = forbiddenApiReason(parsed);
        if (reason) throw new Error(reason);
        super(url, eventSourceInitDict);
        activeEventSources.add(this);
        this.addEventListener('error', () => {
          if (this.readyState === NativeEventSource.CLOSED) activeEventSources.delete(this);
        });
      }
      close() {
        activeEventSources.delete(this);
        super.close();
      }
    }
    window.EventSource = LiteEventSource;
  }

  function closeAllStreamsAndRequests() {
    for (const sse of [...activeEventSources]) {
      try { sse.close(); } catch {}
    }
    activeEventSources.clear();
    if (!pageAbortController.signal.aborted) {
      try { pageAbortController.abort(new DOMException('正在切换会话或电脑节点', 'AbortError')); } catch {}
    }
  }

  function writeBootContextForNextLoad(next) {
    const userId = typeof next?.userId === 'string' && next.userId ? next.userId : null;
    const nodeId = userId && typeof next?.nodeId === 'string' && next.nodeId ? next.nodeId : null;
    if (userId) {
      rawWrite(window.localStorage, BOOT_CONTEXT_KEY, JSON.stringify({ userId, nodeId }));
    } else {
      rawDelete(window.localStorage, BOOT_CONTEXT_KEY);
    }
  }

  function lockScope(next) {
    if (freezing) return { ...scope };
    const userId = typeof next?.userId === 'string' && next.userId ? next.userId : null;
    const nodeId = userId && typeof next?.nodeId === 'string' && next.nodeId ? next.nodeId : null;
    scope = { userId, nodeId };
    writeBootContextForNextLoad(scope);
    return { ...scope };
  }

  function reloadClean() {
    if (location.search || location.pathname !== '/') {
      try { history.replaceState(null, '', '/' + (location.hash || '')); } catch {}
    }
    location.reload();
  }

  function beginReloadTransition(next) {
    if (installing) {
      void updateDone.then(() => beginReloadTransition(next));
      return;
    }
    if (freezing) return;
    freezing = true;
    try { window.SummonHub?.teardown?.(); } catch {}
    try { window.SummonCache?.close?.(); } catch {}
    closeAllStreamsAndRequests();
    // Write boot context strictly for the incoming reload without mutating the unloading page's
    // `scope`, guaranteeing pagehide/blur handlers can never write into the new node's namespace.
    writeBootContextForNextLoad(next);
    reloadClean();
  }

  // Prevent accidental file drops outside the chat conversation container from navigating WebView.
  window.addEventListener('dragover', event => {
    if (event.dataTransfer?.types?.includes?.('Files') && !event.defaultPrevented) {
      event.preventDefault();
    }
  });
  window.addEventListener('drop', event => {
    if (event.dataTransfer?.types?.includes?.('Files') && !event.defaultPrevented) {
      event.preventDefault();
    }
  });

  // Keep external pages out of the credentialed Lite WebView. Only an actual
  // user click on a message link can ask the native bridge to open the browser.
  document.addEventListener('click', async event => {
    const autoSelect = event.target?.closest?.('[data-lite-autoselect]');
    if (autoSelect && typeof autoSelect.select === 'function') {
      autoSelect.select();
      return;
    }
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(rawHref)) return;
    let parsed;
    try { parsed = new URL(rawHref, location.origin); } catch { return; }
    if (parsed.origin === location.origin) return;
    event.preventDefault();
    if (!event.isTrusted || parsed.username || parsed.password) return;
    if (anchor.classList.contains('message-link')) {
      try {
        const opened = await nativeFetch('/lite/open-link', {
          method: 'POST', mode: 'same-origin', redirect: 'error',
          headers: { 'X-Summon-Lite-Link': parsed.href },
        });
        if (opened.ok) return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(parsed.href);
      window.SummonLiteNotify?.('已复制链接，请在系统浏览器中打开');
    } catch { window.SummonLiteNotify?.(parsed.href); }
  });

  const releaseMeta = window.__SUMMON_LITE_RELEASE__;

  window.SummonLite = Object.freeze({
    isLite: true,
    version: releaseMeta.version,
    buildNumber: releaseMeta.buildNumber,
  });

  window.SummonLiteScope = Object.freeze({
    getScope: () => ({ ...scope }),
    isFreezing: () => freezing,
    isInstalling: () => installing,
    afterUpdate: () => updateDone,
    setInstalling(value) {
      if (installing === value) return;
      installing = value;
      if (value) updateDone = new Promise(resolve => { finishUpdate = resolve; });
      else finishUpdate();
    },
    lockScope,
    beginReloadTransition,
    reloadClean,
    closeAllStreamsAndRequests,
    cacheDatabaseName() {
      if (freezing || !scope.userId || !scope.nodeId) return null;
      return `summon-lite-state-v1:${encodeURIComponent(scope.userId)}:${encodeURIComponent(scope.nodeId)}`;
    },
    getActiveNodeForUser(userId) {
      if (!userId) return null;
      const val = rawRead(window.localStorage, activeNodeStorageKey(userId));
      return typeof val === 'string' && val ? val : null;
    },
    setActiveNodeForUser(userId, nodeId) {
      if (!userId) return;
      if (nodeId) rawWrite(window.localStorage, activeNodeStorageKey(userId), nodeId);
      else rawDelete(window.localStorage, activeNodeStorageKey(userId));
    },
    setPendingRoomJump(userId, nodeId, jump) {
      if (!userId || !nodeId || !jump?.roomId) return;
      rawWrite(window.sessionStorage, pendingJumpStorageKey(userId, nodeId), JSON.stringify({
        roomId: jump.roomId,
        highlightMessageId: jump.highlightMessageId || null,
        at: Date.now(),
      }));
    },
    consumePendingRoomJump(userId, nodeId) {
      if (!userId || !nodeId) return null;
      const key = pendingJumpStorageKey(userId, nodeId);
      const raw = rawRead(window.sessionStorage, key);
      if (!raw) return null;
      rawDelete(window.sessionStorage, key);
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.roomId && Date.now() - (Number(parsed.at) || 0) < 60_000) return parsed;
      } catch {}
      return null;
    },
  });
})();
