import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { activeItemsForRoom } from './speed-panel.mjs';
import { cleanText, speedSettingRecords, speedAdviceRecords } from './speed-records.mjs';
import { projectTankQuota, anchoredWindowReset } from './speed-quota.mjs';

export function publishAdvice(service, args = {}, context = { actor: { kind: 'platform', id: 'platform' } }) {
  const roomId = typeof args.room_id === 'string' && args.room_id.trim()
    ? args.room_id.trim()
    : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  if (!roomId) reject('invalid_arguments', '发布加速建议需要 room_id');
  const room = service.store.get('rooms', roomId);
  if (!room || room.archivedAt) reject('room_not_found', '找不到目标群聊', 404);

  const activeItems = activeItemsForRoom(service, roomId);
  const targetSetting = args.setting_id
    ? activeItems.find(it => it.id === args.setting_id)
    : activeItems[0];
  if (!targetSetting) {
    return { ok: false, code: 'no_active_speed', reason: '该群当前没有开启中的加速设置，无需发送建议' };
  }
  if (args.expected_revision != null && Number(args.expected_revision) !== targetSetting.revision) {
    return { ok: false, code: 'stale_revision', reason: '加速设置版本已变化，已取消过时建议', current_revision: targetSetting.revision };
  }

  const message = cleanText(args.message || args.summary, 600);
  if (!message) reject('invalid_arguments', '建议内容 message 不能为空');
  const headline = cleanText(args.headline || args.title || '加速建议', 100);
  const recommendedAction = ['turn_off', 'view_resets', 'keep_on'].includes(args.recommended_action)
    ? args.recommended_action
    : 'turn_off';
  const surface = args.surface === 'private_card' ? 'private_card' : 'panel';
  const tank = service.resolveTankForTarget({ connectionId: targetSetting.connection_id, engineId: targetSetting.engine_id });
  const tankQuota = tank ? projectTankQuota(service.windowSamples, tank) : null;
  const autoSig = tankQuota
    ? `${tankQuota.windows.map(w => `${w.limit_id}:${w.duration_minutes}:${w.remaining_percent}:${anchoredWindowReset(service.windowSamples, tank.id, w)}`).join('|')}||${tankQuota.reset_credits?.status === 'known' ? tankQuota.reset_credits.availableCount : 'u'}||${tankQuota.balance_label || ''}`
    : null;
  const contextSignature = cleanText(args.context_signature || '', 200) || autoSig;

  // Respect prior user "Keep on" acknowledgement when context hasn't materially changed
  const storedSetting = service.store.get(speedSettingRecords, targetSetting.id);
  if (contextSignature && storedSetting?.keep_on_ack?.revision === targetSetting.revision && storedSetting.keep_on_ack.context_signature === contextSignature) {
    return { ok: false, code: 'already_kept_on', reason: '用户已针对相同情况选择保持开启，跳过重复提醒' };
  }

  const nowIso = new Date().toISOString();
  const adviceId = `spadv_${randomUUID().slice(0, 12)}`;
  const windowResets = tankQuota
    ? Object.fromEntries(tankQuota.windows.map(w => [`${w.limit_id || 'default'}:${w.duration_minutes || 0}`, anchoredWindowReset(service.windowSamples, tank.id, w) || null]))
    : {};

  // Withdraw any older open advice for this same setting so only the freshest suggestion exists
  for (const prev of service.listAdvice({ roomId, settingId: targetSetting.id, status: 'open' })) {
    settleAdvice(service, prev, 'withdrawn', '已由最新建议替代');
  }

  const cardMessageId = publishAdviceCard({ service, surface, targetSetting, roomId, message, headline, room, adviceId, recommendedAction });

  const saved = service.store.save(speedAdviceRecords, {
    id: adviceId,
    room_id: roomId,
    setting_id: targetSetting.id,
    settings_revision: targetSetting.revision,
    tank_id: tank?.id || null,
    tension_id: args.tension_id || null,
    headline,
    message,
    recommended_action: recommendedAction,
    surface: cardMessageId ? 'private_card' : 'panel',
    card_message_id: cardMessageId,
    context_signature: contextSignature,
    window_resets: windowResets,
    status: 'open',
    created_at: nowIso,
    updated_at: nowIso,
  });

  service.emit('inference_speed', { roomId, adviceId: saved.id });
  service.emit('room', { id: roomId });
  return { ok: true, advice: saved, card_message_id: cardMessageId };
}

