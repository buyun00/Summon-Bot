import { activeNodeId } from '../state.js';

// In-memory canvas directory cache & live iframe registry per node+room
export const catalogCache = new Map(); // cacheKey -> { checkedAt, loading, files: [{name,path,mtime,size}], history: [{name,path,mtime}], error }
export const activeMounts = new Map(); // cacheKey -> { gen, nodeGen, iframe, port, port2, portTransferred, pendingHtml, mountId, file, timer, controller, roomId, nodeId, loading, ready, failed }
export const viewModeByRoom = new Map(); // cacheKey -> { mode: 'chat'|'canvas', file: string, crashNotice?: string, updateAvailable?: {file,mtime,size} }
export const pendingCanvasSendByRoom = new Map(); // cacheKey -> { id, roomId, nodeId, text, targetBotId, targetName, compact, resolve, reject }

export function cacheKeyOf(roomId, nodeId = activeNodeId()) {
  return `${nodeId || 'local'}::${roomId || ''}`;
}

export function collectThemeSnapshot() {
  const dark = document.documentElement.classList.contains('dark');
  const style = getComputedStyle(document.documentElement);
  const pick = name => style.getPropertyValue(name).trim();
  const vars = {};
  for (const name of ['--bg', '--surface', '--ink', '--ink-2', '--muted', '--faint', '--line', '--accent', '--hover']) {
    const val = pick(name);
    if (val) vars[name] = val;
  }
  return { dark, vars };
}

export function clearPendingCanvasSend(key, reason = '已取消发送') {
  const pending = pendingCanvasSendByRoom.get(key);
  if (!pending) return;
  pendingCanvasSendByRoom.delete(key);
  try { pending.reject(new Error(reason)); } catch {}
}
