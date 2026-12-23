import { summonHubRoomId } from '../bot-management/roles.mjs';
import { reject, user } from '../platform/contract.mjs';
import { runIdeaAction } from './idea-actions.mjs';

async function updateMandate({ platform, room }, messageId, card, cleanAction, version, nowIso) {
  if (cleanAction === 'confirm_mandate') {
    const mandate = platform.cognitionStore.confirmMandate(card.mandate_id, {
      version: version ?? card.mandate_version ?? null,
      actor: user,
      source_message_id: messageId,
    });
    const updated = room.updateMessageCard(messageId, {
      status: 'confirmed',
      status_label: '已授权生效',
      mandate_version: mandate.version,
      acted_at: nowIso,
    });
    return { ok: true, mandate, message: updated };
  }
  const pauseOnly = cleanAction === 'pause_mandate';
  const res = await platform.attentionScheduler.revokeMandateAndStopExperiments(card.mandate_id, {
    actor: user,
    reason: pauseOnly ? 'paused_from_card' : 'revoked_from_card',
    pauseOnly,
  });
  const updated = room.updateMessageCard(messageId, {
    status: pauseOnly ? 'paused' : 'revoked',
    status_label: pauseOnly ? '已暂停' : '已撤销',
    mandate_version: res.mandate.version,
    acted_at: nowIso,
  });
  return { ok: true, ...res, message: updated };
}

async function snoozeReminder({ platform, room, mutation, clientId }, messageId, msg, args, nowIso) {
  const { card } = msg;
  const minutes = Math.max(5, Math.min(24 * 60, Number(args.minutes) || 60));
  const dueIso = new Date(Date.now() + minutes * 60_000).toISOString();
  const hubRoom = platform.store.get('rooms', summonHubRoomId) || room.ensureSummonHubRoom();
  const leadBotId = hubRoom?.lead_bot_id || platform.manager.ensureSummonLead().id;
  const noteText = String(card.summary || msg.content || '提醒事项').trim().slice(0, 360);
  const wakeup = await mutation('set_wakeup', {
    subscription: 'new',
    bot: { kind: 'bot', id: leadBotId },
    event_or_time: {
      kind: 'time',
      at: dueIso,
      scope: { kind: 'room', id: summonHubRoomId },
      note: `顺延提醒：${noteText}`,
    },
  }, clientId);
  const label = minutes === 60 ? '已顺延 1 小时' : `已顺延 ${minutes} 分钟`;
  const updated = room.updateMessageCard(messageId, {
    status: 'snoozed',
    status_label: label,
    acted_at: nowIso,
  });
  return { ok: true, message: updated, wakeup };
}

export async function runCardAction(context, messageId, args) {
  const { platform, room, emit } = context;
  const msg = room.getMessage(messageId);
  if (!msg || !msg.card) reject('card_not_found', '未找到对应卡片消息', 404);
  const card = msg.card;
  const cleanAction = String(args.action || '').trim().toLowerCase();
  const nowIso = new Date().toISOString();
  if (cleanAction === 'ack') {
    const updated = room.updateMessageCard(messageId, {
      status: 'acked',
      status_label: '知道了',
      acted_at: nowIso,
    });
    if (card.delivery_meta?.result_id) {
      platform.cognitionStore?.markResultConfirmed?.({
        user_id: user.id,
        result_id: card.delivery_meta.result_id,
        result_revision: card.delivery_meta.result_revision || 1,
      });
    }
    return { ok: true, message: updated };
  }
  if (card.kind === 'speed_advice' && card.speed_advice_id && ['speed_keep_on', 'speed_turn_off', 'speed_dismiss'].includes(cleanAction)) {
    const actionMap = { speed_keep_on: 'keep_on', speed_turn_off: 'turn_off', speed_dismiss: 'dismiss' };
    const res = platform.inferenceSpeed.actOnAdvice(card.speed_advice_id, {
      action: actionMap[cleanAction],
      expected_revision: args.expected_revision ?? card.speed_revision ?? null,
      reason: args.reason || '',
    }, { actor: user });
    return { ...res, message: room.getMessage(messageId) };
  }
  if (card.kind === 'mandate' && card.mandate_id && ['confirm_mandate', 'pause_mandate', 'revoke_mandate'].includes(cleanAction)) {
    return updateMandate(context, messageId, card, cleanAction, args.version, nowIso);
  }
  if (card.policy_lease_key && cleanAction.startsWith('policy_')) {
    const res = platform.tensionSupervisor.resolveModelPolicyAction(card.policy_lease_key, cleanAction, { messageId });
    return { ...res, message: room.getMessage(messageId) };
  }
  if (cleanAction === 'snooze_reminder') return snoozeReminder(context, messageId, msg, args, nowIso);
  if (cleanAction === 'less_like_this') {
    const sourceLabel = card.source_room_name || card.title || card.source_bot_name || '该来源';
    const customRule = typeof args.rule === 'string' && args.rule.trim()
      ? args.rule.trim()
      : `尽量减少「${sourceLabel}」常规动态上浮到 Summon 主群，仅保留真正需要处理或异常告警的消息`;
    const prefRes = platform.addSurfacePreference(customRule, {
      labels: [sourceLabel, card.source_room_name, card.title, card.source_bot_name].filter(Boolean),
      sourceRoomId: card.source_room_id || null,
      sourceKey: card.source_key || null,
      allowUrgent: true,
    });
    const updated = room.updateMessageCard(messageId, {
      status: 'dismissed',
      status_label: '已记住少推这类',
      acted_at: nowIso,
    });
    emit('host_profile');
    return { ok: true, message: updated, preferences: prefRes.items, rule: customRule };
  }
  if (['adopt', 'adopted', 'snooze', 'snoozed', 'dismiss', 'dismissed'].includes(cleanAction)) {
    if (card.idea_id) {
      const ideaRes = await runIdeaAction(context, card.idea_id, { ...args, action: cleanAction });
      return { ok: true, idea: ideaRes, message: room.getMessage(messageId), dispatched_room_id: ideaRes.dispatched_room_id || null };
    }
    const statusMap = { adopt: 'adopted', adopted: 'adopted', snooze: 'snoozed', snoozed: 'snoozed', dismiss: 'dismissed', dismissed: 'dismissed' };
    const labelMap = { adopted: '已采纳', snoozed: '已延后 24 小时', dismissed: '已忽略' };
    const nextStatus = statusMap[cleanAction];
    const updated = room.updateMessageCard(messageId, {
      status: nextStatus,
      status_label: labelMap[nextStatus],
      acted_at: nowIso,
    });
    return { ok: true, message: updated };
  }
  reject('invalid_card_action', `不支持的卡片动作: ${cleanAction}`);
}
