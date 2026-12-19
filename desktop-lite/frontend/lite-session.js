import { composerFormOf, getComposerText } from './app/input-size.js';
import { attachmentUrl } from './app/media.js';
import { activeNodeId, composerKey, ui } from './app/state.js';

const fields = ['drafts', 'targets', 'references', 'attachments', 'localMessages', 'replies', 'tasks', 'hubCrossReplies'];
const scope = window.SummonLiteScope;
let revision = 0;
let restoredDatabase;
let lastSignature;
let lastWrite;

function owner() {
  const { userId, nodeId } = scope.getScope();
  const account = window.SummonHub?.state?.user?.id;
  if (!userId || !nodeId || (account && account !== userId) || activeNodeId() !== nodeId) return null;
  return scope.cacheDatabaseName();
}

function belongsHere(snapshot, restoring = false) {
  const { userId, nodeId } = scope.getScope();
  if (!snapshot || snapshot.nodeId !== nodeId || (snapshot.userId !== undefined && snapshot.userId !== userId)) return false;
  return fields.every(field => {
    const map = snapshot[field];
    if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
    // restoreClientSession filters each field by node before applying it. Never
    // discard a newer draft just because another room's key needs filtering.
    return restoring || Object.keys(map).every(key => {
      try {
        const [node, room] = JSON.parse(key);
        if (node !== nodeId || typeof room !== 'string' || !room || composerKey(room, node) !== key) return false;
        return field !== 'localMessages' || map[key].every(entry => entry.nodeId === node && entry.roomId === room
          && typeof entry.clientId === 'string' && entry.payload && entry.message);
      } catch { return false; }
    });
  });
}

function readBackup(store, key) {
  try { return JSON.parse(window[store].getItem(key)); } catch { return null; }
}

const backups = ['localStorage', 'sessionStorage'];
const stamp = snapshot => Number.isSafeInteger(snapshot?.savedAt) ? snapshot.savedAt : 0;

export function restoreSnapshot(session, key, restore) {
  const database = owner();
  if (!database) return;
  // Never fill an empty (cancelled) reply or attachment from a different write.
  let selected = belongsHere(session, true) ? session : null;
  for (const store of backups) {
    const backup = readBackup(store, key);
    if (belongsHere(backup, true) && (!selected || stamp(backup) > stamp(selected))) selected = backup;
  }
  if (session && !selected) return; // Don't overwrite an unreadable record with an empty session.
  if (selected) {
    revision = stamp(selected);
    restore(selected);
  }
  restoredDatabase = database;
}

export function saveSnapshot(capture, key, force) {
  const database = owner();
  if (!ui.cacheReady || !database || database !== restoredDatabase || (scope.isInstalling() && !force)) return false;
  try {
    const snapshot = capture();
    if (!belongsHere(snapshot)) return false;
    const signature = JSON.stringify(snapshot);
    if (!force && lastSignature === signature) return lastWrite;
    const value = structuredClone(snapshot); // Preserve File objects and isolate queued writes from further edits.
    value.savedAt = revision = Math.max(Date.now(), revision + 1);
    lastSignature = signature;
    lastWrite = window.SummonCache.writeSession(value).then(committed => {
      if (database !== owner() || value.savedAt !== revision) return false;
      if (committed !== true) {
        lastSignature = undefined;
        // This is only a reload aid. Never count Web Storage as a committed update snapshot.
        if (window.SummonCache.sessionObserved && Object.values(value.attachments).flat().every(item => item.status === 'ready')) {
          const previous = readBackup('localStorage', key);
          try {
            if (localStorage.getItem(key) === null || (belongsHere(previous) && stamp(previous) < value.savedAt)) {
              localStorage.setItem(key, JSON.stringify(value));
            }
          } catch {}
        }
        return false;
      }
      for (const store of backups) {
        const previous = readBackup(store, key);
        if (belongsHere(previous) && stamp(previous) <= value.savedAt) {
          try { window[store].removeItem(key); } catch {}
        }
      }
      return true;
    }).catch(() => { lastSignature = undefined; return false; });
    return lastWrite;
  } catch { return false; }
}

function ensureIdle() {
  if (ui.sendingRooms.size || ui.promptSubmitting.size || ui.execPromptBusy.size || ui.creatingRoomBusy || Object.values(ui.localMessages)
    .some(bucket => Object.values(bucket).some(item => ['queued', 'sending'].includes(item.status)))) {
    throw new Error('有消息正在发送，请等发送结束后重试。');
  }
  for (const item of Object.values(ui.draftAttachments).flat()) {
    if (item.status === 'uploading') throw new Error('有附件正在上传，请等上传结束后重试。');
    if (item.status === 'ready' ? !attachmentUrl(item.attachment) : !(item.file instanceof File)) {
      throw new Error('有附件无法恢复，请重新选择或移除后重试。');
    }
  }
  if (ui.draftIdeaTweak || (ui.roomMemoryDraft && ui.roomMemoryDraft.content !== ui.roomMemory?.content)
    || [...ui.execPromptDrafts.values()].some(Boolean)
    || [...ui.promptDrafts.values()].some(draft => Object.values(draft).some(item => item?.custom || item?.selected?.length))) {
    throw new Error('请先完成正在编辑的提议、回答或项目记忆，再重试。');
  }
}

export async function commitSession(capture, persist) {
  ensureIdle();
  const editor = document.getElementById('message-input');
  if (editor?._composing) throw new Error('请先结束输入法组词，再重试。');
  if (editor) {
    const room = composerFormOf(editor)?.dataset.roomId;
    const text = getComposerText(editor);
    if (room && (ui.drafts[composerKey(room)] || '') !== text) {
      throw new Error('输入框与已记录的草稿不一致，请回到原群确认后重试。');
    }
  }
  const database = owner();
  const snapshot = capture();
  const hasContent = snapshot.draftWorkspaceIds?.length || fields.some(field =>
    Object.values(snapshot[field]).some(v => Array.isArray(v) ? v.length : Boolean(v)));
  // During sign-in/initial handshake there may only be a remembered scope. Do not write it.
  if (!hasContent && (!ui.cacheReady || !activeNodeId())) return;
  if (!database || !ui.cacheReady || database !== restoredDatabase || scope.isFreezing()) {
    throw new Error('尚未读完当前账号和工作电脑的草稿，请稍后重试。');
  }
  const signature = JSON.stringify(snapshot);
  if (await persist(true) !== true) {
    throw new Error('未能将草稿和回复目标完整写入本机数据库。已保留当前页面，请检查磁盘空间后重试。');
  }
  ensureIdle();
  if (database !== owner() || signature !== JSON.stringify(capture())) {
    throw new Error('保存期间会话或草稿发生变化，请确认当前内容后重试。');
  }
}
