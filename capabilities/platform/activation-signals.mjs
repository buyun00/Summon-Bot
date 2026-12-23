import { botMaintenanceLeadId, botMaintenanceRoomId } from '../bot-management/roles.mjs';

export function onHostInitialized(nerves, { preview = null, selectedEngineId = null } = {}) {
  if (nerves.closed || !nerves.platform.field) return null;
  const toolsDetected = Array.isArray(preview?.tools) ? preview.tools.map(t => t.name || t.id).filter(Boolean) : [];
  const projectTitles = Array.isArray(preview?.projects) ? preview.projects.slice(0, 6).map(p => p.name || p.title).filter(Boolean) : [];
  const summaryParts = ['首次初始化已进入默认维护群，请向用户自然破冰并引导个性化识人建队。'];
  if (selectedEngineId) summaryParts.push(`用户刚选择了工作引擎 ${selectedEngineId}（后台正在异步体检）。`);
  if (toolsDetected.length) summaryParts.push(`本机检测到已安装工具：${toolsDetected.join('、')}（尚未读取任何会话或项目内容，请先征得用户同意并确认范围后再扫描）。`);
  if (projectTitles.length) summaryParts.push(`近期活跃工作预览：${projectTitles.join('、')}。`);

  const tension = nerves.platform.field.postTension({
    domain: 'host.onboarding',
    subject: 'host:initial-onboarding',
    summary: summaryParts.join(' '),
    visibility: 'domain_private',
    room_id: botMaintenanceRoomId,
    owner_hint: botMaintenanceLeadId,
    evidence_refs: [{ kind: 'external_event', id: `host.onboarding:${Date.now()}` }],
    energy: 0.98,
    expires_in_hours: 168,
    meta: { preview, selected_engine_id: selectedEngineId || null },
  }, { kind: 'platform', id: 'platform' });

  nerves.triggerFieldActivate(botMaintenanceLeadId, tension, {
    sourceKey: 'host:onboarding',
    fingerprint: `onboarding:${selectedEngineId || 'none'}:${toolsDetected.join(',')}`,
    triggerType: 'host_initialized',
    bypassGuard: true,
  });
  return tension;
}

export function onEngineChanged(nerves, engineId, { reason = 'updated', enabled = true } = {}) {
  if (nerves.closed || !engineId || !nerves.platform.field) return null;
  nerves.suppressSelfWrite(`engine:${engineId}`, 30_000);
  try { nerves.platform.capabilityProfile?.probeEngine?.(engineId, { write: true }); } catch {}
  if (!enabled) return null;

  const tension = nerves.platform.field.postTension({
    domain: 'capability',
    subject: `engine:${engineId}`,
    summary: `工作引擎 ${engineId} 发生配置变动（${reason}），需要后台确认连通性、挂载技能与能力档案。`,
    visibility: 'shared_signal',
    room_id: botMaintenanceRoomId,
    owner_hint: botMaintenanceLeadId,
    evidence_refs: [{ kind: 'external_event', id: `engine:${engineId}:${reason}:${Date.now()}` }],
    energy: 0.78,
    expires_in_hours: 24,
    meta: { engine_id: engineId, reason },
  }, { kind: 'platform', id: 'platform' });

  nerves.triggerFieldActivate(botMaintenanceLeadId, tension, {
    sourceKey: `engine:${engineId}`,
    fingerprint: `${engineId}:${reason}`,
    triggerType: 'engine_changed',
  });
  try {
    nerves.platform.attentionScheduler?.pollDueSubscriptions?.(Date.now(), { forceSourceTypes: ['account_availability'] });
    const sig = {
      signal_type: 'engine_changed',
      source_id: `engine:${engineId}`,
      source_type: 'account_availability',
      item_id: engineId,
      version: `${engineId}:${reason}:${Date.now()}`,
      summary: `工作引擎 ${engineId} 发生配置变动（${reason}）`,
      capability_tags: ['account_availability', 'engines', engineId],
    };
    nerves.platform.cognitionStore?.noteDiscoverySignal?.(sig);
    nerves.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
  } catch {}
  return tension;
}

