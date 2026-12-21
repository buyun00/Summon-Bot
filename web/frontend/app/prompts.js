import { api, render, scheduleRefresh, toast } from './commands.js';
import { buildHubQuestionVirtual } from './hub-feed.js';
import { nameOf } from './identity.js';
import { queueLocalMessage, sendLocalMessage } from './outbox.js';
import { isInstantSingleChoicePrompt, isPromptReady } from './prompt-card.js';
import { activeNodeId, mergedRoomMessages, messageRef, newClientId, roomById, roomPath, state, ui } from './state.js';

export function getPromptDraft(msgId) {
  let draft = ui.promptDrafts.get(msgId);
  if (!draft) { draft = {}; ui.promptDrafts.set(msgId, draft); }
  return draft;
}

export function resolvePromptTarget(msgId, explicitRoomId = null) {
  if (!msgId) return null;
  const currentRoom = roomById(ui.roomId);
  if (!explicitRoomId || explicitRoomId === ui.roomId) {
    const timeline = mergedRoomMessages(ui.roomId, ui.messages);
    const local = timeline.find(item => item.id === msgId);
    if (local?.prompt) return { room: currentRoom, message: local, crossRoom: false };
  }
  for (const r of [...(state.rooms || []), ...(state.shelvedRooms || [])]) {
    if (explicitRoomId && r.id !== explicitRoomId) continue;
    const list = Array.isArray(r.pending_prompts) ? r.pending_prompts : (r.pending_prompt ? [r.pending_prompt] : []);
    const hit = list.find(p => p.message_id === msgId && p.prompt?.questions?.length);
    if (hit) {
      return {
        room: r,
        crossRoom: r.id !== ui.roomId,
        hubKey: `q:${r.id}:${hit.message_id}`,
        hubItem: buildHubQuestionVirtual(r, hit),
        message: {
          id: hit.message_id,
          roomId: r.id,
          senderId: hit.sender_id || r.lead_bot_id || 'system',
          senderName: hit.sender_name || nameOf(hit.sender_id || r.lead_bot_id),
          content: hit.content || hit.preview || '',
          prompt: hit.prompt,
          createdAt: hit.created_at || r.updatedAt,
        },
      };
    }
  }
  return null;
}

export function clearRoomPendingPromptOptimistic(roomId, msgId = null, taskId = null) {
  const targetRoom = roomById(roomId);
  if (!targetRoom) return;
  const currentList = Array.isArray(targetRoom.pending_prompts)
    ? targetRoom.pending_prompts
    : (targetRoom.pending_prompt ? [targetRoom.pending_prompt] : []);
  const nextList = currentList.filter(p => {
    if (msgId && p.message_id === msgId) return false;
    if (taskId && p.task_id === taskId) return false;
    if (!msgId && !taskId && p.kind === 'reply') return false;
    return true;
  });
  if (nextList.length) {
    targetRoom.pending_prompts = nextList;
    targetRoom.pending_prompt = { ...nextList[0], count: nextList.length };
  } else {
    delete targetRoom.pending_prompts;
    delete targetRoom.pending_prompt;
  }
}

export function scheduleHubItemExit(key, { kind, item, statusText, tone = 'ok', holdMs = 1150 } = {}) {
  if (!key || !item) return;
  const prev = ui.exitingHubItems.get(key);
  if (prev?.timers) {
    for (const t of prev.timers) clearTimeout(t);
  }
  const entry = {
    key,
    kind,
    item,
    statusText: statusText || '已完成',
    tone,
    vanishing: false,
    timers: [],
  };
  ui.exitingHubItems.set(key, entry);
  const t1 = setTimeout(() => {
    const cur = ui.exitingHubItems.get(key);
    if (!cur || cur !== entry) return;
    cur.vanishing = true;
    render();
  }, Math.max(400, holdMs));
  const t2 = setTimeout(() => {
    const cur = ui.exitingHubItems.get(key);
    if (!cur || cur !== entry) return;
    ui.exitingHubItems.delete(key);
    render();
  }, Math.max(400, holdMs) + 280);
  entry.timers.push(t1, t2);
  render();
}

export function syncPromptSubmitButton(msgId, cardEl, targetRoomId = null) {
  if (!cardEl) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const btn = cardEl.querySelector('[data-action="prompt-submit"]');
  if (!btn || !resolved?.message?.prompt) return;
  const prompt = resolved.message.prompt;
  const draft = ui.promptDrafts.get(msgId) || {};
  if (isInstantSingleChoicePrompt(prompt)) {
    const q = prompt.questions[0];
    const hasCustom = Boolean((draft[q.id]?.custom || '').trim());
    btn.hidden = !hasCustom;
    btn.disabled = !ui.protocolReady || ui.promptSubmitting.has(msgId) || !hasCustom;
    return;
  }
  const ready = isPromptReady(prompt, draft);
  btn.hidden = false;
  btn.disabled = !ui.protocolReady || ui.promptSubmitting.has(msgId) || !ready;
}

