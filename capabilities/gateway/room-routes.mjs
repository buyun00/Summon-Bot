import { readRoomMemory, writeRoomMemory } from '../memory/store.mjs';
import { reject, user } from '../platform/contract.mjs';
import { roomWebhookPath, routeRoomWebhooks } from './room-webhooks.mjs';

function memoryView(id, targetRoom, snap) {
  return {
    room_id: id,
    room_name: targetRoom.name || '',
    path: snap.rel_path,
    content: snap.content,
    updated_at: snap.updated_at,
    mtime_ms: snap.mtime_ms,
    size: snap.size,
    entry_count: snap.entry_count,
    entries: snap.entries,
  };
}

function roomMemory(id, { method, args }, { platform, emit }) {
  const targetRoom = platform.store.get('rooms', id);
  if (!targetRoom) reject('room_not_found', '会话不存在', 404);
  if (method === 'GET') return memoryView(id, targetRoom, readRoomMemory(platform.dataRoot, id));
  if (method === 'PUT' || method === 'POST') {
    if (targetRoom.archivedAt) reject('room_archived', '该群聊已停用封存，请先移出停用后再修改项目活规矩。', 409);
    const expectedMtimeMs = typeof args.expected_mtime_ms === 'number' && Number.isFinite(args.expected_mtime_ms)
      ? args.expected_mtime_ms : null;
    const saved = writeRoomMemory(platform.dataRoot, id, String(args.content ?? ''), { expectedMtimeMs });
    if (saved?.conflict) {
      reject('memory_conflict', '项目活规矩刚被后台或同伴更新，已阻止覆盖最新内容；请刷新查看后再保存。', 409, { mtime_ms: saved.mtime_ms });
    }
    emit('room_memory', { roomId: id });
    return memoryView(id, targetRoom, saved);
  }
}

async function dismissSuspended(id, args, platform) {
  platform.room.room(id, user.id);
  const dismissed = await platform.runtime.dismissSuspendedRuns(id, {
    runId: typeof args.run_id === 'string' && args.run_id.trim() ? args.run_id.trim() : null,
    botId: typeof args.bot_id === 'string' && args.bot_id.trim() ? args.bot_id.trim() : null,
  });
  return { room_id: id, dismissed };
}

function updateTask(match, { args, clientId }, { platform, room, mutation }) {
  const id = decodeURIComponent(match[1]);
  const taskId = match[2] ? decodeURIComponent(match[2]) : (typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null);
  if (platform.draining && !['stop', 'cancel', 'clear', 'dismiss_alert', 'approve_gate'].includes(args.action)) {
    reject('updating', 'Summon Bot is being updated', 503);
  }
  if (args.action === 'stop' || args.action === 'cancel') return platform.tasks.cancel(id, taskId, user);
  if (args.action === 'approve_gate') {
    return platform.tasks.approveGate(id, taskId, user, {
      gate_id: args.gate_id || null,
      goal_revision: args.goal_revision ?? null,
      revision: args.revision ?? null,
      stage_id: args.stage_id || null,
    });
  }
  if (args.action === 'resume') {
    return platform.tasks.resume(id, taskId, user, {
      goal_revision: args.goal_revision ?? null,
      revision: args.revision ?? null,
    });
  }
  if (args.action === 'clear') {
    const targetTask = taskId ? platform.tasks.get(taskId) : null;
    const clearingWaiting = targetTask
      ? ['waiting', 'awaiting_user'].includes(targetTask.status) && !targetTask.runtime_status
      : platform.tasks.rawForRoom(id).some(t => ['waiting', 'awaiting_user'].includes(t.status) && !t.runtime_status);
    if (clearingWaiting) {
      return room.dismissAwaitingReply(id, user.id, { taskId });
    }
    return platform.tasks.cancel(id, taskId, user);
  }
  if (args.action === 'dismiss_alert' && taskId) {
    platform.tasks.resolveAlert(taskId, { force: true });
    return platform.tasks.view(taskId);
  }
  return mutation('update_task', { ...args, room: { kind: 'room', id }, ...(taskId ? { task_id: taskId } : {}) }, clientId);
}

async function readRoom(ref, messages, { params, userContext }, { platform, read, historyEpoch, snapshot, sync }) {
  const result = await read(ref, params);
  const nativeTasks = messages && params.get('taskSync') === '1';
  if (nativeTasks && params.has('cursor')) return { ...result, historyEpoch };
  const activities = platform.runtime?.roomActivities?.(ref.id) || [];
  const suspendedRuns = platform.runtime.suspendedRunsForRoom(ref.id);
  const fullWorkState = platform.tasks.buildWorkState(ref.id, userContext, { activities });
  const { tasks, ...work_state } = fullWorkState;
  const inference_speed = platform.inferenceSpeed?.roomSpeedSummary?.(ref.id, { includePanel: true }) || null;
  const value = { ...result, activities, suspendedRuns, tasks, work_state, inference_speed, historyEpoch };
  const resultPage = messages ? snapshot('room:' + ref.id, value, params) : value;
  if (nativeTasks && params.get('sync') !== '1') {
    const response = sync.respond('room:' + ref.id, value, params.get('sinceTask'), { taskDeltas: true });
    resultPage.taskCursor = response.sync.cursor;
    if (response.patch && !Object.hasOwn(response.patch.values, 'tasks')) {
      delete resultPage.tasks;
      resultPage.taskPatches = response.patch.taskPatches || [];
    }
  }
  if (params.get('active') === '1' && !params.has('cursor')) resultPage.activeExecutions = work_state.live_executions;
  return resultPage;
}

