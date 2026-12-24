import { billingTermsForTarget, isAcceleratedSpeed, normalizeSpeed, readLocalCodexInheritedSpeed, speedDisplayLabel } from '../models/inference-speed.mjs';
import { assertRevision, reject } from './contract.mjs';
import { checkAuthForActor } from './speed-targets.mjs';
import { withdrawAdviceForSetting, settleAdvice, syncTensionsAfterClear } from './speed-advice.mjs';
import { speedSettingId, speedSettingRecords } from './speed-records.mjs';
import { roomHasCodexInheritedActivity } from './speed-panel.mjs';

export async function setSpeed(service, args = {}, context = { actor: { kind: 'user', id: 'user' } }) {
  const { speed, scopeKind, roomId } = parseSpeedRequest(args, context, service);

  if (speed === 'standard') {
    return service.clearSpeed({
      room_id: roomId,
      scope: scopeKind,
      task_id: args.task_id || null,
      session_id: args.session_id || null,
      engine_id: args.engine_id || null,
      expected_revision: args.expected_revision ?? args.revision,
    }, context);
  }

  let targetCaps, connectionId = null, protocol = null, modelId = null, engineId = null, taskId = null, sessionId = null, taskTitle = null;
  if (scopeKind === 'room_chat') {
    const botId = context?.actor?.kind === 'bot' ? context.actor.id : null;
    const target = service.resolveRoomChatTarget(roomId, botId);
    if (!target) {
      return { ok: false, code: 'model_unconfigured', reason: '当前群尚未配置可用的主对话模型连接', preserved: true };
    }
    if (!checkAuthForActor(service, context?.actor, target.connection.id)) {
      return { ok: false, code: 'connection_forbidden', reason: '当前角色无权使用该模型连接', preserved: true };
    }
    targetCaps = target.capabilities;
    connectionId = target.connection.id;
    protocol = target.capabilities.protocol;
    modelId = target.modelId;
  } else {
    engineId = String(args.engine_id || 'codex').trim();
    if (scopeKind === 'task_engine') {
      taskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
      sessionId = typeof args.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : null;
      if (!taskId && !sessionId) {
        reject('invalid_arguments', '为单次任务开启加速时需提供 task_id 或 session_id');
      }
      const taskRec = taskId ? service.getTasks()?.get?.(taskId) : null;
      if (taskId && (!taskRec || taskRec.room_id !== roomId)) {
        reject('task_not_found', '找不到当前群对应的目标任务', 404);
      }
      if (taskRec && ['completed', 'cancelled'].includes(taskRec.status)) {
        return { ok: false, code: 'task_closed', reason: '该任务已结束或取消，无法开启加速', preserved: true };
      }
      taskTitle = taskRec?.title || null;
    }
    const target = await service.resolveEngineTarget(engineId, { modelId: args.model || null });
    if (!target.engine || !target.engine.available) {
      return { ok: false, code: 'engine_unavailable', reason: `工作引擎 ${engineId} 当前不可用或未启用`, preserved: true };
    }
    targetCaps = target.capabilities;
    protocol = target.capabilities.protocol;
    modelId = target.modelId;
  }

  const terms = checkSpeedTerms({ targetCaps, speed, engineId, args, context, modelId, connectionId });
  if (terms.ok === false) return terms;
  const { tierCap, billing } = terms;

  const { id, saved } = saveSpeedSetting({ service, roomId, scopeKind, taskId, sessionId, engineId, args, taskTitle, connectionId, protocol, modelId, speed, tierCap, billing, context });

  withdrawAdviceForSetting(service, id, 'setting_updated');
  service.emit('inference_speed', { roomId, settingId: id, revision: saved.revision });
  service.emit('room', { id: roomId });

  // Hard event: user enabled or changed acceleration -> wake platform Tank QuotaAdvisor asynchronously.
  try {
    const tank = service.resolveTankForTarget({ connectionId, engineId });
    if (tank?.id) service.onSpeedActivated?.(tank.id, { reason: 'speed_activated' });
  } catch {}

  const summary = service.roomSpeedSummary(roomId, { includePanel: true });
  return {
    ok: true,
    setting: saved,
    billing,
    room_speed: summary,
  };
}