export function onConnectionChanged(nerves, connectionId, { reason = 'updated' } = {}) {
  if (nerves.closed || !connectionId) return null;
  nerves.suppressSelfWrite(`connection:${connectionId}`, 15_000);
  try { nerves.platform.capabilityProfile?.invalidateConnection?.(connectionId, { write: true }); } catch {}
  try { nerves.platform.rebuildKnowledgeIndex?.(); } catch {}
  try {
    nerves.platform.attentionScheduler?.pollDueSubscriptions?.(Date.now(), { forceSourceTypes: ['model_catalog'] });
    const sig = {
      signal_type: 'connection_changed',
      source_id: `connection:${connectionId}`,
      source_type: 'model_catalog',
      item_id: connectionId,
      version: `${connectionId}:${reason}:${Date.now()}`,
      summary: `模型连接 ${connectionId} 配置变动（${reason}）`,
      capability_tags: ['model_catalog', 'models', connectionId],
    };
    nerves.platform.cognitionStore?.noteDiscoverySignal?.(sig);
    nerves.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
  } catch {}
  return { connection_id: connectionId, reason };
}

function postSpeedQuotaTension(nerves, ctx, { triggerType = 'speed_quota_update', evidenceId = null, fingerprint = '', userMessageNote = '' } = {}) {
  if (!ctx?.tank_id || !ctx.primary_room_id || !nerves.platform.field) return null;
  const room = nerves.platform.store.get('rooms', ctx.primary_room_id);
  if (!room || room.archivedAt) return null;

  const nowMs = Date.now();
  const quiet = nerves.isQuietHours(nowMs);
  const subject = `speed:quota:${ctx.tank_id}`;

  // Deduplicate across rooms sharing the same quota tank: resolve older room's tension when primary room shifts
  try {
    const existingSameTank = nerves.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      domain: 'room.work',
      tension_type: 'interaction',
    }).filter(t => t.subject === subject && (t.room_id || null) !== ctx.primary_room_id);
    for (const old of existingSameTank) {
      try {
        nerves.platform.field.resolveTension(old.id, old.revision, { kind: 'platform', id: 'platform' }, '同一额度池主协调群已切换');
      } catch {}
    }
  } catch {}

  const summary = describeQuotaSignal(ctx, userMessageNote);

  // Privacy-safe quota meta: strip raw credit IDs and never include other rooms' IDs or snapshot signatures
  const safeQuota = ctx.quota ? {
    ...ctx.quota,
    reset_credits: ctx.quota.reset_credits ? {
      ...ctx.quota.reset_credits,
      credits: (ctx.quota.reset_credits.credits || []).map(({ id: _dropId, ...rest }) => rest),
    } : ctx.quota.reset_credits,
  } : null;

  const tension = nerves.platform.field.postTension({
    domain: 'room.work',
    tension_type: 'interaction',
    subject,
    summary,
    visibility: 'domain_private',
    room_id: ctx.primary_room_id,
    owner_hint: room.lead_bot_id || null,
    needs_external_check: true,
    check_hint: '核实实时额度、各窗口重置时间、重置卡状态与用户近期节奏，评估是否发布 panel 或 private_card 加速建议。',
    evidence_refs: [{ kind: triggerType === 'speed_user_message' ? 'user_message' : 'external_event', id: evidenceId || `speed_quota:${ctx.tank_id}:${nowMs}` }],
    energy: 0.72,
    expires_in_hours: 12,
    meta: {
      speed_quota_context: {
        tank_id: ctx.tank_id,
        quota: safeQuota,
        primary_setting: ctx.primary_setting,
        shared_accelerated_room_count: ctx.shared_accelerated_room_count,
        shared_accelerated_scope_count: ctx.shared_accelerated_scope_count,
        reset_detected: Boolean(ctx.reset_detected),
        reset_window_names: ctx.reset_window_names || [],
        reset_credits_changed: Boolean(ctx.reset_credits_changed),
        activity: ctx.activity,
      },
    },
  }, { kind: 'platform', id: 'platform' });

  if (!quiet) {
    const targetBotId = nerves.resolveTargetBotForTension(tension);
    if (targetBotId) {
      nerves.triggerFieldActivate(targetBotId, tension, {
        sourceKey: subject,
        fingerprint: fingerprint || `t:${nowMs}`,
        triggerType,
      });
    }
  }
  return tension;
}