export function actOnAdvice(service, adviceId, { action, expected_revision = null, reason = '' } = {}, context = { actor: { kind: 'user', id: 'user' } }) {
  const advice = service.getAdvice(adviceId);
  if (!advice) reject('advice_not_found', '找不到对应的加速建议', 404);
  const cleanAction = String(action || '').trim().toLowerCase();
  if (!['keep_on', 'turn_off', 'dismiss'].includes(cleanAction)) {
    reject('invalid_action', '不支持的建议操作');
  }
  if (advice.status !== 'open') {
    return {
      ok: true,
      already_settled: true,
      status: advice.status,
      advice,
      room_speed: service.roomSpeedSummary(advice.room_id, { includePanel: true }),
    };
  }

  const setting = service.store.get(speedSettingRecords, advice.setting_id);
  const revToVerify = expected_revision != null ? Number(expected_revision) : advice.settings_revision;

  // Prevent stale advice cards from acting on a later re-activation!
  if (cleanAction === 'turn_off') {
    const isInheritedAdvice = !setting && advice.settings_revision === 0 && advice.setting_id?.startsWith('speed:room_engine:');
    if (!isInheritedAdvice && (!setting || !setting.active)) {
      settleAdvice(service, advice, 'withdrawn', '加速已关闭');
      return { ok: true, already_off: true, advice: service.getAdvice(adviceId) };
    }
    if (setting && revToVerify != null && Number.isFinite(revToVerify) && revToVerify > 0 && (setting.revision || 0) !== revToVerify) {
      settleAdvice(service, advice, 'withdrawn', '该建议已过期（加速已重新设置）');
      reject('stale_revision', '该建议对应较早的加速设置，不能关闭后来重新开启的加速。', 409, { current_revision: setting.revision });
    }
    const cleared = service.clearSpeed({
      room_id: advice.room_id,
      setting_id: advice.setting_id,
      ...(setting ? { expected_revision: setting.revision } : { scope: 'room_engine', engine_id: 'codex' }),
    }, context);
    settleAdvice(service, advice, 'turned_off', cleared.in_flight ? '已关闭后续加速' : '已关闭加速');
    return { ok: true, action: 'turn_off', ...cleared };
  }

  const nowIso = new Date().toISOString();
  if (cleanAction === 'keep_on') {
    if (setting && setting.active && setting.revision === advice.settings_revision) {
      service.store.save(speedSettingRecords, {
        ...setting,
        keep_on_ack: {
          revision: setting.revision,
          reason: cleanText(reason || advice.message, 200),
          context_signature: advice.context_signature || null,
          acked_at: nowIso,
        },
        updated_at: nowIso,
      });
    }
    settleAdvice(service, advice, 'kept_on', '已保持开启');
    service.emit('inference_speed', { roomId: advice.room_id, adviceId: advice.id });
    service.emit('room', { id: advice.room_id });
    return {
      ok: true,
      action: 'keep_on',
      advice: service.getAdvice(adviceId),
      room_speed: service.roomSpeedSummary(advice.room_id, { includePanel: true }),
    };
  }

  settleAdvice(service, advice, 'withdrawn', '已收起建议');
  service.emit('inference_speed', { roomId: advice.room_id, adviceId: advice.id });
  service.emit('room', { id: advice.room_id });
  return {
    ok: true,
    action: 'dismiss',
    advice: service.getAdvice(adviceId),
    room_speed: service.roomSpeedSummary(advice.room_id, { includePanel: true }),
  };
}

export function settleAdvice(service, advice, status, statusLabel) {
  if (!advice) return;
  const nowIso = new Date().toISOString();
  service.store.save(speedAdviceRecords, {
    ...advice,
    status,
    status_label: statusLabel,
    updated_at: nowIso,
  });
  if (advice.card_message_id && service.getRoom()?.updateMessageCard) {
    try {
      service.getRoom().updateMessageCard(advice.card_message_id, {
        status: status === 'turned_off' ? 'turned_off' : (status === 'kept_on' ? 'kept_on' : 'withdrawn'),
        status_label: statusLabel,
        acted_at: nowIso,
      });
    } catch {}
  }
}

export function withdrawAdviceForSetting(service, settingId, reason = 'setting_changed') {
  const label = reason === 'turned_off' ? '已关闭加速' : (reason === 'task_ended' ? '任务已结束' : '建议已失效');
  for (const adv of service.listAdvice({ settingId, status: 'open' })) {
    settleAdvice(service, adv, 'withdrawn', label);
  }
}

export function syncTensionsAfterClear(service, roomId) {
  const field = service.getField();
  if (!field) return;
  const activeAll = service.listSettings({ activeOnly: true });
  if (activeAll.length === 0) {
    const openSpeedTensions = field.listTensions({ actor: { kind: 'user', id: 'user' }, domain: 'room.work', tension_type: 'interaction' })
      .filter(t => String(t.subject || '').startsWith('speed:quota:'));
    for (const t of openSpeedTensions) {
      try { field.resolveTension(t.id, t.revision, { kind: 'platform', id: 'platform' }, '加速模式已全部关闭'); } catch {}
    }
  }
}

function publishAdviceCard({ service, surface, targetSetting, roomId, message, headline, room, adviceId, recommendedAction }) {
  let cardMessageId = null;
  const proactiveSettings = service.getNerves()?.readProactiveSettings?.();
  const canPostPrivateCard = surface === 'private_card' && proactiveSettings?.implicit_proactive_enabled !== false;
  if (canPostPrivateCard && service.getRoom()) {
    const offButtonLabel = targetSetting.speed === 'ultrafast' ? '关闭超高速' : '关闭本群加速';
    try {
      const sent = service.getRoom().send(roomId, {
        text: message,
        card: {
          kind: 'speed_advice',
          status: 'open',
          title: headline,
          summary: message,
          badge: '仅你可见',
          source_room_id: roomId,
          source_room_name: room.name || '',
          speed_advice_id: adviceId,
          speed_setting_id: targetSetting.id,
          speed_revision: targetSetting.revision,
          speed_tier: targetSetting.speed,
          speed_label: offButtonLabel,
          speed_action_kind: recommendedAction,
          private_to_user: true,
        },
      }, 'system', { excludeFromContext: true });
      cardMessageId = sent?.message?.id || null;
    } catch {}
  }
  return cardMessageId;
}