export function clearSpeed(service, args = {}, context = { actor: { kind: 'user', id: 'user' } }) {
  const roomId = typeof args.room_id === 'string' && args.room_id.trim()
    ? args.room_id.trim()
    : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  if (!roomId && !args.setting_id) reject('invalid_arguments', '请提供 room_id 或 setting_id');

  const clearAll = args.clear_all === true;
  const expectedRev = args.expected_revision ?? args.revision;
  const expectedRevs = args.expected_revisions && typeof args.expected_revisions === 'object' && !Array.isArray(args.expected_revisions)
    ? args.expected_revisions
    : null;
  const nowIso = new Date().toISOString();
  const clearedIds = [];
  const skippedStaleIds = [];
  let totalInFlight = 0;
  let targetRoomId = roomId;

  const inheritedCodex = readLocalCodexInheritedSpeed();
  const inheritedCodexAccelerated = Boolean(inheritedCodex && isAcceleratedSpeed(inheritedCodex.speed));

  service.store.transaction(() => {
    if (clearAll && roomId) {
      totalInFlight = clearRoomSpeeds({ service, roomId, expectedRevs, inheritedCodexAccelerated, totalInFlight, context, nowIso, clearedIds, skippedStaleIds });
      return;
    }

    const scopeKind = args.scope
      || (args.setting_id?.startsWith('speed:task_engine:') ? 'task_engine'
        : args.setting_id?.startsWith('speed:room_engine:') ? 'room_engine'
          : (args.task_id || args.session_id ? 'task_engine' : (args.engine_id ? 'room_engine' : 'room_chat')));

    const id = args.setting_id || speedSettingId({
      roomId,
      scopeKind,
      taskId: args.task_id || null,
      sessionId: args.session_id || null,
      engineId: args.engine_id || null,
    });

    const existing = service.store.get(speedSettingRecords, id);
    if (existing) {
      ({ targetRoomId, totalInFlight } = clearSavedSpeed({ service, roomId, existing, context, targetRoomId, expectedRev, totalInFlight, inheritedCodexAccelerated, nowIso, clearedIds }));
    } else if (scopeKind === 'room_engine' && roomId && (args.engine_id || 'codex') === 'codex' && inheritedCodexAccelerated) {
      totalInFlight = overrideInheritedSpeed({ service, totalInFlight, id, roomId, context, nowIso, clearedIds });
    } else if (roomId && !args.setting_id && !args.scope && !args.task_id && !args.engine_id) {
      totalInFlight = clearRemainingSettings({ service, roomId, totalInFlight, context, nowIso, clearedIds });
    }
  });

  withdrawClearedAdvice({ clearAll, targetRoomId, clearedIds, service });
  // Reconcile any Tank-level advice whose active scopes have now all been cleared
  try {
    const touchedTanks = new Set();
    for (const cid of clearedIds) {
      const rec = service.store.get(speedSettingRecords, cid);
      const t = rec ? service.resolveTankForTarget({ connectionId: rec.connection_id, engineId: rec.engine_id }) : null;
      if (t?.id) touchedTanks.add(t.id);
    }
    for (const tankId of touchedTanks) service.reconcileTankAdviceAfterClear?.(tankId);
  } catch {}
  // Check live in-flight room runs/sessions as well
  if (targetRoomId && totalInFlight === 0) {
    const activeRoomActs = service.getRuntime()?.roomActivities?.(targetRoomId) || [];
    if (activeRoomActs.length > 0 && clearedIds.some(id => id.startsWith('speed:room_chat:'))) {
      totalInFlight = activeRoomActs.length;
    }
  }

  if (targetRoomId) {
    syncTensionsAfterClear(service, targetRoomId);
    service.emit('inference_speed', { roomId: targetRoomId, clearedIds });
    service.emit('room', { id: targetRoomId });
  }

  const inFlight = totalInFlight > 0;
  return {
    ok: true,
    room_id: targetRoomId,
    cleared_ids: clearedIds,
    in_flight: inFlight,
    ...(inFlight ? { notice: '后续加速已关闭，进行中的请求仍可能按原档计费。' } : {}),
    ...(targetRoomId ? { room_speed: service.roomSpeedSummary(targetRoomId, { includePanel: true }) } : {}),
  };
}

