import { api, loadCurrent, render, scheduleRefresh, toast } from '../commands.js';
import { $ } from '../dom.js';
import { buildHubIdeaVirtual, buildHubQuestionVirtual } from '../hub-feed.js';
import { nameOf } from '../identity.js';
import { syncRoomSpeedSummary } from '../inference-speed.js';
import { openMessageContextMenu } from '../menus.js';
import { selectRoom } from '../navigation.js';
import { scheduleHubItemExit } from '../prompts.js';
import { loadSummonDetail } from '../room-data.js';
import { composerKey, isSummonHubRoom, roomById, state, ui } from '../state.js';

export const hubActions = {
  'hub-filter-toggle'() {
    ui.menu = ui.menu === 'hub-filter' ? null : 'hub-filter';
    return render();
  },
  'hub-filter-set'({ element }) {
    ui.hubFilter = element.dataset.filter || 'all';
    ui.menu = null;
    return render();
  },
  'open-bubble-menu'({ element }) {
    const msgId = element.dataset.id;
    if (!msgId) return;
    const rect = element.getBoundingClientRect();
    openMessageContextMenu(msgId, rect.right - 140, rect.bottom + 6);
    return;
  },
  'jump-card-source'({ element }) {
    const targetRoomId = element.dataset.room;
    const targetMsgId = element.dataset.msgId || null;
    if (!targetRoomId) return;
    return selectRoom(targetRoomId, null, { highlightMessageId: targetMsgId });
  },
  async 'hub-card-action'({ element }) {
    const msgId = element.dataset.id;
    const cardAction = element.dataset.cardAction;
    if (!msgId || !cardAction) return;
    element.disabled = true;
    try {
      const res = await api(`/api/messages/${encodeURIComponent(msgId)}/card-action`, 'POST', { action: cardAction });
      if (cardAction === 'ack') toast('已标记知道了');
      else if (cardAction === 'snooze_reminder') toast('已顺延 1 小时后再提醒');
      else if (cardAction === 'less_like_this') toast('已记住：以后减少这类通知上浮');
      else if (cardAction === 'speed_keep_on') toast('已保持开启');
      else if (cardAction === 'speed_turn_off') toast(res?.notice || (res?.in_flight ? '后续加速已关闭，进行中的请求仍可能按原档计费。' : '已关闭加速'));
      else if (cardAction === 'speed_dismiss') toast('已收起建议');
      if (res?.room_speed && (ui.roomId || res.room_speed.room_id)) {
        syncRoomSpeedSummary(res.room_speed.room_id || ui.roomId, res.room_speed);
      }
      await loadCurrent();
      if (ui.detailOpen && isSummonHubRoom(ui.roomId)) void loadSummonDetail({ silent: true });
      if (cardAction.startsWith('speed_')) scheduleRefresh(150);
      render();
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'hub-idea-action'({ element }) {
    const ideaId = element.dataset.ideaId;
    const ideaAction = element.dataset.ideaAction;
    if (!ideaId || !ideaAction || ui.hubIdeaBusy.has(ideaId)) return;
    const idea = (state.openIdeas || []).find(item => item.id === ideaId);
    if (!idea) return;
    ui.hubIdeaBusy.add(ideaId);
    render();
    try {
      const res = await api(`/api/field/ideas/${encodeURIComponent(ideaId)}/action`, 'POST', { action: ideaAction });
      state.openIdeas = (state.openIdeas || []).filter(item => item.id !== ideaId);
      if (state.fieldSummary) state.fieldSummary.open_ideas = state.openIdeas.length;
      if (ui.draftIdeaTweak?.id === ideaId) ui.draftIdeaTweak = null;
      const roomLabel = res?.dispatched_room_name || idea.source_room_name || (idea.room_id ? roomById(idea.room_id)?.name : '') || '团队';
      const statusText = ideaAction === 'adopt'
        ? `已采纳，交由「${roomLabel}」推进`
        : ideaAction === 'snooze'
          ? '已延后 24 小时再提醒'
          : '已忽略这条建议';
      scheduleHubItemExit(`idea:${ideaId}`, {
        kind: 'idea',
        item: buildHubIdeaVirtual(idea),
        statusText,
        tone: ideaAction === 'adopt' ? 'ok' : 'muted',
        holdMs: ideaAction === 'adopt' ? 1250 : 900,
      });
      scheduleRefresh(200);
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      ui.hubIdeaBusy.delete(ideaId);
      render();
    }
    return;
  },
  'hub-idea-tweak'({ element }) {
    const ideaId = element.dataset.ideaId;
    const idea = (state.openIdeas || []).find(item => item.id === ideaId);
    if (!idea || !isSummonHubRoom(ui.roomId)) return;
    ui.draftIdeaTweak = idea;
    ui.hubCrossReply = null;
    delete ui.draftReplies[composerKey(ui.roomId)];
    render();
    $('#message-input')?.focus();
    return;
  },
  'cancel-idea-tweak'() {
    ui.draftIdeaTweak = null;
    return render();
  },
  'hub-cross-reply'({ element }) {
    const targetRoomId = element.dataset.targetRoom;
    const msgId = element.dataset.msgId || null;
    const taskId = element.dataset.taskId || null;
    const hubKey = element.dataset.hubKey || null;
    if (!targetRoomId || !isSummonHubRoom(ui.roomId)) return;
    const targetRoom = roomById(targetRoomId);
    const list = Array.isArray(targetRoom?.pending_prompts)
      ? targetRoom.pending_prompts
      : (targetRoom?.pending_prompt ? [targetRoom.pending_prompt] : []);
    const hit = list.find(p => (msgId && p.message_id === msgId) || (taskId && p.task_id === taskId)) || list[0] || null;
    ui.hubCrossReply = {
      roomId: targetRoomId,
      roomName: targetRoom?.name || '群聊',
      messageId: hit?.message_id || msgId,
      taskId: hit?.task_id || taskId,
      senderId: hit?.sender_id || targetRoom?.lead_bot_id || null,
      senderName: hit?.sender_name || nameOf(hit?.sender_id || targetRoom?.lead_bot_id) || targetRoom?.name || '伙伴',
      preview: hit?.preview || hit?.title || '提问',
      hubKey: hubKey || `q:${targetRoomId}:${hit?.message_id || msgId || taskId || 'pending'}`,
      hubItem: hit ? buildHubQuestionVirtual(targetRoom, hit) : null,
    };
    ui.draftIdeaTweak = null;
    delete ui.draftReplies[composerKey(ui.roomId)];
    render();
    $('#message-input')?.focus();
    return;
  },
  'cancel-hub-cross-reply'() {
    ui.hubCrossReply = null;
    return render();
  },
  async 'remove-surface-pref'({ element }) {
    const rule = element.dataset.rule;
    if (!rule) return;
    element.disabled = true;
    try {
      await api('/api/summon/preferences/remove', 'POST', { rule });
      toast('已移除该上浮偏好');
      await loadSummonDetail({ silent: true });
    } catch (error) {
      toast(error.message || '移除失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'toggle-hub-webhooks'() {
    ui.hubShowWebhooks = !ui.hubShowWebhooks;
    render();
    if (ui.hubShowWebhooks) {
      await loadCurrent();
      render();
    }
    return;
  },
};
