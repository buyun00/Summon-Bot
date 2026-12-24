import { isAcceleratedSpeed, readLocalCodexInheritedSpeed, speedDisplayLabel } from '../models/inference-speed.mjs';
import { summonHubRoomId } from '../bot-management/roles.mjs';
import { LIVE_SESSION_STATUSES, speedSettingId } from './speed-records.mjs';
import { projectTankQuota } from './speed-quota.mjs';

export function roomHasCodexInheritedActivity(service, roomId, activeSessions = null) {
  const sessions = Array.isArray(activeSessions) ? activeSessions : (service.activeSessionRecords() || []);
  return sessions.some(s => {
    if (!s || s.authority_revoked) return false;
    const eng = s.work_engine?.id || s.engine;
    if (eng !== 'codex') return false;
    if (!LIVE_SESSION_STATUSES.has(s.status)) return false;
    const inRoom = s.origin_room?.id === roomId
      || (s.space?.kind === 'room' && s.space.id === roomId)
      || (s.source_space?.kind === 'room' && s.source_space.id === roomId);
    return inRoom;
  });
}

export function activeItemsForRoom(service, roomId, { activeSessions = null } = {}) {
  const saved = service.listSettings({ roomId });
  const items = [];
  const liveChat = service.resolveRoomChatTarget(roomId);
  const tasks = service.getTasks();

  appendSavedSpeedItems({ service, saved, tasks, liveChat, items });

  // Surface inherited machine-wide Codex engine speed if Codex is active in this room and not explicitly overridden
  const roomCodexOverride = saved.find(s => s.scope_kind === 'room_engine' && s.engine_id === 'codex');
  const hasExplicitCodex = items.some(it => it.engine_id === 'codex');
  if (!hasExplicitCodex && !roomCodexOverride?.override_inherited && roomHasCodexInheritedActivity(service, roomId, activeSessions)) {
    const inherited = readLocalCodexInheritedSpeed();
    if (inherited && isAcceleratedSpeed(inherited.speed)) {
      const engTiers = service.models?.engineTiers?.('codex') || {};
      const modelId = engTiers.standard?.model || null;
      items.push({
        id: speedSettingId({ roomId, scopeKind: 'room_engine', engineId: 'codex' }),
        room_id: roomId,
        scope_kind: 'room_engine',
        scope_label: '本群 Codex 引擎',
        purpose: 'engine',
        task_id: null,
        session_id: null,
        engine_id: 'codex',
        connection_id: null,
        model_id: modelId,
        speed: inherited.speed,
        label: speedDisplayLabel(inherited.speed),
        style: 'speed',
        source: 'engine_config',
        revision: 0,
        eligibility: 'eligible',
        eligibility_reason: null,
        billing_mode: 'subscription_allowance',
        billing_short_label: '可能多用订阅额度',
        billing_notice: '加速请求可能消耗更多订阅额度。关闭仅覆盖本群后续请求，保留机器全局配置。',
        in_flight: true,
        last_result: { status: 'unreported', reason: '来自引擎设置' },
        updated_at: null,
      });
    }
  }

  return items;
}

export function roomSpeedSummary(service, roomId, { includePanel = false, catalog = null, tanks = null, activeSessions = null } = {}) {
  const items = activeItemsForRoom(service, roomId, { activeSessions });
  const cat = catalog || (() => { try { return service.models.catalog(); } catch { return null; } })();
  const liveTanks = Array.isArray(tanks)
    ? tanks
    : (cat ? service.models.buildQuotaTanks(cat, service.engines?.available?.() || []) : []);
  const itemTankIds = new Set();
  for (const it of items) {
    const t = service.resolveTankForTarget({ connectionId: it.connection_id, engineId: it.engine_id, catalog: cat, tanks: liveTanks });
    if (t?.id) itemTankIds.add(t.id);
  }
  const roomScopedAdvice = service.listAdvice({ roomId, status: 'open' }).filter(adv => {
    if (adv.scope === 'tank') return false;
    const match = items.find(it => it.id === adv.setting_id && it.revision === adv.settings_revision);
    return Boolean(match);
  });
  const tankScopedAdvice = service.listAdvice({ scope: 'tank', status: 'open' }).filter(adv =>
    (adv.tank_id && itemTankIds.has(adv.tank_id))
    || (roomId === summonHubRoomId && Boolean(adv.tank_id)),
  );
  const openAdvice = [...tankScopedAdvice, ...roomScopedAdvice];
  const base = speedBadge(items, openAdvice);

  if (!includePanel) return base;

  const quotaTanks = [];
  const seenTankIds = new Set();
  const addTank = tank => {
    if (!tank || seenTankIds.has(tank.id)) return;
    seenTankIds.add(tank.id);
    quotaTanks.push(projectTankQuota(service.windowSamples, tank));
  };
  for (const it of items) {
    addTank(service.resolveTankForTarget({ connectionId: it.connection_id, engineId: it.engine_id, catalog: cat, tanks: liveTanks }));
  }
  const chatTarget = service.resolveRoomChatTarget(roomId);
  if (!quotaTanks.length && chatTarget) {
    addTank(service.resolveTankForTarget({ connectionId: chatTarget.connection.id, catalog: cat, tanks: liveTanks }));
  }
  const projectTier = (tier, fallbackLabel) => tier
    ? {
        status: tier.status || 'unknown',
        label: tier.label || fallbackLabel,
        ...(tier.reason ? { reason: tier.reason } : {}),
      }
    : { status: 'unsupported', label: fallbackLabel };
  const chatCapabilities = chatTarget ? {
    connection_id: chatTarget.connection.id,
    connection_name: chatTarget.connection.name,
    model_id: chatTarget.modelId,
    protocol: chatTarget.capabilities?.protocol || null,
    billing: chatTarget.capabilities?.billing || null,
    tiers: {
      standard: projectTier(chatTarget.capabilities?.tiers?.standard, '标准'),
      fast: projectTier(chatTarget.capabilities?.tiers?.fast, 'Fast'),
      ultrafast: projectTier(chatTarget.capabilities?.tiers?.ultrafast, 'Ultra'),
    },
  } : null;
  return {
    ...base,
    room_id: roomId,
    quotas: quotaTanks,
    chat_capabilities: chatCapabilities,
  };
}