function checkSpeedTerms({ targetCaps, speed, engineId, args, context, modelId, connectionId }) {
  const tierCap = targetCaps?.tiers?.[speed];
  if (!tierCap || tierCap.status === 'unsupported') {
    return {
      ok: false,
      code: 'speed_unsupported',
      preserved: true,
      reason: tierCap?.reason || `当前模型（${modelId || '未知'}）不支持 ${speedDisplayLabel(speed)} 加速`,
      model_id: modelId,
      capabilities: targetCaps,
      alternatives: targetCaps?.alternatives?.[speed] || [],
      note: '原有设置已保留。未经用户明确授权，不会擅自切换连接、模型、思考强度或付费档。',
    };
  }

  const billing = targetCaps.billing || billingTermsForTarget({ engineId });
  if (billing.requires_explicit_cost_auth && args.cost_authorized !== true && context?.actor?.kind === 'bot') {
    return {
      ok: false,
      code: 'cost_authorization_required',
      requires_authorization: true,
      preserved: true,
      speed,
      label: tierCap.label || speedDisplayLabel(speed),
      model_id: modelId,
      billing,
      reason: `当前连接（${connectionId || engineId} / ${modelId}）开启 ${tierCap.label || speed} 可能${billing.short_label}，请在首次请求前向用户说明费用影响并取得明确授权后再传 cost_authorized: true。`,
    };
  }
  return { billing, tierCap };
}

function saveSpeedSetting({ service, roomId, scopeKind, taskId, sessionId, engineId, args, taskTitle, connectionId, protocol, modelId, speed, tierCap, billing, context }) {
  const id = speedSettingId({ roomId, scopeKind, taskId, sessionId, engineId });
  const nowIso = new Date().toISOString();
  const expectedRev = args.expected_revision ?? args.revision;

  const saved = service.store.transaction(() => {
    const existing = service.store.get(speedSettingRecords, id);
    if (expectedRev !== undefined && expectedRev !== null && existing) {
      assertRevision(existing.revision || 1, Number(expectedRev));
    }
    const nextRevision = (existing?.revision || 0) + 1;
    return service.store.save(speedSettingRecords, {
      id,
      room_id: roomId,
      scope_kind: scopeKind,
      purpose: scopeKind === 'room_chat' ? 'conversation' : 'engine',
      task_id: taskId,
      session_id: sessionId,
      task_title: taskTitle,
      engine_id: engineId,
      connection_id: connectionId,
      protocol,
      model_id: modelId,
      speed,
      active: true,
      override_inherited: false,
      wire_param: tierCap.wireParam || null,
      wire_value: tierCap.wireValue || null,
      turn_wire_param: tierCap.turnWireParam || null,
      turn_wire_value: tierCap.turnWireValue || null,
      label: tierCap.label || speedDisplayLabel(speed, { style: tierCap.style }),
      style: tierCap.style || 'speed',
      capability_status: tierCap.status,
      billing_mode: billing.mode,
      billing_short_label: billing.short_label,
      billing_notice: billing.panel_notice,
      source: 'user',
      eligibility: 'eligible',
      eligibility_reason: null,
      revision: nextRevision,
      last_result: null, // Reset per revision so UI shows "等待首次请求" until a request on this revision finishes.
      keep_on_ack: null,
      updated_by: context?.actor || { kind: 'user', id: 'user' },
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    });
  });
  return { id, saved };
}

