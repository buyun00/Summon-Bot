import { hub, teardown, flushSession } from './lite-transport.js';

const PROTOCOL_VERSION = 3;
const VALID_NODE_ID_RE = /^[A-Za-z0-9-]+$/;

export function sanitizeNode(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !VALID_NODE_ID_RE.test(raw.id)) return null;
  return { ...raw, isLocal: false, online: Boolean(raw.online) };
}

export function onlineNodes() {
  return hub.nodes.filter(n => n.online);
}

export function offlineNodes() {
  return hub.nodes.filter(n => !n.online);
}

export function nodeById(id) {
  return hub.nodes.find(n => n.id === id) || null;
}

export function activeNode() {
  return hub.activeNodeId ? nodeById(hub.activeNodeId) : null;
}

export function activeNodeOnline() {
  return Boolean(activeNode()?.online);
}

export function nodeLabel(id) {
  const n = nodeById(id);
  if (!n) return '';
  return n.name || n.hostname || '远程电脑';
}

export function offlineNotice() {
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

export function apiPath(path, nodeId = hub.activeNodeId) {
  if (typeof path !== 'string') return path;
  if (!path.startsWith('/api/')) return path;
  const targetId = typeof nodeId === 'string' && VALID_NODE_ID_RE.test(nodeId) ? nodeId : '';
  if (!targetId) return '/api/__lite_no_active_node__';
  return `/nodes/${encodeURIComponent(targetId)}${path}`;
}

export function resolveInitialActiveNodeId(userId, list) {
  if (!Array.isArray(list) || !list.length) return null;
  // Single bound work computer: reach it directly (whether online or waiting for recovery).
  if (list.length === 1) return list[0].id;
  // Multiple bound computers: stick to the account's remembered work computer even if offline (no auto-reroute).
  const saved = window.SummonLiteScope?.getActiveNodeForUser?.(userId);
  if (saved && list.some(n => n.id === saved)) return saved;
  return list.find(n => n.online)?.id || list[0]?.id || null;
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

export function scheduleRemoteNodeRefresh(nodeId) {
  if (!nodeId || nodeId === hub.activeNodeId || hub.filterNodeId !== 'all') return;
  if (hub.remoteTimers.has(nodeId)) return;
  const timer = setTimeout(() => {
    hub.remoteTimers.delete(nodeId);
    void fetchRemoteNodeSnapshot(nodeId);
  }, 450);
  hub.remoteTimers.set(nodeId, timer);
}

export function syncActiveSnapshot(state) {
  if (!hub.activeNodeId || !state) return;
  hub.nodeSnapshots.set(hub.activeNodeId, {
    rooms: Array.isArray(state.rooms) ? state.rooms : [],
    shelvedRooms: Array.isArray(state.shelvedRooms) ? state.shelvedRooms : [],
    archivedRooms: Array.isArray(state.archivedRooms) ? state.archivedRooms : [],
    bots: Array.isArray(state.bots) ? state.bots : [],
    updatedAt: Date.now(),
  });
}

export async function applyNodes(rawList, refreshOnline = false) {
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

export function upsertNode(node) {
  const clean = sanitizeNode(node);
  if (!clean) return;
  const idx = hub.nodes.findIndex(n => n.id === clean.id);
  const next = [...hub.nodes];
  if (idx >= 0) next[idx] = { ...next[idx], ...clean };
  else next.push(clean);
  void applyNodes(next);
}

export async function switchNode(nodeId) {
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

export async function switchNodeAndSelectRoom(nodeId, roomId, { highlightMessageId = null } = {}) {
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

export function setFilterNode(nodeId) {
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

export function mixedRooms(activeRooms = [], { includeArchived = false, activeArchived = [], includeShelved = false, activeShelved = [] } = {}) {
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

export function botsForNode(nodeId, activeBots = []) {
  if (!nodeId || nodeId === hub.activeNodeId) return activeBots;
  return hub.nodeSnapshots.get(nodeId)?.bots || [];
}
