import { isAcceleratedSpeed, isSpeedEligibilityError, normalizeSpeed, speedDisplayLabel } from '../models/inference-speed.mjs';
import { speedSettingRecords, effectiveReportedWire, cleanText, normalizeLastResultStatus, speedSettingId } from './speed-records.mjs';
import { recordTankActivity } from './speed-quota.mjs';
import { withdrawAdviceForSetting } from './speed-advice.mjs';

export function recordChatResult(service, {
  roomId, settingId, settingsRevision, connectionId, protocol, modelId, purpose,
  requestedSpeed, sentWireValue, reportedWireValue, rawReportedWireValue = null, httpStatus = null, errorText = '',
}) {
  if (!roomId || !settingId) return;
  const setting = service.store.get(speedSettingRecords, settingId);
  if (!setting) return;

  // Revision check MUST run before eligibility error handling so an old in-flight failure never pauses a fresh re-activation!
  if ((settingsRevision ?? setting.revision) !== setting.revision) return;

  const resolvedReportedWire = effectiveReportedWire(protocol, sentWireValue, reportedWireValue);
  const reportedSpeed = normalizeSpeed(resolvedReportedWire);
  const nowIso = new Date().toISOString();

  if (errorText && isAcceleratedSpeed(requestedSpeed) && isSpeedEligibilityError(httpStatus, errorText)) {
    service.store.save(speedSettingRecords, {
      ...setting,
      eligibility: 'paused_unsupported',
      eligibility_reason: cleanText(errorText, 220),
      last_result: {
        settings_revision: setting.revision,
        connection_id: connectionId || null,
        protocol: protocol || null,
        model_id: modelId || null,
        purpose: purpose || 'conversation',
        requested_speed: requestedSpeed,
        sent_wire_value: sentWireValue || null,
        reported_speed: null,
        reported_wire_value: null,
        status: 'error',
        reason: cleanText(errorText, 220),
        recorded_at: nowIso,
      },
      updated_at: nowIso,
    });
    service.emit('inference_speed', { roomId, settingId });
    service.emit('room', { id: roomId });
    return;
  }

  const status = normalizeLastResultStatus(requestedSpeed, reportedSpeed, resolvedReportedWire);
  const reason = status === 'downgraded_standard'
    ? `上次按标准速度处理，下次仍将请求 ${setting.label || speedDisplayLabel(requestedSpeed)}`
    : status === 'unreported'
      ? '实际档位未回报'
      : null;

  service.store.save(speedSettingRecords, {
    ...setting,
    last_result: {
      settings_revision: setting.revision,
      connection_id: connectionId || null,
      protocol: protocol || null,
      model_id: modelId || null,
      purpose: purpose || 'conversation',
      requested_speed: requestedSpeed,
      sent_wire_value: sentWireValue || null,
      reported_speed: reportedSpeed,
      reported_wire_value: resolvedReportedWire || null,
      raw_reported_wire_value: rawReportedWireValue || reportedWireValue || null,
      status,
      reason,
      recorded_at: nowIso,
    },
    updated_at: nowIso,
  });

  if (isAcceleratedSpeed(requestedSpeed)) {
    const tank = service.resolveTankForTarget({ connectionId });
    if (tank) {
      recordTankActivity(service.activitySinceEvalByTank, tank.id, { acceleratedCalls: 1 });
      if (status === 'downgraded_standard') {
        try { service.onDowngradeObserved?.(tank.id); } catch {}
      }
    }
  }
  service.emit('inference_speed', { roomId, settingId });
  service.emit('room', { id: roomId });
}