function clearRoomSpeeds({ service, roomId, expectedRevs, inheritedCodexAccelerated, totalInFlight, context, nowIso, clearedIds, skippedStaleIds }) {
  const roomItems = service.listSettings({ roomId });
  for (const item of roomItems) {
    if (!item.active) continue;
    if (expectedRevs) {
      if (!Object.hasOwn(expectedRevs, item.id) || Number(expectedRevs[item.id]) !== (item.revision || 1)) {
        skippedStaleIds.push(item.id);
        continue;
      }
    }
    totalInFlight += service.inFlightCount(item.id);
    service.store.save(speedSettingRecords, {
      ...item,
      speed: 'standard',
      active: false,
      override_inherited: item.scope_kind === 'room_engine' && item.engine_id === 'codex' && inheritedCodexAccelerated,
      eligibility: 'eligible',
      eligibility_reason: null,
      revision: (item.revision || 1) + 1,
      keep_on_ack: null,
      updated_by: context?.actor || { kind: 'user', id: 'user' },
      updated_at: nowIso,
    });
    clearedIds.push(item.id);
  }
  // Also ensure inherited Codex engine speed is explicitly overridden to standard for this room!
  const engSettingId = speedSettingId({ roomId, scopeKind: 'room_engine', engineId: 'codex' });
  const canOverrideInherited = !expectedRevs || (Object.hasOwn(expectedRevs, engSettingId) && Number(expectedRevs[engSettingId]) === 0);
  if (inheritedCodexAccelerated && canOverrideInherited && roomHasCodexInheritedActivity(service, roomId)) {
    const existingEng = service.store.get(speedSettingRecords, engSettingId);
    totalInFlight += service.inFlightCount(engSettingId);
    service.store.save(speedSettingRecords, {
      id: engSettingId,
      room_id: roomId,
      scope_kind: 'room_engine',
      purpose: 'engine',
      task_id: null,
      session_id: null,
      engine_id: 'codex',
      connection_id: null,
      protocol: 'codex-app-server',
      model_id: existingEng?.model_id || null,
      speed: 'standard',
      active: false,
      override_inherited: true,
      wire_param: 'service_tier',
      wire_value: 'default',
      turn_wire_param: 'serviceTierForTurn',
      turn_wire_value: 'default',
      label: '标准',
      style: 'speed',
      source: 'user',
      eligibility: 'eligible',
      eligibility_reason: null,
      revision: (existingEng?.revision || 0) + 1,
      last_result: null,
      keep_on_ack: null,
      updated_by: context?.actor || { kind: 'user', id: 'user' },
      created_at: existingEng?.created_at || nowIso,
      updated_at: nowIso,
    });
    if (!clearedIds.includes(engSettingId)) clearedIds.push(engSettingId);
  }
  return totalInFlight;
}

function clearSavedSpeed({ service, roomId, existing, context, targetRoomId, expectedRev, totalInFlight, inheritedCodexAccelerated, nowIso, clearedIds }) {
  if (roomId && existing.room_id && existing.room_id !== roomId) {
    reject('forbidden', '不能跨群关闭其他群聊的加速设置', 403);
  }
  if (context?.actor?.kind === 'bot' && existing.room_id) {
    const ownerRoom = service.store.get('rooms', existing.room_id);
    if (!ownerRoom || !Array.isArray(ownerRoom.members) || !ownerRoom.members.includes(context.actor.id)) {
      reject('forbidden', '只能管理自己所在群聊的加速设置', 403);
    }
  }
  targetRoomId = targetRoomId || existing.room_id;
  if (expectedRev !== undefined && expectedRev !== null) {
    assertRevision(existing.revision || 1, Number(expectedRev));
  }
  totalInFlight += service.inFlightCount(existing.id);
  const isInheritedOverride = existing.scope_kind === 'room_engine' && existing.engine_id === 'codex' && inheritedCodexAccelerated;
  service.store.save(speedSettingRecords, {
    ...existing,
    speed: 'standard',
    active: false,
    override_inherited: isInheritedOverride,
    wire_value: 'default',
    turn_wire_value: 'default',
    eligibility: 'eligible',
    eligibility_reason: null,
    revision: (existing.revision || 1) + 1,
    keep_on_ack: null,
    updated_by: context?.actor || { kind: 'user', id: 'user' },
    updated_at: nowIso,
  });
  clearedIds.push(existing.id);
  return { targetRoomId, totalInFlight };
}

