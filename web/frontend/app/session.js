import { renderTopbar } from './commands.js';
import { attachmentUrl } from './media.js';
import { activeNodeId, composerKey, messageRef, newClientId, ui } from './state.js';

export const updateDraftKey = 'summon:update-drafts';

export function clientSessionSnapshot() {
  const drafts = { ...ui.drafts };
  const targets = { ...ui.draftTargets };
  const references = { ...ui.draftReferences };
  const replies = { ...ui.draftReplies };
  const tasks = { ...ui.draftTaskByRoom };
  const rawAttachments = { ...ui.draftAttachments };
  for (const map of [ui.canvasDesignModeByRoom, ui.canvasPrefillByRoom]) {
    for (const [ck, mode] of Object.entries(map || {})) {
      const saved = mode?.savedDraft;
      if (!saved) continue;
      drafts[ck] = saved.text || '';
      targets[ck] = Array.isArray(saved.targets) ? saved.targets : [];
      references[ck] = Array.isArray(saved.references) ? saved.references : [];
      rawAttachments[ck] = Array.isArray(saved.attachments) ? saved.attachments : [];
      if (saved.reply) replies[ck] = saved.reply;
      else delete replies[ck];
      if (saved.task) tasks[ck] = saved.task;
      else delete tasks[ck];
    }
  }
  const attachments = Object.fromEntries(Object.entries(rawAttachments).map(([id, items]) => [id, (items || []).map(({ preview, ...item }) => item)]));
  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));
  return { nodeId:activeNodeId(), tasks, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts, targets,
    references, attachments, localMessages, replies };
}

let sessionPersistTimer = 0;
export function installSessionPersistence() {
  // Register before presence updates so a blur saves pending edits first.
  window.addEventListener('pagehide', () => { persistClientSession(); });
  window.addEventListener('blur', () => { if (sessionPersistTimer) persistClientSession(); });
}

export function schedulePersistClientSession(delay = 500) {
  if (!ui.cacheReady || !globalThis.SummonCache) return;
  if (sessionPersistTimer) clearTimeout(sessionPersistTimer);
  sessionPersistTimer = setTimeout(() => {
    sessionPersistTimer = 0;
    persistClientSession();
  }, delay);
}
export function persistClientSession() {
  if (sessionPersistTimer) { clearTimeout(sessionPersistTimer); sessionPersistTimer = 0; }
  if (!ui.cacheReady || !globalThis.SummonCache) return;
  const session = clientSessionSnapshot();
  const signature = JSON.stringify(session);
  if (signature !== ui.lastSessionSignature) {
    ui.lastSessionSignature = signature;
    ui.lastSessionWrite = globalThis.SummonCache.writeSession(session).then(written => {
      if (globalThis.SummonCache.status.persistent && written) return true;
      try {
        const attachments = Object.fromEntries(Object.entries(session.attachments).map(([id,items]) => [id,items.filter(item => item.status === 'ready')]));
        sessionStorage.setItem(updateDraftKey,JSON.stringify({ ...session,attachments,savedAt:Date.now() }));
        return true;
      } catch { return false; }
    });
  }
  return ui.lastSessionWrite;
}

export function restoreClientSession(saved) {
  if (!saved) return;
  let owner = saved.nodeId;
  if (owner === undefined) {
    owner = activeNodeId();
    try { owner = localStorage.getItem('summon:hub:active-node:v1') ?? owner; } catch {}
  }
  if (owner === activeNodeId()) { ui.roomId = saved.roomId ?? ui.roomId; ui.mobileRoom = !!saved.mobileRoom; }
  const scoped = values => Object.fromEntries(Object.entries(values || {}).map(([key, value]) =>
    [key.startsWith('[') ? key : composerKey(key, owner), value]));
  ui.drafts = scoped(saved.drafts); ui.draftTargets = scoped(saved.targets); ui.draftReferences = scoped(saved.references);
  ui.draftReplies = scoped(saved.replies); ui.draftTaskByRoom = scoped(saved.tasks);
  for (const [key, entries] of Object.entries(scoped(saved.attachments))) {
    ui.draftAttachments[key] = entries.filter(entry => entry.status === 'ready' && attachmentUrl(entry.attachment) || entry.file instanceof File)
      .map(entry => ['ready','staged'].includes(entry.status) ? entry : { ...entry, status:'error', error:'上传尚未确认，可重试' });
  }
  for (const [key, entries] of Object.entries(scoped(saved.localMessages))) for (const entry of entries) {
    const [nodeId, roomId] = JSON.parse(key);
    if (typeof entry?.clientId !== 'string' || !entry.payload || !entry.message) continue;
    let payload = entry.payload;
    if (typeof payload.content === 'string') {
      const { content, toBotId, replyTo, attachments = [] } = payload;
      payload = { text:content, mentions:toBotId ? [toBotId] : [], reply_to:replyTo ? { kind:'event', id:replyTo } : undefined,
        attachments:attachments.map(item => ({ kind:'file', id:item.id })) };
    }
    (ui.localMessages[key] ||= {})[entry.clientId] = { ...entry, nodeId,roomId,payload,
      status:['rejected','saved'].includes(entry.status) ? entry.status : 'unconfirmed',
      error:entry.status === 'saved' ? '' : entry.error || '尚未确认消息是否保存' };
  }
  for (const [roomId,previous] of Object.entries(saved.outbound || {})) {
    if (typeof previous?.id !== 'string' || ui.localMessages[composerKey(roomId, owner)]?.[previous.id]) continue;
    let original;
    try { original = JSON.parse(previous.signature); } catch { continue; }
    if (typeof original?.content !== 'string') continue;
    const drafts = (ui.draftAttachments[composerKey(roomId, owner)] || []).map(item => item.attachment).filter(Boolean);
    const attachments = (original.attachments || []).map(item => drafts.find(file => file.id === item.id) || item);
    const payload = { text:original.content, mentions:original.toBotId ? [original.toBotId] : [],
      attachments:attachments.map(item => ({ kind:'file',id:item.id })), ...(original.replyTo ? { reply_to:messageRef(original.replyTo) } : {}) };
    const message = { id:'local-' + previous.id, clientId:previous.id, roomId, content:payload.text, mentions:payload.mentions, attachments,
      replyTo:payload.reply_to?.id, senderId:'user', createdAt:new Date(saved.savedAt || Date.now()).toISOString() };
    (ui.localMessages[composerKey(roomId, owner)] ||= {})[previous.id] = { roomId,nodeId:owner,clientId:previous.id,payload,message,status:'unconfirmed',error:'尚未确认消息是否保存' };
  }
}

