import { loadFieldOverview, openFieldPanel } from '../attention.js';
import { api, scheduleRefresh, toast } from '../commands.js';
import { $ } from '../dom.js';
import { closeModal } from '../modals.js';
import { selectRoom } from '../navigation.js';
import { state } from '../state.js';

export const attentionActions = {
  'open-field-panel'() { return openFieldPanel(); },
  'refresh-field-panel'() { return loadFieldOverview(); },
  async 'dismiss-field-tension'({ element }) {
    const id = element.dataset.id;
    const rev = element.dataset.revision ? Number(element.dataset.revision) : undefined;
    if (!id) return;
    element.disabled = true;
    try {
      await api(`/api/field/tensions/${encodeURIComponent(id)}/dismiss`, 'POST', {
        ...(Number.isSafeInteger(rev) ? { revision: rev } : {}),
        reason: '用户已取消关注',
      });
      toast('已取消关注该事项');
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '取消失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'cancel-field-action'({ element }) {
    const id = element.dataset.id;
    if (!id) return;
    element.disabled = true;
    try {
      await api(`/api/field/actions/${encodeURIComponent(id)}/cancel`, 'POST', { reason: '用户手动取消后续动作' });
      toast('已取消该后续动作');
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '取消失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'field-idea-action'({ element }) {
    const id = element.dataset.id;
    const ideaAction = element.dataset.ideaAction;
    if (!id || !ideaAction) return;
    element.disabled = true;
    try {
      const res = await api(`/api/field/ideas/${encodeURIComponent(id)}/action`, 'POST', { action: ideaAction });
      if (ideaAction === 'adopt') {
        toast('已采纳建议并派发到群聊执行');
        if (res?.dispatched_room_id) {
          await closeModal($('#modal'), { suppressReturn: true });
          await selectRoom(res.dispatched_room_id);
          return;
        }
      } else if (ideaAction === 'snooze') {
        toast('已延后 24 小时再提醒');
      } else {
        toast('已忽略该建议');
      }
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'toggle-l4-shadow'({ element }) {
    const nextEnabled = element.dataset.enabled === '1';
    element.disabled = true;
    try {
      const saved = await api('/api/proactive-settings', 'PATCH', { l4_shadow_enabled: nextEnabled });
      state.proactiveSettings = saved;
      toast(nextEnabled ? '已开启 L4 影子评估模式' : '已切回正式主动触发模式');
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '切换失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'mandate-action'({ element }) {
    const id = element.dataset.id;
    const mandateAction = element.dataset.mandateAction;
    const ver = element.dataset.version ? Number(element.dataset.version) : undefined;
    if (!id || !mandateAction) return;
    element.disabled = true;
    try {
      await api(`/api/mandates/${encodeURIComponent(id)}/${encodeURIComponent(mandateAction)}`, 'POST', {
        ...(Number.isSafeInteger(ver) ? { version: ver } : {}),
      });
      const label = { confirm: '已确认常驻授权', pause: '已暂停授权并停止关联实验', resume: '已恢复授权', revoke: '已撤销授权并停止关联实验' }[mandateAction] || '已更新授权';
      toast(label);
      await loadFieldOverview({ silent: true });
      scheduleRefresh(120);
    } catch (error) {
      toast(error.message || '授权操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  },
  async 'jump-field-room'({ element }) {
    const targetRoomId = element.dataset.room;
    if (!targetRoomId) return;
    await closeModal($('#modal'), { suppressReturn: true });
    return selectRoom(targetRoomId);
  },
};
