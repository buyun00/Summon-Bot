import {
  botById, ui, mergedRoomMessages, state, activeNodeId, roomById, isSummonHubRoom, isArchivedRoom,
  newClientId,
} from '../state.js';
import { nameOf } from '../identity.js';
import { currentRoomTasks, currentRoomWorkState } from '../work-state.js';
import { collectRoomPendingActions, activeRoomPendingRequests } from '../execution-prompts.js';
import {
  roomWorkspaceIdOf, ensureRoomFilesLoaded, resolveAllowedWorkspace, listAllWorkspaceDir,
  fetchRoomFileOrAttachmentRaw, fetchWorkspaceRaw,
} from './canvas-files.js';
import {
  collectThemeSnapshot, cacheKeyOf, activeMounts, clearPendingCanvasSend, pendingCanvasSendByRoom,
} from './canvas-state.js';
import { api, render } from '../commands.js';
import { isRoomCanvasActive } from './catalog.js';

const SAFE_DATA_NAME_RE = /^[A-Za-z0-9._-]{1,120}$/;
const dataRevisions = new Map(); // `${cacheKey}::${name}` -> number|null

export function resolveCanvasDesignLeadId(room) {
  if (!room) return null;
  const members = (room.members || []).filter(id => id !== 'user');
  if (room.lead_bot_id && members.includes(room.lead_bot_id)) return room.lead_bot_id;
  const bots = members.map(botById).filter(Boolean);
  const lead = bots.find(b => b.role_id === 'group-lead') || bots.find(b => b.role_id === 'eggbot');
  if (lead) return lead.id;
  if (members.length === 1) return members[0];
  return null;
}

function buildRoomSnapshotForCanvas(room, loadedRoomFiles = null) {
  const members = (room.members || []).filter(id => id !== 'user').map(id => {
    const bot = botById(id);
    return { id, name: bot?.name || nameOf(id), role_id: bot?.role_id || null, duty: bot?.public_duty || '' };
  });
  const tasks = currentRoomTasks(room);
  const workState = currentRoomWorkState(room);
  const pending = collectRoomPendingActions(room).map(it => ({
    type: it.type,
    title: it.message?.prompt?.title || it.message?.title || (it.type === 'reply' ? `${it.message?.senderName || '伙伴'} 等你回复` : (it.task?.title || '待处理')),
    text: it.message?.content || it.message?.preview || it.task?.waiting_reason || '',
    messageId: it.message?.id || null,
    taskId: it.task?.id || null,
  }));
  const roomRemoteMessages = ui.messagesRoomId === room.id
    ? (ui.messages || [])
    : (ui.messageCache.get(room.id)?.messages || []);
  const recentMessages = mergedRoomMessages(room.id, roomRemoteMessages)
    .filter(m => !m.internalOnly && !m.promptResponse)
    .slice(-40)
    .map(m => ({
      id: m.id,
      sequence: m.sequence,
      senderId: m.senderId,
      senderName: m.senderName || nameOf(m.senderId),
      content: m.content || '',
      createdAt: m.createdAt,
      presentation: m.presentation || null,
      supersedes: m.supersedes || null,
      correctionNote: m.correctionNote || null,
      compact: Boolean(m.compact),
      attachments: (m.attachments || []).map(a => ({
        id: a.id,
        kind: a.url?.startsWith('/api/files/') ? 'file' : 'attachment',
        revision: a.revision ?? null,
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
      })),
    }));
  const roomFiles = Array.isArray(loadedRoomFiles)
    ? loadedRoomFiles
    : (ui.roomId === room.id && Array.isArray(ui.roomFiles) && ui.roomFiles.length
      ? ui.roomFiles
      : (state.files || []).filter(f => f?.space?.kind === 'room' && f.space.id === room.id));
  return {
    room: {
      id: room.id,
      name: room.name,
      room_workspace: room.room_workspace || { id: roomWorkspaceIdOf(room) },
      attached_workspaces: room.attached_workspaces || [],
      pins: room.pins || [],
    },
    members,
    tasks,
    workState,
    openPrompts: pending,
    pendingRequests: ui.roomId === room.id ? activeRoomPendingRequests().length : 0,
    recentMessages,
    files: roomFiles,
    workspaces: [
      { id: roomWorkspaceIdOf(room), role: 'room', name: room.room_workspace?.name || '群默认工作区' },
      ...(room.attached_workspaces || []).map(w => ({ id: w.id, role: 'attached', name: w.name || w.id })),
    ],
    theme: collectThemeSnapshot(),
  };
}

