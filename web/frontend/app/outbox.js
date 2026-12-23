import { api, loadCurrent, render, scheduleRefresh, toast } from './commands.js';
import { $, esc } from './dom.js';
import { persistClientSession } from './session.js';
import { SUMMON_HUB_ROOM_ID, activeNodeId, composerKey, isShelvedRoom, newClientId, preferredWorkingBotId, roomById, roomPath, ui } from './state.js';
import { LIVE_EXEC_STATUSES } from './work-state.js';

export function renderSendStatus(message) {
  if (!message._delivery) return '';
  if (message._delivery === 'sending' || message._delivery === 'queued') {
    return '<div class="message-delivery is-sending" role="status" aria-label="正在发送"><span class="sending-progress-track"><span class="sending-progress-bar"></span></span></div>';
  }
  const rejected = message._delivery === 'rejected';
  return `<div class="message-delivery failed" role="status"><span>${esc(message._sendError || '尚未确认消息是否保存')}</span>
    <span class="message-delivery-actions">
      <button type="button" class="text-button" data-action="${rejected ? 'restore-message-draft' : 'retry-message'}" data-id="${esc(message._retryId)}"
        ${!rejected && (!ui.protocolReady || ui.sendingRooms.has(composerKey(message.roomId))) ? 'disabled' : ''}>${rejected ? '转回草稿' : '查询并重试'}</button>
      <button type="button" class="text-button is-discard" data-action="cancel-local-message" data-id="${esc(message._retryId)}">取消</button>
    </span></div>`;
}

export async function discardLocalMessage(clientId, roomId = ui.roomId) {
  if (!clientId || !roomId) return;
  const key = composerKey(roomId);
  const bucket = ui.localMessages[key];
  if (!bucket || !bucket[clientId]) return;
  delete bucket[clientId];
  if (!Object.keys(bucket).length) delete ui.localMessages[key];
  await persistClientSession();
  render();
}

export function reconcileOptimisticRoomWork(roomId, messages = [], activities = [], suspendedRuns = []) {
  const work = ui.optimisticRoomWork?.[roomId];
  if (!work) return;
  const hasLiveExec = (ui.roomExecutions || []).some(e => LIVE_EXEC_STATUSES.has(e.status));
  if ((activities || []).length || hasLiveExec || (suspendedRuns || []).length) {
    delete ui.optimisticRoomWork[roomId];
    return;
  }
  const sentIdx = (messages || []).findIndex(m => m.id === work.sentMessageId);
  if (sentIdx >= 0) {
    const hasReplyAfter = messages.slice(sentIdx + 1).some(m => m.senderId !== 'user' && m.senderId !== 'system' && m.senderId !== 'platform');
    if (hasReplyAfter) {
      delete ui.optimisticRoomWork[roomId];
      return;
    }
  }
  if (Date.now() - work.startedAt >= 3000) delete ui.optimisticRoomWork[roomId];
}
export function queueLocalMessage(roomId, payload, attachments, nodeId = activeNodeId()) {
  const clientId = newClientId(), entries = ui.localMessages[composerKey(roomId, nodeId)] ||= {};
  const message = { content: payload.text, references: payload.references, mentions: payload.mentions, replyTo: payload.reply_to?.id,
    ...(payload.prompt_response ? { promptResponse: payload.prompt_response } : {}),
    attachments: attachments.map(item => item.attachment), id: 'local-' + clientId, clientId, roomId, senderId: 'user', createdAt: new Date().toISOString() };
  return entries[clientId] = { roomId, nodeId, clientId, payload, message, status: 'queued' };
}
function markRepliedTasks(entry) {
  const currentRoom = roomById(entry.roomId);
  const anchoredTaskId = entry.payload?.task_id || null;
  const rawTasks = (ui.roomId === entry.roomId && Array.isArray(ui.roomTasks) ? ui.roomTasks : (currentRoom?.tasks || []));
  if (rawTasks.length) {
    const repliedAt = new Date().toISOString();
    const promptWaitingOnlyOne = rawTasks.filter(t => t.status === 'waiting' && t.has_prompt && !t.user_replied_at).length === 1;
    const nextTasks = rawTasks.map(task => {
      if (anchoredTaskId && task.id === anchoredTaskId) {
        return {
          ...task,
          ...(task.alert ? { alert: { ...task.alert, resolved: true } } : {}),
          ...(task.status === 'waiting' && task.has_prompt ? { user_replied_at: repliedAt } : {}),
        };
      }
      if (!anchoredTaskId && promptWaitingOnlyOne && task.status === 'waiting' && task.has_prompt) {
        return { ...task, user_replied_at: repliedAt };
      }
      return task;
    });
    if (ui.roomId === entry.roomId) ui.roomTasks = nextTasks;
    if (currentRoom) currentRoom.tasks = nextTasks;
  }
}

