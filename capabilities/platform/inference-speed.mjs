import { randomUUID } from 'node:crypto';
import {
  billingTermsForTarget,
  discoverSpeedCapabilities,
  isAcceleratedSpeed,
  isSpeedEligibilityError,
  normalizeSpeed,
  readLocalCodexAccountId,
  readLocalCodexInheritedSpeed,
  speedDisplayLabel,
} from '../models/inference-speed.mjs';
import { assertRevision, reject } from './contract.mjs';

export const speedSettingRecords = 'inference-speed-settings';
export const speedAdviceRecords = 'inference-speed-advice';

const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);

function cleanText(value, maxLen = 400) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function speedSettingId({ roomId, scopeKind = 'room_chat', taskId = null, sessionId = null, engineId = null }) {
  if (scopeKind === 'task_engine') {
    const anchor = taskId || sessionId || 'task';
    return `speed:task_engine:${roomId}:${anchor}:${engineId || 'codex'}`;
  }
  if (scopeKind === 'room_engine') {
    return `speed:room_engine:${roomId}:${engineId || 'codex'}`;
  }
  return `speed:room_chat:${roomId}`;
}

function summarizeResetCredits(resetCredits) {
  if (!resetCredits || resetCredits.status !== 'known') {
    return { status: 'unknown', availableCount: null, credits: [], detailsComplete: false, checkedAt: null };
  }
  const credits = Array.isArray(resetCredits.credits) ? resetCredits.credits : [];
  return {
    status: 'known',
    availableCount: Number.isFinite(Number(resetCredits.availableCount)) ? Number(resetCredits.availableCount) : null,
    credits,
    detailsComplete: Boolean(resetCredits.detailsComplete),
    checkedAt: resetCredits.checkedAt || null,
  };
}

function effectiveReportedWire(protocol, sentWireValue, reportedWireValue, inheritedWireValue = null) {
  const raw = typeof reportedWireValue === 'string' ? reportedWireValue.trim().toLowerCase() : '';
  const sent = typeof sentWireValue === 'string' ? sentWireValue.trim().toLowerCase() : '';
  const inherited = typeof inheritedWireValue === 'string' ? inheritedWireValue.trim().toLowerCase() : '';
  if (protocol === 'openai-codex-responses' && raw === 'default' && (sent === 'priority' || sent === 'flex')) {
    return sent;
  }
  if (raw) return raw;
  // codex app-server confirms serviceTier on thread/start & thread/resume, but omits it on per-turn receipts.
  if (protocol === 'codex-app-server' && inherited && (!sent || normalizeSpeed(inherited) === normalizeSpeed(sent))) {
    return inherited;
  }
  return null;
}

function normalizeLastResultStatus(requestedSpeed, reportedSpeed, reportedWireValue) {
  if (!reportedWireValue && !reportedSpeed) return 'unreported';
  if (isAcceleratedSpeed(requestedSpeed) && reportedSpeed === 'standard') return 'downgraded_standard';
  if (reportedSpeed === requestedSpeed) return 'matched';
  return 'reported_other';
}

