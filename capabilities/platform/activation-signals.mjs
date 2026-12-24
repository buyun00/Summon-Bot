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

export function onQuotaUsageUpdated(nerves) {
  if (nerves.closed || nerves.platform.draining || !nerves.platform.inferenceSpeed) return [];
  let contexts = [];
  try {
    contexts = nerves.platform.inferenceSpeed.onQuotaUpdated() || [];
  } catch {
    return [];
  }
  if (!contexts.length) return [];
  const advisor = nerves.platform.runtime?.quotaAdvisor;
  const nowMs = Date.now();
  const dispatched = [];
  for (const ctx of contexts) {
    if (!ctx?.tank_id) continue;
    const evalRes = nerves.platform.inferenceSpeed.evaluateTankTrigger(ctx, nowMs);
    if (!evalRes.trigger) continue;
    if (advisor?.enqueueTank?.(ctx, evalRes.reasons)) {
      dispatched.push({ tank_id: ctx.tank_id, reasons: evalRes.reasons });
    }
  }
  return dispatched;
}

export function onAcceleratedRoomUserMessage(_nerves, _roomId, _message = null) {
  // Quota monitoring & advice run strictly at the platform Tank layer via QuotaAdvisor.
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