const QUOTA_TENSION_MIN_GAP_MS = 10 * 60_000;

export function onQuotaUsageUpdated(nerves) {
  if (nerves.closed || nerves.platform.draining || !nerves.platform.field || !nerves.platform.inferenceSpeed) return [];
  let contexts = [];
  try {
    contexts = nerves.platform.inferenceSpeed.onQuotaUpdated() || [];
  } catch {
    return [];
  }
  if (!contexts.length) return [];
  if (!nerves.quotaTensionLastPostedAt) nerves.quotaTensionLastPostedAt = new Map();
  const nowMs = Date.now();
  const posted = [];
  for (const ctx of contexts) {
    if (!ctx?.tank_id || !ctx.primary_room_id) continue;
    if (!ctx.changed || !ctx.has_activity) continue;
    const lastMs = nerves.quotaTensionLastPostedAt.get(ctx.tank_id) || 0;
    const bypassCooldown = Boolean(ctx.reset_detected || ctx.reset_credits_changed);
    if (!bypassCooldown && (nowMs - lastMs) < QUOTA_TENSION_MIN_GAP_MS) {
      // Do NOT call markTankEvaluated during cooldown so any quota drop is preserved and evaluated once cooldown expires.
      continue;
    }
    const tension = postSpeedQuotaTension(nerves, ctx, {
      triggerType: 'speed_quota_update',
      fingerprint: ctx.snapshot_signature,
    });
    if (tension) {
      nerves.quotaTensionLastPostedAt.set(ctx.tank_id, nowMs);
      posted.push(tension);
    }
    nerves.platform.inferenceSpeed.markTankEvaluated(ctx.tank_id, ctx.snapshot_signature);
  }
  return posted;
}

export function onAcceleratedRoomUserMessage(_nerves, _roomId, _message = null) {
  // Do not spam speed:quota tensions & pulse_glance runs on every user chat message in an accelerated room.
  // The user's message already wakes the lead Bot (which can inspect get_inference_speed on demand),
  // while quota-level transitions are handled single-source by onQuotaUsageUpdated.
  return [];
}

export function onCapabilityFailure(nerves, kind, id, errorCode, detail = '', meta = {}) {
  if (nerves.closed || !kind || !id) return null;
  const suppressKey = `${kind}:${id}`;
  if (nerves.isSelfWriteSuppressed(suppressKey)) return null;
  try {
    if (kind === 'native_tool' && id.includes(':')) {
      const [connId, toolName] = id.split(':');
      const numeric = Number(errorCode);
      const isProtocolRejection = errorCode === 'unsupported' || [400, 404, 422].includes(numeric);
      if (isProtocolRejection) {
        nerves.platform.capabilityProfile?.markConnectionNativeTool?.(connId, toolName, {
          status: 'unsupported',
          ...(meta?.model ? { model: meta.model } : {}),
          evidence: 'protocol_rejected',
          error_code: String(errorCode || '400'),
        });
      }
    }
  } catch {}
  if (!nerves.platform.field) return null;
  const tension = nerves.platform.field.postTension({
    domain: 'capability',
    subject: `${kind}:${id}`,
    summary: `能力调用异常（${kind} / ${id}，错误 ${errorCode || 'unknown'}）：${String(detail || '').slice(0, 180)}`,
    visibility: 'shared_signal',
    room_id: botMaintenanceRoomId,
    owner_hint: botMaintenanceLeadId,
    evidence_refs: [{ kind: 'tool_result', id: `capfail:${kind}:${id}:${errorCode}` }],
    energy: 0.72,
    expires_in_hours: 12,
  }, { kind: 'platform', id: 'platform' });
  nerves.triggerFieldActivate(botMaintenanceLeadId, tension, {
    sourceKey: `capfail:${kind}:${id}`,
    fingerprint: `${errorCode}`,
    triggerType: 'capability_failure',
  });
  return tension;
}

