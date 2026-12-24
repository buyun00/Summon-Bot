import { randomUUID } from 'node:crypto';
import { summonHubRoomId } from '../bot-management/roles.mjs';
import { reject } from './contract.mjs';
import { activeItemsForRoom } from './speed-panel.mjs';
import { cleanText, speedSettingRecords, speedAdviceRecords, windowKeyOf } from './speed-records.mjs';
import { projectTankQuota, anchoredWindowReset } from './speed-quota.mjs';

function buildTankAutoSig(service, tank, tankQuota) {
  if (!tank || !tankQuota) return null;
  return `${tankQuota.windows.map(w => `${w.window_key || windowKeyOf(w)}:${w.remaining_percent}:${anchoredWindowReset(service.windowSamples, tank.id, w)}`).join('|')}||${tankQuota.reset_credits?.status === 'known' ? tankQuota.reset_credits.availableCount : 'u'}||${tankQuota.balance_label || ''}`;
}

function publishTankAdvice(service, args = {}) {
  const tankId = typeof args.tank_id === 'string' && args.tank_id.trim() ? args.tank_id.trim() : null;
  if (!tankId) reject('invalid_arguments', '发布 Tank 级加速建议需要 tank_id');

  const activeContexts = service.collectActiveTankContexts?.() || [];
  const tankCtx = activeContexts.find(c => c.tank_id === tankId);
  if (!tankCtx) {
    return { ok: false, code: 'no_active_speed', reason: '该额度池当前没有开启中的加速设置，无需发送建议' };
  }

  const message = cleanText(args.message || args.summary, 600);
  if (!message) reject('invalid_arguments', '建议内容 message 不能为空');
  const headline = cleanText(args.headline || args.title || '额度与加速建议', 100);
  const recommendedAction = ['turn_off', 'view_resets', 'keep_on'].includes(args.recommended_action)
    ? args.recommended_action
    : 'turn_off';
  const requestedCard = args.surface === 'hub_card' || args.surface === 'private_card';
  const contextSignature = cleanText(args.context_signature || '', 240) || tankCtx.snapshot_signature;

  const affectedScopes = tankCtx.active_scopes || [];
  const affectedRoomIds = [...new Set([
    ...affectedScopes.map(s => s.room_id),
    ...((tankCtx.inherited_codex_speed?.active_codex_rooms || []).map(r => r.room_id)),
  ].filter(Boolean))];
  const targetRevisions = Object.fromEntries(affectedScopes.map(s => [s.id, s.revision || 1]));

  // Strict idempotency: if an open Tank-level advice with the exact same context_signature already exists
  // at equal or stronger visibility, skip without withdrawing or re-posting duplicate cards.
  const existingOpen = service.listAdvice({ tankId, scope: 'tank', status: 'open' });
  const identical = existingOpen.find(prev =>
    prev.context_signature
    && contextSignature
    && prev.context_signature === contextSignature
    && (prev.surface === 'private_card' || !requestedCard),
  );
  if (identical) {
    service.markTankEvaluated(tankId, contextSignature, {
      resetCreditsSig: tankCtx.reset_credits_sig,
      quota: tankCtx.quota,
      downgraded: tankCtx.downgraded,
    });
    return { ok: true, idempotent: true, skipped: true, advice: identical, card_message_id: identical.card_message_id || null };
  }

  // Respect prior user "Keep on" acknowledgement when context hasn't materially changed
  const tankKeepOn = service.getTankState?.(tankId)?.keep_on_ack || null;
  if (contextSignature && tankKeepOn?.context_signature && tankKeepOn.context_signature === contextSignature) {
    service.markTankEvaluated(tankId, contextSignature, {
      resetCreditsSig: tankCtx.reset_credits_sig,
      quota: tankCtx.quota,
      downgraded: tankCtx.downgraded,
    });
    return { ok: false, code: 'already_kept_on', reason: '用户已针对相同额度状态选择保持开启，跳过重复提醒' };
  }

  const nowIso = new Date().toISOString();
  const adviceId = `spadv_${randomUUID().slice(0, 12)}`;
  const windowResets = tankCtx.quota
    ? Object.fromEntries(tankCtx.quota.windows.map(w => [w.window_key || windowKeyOf(w), anchoredWindowReset(service.windowSamples, tankId, w) || null]))
    : {};

  // Withdraw older open Tank-level advice so only the freshest suggestion remains open
  for (const prev of existingOpen) {
    settleAdvice(service, prev, 'withdrawn', '已由最新建议替代');
  }

  const hubRoom = service.store.get('rooms', summonHubRoomId) || service.getRoom?.()?.ensureSummonHubRoom?.() || null;
  const hasTurnOffTarget = affectedScopes.length > 0 || (Boolean(tankCtx.inherited_codex_speed) && affectedRoomIds.length > 0);
  const effectiveRecommendedAction = (!hasTurnOffTarget && recommendedAction === 'turn_off') ? 'view_resets' : recommendedAction;
  const offButtonLabel = affectedScopes.length > 1 || affectedRoomIds.length > 1
    ? '关闭全部加速'
    : (affectedScopes[0]?.speed === 'ultrafast' ? '关闭超高速' : '关闭加速');
  const speedTier = affectedScopes.some(s => s.speed === 'ultrafast') ? 'ultrafast' : 'fast';

  let cardMessageId = null;
  const proactiveSettings = service.getNerves()?.readProactiveSettings?.();
  const canPostHubCard = requestedCard && proactiveSettings?.implicit_proactive_enabled !== false;
  if (canPostHubCard && hubRoom && service.getRoom?.()) {
    try {
      const sent = service.getRoom().send(summonHubRoomId, {
        text: message,
        card: {
          kind: 'speed_advice',
          status: 'open',
          title: headline,
          summary: message,
          badge: '仅你可见',
          source_room_id: summonHubRoomId,
          source_room_name: hubRoom.name || 'Summon',
          speed_advice_id: adviceId,
          speed_setting_id: `tank:${tankId}`,
          speed_revision: 0,
          speed_tier: speedTier,
          speed_label: offButtonLabel,
          speed_action_kind: effectiveRecommendedAction,
          private_to_user: true,
        },
      }, 'system', { excludeFromContext: true });
      cardMessageId = sent?.message?.id || null;
    } catch {}
  }

  const saved = service.store.save(speedAdviceRecords, {
    id: adviceId,
    scope: 'tank',
    room_id: summonHubRoomId,
    setting_id: `tank:${tankId}`,
    settings_revision: 0,
    tank_id: tankId,
    affected_room_ids: affectedRoomIds,
    target_revisions: targetRevisions,
    includes_inherited_codex: Boolean(tankCtx.inherited_codex_speed),
    headline,
    message,
    recommended_action: effectiveRecommendedAction,
    surface: cardMessageId ? 'private_card' : 'panel',
    card_message_id: cardMessageId,
    context_signature: contextSignature,
    window_resets: windowResets,
    status: 'open',
    created_at: nowIso,
    updated_at: nowIso,
  });

  service.markTankEvaluated(tankId, contextSignature, {
    resetCreditsSig: tankCtx.reset_credits_sig,
    quota: tankCtx.quota,
    downgraded: tankCtx.downgraded,
  });

  const emitRooms = new Set([summonHubRoomId, ...affectedRoomIds]);
  for (const rid of emitRooms) {
    service.emit('inference_speed', { roomId: rid, adviceId: saved.id, tankId });
    service.emit('room', { id: rid });
  }
  return { ok: true, advice: saved, card_message_id: cardMessageId };
}

