import { activeNodeId, protocolVersion, ui, state } from '../state.js';
import { api } from '../commands.js';
import { cacheKeyOf } from './canvas-state.js';

export const roomFilesCache = new Map(); // cacheKey -> { items: [], fetchedAt: number }

export function roomWorkspaceIdOf(room) {
  if (!room) return '';
  return room.room_workspace?.id || `ws-room-${room.id}`;
}

export function resolveAllowedWorkspace(room, wsHandle) {
  const roomWsId = roomWorkspaceIdOf(room);
  if (!wsHandle || wsHandle === 'room' || wsHandle === roomWsId) return roomWsId;
  const attached = (room.attached_workspaces || []).find(w => w && (w.id === wsHandle || w.name === wsHandle));
  if (attached) return attached.id;
  throw new Error(`工作区 ${wsHandle} 不属于当前群聊`);
}

export async function listAllWorkspaceDir(workspaceId, directory = '.', nodeId = activeNodeId(), maxPages = 200) {
  const cleanDir = String(directory || '').replace(/^\/+|\/+$/g, '') || '.';
  const items = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const qs = `?directory=${encodeURIComponent(cleanDir)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}${qs}`, 'GET', undefined, { nodeId });
    const batch = Array.isArray(res?.items) ? res.items : (Array.isArray(res?.entries) ? res.entries : []);
    items.push(...batch);
    if (!res?.next_cursor || !batch.length) {
      return { directory: cleanDir, items, next_cursor: res?.next_cursor || null };
    }
    cursor = res.next_cursor;
  }
  return { directory: cleanDir, items, next_cursor: cursor };
}

const EXT_MIME_MAP = {
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

function inferMimeType(headerMime, nameOrPath = '', explicitMime = '') {
  const cleanHeader = String(headerMime || '').trim();
  const baseHeader = cleanHeader.split(';')[0].trim().toLowerCase();
  if (cleanHeader && baseHeader && baseHeader !== 'application/octet-stream') return cleanHeader;
  if (explicitMime && String(explicitMime).trim()) return String(explicitMime).trim();
  const match = String(nameOrPath || '').match(/\.([A-Za-z0-9]{1,8})$/);
  const ext = match ? match[1].toLowerCase() : '';
  return EXT_MIME_MAP[ext] || cleanHeader || 'application/octet-stream';
}

async function readWorkspaceBytes(response, onProgress) {
  if (!onProgress || !response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      chunks.push(value);
      received += value.byteLength;
      onProgress(received);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export async function fetchWorkspaceRaw(workspaceId, relPath, nodeId = activeNodeId(), { preview = false, signal = null, onProgress = null } = {}) {
  const apiRel = `/api/workspaces/${encodeURIComponent(workspaceId)}/file?path=${encodeURIComponent(relPath)}${preview ? '&preview=1' : ''}`;
  const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-Summon-Protocol': String(protocolVersion) },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`读取文件失败（${res.status}）`), { status: res.status });
  }
  const mimeType = inferMimeType(res.headers.get('content-type'), relPath);
  const revRaw = res.headers.get('x-summon-revision');
  const revision = revRaw && Number.isFinite(Number(revRaw)) ? Number(revRaw) : null;
  const bytes = await readWorkspaceBytes(res, onProgress);
  return { bytes, mimeType, size: bytes.byteLength, revision };
}

export async function ensureRoomFilesLoaded(room, nodeId = activeNodeId()) {
  const key = cacheKeyOf(room.id, nodeId);
  const cached = roomFilesCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < 30000) return cached.items;
  try {
    const res = await api(`/api/files?room=${encodeURIComponent(room.id)}`, 'GET', undefined, { nodeId });
    const items = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
    roomFilesCache.set(key, { items, fetchedAt: Date.now() });
    return items;
  } catch {
    return cached?.items || [];
  }
}

export async function fetchRoomFileOrAttachmentRaw(room, params, nodeId = activeNodeId()) {
  const kind = params.kind || (params.ws === 'file' ? 'file' : (params.ws === 'attachment' ? 'attachment' : null));
  const id = String(params.id || params.path || '').trim();
  if (!id) throw new Error('缺少文件或附件 ID');
  const roomMessages = ui.messagesRoomId === room.id ? ui.messages : (ui.messageCache.get(room.id)?.messages || []);
  const findMessageAttachment = () => {
    for (let i = roomMessages.length - 1; i >= 0; i--) {
      const att = (roomMessages[i]?.attachments || []).find(a => a?.id === id || a?.ref?.id === id);
      if (att) return att;
    }
    return null;
  };
  const matchedAtt = findMessageAttachment();
  const isBackedByRoomFile = kind === 'file' || Boolean(matchedAtt?.url?.startsWith('/api/files/'));

  if (isBackedByRoomFile) {
    const knownRoomFiles = [
      ...(roomFilesCache.get(cacheKeyOf(room.id, nodeId))?.items || []),
      ...(ui.roomId === room.id && Array.isArray(ui.roomFiles) ? ui.roomFiles : []),
      ...(state.files || []).filter(f => f?.space?.kind === 'room' && f.space.id === room.id),
    ];
    const inRoomList = knownRoomFiles.some(f => f?.id === id);
    const inRoomMessages = Boolean(matchedAtt) || roomMessages.some(m =>
      (m?.references || []).some(r => r?.kind === 'file' && r?.id === id)
    );
    if (!inRoomList && !inRoomMessages) {
      const list = await ensureRoomFilesLoaded(room, nodeId);
      if (!list.some(f => f?.id === id)) throw new Error('该群文件不属于当前群聊');
    }
    const revVal = params.revision ?? matchedAtt?.revision ?? null;
    const rev = revVal != null && revVal !== '' ? `&revision=${encodeURIComponent(revVal)}` : '';
    const apiRel = `/api/files/${encodeURIComponent(id)}/download?preview=1${rev}`;
    const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
    const res = await fetch(url, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    if (!res.ok) throw Object.assign(new Error(`读取群文件失败（${res.status}）`), { status: res.status });
    const mimeType = inferMimeType(res.headers.get('content-type'), matchedAtt?.name || '', matchedAtt?.mimeType || '');
    const bytes = await res.arrayBuffer();
    return { id, kind: 'file', mimeType, size: bytes.byteLength, bytes };
  }
  if (kind === 'attachment') {
    if (!matchedAtt) throw new Error('该附件不在当前群消息记录中');
    const isImageAtt = Boolean(matchedAtt.previewUrl) || String(matchedAtt.mimeType || '').toLowerCase().startsWith('image/');
    const apiRel = isImageAtt
      ? `/api/attachments/${encodeURIComponent(id)}/preview`
      : `/api/attachments/${encodeURIComponent(id)}`;
    const url = window.SummonHub?.apiPath?.(apiRel, nodeId) || apiRel;
    let res = await fetch(url, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    if (!res.ok && isImageAtt) {
      const fallbackUrl = window.SummonHub?.apiPath?.(`/api/attachments/${encodeURIComponent(id)}`, nodeId) || `/api/attachments/${encodeURIComponent(id)}`;
      res = await fetch(fallbackUrl, { method: 'GET', headers: { 'X-Summon-Protocol': String(protocolVersion) } });
    }
    if (!res.ok) throw Object.assign(new Error(`读取附件失败（${res.status}）`), { status: res.status });
    const mimeType = inferMimeType(res.headers.get('content-type'), matchedAtt?.name || '', matchedAtt?.mimeType || '');
    const bytes = await res.arrayBuffer();
    return { id, kind: 'attachment', mimeType, size: bytes.byteLength, bytes };
  }
  throw new Error('不支持的文件来源类型');
}