export class InferenceSpeedService {
  constructor({ store, models, engines, emit = () => {}, getRoom = () => null, getTasks = () => null, getExecutions = () => null, getRuntime = () => null, getNerves = () => null, getField = () => null, canUseModel = () => true, activeSessionRecords = () => [] }) {
    Object.assign(this, {
      store, models, engines, emit, getRoom, getTasks, getExecutions, getRuntime, getNerves, getField, canUseModel, activeSessionRecords,
    });
    this.inFlightByScope = new Map(); // settingId -> Set<token>
    this.windowSamples = new Map(); // tankId -> Map<windowKey, { resetsAt, samples: [{ atMs, remainingPercent }] }>
    this.activitySinceEvalByTank = new Map(); // tankId -> { acceleratedCalls, userMessages, lastAtMs }
    this.lastEvaluatedSigByTank = new Map(); // tankId -> string
    this.lastResetCreditsSigByTank = new Map(); // tankId -> string
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS inference_speed_room ON records(json_extract(data,'$.room_id')) WHERE kind='${speedSettingRecords}';
      CREATE INDEX IF NOT EXISTS inference_speed_advice_room ON records(json_extract(data,'$.room_id'), json_extract(data,'$.status')) WHERE kind='${speedAdviceRecords}';
    `);
  }

  listSettings({ roomId = null, activeOnly = false } = {}) {
    const all = this.store.list(speedSettingRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (activeOnly && item.active !== true) return false;
      return true;
    });
  }

  getSetting(id) {
    return id ? this.store.get(speedSettingRecords, id) : null;
  }

  listAdvice({ roomId = null, status = 'open', settingId = null } = {}) {
    const all = this.store.list(speedAdviceRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (settingId && item.setting_id !== settingId) return false;
      if (status && item.status !== status) return false;
      return true;
    }).sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  }

  getAdvice(id) {
    return id ? this.store.get(speedAdviceRecords, id) : null;
  }

  inFlightCount(settingId) {
    return this.inFlightByScope.get(settingId)?.size || 0;
  }

  markInFlight(settingId, tokenId, active) {
    if (!settingId || !tokenId) return;
    if (active) {
      let set = this.inFlightByScope.get(settingId);
      if (!set) { set = new Set(); this.inFlightByScope.set(settingId, set); }
      set.add(tokenId);
    } else {
      const set = this.inFlightByScope.get(settingId);
      if (set) {
        set.delete(tokenId);
        if (!set.size) this.inFlightByScope.delete(settingId);
      }
    }
  }

  #connectionMatchesLocalCodex(conn) {
    if (!conn || conn.kind !== 'codex') return false;
    if (conn.authMode === 'codex-local') return true;
    const localAcct = readLocalCodexAccountId();
    if (!localAcct) return false;
    const usageAcct = this.models.usageFor?.(conn.id)?.accountId || null;
    return Boolean(usageAcct && usageAcct === localAcct);
  }

  resolveRoomChatTarget(roomId, preferredBotId = null) {
    const room = roomId ? this.store.get('rooms', roomId) : null;
    const botId = preferredBotId
      || room?.lead_bot_id
      || (room?.members || []).find(m => m !== 'user')
      || null;
    const bot = botId ? this.store.get('platform-bots', botId) : null;
    let catalog;
    try { catalog = this.models.catalog(); } catch { return null; }
    const selection = bot
      ? this.models.resolveForBot(bot, 'conversation')
      : (catalog.roleRouting?.conversation || (catalog.activeId ? { connection_id: catalog.activeId, id: catalog.connections.find(c => c.id === catalog.activeId)?.model } : null));
    const connectionId = selection?.connection_id || catalog.activeId || null;
    const connection = connectionId ? catalog.connections.find(c => c.id === connectionId) : null;
    const modelId = selection?.id || selection?.model || connection?.model || null;
    if (!connection) return null;
    const discoveredModels = this.models.connModelsCache?.get?.(connection.id)?.models || [];
    const caps = discoverSpeedCapabilities({
      connection,
      modelId,
      discoveredModels,
      accountMatchesLocalCodex: this.#connectionMatchesLocalCodex(connection),
    });
    return { botId: bot?.id || botId, connection, modelId, capabilities: caps };
  }

  async resolveEngineTarget(engineId = 'codex', { modelId = null, fresh = false } = {}) {
    const cleanEngine = String(engineId || 'codex').trim();
    const eng = this.engines?.get?.(cleanEngine, { fresh: false });
    let discoveredModels = [];
    if (eng && (eng.available || eng.installed)) {
      try {
        const res = await this.engines.discoverModels(cleanEngine, { fresh });
        discoveredModels = Array.isArray(res?.models) ? res.models : [];
      } catch {}
    }
    const tiers = this.models?.engineTiers?.(cleanEngine) || {};
    const effectiveModel = String(modelId || tiers.standard?.model || Object.values(tiers)[0]?.model || '').trim() || null;
    const caps = discoverSpeedCapabilities({ engineId: cleanEngine, modelId: effectiveModel, discoveredModels });
    return { engine: eng || null, engineId: cleanEngine, modelId: effectiveModel, capabilities: caps };
  }

  resolveTankForTarget({ connectionId = null, engineId = null, catalog = null, tanks = null } = {}) {
    try {
      const cat = catalog || this.models.catalog();
      const liveTanks = Array.isArray(tanks) ? tanks : this.models.buildQuotaTanks(cat, this.engines?.available?.() || []);
      if (connectionId) {
        const byConn = liveTanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(connectionId));
        if (byConn) return byConn;
      }
      if (engineId) {
        const byEng = liveTanks.find(t => Array.isArray(t.engineIds) && t.engineIds.includes(engineId));
        if (byEng) return byEng;
      }
      return null;
    } catch {
      return null;
    }
  }

  async capabilitiesForRoom(roomId, { botId = null, engineId = null, modelId = null } = {}) {
    const chatTarget = this.resolveRoomChatTarget(roomId, botId);
    const engineTargets = {};
    const engineList = engineId ? [engineId] : ['codex'];
    for (const engId of engineList) {
      const eng = this.engines?.get?.(engId, { fresh: false });
      if (eng?.available || eng?.installed || engId === engineId) {
        engineTargets[engId] = (await this.resolveEngineTarget(engId, { modelId: engId === engineId ? modelId : null })).capabilities;
      }
    }
    const catalog = (() => { try { return this.models.catalog(); } catch { return null; } })();
    const tanks = catalog ? this.models.buildQuotaTanks(catalog, this.engines?.available?.() || []) : [];
    const chatTank = chatTarget ? this.resolveTankForTarget({ connectionId: chatTarget.connection.id, catalog, tanks }) : null;
    const codexTank = this.resolveTankForTarget({ engineId: 'codex', catalog, tanks });
    return {
      room_id: roomId || null,
      chat: chatTarget ? {
        bot_id: chatTarget.botId,
        connection_id: chatTarget.connection.id,
        connection_name: chatTarget.connection.name,
        model_id: chatTarget.modelId,
        capabilities: chatTarget.capabilities,
        quota: chatTank ? this.#projectTankQuota(chatTank) : null,
      } : null,
      engines: engineTargets,
      ...(codexTank ? { codex_quota: this.#projectTankQuota(codexTank) } : {}),
    };
  }

  #projectTankQuota(tank) {
    if (!tank) return null;
    const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows.map(w => ({
      name: w.name,
      label: w.name,
      limit_id: w.limitId || null,
      duration_minutes: w.durationMinutes ?? null,
      remaining_percent: Number.isFinite(Number(w.remainingPercent)) ? Math.round(Number(w.remainingPercent)) : null,
      resets_at: w.resetsAt || null,
    })) : [];
    const sampleInfo = this.#tankBurnSummary(tank.id, windows);
    const tankKind = String(tank.id || '').startsWith('codex:') || tank.usage?.source === 'ChatGPT 订阅'
      ? 'codex'
      : (String(tank.id || '').startsWith('grok:') ? 'grok' : 'api');
    return {
      tank_id: tank.id,
      kind: tankKind,
      label: tank.shortLabel || tank.name,
      status: tank.status || 'unknown',
      stale: Boolean(tank.stale),
      checked_at: tank.checkedAt || tank.usage?.checkedAt || null,
      plan: tank.usage?.plan || null,
      balance_label: tank.balanceLabel || null,
      windows,
      reset_credits: summarizeResetCredits(tank.resetCredits || tank.usage?.resetCredits),
      ...(sampleInfo.length ? { recent_consumption: sampleInfo } : {}),
    };
  }

  #tankBurnSummary(tankId, windows) {
    const byWin = this.windowSamples.get(tankId);
    if (!byWin || !Array.isArray(windows)) return [];
    const out = [];
    for (const w of windows) {
      const key = `${w.limit_id || 'default'}:${w.duration_minutes || 0}`;
      const bucket = byWin.get(key);
      if (!bucket || bucket.resetsAt !== (w.resets_at || null) || bucket.samples.length < 2) continue;
      const first = bucket.samples[0];
      const last = bucket.samples.at(-1);
      const elapsedMin = Math.round((last.atMs - first.atMs) / 60_000);
      const dropPct = Math.round((first.remainingPercent - last.remainingPercent) * 10) / 10;
      if (elapsedMin >= 1 && dropPct > 0) {
        out.push({
          window_name: w.name,
          duration_minutes: w.duration_minutes,
          drop_percent: dropPct,
          elapsed_minutes: elapsedMin,
          sample_count: bucket.samples.length,
        });
      }
    }
    return out;
  }

  #checkAuthForActor(actor, connectionId) {
    if (!actor || actor.kind === 'user' || actor.kind === 'platform' || !connectionId) return true;
    return this.canUseModel(actor, connectionId);
  }

  async setSpeed(args = {}, context = { actor: { kind: 'user', id: 'user' } }) {
    const rawSpeed = args.speed ?? args.inference_speed;
    const speed = normalizeSpeed(rawSpeed);
    if (!speed) reject('invalid_speed', 'speed 必须是 standard、fast 或 ultrafast');

    const roomId = typeof args.room_id === 'string' && args.room_id.trim()
      ? args.room_id.trim()
      : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
    if (!roomId) reject('invalid_room', '请指定要设置加速模式的群聊 room_id');
    const room = this.store.get('rooms', roomId);
    if (!room || room.archivedAt) reject('room_not_found', '找不到目标群聊或该群已停用封存', 404);

    const rawScope = typeof args.scope === 'string' && args.scope.trim() ? args.scope.trim().toLowerCase() : '';
    const scopeKind = ['room_chat', 'task_engine', 'room_engine'].includes(rawScope)
      ? rawScope
      : (args.task_id || args.session_id ? 'task_engine' : (args.engine_id ? 'room_engine' : 'room_chat'));

    if (speed === 'standard') {
      return this.clearSpeed({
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
      const target = this.resolveRoomChatTarget(roomId, botId);
      if (!target) {
        return { ok: false, code: 'model_unconfigured', reason: '当前群尚未配置可用的主对话模型连接', preserved: true };
      }
      if (!this.#checkAuthForActor(context?.actor, target.connection.id)) {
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
        const taskRec = taskId ? this.getTasks()?.get?.(taskId) : null;
        if (taskId && (!taskRec || taskRec.room_id !== roomId)) {
          reject('task_not_found', '找不到当前群对应的目标任务', 404);
        }
        if (taskRec && ['completed', 'cancelled'].includes(taskRec.status)) {
          return { ok: false, code: 'task_closed', reason: '该任务已结束或取消，无法开启加速', preserved: true };
        }
        taskTitle = taskRec?.title || null;
      }
      const target = await this.resolveEngineTarget(engineId, { modelId: args.model || null });
      if (!target.engine || !target.engine.available) {
        return { ok: false, code: 'engine_unavailable', reason: `工作引擎 ${engineId} 当前不可用或未启用`, preserved: true };
      }
      targetCaps = target.capabilities;
      protocol = target.capabilities.protocol;
      modelId = target.modelId;
    }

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

    const id = speedSettingId({ roomId, scopeKind, taskId, sessionId, engineId });
    const nowIso = new Date().toISOString();
    const expectedRev = args.expected_revision ?? args.revision;

    const saved = this.store.transaction(() => {
      const existing = this.store.get(speedSettingRecords, id);
      if (expectedRev !== undefined && expectedRev !== null && existing) {
        assertRevision(existing.revision || 1, Number(expectedRev));
      }
      const nextRevision = (existing?.revision || 0) + 1;
      return this.store.save(speedSettingRecords, {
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

    this.#withdrawAdviceForSetting(id, 'setting_updated');
    this.emit('inference_speed', { roomId, settingId: id, revision: saved.revision });
    this.emit('room', { id: roomId });

    const summary = this.roomSpeedSummary(roomId, { includePanel: true });
    return {
      ok: true,
      setting: saved,
      billing,
      room_speed: summary,
    };
  }

  clearSpeed(args = {}, context = { actor: { kind: 'user', id: 'user' } }) {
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

    this.store.transaction(() => {
      if (clearAll && roomId) {
        const roomItems = this.listSettings({ roomId });
        for (const item of roomItems) {
          if (!item.active) continue;
          if (expectedRevs) {
            if (!Object.hasOwn(expectedRevs, item.id) || Number(expectedRevs[item.id]) !== (item.revision || 1)) {
              skippedStaleIds.push(item.id);
              continue;
            }
          }
          totalInFlight += this.inFlightCount(item.id);
          this.store.save(speedSettingRecords, {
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
        if (inheritedCodexAccelerated && canOverrideInherited && this.#roomHasCodexInheritedActivity(roomId)) {
          const existingEng = this.store.get(speedSettingRecords, engSettingId);
          totalInFlight += this.inFlightCount(engSettingId);
          this.store.save(speedSettingRecords, {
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

      const existing = this.store.get(speedSettingRecords, id);
      if (existing) {
        if (roomId && existing.room_id && existing.room_id !== roomId) {
          reject('forbidden', '不能跨群关闭其他群聊的加速设置', 403);
        }
        if (context?.actor?.kind === 'bot' && existing.room_id) {
          const ownerRoom = this.store.get('rooms', existing.room_id);
          if (!ownerRoom || !Array.isArray(ownerRoom.members) || !ownerRoom.members.includes(context.actor.id)) {
            reject('forbidden', '只能管理自己所在群聊的加速设置', 403);
          }
        }
        targetRoomId = targetRoomId || existing.room_id;
        if (expectedRev !== undefined && expectedRev !== null) {
          assertRevision(existing.revision || 1, Number(expectedRev));
        }
        totalInFlight += this.inFlightCount(existing.id);
        const isInheritedOverride = existing.scope_kind === 'room_engine' && existing.engine_id === 'codex' && inheritedCodexAccelerated;
        this.store.save(speedSettingRecords, {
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
      } else if (scopeKind === 'room_engine' && roomId && (args.engine_id || 'codex') === 'codex' && inheritedCodexAccelerated) {
        // Explicit per-room override of machine-wide Codex config.toml speed setting (without editing config.toml)
        totalInFlight += this.inFlightCount(id);
        this.store.save(speedSettingRecords, {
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
      } else if (roomId && !args.setting_id && !args.scope && !args.task_id && !args.engine_id) {
        // Fallback: if room_chat wasn't active, check if there are any active items in the room
        const activeInRoom = this.listSettings({ roomId, activeOnly: true });
        for (const item of activeInRoom) {
          totalInFlight += this.inFlightCount(item.id);
          this.store.save(speedSettingRecords, {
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
      }
    });

    for (const cid of clearedIds) {
      this.#withdrawAdviceForSetting(cid, 'turned_off');
    }
    if (clearAll && targetRoomId) {
      for (const adv of this.listAdvice({ roomId: targetRoomId, status: 'open' })) {
        this.#settleAdvice(adv, 'turned_off', '已关闭加速');
      }
    }
    // Check live in-flight room runs/sessions as well
    if (targetRoomId && totalInFlight === 0) {
      const activeRoomActs = this.getRuntime()?.roomActivities?.(targetRoomId) || [];
      if (activeRoomActs.length > 0 && clearedIds.some(id => id.startsWith('speed:room_chat:'))) {
        totalInFlight = activeRoomActs.length;
      }
    }

    if (targetRoomId) {
      this.#syncTensionsAfterClear(targetRoomId);
      this.emit('inference_speed', { roomId: targetRoomId, clearedIds });
      this.emit('room', { id: targetRoomId });
    }

    const inFlight = totalInFlight > 0;
    return {
      ok: true,
      room_id: targetRoomId,
      cleared_ids: clearedIds,
      in_flight: inFlight,
      ...(inFlight ? { notice: '后续加速已关闭，进行中的请求仍可能按原档计费。' } : {}),
      ...(targetRoomId ? { room_speed: this.roomSpeedSummary(targetRoomId, { includePanel: true }) } : {}),
    };
  }

  /**
   * Re-read live speed setting right before a chat model request is dispatched.
   * Strictly applies ONLY to room main chat (`conversation` / `deep_discuss`), NEVER to
   * fast_read, task_observer, room_dream, reflection, compression, pulse_glance, or pi_session.
   */
  resolveChatSpeed({ roomId, purpose, connectionId, modelId }) {
    if (!roomId || !['conversation', 'deep_discuss'].includes(purpose)) return null;
    const id = speedSettingId({ roomId, scopeKind: 'room_chat' });
    const setting = this.store.get(speedSettingRecords, id);
    if (!setting) return null;

    if (!setting.active || !isAcceleratedSpeed(setting.speed)) {
      // Explicit standard return when connection uses Codex/OpenAI Responses
      let conn = null;
      try { conn = this.models.catalog().connections.find(c => c.id === connectionId) || null; } catch {}
      if (conn && (conn.kind === 'codex' || conn.api === 'openai-responses')) {
        return {
          settingId: setting.id,
          revision: setting.revision,
          requestedSpeed: 'standard',
          wireParam: 'service_tier',
          wireValue: 'default',
          explicitStandard: true,
          connectionId,
          modelId,
          purpose,
        };
      }
      return null;
    }

    // Re-check eligibility AND connection/billing authorization against current live connection & model!
    let conn = null;
    try { conn = this.models.catalog().connections.find(c => c.id === connectionId) || null; } catch {}
    if (!conn) return null;
    const discoveredModels = this.models.connModelsCache?.get?.(conn.id)?.models || [];
    const caps = discoverSpeedCapabilities({
      connection: conn,
      modelId,
      discoveredModels,
      accountMatchesLocalCodex: this.#connectionMatchesLocalCodex(conn),
    });

    // Strict billing & connection boundary: NEVER silently carry an authorization across different connections/accounts/billing modes!
    if (setting.connection_id && conn.id !== setting.connection_id) {
      if (purpose === 'deep_discuss') {
        // Deep discussion routed to another connection: do not silently carry room_chat speed onto it, and don't break room_chat.
        return null;
      }
      if (setting.eligibility !== 'paused_reauth_required') {
        this.store.save(speedSettingRecords, {
          ...setting,
          eligibility: 'paused_reauth_required',
          eligibility_reason: `模型连接已切换至 ${conn.name || conn.id}，需重新确认后再开启加速`,
          updated_at: new Date().toISOString(),
        });
        this.emit('inference_speed', { roomId, settingId: setting.id });
        this.emit('room', { id: roomId });
      }
      return null;
    }
    if (caps.billing?.mode && setting.billing_mode && caps.billing.mode !== setting.billing_mode) {
      if (setting.eligibility !== 'paused_reauth_required') {
        this.store.save(speedSettingRecords, {
          ...setting,
          eligibility: 'paused_reauth_required',
          eligibility_reason: `计费方式已变更（${caps.billing.short_label}），需重新确认后再开启加速`,
          updated_at: new Date().toISOString(),
        });
        this.emit('inference_speed', { roomId, settingId: setting.id });
        this.emit('room', { id: roomId });
      }
      return null;
    }

    const tierCap = caps.tiers?.[setting.speed];

    if (!tierCap || tierCap.status === 'unsupported') {
      if (setting.eligibility !== 'paused_unsupported') {
        this.store.save(speedSettingRecords, {
          ...setting,
          eligibility: 'paused_unsupported',
          eligibility_reason: tierCap?.reason || `当前模型 ${modelId} 不支持 ${setting.label}`,
          updated_at: new Date().toISOString(),
        });
        this.emit('inference_speed', { roomId, settingId: setting.id });
        this.emit('room', { id: roomId });
      }
      return null;
    }

    if (setting.eligibility && setting.eligibility !== 'eligible') {
      return null;
    }

    return {
      settingId: setting.id,
      revision: setting.revision,
      requestedSpeed: setting.speed,
      wireParam: tierCap.wireParam || setting.wire_param,
      wireValue: tierCap.wireValue || setting.wire_value,
      label: tierCap.label || setting.label,
      billingNotice: caps.billing?.panel_notice || setting.billing_notice,
      connectionId: conn.id,
      modelId,
      purpose,
    };
  }

  /**
   * Re-read live speed setting right before a work engine turn (initial, resume `kind:"next"`, or retry).
   */
  resolveEngineSpeed({ roomId, taskId = null, sessionId = null, engineId = 'codex', modelId = null }) {
    if (!roomId || engineId !== 'codex') return null;

    // 1. Task-scoped binding takes precedence
    const candidates = [];
    if (taskId) candidates.push(speedSettingId({ roomId, scopeKind: 'task_engine', taskId, engineId }));
    if (sessionId) candidates.push(speedSettingId({ roomId, scopeKind: 'task_engine', sessionId, engineId }));
    for (const cid of candidates) {
      const taskSetting = this.store.get(speedSettingRecords, cid);
      if (taskSetting) {
        if (taskSetting.active && isAcceleratedSpeed(taskSetting.speed) && taskSetting.eligibility === 'eligible') {
          const caps = discoverSpeedCapabilities({ engineId, modelId });
          const tierCap = caps.tiers?.[taskSetting.speed];
          if (tierCap && tierCap.status !== 'unsupported') {
            return {
              settingId: taskSetting.id,
              revision: taskSetting.revision,
              scopeKind: 'task_engine',
              requestedSpeed: taskSetting.speed,
              serviceTierForTurn: tierCap.turnWireValue || taskSetting.turn_wire_value || (taskSetting.speed === 'ultrafast' ? 'ultrafast' : 'priority'),
              label: tierCap.label || taskSetting.label,
              source: 'user',
              modelId,
            };
          }
          // Model does not support bound tier -> pause eligibility
          this.store.save(speedSettingRecords, {
            ...taskSetting,
            eligibility: 'paused_unsupported',
            eligibility_reason: tierCap?.reason || `当前模型 ${modelId} 不支持 ${taskSetting.label}`,
            updated_at: new Date().toISOString(),
          });
          this.emit('inference_speed', { roomId, settingId: taskSetting.id });
          this.emit('room', { id: roomId });
          return {
            settingId: taskSetting.id,
            revision: taskSetting.revision,
            scopeKind: 'task_engine',
            requestedSpeed: 'standard',
            serviceTierForTurn: 'default',
            source: 'user',
            modelId,
          };
        }
        // Task setting was explicitly cleared -> force standard turn override so shared thread/config never leaks!
        return {
          settingId: taskSetting.id,
          revision: taskSetting.revision,
          scopeKind: 'task_engine',
          requestedSpeed: 'standard',
          serviceTierForTurn: 'default',
          explicitStandard: true,
          source: 'user',
          modelId,
        };
      }
    }

    // 2. Room-level engine setting (either active acceleration OR explicit standard override of inherited config)
    const roomEngId = speedSettingId({ roomId, scopeKind: 'room_engine', engineId });
    const roomEng = this.store.get(speedSettingRecords, roomEngId);
    if (roomEng) {
      if (roomEng.active && isAcceleratedSpeed(roomEng.speed) && roomEng.eligibility === 'eligible') {
        const caps = discoverSpeedCapabilities({ engineId, modelId });
        const tierCap = caps.tiers?.[roomEng.speed];
        if (tierCap && tierCap.status !== 'unsupported') {
          return {
            settingId: roomEng.id,
            revision: roomEng.revision,
            scopeKind: 'room_engine',
            requestedSpeed: roomEng.speed,
            serviceTierForTurn: tierCap.turnWireValue || roomEng.turn_wire_value || (roomEng.speed === 'ultrafast' ? 'ultrafast' : 'priority'),
            label: tierCap.label || roomEng.label,
            source: 'user',
            modelId,
          };
        }
      }
      if (!roomEng.active && roomEng.override_inherited) {
        return {
          settingId: roomEng.id,
          revision: roomEng.revision,
          scopeKind: 'room_engine',
          requestedSpeed: 'standard',
          serviceTierForTurn: 'default',
          explicitStandard: true,
          overrideInherited: true,
          source: 'user',
          modelId,
        };
      }
    }

    // 3. Machine-wide inherited Codex config.toml setting (informational; does not mutate config.toml)
    const inherited = readLocalCodexInheritedSpeed();
    if (inherited && isAcceleratedSpeed(inherited.speed)) {
      return {
        settingId: roomEngId,
        revision: 0,
        scopeKind: 'room_engine',
        requestedSpeed: inherited.speed,
        serviceTierForTurn: null, // Inherit thread/config default without overwriting machine config
        inherited: true,
        inheritedRaw: inherited.raw,
        label: speedDisplayLabel(inherited.speed),
        source: 'engine_config',
        modelId,
      };
    }

    return null;
  }

  recordChatResult({
    roomId, settingId, settingsRevision, connectionId, protocol, modelId, purpose,
    requestedSpeed, sentWireValue, reportedWireValue, rawReportedWireValue = null, httpStatus = null, errorText = '',
  }) {
    if (!roomId || !settingId) return;
    const setting = this.store.get(speedSettingRecords, settingId);
    if (!setting) return;

    // Revision check MUST run before eligibility error handling so an old in-flight failure never pauses a fresh re-activation!
    if ((settingsRevision ?? setting.revision) !== setting.revision) return;

    const resolvedReportedWire = effectiveReportedWire(protocol, sentWireValue, reportedWireValue);
    const reportedSpeed = normalizeSpeed(resolvedReportedWire);
    const nowIso = new Date().toISOString();

    if (errorText && isAcceleratedSpeed(requestedSpeed) && isSpeedEligibilityError(httpStatus, errorText)) {
      this.store.save(speedSettingRecords, {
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
      this.emit('inference_speed', { roomId, settingId });
      this.emit('room', { id: roomId });
      return;
    }

    const status = normalizeLastResultStatus(requestedSpeed, reportedSpeed, resolvedReportedWire);
    const reason = status === 'downgraded_standard'
      ? `上次按标准速度处理，下次仍将请求 ${setting.label || speedDisplayLabel(requestedSpeed)}`
      : status === 'unreported'
        ? '实际档位未回报'
        : null;

    this.store.save(speedSettingRecords, {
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
      const tank = this.resolveTankForTarget({ connectionId });
      if (tank) this.#recordTankActivity(tank.id, { acceleratedCalls: 1 });
    }
    this.emit('inference_speed', { roomId, settingId });
    this.emit('room', { id: roomId });
  }

  recordEngineResult({
    roomId, taskId = null, sessionId = null, engineId = 'codex', settingId = null, settingsRevision = null,
    modelId = null, requestedSpeed = null, sentWireValue = null, reportedWireValue = null, inheritedWireValue = null, errorText = '',
  }) {
    if (!roomId || engineId !== 'codex') return;
    const nowIso = new Date().toISOString();
    const targetId = settingId || (taskId ? speedSettingId({ roomId, scopeKind: 'task_engine', taskId, engineId }) : speedSettingId({ roomId, scopeKind: 'room_engine', engineId }));
    const setting = this.store.get(speedSettingRecords, targetId);

    if (setting && (settingsRevision == null || settingsRevision === setting.revision)) {
      const resolvedReportedWire = effectiveReportedWire('codex-app-server', sentWireValue, reportedWireValue, inheritedWireValue);
      const reportedSpeed = normalizeSpeed(resolvedReportedWire);
      const effReq = requestedSpeed || setting.speed;
      const status = errorText && isSpeedEligibilityError(null, errorText)
        ? 'error'
        : normalizeLastResultStatus(effReq, reportedSpeed, resolvedReportedWire);
      this.store.save(speedSettingRecords, {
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
      this.emit('inference_speed', { roomId, settingId: targetId });
      this.emit('room', { id: roomId });
    }

    const effSpeed = requestedSpeed || normalizeSpeed(inheritedWireValue);
    if (isAcceleratedSpeed(effSpeed)) {
      const tank = this.resolveTankForTarget({ engineId });
      if (tank) this.#recordTankActivity(tank.id, { acceleratedCalls: 1 });
    }
  }

  onTaskEnded(roomId, taskId, status = 'completed') {
    if (!roomId || !taskId) return;
    const nowIso = new Date().toISOString();
    const matching = this.listSettings({ roomId }).filter(s => s.scope_kind === 'task_engine' && s.task_id === taskId && s.active);
    if (!matching.length) return;
    for (const item of matching) {
      this.store.save(speedSettingRecords, {
        ...item,
        speed: 'standard',
        active: false,
        revision: (item.revision || 1) + 1,
        updated_at: nowIso,
        closed_reason: `task_${status}`,
      });
      this.#withdrawAdviceForSetting(item.id, 'task_ended');
    }
    this.emit('inference_speed', { roomId });
    this.emit('room', { id: roomId });
  }

  onSessionEnded(session) {
    if (!session?.id) return;
    const roomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
    if (!roomId) return;
    // Only auto-clear task_engine bindings tied directly to session_id with NO task_id (task-bound ones survive resumptions until task completes/cancels)
    const matching = this.listSettings({ roomId }).filter(s => s.scope_kind === 'task_engine' && !s.task_id && s.session_id === session.id && s.active);
    if (!matching.length) return;
    const nowIso = new Date().toISOString();
    for (const item of matching) {
      this.store.save(speedSettingRecords, {
        ...item,
        speed: 'standard',
        active: false,
        revision: (item.revision || 1) + 1,
        updated_at: nowIso,
        closed_reason: 'session_ended',
      });
      this.#withdrawAdviceForSetting(item.id, 'session_ended');
    }
    this.emit('inference_speed', { roomId });
    this.emit('room', { id: roomId });
  }

  #roomHasCodexInheritedActivity(roomId, activeSessions = null) {
    const sessions = Array.isArray(activeSessions) ? activeSessions : (this.activeSessionRecords() || []);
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

  #activeItemsForRoom(roomId, { activeSessions = null } = {}) {
    const saved = this.listSettings({ roomId });
    const items = [];
    const liveChat = this.resolveRoomChatTarget(roomId);
    const tasks = this.getTasks();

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
        in_flight: this.inFlightCount(s.id) > 0,
        last_result: lastResult,
        updated_at: s.updated_at || null,
      });
    }

    // Surface inherited machine-wide Codex engine speed if Codex is active in this room and not explicitly overridden
    const roomCodexOverride = saved.find(s => s.scope_kind === 'room_engine' && s.engine_id === 'codex');
    const hasExplicitCodex = items.some(it => it.engine_id === 'codex');
    if (!hasExplicitCodex && !roomCodexOverride?.override_inherited && this.#roomHasCodexInheritedActivity(roomId, activeSessions)) {
      const inherited = readLocalCodexInheritedSpeed();
      if (inherited && isAcceleratedSpeed(inherited.speed)) {
        const engTiers = this.models?.engineTiers?.('codex') || {};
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

  /**
   * Builds the unified host speed snapshot for a room.
   * Lightweight (`includePanel: false`) goes into `/api/state` rooms; full (`includePanel: true`)
   * powers `GET /api/rooms/:id/speed` and the bolt popover/bottom sheet.
   */
  roomSpeedSummary(roomId, { includePanel = false, catalog = null, tanks = null, activeSessions = null } = {}) {
    const items = this.#activeItemsForRoom(roomId, { activeSessions });
    const openAdvice = this.listAdvice({ roomId, status: 'open' }).filter(adv => {
      // Only show advice bound to a currently active setting at matching revision!
      const match = items.find(it => it.id === adv.setting_id && it.revision === adv.settings_revision);
      return Boolean(match);
    });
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
        setting_id: a.setting_id,
        settings_revision: a.settings_revision,
        headline: a.headline,
        message: a.message,
        recommended_action: a.recommended_action,
        surface: a.surface,
        created_at: a.created_at,
      })),
    };

    if (!includePanel) return base;

    const cat = catalog || (() => { try { return this.models.catalog(); } catch { return null; } })();
    const liveTanks = Array.isArray(tanks)
      ? tanks
      : (cat ? this.models.buildQuotaTanks(cat, this.engines?.available?.() || []) : []);
    const quotaTanks = [];
    const seenTankIds = new Set();
    const addTank = tank => {
      if (!tank || seenTankIds.has(tank.id)) return;
      seenTankIds.add(tank.id);
      quotaTanks.push(this.#projectTankQuota(tank));
    };
    for (const it of items) {
      addTank(this.resolveTankForTarget({ connectionId: it.connection_id, engineId: it.engine_id, catalog: cat, tanks: liveTanks }));
    }
    const chatTarget = this.resolveRoomChatTarget(roomId);
    if (!quotaTanks.length && chatTarget) {
      addTank(this.resolveTankForTarget({ connectionId: chatTarget.connection.id, catalog: cat, tanks: liveTanks }));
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

  publishAdvice(args = {}, context = { actor: { kind: 'platform', id: 'platform' } }) {
    const roomId = typeof args.room_id === 'string' && args.room_id.trim()
      ? args.room_id.trim()
      : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
    if (!roomId) reject('invalid_arguments', '发布加速建议需要 room_id');
    const room = this.store.get('rooms', roomId);
    if (!room || room.archivedAt) reject('room_not_found', '找不到目标群聊', 404);

    const activeItems = this.#activeItemsForRoom(roomId);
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
    const tank = this.resolveTankForTarget({ connectionId: targetSetting.connection_id, engineId: targetSetting.engine_id });
    const tankQuota = tank ? this.#projectTankQuota(tank) : null;
    const autoSig = tankQuota
      ? `${tankQuota.windows.map(w => `${w.limit_id}:${w.duration_minutes}:${w.remaining_percent}:${w.resets_at}`).join('|')}||${tankQuota.reset_credits?.status === 'known' ? tankQuota.reset_credits.availableCount : 'u'}||${tankQuota.balance_label || ''}`
      : null;
    const contextSignature = cleanText(args.context_signature || '', 200) || autoSig;

    // Respect prior user "Keep on" acknowledgement when context hasn't materially changed
    const storedSetting = this.store.get(speedSettingRecords, targetSetting.id);
    if (contextSignature && storedSetting?.keep_on_ack?.revision === targetSetting.revision && storedSetting.keep_on_ack.context_signature === contextSignature) {
      return { ok: false, code: 'already_kept_on', reason: '用户已针对相同情况选择保持开启，跳过重复提醒' };
    }

    const nowIso = new Date().toISOString();
    const adviceId = `spadv_${randomUUID().slice(0, 12)}`;
    const windowResets = tankQuota
      ? Object.fromEntries(tankQuota.windows.map(w => [`${w.limit_id || 'default'}:${w.duration_minutes || 0}`, w.resets_at || null]))
      : {};

    // Withdraw any older open advice for this same setting so only the freshest suggestion exists
    for (const prev of this.listAdvice({ roomId, settingId: targetSetting.id, status: 'open' })) {
      this.#settleAdvice(prev, 'withdrawn', '已由最新建议替代');
    }

    let cardMessageId = null;
    const proactiveSettings = this.getNerves()?.readProactiveSettings?.();
    const canPostPrivateCard = surface === 'private_card' && proactiveSettings?.implicit_proactive_enabled !== false;
    if (canPostPrivateCard && this.getRoom()) {
      const offButtonLabel = targetSetting.speed === 'ultrafast' ? '关闭超高速' : '关闭本群加速';
      try {
        const sent = this.getRoom().send(roomId, {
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

    const saved = this.store.save(speedAdviceRecords, {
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

    this.emit('inference_speed', { roomId, adviceId: saved.id });
    this.emit('room', { id: roomId });
    return { ok: true, advice: saved, card_message_id: cardMessageId };
  }

  actOnAdvice(adviceId, { action, expected_revision = null, reason = '' } = {}, context = { actor: { kind: 'user', id: 'user' } }) {
    const advice = this.getAdvice(adviceId);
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
        room_speed: this.roomSpeedSummary(advice.room_id, { includePanel: true }),
      };
    }

    const setting = this.store.get(speedSettingRecords, advice.setting_id);
    const revToVerify = expected_revision != null ? Number(expected_revision) : advice.settings_revision;

    // Prevent stale advice cards from acting on a later re-activation!
    if (cleanAction === 'turn_off') {
      const isInheritedAdvice = !setting && advice.settings_revision === 0 && advice.setting_id?.startsWith('speed:room_engine:');
      if (!isInheritedAdvice && (!setting || !setting.active)) {
        this.#settleAdvice(advice, 'withdrawn', '加速已关闭');
        return { ok: true, already_off: true, advice: this.getAdvice(adviceId) };
      }
      if (setting && revToVerify != null && Number.isFinite(revToVerify) && revToVerify > 0 && (setting.revision || 0) !== revToVerify) {
        this.#settleAdvice(advice, 'withdrawn', '该建议已过期（加速已重新设置）');
        reject('stale_revision', '该建议对应较早的加速设置，不能关闭后来重新开启的加速。', 409, { current_revision: setting.revision });
      }
      const cleared = this.clearSpeed({
        room_id: advice.room_id,
        setting_id: advice.setting_id,
        ...(setting ? { expected_revision: setting.revision } : { scope: 'room_engine', engine_id: 'codex' }),
      }, context);
      this.#settleAdvice(advice, 'turned_off', cleared.in_flight ? '已关闭后续加速' : '已关闭加速');
      return { ok: true, action: 'turn_off', ...cleared };
    }

    const nowIso = new Date().toISOString();
    if (cleanAction === 'keep_on') {
      if (setting && setting.active && setting.revision === advice.settings_revision) {
        this.store.save(speedSettingRecords, {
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
      this.#settleAdvice(advice, 'kept_on', '已保持开启');
      this.emit('inference_speed', { roomId: advice.room_id, adviceId: advice.id });
      this.emit('room', { id: advice.room_id });
      return {
        ok: true,
        action: 'keep_on',
        advice: this.getAdvice(adviceId),
        room_speed: this.roomSpeedSummary(advice.room_id, { includePanel: true }),
      };
    }

    this.#settleAdvice(advice, 'withdrawn', '已收起建议');
    this.emit('inference_speed', { roomId: advice.room_id, adviceId: advice.id });
    this.emit('room', { id: advice.room_id });
    return {
      ok: true,
      action: 'dismiss',
      advice: this.getAdvice(adviceId),
      room_speed: this.roomSpeedSummary(advice.room_id, { includePanel: true }),
    };
  }

  #settleAdvice(advice, status, statusLabel) {
    if (!advice) return;
    const nowIso = new Date().toISOString();
    this.store.save(speedAdviceRecords, {
      ...advice,
      status,
      status_label: statusLabel,
      updated_at: nowIso,
    });
    if (advice.card_message_id && this.getRoom()?.updateMessageCard) {
      try {
        this.getRoom().updateMessageCard(advice.card_message_id, {
          status: status === 'turned_off' ? 'turned_off' : (status === 'kept_on' ? 'kept_on' : 'withdrawn'),
          status_label: statusLabel,
          acted_at: nowIso,
        });
      } catch {}
    }
  }

  #withdrawAdviceForSetting(settingId, reason = 'setting_changed') {
    const label = reason === 'turned_off' ? '已关闭加速' : (reason === 'task_ended' ? '任务已结束' : '建议已失效');
    for (const adv of this.listAdvice({ settingId, status: 'open' })) {
      this.#settleAdvice(adv, 'withdrawn', label);
    }
  }

  #syncTensionsAfterClear(roomId) {
    const field = this.getField();
    if (!field) return;
    const activeAll = this.listSettings({ activeOnly: true });
    if (activeAll.length === 0) {
      const openSpeedTensions = field.listTensions({ actor: { kind: 'user', id: 'user' }, domain: 'room.work', tension_type: 'interaction' })
        .filter(t => String(t.subject || '').startsWith('speed:quota:'));
      for (const t of openSpeedTensions) {
        try { field.resolveTension(t.id, t.revision, { kind: 'platform', id: 'platform' }, '加速模式已全部关闭'); } catch {}
      }
    }
  }

  #recordTankActivity(tankId, { acceleratedCalls = 0, userMessages = 0 } = {}) {
    if (!tankId) return;
    const cur = this.activitySinceEvalByTank.get(tankId) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
    cur.acceleratedCalls += acceleratedCalls;
    cur.userMessages += userMessages;
    cur.lastAtMs = Date.now();
    this.activitySinceEvalByTank.set(tankId, cur);
  }

  noteRoomUserMessage(roomId) {
    if (!roomId) return [];
    const active = this.#activeItemsForRoom(roomId);
    if (!active.length) return [];
    const touchedTankIds = new Set();
    for (const item of active) {
      const tank = this.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id });
      if (tank) {
        this.#recordTankActivity(tank.id, { userMessages: 1 });
        touchedTankIds.add(tank.id);
      }
    }
    return [...touchedTankIds];
  }

  getActiveTankContextsForRoom(roomId) {
    if (!roomId) return [];
    const active = this.#activeItemsForRoom(roomId);
    if (!active.length) return [];
    let catalog;
    try { catalog = this.models.catalog(); } catch { return []; }
    const tanks = this.models.buildQuotaTanks(catalog, this.engines?.available?.() || []);
    const byTank = new Map();
    for (const item of active) {
      const tank = this.resolveTankForTarget({ connectionId: item.connection_id, engineId: item.engine_id, catalog, tanks });
      if (!tank || byTank.has(tank.id)) continue;
      const quota = this.#projectTankQuota(tank);
      const activity = this.activitySinceEvalByTank.get(tank.id) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
      const allContexts = this.#collectGroupedActiveTankContexts(catalog, tanks);
      const sharedInfo = allContexts.find(c => c.tank_id === tank.id);
      byTank.set(tank.id, {
        tank_id: tank.id,
        quota,
        primary_room_id: roomId,
        primary_setting: {
          id: item.id,
          revision: item.revision,
          speed: item.speed,
          label: item.label,
          scope_kind: item.scope_kind,
          model_id: item.model_id,
          source: item.source || 'user',
          keep_on_ack: this.store.get(speedSettingRecords, item.id)?.keep_on_ack || null,
        },
        shared_accelerated_room_count: sharedInfo?.shared_accelerated_room_count || 1,
        shared_accelerated_scope_count: sharedInfo?.shared_accelerated_scope_count || active.length,
        activity: { ...activity },
      });
    }
    return [...byTank.values()];
  }

  #collectGroupedActiveTankContexts(catalog, tanks, resetWindowsByTank = new Map()) {
    const grouped = new Map(); // tankId -> { tank, scopes: [] }
    const seenScopeIds = new Set();
    const addScope = (tank, setting, room) => {
      if (!tank || !setting || seenScopeIds.has(setting.id)) return;
      seenScopeIds.add(setting.id);
      let bucket = grouped.get(tank.id);
      if (!bucket) { bucket = { tank, scopes: [] }; grouped.set(tank.id, bucket); }
      bucket.scopes.push({ setting, room });
    };

    // 1. Explicit active saved settings
    for (const s of this.listSettings({ activeOnly: true })) {
      const room = this.store.get('rooms', s.room_id);
      if (!room || room.archivedAt) continue;
      const tank = this.resolveTankForTarget({ connectionId: s.connection_id, engineId: s.engine_id, catalog, tanks });
      addScope(tank, s, room);
    }

    // 2. Rooms actively running Codex under machine-wide inherited config.toml Fast/Ultra (not overridden)
    const inherited = readLocalCodexInheritedSpeed();
    if (inherited && isAcceleratedSpeed(inherited.speed)) {
      const codexTank = this.resolveTankForTarget({ engineId: 'codex', catalog, tanks });
      if (codexTank) {
        const activeSessions = this.activeSessionRecords() || [];
        const activeCodexRoomIds = new Set();
        for (const sess of activeSessions) {
          if (!sess || sess.authority_revoked) continue;
          const eng = sess.work_engine?.id || sess.engine;
          if (eng !== 'codex' || !LIVE_SESSION_STATUSES.has(sess.status)) continue;
          const rid = sess.origin_room?.id || (sess.space?.kind === 'room' ? sess.space.id : null);
          if (rid) activeCodexRoomIds.add(rid);
        }
        for (const rid of activeCodexRoomIds) {
          const room = this.store.get('rooms', rid);
          if (!room || room.archivedAt) continue;
          const engSettingId = speedSettingId({ roomId: rid, scopeKind: 'room_engine', engineId: 'codex' });
          const existingOverride = this.store.get(speedSettingRecords, engSettingId);
          if (existingOverride?.override_inherited || existingOverride?.active) continue;
          addScope(codexTank, {
            id: engSettingId,
            room_id: rid,
            scope_kind: 'room_engine',
            engine_id: 'codex',
            connection_id: null,
            model_id: this.models?.engineTiers?.('codex')?.standard?.model || null,
            speed: inherited.speed,
            label: speedDisplayLabel(inherited.speed),
            source: 'engine_config',
            revision: 0,
            updated_at: new Date().toISOString(),
            keep_on_ack: null,
          }, room);
        }
      }
    }

    const contexts = [];
    for (const [tankId, { tank, scopes }] of grouped.entries()) {
      const quota = this.#projectTankQuota(tank);
      const activity = this.activitySinceEvalByTank.get(tankId) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
      const resetCardSig = quota.reset_credits.status === 'known'
        ? `${quota.reset_credits.availableCount}:${quota.reset_credits.credits.map(c => `${c.resetType}:${c.expiresAt || ''}:${c.status}`).sort().join(',')}`
        : 'unknown';
      const prevResetCardSig = this.lastResetCreditsSigByTank.get(tankId);
      const resetCreditsChanged = prevResetCardSig !== undefined && prevResetCardSig !== resetCardSig;
      this.lastResetCreditsSigByTank.set(tankId, resetCardSig);

      const winSig = quota.windows.map(w => `${w.limit_id}:${w.duration_minutes}:${w.remaining_percent}:${w.resets_at}`).join('|');
      // Privacy-safe fingerprint: do NOT embed other rooms' setting/task/credit IDs
      const scopeSig = scopes.map(({ setting }) => `${setting.scope_kind}:${setting.speed}:r${setting.revision}:${setting.keep_on_ack?.acked_at || ''}`).sort().join('|');
      const snapshotSig = `${winSig}||${resetCardSig}||${quota.balance_label || ''}||${scopes.length}||${scopeSig}`;
      const prevSig = this.lastEvaluatedSigByTank.get(tankId);
      const resetWins = resetWindowsByTank.get(tankId);
      const resetWindowNames = resetWins?.size
        ? quota.windows.filter(w => resetWins.has(`${w.limit_id || 'default'}:${w.duration_minutes || 0}`)).map(w => w.name || w.label)
        : [];
      const hasActivity = activity.acceleratedCalls > 0 || activity.userMessages > 0 || Boolean(resetWins?.size) || resetCreditsChanged;
      const changed = snapshotSig !== prevSig;

      const sortedScopes = [...scopes].sort((a, b) => String(b.setting.updated_at || '').localeCompare(String(a.setting.updated_at || '')));
      const primary = sortedScopes[0];
      const distinctRoomIds = [...new Set(scopes.map(s => s.setting.room_id))];

      contexts.push({
        tank_id: tankId,
        quota,
        snapshot_signature: snapshotSig,
        changed,
        has_activity: hasActivity,
        reset_detected: Boolean(resetWins?.size),
        reset_window_names: resetWindowNames,
        reset_credits_changed: resetCreditsChanged,
        primary_room_id: primary.setting.room_id,
        primary_setting: {
          id: primary.setting.id,
          revision: primary.setting.revision,
          speed: primary.setting.speed,
          label: primary.setting.label,
          scope_kind: primary.setting.scope_kind,
          model_id: primary.setting.model_id,
          source: primary.setting.source || 'user',
          keep_on_ack: primary.setting.keep_on_ack || null,
        },
        shared_accelerated_room_count: distinctRoomIds.length,
        shared_accelerated_scope_count: scopes.length,
        activity: { ...activity },
      });
    }
    return contexts;
  }

  /**
   * Called whenever `models.usage` updates. Records per-window consumption samples strictly
   * within the same reset window (never extrapolates across resets), withdraws obsolete advice
   * only when ALL windows on that tank reset (or single-window reset; if short window resets
   * while weekly did not, lets tension re-evaluate), and returns active-acceleration tank contexts.
   */
  onQuotaUpdated(tanksInput = null) {
    let catalog;
    try { catalog = this.models.catalog(); } catch { return []; }
    const tanks = Array.isArray(tanksInput)
      ? tanksInput
      : this.models.buildQuotaTanks(catalog, this.engines?.available?.() || []);
    const nowMs = Date.now();
    const resetWindowsByTank = new Map(); // tankId -> Set<windowKey>
    const totalWindowsByTank = new Map(); // tankId -> number

    for (const tank of tanks) {
      const windows = Array.isArray(tank?.usage?.windows) ? tank.usage.windows : [];
      totalWindowsByTank.set(tank.id, windows.length);
      let byWin = this.windowSamples.get(tank.id);
      if (!byWin) { byWin = new Map(); this.windowSamples.set(tank.id, byWin); }
      for (const w of windows) {
        const rem = Number(w.remainingPercent);
        if (!Number.isFinite(rem)) continue;
        const key = `${w.limitId || 'default'}:${w.durationMinutes || 0}`;
        const resetsAt = w.resetsAt || null;
        const prev = byWin.get(key);
        if (!prev || prev.resetsAt !== resetsAt) {
          // Window naturally reset -> drop old window samples (never extrapolate across resets!)
          if (prev && prev.resetsAt && resetsAt && prev.resetsAt !== resetsAt) {
            let set = resetWindowsByTank.get(tank.id);
            if (!set) { set = new Set(); resetWindowsByTank.set(tank.id, set); }
            set.add(key);
          }
          byWin.set(key, { resetsAt, samples: [{ atMs: nowMs, remainingPercent: rem }] });
        } else {
          const last = prev.samples.at(-1);
          if (!last || last.remainingPercent !== rem || (nowMs - last.atMs) >= 5 * 60_000) {
            prev.samples.push({ atMs: nowMs, remainingPercent: rem });
            if (prev.samples.length > 24) prev.samples.splice(0, prev.samples.length - 24);
          }
        }
      }
    }

    // Withdraw open advice automatically ONLY when every tracked window on the tank naturally reset
    // (if only the short 5h window reset while weekly did not, keep weekly advice and let tension re-evaluate!)
    for (const [tankId, resetKeys] of resetWindowsByTank.entries()) {
      const totalWins = totalWindowsByTank.get(tankId) || 0;
      const allWindowsReset = totalWins > 0 && resetKeys.size >= totalWins;
      if (!allWindowsReset) continue;
      for (const adv of this.listAdvice({ status: 'open' })) {
        if (adv.tank_id === tankId) {
          this.#settleAdvice(adv, 'withdrawn', '额度窗口已自然重置，旧建议已撤回');
          this.emit('inference_speed', { roomId: adv.room_id, adviceId: adv.id });
          this.emit('room', { id: adv.room_id });
        }
      }
    }

    return this.#collectGroupedActiveTankContexts(catalog, tanks, resetWindowsByTank);
  }

  markTankEvaluated(tankId, snapshotSig) {
    if (!tankId) return;
    if (snapshotSig) this.lastEvaluatedSigByTank.set(tankId, snapshotSig);
    this.activitySinceEvalByTank.set(tankId, { acceleratedCalls: 0, userMessages: 0, lastAtMs: Date.now() });
  }

  removeForRoom(roomId) {
    if (!roomId) return;
    for (const s of this.listSettings({ roomId })) {
      this.inFlightByScope.delete(s.id);
      this.store.remove(speedSettingRecords, s.id);
    }
    for (const adv of this.listAdvice({ roomId, status: null })) {
      this.store.remove(speedAdviceRecords, adv.id);
    }
    this.#syncTensionsAfterClear(roomId);
  }
}
