import { api, syncActiveView } from './commands.js';
import { $, $$ } from './dom.js';
import { persistClientSession } from './session.js';
import { ui } from './state.js';
import { tickLiveWorkTimers } from './work-band.js';

// --- Client Presence Transition Reporter (Nerve B & Active-Room APNs Suppression) ---
const PRESENCE_DEVICE_KEY = 'summon:presence-device-id:v1';
const PRESENCE_HIDDEN_KEY = 'summon:presence-last-hidden:v1';
const PRESENCE_ROOM_OPENED_KEY = 'summon:presence-room-opened:v1';
const PRESENCE_AWAY_RETURN_MS = 15 * 60 * 1000;
const PRESENCE_IDLE_GAP_MS = 150 * 1000;
const PRESENCE_USER_IDLE_MS = 5 * 60 * 1000;
const PRESENCE_ROOM_REENTRY_MS = 12 * 3600 * 1000;
let presenceIdleTimer = null;
let presenceLastFocusReturnAt = 0;
let desktopWindowActive = true;
let desktopWindowOccluded = false;
let lastWindowOccluded = false;
let presenceLastInteractionAt = Date.now();
let presenceReportedIdle = false;
export function isWindowOccluded() {
  return Boolean(document.hidden || desktopWindowOccluded);
}
export function isPresenceWindowFocused() {
  return desktopWindowActive && !isWindowOccluded() && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
}
function isPresenceActivelyViewing() {
  return isPresenceWindowFocused() && (Date.now() - presenceLastInteractionAt < PRESENCE_USER_IDLE_MS);
}
function notePresenceInteraction() {
  const now = Date.now();
  if (now - presenceLastInteractionAt < 5000 && !presenceReportedIdle) return;
  presenceLastInteractionAt = now;
  if (presenceReportedIdle && isPresenceWindowFocused()) {
    presenceReportedIdle = false;
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  }
}
function presenceDeviceId() {
  try {
    let id = localStorage.getItem(PRESENCE_DEVICE_KEY);
    if (!id) {
      id = `web-${crypto?.randomUUID?.() || Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(PRESENCE_DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'web-ephemeral';
  }
}
function readRoomOpenedMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESENCE_ROOM_OPENED_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}
function saveRoomOpenedAt(roomId, ts = Date.now()) {
  if (!roomId) return;
  try {
    const map = readRoomOpenedMap();
    map[roomId] = ts;
    localStorage.setItem(PRESENCE_ROOM_OPENED_KEY, JSON.stringify(map));
  } catch {}
}
let composingActiveRoomId = null;
let composingLastSentAt = 0;
let composingStopTimer = null;
const COMPOSING_RENEW_MS = 5_000;
const VISIBILITY_QUEUE_KEY = 'summon:pending-visibility:v1';
let visibilityFlushTimer = null;
const sentVisibilityKeys = new Set();

function reportPresenceTransition(type, { roomId = null, composing = undefined } = {}) {
  if (!ui.protocolReady || navigator.onLine === false) return;
  const activeRoomId = type !== 'hidden' && isPresenceActivelyViewing() && ui.view === 'chat' && !ui.creatingRoom
    ? (roomId || ui.roomId || null)
    : null;
  const payload = {
    type,
    device_id: presenceDeviceId(),
    active_room_id: activeRoomId,
    ...(roomId ? { room_id: roomId } : (activeRoomId ? { room_id: activeRoomId } : {})),
    ...(composing !== undefined ? { composing: Boolean(composing) } : {}),
  };
  void api('/api/presence/transition', 'POST', payload).catch(() => {});
}
export function reportComposingSignal(roomId, active) {
  if (!roomId || !ui.protocolReady || navigator.onLine === false) return;
  const now = Date.now();
  if (active) {
    if (composingStopTimer) { clearTimeout(composingStopTimer); composingStopTimer = null; }
    if (composingActiveRoomId !== roomId || now - composingLastSentAt >= COMPOSING_RENEW_MS) {
      composingActiveRoomId = roomId;
      composingLastSentAt = now;
      reportPresenceTransition('heartbeat', { roomId, composing: true });
    }
    composingStopTimer = setTimeout(() => {
      composingStopTimer = null;
      if (composingActiveRoomId === roomId) {
        composingActiveRoomId = null;
        reportPresenceTransition('heartbeat', { roomId, composing: false });
      }
    }, 8_000);
  } else if (composingActiveRoomId === roomId || !roomId) {
    if (composingStopTimer) { clearTimeout(composingStopTimer); composingStopTimer = null; }
    const targetRoom = composingActiveRoomId || roomId;
    composingActiveRoomId = null;
    if (targetRoom) reportPresenceTransition('heartbeat', { roomId: targetRoom, composing: false });
  }
}
export function readPendingVisibilityMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(VISIBILITY_QUEUE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function savePendingVisibilityMap(map) {
  try { localStorage.setItem(VISIBILITY_QUEUE_KEY, JSON.stringify(map)); } catch {}
}
function collectVisibleDeliveryResults(roomId) {
  const results = [];
  const scroller = $('.messages');
  if (!scroller || !roomId || isWindowOccluded() || ui.messagesRoomId !== roomId) return results;
  const viewRect = scroller.getBoundingClientRect();
  if (viewRect.height <= 0) return results;
  const isNodeVisible = node => {
    const rect = node.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > viewRect.top + 8 && rect.top < viewRect.bottom - 8;
  };
  for (const node of $$('[data-result-id], [data-result-items]', scroller)) {
    const foldParent = node.closest('details.bubble-fold');
    if (foldParent && !foldParent.open) continue; // Unexpanded fold items never count as displayed!
    if (!isNodeVisible(node)) continue;
    if (node.dataset.resultItems) {
      try {
        const parsed = JSON.parse(node.dataset.resultItems);
        if (Array.isArray(parsed)) {
          for (const it of parsed) {
            if (it?.result_id) results.push({ result_id: String(it.result_id), result_revision: Number(it.result_revision || 1), room_id: roomId });
          }
        }
      } catch {}
    }
    const result_id = node.dataset.resultId;
    const result_revision = Number(node.dataset.resultRevision || 1);
    if (result_id) results.push({ result_id, result_revision, room_id: roomId });
  }
  return results;
}
export function scheduleVisibilitySnapshot(roomId = ui.roomId) {
  if (!roomId || ui.view !== 'chat' || isWindowOccluded()) return;
  if (visibilityFlushTimer) clearTimeout(visibilityFlushTimer);
  visibilityFlushTimer = setTimeout(() => {
    visibilityFlushTimer = null;
    if (isWindowOccluded()) return;
    void flushVisibilitySnapshot(roomId);
  }, 800);
}
export async function flushVisibilitySnapshot(roomId = ui.roomId) {
  if (!roomId || !ui.protocolReady) return;
  const occludedNow = isWindowOccluded();
  const isCurrentRoomLoaded = !occludedNow && ui.messagesRoomId === roomId;
  const visibleResults = isCurrentRoomLoaded ? collectVisibleDeliveryResults(roomId) : [];
  // CRITICAL: Only sample new DOM/sequence when NOT occluded and roomId matches the loaded room!
  // Already-queued offline results in localStorage can still flush safely.
  const lastSeq = isCurrentRoomLoaded ? (ui.messages.at(-1)?.sequence ?? null) : null;
  const pending = readPendingVisibilityMap();
  const bucket = pending[roomId] || { last_read_seq: 0, results: {} };
  if (Number.isSafeInteger(lastSeq) && lastSeq > (bucket.last_read_seq || 0)) bucket.last_read_seq = lastSeq;
  for (const item of visibleResults) {
    const k = `${item.result_id}:v${item.result_revision}`;
    if (!sentVisibilityKeys.has(`${roomId}:${k}`)) {
      bucket.results[k] = item;
    }
  }
  const unsentItems = Object.values(bucket.results || {});
  if (!unsentItems.length && !bucket.last_read_seq) return;
  if (navigator.onLine === false) {
    pending[roomId] = bucket;
    savePendingVisibilityMap(pending);
    return;
  }
  const chunk = unsentItems.slice(0, 64);
  try {
    await api('/api/delivery/visibility', 'POST', {
      device_id: presenceDeviceId(),
      room_id: roomId,
      ...(bucket.last_read_seq ? { last_read_seq: bucket.last_read_seq } : {}),
      visible_results: chunk,
    });
    const sentKeys = new Set();
    for (const item of chunk) {
      const k = `${item.result_id}:v${item.result_revision}`;
      sentKeys.add(k);
      sentVisibilityKeys.add(`${roomId}:${k}`);
    }
    const latestPending = readPendingVisibilityMap();
    const latestBucket = latestPending[roomId] || bucket;
    const remainingResults = {};
    for (const [k, v] of Object.entries(latestBucket.results || {})) {
      if (!sentKeys.has(k)) remainingResults[k] = v;
    }
    if (Object.keys(remainingResults).length) {
      latestPending[roomId] = { last_read_seq: 0, results: remainingResults };
      savePendingVisibilityMap(latestPending);
      scheduleVisibilitySnapshot(roomId);
    } else {
      delete latestPending[roomId];
      savePendingVisibilityMap(latestPending);
    }
  } catch {
    pending[roomId] = bucket;
    savePendingVisibilityMap(pending);
  }
}
function cancelIdleGapPresence() {
  if (presenceIdleTimer) { clearTimeout(presenceIdleTimer); presenceIdleTimer = null; }
}
export function scheduleIdleGapPresence(roomId) {
  cancelIdleGapPresence();
  if (document.hidden || !ui.protocolReady) return;
  presenceIdleTimer = setTimeout(() => {
    presenceIdleTimer = null;
    if (document.hidden || !ui.protocolReady) return;
    reportPresenceTransition('idle_gap', { roomId: roomId || ui.roomId });
  }, PRESENCE_IDLE_GAP_MS);
}
export function recordRoomOpenedPresence(roomId) {
  if (!roomId) return;
  if (composingActiveRoomId && composingActiveRoomId !== roomId) {
    reportComposingSignal(composingActiveRoomId, false);
  }
  const now = Date.now();
  const prev = Number(readRoomOpenedMap()[roomId] || 0);
  saveRoomOpenedAt(roomId, now);
  if (prev > 0 && now - prev >= PRESENCE_ROOM_REENTRY_MS) {
    reportPresenceTransition('room_entered', { roomId });
  } else {
    reportPresenceTransition('heartbeat', { roomId });
  }
  scheduleVisibilitySnapshot(roomId);
}
export function handleWindowPresenceChange(visible) {
  const now = Date.now();
  if (!visible) {
    cancelIdleGapPresence();
    reportComposingSignal(composingActiveRoomId, false);
    try { localStorage.setItem(PRESENCE_HIDDEN_KEY, String(now)); } catch {}
    reportPresenceTransition('hidden', { composing: false });
    return;
  }
  let hiddenAt = 0;
  try { hiddenAt = Number(localStorage.getItem(PRESENCE_HIDDEN_KEY) || 0); } catch {}
  if (hiddenAt > 0 && now - hiddenAt >= PRESENCE_AWAY_RETURN_MS && now - presenceLastFocusReturnAt >= 30_000) {
    presenceLastFocusReturnAt = now;
    reportPresenceTransition('focus_return', { roomId: ui.roomId });
  } else {
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  }
}

let lastPresenceActive;
function syncWindowActivity() {
  const focusedNow = isPresenceWindowFocused();
  const occludedNow = isWindowOccluded();
  const wasOccluded = lastWindowOccluded;
  lastWindowOccluded = occludedNow;
  document.documentElement.classList.toggle('summon-inactive', !focusedNow);
  document.documentElement.classList.toggle('summon-occluded', occludedNow);
  // Keep avatars 100% animated whenever the window is visible (even unfocused!);
  // pause only when genuinely occluded (minimized to taskbar, hidden in tray, or background browser tab).
  window.SummonAvatars?.setActive?.(!occludedNow);
  if (wasOccluded && !occludedNow && ui.view === 'chat' && ui.roomId) {
    scheduleVisibilitySnapshot(ui.roomId);
  }
  if (focusedNow !== lastPresenceActive) {
    lastPresenceActive = focusedNow;
    if (focusedNow) {
      tickLiveWorkTimers();
      syncActiveView();
      presenceLastInteractionAt = Date.now();
      presenceReportedIdle = false;
    } else {
      presenceReportedIdle = true;
    }
    handleWindowPresenceChange(focusedNow);
  }
}

function onPresenceHeartbeat() {
  if (!ui.protocolReady || navigator.onLine === false) return;
  if (isPresenceActivelyViewing()) {
    presenceReportedIdle = false;
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  } else if (!presenceReportedIdle) {
    presenceReportedIdle = true;
    reportPresenceTransition('hidden');
  }
}

export function installPresence() {
  lastPresenceActive = isPresenceWindowFocused();
  setInterval(onPresenceHeartbeat, 30000);
  document.addEventListener('toggle', event => {
    if (event.target?.matches?.('details.bubble-fold') && event.target.open && ui.roomId) {
      scheduleVisibilitySnapshot(ui.roomId);
    }
  }, true);
  document.addEventListener('input', event => {
    notePresenceInteraction();
    if (event.target?.id === 'message-input') cancelIdleGapPresence();
  });
  for (const evt of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'pointermove']) {
    window.addEventListener(evt, notePresenceInteraction, { passive: true });
  }
  window.addEventListener('blur', syncWindowActivity);
  window.addEventListener('focus', syncWindowActivity);
  document.addEventListener('visibilitychange', syncWindowActivity);
  window.SummonDesktop?.onWindowActive?.(active => { desktopWindowActive = Boolean(active); syncWindowActivity(); });
  window.SummonDesktop?.onWindowOccluded?.(occluded => { desktopWindowOccluded = Boolean(occluded); syncWindowActivity(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncActiveView(); else persistClientSession(); });
  syncWindowActivity();
}