export function onWebhookSignal(nerves, webhook, payload, event = null) {
  if (nerves.closed || !webhook || !nerves.platform.field) return null;
  const preview = typeof payload === 'string'
    ? payload.slice(0, 220)
    : JSON.stringify(payload || {}).slice(0, 220);
  const subject = `webhook:${webhook.short_id || webhook.id}`;
  // Match only tensions explicitly anchored to this webhook (never hijack unrelated watches in the same room).
  const existing = nerves.platform.field.listTensions({
    actor: { kind: 'user', id: 'user' },
    room_id: webhook.room_id,
  }).find(t => t.subject === subject || t.meta?.webhook_id === webhook.id);
  if (!existing && webhook.mode !== 'event') return null;

  const targetSubject = existing?.subject || subject;
  const tension = nerves.platform.field.postTension({
    domain: existing?.domain || 'external.watch',
    subject: targetSubject,
    summary: `收到 Webhook「${webhook.name}」信号：${preview}`,
    visibility: 'domain_private',
    room_id: webhook.room_id,
    owner_hint: webhook.bot_id || existing?.delivery_owner || existing?.owner_hint || null,
    evidence_refs: [{ kind: 'external_event', id: event?.id || `webhook:${webhook.id}:${Date.now()}` }],
    energy: 0.85,
    expires_in_hours: 24,
    meta: { webhook_id: webhook.id, webhook_name: webhook.name },
  }, { kind: 'platform', id: 'platform' });
  try {
    const sig = {
      signal_type: 'webhook_signal',
      source_id: `webhook:${webhook.short_id || webhook.id}`,
      source_type: 'webhook',
      room_id: webhook.room_id || null,
      version: event?.id || String(Date.now()),
      summary: `Webhook「${webhook.name}」信号：${preview}`,
      capability_tags: ['webhook', webhook.short_id || webhook.id, webhook.name].filter(Boolean),
    };
    nerves.platform.cognitionStore?.noteDiscoverySignal?.(sig);
    nerves.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
  } catch {}
  return tension;
}

function describeQuotaSignal(ctx, userMessageNote) {
  const winSummary = (ctx.quota?.windows || [])
    .map(w => `${w.label || w.name || '额度'}剩余 ${w.remaining_percent != null ? `${Math.round(w.remaining_percent)}%` : '未知'}${w.resets_at ? `(${w.resets_at}重置)` : ''}`)
    .join('；');
  const cardInfo = ctx.quota?.reset_credits?.status === 'known'
    ? `；重置卡 ${ctx.quota.reset_credits.availableCount ?? 0} 张`
    : '';
  const sharedInfo = ctx.shared_accelerated_room_count > 1
    ? `（另有 ${ctx.shared_accelerated_room_count - 1} 个群共用同一额度池开启了加速）`
    : '';
  const resetInfo = Array.isArray(ctx.reset_window_names) && ctx.reset_window_names.length
    ? `（${ctx.reset_window_names.join('、')} 刚自然重置，请核实其余窗口是否仍需提醒）`
    : '';
  const summary = `${userMessageNote ? `${userMessageNote} ` : ''}本群开启了 ${ctx.primary_setting?.label || ctx.primary_setting?.speed || 'Fast'} 加速，当前额度：${winSummary || ctx.quota?.balance_label || '详见结构化上下文'}${cardInfo}${sharedInfo}${resetInfo}。请结合本群近期计划与各窗口节奏评估是否需要给用户轻提醒（绝不自动关闭加速或动用重置卡）。`;
  return summary;
}