export function openSecretPromptModal(msgId, targetRoomId = null) {
  const nodeId = activeNodeId(), hubState = window.SummonHub?.state;
  const localPrompt = nodeId && hubState?.mode === 'local' && nodeId === hubState.localNodeId;
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt || prompt.kind !== 'secret') return;
  window.SummonSecretInput?.openForPrompt?.(message, {
    onStart: () => {
      ui.promptSubmitting.add(msgId);
      render();
    },
    onError: () => {
      ui.promptSubmitting.delete(msgId);
      render();
    },
    onSubmitted: async ({ answers, secret_delivery, summaryText }) => {
      const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
        ? [message.senderId] : [];
      const payload = {
        text: summaryText,
        mentions,
        reply_to: messageRef(message.id),
        prompt_response: {
          prompt_message_id: message.id,
          answers,
          ...(secret_delivery ? { secret_delivery } : {}),
        },
      };
      try {
        const paired = localPrompt && ['hub_login', 'hub_register'].includes(secret_delivery?.target_kind);
        if (resolved.crossRoom) {
          await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() }, { nodeId: paired ? hubState.localNodeId : nodeId });
          clearRoomPendingPromptOptimistic(room.id, message.id);
          if (resolved.hubKey && resolved.hubItem) {
            scheduleHubItemExit(resolved.hubKey, {
              kind: 'question',
              item: resolved.hubItem,
              statusText: `已安全提交至「${room.name || '群聊'}」`,
              tone: 'ok',
              holdMs: 1200,
            });
          }
          scheduleRefresh(180);
        } else {
          const entry = queueLocalMessage(room.id, payload, [], paired ? hubState.localNodeId : nodeId);
          await sendLocalMessage(entry, true);
        }
      } finally {
        ui.promptSubmitting.delete(msgId);
        render();
      }
    },
  });
}

export async function submitPromptCard(msgId, targetRoomId = null) {
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt?.questions?.length) return;
  const draft = ui.promptDrafts.get(msgId) || {};
  if (!isPromptReady(prompt, draft)) {
    toast('请先完成必选项', true);
    return;
  }
  const answers = [];
  const summaryLines = [];
  const shortParts = [];
  for (const q of prompt.questions) {
    const item = draft[q.id] || { selected: [], custom: '' };
    const optMap = new Map((q.options || []).map(o => [o.id, o.label]));
    const selected_ids = (item.selected || []).filter(id => optMap.has(id));
    const selected_labels = selected_ids.map(id => optMap.get(id));
    const custom_text = (item.custom || '').trim();
    if (!selected_ids.length && !custom_text) continue;
    answers.push({
      question_id: q.id,
      label: q.label,
      selected_ids,
      selected_labels,
      ...(custom_text ? { custom_text } : {}),
    });
    const parts = [...selected_labels];
    if (custom_text) parts.push(selected_labels.length ? `补充：${custom_text}` : custom_text);
    shortParts.push(parts.join('、'));
    summaryLines.push(prompt.questions.length === 1 ? `已选择：${parts.join('、')}` : `${q.label}：${parts.join('、')}`);
  }
  if (!answers.length) return;
  const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
    ? [message.senderId] : [];
  const payload = {
    text: summaryLines.join('\n'),
    mentions,
    reply_to: messageRef(message.id),
    prompt_response: { prompt_message_id: message.id, answers },
  };
  ui.promptSubmitting.add(msgId);
  render();
  try {
    if (resolved.crossRoom) {
      await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() });
      ui.promptDrafts.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
      clearRoomPendingPromptOptimistic(room.id, message.id);
      const compactAns = shortParts.filter(Boolean).join(' · ').slice(0, 60);
      if (resolved.hubKey && resolved.hubItem) {
        scheduleHubItemExit(resolved.hubKey, {
          kind: 'question',
          item: resolved.hubItem,
          statusText: compactAns ? `已提交至「${room.name || '群聊'}」：${compactAns}` : `已提交至「${room.name || '群聊'}」`,
          tone: 'ok',
          holdMs: 1200,
        });
      }
      scheduleRefresh(180);
    } else {
      const entry = queueLocalMessage(room.id, payload, []);
      await sendLocalMessage(entry, true);
      ui.promptDrafts.delete(msgId);
      ui.collapsedPromptDocks.delete(msgId);
      ui.expandedPromptDocks.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
    }
  } finally {
    ui.promptSubmitting.delete(msgId);
    render();
  }
}

export async function skipPromptCard(msgId, targetRoomId = null) {
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt?.questions?.length) return;
  const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
    ? [message.senderId] : [];
  const kind = prompt.kind || 'question';
  const payload = {
    text: kind === 'secret' ? '已取消' : kind === 'permission' ? '已跳过权限确认' : '已跳过选择，由你自行处理',
    mentions,
    reply_to: messageRef(message.id),
    prompt_response: { prompt_message_id: message.id, skipped: true, answers: [] },
  };
  ui.promptSubmitting.add(msgId);
  render();
  try {
    if (resolved.crossRoom) {
      await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() });
      ui.promptDrafts.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
      clearRoomPendingPromptOptimistic(room.id, message.id);
      if (resolved.hubKey && resolved.hubItem) {
        scheduleHubItemExit(resolved.hubKey, {
          kind: 'question',
          item: resolved.hubItem,
          statusText: `${kind === 'secret' ? '已取消' : '已跳过'} · 「${room.name || '群聊'}」`,
          tone: 'muted',
          holdMs: 950,
        });
      }
      scheduleRefresh(180);
    } else {
      const entry = queueLocalMessage(room.id, payload, []);
      await sendLocalMessage(entry, true);
      ui.promptDrafts.delete(msgId);
      ui.collapsedPromptDocks.delete(msgId);
      ui.expandedPromptDocks.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
    }
  } finally {
    ui.promptSubmitting.delete(msgId);
    render();
  }
}
