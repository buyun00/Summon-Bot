export const hub = {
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

export const retry = { initRetryTimer: null, sseRetryTimer: null, sseRetryDelay: 0 };

export function sseClosedConstant() {
  return typeof EventSource !== 'undefined' && typeof EventSource.CLOSED === 'number'
    ? EventSource.CLOSED
    : 2;
}

export function isCurrentSseClosed() {
  return !hub.sse || hub.sse.readyState === sseClosedConstant();
}

export function clearSseReconnectTimer() {
  if (retry.sseRetryTimer) {
    clearTimeout(retry.sseRetryTimer);
    retry.sseRetryTimer = null;
  }
}

export function teardown() {
  clearSseReconnectTimer();
  retry.sseRetryDelay = 0;
  if (retry.initRetryTimer) {
    clearTimeout(retry.initRetryTimer);
    retry.initRetryTimer = null;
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

export async function flushSession(switching = false) {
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

export async function handleUnauthorized() {
  if (!hub.authenticated && hub.authScreenOpen) return;
  if (window.SummonLiteScope?.isFreezing?.()) return;
  await flushSession();
  teardown();
  window.SummonLiteScope?.beginReloadTransition?.({ userId: null, nodeId: null });
}

export async function hubRequest(path, method = 'GET', body, { authEndpoint = false } = {}) {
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