function overrideInheritedSpeed({ service, totalInFlight, id, roomId, context, nowIso, clearedIds }) {
  // Explicit per-room override of machine-wide Codex config.toml speed setting (without editing config.toml)
  totalInFlight += service.inFlightCount(id);
  service.store.save(speedSettingRecords, {
    id,
    room_id: roomId,
    scope_kind: 'room_engine',
    purpose: 'engine',
    task_id: null,
    session_id: null,
    engine_id: 'codex',
    connection_id: null,
    protocol: 'codex-app-server',
    model_id: null,
    speed: 'standard',
    active: false,
    override_inherited: true,
    wire_param: 'service_tier',
    wire_value: 'default',
    turn_wire_param: 'serviceTierForTurn',
    turn_wire_value: 'default',
    label: '标准',
    style: 'speed',
    source: 'user',
    eligibility: 'eligible',
    eligibility_reason: null,
    revision: 1,
    last_result: null,
    keep_on_ack: null,
    updated_by: context?.actor || { kind: 'user', id: 'user' },
    created_at: nowIso,
    updated_at: nowIso,
  });
  clearedIds.push(id);
  return totalInFlight;
}

function parseSpeedRequest(args, context, service) {
  const rawSpeed = args.speed ?? args.inference_speed;
  const speed = normalizeSpeed(rawSpeed);
  if (!speed) reject('invalid_speed', 'speed 必须是 standard、fast 或 ultrafast');

  const roomId = typeof args.room_id === 'string' && args.room_id.trim()
    ? args.room_id.trim()
    : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  if (!roomId) reject('invalid_room', '请指定要设置加速模式的群聊 room_id');
  const room = service.store.get('rooms', roomId);
  if (!room || room.archivedAt) reject('room_not_found', '找不到目标群聊或该群已停用封存', 404);

  const rawScope = typeof args.scope === 'string' && args.scope.trim() ? args.scope.trim().toLowerCase() : '';
  const scopeKind = ['room_chat', 'task_engine', 'room_engine'].includes(rawScope)
    ? rawScope
    : (args.task_id || args.session_id ? 'task_engine' : (args.engine_id ? 'room_engine' : 'room_chat'));
  return { speed, scopeKind, roomId };
}

function clearRemainingSettings({ service, roomId, totalInFlight, context, nowIso, clearedIds }) {
  // Fallback: if room_chat wasn't active, check if there are any active items in the room
  const activeInRoom = service.listSettings({ roomId, activeOnly: true });
  for (const item of activeInRoom) {
    totalInFlight += service.inFlightCount(item.id);
    service.store.save(speedSettingRecords, {
      ...item,
      speed: 'standard',
      active: false,
      eligibility: 'eligible',
      eligibility_reason: null,
      revision: (item.revision || 1) + 1,
      keep_on_ack: null,
      updated_by: context?.actor || { kind: 'user', id: 'user' },
      updated_at: nowIso,
    });
    clearedIds.push(item.id);
  }
  return totalInFlight;
}

function withdrawClearedAdvice({ clearAll, targetRoomId, clearedIds, service }) {
  for (const cid of clearedIds) {
    withdrawAdviceForSetting(service, cid, 'turned_off');
  }
  if (clearAll && targetRoomId) {
    for (const adv of service.listAdvice({ roomId: targetRoomId, status: 'open' })) {
      settleAdvice(service, adv, 'turned_off', '已关闭加速');
    }
  }
}