export async function handleCanvasRpc(roomId, nodeId, mount, method, params = {}) {
  const key = cacheKeyOf(roomId, nodeId);
  if (activeMounts.get(key) !== mount || ui.nodeGeneration !== mount.nodeGen || activeNodeId() !== nodeId) {
    throw new Error('画布实例已过期');
  }
  const room = roomById(roomId);
  if (!room || isSummonHubRoom(room) || isArchivedRoom(room)) {
    throw new Error('当前群聊不可操作画布');
  }
  const roomWsId = roomWorkspaceIdOf(room);

  if (method === 'getRoomState') {
    const files = await ensureRoomFilesLoaded(room, nodeId);
    return { result: buildRoomSnapshotForCanvas(room, files) };
  }
  if (method === 'listFiles') {
    const wsId = resolveAllowedWorkspace(room, params.ws || 'room');
    const dir = String(params.dir || '').replace(/^\/+|\/+$/g, '') || '.';
    if (params.all === true) {
      const data = await listAllWorkspaceDir(wsId, dir, nodeId);
      return { result: data };
    }
    const qs = `?directory=${encodeURIComponent(dir)}${params.cursor ? `&cursor=${encodeURIComponent(params.cursor)}` : ''}`;
    const data = await api(`/api/workspaces/${encodeURIComponent(wsId)}${qs}`, 'GET', undefined, { nodeId });
    return { result: data };
  }
  if (method === 'readFile') {
    if (params.kind === 'file' || params.kind === 'attachment' || params.ws === 'file' || params.ws === 'attachment') {
      const loaded = await fetchRoomFileOrAttachmentRaw(room, params, nodeId);
      return { result: loaded, transfer: [loaded.bytes] };
    }
    const wsId = resolveAllowedWorkspace(room, params.ws || 'room');
    const relPath = String(params.path || '').trim();
    if (!relPath) throw new Error('缺少文件路径');
    const { bytes, mimeType, size, revision } = await fetchWorkspaceRaw(wsId, relPath, nodeId, { preview: true });
    return { result: { path: relPath, mimeType, size, revision, bytes }, transfer: [bytes] };
  }
  if (method === 'readData') return readCanvasData(roomWsId, key, params, nodeId);
  if (method === 'writeData') return writeCanvasData(roomWsId, key, params, nodeId);
  if (method === 'sendToBot') return requestCanvasSend(room, key, params, nodeId);
  throw new Error(`不支持的画布方法：${method}`);
}

async function readCanvasData(roomWsId, key, params, nodeId) {
  const name = String(params.name || '').trim();
  if (!SAFE_DATA_NAME_RE.test(name)) throw new Error('无效的数据文件名');
  const dataKey = `${key}::${name}`;
  try {
    const { bytes, revision } = await fetchWorkspaceRaw(roomWsId, `canvas/data/${name}`, nodeId);
    const text = new TextDecoder().decode(bytes);
    const parsed = /\.json$/i.test(name) ? JSON.parse(text) : text;
    dataRevisions.set(dataKey, revision);
    return { result: parsed };
  } catch (err) {
    if (err?.status === 404) {
      dataRevisions.delete(dataKey);
      return { result: null };
    }
    throw err;
  }
}

async function writeCanvasData(roomWsId, key, params, nodeId) {
  const name = String(params.name || '').trim();
  if (!SAFE_DATA_NAME_RE.test(name)) throw new Error('无效的数据文件名（禁止路径分隔符）');
  const dataKey = `${key}::${name}`;
  const content = typeof params.data === 'string' ? params.data : JSON.stringify(params.data ?? {}, null, 2);
  const expectedRev = params.revision !== undefined ? params.revision : dataRevisions.get(dataKey);
  const saved = await api('/api/files', 'POST', {
    space: { kind: 'workspace', id: roomWsId },
    path: `canvas/data/${name}`,
    content_or_source: content,
    ...(expectedRev != null ? { revision: expectedRev } : {}),
  }, { nodeId, clientId: newClientId() });
  if (saved?.revision != null) dataRevisions.set(dataKey, saved.revision);
  return { result: { ok: true, path: `canvas/data/${name}`, revision: saved?.revision ?? null, saved } };
}

async function requestCanvasSend(room, key, params, nodeId) {
  if (document.hidden || ui.roomId !== room.id || activeNodeId() !== nodeId || !isRoomCanvasActive(room.id, nodeId)) {
    throw new Error('当前画布未处于前台可见状态，已拒绝发送消息');
  }
  if (params.userActivated === false) {
    throw new Error('仅允许由你的明确点击触发向伙伴发消息，已拦截页面自动发送');
  }
  const text = String(params.text || '').trim();
  if (!text) throw new Error('消息内容不能为空');
  const tasks = currentRoomTasks(room).filter(t => ['active', 'waiting'].includes(t.status));
  let targetBotId = null;
  if (params.targetBot && params.targetBot !== 'auto') {
    if (!(room.members || []).includes(params.targetBot) || params.targetBot === 'user') {
      throw new Error('指定的目标伙伴不在当前群聊中');
    }
    targetBotId = params.targetBot;
  } else if (tasks.length === 1 && tasks[0].owner_bot_id && (room.members || []).includes(tasks[0].owner_bot_id)) {
    targetBotId = tasks[0].owner_bot_id;
  } else {
    targetBotId = resolveCanvasDesignLeadId(room);
  }
  if (!targetBotId) {
    throw new Error('当前群未找到可定向的负责伙伴，请改用底部输入框手动 @ 指定伙伴');
  }
  const targetName = nameOf(targetBotId);
  // Require a lightweight host-side confirmation click (or prefill into composer) so canvas scripts never silently speak as the user.
  clearPendingCanvasSend(key, '已被新的发送请求替换');
  return await new Promise((resolve, reject) => {
    pendingCanvasSendByRoom.set(key, {
      id: newClientId(),
      roomId: room.id,
      nodeId,
      text,
      targetBotId,
      targetName,
      compact: Boolean(params.compact),
      resolve: payload => resolve({ result: payload }),
      reject,
    });
    render();
  });
}