export function publishAdvice(service, args = {}, context = { actor: { kind: 'platform', id: 'platform' } }) {
  if (args.scope === 'tank' || (args.tank_id && !args.room_id && !args.setting_id)) {
    return publishTankAdvice(service, args);
  }

  const roomId = typeof args.room_id === 'string' && args.room_id.trim()
    ? args.room_id.trim()
    : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  if (!roomId) reject('invalid_arguments', '发布加速建议需要 room_id 或 tank_id');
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
  const requestedCard = args.surface === 'private_card' || args.surface === 'hub_card';
  const surface = requestedCard ? 'private_card' : 'panel';
  const tank = service.resolveTankForTarget({ connectionId: targetSetting.connection_id, engineId: targetSetting.engine_id });
  const tankQuota = tank ? projectTankQuota(service.windowSamples, tank) : null;
  const autoSig = buildTankAutoSig(service, tank, tankQuota);
  const contextSignature = cleanText(args.context_signature || '', 240) || autoSig;

  // Strict idempotency on identical open advice
  const existingOpen = service.listAdvice({ roomId, settingId: targetSetting.id, status: 'open' });
  const identical = existingOpen.find(prev =>
    prev.context_signature
    && contextSignature
    && prev.context_signature === contextSignature
    && (prev.surface === 'private_card' || !requestedCard),
  );
  if (identical) {
    if (tank?.id) service.markTankEvaluated(tank.id, contextSignature, { quota: tankQuota });
    return { ok: true, idempotent: true, skipped: true, advice: identical, card_message_id: identical.card_message_id || null };
  }

  // Respect prior user "Keep on" acknowledgement when context hasn't materially changed
  const storedSetting = service.store.get(speedSettingRecords, targetSetting.id);
  if (contextSignature && storedSetting?.keep_on_ack?.revision === targetSetting.revision && storedSetting.keep_on_ack.context_signature === contextSignature) {
    if (tank?.id) service.markTankEvaluated(tank.id, contextSignature, { quota: tankQuota });
    return { ok: false, code: 'already_kept_on', reason: '用户已针对相同情况选择保持开启，跳过重复提醒' };
  }

  const nowIso = new Date().toISOString();
  const adviceId = `spadv_${randomUUID().slice(0, 12)}`;
  const windowResets = tankQuota
    ? Object.fromEntries(tankQuota.windows.map(w => [w.window_key || windowKeyOf(w), anchoredWindowReset(service.windowSamples, tank.id, w) || null]))
    : {};

  // Withdraw any older open advice for this same setting so only the freshest suggestion exists
  for (const prev of existingOpen) {
    settleAdvice(service, prev, 'withdrawn', '已由最新建议替代');
  }

  const cardMessageId = publishAdviceCard({ service, surface, targetSetting, roomId, message, headline, room, adviceId, recommendedAction });

  const saved = service.store.save(speedAdviceRecords, {
    id: adviceId,
    scope: 'room',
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

  if (tank?.id) {
    service.markTankEvaluated(tank.id, contextSignature, { quota: tankQuota });
  }
  service.emit('inference_speed', { roomId, adviceId: saved.id });
  service.emit('room', { id: roomId });
  return { ok: true, advice: saved, card_message_id: cardMessageId };
}

function actOnTankAdvice(service, advice, cleanAction, reason, context) {
  const tankId = advice.tank_id;
  const affectedRooms = new Set([summonHubRoomId, ...(advice.affected_room_ids || [])].filter(Boolean));
  const nowIso = new Date().toISOString();

  if (cleanAction === 'turn_off') {
    // STRICT WHITELIST: an old Tank advice card may ONLY turn off the exact setting IDs & revisions
    // recorded when the card was generated — NEVER turn off settings activated or re-activated later!
    const targetRevs = advice.target_revisions && typeof advice.target_revisions === 'object' ? advice.target_revisions : {};
    const clearedIds = [];
    let anyInFlight = false;
    for (const [settingId, expectedRev] of Object.entries(targetRevs)) {
      const liveSetting = service.store.get(speedSettingRecords, settingId);
      if (!liveSetting || !liveSetting.active) continue;
      if ((liveSetting.revision || 1) !== Number(expectedRev)) continue;
      affectedRooms.add(liveSetting.room_id);
      try {
        const res = service.clearSpeed({
          room_id: liveSetting.room_id,
          setting_id: liveSetting.id,
          expected_revision: liveSetting.revision,
        }, context);
        if (Array.isArray(res?.cleared_ids)) clearedIds.push(...res.cleared_ids);
        if (res?.in_flight) anyInFlight = true;
      } catch {}
    }
    if (advice.includes_inherited_codex) {
      for (const rid of (advice.affected_room_ids || [])) {
        const engId = `speed:room_engine:${rid}:codex`;
        const liveEng = service.store.get(speedSettingRecords, engId);
        // Never overwrite an explicit room_engine setting created after this advice!
        if (liveEng && (liveEng.active || liveEng.override_inherited)) continue;
        try {
          const res = service.clearSpeed({ room_id: rid, scope: 'room_engine', engine_id: 'codex' }, context);
          if (Array.isArray(res?.cleared_ids)) clearedIds.push(...res.cleared_ids);
          if (res?.in_flight) anyInFlight = true;
        } catch {}
      }
    }
    const statusLabel = clearedIds.length
      ? (anyInFlight ? '已关闭后续加速' : '已关闭加速')
      : (advice.includes_inherited_codex ? '本机 Codex 全局配置仍为加速，请在对应群或 Codex 设置关闭' : '对应加速已关闭或已更新');
    settleAdvice(service, advice, 'turned_off', statusLabel);
    for (const rid of affectedRooms) {
      service.emit('inference_speed', { roomId: rid, adviceId: advice.id, tankId });
      service.emit('room', { id: rid });
    }
    return {
      ok: true,
      action: 'turn_off',
      cleared_ids: clearedIds,
      in_flight: anyInFlight,
      advice: service.getAdvice(advice.id),
      room_speed: service.roomSpeedSummary(advice.room_id || summonHubRoomId, { includePanel: true }),
    };
  }

  if (cleanAction === 'keep_on') {
    service.recordTankKeepOnAck?.(tankId, {
      contextSignature: advice.context_signature || null,
      reason: reason || advice.message,
      adviceId: advice.id,
    });
    // Obey the same target_revisions whitelist as turn_off so settings activated AFTER this card are untouched!
    const targetRevs = advice.target_revisions && typeof advice.target_revisions === 'object' ? advice.target_revisions : {};
    for (const [settingId, expectedRev] of Object.entries(targetRevs)) {
      const s = service.store.get(speedSettingRecords, settingId);
      if (!s || !s.active || (s.revision || 1) !== Number(expectedRev)) continue;
      affectedRooms.add(s.room_id);
      service.store.save(speedSettingRecords, {
        ...s,
        keep_on_ack: {
          revision: s.revision,
          reason: cleanText(reason || advice.message, 200),
          context_signature: advice.context_signature || null,
          acked_at: nowIso,
        },
        updated_at: nowIso,
      });
    }
    settleAdvice(service, advice, 'kept_on', '已保持开启');
    for (const rid of affectedRooms) {
      service.emit('inference_speed', { roomId: rid, adviceId: advice.id, tankId });
      service.emit('room', { id: rid });
    }
    return {
      ok: true,
      action: 'keep_on',
      advice: service.getAdvice(advice.id),
      room_speed: service.roomSpeedSummary(advice.room_id || summonHubRoomId, { includePanel: true }),
    };
  }

  settleAdvice(service, advice, 'withdrawn', '已收起建议');
  for (const rid of affectedRooms) {
    service.emit('inference_speed', { roomId: rid, adviceId: advice.id, tankId });
    service.emit('room', { id: rid });
  }
  return {
    ok: true,
    action: 'dismiss',
    advice: service.getAdvice(advice.id),
    room_speed: service.roomSpeedSummary(advice.room_id || summonHubRoomId, { includePanel: true }),
  };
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
      room_speed: service.roomSpeedSummary(advice.room_id || summonHubRoomId, { includePanel: true }),
    };
  }

  if (advice.scope === 'tank') {
    return actOnTankAdvice(service, advice, cleanAction, reason, context);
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
    if (advice.tank_id) {
      service.recordTankKeepOnAck?.(advice.tank_id, {
        contextSignature: advice.context_signature || null,
        reason: reason || advice.message,
        adviceId: advice.id,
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

export function withdrawAdviceForTank(service, tankId, reason = 'turned_off') {
  if (!tankId) return;
  const label = reason === 'turned_off' ? '加速已全部关闭' : '建议已失效';
  for (const adv of service.listAdvice({ tankId, scope: 'tank', status: 'open' })) {
    settleAdvice(service, adv, 'withdrawn', label);
    const emitRooms = new Set([summonHubRoomId, ...(adv.affected_room_ids || [])].filter(Boolean));
    for (const rid of emitRooms) {
      service.emit('inference_speed', { roomId: rid, adviceId: adv.id, tankId });
      service.emit('room', { id: rid });
    }
  }
}

export function syncTensionsAfterClear(service, _roomId) {
  service.resolveLegacySpeedQuotaTensions?.();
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