export function recordEngineResult(service, {
  roomId, taskId = null, sessionId = null, engineId = 'codex', settingId = null, settingsRevision = null,
  modelId = null, requestedSpeed = null, sentWireValue = null, reportedWireValue = null, inheritedWireValue = null, errorText = '',
}) {
  if (!roomId || engineId !== 'codex') return;
  const nowIso = new Date().toISOString();
  const targetId = settingId || (taskId ? speedSettingId({ roomId, scopeKind: 'task_engine', taskId, engineId }) : speedSettingId({ roomId, scopeKind: 'room_engine', engineId }));
  const setting = service.store.get(speedSettingRecords, targetId);

  if (setting && (settingsRevision == null || settingsRevision === setting.revision)) {
    const resolvedReportedWire = effectiveReportedWire('codex-app-server', sentWireValue, reportedWireValue, inheritedWireValue);
    const reportedSpeed = normalizeSpeed(resolvedReportedWire);
    const effReq = requestedSpeed || setting.speed;
    const status = errorText && isSpeedEligibilityError(null, errorText)
      ? 'error'
      : normalizeLastResultStatus(effReq, reportedSpeed, resolvedReportedWire);
    service.store.save(speedSettingRecords, {
      ...setting,
      ...(modelId ? { model_id: modelId } : {}),
      ...(status === 'error' ? { eligibility: 'paused_unsupported', eligibility_reason: cleanText(errorText, 220) } : {}),
      last_result: {
        settings_revision: setting.revision,
        connection_id: null,
        protocol: 'codex-app-server',
        model_id: modelId || setting.model_id || null,
        purpose: 'engine',
        requested_speed: effReq,
        sent_wire_value: sentWireValue || null,
        reported_speed: reportedSpeed,
        reported_wire_value: reportedWireValue || null,
        inherited_wire_value: inheritedWireValue || null,
        status,
        reason: status === 'downgraded_standard'
          ? `上次按标准速度处理，下次仍将请求 ${setting.label || speedDisplayLabel(effReq)}`
          : status === 'unreported'
            ? '实际档位未回报'
            : (status === 'error' ? cleanText(errorText, 220) : null),
        recorded_at: nowIso,
      },
      updated_at: nowIso,
    });
    service.emit('inference_speed', { roomId, settingId: targetId });
    service.emit('room', { id: roomId });
  }

  const effSpeed = requestedSpeed || normalizeSpeed(inheritedWireValue);
  if (isAcceleratedSpeed(effSpeed)) {
    const tank = service.resolveTankForTarget({ engineId });
    if (tank) {
      recordTankActivity(service.activitySinceEvalByTank, tank.id, { acceleratedCalls: 1 });
      const latestStatus = setting && service.store.get(speedSettingRecords, targetId)?.last_result?.status;
      if (latestStatus === 'downgraded_standard') {
        try { service.onDowngradeObserved?.(tank.id); } catch {}
      }
    }
  }
}

export function onTaskEnded(service, roomId, taskId, status = 'completed') {
  if (!roomId || !taskId) return;
  const nowIso = new Date().toISOString();
  const matching = service.listSettings({ roomId }).filter(s => s.scope_kind === 'task_engine' && s.task_id === taskId && s.active);
  if (!matching.length) return;
  for (const item of matching) {
    service.store.save(speedSettingRecords, {
      ...item,
      speed: 'standard',
      active: false,
      revision: (item.revision || 1) + 1,
      updated_at: nowIso,
      closed_reason: `task_${status}`,
    });
    withdrawAdviceForSetting(service, item.id, 'task_ended');
    try {
      const tank = service.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id });
      if (tank?.id) service.reconcileTankAdviceAfterClear?.(tank.id);
    } catch {}
  }
  service.emit('inference_speed', { roomId });
  service.emit('room', { id: roomId });
}

export function onSessionEnded(service, session) {
  if (!session?.id) return;
  const roomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
  if (!roomId) return;
  // Only auto-clear task_engine bindings tied directly to session_id with NO task_id (task-bound ones survive resumptions until task completes/cancels)
  const matching = service.listSettings({ roomId }).filter(s => s.scope_kind === 'task_engine' && !s.task_id && s.session_id === session.id && s.active);
  if (!matching.length) return;
  const nowIso = new Date().toISOString();
  for (const item of matching) {
    service.store.save(speedSettingRecords, {
      ...item,
      speed: 'standard',
      active: false,
      revision: (item.revision || 1) + 1,
      updated_at: nowIso,
      closed_reason: 'session_ended',
    });
    withdrawAdviceForSetting(service, item.id, 'session_ended');
    try {
      const tank = service.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id });
      if (tank?.id) service.reconcileTankAdviceAfterClear?.(tank.id);
    } catch {}
  }
  service.emit('inference_speed', { roomId });
  service.emit('room', { id: roomId });
}
