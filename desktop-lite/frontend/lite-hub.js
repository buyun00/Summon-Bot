import {
  retry, hub, isCurrentSseClosed, clearSseReconnectTimer, sseClosedConstant, hubRequest,
  handleUnauthorized, teardown,
} from './lite-transport.js';
import {
  applyNodes, upsertNode, scheduleRemoteNodeRefresh, sanitizeNode, resolveInitialActiveNodeId,
  activeNodeOnline, activeNode, setFilterNode, switchNode, nodeById, apiPath, offlineNotice,
  onlineNodes, offlineNodes, nodeLabel, switchNodeAndSelectRoom, syncActiveSnapshot, mixedRooms,
  botsForNode,
} from './lite-nodes.js';
import {
  openAuthOverlay, closeLogoutErrorOverlay, logoutAccount, loadInvites, closeAuthOverlay,
  applyAuthResult, updateProfile, uploadAvatar, clearAvatar,
} from './lite-account.js';
import { renderNodeFilterBar, renderNoOnlineNodesEmpty, renderHubSettingsSection } from './lite-hub-views.js';

let sseReconnecting = false;
let refreshNodesInFlight = null;

function scheduleClosedSseReconnect(overrideDelayMs = null) {
  if (retry.sseRetryTimer || !hub.authenticated || window.SummonLiteScope?.isFreezing?.()) return;
  if (!isCurrentSseClosed()) return;
  const delay = typeof overrideDelayMs === 'number'
    ? Math.max(0, overrideDelayMs)
    : (retry.sseRetryDelay = retry.sseRetryDelay ? Math.min(20000, retry.sseRetryDelay * 2) : 1500);
  retry.sseRetryTimer = setTimeout(async () => {
    retry.sseRetryTimer = null;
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
    retry.sseRetryDelay = 0;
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
  if (retry.initRetryTimer || hub.authenticated || hub.authScreenOpen) return;
  retry.initRetryTimer = setTimeout(() => {
    retry.initRetryTimer = null;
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
      retry.sseRetryDelay = 0;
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

window.addEventListener?.('online', () => {
  if (window.SummonLiteScope?.isFreezing?.()) return;
  if (!hub.authenticated) {
    if (!hub.authScreenOpen) void retryHubSessionIfNeeded();
    return;
  }
  if (isCurrentSseClosed()) {
    clearSseReconnectTimer();
    retry.sseRetryDelay = 0;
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