const homeOrgStorageKey = 'summon:homeOrg:v1';

export const DEFAULT_FOLDER_ID = '__default__';

function loadHomeOrg() {
  try {
    const raw = JSON.parse(localStorage.getItem(homeOrgStorageKey) || '{}');
    return {
      pinnedKeys: Array.isArray(raw.pinnedKeys) ? raw.pinnedKeys : [],
      folders: Array.isArray(raw.folders) ? raw.folders.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string') : [],
      collapsedIds: Array.isArray(raw.collapsedIds) ? raw.collapsedIds.filter(id => id !== DEFAULT_FOLDER_ID) : [],
    };
  } catch {
    return { pinnedKeys: [], folders: [], collapsedIds: [] };
  }
}

export let homeOrg = loadHomeOrg();

export function saveHomeOrg() {
  try {
    localStorage.setItem(homeOrgStorageKey, JSON.stringify({
      ...homeOrg,
      collapsedIds: homeOrg.collapsedIds.filter(id => id !== DEFAULT_FOLDER_ID),
    }));
  } catch {}
}

export const isPinnedEntry = key => homeOrg.pinnedKeys.includes(key);

export const isFolderCollapsed = id => homeOrg.collapsedIds.includes(id);

export const folderIdForEntry = key => homeOrg.folders.find(f => Array.isArray(f.keys) && f.keys.includes(key))?.id || null;

export function setPinEntryLocal(key, pinned) {
  const has = isPinnedEntry(key);
  if (pinned && !has) {
    homeOrg.pinnedKeys = [...homeOrg.pinnedKeys, key];
    saveHomeOrg();
  } else if (!pinned && has) {
    homeOrg.pinnedKeys = homeOrg.pinnedKeys.filter(k => k !== key);
    saveHomeOrg();
  }
}

export function togglePinEntry(key) {
  const nextPinned = !isPinnedEntry(key);
  setPinEntryLocal(key, nextPinned);
  renderTopbar();
  return nextPinned;
}

export function moveEntryToFolder(key, folderId) {
  homeOrg.folders = homeOrg.folders.map(f => {
    const stripped = (f.keys || []).filter(k => k !== key);
    return f.id === folderId ? { ...f, keys: [...stripped, key] } : { ...f, keys: stripped };
  });
  saveHomeOrg(); renderTopbar();
}

export function toggleFolderCollapsed(id) {
  if (isFolderCollapsed(id)) homeOrg.collapsedIds = homeOrg.collapsedIds.filter(x => x !== id);
  else homeOrg.collapsedIds = [...homeOrg.collapsedIds, id];
  saveHomeOrg(); renderTopbar();
}

export function createHomeFolder(rawName, moveKey = null) {
  const name = String(rawName || '').trim();
  if (!name) return null;
  const folder = { id: newClientId(), name, keys: moveKey ? [moveKey] : [] };
  if (moveKey) homeOrg.folders = homeOrg.folders.map(f => ({ ...f, keys: (f.keys || []).filter(k => k !== moveKey) }));
  homeOrg.folders = [...homeOrg.folders, folder];
  saveHomeOrg(); renderTopbar();
  return folder;
}

export function renameHomeFolder(id, rawName) {
  const name = String(rawName || '').trim();
  if (!name) return;
  homeOrg.folders = homeOrg.folders.map(f => f.id === id ? { ...f, name } : f);
  saveHomeOrg(); renderTopbar();
}

export function deleteHomeFolder(id) {
  homeOrg.folders = homeOrg.folders.filter(f => f.id !== id);
  homeOrg.collapsedIds = homeOrg.collapsedIds.filter(x => x !== id);
  saveHomeOrg(); renderTopbar();
}