function appendSavedSpeedItems({ service, saved, tasks, liveChat, items }) {
  for (const s of saved) {
    if (!s.active) continue;
    // Validate task-scoped settings still belong to an open task
    if (s.scope_kind === 'task_engine' && s.task_id && tasks) {
      const taskRec = tasks.get?.(s.task_id);
      if (taskRec && ['completed', 'cancelled'].includes(taskRec.status)) continue;
    }
    let eligibility = s.eligibility || 'eligible';
    let eligibilityReason = s.eligibility_reason || null;
    let modelId = s.model_id;
    let connectionId = s.connection_id;
    let billingMode = s.billing_mode || 'subscription_allowance';
    let billingShortLabel = s.billing_short_label || '可能多用订阅额度';
    let billingNotice = s.billing_notice || '加速请求可能消耗更多订阅额度。';
    if (s.scope_kind === 'room_chat' && liveChat) {
      modelId = liveChat.modelId || modelId;
      const liveConnId = liveChat.connection?.id || connectionId;
      if (s.connection_id && liveConnId && liveConnId !== s.connection_id) {
        connectionId = liveConnId;
        eligibility = 'paused_reauth_required';
        eligibilityReason = `模型连接已切换至 ${liveChat.connection?.name || liveConnId}，需重新确认后再开启加速`;
        if (liveChat.capabilities?.billing) {
          billingMode = liveChat.capabilities.billing.mode;
          billingShortLabel = liveChat.capabilities.billing.short_label;
          billingNotice = liveChat.capabilities.billing.panel_notice;
        }
      } else {
        connectionId = liveConnId;
        const liveTier = liveChat.capabilities?.tiers?.[s.speed];
        if (!liveTier || liveTier.status === 'unsupported') {
          eligibility = 'paused_unsupported';
          eligibilityReason = liveTier?.reason || `当前模型 ${modelId} 不支持 ${s.label}`;
        }
      }
    }
    // Match last_result strictly to same connection, model, purpose, and settings revision!
    const lr = s.last_result;
    const resultMatches = Boolean(
      lr
      && lr.settings_revision === s.revision
      && (!connectionId || !lr.connection_id || lr.connection_id === connectionId)
      && (!modelId || !lr.model_id || lr.model_id === modelId)
      && lr.purpose === s.purpose,
    );
    const lastResult = resultMatches ? lr : { status: 'waiting', reason: '等待首次请求' };
    items.push({
      id: s.id,
      room_id: s.room_id,
      scope_kind: s.scope_kind,
      scope_label: s.scope_kind === 'room_chat'
        ? '本群主对话'
        : (s.scope_kind === 'task_engine'
          ? `任务 · ${s.task_title || (s.engine_id || 'Codex')}`
          : `本群 ${s.engine_id || 'Codex'} 引擎`),
      purpose: s.purpose,
      task_id: s.task_id || null,
      session_id: s.session_id || null,
      engine_id: s.engine_id || null,
      connection_id: connectionId || null,
      model_id: modelId || null,
      speed: s.speed,
      label: s.label || speedDisplayLabel(s.speed, { style: s.style }),
      style: s.style || 'speed',
      source: s.source || 'user',
      revision: s.revision || 1,
      eligibility,
      eligibility_reason: eligibilityReason,
      billing_mode: billingMode,
      billing_short_label: billingShortLabel,
      billing_notice: billingNotice,
      in_flight: service.inFlightCount(s.id) > 0,
      last_result: lastResult,
      updated_at: s.updated_at || null,
    });
  }
}

function speedBadge(items, openAdvice) {
  const active = items.length > 0;
  const primary = items[0] || null;
  const downgraded = items.some(it => it.last_result?.status === 'downgraded_standard');
  const paused = items.some(it => it.eligibility && it.eligibility !== 'eligible');
  const badgeLabel = !active
    ? ''
    : items.length > 1
      ? `${items.length} 项`
      : primary.eligibility !== 'eligible'
        ? '加速暂停'
        : primary.scope_kind === 'task_engine'
          ? `${primary.label} · 任务`
          : primary.label;

  const base = {
    active,
    count: items.length,
    badge_label: badgeLabel,
    primary_speed: primary?.speed || null,
    downgraded,
    paused,
    has_advice: openAdvice.length > 0,
    items: items.map(it => ({
      id: it.id,
      scope_kind: it.scope_kind,
      scope_label: it.scope_label,
      task_id: it.task_id,
      session_id: it.session_id,
      engine_id: it.engine_id,
      connection_id: it.connection_id,
      model_id: it.model_id,
      speed: it.speed,
      label: it.label,
      source: it.source,
      revision: it.revision,
      eligibility: it.eligibility,
      eligibility_reason: it.eligibility_reason,
      billing_short_label: it.billing_short_label,
      billing_notice: it.billing_notice,
      in_flight: it.in_flight,
      last_result: it.last_result,
    })),
    advice: openAdvice.map(a => ({
      id: a.id,
      scope: a.scope || 'room',
      setting_id: a.setting_id,
      settings_revision: a.settings_revision,
      headline: a.headline,
      message: a.message,
      recommended_action: a.recommended_action,
      surface: a.surface,
      created_at: a.created_at,
    })),
  };
  return base;
}