async function deleteRoom(ref, args, { room, platform, emit }) {
  const result = room.deleteGroup(ref.id, args.revision, user);
  platform.tasks.remove(ref.id, null, { hardDelete: true });
  platform.webhooks.removeForRoom(ref.id);
  platform.inferenceSpeed?.removeForRoom?.(ref.id);
  platform.cognitionStore?.invalidateRoomData?.(ref.id, { reason: 'room_deleted' });
  platform.cognitionResolver?.revokeTokensForRoom?.(ref.id);
  emit('room');
  await platform.revokeSessions(ref);
  platform.runtime.wake();
  return result;
}

export function routeRooms(request, services) {
  const { method, path, params, args, clientId } = request;
  const { platform, room, list, mutation } = services;
  let match;
  if (path === '/api/rooms') {
    if (method === 'GET') return list('room', params);
    if (method === 'POST') return mutation('create_room', args, clientId);
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/(archive|restore)$/))) {
    const id = decodeURIComponent(match[1]);
    if (method === 'POST') {
      return match[2] === 'archive'
        ? platform.archiveRoom(id, args.revision, user)
        : platform.restoreRoom(id, args.revision, user);
    }
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/(promote|shelve|unshelve|dismiss-promote)$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    const op = match[2];
    if (op === 'promote') return platform.promoteRoom(id, args.revision, user);
    if (op === 'shelve') return platform.shelveRoom(id, args.revision, user);
    if (op === 'unshelve') return platform.unshelveRoom(id, args.revision, user);
    if (op === 'dismiss-promote') return platform.dismissPromoteSuggestion(id, user);
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/shelf-policy$/)) && method === 'PATCH') {
    const id = decodeURIComponent(match[1]);
    return platform.setRoomShelfPolicy(id, args.shelf_policy, args.revision, user);
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/speed$/)) && method === 'GET') {
    const id = decodeURIComponent(match[1]);
    return (async () => {
      if (params.get('refresh') === '1') {
        try { await platform.models?.refreshUsage?.(true); } catch {}
      }
      return platform.inferenceSpeed.roomSpeedSummary(id, { includePanel: true });
    })();
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/speed\/set$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    return platform.inferenceSpeed.setSpeed({ ...args, room_id: id }, { actor: user });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/speed\/clear$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    return platform.inferenceSpeed.clearSpeed({ ...args, room_id: id }, { actor: user });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/speed\/advice\/([^/]+)\/action$/)) && method === 'POST') {
    const adviceId = decodeURIComponent(match[2]);
    return platform.inferenceSpeed.actOnAdvice(adviceId, args, { actor: user });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/memory$/))) {
    return roomMemory(decodeURIComponent(match[1]), request, services);
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/stop$/)) && method === 'POST') {
    return platform.stopRoom(decodeURIComponent(match[1]), user, {
      pauseWakeups: args.pause_wakeups !== false,
    });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/suspended\/dismiss$/)) && method === 'POST') {
    return dismissSuspended(decodeURIComponent(match[1]), args, platform);
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/dismiss-awaiting-reply$/)) && method === 'POST') {
    return room.dismissAwaitingReply(decodeURIComponent(match[1]), user.id, {
      taskId: typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null,
      messageId: typeof args.message_id === 'string' && args.message_id.trim() ? args.message_id.trim() : null,
    });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)\/tasks(?:\/([^/]+))?$/)) && method === 'POST') {
    return updateTask(match, request, services);
  }
  if ((match = path.match(roomWebhookPath))) {
    return routeRoomWebhooks(platform.webhooks, { method, match, params, args });
  }
  if ((match = path.match(/^\/api\/rooms\/([^/]+)(?:\/(messages)(\/receipt)?)?$/))) {
    const ref = { kind: 'room', id: decodeURIComponent(match[1]) };
    if (method === 'GET' && match[3]) return room.receipt(ref.id, params.get('clientId'), user.id);
    if (method === 'GET') return readRoom(ref, match[2], request, services);
    if (method === 'POST' && match[2] && !match[3]) {
      return mutation('send', { ...args, to: ref }, clientId);
    }
    if (method === 'PATCH' && !match[2]) return mutation('configure_room', { ...args, room: ref }, clientId);
    if (method === 'DELETE' && !match[2]) return deleteRoom(ref, args, services);
  }
}
