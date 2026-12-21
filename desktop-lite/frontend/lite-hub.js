(() => {
  'use strict';

  const PROTOCOL_VERSION = 3;
  const VALID_NODE_ID_RE = /^[A-Za-z0-9-]+$/;

  const hub = {
    initialized: false,
    mode: 'hub',
    authenticated: false,
    localOnlyAvailable: false,
    user: null,
    session: null,
    hubUrl: '',
    hubConnected: false,
    hubError: '',
    localNodeId: null,
    localNodeName: '',
    maxUploadMb: 20,
    nodes: [],
    activeNodeId: null,
    filterNodeId: null,
    nodeSnapshots: new Map(),
    invites: [],
    invitesLoaded: false,
    sse: null,
    sseConnected: false,
    callbacks: null,
    remoteTimers: new Map(),
    authScreenOpen: false,
    authMode: 'login',
  };

  let initRetryTimer = null;
  let sseRetryTimer = null;
  let sseRetryDelay = 0;
  let sseReconnecting = false;
  let refreshNodesInFlight = null;

  function sseClosedConstant() {
    return typeof EventSource !== 'undefined' && typeof EventSource.CLOSED === 'number'
      ? EventSource.CLOSED
      : 2;
  }

  function isCurrentSseClosed() {
    return !hub.sse || hub.sse.readyState === sseClosedConstant();
  }

  function clearSseReconnectTimer() {
    if (sseRetryTimer) {
      clearTimeout(sseRetryTimer);
      sseRetryTimer = null;
    }
  }

  function teardown() {
    clearSseReconnectTimer();
    sseRetryDelay = 0;
    if (initRetryTimer) {
      clearTimeout(initRetryTimer);
      initRetryTimer = null;
    }
    for (const timer of hub.remoteTimers.values()) {
      clearTimeout(timer);
    }
    hub.remoteTimers.clear();
    if (hub.sse) {
      const prev = hub.sse;
      hub.sse = null;
      try { prev.close(); } catch {}
    }
    hub.sseConnected = false;
    hub.hubConnected = false;
  }

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  function sanitizeNode(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !VALID_NODE_ID_RE.test(raw.id)) return null;
    return { ...raw, isLocal: false, online: Boolean(raw.online) };
  }

  function onlineNodes() {
    return hub.nodes.filter(n => n.online);
  }

  function offlineNodes() {
    return hub.nodes.filter(n => !n.online);
  }

  function nodeById(id) {
    return hub.nodes.find(n => n.id === id) || null;
  }

  function activeNode() {
    return hub.activeNodeId ? nodeById(hub.activeNodeId) : null;
  }

  function activeNodeOnline() {
    return Boolean(activeNode()?.online);
  }

  function nodeLabel(id) {
    const n = nodeById(id);
    if (!n) return '';
    return n.name || n.hostname || '远程电脑';
  }

  function offlineNotice() {
    if (!hub.authenticated) return '';
    if (hub.hubError && !hub.sseConnected && !hub.nodes.length) {
      return `暂时无法连接中枢服务器（${hub.hubError}），正在等待恢复…`;
    }
    if (!hub.nodes.length || !hub.activeNodeId) return '';
    const current = activeNode();
    if (current && !current.online) {
      return `工作电脑「${nodeLabel(current.id)}」当前离线，正在等待恢复连接。草稿和待确认的发送已保留。`;
    }
    return '';
  }

  function apiPath(path, nodeId = hub.activeNodeId) {
    if (typeof path !== 'string') return path;
    if (!path.startsWith('/api/')) return path;
    const targetId = typeof nodeId === 'string' && VALID_NODE_ID_RE.test(nodeId) ? nodeId : '';
    if (!targetId) return '/api/__lite_no_active_node__';
    return `/nodes/${encodeURIComponent(targetId)}${path}`;
  }

  async function flushSession(switching = false) {
    await window.SummonLiteScope.afterUpdate();
    try {
      if (switching && hub.activeNodeId) {
        await window.SummonLiteCommitSession();
      } else {
        await window.SummonLiteFlushSession?.();
      }
      return !window.SummonLiteScope.isFreezing();
    } catch (error) {
      if (switching) hub.callbacks?.toast?.(error.message || '未能保存当前工作电脑的草稿，请稍后重试。', true);
      return false;
    }
  }

  function resolveInitialActiveNodeId(userId, list) {
    if (!Array.isArray(list) || !list.length) return null;
    // Single bound work computer: reach it directly (whether online or waiting for recovery).
    if (list.length === 1) return list[0].id;
    // Multiple bound computers: stick to the account's remembered work computer even if offline (no auto-reroute).
    const saved = window.SummonLiteScope?.getActiveNodeForUser?.(userId);
    if (saved && list.some(n => n.id === saved)) return saved;
    return list.find(n => n.online)?.id || list[0]?.id || null;
  }

  async function handleUnauthorized() {
    if (!hub.authenticated && hub.authScreenOpen) return;
    if (window.SummonLiteScope?.isFreezing?.()) return;
    await flushSession();
    teardown();
    window.SummonLiteScope?.beginReloadTransition?.({ userId: null, nodeId: null });
  }

  async function hubRequest(path, method = 'GET', body, { authEndpoint = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!authEndpoint && (res.status === 401 || (res.status === 409 && data?.code === 'session_changed'))) {
      void handleUnauthorized();
      throw Object.assign(new Error(data.error || '请重新登录 Summon Bot 账号'), { status: res.status, code: data.code });
    }
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `请求失败（${res.status}）`), { status: res.status, code: data.code });
    }
    return data;
  }

  async function fetchRemoteNodeSnapshot(nodeId) {
    if (!nodeId || nodeId === hub.activeNodeId || !VALID_NODE_ID_RE.test(nodeId)) return;
    const node = nodeById(nodeId);
    if (!node || !node.online) return;
    try {
      const res = await fetch(`/nodes/${encodeURIComponent(nodeId)}/api/state`, {
        headers: { 'X-Summon-Protocol': String(PROTOCOL_VERSION), Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (nodeId === hub.activeNodeId || !nodeById(nodeId)?.online) return;
      const snap = data.snapshot || data;
      hub.nodeSnapshots.set(nodeId, {
        rooms: Array.isArray(snap.rooms) ? snap.rooms : [],
        shelvedRooms: Array.isArray(snap.shelvedRooms) ? snap.shelvedRooms : [],
        archivedRooms: Array.isArray(snap.archivedRooms) ? snap.archivedRooms : [],
        bots: Array.isArray(snap.bots) ? snap.bots : [],
        updatedAt: Date.now(),
      });
      hub.callbacks?.onNodesUpdated?.();
    } catch {}
  }

  function scheduleRemoteNodeRefresh(nodeId) {
    if (!nodeId || nodeId === hub.activeNodeId || hub.filterNodeId !== 'all') return;
    if (hub.remoteTimers.has(nodeId)) return;
    const timer = setTimeout(() => {
      hub.remoteTimers.delete(nodeId);
      void fetchRemoteNodeSnapshot(nodeId);
    }, 450);
    hub.remoteTimers.set(nodeId, timer);
  }

  function syncActiveSnapshot(state) {
    if (!hub.activeNodeId || !state) return;
    hub.nodeSnapshots.set(hub.activeNodeId, {
      rooms: Array.isArray(state.rooms) ? state.rooms : [],
      shelvedRooms: Array.isArray(state.shelvedRooms) ? state.shelvedRooms : [],
      archivedRooms: Array.isArray(state.archivedRooms) ? state.archivedRooms : [],
      bots: Array.isArray(state.bots) ? state.bots : [],
      updatedAt: Date.now(),
    });
  }

  async function applyNodes(rawList, refreshOnline = false) {
    await window.SummonLiteScope.afterUpdate();
    if (!Array.isArray(rawList) || window.SummonLiteScope?.isFreezing?.()) return;
    const list = rawList.map(sanitizeNode).filter(Boolean);
    const wasActiveOnline = activeNodeOnline();
    const prevOnline = new Set(onlineNodes().map(n => n.id));
    hub.nodes = list;
    const nextOnline = new Set(onlineNodes().map(n => n.id));

    for (const id of [...hub.nodeSnapshots.keys()]) {
      if (!nextOnline.has(id)) hub.nodeSnapshots.delete(id);
    }

    // Account had 0 bound nodes at startup and a work PC was just bound: reload cleanly into it.
    if (!hub.activeNodeId && list.length && hub.user?.id) {
      const nextId = resolveInitialActiveNodeId(hub.user.id, list);
      if (nextId) {
        teardown();
        window.SummonLiteScope?.setActiveNodeForUser?.(hub.user.id, nextId);
        window.SummonLiteScope?.beginReloadTransition?.({ userId: hub.user.id, nodeId: nextId });
        return;
      }
    }

    // Active node was explicitly unpaired/deleted from the account: reload cleanly to remaining node (or empty).
    if (hub.activeNodeId && !list.some(n => n.id === hub.activeNodeId)) {
      const nextId = resolveInitialActiveNodeId(hub.user?.id, list);
      if (!await flushSession(true)) return;
      if (hub.user?.id) window.SummonLiteScope?.setActiveNodeForUser?.(hub.user.id, nextId);
      teardown();
      window.SummonLiteScope?.beginReloadTransition?.({ userId: hub.user?.id || null, nodeId: nextId });
      return;
    }

    if (hub.filterNodeId && hub.filterNodeId !== 'all' && !list.some(n => n.id === hub.filterNodeId)) {
      hub.filterNodeId = hub.activeNodeId || 'all';
    }

    // Never auto-reroute when the active work PC goes offline; wait for it to recover.
    const nowActiveOnline = activeNodeOnline();
    if (wasActiveOnline !== nowActiveOnline) {
      hub.callbacks?.onActiveNodeAvailability?.(nowActiveOnline, activeNode());
    }

    const requests = [];
    if (hub.filterNodeId === 'all') {
      for (const id of nextOnline) {
        if ((refreshOnline || !prevOnline.has(id)) && id !== hub.activeNodeId) {
          requests.push(fetchRemoteNodeSnapshot(id));
        }
      }
    }

    hub.callbacks?.onNodesUpdated?.();
    await Promise.allSettled(requests);
  }

  function upsertNode(node) {
    const clean = sanitizeNode(node);
    if (!clean) return;
    const idx = hub.nodes.findIndex(n => n.id === clean.id);
    const next = [...hub.nodes];
    if (idx >= 0) next[idx] = { ...next[idx], ...clean };
    else next.push(clean);
    void applyNodes(next);
  }

  function scheduleClosedSseReconnect(overrideDelayMs = null) {
    if (sseRetryTimer || !hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
    if (!isCurrentSseClosed()) return;
    const delay = typeof overrideDelayMs === 'number'
      ? Math.max(0, overrideDelayMs)
      : (sseRetryDelay = sseRetryDelay ? Math.min(20000, sseRetryDelay * 2) : 1500);
    sseRetryTimer = setTimeout(async () => {
      sseRetryTimer = null;
      if (sseReconnecting || !hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
      if (!isCurrentSseClosed()) return;
      sseReconnecting = true;
      try {
        await refreshNodes();
        if (!hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
        if (isCurrentSseClosed()) {
          connectEvents({ fromReconnect: true });
        }
      } finally {
        sseReconnecting = false;
      }
    }, delay);
  }

  function connectEvents({ fromReconnect = false } = {}) {
    clearSseReconnectTimer();
    if (hub.sse) {
      const prev = hub.sse;
      hub.sse = null;
      try { prev.close(); } catch {}
    }
    if (!hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
    const sse = new EventSource('/hub/events');
    hub.sse = sse;
    let receivedInitialList = Boolean(fromReconnect);
    sse.onopen = () => {
      if (sse !== hub.sse || window.SummonLiteScope?.isFreezing?.()) return;
      clearSseReconnectTimer();
      sseRetryDelay = 0;
      hub.sseConnected = true;
      hub.hubConnected = true;
      hub.hubError = '';
      hub.callbacks?.onStreamState?.(true);
      void refreshNodes();
    };
    sse.onmessage = ev => {
      if (sse !== hub.sse || window.SummonLiteScope?.isFreezing?.()) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'connected' || msg.type === 'nodes.sync') {
        if (Array.isArray(msg.nodes)) {
          void applyNodes(msg.nodes, receivedInitialList || msg.type === 'nodes.sync');
          receivedInitialList = true;
        }
        return;
      }
      if (msg.type === 'node.status' && msg.node) {
        upsertNode(msg.node);
        return;
      }
      if (msg.type === 'node.removed' && msg.nodeId) {
        void applyNodes(hub.nodes.filter(n => n.id !== msg.nodeId));
        return;
      }
      if (msg.type === 'node.event' && msg.nodeId) {
        if (msg.nodeId === hub.activeNodeId) {
          hub.callbacks?.onActiveNodeEvent?.(msg.event);
        } else {
          scheduleRemoteNodeRefresh(msg.nodeId);
        }
        return;
      }
      if (msg.type === 'user.profile' && msg.user) {
        hub.user = msg.user;
        hub.callbacks?.onUserProfileUpdated?.(msg.user);
      }
    };
    sse.onerror = () => {
      if (sse !== hub.sse) return;
      hub.sseConnected = false;
      hub.hubConnected = false;
      hub.callbacks?.onStreamState?.(false);
      if (!hub.authenticated || window.SummonLiteScope?.isFreezing?.()) {
        clearSseReconnectTimer();
        return;
      }
      // Leave EventSource.CONNECTING (0) to the browser's built-in SSE reconnection.
      // Only take over with a single backoff timer + refreshNodes() when the stream hits CLOSED (2),
      // such as when /hub/events receives HTTP 502 during a network switch.
      if (sse.readyState === sseClosedConstant()) {
        try { sse.close(); } catch {}
        scheduleClosedSseReconnect();
      }
    };
  }

  async function refreshNodes() {
    if (window.SummonLiteScope?.isFreezing?.()) return;
    if (!hub.authenticated) {
      await retryHubSessionIfNeeded();
      return;
    }
    if (refreshNodesInFlight) return refreshNodesInFlight;
    refreshNodesInFlight = (async () => {
      try {
        const data = await hubRequest('/hub/nodes');
        if (!hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
        hub.hubError = '';
        await applyNodes(data.nodes || [], true);
      } catch (error) {
        if (window.SummonLiteScope?.isFreezing?.()) return;
        hub.hubError = error?.message || '无法刷新节点状态';
        hub.callbacks?.onNodesUpdated?.();
      } finally {
        refreshNodesInFlight = null;
      }
    })();
    return refreshNodesInFlight;
  }

  function applyAuthMe(me) {
    hub.mode = 'hub';
    hub.authenticated = Boolean(me?.user?.id);
    hub.localOnlyAvailable = false;
    hub.user = me?.user || null;
    hub.session = me?.session || null;
    hub.hubUrl = typeof me?.hubUrl === 'string' ? me.hubUrl : '';
    hub.hubConnected = hub.authenticated;
    hub.hubError = '';
    hub.localNodeId = null;
    hub.localNodeName = '';
    if (typeof me?.maxUploadMb === 'number' && me.maxUploadMb > 0) hub.maxUploadMb = me.maxUploadMb;
  }

  function scheduleHubInitRetry() {
    if (initRetryTimer || hub.authenticated || hub.authScreenOpen) return;
    initRetryTimer = setTimeout(() => {
      initRetryTimer = null;
      void retryHubSessionIfNeeded();
    }, 4000);
  }

  async function retryHubSessionIfNeeded() {
    if (window.SummonLiteScope?.isFreezing?.()) return;
    try {
      const res = await fetch('/hub/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      await window.SummonLiteScope.afterUpdate();
      if (res.status === 401) {
        await handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const me = await res.json();
      if (!me?.user?.id) throw new Error('无效的账号响应');
      const boot = window.SummonLiteScope?.getScope?.() || { userId: null, nodeId: null };
      if (boot.userId && boot.userId !== me.user.id) {
        const nextNode = window.SummonLiteScope?.getActiveNodeForUser?.(me.user.id) || null;
        window.SummonLiteScope?.beginReloadTransition?.({ userId: me.user.id, nodeId: nextNode });
        return;
      }
      applyAuthMe(me);
      const nodesRes = await hubRequest('/hub/nodes').catch(() => ({ nodes: [] }));
      const cleanNodes = (nodesRes.nodes || []).map(sanitizeNode).filter(Boolean);
      const targetNodeId = resolveInitialActiveNodeId(me.user.id, cleanNodes);
      if (!boot.userId || boot.nodeId !== targetNodeId) {
        if (targetNodeId) window.SummonLiteScope?.setActiveNodeForUser?.(me.user.id, targetNodeId);
        window.SummonLiteScope?.beginReloadTransition?.({ userId: me.user.id, nodeId: targetNodeId });
        return;
      }
      hub.nodes = cleanNodes;
      hub.activeNodeId = targetNodeId;
      hub.filterNodeId = targetNodeId || 'all';
      connectEvents();
      hub.callbacks?.onNodesUpdated?.();
      if (activeNodeOnline()) hub.callbacks?.onActiveNodeAvailability?.(true, activeNode());
    } catch {
      scheduleHubInitRetry();
    }
  }

  async function init(callbacks) {
    hub.callbacks = callbacks;
    hub.mode = 'hub';
    const boot = window.SummonLiteScope?.getScope?.() || { userId: null, nodeId: null };

    try {
      const res = await fetch('/hub/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      await window.SummonLiteScope.afterUpdate();
      if (res.status === 401) {
        window.SummonLiteScope?.lockScope?.({ userId: null, nodeId: null });
        hub.authenticated = false;
        hub.user = null;
        hub.session = null;
        hub.initialized = true;
        openAuthOverlay({ mode: 'login' });
        return { ready: false, requiresAuth: true };
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const me = await res.json();
      if (!me?.user?.id) throw new Error('中枢未返回有效的用户信息');

      // If synchronous module boot ran under a different account (or empty userId when previous storage existed),
      // reload once with the authoritative userId so top-level module state (e.g. homeOrg) is 100% isolated.
      if (boot.userId && boot.userId !== me.user.id) {
        const nextNode = window.SummonLiteScope?.getActiveNodeForUser?.(me.user.id) || null;
        window.SummonLiteScope?.beginReloadTransition?.({ userId: me.user.id, nodeId: nextNode });
        return new Promise(() => {});
      }

      applyAuthMe(me);

      const nodesData = await hubRequest('/hub/nodes').catch(() => ({ nodes: [] }));
      const cleanNodes = (nodesData.nodes || []).map(sanitizeNode).filter(Boolean);
      const targetNodeId = resolveInitialActiveNodeId(me.user.id, cleanNodes);
      if (targetNodeId) {
        window.SummonLiteScope?.setActiveNodeForUser?.(me.user.id, targetNodeId);
      }

      // First boot after externally restored OS keychain session where boot.userId was null:
      // reload once so synchronous localStorage readers (homeOrg, uiPrefs) read the user-scoped namespace.
      if (!boot.userId) {
        window.SummonLiteScope?.beginReloadTransition?.({ userId: me.user.id, nodeId: targetNodeId });
        return new Promise(() => {});
      }

      window.SummonLiteScope?.lockScope?.({ userId: me.user.id, nodeId: targetNodeId });
      hub.nodes = cleanNodes;
      hub.activeNodeId = targetNodeId;
      hub.filterNodeId = targetNodeId || 'all';
      hub.initialized = true;
      connectEvents();
      return { ready: true, activeNodeId: hub.activeNodeId };
    } catch (error) {
      // Never fall back to 'local' mode in Lite.
      hub.mode = 'hub';
      hub.hubError = error?.message || '无法连接中枢服务器';
      hub.initialized = true;
      if (boot.userId) {
        // Keep cached workspace & drafts accessible offline while waiting for Hub network recovery.
        hub.activeNodeId = boot.nodeId;
        hub.filterNodeId = boot.nodeId || 'all';
        scheduleHubInitRetry();
        return { ready: true, activeNodeId: hub.activeNodeId };
      }
      openAuthOverlay({ mode: 'login', initialError: hub.hubError });
      return { ready: false, requiresAuth: true };
    }
  }

  async function switchNode(nodeId) {
    if (!nodeId || nodeId === hub.activeNodeId || !hub.user?.id) return false;
    const node = nodeById(nodeId);
    if (!node || !node.online) {
      hub.callbacks?.toast?.('该工作电脑当前离线，暂无法切换', true);
      return false;
    }
    if (!await flushSession(true)) return false;
    teardown();
    window.SummonLiteScope?.setActiveNodeForUser?.(hub.user.id, nodeId);
    window.SummonLiteScope?.beginReloadTransition?.({ userId: hub.user.id, nodeId });
    return true;
  }

  async function switchNodeAndSelectRoom(nodeId, roomId, { highlightMessageId = null } = {}) {
    if (!nodeId || nodeId === hub.activeNodeId || !hub.user?.id) return false;
    const node = nodeById(nodeId);
    if (!node || !node.online) {
      hub.callbacks?.toast?.('该工作电脑当前离线，暂无法切换', true);
      return false;
    }
    if (!await flushSession(true)) return false;
    teardown();
    if (roomId) {
      window.SummonLiteScope?.setPendingRoomJump?.(hub.user.id, nodeId, { roomId, highlightMessageId });
    }
    window.SummonLiteScope?.setActiveNodeForUser?.(hub.user.id, nodeId);
    window.SummonLiteScope?.beginReloadTransition?.({ userId: hub.user.id, nodeId });
    return true;
  }

  function setFilterNode(nodeId) {
    const next = nodeId || hub.activeNodeId || 'all';
    hub.filterNodeId = next;
    if (next === 'all') {
      for (const n of onlineNodes()) {
        if (n.id !== hub.activeNodeId && !hub.nodeSnapshots.has(n.id)) {
          void fetchRemoteNodeSnapshot(n.id);
        }
      }
    }
    hub.callbacks?.onNodesUpdated?.();
  }

  function mixedRooms(activeRooms = [], { includeArchived = false, activeArchived = [], includeShelved = false, activeShelved = [] } = {}) {
    if (!hub.nodes.length) return [];
    const results = [];
    for (const node of hub.nodes) {
      const isCurrent = node.id === hub.activeNodeId;
      // Always include the pinned active node (even when offline so cached rooms remain accessible),
      // plus any other online nodes when viewing 'all'.
      if (!isCurrent && !node.online) continue;
      if (hub.filterNodeId && hub.filterNodeId !== 'all' && hub.filterNodeId !== node.id) continue;
      let list;
      if (isCurrent) {
        list = includeArchived ? activeArchived : (includeShelved ? activeShelved : activeRooms);
      } else {
        const snap = hub.nodeSnapshots.get(node.id);
        list = snap ? (includeArchived ? snap.archivedRooms : (includeShelved ? (snap.shelvedRooms || []) : snap.rooms)) : [];
      }
      for (const room of list || []) {
        results.push({
          ...room,
          _nodeId: node.id,
          _nodeName: node.name || node.hostname || '远程电脑',
          _isLocal: false,
        });
      }
    }
    return results;
  }

  function botsForNode(nodeId, activeBots = []) {
    if (!nodeId || nodeId === hub.activeNodeId) return activeBots;
    return hub.nodeSnapshots.get(nodeId)?.bots || [];
  }

  function closeAuthOverlay() {
    hub.authScreenOpen = false;
    document.getElementById('summon-hub-auth-overlay')?.remove();
  }

  function openAuthOverlay({ mode = 'login', initialError = '' } = {}) {
    hub.authScreenOpen = true;
    hub.authMode = mode;
    let root = document.getElementById('summon-hub-auth-overlay');
    if (!root) {
      root = document.createElement('div');
      root.id = 'summon-hub-auth-overlay';
      root.className = 'hub-auth-overlay';
      document.body.appendChild(root);
    }
    const isReg = mode === 'register';
    root.innerHTML = `<div class="hub-auth-card" role="dialog" aria-modal="true" aria-label="${isReg ? '注册 Summon Bot 账号' : '登录 Summon Bot Lite'}">
      <div class="hub-auth-head">
        <div>
          <h1>Summon Bot Lite</h1>
          <p>登录中枢账号，连接并操控你名下的在线工作电脑。</p>
        </div>
        <button type="button" class="secondary-button small-button lite-update-entry" data-action="open-settings" data-tab="updates">检查更新</button>
      </div>
      <div class="hub-auth-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${!isReg}" class="${!isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="login">账号登录</button>
        <button type="button" role="tab" aria-selected="${isReg}" class="${isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="register">邀请码注册</button>
      </div>
      <form class="hub-auth-form" id="hub-auth-form">
        ${isReg ? `<label class="hub-field"><span>邀请码</span><input name="inviteCode" required autocomplete="off" placeholder="例如 SUMMON-XXXX-XXXX-XXXX"></label>` : ''}
        <label class="hub-field"><span>用户名</span><input name="username" required autocomplete="username" placeholder="2–32 位字母或数字"></label>
        ${isReg ? `<label class="hub-field"><span>显示名称（可选）</span><input name="displayName" autocomplete="name" placeholder="你的昵称"></label>` : ''}
        <label class="hub-field"><span>密码</span><input name="password" type="password" required autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="${isReg ? '至少 8 位密码' : '输入密码'}"></label>
        <p class="hub-auth-error" id="hub-auth-error" role="alert" ${initialError ? '' : 'hidden'}>${esc(initialError)}</p>
        <button type="submit" class="primary-button hub-auth-submit">${isReg ? '注册并连接' : '登录'}</button>
      </form>
    </div>`;

    const form = root.querySelector('#hub-auth-form');
    form.onsubmit = async event => {
      event.preventDefault();
      const errEl = root.querySelector('#hub-auth-error');
      const submitBtn = root.querySelector('.hub-auth-submit');
      errEl.hidden = true;
      submitBtn.disabled = true;
      const fd = new FormData(form);
      const payload = Object.fromEntries(fd.entries());
      try {
        const endpoint = isReg ? '/hub/auth/register' : '/hub/auth/login';
        const res = await hubRequest(endpoint, 'POST', payload, { authEndpoint: true });
        await applyAuthResult(res);
      } catch (error) {
        errEl.textContent = error.message || '登录失败，请检查账号信息或网络连接后重试';
        errEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    };
  }

  async function applyAuthResult(res) {
    const user = res?.user;
    if (!user?.id) {
      throw new Error('中枢未返回有效的账户会话');
    }
    await flushSession();
    teardown();
    const rememberedNode = window.SummonLiteScope?.getActiveNodeForUser?.(user.id) || null;
    window.SummonLiteScope?.beginReloadTransition?.({ userId: user.id, nodeId: rememberedNode });
  }

  function renderNodeFilterBar() {
    if (!hub.authenticated) return '';
    const online = onlineNodes();
    const offline = offlineNodes();
    const total = hub.nodes.length;

    // Single online machine: direct reach with zero extra strip clutter.
    if (total <= 1 && !offline.length) return '';

    const pills = [];
    if (online.length > 1) {
      pills.push(`<button type="button" class="hub-node-pill ${hub.filterNodeId === 'all' ? 'active' : ''}" data-hub-action="filter-node" data-node-id="all" title="合并浏览全部在线工作电脑的群聊">全部 <span class="hub-pill-count">${online.length}</span></button>`);
    }

    for (const n of hub.nodes) {
      const isCurrent = n.id === hub.activeNodeId;
      if (isCurrent) {
        const selected = hub.filterNodeId !== 'all';
        pills.push(`<button type="button" class="hub-node-pill ${selected ? 'active' : ''} ${!n.online ? 'is-offline is-current-offline' : ''}" data-hub-action="filter-node" data-node-id="${esc(n.id)}" title="${esc(n.online ? `当前工作电脑：${n.hostname || n.name}` : `当前工作电脑「${n.name}」离线，正在等待恢复连接`)}"><i class="hub-dot ${n.online ? 'is-online' : 'is-offline'}"></i><span>${esc(n.name)}</span>${!n.online ? '<em>离线 · 等待恢复</em>' : ''}</button>`);
      } else if (n.online) {
        pills.push(`<button type="button" class="hub-node-pill" data-hub-action="switch-node" data-node-id="${esc(n.id)}" title="切换到工作电脑「${esc(n.name)}」"><i class="hub-dot is-online"></i><span>${esc(n.name)}</span></button>`);
      } else {
        pills.push(`<button type="button" class="hub-node-pill is-offline" data-action="open-settings" data-tab="connection" title="离线电脑 · 点击可在连接设置中管理"><i class="hub-dot is-offline"></i><span>${esc(n.name)}</span><em>离线</em></button>`);
      }
    }
    return `<div class="hub-node-strip" role="tablist" aria-label="工作电脑节点">${pills.join('')}</div>`;
  }

  function renderNoOnlineNodesEmpty() {
    const current = activeNode();
    const otherOnline = onlineNodes().filter(n => n.id !== hub.activeNodeId);
    const offline = offlineNodes();

    if (current && !current.online) {
      return `<div class="hub-empty-online">
        <div class="hub-empty-card">
          <h2>正在等待「${esc(nodeLabel(current.id))}」恢复在线</h2>
          <p>当前选定的工作电脑处于离线状态，Lite 不会自动改投到其他电脑。该工作电脑恢复运行并连上中枢后，这里会自动接续会话。</p>
          ${otherOnline.length ? `<div class="hub-empty-switch-list">${otherOnline.map(n => `<button type="button" class="primary-button small-button" data-hub-action="switch-node" data-node-id="${esc(n.id)}">切换到「${esc(n.name)}」</button>`).join('')}</div>` : ''}
          <div class="hub-empty-actions">
            <button type="button" class="secondary-button" data-hub-action="refresh-nodes">重新检查</button>
            <button type="button" class="secondary-button" data-action="open-settings" data-tab="connection">连接设置</button>
            <button type="button" class="secondary-button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>
          </div>
        </div>
      </div>`;
    }

    return `<div class="hub-empty-online">
      <div class="hub-empty-card">
        <h2>${offline.length ? '已绑定的工作电脑当前离线' : '当前账号暂无已绑定工作电脑'}</h2>
        <p>${offline.length
          ? `已绑定 ${offline.length} 台工作电脑，目前均处于离线状态。待工作电脑上线后会自动连接。`
          : '请在你的远端工作电脑上登录同一 Summon Bot 账号，上线后即可在此直接连接。'}</p>
        ${offline.length ? `<div class="hub-empty-nodes">${offline.map(n => `<span class="hub-node-pill is-offline"><i class="hub-dot is-offline"></i>${esc(n.name)} · 离线</span>`).join('')}</div>` : ''}
        <div class="hub-empty-actions">
          <button type="button" class="primary-button" data-hub-action="refresh-nodes">重新检查</button>
          <button type="button" class="secondary-button" data-action="open-settings" data-tab="connection">账号与连接设置</button>
          <button type="button" class="secondary-button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>
        </div>
      </div>
    </div>`;
  }

  function renderHubSettingsSection() {
    const online = onlineNodes();
    const isAdmin = hub.user?.role === 'admin';
    const accountCard = hub.authenticated && hub.user
      ? `<div class="settings-section">
          <h3 class="settings-group-label">中枢账号与远程互联</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>${esc(hub.user.displayName || hub.user.username)} <span class="settings-pill">${hub.user.role === 'admin' ? '管理员' : '成员'}</span></strong>
                <small><i class="settings-status-dot ${hub.sseConnected ? 'is-ok' : 'is-warn'}" aria-hidden="true"></i>@${esc(hub.user.username)} · ${hub.sseConnected ? '云端中枢实时流已连接' : '正在重连云端中枢'}</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="secondary-button small-button" data-hub-action="refresh-nodes">刷新节点</button>
                <button type="button" class="secondary-button small-button" data-hub-action="logout">退出账号</button>
              </div>
            </div>
          </div>
        </div>`
      : `<div class="settings-section">
          <h3 class="settings-group-label">中枢账号</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>尚未登录云端中枢</strong>
                <small>登录账号后即可连接你名下的远程工作电脑</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="primary-button small-button" data-hub-action="open-login">登录 / 注册</button>
              </div>
            </div>
          </div>
        </div>`;

    const nodesCard = `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">远程工作电脑节点（${online.length} 台在线 / 共 ${hub.nodes.length} 台）</h3>
      </div>
      <div class="settings-card">
        ${hub.nodes.length ? hub.nodes.map(n => `<div class="settings-row">
          <div class="settings-row-copy">
            <strong><i class="hub-dot ${n.online ? 'is-online' : 'is-offline'}"></i> ${esc(n.name)}${n.id === hub.activeNodeId ? ` <span class="settings-pill">${n.online ? '当前连接' : '当前目标 · 等待恢复'}</span>` : ''}</strong>
            <small>${n.online ? '在线' : '离线'}${n.hostname ? ' · ' + esc(n.hostname) : ''}${n.platform && n.platform !== 'unknown' ? ' · ' + esc(n.platform) : ''}</small>
          </div>
          <div class="settings-row-actions">
            ${n.online && n.id !== hub.activeNodeId ? `<button type="button" class="secondary-button small-button" data-hub-action="switch-node" data-node-id="${esc(n.id)}">切换到此电脑</button>` : ''}
            <button type="button" class="text-button" data-hub-action="rename-node" data-node-id="${esc(n.id)}">改名</button>
            ${hub.authenticated ? `<button type="button" class="text-button danger-text" data-hub-action="delete-node" data-node-id="${esc(n.id)}">解绑</button>` : ''}
          </div>
        </div>`).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>暂无已绑定的远程工作电脑</strong></div></div>'}
      </div>
    </div>`;

    const invitesCard = isAdmin ? `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">试用邀请码（管理员）</h3>
        <button type="button" class="primary-button small-button" data-hub-action="create-invite">生成邀请码</button>
      </div>
      <div class="settings-card">
        ${hub.invites.length ? hub.invites.slice(0, 15).map(inv => {
          const exhausted = inv.revoked || inv.used_count >= inv.max_uses;
          return `<div class="settings-row">
            <div class="settings-row-copy">
              <strong><code>${esc(inv.code)}</code> <span class="settings-pill">${inv.used_count}/${inv.max_uses}</span>${exhausted ? ' <span class="settings-pill">已失效</span>' : ''}</strong>
              <small>${esc(inv.note || '普通试用邀请码')}</small>
            </div>
            <div class="settings-row-actions">
              ${!exhausted ? `<button type="button" class="secondary-button small-button" data-hub-action="copy-invite" data-code="${esc(inv.code)}">复制</button>` : ''}
              ${!inv.revoked ? `<button type="button" class="text-button danger-text" data-hub-action="revoke-invite" data-code="${esc(inv.code)}">作废</button>` : ''}
            </div>
          </div>`;
        }).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>点击右上角「生成邀请码」即可分发给试用用户</strong></div></div>'}
      </div>
    </div>` : '';

    return accountCard + nodesCard + invitesCard;
  }

  async function loadInvites() {
    if (!hub.authenticated || hub.user?.role !== 'admin') return;
    try {
      const data = await hubRequest('/hub/admin/invites');
      hub.invites = data.invites || [];
      hub.invitesLoaded = true;
      hub.callbacks?.onNodesUpdated?.();
    } catch {}
  }

  let logoutBusy = false;

  function closeLogoutErrorOverlay() {
    document.getElementById('summon-hub-logout-error-overlay')?.remove();
  }

  function openLogoutErrorOverlay(detailMessage) {
    let root = document.getElementById('summon-hub-logout-error-overlay');
    if (!root) {
      root = document.createElement('div');
      root.id = 'summon-hub-logout-error-overlay';
      root.className = 'hub-auth-overlay';
      document.body.appendChild(root);
    }
    const detail = String(detailMessage || '未能删除本机登录凭据，请检查系统凭据存储权限后重试。').trim();
    root.innerHTML = `<div class="hub-auth-card" role="alertdialog" aria-modal="true" aria-label="本机退出未完成">
      <div class="hub-auth-head">
        <div>
          <h1>本机退出未完成</h1>
          <p>${esc(detail)}</p>
        </div>
      </div>
      <div class="lite-preview-actions" style="justify-content:flex-end;margin-top:18px">
        <button type="button" class="secondary-button" data-hub-action="dismiss-logout-error">暂不退出</button>
        <button type="button" class="primary-button" data-hub-action="logout">重试退出</button>
      </div>
    </div>`;
  }

  async function logoutAccount() {
    if (logoutBusy || window.SummonLiteScope?.isFreezing?.()) return false;
    logoutBusy = true;
    for (const b of document.querySelectorAll('[data-hub-action="logout"]')) b.disabled = true;
    try {
      await flushSession();
      let res;
      try {
        res = await fetch('/hub/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{}',
          cache: 'no-store',
        });
      } catch (err) {
        const msg = err?.message ? `本机退出未完成：${err.message}` : '本机退出未完成：无法确认本机登录凭据是否已清除，请重试。';
        openLogoutErrorOverlay(msg);
        hub.callbacks?.toast?.(msg, true);
        return false;
      }

      const data = await res.json().catch(() => ({}));
      const localCleared = res.headers?.get?.('X-Summon-Lite-Local-Cleared') === '1';

      if (localCleared) {
        closeLogoutErrorOverlay();
        teardown();
        window.SummonLiteScope?.beginReloadTransition?.({ userId: null, nodeId: null });
        return true;
      }

      const rawError = typeof data?.error === 'string' ? data.error.trim() : '';
      const msg = rawError
        ? (rawError.includes('本机退出未完成') ? rawError : `本机退出未完成：${rawError}`)
        : `本机退出未完成（HTTP ${res.status}）：未收到本机凭据清除确认，请重试。`;
      openLogoutErrorOverlay(msg);
      hub.callbacks?.toast?.(msg, true);
      return false;
    } finally {
      logoutBusy = false;
      if (!window.SummonLiteScope?.isFreezing?.()) {
        for (const b of document.querySelectorAll('[data-hub-action="logout"]')) b.disabled = false;
      }
    }
  }

  document.addEventListener('click', async event => {
    const btn = event.target.closest('[data-hub-action]');
    if (!btn) return;
    const action = btn.dataset.hubAction;
    if (action === 'auth-tab') return openAuthOverlay({ mode: btn.dataset.mode });
    if (action === 'open-login') return openAuthOverlay({ mode: 'login' });
    if (action === 'filter-node') return setFilterNode(btn.dataset.nodeId);
    if (action === 'switch-node') return void switchNode(btn.dataset.nodeId);
    if (action === 'refresh-nodes') {
      await refreshNodes();
      if (hub.authenticated && !window.SummonLiteScope?.isFreezing?.() && !sseReconnecting && isCurrentSseClosed()) {
        sseRetryDelay = 0;
        connectEvents({ fromReconnect: true });
      }
      hub.callbacks?.toast?.('节点状态已刷新');
      return;
    }
    if (action === 'dismiss-logout-error') {
      closeLogoutErrorOverlay();
      return;
    }
    if (action === 'logout') {
      await logoutAccount();
      return;
    }
    if (action === 'rename-node') {
      const id = btn.dataset.nodeId;
      const current = nodeById(id);
      const nextName = prompt('输入新的电脑名称：', current?.name || '');
      if (!nextName || !nextName.trim()) return;
      try {
        await hubRequest(`/hub/nodes/${encodeURIComponent(id)}`, 'PATCH', { name: nextName.trim() });
        await refreshNodes();
        hub.callbacks?.toast?.('电脑名称已更新');
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'delete-node') {
      const id = btn.dataset.nodeId;
      const current = nodeById(id);
      if (!confirm(`确定解绑电脑「${current?.name || id}」吗？该电脑本地聊天记录不会被删除，只是从云端中枢移除。`)) return;
      try {
        await hubRequest(`/hub/nodes/${encodeURIComponent(id)}`, 'DELETE');
        await refreshNodes();
        hub.callbacks?.toast?.('已解绑节点');
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'create-invite') {
      const note = prompt('邀请码备注（可选，例如：朋友试用）：', '') ?? '';
      try {
        const res = await hubRequest('/hub/admin/invites', 'POST', { maxUses: 1, days: 30, note });
        await loadInvites();
        if (res.invite?.code) {
          try { await navigator.clipboard.writeText(res.invite.code); hub.callbacks?.toast?.(`已生成并复制邀请码：${res.invite.code}`); }
          catch { hub.callbacks?.toast?.(`已生成邀请码：${res.invite.code}`); }
        }
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'copy-invite') {
      const code = btn.dataset.code;
      try { await navigator.clipboard.writeText(code); hub.callbacks?.toast?.(`已复制：${code}`); }
      catch { hub.callbacks?.toast?.(code); }
      return;
    }
    if (action === 'revoke-invite') {
      const code = btn.dataset.code;
      try {
        await hubRequest(`/hub/admin/invites/${encodeURIComponent(code)}`, 'DELETE');
        await loadInvites();
        hub.callbacks?.toast?.('邀请码已作废');
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
    }
  });

  async function updateProfile(displayName) {
    const res = await hubRequest('/hub/auth/profile', 'PUT', { displayName });
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  async function uploadAvatar(dataUrl) {
    const res = await hubRequest('/hub/auth/avatar', 'PUT', { dataUrl });
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  async function clearAvatar() {
    const res = await hubRequest('/hub/auth/avatar', 'DELETE');
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  window.addEventListener?.('online', () => {
    if (window.SummonLiteScope?.isFreezing?.()) return;
    if (!hub.authenticated) {
      if (!hub.authScreenOpen) void retryHubSessionIfNeeded();
      return;
    }
    if (isCurrentSseClosed()) {
      clearSseReconnectTimer();
      sseRetryDelay = 0;
      scheduleClosedSseReconnect(0);
    }
  });

  window.SummonHub = Object.freeze({
    state: hub,
    init,
    teardown,
    apiPath,
    activeNode,
    activeNodeOnline,
    offlineNotice,
    onlineNodes,
    offlineNodes,
    nodeById,
    nodeLabel,
    switchNode,
    switchNodeAndSelectRoom,
    handleUnauthorized,
    setFilterNode,
    refreshNodes,
    syncActiveSnapshot,
    mixedRooms,
    botsForNode,
    openAuthOverlay,
    closeAuthOverlay,
    applyAuthResult,
    logout: logoutAccount,
    updateProfile,
    uploadAvatar,
    clearAvatar,
    renderNodeFilterBar,
    renderNoOnlineNodesEmpty,
    renderHubSettingsSection,
    loadInvites,
  });
})();