export async function sendLocalMessage(entry, scrollToEnd = false) {
  if (!entry || entry.status === 'saved') return;
  const key = composerKey(entry.roomId, entry.nodeId);
  if ((entry.nodeId === activeNodeId() && !ui.protocolReady) || ui.sendingRooms.has(key)) {
    if (entry.status === 'queued') {
      entry.status = 'unconfirmed';
      await persistClientSession();
      render();
    }
    return;
  }
  const retry = entry.status !== 'queued';
  ui.sendingRooms.add(key); entry.status = 'sending'; entry.error = '';
  render();
  if (scrollToEnd && activeNodeId() === entry.nodeId && ui.roomId === entry.roomId) $('.messages')?._summonChatScroll?.toBottom(true);
  try {
    await persistClientSession();
    const path = roomPath(entry.roomId) + '/messages';
    let receipt;
    if (retry) {
      try { receipt = await api(path + '/receipt?clientId=' + encodeURIComponent(entry.clientId), 'GET', undefined, { nodeId:entry.nodeId }); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    if (!receipt) {
      try { receipt = await api(path, 'POST', { ...entry.payload, clientId: entry.clientId }, { nodeId:entry.nodeId }); }
      catch (error) {
        error.messageRejected = [400,413,415,422].includes(error.status);
        throw error;
      }
    }
    const message = receipt.message;
    if (!message?.id || message.clientId !== entry.clientId || message.roomId !== entry.roomId || message.senderId !== 'user') throw new Error('服务器回执不完整');
    entry.message = message; entry.status = 'saved';
    if (activeNodeId() !== entry.nodeId) return;
    if (entry.roomId === SUMMON_HUB_ROOM_ID) {
      ui.lastSentHubMessageId = message.id;
    }
    if (isShelvedRoom(roomById(entry.roomId))) {
      scheduleRefresh(120);
    }
    if (!entry.payload?.canvas_design && !message.canvasDesign) {
      markRepliedTasks(entry);
    }
    const targetBotId = preferredWorkingBotId(entry.roomId, receipt.deliveries, message.mentions);
    if (targetBotId) {
      ui.optimisticRoomWork[entry.roomId] = { botId: targetBotId, sentMessageId: message.id, startedAt: Date.now() };
      for (const delay of [1600, 3400]) {
        setTimeout(() => {
          if (ui.optimisticRoomWork[entry.roomId]?.sentMessageId === message.id && ui.roomId === entry.roomId) {
            void loadCurrent().then(() => render());
          }
        }, delay);
      }
    }
  } catch (error) {
    if (error.code === 'plaintext_secret_blocked') {
      const bucket = ui.localMessages[composerKey(entry.roomId, entry.nodeId)];
      if (bucket?.[entry.clientId] === entry) delete bucket[entry.clientId];
      toast(error.message || '检测到明文凭据，已拦截，请使用凭据保险箱安全提交', true);
    } else if (ui.localMessages[composerKey(entry.roomId, entry.nodeId)]?.[entry.clientId] === entry) {
      entry.status = error.messageRejected ? 'rejected' : 'unconfirmed';
      entry.error = entry.status === 'rejected' ? '服务器未受理。' + error.message : error.message;
    }
  } finally {
    ui.sendingRooms.delete(key);
    void persistClientSession();
    render(); scheduleRefresh();
  }
}
