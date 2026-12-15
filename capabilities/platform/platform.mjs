import { randomUUID } from 'node:crypto';
import { bindModel } from '../../bot/src/agent/model.mjs';
import { botMaintenanceLeadId, botMaintenanceRoomId, eggbotRole, groupLeadRole, isBuiltinSystemRoom, roleIds, summonHubRoomId } from '../bot-management/roles.mjs';
import { mutateMemory, mutateRoomMemory, readHostProfile, writeHostProfile } from '../memory/store.mjs';
import { BotManager, activeControl, botRecords } from '../bot-management/service.mjs';
import { EngineManager } from '../engines/service.mjs';
import { CapabilityProfile } from '../engines/capability-profile.mjs';
import { CapabilityManager } from '../skills/service.mjs';
import { KnowledgeManager } from '../knowledge/service.mjs';
import { Files } from '../filesystem/files.mjs';
import { runWebSearch } from '../services/web-search.mjs';
import { localWebBridge, manageHub } from './hub-settings.mjs';
import { discoverLocalTools } from './local-history-scanner.mjs';
import { compactEnginesSnapshot, compactModelsSettingsSnapshot } from './model-engine-settings.mjs';
import { Calls } from './calls.mjs';
import { assertRevision, idOf, identity, keyOf, reject, sameIdentity, sameRef, user } from './contract.mjs';
import { Deliveries } from './delivery.mjs';
import { Executions, conversationRecords, sessionRecords } from './executions.mjs';
import { HostResources } from './resources.mjs';
import { TaskManager } from './tasks.mjs';
import { WebhookManager } from './webhooks.mjs';
import { RoomWork } from './room-work.mjs';
import { AttentionField } from './attention-field.mjs';
import { ActivationNerves } from './activation-nerves.mjs';
import { CognitionStore } from './cognition-store.mjs';
import { CognitionResolver } from './cognition-resolver.mjs';
import { AttentionScheduler } from './attention-scheduler.mjs';
import { userDisplayName } from './user-profile.mjs';
import { SelfUpdateService } from '../services/self-update.mjs';
import * as toolArguments from './tool-arguments.mjs';
import * as resourceQueries from './resource-queries.mjs';
import * as visibility from './resource-visibility.mjs';
import * as roomActivity from './room-activity.mjs';
import * as hostSettings from './host-settings.mjs';
import * as projectWorkspaces from './project-workspaces.mjs';
import * as executionLifecycle from './execution-lifecycle.mjs';

import * as toolExecution from './tool-execution.mjs';

const inactiveSessions = new Set(['completed', 'failed', 'stopped', 'unsupported', 'cancelled', 'not_submitted', 'idle']);
const activeSessionWhere = `kind='platform-sessions' AND COALESCE(json_extract(data,'$.status'),'') NOT IN (${[...inactiveSessions].map(s => `'${s}'`).join(',')})
  AND NOT (json_extract(data,'$.status') IS 'unknown' AND json_extract(data,'$.safe_to_disconnect') IS 1)`;

export class SummonPlatform {
  constructor({ store, dataRoot, releaseRoot, models, attachments, workspaces = [], emit = () => {}, redact = null }) {
    Object.assign(this, { store, dataRoot, releaseRoot, models, attachments, emit, redact });
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_active_sessions ON records(created_at) WHERE ${activeSessionWhere}`);
    this.draining = false;
    this.roomActivitySeq = new Map();
    this.roomActivityLog = new Map();
    this.resources = new HostResources();
    this.manager = new BotManager({ store, dataRoot, releaseRoot, models, canUseModel: (actor, id) => this.canUseModel(actor, id) });
    this.engines = new EngineManager({ store, dataRoot, releaseRoot });
    this.capabilities = new CapabilityManager({ dataRoot, releaseRoot });
    this.knowledge = new KnowledgeManager({ dataRoot });
    this.deliveries = new Deliveries({ store, resources: this.resources, manager: this.manager, emit, chatroom: () => this.room,
      onEnqueue: () => this.scheduleFlush(),
      onWaitSettled: (wait, status, pos, availability) => this.calls?.recordSettledWait?.(wait, status, pos, availability),
      canReadEvent: (botId, event) => this.canReadEvent(event, { actor: { kind: 'bot', id: botId } }),
      canReadWait: (wait, event) => this.canReadReturnWait(wait, event.target),
      canReadReference: (ref, context) => this.canReadReference(ref, context) });
    this.calls = new Calls({ store, deliver: (event, waits, matchWakeups) => {
      for (const botId of new Set(waits.map(wait => wait.bot_id))) this.executions.retainUndelivered(event, botId);
      this.deliveries.queueEvent(event, waits, matchWakeups);
    },
      canReadTarget: (actor, ref, context, call) => this.canReadCallResult(call, ref, { ...context, actor }),
      inSharedRoom: (actor, rooms) => rooms.some(id => this.roomMembers(id).includes(actor.id)),
      resolveTargetOwner: target => {
        if (!target) return null;
        if (target.kind === 'session') return this.executions.record(target)?.execution_actor?.id ?? null;
        if (target.kind === 'conversation') return this.executions.record(target)?.bot_id ?? null;
        return null;
      },
      spaceFor: ref => ['session', 'conversation'].includes(ref?.kind) ? this.executions.record(ref)?.space : ref,
      sessionMeta: ref => {
        if (ref?.kind !== 'session') return null;
        const session = this.executions.record(ref);
        if (!session) return null;
        return {
          origin_room: session.origin_room ?? null,
          origin_message_id: session.origin_message_id ?? null,
          owner_conversation_id: session.owner_conversation_id ?? null,
        };
      },
      resolveMessage: id => this.room?.projectMessage?.(this.room.messageRow.get(id)) || null });
    this.executions = new Executions({ store, platform: this, calls: this.calls, resources: this.resources });
    this.roomWork = new RoomWork(this);
    this.tasks = new TaskManager(this);
    this.webhooks = new WebhookManager(this);
    this.field = new AttentionField({ store, dataRoot, emit });
    this.cognitionStore = new CognitionStore({ store, emit });
    this.cognitionResolver = new CognitionResolver({ platform: this, cognitionStore: this.cognitionStore });
    this.attentionScheduler = new AttentionScheduler({ platform: this, cognitionStore: this.cognitionStore, cognitionResolver: this.cognitionResolver });
    this.resources.setForegroundHook(info => this.attentionScheduler.preemptForForeground(info));
    this.nerves = new ActivationNerves(this);
    this.capabilityProfile = new CapabilityProfile(this);
    this.selfUpdate = new SelfUpdateService({ dataRoot, releaseRoot, platform: this });
    this.workspaces = workspaces;
  }

  attach({ room, runtime, exec, secrets = null }) {
    Object.assign(this, { room, runtime, exec, ...(secrets ? { secrets } : {}) });
    this.attachments ??= room?.attachments;
    this.files = new Files({ store: this.store, room, attachments: this.attachments, dataRoot: this.dataRoot,
      canReadSpace: (actor, space, context) => this.canReadSpace(actor, space, context),
      canWriteSpace: (actor, space, context) => this.canWriteSpace(actor, space, context),
      canReadReference: (ref, context) => this.canReadReference(ref, context),
      projectFileAccess: (ref, context, write) => this.projectFileAccess(ref, context, write),
      projectFileDirectories: () => this.projectFileDirectories(),
      assertShareable: (ref, options) => this.assertShareable(ref, options), notify: event => this.deliveries.queueEvent(event) });
    this.nerves.start();
  }

  ensureDefaultWorkspace() {
    return projectWorkspaces.ensureDefaultWorkspace(this);
  }

  rebuildKnowledgeIndex() {
    try {
      const catalog = (() => { try { return this.models?.catalog?.(); } catch { return null; } })();
      const profileConns = this.capabilityProfile?.refreshConnections?.({ write: false })?.connections || {};
      const searchConnections = (catalog?.connections || [])
        .filter(c => this.models?.isConfigured?.(c))
        .map(c => {
          const p = profileConns[c.id];
          const webOk = p?.native_tools?.web_search?.status !== 'unsupported';
          const xOk = p?.native_tools?.x_search?.status !== 'unsupported';
          return (webOk || xOk) ? { id: c.id, name: c.name, web_search: webOk, x_search: xOk } : null;
        })
        .filter(Boolean);
      return this.knowledge.rebuildIndex({
        bots: this.manager?.list?.() || [],
        capabilities: this.capabilities?.list?.() || [],
        vaultItems: this.secrets?.listVaultCatalog?.().items || [],
        releaseRoot: this.releaseRoot,
        searchConnections,
        knownTools: this.capabilityProfile?.knownHostTools?.() || null,
      });
    } catch {
      return null;
    }
  }

  initializeDefaults() {
    const defaultWs = this.ensureDefaultWorkspace();
    this.engines.ensureDefaults();
    this.capabilities.ensureDefaults();
    this.knowledge.ensureRoot();
    const { changed } = this.store.transaction(() => this.manager.ensureDefaults());
    this.room.ensureMaintenanceRoom({ defaultWorkspaceId: defaultWs?.id || null });
    this.room.ensureSummonHubRoom();
    this.store.transaction(() => {
      this.deliveries.syncObserverMemberships();
    });
    try {
      const discoveredTools = discoverLocalTools({ registeredEngines: this.engines.list({ fresh: false }) });
      this.capabilityProfile.probeAll({ write: true, discoveredTools });
      this.nerves?.setupDeclarationWatchers?.();
    } catch {}
    this.rebuildKnowledgeIndex();
    if (changed) this.emit('bot');
  }

  checkWorkEngine(engineId, { roomId = null, wake = true, background = false } = {}) {
    this.initializeDefaults();
    this.engines.clearRuntimeFault(engineId);
    this.nerves?.suppressSelfWrite?.(`engine:${engineId}`, 60_000);
    const engine = this.engines.get(engineId, { fresh: true });
    const probed = this.capabilityProfile.probeEngine(engineId, { write: true });
    if (engine.available) {
      void this.capabilityProfile.probeEngineVisionCanary(engineId).catch(() => {});
    }
    const targetRoomId = roomId || botMaintenanceRoomId;
    const targetRoom = this.store.get('rooms', targetRoomId);
    const leadId = targetRoom?.lead_bot_id || botMaintenanceLeadId;
    const leadBot = this.store.get(botRecords, leadId);
    let wakeMessageId = null;
    const catalog = this.models.catalog();
    const hasActiveModel = Boolean(catalog.activeId && this.models.isConfigured(
      catalog.connections.find(item => item.id === catalog.activeId),
    ));
    if (background && hasActiveModel) {
      this.nerves?.onEngineChanged?.(engine.id, { reason: 'onboarding_check', enabled: true });
      return { engine, capability_profile: probed, room_id: targetRoom?.id || null, bot_id: leadBot?.id || null, bot_name: leadBot?.name || 'Summon', wake_message_id: null, background: true };
    }
    if (wake && targetRoom && !targetRoom.archivedAt && leadBot && hasActiveModel) {
      const bridgeHint = engine.protocol === 'acp'
        ? `配置 engines/${engine.id}/engine.json 与标准 ACP 协议连通性`
        : `桥接脚本（协议有变自行调整 engines/${engine.id}/bridge.mjs 并更新 guide.md）`;
      const probeNote = probed
        ? `（硬探测已记录 skills: ${(probed.skills || []).map(s => s.name).slice(0, 6).join(', ') || '无'}；modalities: ${(probed.input_modalities || []).join(', ')}）`
        : '';
      const sent = this.room.send(targetRoom.id, {
        text: `@${leadBot.name} 请在后台对工作工具 ${engine.name}（id: ${engine.id}）执行按需体检${probeNote}：先读其 guide.md，检查本机 CLI 安装、登录态与${bridgeHint}（缺凭据用隐私输入窗向我获取），再开一次只读体检会话实测其实际挂载工具/MCP/输入模态，最后调用 manage_settings({ action: "record_capability_memory", engine_id: "${engine.id}", ... }) 写回能力档案。全部验证正常时只用一两句简洁自然的话告知已就绪，不要提及退出码或内部脚本细节；若存在无法自愈的问题再明确报错并说明原因。`,
        mentions: [{ kind: 'bot', id: leadBot.id }],
      }, 'user');
      wakeMessageId = sent?.message?.id || sent?.id || null;
      this.runtime?.wake?.();
    }
    return { engine, capability_profile: probed, room_id: targetRoom?.id || null, bot_id: leadBot?.id || null, bot_name: leadBot?.name || 'Summon', wake_message_id: wakeMessageId };
  }

  onboardingState(catalog) {
    return hostSettings.onboardingState(this, catalog);
  }

  startOnboarding(options = {}) {
    return hostSettings.startOnboarding(this, options);
  }

  finishOnboarding() {
    return hostSettings.finishOnboarding(this);
  }

  readUiPreferences() {
    return hostSettings.readUiPreferences(this);
  }

  writeUiPreferences(input = {}) {
    return hostSettings.writeUiPreferences(this, input);
  }

  currentRoomActivitySeq(roomId) {
    return roomActivity.currentRoomActivitySeq(this, roomId);
  }

  recentRoomActivities(roomId, afterSeq = 0, excludeActorId = null, excludeCallIds = null) {
    return roomActivity.recentRoomActivities(this, roomId, afterSeq, excludeActorId, excludeCallIds);
  }

  isRoomArchived(roomId) {
    if (!roomId) return false;
    return Boolean(this.store.get('rooms', roomId)?.archivedAt);
  }

  roomSharedResults(roomId, options = {}) {
    return roomActivity.roomSharedResults(this, roomId, options);
  }

  actorLabel(actorId) {
    if (!actorId || actorId === 'user') return userDisplayName(this.dataRoot);
    return this.store.get(botRecords, actorId)?.name || actorId;
  }

  recordRoomActivity(roomId, entry) {
    return roomActivity.recordRoomActivity(this, roomId, entry);
  }

  recordRoomMessageActivity(message) {
    return roomActivity.recordRoomMessageActivity(this, message);
  }

  describeRoomWriteActivity(name, args) {
    return roomActivity.describeRoomWriteActivity(name, args);
  }

  guardRoomWriteActivity(name, args, context, record) {
    return roomActivity.guardRoomWriteActivity(this, name, args, context, record);
  }

  getBot(id) { return this.manager.get(id); }
  listBots() { return this.manager.list(); }

  workEngines(options = {}) {
    const available = this.engines.available(options);
    const catalog = (() => { try { return this.models.catalog(); } catch { return null; } })();
    return available.map(engine => {
      const tiers = this.models.engineTiers?.(engine.id) || null;
      const stamina = this.models.engineStaminaSummary?.(engine, catalog) || null;
      return {
        ...engine,
        ...(tiers && Object.keys(tiers).length ? { tiers } : {}),
        ...(stamina ? { stamina } : {}),
      };
    });
  }

  canConfigureEngine(actor) {
    return actor?.kind === 'user' || (actor?.kind === 'bot' && actor.id === botMaintenanceLeadId);
  }

  canWriteGlobalMemory(actor, roomId = null) {
    if (!actor) return false;
    if (actor.kind === 'user' || actor.kind === 'platform' || actor.kind === 'system') return true;
    if (actor.kind !== 'bot') return false;
    if (actor.id === botMaintenanceLeadId) return true;
    const caller = this.store.get(botRecords, actor.id);
    if (caller?.built_in_role?.id === eggbotRole || caller?.built_in_role?.id === groupLeadRole) return true;
    if (roomId) {
      const room = this.store.get('rooms', roomId);
      if (room?.lead_bot_id === actor.id) return true;
    }
    return false;
  }

  recordMemory(args, context) {
    if (context.session) {
      reject('memory_session_forbidden', '执行会话无权直接修改记忆；请将结论、避坑或变更建议返回给群主对话沉淀。', 403);
    }
    const scope = args.scope || 'room';
    const currentRoomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
    const op = {
      topic: args.topic,
      ...(args.section !== undefined ? { section: args.section } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
      ...(args.replaces !== undefined ? { replaces: args.replaces } : {}),
      ...(args.remove === true ? { remove: true } : {}),
    };

    if (scope === 'room') {
      const roomId = args.room !== undefined ? idOf(args.room, 'room') : currentRoomId;
      if (!roomId) {
        reject('invalid_arguments', '请指定目标群（群名或 8 位短 ID），或在群对话中省略 room 自动写入当前群。');
      }
      const room = this.store.get('rooms', roomId);
      if (!room) reject('room_not_found', '找不到目标群聊', 404);
      if (context.actor.kind === 'bot' && !this.canWriteSpace(context.actor, { kind: 'room', id: room.id }, context)) {
        reject('room_forbidden', '仅当前群聊成员可写入该群的项目活规矩板。', 403);
      }
      const saved = mutateRoomMemory(this.dataRoot, room.id, op, { strict: true });
      if (saved.changed) {
        this.emit('room_memory', { roomId: room.id });
      }
      const applied = saved.applied?.[0] || null;
      return {
        scope: 'room',
        room_name: room.name || '',
        topic: applied?.topic || args.topic,
        section: applied?.section || null,
        ...(args.remove === true ? { removed: !applied?.unchanged } : {}),
        changed: Boolean(saved.changed),
        entry_count: saved.entry_count,
        updated_at: saved.updated_at,
      };
    }

    if (!this.canWriteGlobalMemory(context.actor, currentRoomId)) {
      reject(
        'memory_scope_forbidden',
        '普通领域专员无权直接写入全局记忆（host_experience / host_profile）；单项目基线、生效口径与实操避坑请改用 record_memory({ topic, section, text })（默认 scope:"room"）写入本项目活规矩板，跨项目全局原则由群主、EggBot 或后台做梦统一归并。',
        403,
      );
    }

    const saved = mutateMemory(this.dataRoot, scope, op, { strict: true });
    if (saved.changed) {
      this.rebuildKnowledgeIndex();
      this.emit(scope);
    }
    const applied = saved.applied?.[0] || null;
    return {
      scope,
      topic: applied?.topic || args.topic,
      section: applied?.section || null,
      ...(args.remove === true ? { removed: !applied?.unchanged } : {}),
      changed: Boolean(saved.changed),
      entry_count: saved.entry_count,
      updated_at: saved.updated_at,
    };
  }

  canConfigureCapability(actor, capabilityId) {
    if (this.canConfigureEngine(actor)) return true;
    if (this.capabilities.isBundled(capabilityId)) return false;
    if (actor?.kind !== 'bot') return false;
    const caller = this.store.get(botRecords, actor.id);
    if (caller?.built_in_role?.id === eggbotRole) return true;
    const existing = this.capabilities.readEntry(capabilityId, { lookupBot: id => this.store.get(botRecords, id) });
    if (!existing) return true;
    return !existing.owner_bot || existing.owner_bot === actor.id || existing.owner_alive === false;
  }

  applyAutoGroupNaming(roomId, botId, { roomTitle } = {}) {
    let updatedRoom = null;
    this.store.transaction(() => {
      const room = this.store.get('rooms', roomId);
      if (!room || room.archivedAt || room.mode !== 'group' || isBuiltinSystemRoom(room.id)) return;
      const effectiveLeadId = room.lead_bot_id || (room.members || []).find(member =>
        member !== 'user' && this.store.get(botRecords, member)?.built_in_role?.id === groupLeadRole);
      if (botId && effectiveLeadId && botId !== effectiveLeadId) return;

      const cleanRoomTitle = typeof roomTitle === 'string' ? roomTitle.trim().slice(0, 80) : '';
      if (room.auto_title_pending && cleanRoomTitle) {
        const finalRoomName = this.room.uniqueGroupTitle(cleanRoomTitle, room.id);
        updatedRoom = this.store.save('rooms', {
          id: room.id,
          name: finalRoomName,
          auto_title_pending: false,
          revision: (room.revision ?? 0) + 1,
        });
      }
    });
    if (updatedRoom) {
      this.room.emit('room', this.room.projectRoom(updatedRoom));
    }
    return {
      room: updatedRoom ? this.room.projectRoom(updatedRoom) : null,
      bot: null,
    };
  }
  ensureRoomBase(botId, roomId) { return this.deliveries.ensureBase(botId, roomId); }
  removeRoomBase(botId, roomId) { return this.deliveries.removeBase(botId, roomId); }
  queueMessage(event) { return this.deliveries.queueMessage(event); }
  messageDeliveries(eventId) { return this.deliveries.messageDeliveries(eventId); }

  surfaceToSummon({
    kind = 'relay',
    title = '',
    summary = '',
    badge = '',
    urgent = false,
    sourceRoomId = null,
    sourceRoomName = null,
    sourceMessageId = null,
    sourceBotId = null,
    sourceBotName = null,
    sourceKey = null,
    ideaId = null,
    suggestedAction = null,
    wakeupId = null,
    createdFromAt = null,
    webhookNotify = false,
    respectPresence = true,
    resultId = null,
    resultRevision = 1,
    taskId = null,
    goalRevision = null,
    unverifiedItems = [],
    bundledResults = null,
  } = {}) {
    const cleanSummary = String(summary || '').replace(/\r\n/g, '\n').trim().slice(0, 1200);
    if (!cleanSummary) return { surfaced: false, reason: 'empty_summary' };
    if (kind === 'relay' && sourceRoomId === summonHubRoomId) {
      return { surfaced: false, reason: 'already_in_summon' };
    }
    if (kind === 'relay' && respectPresence && sourceRoomId && this.nerves?.isUserActivelyViewingRoom?.(sourceRoomId)) {
      return { surfaced: false, reason: 'user_viewing_source_room' };
    }
    const resolvedResultId = resultId || (sourceMessageId ? `msg:${sourceMessageId}` : (ideaId ? `idea:${ideaId}` : (taskId ? `task:${taskId}` : null)));
    const resolvedResultRev = Number.isSafeInteger(Number(resultRevision)) && Number(resultRevision) >= 1 ? Number(resultRevision) : 1;
    // Deduplicate across Summon Hub & return briefings by user + result_id + result_revision (Section 6.3 / R10 & R14)
    if (resolvedResultId && this.cognitionStore?.hasDeliveredOrDisplayed?.({
      user_id: 'user',
      result_id: resolvedResultId,
      result_revision: resolvedResultRev,
      channel: 'summon_hub',
    })) {
      return { surfaced: false, reason: 'already_delivered_revision', result_id: resolvedResultId, result_revision: resolvedResultRev };
    }
    const deliveryMeta = resolvedResultId ? { result_id: resolvedResultId, result_revision: resolvedResultRev } : null;
    if (!this.store.get('rooms', summonHubRoomId)) {
      this.room.ensureSummonHubRoom();
    }
    const resolvedSourceRoom = sourceRoomId ? this.store.get('rooms', sourceRoomId) : null;
    const roomLabel = sourceRoomName || resolvedSourceRoom?.name || '';
    const botLabel = sourceBotName || (sourceBotId ? this.store.get(botRecords, sourceBotId)?.name : '') || '';
    const foldKey = sourceKey || (sourceRoomId ? `room:${sourceRoomId}` : null);
    const nowIso = new Date().toISOString();

    // Fold consecutive non-urgent relay cards from the same source within 20 minutes, preserving per-item delivery_meta!
    if (kind === 'relay' && !urgent && foldKey) {
      const latest = this.room.latestVisibleMessage(summonHubRoomId);
      const latestCard = latest?.card;
      const ageMs = latest?.createdAt ? (Date.now() - Date.parse(latest.createdAt)) : Infinity;
      if (latestCard?.kind === 'relay' && latestCard.status === 'open' && !latestCard.urgent
          && (latestCard.source_key || (latestCard.source_room_id ? `room:${latestCard.source_room_id}` : null)) === foldKey
          && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 20 * 60_000) {
        const prevItems = Array.isArray(latestCard.items) && latestCard.items.length
          ? latestCard.items
          : [{
              summary: latestCard.summary || latest.content || '',
              at: latest.createdAt,
              ...(latestCard.source_message_id ? { source_message_id: latestCard.source_message_id } : {}),
              ...(latestCard.source_bot_name ? { source_bot_name: latestCard.source_bot_name } : {}),
              ...(latestCard.delivery_meta ? { delivery_meta: latestCard.delivery_meta } : {}),
            }];
        const nextItems = [...prevItems, {
          summary: cleanSummary,
          at: nowIso,
          ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
          ...(botLabel ? { source_bot_name: botLabel } : {}),
          ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
        }].slice(-10);
        const updated = this.room.updateMessageCard(latest.id, {
          summary: cleanSummary,
          ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
          ...(botLabel ? { source_bot_name: botLabel } : {}),
          ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
          items: nextItems,
        }, { content: cleanSummary });
        if (resolvedResultId) {
          this.cognitionStore?.registerDeliveryResult?.({
            user_id: 'user',
            result_id: resolvedResultId,
            result_revision: resolvedResultRev,
            room_id: sourceRoomId || summonHubRoomId,
            task_id: taskId,
            goal_revision: goalRevision,
            title: title || roomLabel,
            summary: cleanSummary,
            unverified_items: unverifiedItems,
            channel: 'summon_hub',
            message_id: updated?.id || latest.id,
            status: 'delivered',
          });
        }
        return { surfaced: true, folded: true, message: updated, delivery_meta: deliveryMeta };
      }
    }

    const card = {
      kind,
      status: 'open',
      ...(title ? { title: String(title).trim().slice(0, 140) } : {}),
      summary: cleanSummary,
      ...(badge ? { badge: String(badge).trim().slice(0, 40) } : {}),
      ...(urgent ? { urgent: true } : {}),
      ...(sourceRoomId ? { source_room_id: sourceRoomId } : {}),
      ...(roomLabel ? { source_room_name: roomLabel } : {}),
      ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
      ...(sourceBotId ? { source_bot_id: sourceBotId } : {}),
      ...(botLabel ? { source_bot_name: botLabel } : {}),
      ...(foldKey ? { source_key: foldKey } : {}),
      ...(ideaId ? { idea_id: ideaId } : {}),
      ...(suggestedAction ? { suggested_action: String(suggestedAction).trim().slice(0, 320) } : {}),
      ...(wakeupId ? { wakeup_id: wakeupId } : {}),
      ...(createdFromAt ? { created_from_at: createdFromAt } : {}),
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
    };
    const receipt = this.room.send(summonHubRoomId, {
      text: cleanSummary,
      card,
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
    }, 'system', {
      skipDelivery: true,
      excludeFromContext: true,
      webhookNotify: Boolean(webhookNotify),
      senderName: title || roomLabel || botLabel || (kind === 'idea' ? 'EggBot 建议' : kind === 'reminder' ? '提醒' : '系统动态'),
    });
    if (resolvedResultId) {
      this.cognitionStore?.registerDeliveryResult?.({
        user_id: 'user',
        result_id: resolvedResultId,
        result_revision: resolvedResultRev,
        room_id: sourceRoomId || summonHubRoomId,
        task_id: taskId,
        goal_revision: goalRevision,
        title: title || roomLabel,
        summary: cleanSummary,
        unverified_items: unverifiedItems,
        ...(Array.isArray(bundledResults) && bundledResults.length ? { bundled_results: bundledResults } : {}),
        channel: 'summon_hub',
        message_id: receipt.message?.id || null,
        status: 'delivered',
      });
    }
    return { surfaced: true, folded: false, message: receipt.message, delivery_meta: deliveryMeta };
  }

  readSurfacePreferences() {
    const { content } = readHostProfile(this.dataRoot);
    if (!content) return [];
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
    if (headingIdx < 0) return [];
    const items = [];
    for (let i = headingIdx + 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (/^##\s+/.test(trimmed)) break;
      const m = trimmed.match(/^[-*]\s+(.+)$/);
      if (m && m[1].trim()) items.push(m[1].trim());
    }
    return items;
  }

  isSurfaceMuted(labels = [], { urgent = false } = {}) {
    const cleanLabels = (Array.isArray(labels) ? labels : [labels])
      .map(v => String(v || '').trim())
      .filter(Boolean);
    if (!cleanLabels.length) return false;
    const prefs = this.readSurfacePreferences();
    if (!prefs.length) return false;
    return prefs.some(line => {
      if (!cleanLabels.some(label => line.includes(label))) return false;
      if (/(不再|不要|别|停止|静音|少推|减少)/u.test(line)) {
        if (urgent && /仅保留/u.test(line)) return false;
        return true;
      }
      return false;
    });
  }

  addSurfacePreference(rawRule) {
    const rule = String(rawRule || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!rule) reject('invalid_preference', '偏好内容不能为空');
    const current = readHostProfile(this.dataRoot).content || '';
    const existing = this.readSurfacePreferences();
    if (existing.some(item => item === rule)) return { items: existing, added: false };
    const lines = current ? current.replace(/\r\n/g, '\n').split('\n') : [];
    const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
    if (headingIdx < 0) {
      const next = `${current.trim() ? `${current.trim()}\n\n` : ''}## 通知与上浮偏好\n- ${rule}`;
      writeHostProfile(this.dataRoot, next);
    } else {
      let insertAt = headingIdx + 1;
      while (insertAt < lines.length && !/^##\s+/.test(lines[insertAt].trim())) insertAt++;
      while (insertAt > headingIdx + 1 && !lines[insertAt - 1].trim()) insertAt--;
      lines.splice(insertAt, 0, `- ${rule}`);
      writeHostProfile(this.dataRoot, lines.join('\n'));
    }
    this.emit('host_profile');
    return { items: this.readSurfacePreferences(), added: true };
  }

  removeSurfacePreference(rawRule) {
    const target = String(rawRule || '').trim();
    if (!target) return { items: this.readSurfacePreferences(), removed: false };
    const current = readHostProfile(this.dataRoot).content || '';
    if (!current) return { items: [], removed: false };
    const lines = current.replace(/\r\n/g, '\n').split('\n');
    const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
    if (headingIdx < 0) return { items: [], removed: false };
    let endIdx = headingIdx + 1;
    while (endIdx < lines.length && !/^##\s+/.test(lines[endIdx].trim())) endIdx++;
    let removed = false;
    const sectionLines = [];
    for (let i = headingIdx + 1; i < endIdx; i++) {
      const m = lines[i].trim().match(/^[-*]\s+(.+)$/);
      if (m && m[1].trim() === target && !removed) {
        removed = true;
        continue;
      }
      sectionLines.push(lines[i]);
    }
    if (!removed) return { items: this.readSurfacePreferences(), removed: false };
    const hasRemainingBullets = sectionLines.some(line => /^[-*]\s+/.test(line.trim()));
    const nextLines = hasRemainingBullets
      ? [...lines.slice(0, headingIdx + 1), ...sectionLines, ...lines.slice(endIdx)]
      : [...lines.slice(0, headingIdx), ...lines.slice(endIdx)];
    writeHostProfile(this.dataRoot, nextLines.join('\n').replace(/\n{3,}/g, '\n\n'));
    this.emit('host_profile');
    return { items: this.readSurfacePreferences(), removed: true };
  }
  hostMessageDeliveries(eventId) {
    return this.messageDeliveries(eventId).map(item => ({ ...item, ...this.runtime.roomDeliveryDetails(item.bot_id, eventId) }));
  }
  eventDeliveries(eventId) {
    return this.hostMessageDeliveries(eventId).map(delivery => ({
      ...delivery, runs: this.runtime.deliveryRuns(delivery.bot_id, eventId),
    }));
  }
  scheduleFlush() {
    if (this.flushScheduled || !this.runtime) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      if (this.runtime && !this.runtime.closed) {
        this.deliveries.flush(this.runtime).catch(() => {});
      }
    });
  }

  consumeDelivery(botId, id, receipt) {
    this.deliveries.consume(botId, id, receipt);
    this.checkUnansweredFallbacks();
  }
  recordReceipt(callId, facts, sessionId) { return this.executions.receipt(sessionId, callId, facts); }
  roomMembers(id) { return this.deliveries.roomMembers(id); }

  accessFor(actor) {
    return actor.kind === 'user' ? null : this.store.get('platform-access', actor.id) || {};
  }

  botModelConnectionId(bot, purpose = 'conversation') {
    return this.models.resolveForBot(bot, purpose)?.connection_id ?? null;
  }

  modelAccessBlocker(actor, id) {
    if (!id) return { code: 'model_binding_required', message: 'The Bot needs an assigned model connection' };
    let catalog;
    try { catalog = this.models.catalog(); }
    catch { return { code: 'model_catalog_unavailable', message: 'The model catalog is unavailable' }; }
    if (!catalog.connections.some(item => item.id === id)) return { code: 'model_connection_unavailable',
      message: 'The configured model connection is unavailable. Ask the host to restore the Bot’s model binding' };
    return null;
  }

  canUseModel(actor, id) { return this.modelAccessBlocker(actor, id) === null; }

  visibleBot(bot, context) {
    if (!bot) return false;
    if (context.actor.kind === 'user') return true;
    return !bot.archivedAt;
  }

  canFindTeam(context) {
    return context.actor.kind === 'user' || context.actor.kind === 'bot';
  }

  canReadRoomHistory(actor, space) {
    return visibility.canReadRoomHistory(this, actor, space);
  }

  canReadSpace(actor, space, context = {}) {
    return visibility.canReadSpace(this, actor, space, context);
  }

  canWriteSpace(actor, space, context = {}) {
    return visibility.canWriteSpace(this, actor, space, context);
  }

  canReadReturnWait(wait, target) {
    return visibility.canReadReturnWait(this, wait, target);
  }

  canReadCallResult(call, target, context) {
    return visibility.canReadCallResult(this, call, target, context);
  }

  canReadEvent(event, context) {
    return visibility.canReadEvent(this, event, context);
  }

  canReadReference(ref, context) {
    return visibility.canReadReference(this, ref, context);
  }

  assertShareable(ref, options) {
    return visibility.assertShareable(this, ref, options);
  }

  workspaceRecords() {
    return projectWorkspaces.workspaceRecords(this);
  }

  projectRoom(context) {
    return projectWorkspaces.projectRoom(this, context);
  }

  bindRoomWorkspace(value, actor, mode) {
    return projectWorkspaces.bindRoomWorkspace(this, value, actor, mode);
  }

  protectedRuntimeDirectories() {
    return projectWorkspaces.protectedRuntimeDirectories(this);
  }

  authorizedDirectory(path) {
    return projectWorkspaces.authorizedDirectory(this, path);
  }

  workspaceAvailable(id) {
    return projectWorkspaces.workspaceAvailable(this, id);
  }

  workspace(pathOrRef, context) {
    return projectWorkspaces.workspace(this, pathOrRef, context);
  }

  projectFileAccess(ref, context, write = false) {
    return projectWorkspaces.projectFileAccess(this, ref, context, write);
  }

  projectFileDirectories() {
    return projectWorkspaces.projectFileDirectories(this);
  }

  configureWorkspace(input) {
    return projectWorkspaces.configureWorkspace(this, input);
  }

  async localWebBridge() {
    return localWebBridge(this.dataRoot);
  }

  manageWebhooks(args, context) {
    if (context.session) reject('webhook_forbidden', '执行会话无权直接修改入站 Webhook', 403);
    const defaultRoomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
    const roomId = args.room !== undefined ? idOf(args.room, 'room') : defaultRoomId;
    if (!roomId) reject('invalid_arguments', '请指定目标群聊 room（在群内对话时可省略）');
    const room = this.store.get('rooms', roomId);
    if (!room) reject('room_not_found', '会话不存在', 404);
    if (context.actor.kind !== 'user' && !room.members.includes(context.actor.id)) {
      reject('webhook_forbidden', '仅当前群聊成员可管理该群的入站 Webhook', 403);
    }
    const action = args.action;
    if (action === 'list') {
      return { action: 'list', room_id: room.id, items: this.webhooks.listForRoom(room.id) };
    }
    const exposeSecret = context.actor.kind === 'user';
    if (action === 'create') {
      return {
        action: 'create',
        ...this.webhooks.create(room.id, {
          name: args.name,
          mode: args.mode,
          bot_id: args.bot_id === null || args.bot_id === undefined ? args.bot_id : idOf(args.bot_id, 'bot'),
          push_apns: args.push_apns,
          enabled: args.enabled,
          instructions: args.instructions,
        }, { exposeSecret }),
      };
    }
    if (!args.webhook_id) reject('invalid_arguments', `action "${action}" 需要提供 webhook_id（支持 ID、短 ID 或唯一前缀）`);
    if (action === 'update' || action === 'rotate') {
      const patch = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.mode !== undefined) patch.mode = args.mode;
      if (args.bot_id !== undefined) patch.bot_id = args.bot_id === null ? null : idOf(args.bot_id, 'bot');
      if (args.push_apns !== undefined) patch.push_apns = args.push_apns;
      if (args.enabled !== undefined) patch.enabled = args.enabled;
      if (args.instructions !== undefined) patch.instructions = args.instructions;
      if (action === 'rotate') patch.rotate = true;
      return { action, ...this.webhooks.update(room.id, args.webhook_id, patch, { exposeSecret }) };
    }
    if (action === 'delete') {
      return { action: 'delete', ...this.webhooks.remove(room.id, args.webhook_id) };
    }
    if (action === 'test') {
      return { action: 'test', ...this.webhooks.test(room.id, args.webhook_id, args.payload) };
    }
    if (action === 'logs') {
      return { action: 'logs', ...this.webhooks.listLogs(room.id, args.webhook_id, { limit: args.limit }) };
    }
    reject('invalid_arguments', `不支持的 manage_webhooks action: ${action}`);
  }

  async manageHub(args) {
    return manageHub(await this.localWebBridge(), args);
  }

  async compactModelsSettingsSnapshot() {
    return compactModelsSettingsSnapshot(this.models);
  }

  async compactEnginesSnapshot(options = {}) {
    return compactEnginesSnapshot(this, options);
  }

  async manageSettings(args, context) {
    return hostSettings.manageSettings(this, args, context);
  }

  async webSearch(args) {
    return runWebSearch(this, args);
  }

  manageField(args, context) {
    const action = args.action;
    const actor = context.actor;
    const resolveRoomId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
    const resolveBotId = val => (val == null ? null : (typeof val === 'string' ? val : val.id));
    if (action === 'post') {
      const roomId = resolveRoomId(args.room_id);
      if (roomId && actor.kind === 'bot' && !this.roomMembers(roomId).includes(actor.id)) {
        reject('field_forbidden', 'Cannot post a room-scoped tension to a Room you are not a member of', 403);
      }
      const originMsgId = args.origin_message_id ? (typeof args.origin_message_id === 'string' ? args.origin_message_id : args.origin_message_id.id) : null;
      return this.field.postTension({
        domain: args.domain,
        ...(args.tension_type ? { tension_type: args.tension_type } : {}),
        subject: args.subject,
        summary: args.summary,
        visibility: args.visibility,
        room_id: roomId,
        origin_message_id: originMsgId,
        deliverable: args.deliverable,
        task_id: args.task_id,
        ...(args.goal_id ? { goal_id: args.goal_id } : {}),
        ...(args.goal_revision != null ? { goal_revision: args.goal_revision } : {}),
        ...(args.wait_reason !== undefined ? { wait_reason: args.wait_reason } : {}),
        ...(args.reactivation_conditions ? { reactivation_conditions: args.reactivation_conditions } : {}),
        owner_hint: resolveBotId(args.owner_hint) || (actor.kind === 'bot' && args.needs_external_check ? actor.id : null),
        ...(args.needs_external_check !== undefined ? { needs_external_check: args.needs_external_check === true } : {}),
        check_hint: args.check_hint,
        expires_in_hours: args.expires_in_hours,
        energy: args.energy,
        evidence_refs: args.evidence_refs,
      }, actor);
    }
    if (action === 'record_idea') {
      const ideaRoomId = resolveRoomId(args.room_id);
      if (ideaRoomId && actor.kind === 'bot' && !this.roomMembers(ideaRoomId).includes(actor.id)) {
        reject('field_forbidden', 'Cannot record a room-scoped idea to a Room you are not a member of', 403);
      }
      const saved = this.field.recordIdea({
        domain: args.domain || 'team.reflect',
        room_id: ideaRoomId,
        visibility: args.visibility,
        subject: args.subject,
        title: args.title || args.summary?.slice(0, 80),
        summary: args.summary,
        suggested_action: args.suggested_action,
        blocked_by: args.blocked_by,
        abandon_if: args.abandon_if,
        linked_goal_id: args.linked_goal_id,
        mandate_ref: args.mandate_ref,
        evidence_refs: args.evidence_refs,
      }, actor);
      return saved;
    }
    if (action === 'signal') {
      return this.field.updateRecentPulse({
        tag: args.tag || args.subject,
        summary: args.summary,
        ttl_hours: args.ttl_hours,
      });
    }
    if (!args.id) reject('invalid_arguments', `action "${action}" requires tension id`);
    const target = this.field.getTension(args.id);
    if (!target || !this.field.canReadTension(target, actor, this)) {
      reject('tension_not_found', `Tension not found: ${args.id}`, 404);
    }
    if (action === 'claim_delivery') return this.field.claimDelivery(target.id, args.revision, actor);
    if (action === 'release_delivery') return this.field.releaseDelivery(target.id, args.revision, actor);
    if (action === 'transfer_delivery') {
      const toBotId = resolveBotId(args.to_bot_id);
      const saved = this.field.transferDelivery(target.id, args.revision, actor, toBotId);
      if (toBotId && toBotId !== actor.id) {
        this.nerves?.triggerFieldActivate(toBotId, saved, {
          sourceKey: `transfer:${saved.id}`,
          fingerprint: `${saved.revision}`,
          triggerType: 'delivery_transferred',
          bypassGuard: true,
        });
      }
      return saved;
    }
    if (action === 'claim_step') return this.field.claimStep(target.id, args.step_key, actor, { revision: args.revision });
    if (action === 'contribute_step') {
      const stepStatus = args.step_status || 'done';
      const saved = this.field.contributeStep(target.id, args.step_key, actor, {
        summary: args.summary,
        artifact_refs: args.artifact_refs,
        status: stepStatus,
        revision: args.revision,
      });
      if (stepStatus === 'done') {
        const nextOwner = saved.delivery_owner && saved.delivery_owner !== actor.id
          ? saved.delivery_owner
          : (!saved.delivery_owner && saved.deliverable
            ? this.nerves?.resolveTargetBotForTension(saved, { excludeBotId: actor.id })
            : null);
        if (nextOwner && nextOwner !== actor.id) {
          this.nerves?.triggerFieldActivate(nextOwner, saved, {
            sourceKey: `step:${saved.id}:${args.step_key}`,
            fingerprint: `${saved.revision}`,
            triggerType: 'step_contributed',
            bypassGuard: true,
          });
        }
      }
      return saved;
    }
    if (action === 'resolve') return this.field.resolveTension(target.id, args.revision, actor, args.resolution || args.summary || '');
    if (action === 'dismiss') return this.field.dismissTension(target.id, args.revision, actor, args.resolution || args.summary || '');
    reject('invalid_arguments', `Unsupported manage_field action: ${action}`);
  }

  configureAccess(id, input, context) {
    if (context.actor.kind !== 'user') reject('configuration_forbidden', 'Only the host can grant Bot resources', 403);
    if (Object.keys(input).some(key => !['revision', 'model_ids', 'workspace_ids'].includes(key)))
      reject('invalid_access', 'Unsupported Bot resource setting');
    return this.store.transaction(() => {
      if (!this.visibleBot(this.getBot(id), context)) reject('bot_not_found', 'Bot not found', 404);
      const previous = this.store.get('platform-access', id) || { id, revision: 0, model_ids: [], workspace_ids: [] };
      assertRevision(previous.revision ?? 0, input.revision);
      const validate = (ids, exists) => {
        if (!Array.isArray(ids) || ids.length > 1000 || ids.some(value => typeof value !== 'string' || !exists(value))) {
          reject('invalid_access', 'One or more requested resource identities are unavailable');
        }
        return [...new Set(ids)];
      };
      let models;
      const model_ids = input.model_ids === undefined ? previous.model_ids : validate(input.model_ids, value =>
        previous.model_ids?.includes(value) || (models ??= this.models.catalog().connections)
          .some(model => model.id === value));
      const workspace_ids = input.workspace_ids === undefined ? previous.workspace_ids : validate(input.workspace_ids, value =>
        previous.workspace_ids?.includes(value) || this.workspaceRecords().some(item => item.id === value));
      const saved = this.store.save('platform-access', { id, model_ids, workspace_ids, revision: (previous.revision ?? 0) + 1 });
      this.runtime?.wake();
      return saved;
    });
  }

  canUseResources(actor, refs, context = {}) {
    return (refs || []).every(ref => this.canReadReference(ref, { ...context, actor }));
  }

  assertSessionAuthority(session) {
    if (session.authority_revoked ||
        (session.sharing && !this.store.get('rooms', session.space?.id)) ||
        (!session.sharing && session.execution_actor?.kind === 'bot' && !this.store.get(botRecords, session.execution_actor.id)?.enabled)) {
      reject('session_authority_revoked', 'The Session no longer has its assigned execution authority', 403);
    }
    if (session.engine === 'pi' && session.model && !this.canUseModel(session.execution_actor, session.model.connection_id)) {
      reject('session_authority_revoked', 'The Session no longer has its assigned model resource', 403);
    }
    if (session.engine !== 'pi' && !session.workspace?.path) {
      reject('workspace_forbidden', 'This Session has no execution directory', 403);
    }
  }

  assertCanSubmit(context, session) {
    if (!session || session.control.state !== 'active') reject('execution_paused', 'Execution is paused', 409);
    this.assertSessionAuthority(session, { checkWorkspacePath: true });
    this.assertRunAllowed(context, { allowUser: true, allowDraining: context.allowDraining });
  }

  prepareSession(args, context, call, options) {
    if (this.draining) reject('updating', 'New execution Sessions are temporarily paused', 503);
    const { actor } = context;
    const rawEngine = typeof args.engine === 'string' ? args.engine.trim() : '';
    // Enforce Pi boundary: lightweight Pi sessions must never nest work_engines/pi or run sleep loops
    if (context.session?.engine === 'pi') {
      if (rawEngine !== 'exec') {
        reject('pi_nesting_forbidden', 'Lightweight Pi sessions cannot spawn work_engines or nested Pi sessions; return to your main Room conversation to delegate directly.', 403);
      }
      const shellCmd = typeof args.input === 'string' ? args.input : (typeof args.input?.shell === 'string' ? args.input.shell : '');
      if (/\b(?:start-sleep|sleep\s+\d+|timeout\s+\/t|wait-event|ping\s+-[nc]\s+\d+)\b/i.test(shellCmd)) {
        reject('exec_sleep_forbidden', 'Do not run sleep/polling loops inside exec; return immediately or rely on platform timers.', 400);
      }
    }
    let engine;
    let work_engine = null;
    if (rawEngine === 'pi' || rawEngine === 'exec') {
      engine = rawEngine;
    } else {
      const available = this.workEngines();
      const matched = available.find(item => item.id === rawEngine);
      if (!matched) {
        reject('work_engine_unavailable', `Work engine "${rawEngine}" is not enabled. If the user explicitly requested "${rawEngine}", report its unavailable status and wait for authorization instead of silently switching engines.`, 409, {
          available_engines: available.map(item => item.id),
        });
      }
      engine = matched.id;
      work_engine = { id: matched.id, script: matched.script };
    }
    const space = args.space ?? context.session?.space ?? actor;
    const sharing = options.sharing(actor, space);
    const group_work = this.roomWork.scope(args, context, sharing, space);
    const project_room = this.projectRoom(context) ?? (sharing && space.kind === 'room' && this.store.get('rooms', space.id)?.mode === 'group' ? space : null);
    const roomWorkspace = project_room && this.store.get('rooms', project_room.id)?.workspace;
    const projectContext = { ...context, project_room };
    const selected = [...(args.resource_refs || [])];
    if (selected.some(ref => !['workspace', 'workspace_file', 'file', 'event'].includes(ref?.kind))) {
      reject('invalid_resource', 'Session resources must be directories, Workspace Files, Files or Events');
    }
    for (const ref of selected) {
      if (ref.kind === 'workspace_file' && !this.canReadReference(ref, projectContext)) {
        reject('resource_forbidden', 'Attached workspace file is unavailable to this caller', 403);
      }
    }
    const inherited = context.session?.workspace?.path;
    const fallbackWorkspace = this.workspaceRecords()[0]?.id;
    const workspaceSelection = args.workspace ?? (inherited || roomWorkspace || fallbackWorkspace);
    if (engine !== 'pi' && !workspaceSelection) reject('workspace_required', `Specify a working directory for ${engine}`, 409);
    const workspace = workspaceSelection ? this.workspace(workspaceSelection, projectContext) : null;
    if (workspace && !selected.some(ref => sameRef(ref, workspace.ref))) selected.push(workspace.ref);
    const resource_refs = [...new Map(selected.map(ref => [
      ref.kind === 'workspace_file' ? keyOf(ref.kind, ref.workspace_id, ref.path) : keyOf(ref.kind, ref.id),
      ref,
    ])).values()];
    const bot = actor.kind === 'bot' ? this.getBot(actor.id) : null;
    if (engine === 'pi' && !bot) reject('pi_actor_required', 'Open a Pi Session from an authorized Bot conversation', 409);
    const rawRequestedTier = typeof args.tier === 'string' && args.tier.trim()
      ? args.tier.trim().toLowerCase()
      : (args.input && typeof args.input === 'object' && !Array.isArray(args.input) && typeof args.input.tier === 'string' && args.input.tier.trim()
        ? args.input.tier.trim().toLowerCase()
        : '');
    const piTier = rawRequestedTier === 'fast' ? 'fast' : 'standard';
    const model = engine === 'pi' ? (context.session?.model ?? this.models.resolveForBot(bot, 'pi_session', { tier: piTier })) : null;
    if (engine === 'pi' && (!model || !this.canUseModel(actor, model.connection_id))) reject('connection_unconfigured', 'The Pi execution model is unavailable', 409);
    const binding = model ? context.session?.model_binding ?? bindModel({ connectionStore: this.models.path }, model, 'pi_session') : null;
    const origin_room = context.session?.origin_room ??
      (context.conversation?.space?.kind === 'room' ? context.conversation.space : null) ?? project_room ?? group_work?.room ?? null;
    const origin_message_id = this.roomWork.origin(args, context, origin_room, group_work);
    if (group_work && sameRef(group_work.room, origin_room) && origin_message_id)
      group_work.source = { kind: 'event', id: origin_message_id };
    const owner_conversation_id = context.origin?.conversation_id ?? null;
    const work_summary = args.work_summary?.trim() || null;
    const access = args.access === 'read' || args.access === 'write' ? args.access : null;
    const explicitTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : (context.session?.task_id || null);
    const sourceKind = ['user', 'task', 'mandate', 'autonomous'].includes(args.source_kind)
      ? args.source_kind
      : (args.mandate_id ? 'mandate' : 'user');
    const mandateId = typeof args.mandate_id === 'string' && args.mandate_id.trim() ? args.mandate_id.trim() : (context.session?.mandate_id || null);
    const experimentId = typeof args.experiment_id === 'string' && args.experiment_id.trim() ? args.experiment_id.trim() : (context.session?.experiment_id || null);
    const linkedTask = explicitTaskId
      ? this.tasks?.get?.(explicitTaskId)
      : (origin_room?.id
        ? (this.tasks?.findLockedGateForRoom?.(origin_room.id, null)
          || (() => {
            const live = (this.tasks?.rawForRoom?.(origin_room.id) || []).filter(t => ['active', 'waiting'].includes(t.status));
            return live.length === 1 ? live[0] : null;
          })())
        : null);

    // Unified execution boundary check (Section 4.3 & 4.4)
    if ((sourceKind === 'autonomous' || sourceKind === 'mandate') && access !== 'read' && !mandateId) {
      reject('mandate_required', '自主或受托写型执行会话必须绑定有效的常驻授权（mandate_id）', 403);
    }
    if (mandateId) {
      const mAuth = this.cognitionStore?.checkMandateAuthority?.(mandateId, {
        action: 'local_experiment',
        expectedVersion: args.mandate_version ?? null,
        engineId: engine,
        roomId: origin_room?.id || null,
        workspacePath: workspace?.path || null,
        experimentId,
      });
      if (mAuth && !mAuth.allowed) {
        reject(mAuth.code || 'mandate_denied', `委托权限核验未通过：${mAuth.reason}`, 403);
      }
    }
    const lockedGateForOpen = (actor.kind === 'bot' && origin_room?.id && access !== 'read')
      ? this.tasks?.findLockedGateForRoom?.(origin_room.id, explicitTaskId)
      : null;
    if (lockedGateForOpen && !args.release_message_id) {
      reject('gate_locked', `目标「${lockedGateForOpen.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可发起下一阶段写型会话（只读排查请传 access:"read"，如用户已在群内明确放行请附带 release_message_id）。`, 409, { gate_id: lockedGateForOpen.gate?.gate_id });
    }
    const goal_revision = linkedTask?.goal_revision ?? (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : 1);
    const sandbox = args.sandbox
      || ((sourceKind === 'autonomous' || sourceKind === 'mandate' || experimentId) && engine === 'codex' ? 'workspace-write' : null);
    const private_work = Boolean(args.private_work || context.session?.private_work);
    const stop_epoch = origin_room?.id ? this.deliveries.roomStopEpoch(origin_room.id) : 0;
    if (origin_room?.id) this.deliveries.noteRoomActivity(origin_room.id, 'tool_progress');
    const nowIso = new Date().toISOString();
    let unlockedGateTaskId = null;
    const created = this.store.transaction(() => {
      if (lockedGateForOpen && args.release_message_id) {
        const check = this.tasks.consumeAndUnlockGateInTx({
          roomId: origin_room.id,
          task: lockedGateForOpen,
          releaseMessageId: args.release_message_id,
          actor,
        });
        if (!check.approved) {
          reject('gate_locked', `目标「${lockedGateForOpen.title}」的阶段门禁核验未通过（${check.reason}），暂不可发起下一阶段写型会话。`, 409, { gate_id: lockedGateForOpen.gate?.gate_id, reason_code: check.code });
        }
        if (!check.idempotent) unlockedGateTaskId = lockedGateForOpen.id;
      }
      const session = this.store.save(sessionRecords, { id: call.id, engine, space, owner: actor, bot_id: bot?.id ?? null,
        source_space: project_room || context.conversation?.space || null, project_room,
        origin_room, origin_message_id, owner_conversation_id, owner_run_id: context.origin?.run_id ?? null, work_summary,
        stop_epoch,
        goal_revision,
        source_kind: sourceKind,
        ...(mandateId ? { mandate_id: mandateId } : {}),
        ...(args.mandate_version != null ? { mandate_version: Number(args.mandate_version) } : {}),
        ...(experimentId ? { experiment_id: experimentId } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(private_work ? { private_work: true } : {}),
        ...(access ? { access } : {}),
        ...(explicitTaskId ? { task_id: explicitTaskId } : {}),
        pending_input: [],
        created_at: nowIso, updated_at: nowIso,
        ...(roomWorkspace && resource_refs.some(ref => sameRef(ref, roomWorkspace)) ? { room_workspace_id: roomWorkspace.id } : {}),
        execution_actor: actor, submitted_by: actor, model, model_binding: binding,
        instructions: sharing ? '' : context.session?.instructions ?? bot?.instructions ?? '',
        ...(engine === 'pi' ? { built_in_role: sharing ? null : (context.session ? context.session.built_in_role : bot.built_in_role) ?? null } : {}),
        bot_revision: bot?.revision ?? null, sharing, resource_refs, workspace: workspace ? { path: workspace.path, root: workspace.root, write: workspace.write } : null,
        workspace_ref: workspace?.ref ?? null, status: 'opening', native: null, input_revision: 0,
        ...(engine === 'pi' ? {
          open_call_id: call.id,
          requested_tier: rawRequestedTier || null,
          effective_tier: piTier,
          effective_model: model?.id ?? null,
          effective_effort: model?.thinking_level ?? null,
        } : {}),
        ...(work_engine ? { work_engine } : {}),
        ...(group_work ? { group_work } : {}),
        control: activeControl(), origin_execution: context.session ? { kind: 'session', id: context.session.id } :
          context.origin?.conversation_id ? { kind: 'conversation', id: context.origin.conversation_id } : null, latest_call_id: call.id });
      this.calls.bind(call.id, { target: { kind: 'session', id: session.id }, session_id: session.id, execution_actor: actor, stop_epoch, goal_revision });
      return session;
    });
    if (unlockedGateTaskId && origin_room?.id) {
      try { this.room?.closeTaskPrompts?.(origin_room.id, unlockedGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
      this.emit('room', { id: origin_room.id });
      this.emit('execution', { room_id: origin_room.id, task_id: unlockedGateTaskId });
    }
    const boundTaskId = this.tasks.bindSession(created, explicitTaskId);
    if (boundTaskId) {
      const boundTask = this.tasks.get(boundTaskId);
      const syncedGoalRevision = boundTask?.goal_revision || created.goal_revision || 1;
      if (boundTaskId !== created.task_id || syncedGoalRevision !== created.goal_revision) {
        this.calls.bind(call.id, { goal_revision: syncedGoalRevision });
        return this.store.save(sessionRecords, { id: created.id, task_id: boundTaskId, goal_revision: syncedGoalRevision });
      }
    }
    return created;
  }

  activeSessions(exclude) {
    return this.store.db.prepare(`SELECT count(*) AS n FROM records INDEXED BY platform_active_sessions WHERE ${activeSessionWhere} AND id IS NOT ?`).get(exclude ?? null).n;
  }

  activeSessionRecords() {
    return this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_active_sessions WHERE ${activeSessionWhere} ORDER BY created_at,rowid`).all().map(row => JSON.parse(row.data));
  }

  isActiveSession(session) {
    return !inactiveSessions.has(session.status) && (session.status !== 'unknown' || session.safe_to_disconnect !== true);
  }

  context(context) {
    const actor = identity(context.actor);
    const origin = context.origin;
    if (actor.kind === 'bot' && origin?.conversation_kind === 'fast_read') {
      if (!origin.run_id || !Array.isArray(origin.event_ids) || !['room', 'bot'].includes(origin.space?.kind) || typeof origin.space.id !== 'string' || !origin.space.id) {
        reject('runtime_origin_required', 'A Bot fast-read invocation must have a host-provided room or bot space and source', 403);
      }
      const conversation = { id: origin.conversation_id || keyOf('fast_read', actor.id, origin.space.id), kind: 'fast_read', bot_id: actor.id, space: origin.space };
      const control = (target, version) => ({ target,
        control_version: context.controls?.find(value => sameRef(value.target, target))?.control_version ?? version });
      const controls = [control(actor, this.getBot(actor.id).control.control_version)];
      return { ...context, actor, origin, conversation, session: null, controls, resource_refs: [] };
    }
    if (actor.kind === 'bot' && (!origin?.conversation_id || !origin.run_id || !Array.isArray(origin.event_ids))) {
      reject('runtime_origin_required', 'A Bot invocation must have a host-provided run and source', 403);
    }
    const conversation = origin?.conversation_id ? this.store.get(conversationRecords, origin.conversation_id) : null;
    const sessionId = conversation?.session_id ?? origin?.session_id;
    const session = sessionId ? this.store.get(sessionRecords, sessionId) : null;
    if (actor.kind === 'bot' && (!conversation || conversation.bot_id !== actor.id ||
      origin.session_id && origin.session_id !== conversation.session_id || sessionId && !sameIdentity(session?.execution_actor, actor))) {
      reject('runtime_origin_conflict', 'The invocation does not belong to this Bot run', 403);
    }
    const control = (target, version) => ({ target,
      control_version: context.controls?.find(value => sameRef(value.target, target))?.control_version ?? version });
    const controls = actor.kind === 'bot' ? [control(actor, this.getBot(actor.id).control.control_version)] : [];
    if (conversation) controls.push(control({ kind: 'conversation', id: conversation.id }, origin.control_version));
    if (session) controls.push(control({ kind: 'session', id: session.id }, session.control.control_version));
    return { ...context, actor, origin, conversation, session, controls, resource_refs: [...(session?.resource_refs || []), ...(session ? context.input_refs || [] : [])] };
  }

  assertRunAllowed(input, options = {}) {
    const context = input.conversation !== undefined ? input : this.context(input);
    if (context.signal?.aborted) reject('cancelled', 'This run was interrupted', 409);
    if (this.draining && !options.allowDraining && !context.allowDraining) reject('updating', 'New autonomous work is paused for the update window', 503);
    if (context.actor.kind === 'user') return context;
    const bot = this.getBot(context.actor.id);
    if (!bot.enabled) reject('bot_paused', 'Bot is paused', 409);
    assertRevision(bot.control.control_version, context.controls.find(item => item.target.kind === 'bot')?.control_version, 'control_version');
    if (context.conversation?.kind === 'fast_read') {
      if (!this.canReadSpace(context.actor, context.conversation.space, context)) reject('room_forbidden', 'Room is not available for fast-read intake', 403);
      return context;
    }
    const target = { kind: 'conversation', id: context.conversation.id };
    const current = this.executions.require(target, context, 'input');
    this.executions.active(current, context.origin.control_version);
    if (context.session) {
      const live = this.executions.record({ kind: 'session', id: context.session.id });
      const version = context.controls.find(item => item.target.kind === 'session')?.control_version;
      this.executions.active(live, version);
      this.assertSessionAuthority(live);
      if (context.submitted_by && !sameIdentity(context.actor, context.submitted_by)) {
        const submitter = { actor: identity(context.submitted_by), project_room: live.project_room };
        if (!this.executions.permission({ kind: 'session', id: live.id }, live, submitter, 'input') ||
            !this.canUseResources(submitter.actor, live.resource_refs, submitter)) {
          reject('execution_resources_forbidden', 'Original submitter no longer has execution resources', 403);
        }
      }
    }
    return context;
  }

  executionView(input) {
    const context = this.assertRunAllowed(input);
    const rooms = this.store.list('rooms').filter(room => room.members.includes(context.actor.id))
      .map(room => room.id).sort();
    const access = this.accessFor(context.actor);
    const permitted = context.session?.resource_refs?.map(ref => [ref.kind, ref.id, this.canReadReference(ref, context)]) ?? [];
    const waits = this.calls.returnWaits(context.origin, context.actor);
    const revoked_return_waits = waits.filter(wait => !this.canReadReturnWait(wait, wait.target)).map(wait => wait.id).sort();
    return {
      actor: context.actor,
      resources: context.session?.resource_refs ?? [],
      session: context.session,
      conversation: context.conversation,
      view_revision: keyOf(rooms, context.session?.id, context.session?.control.control_version, access?.revision, permitted),
      unfinished_calls: this.calls.unfinishedFor(context.conversation.id, context.actor),
      pending_return_waits: waits.filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)),
      revoked_return_waits,
      canReadEvent: event => this.canReadEvent(event, context),
    };
  }

  async installDrain(state) {
    this.draining = ['prepared', 'draining'].includes(state?.phase);
    this.runtime.setDraining(this.draining);
    if (!this.draining) return { active: [], ready: true };
    const native = await this.exec.drainStatus();
    const active = native.active.filter(item => item.safe_to_disconnect !== true)
      .map(item => ({ kind: item.kind, id: item.id, status: item.status }));
    const jobs = await this.runtime.drainStatus();
    active.push(...jobs.active);
    for (const item of this.resources.recordCurrentUsage().pending) {
      if (item.resource === 'models') active.push({ kind: item.resource, id: item.id, status: 'running' });
    }
    if (this.deliveries.flushing) active.push({ kind: 'delivery', id: 'outbox', status: 'writing' });
    return { active, ready: active.length === 0 };
  }

  resourceSource(context, session) {
    return { submitted_by: context.submitted_by || context.actor, execution_actor: session?.execution_actor || context.actor,
      origin_bot: context.actor.kind === 'bot' ? context.actor.id : null, origin: context.origin,
      space: session?.space ?? context.conversation?.space ?? context.actor };
  }

  acquireModel(input, options = {}) {
    const context = this.assertRunAllowed(input);
    return this.resources.acquire('models', this.resourceSource(context, context.session), options);
  }

  async invoke(name, args, input) {
    return toolExecution.invoke(this, name, args, input);
  }

  stripHandlePrefix(value) {
    return toolArguments.stripHandlePrefix(value);
  }

  resolveHandle(value, kind, context, options = {}) {
    return toolArguments.resolveHandle(this, value, kind, context, options);
  }

  resolveExecutionTarget(rawTarget, actionKind, context, currentRoomId) {
    return toolArguments.resolveExecutionTarget(this, rawTarget, actionKind, context, currentRoomId);
  }

  normalizeToolArgs(name, rawArgs, context) {
    return toolArguments.normalizeToolArgs(this, name, rawArgs, context);
  }

  async executeTool(name, rawArgs, input) {
    return toolExecution.executeTool(this, name, rawArgs, input);
  }

  write(name, args, context, call, workspaceFile) {
    return toolExecution.write(this, name, args, context, call, workspaceFile);
  }

  sessionReceiptPreview(session, context) {
    return resourceQueries.sessionReceiptPreview(this, session, context);
  }

  searchableTexts(kind, item, context) {
    return resourceQueries.searchableTexts(this, kind, item, context);
  }

  async find(args, context) {
    return resourceQueries.find(this, args, context);
  }

  workspaceEntries(args, context) {
    return projectWorkspaces.workspaceEntries(this, args, context);
  }

  async streamWorkspaceFile(workspaceId, path, context, options = {}) {
    return projectWorkspaces.streamWorkspaceFile(this, workspaceId, path, context, options);
  }

  async read(args, context) {
    return resourceQueries.read(this, args, context);
  }

  async stopBotExternalSessions(botId, actor = user) {
    return executionLifecycle.stopBotExternalSessions(this, botId, actor);
  }

  stripRemovedFromSharedSessions(roomId, removedIds) {
    return executionLifecycle.stripRemovedFromSharedSessions(this, roomId, removedIds);
  }

  async archiveBot(id, revision, actor = user) {
    return executionLifecycle.archiveBot(this, id, revision, actor);
  }

  async restoreBot(id, revision, actor = user) {
    return executionLifecycle.restoreBot(this, id, revision, actor);
  }

  async deleteBot(id, revision, actor = user) {
    return executionLifecycle.deleteBot(this, id, revision, actor);
  }

  async archiveRoom(roomId, revision, actor = user) {
    return executionLifecycle.archiveRoom(this, roomId, revision, actor);
  }

  async restoreRoom(roomId, revision, actor = user) {
    return executionLifecycle.restoreRoom(this, roomId, revision, actor);
  }

  async stopRoom(roomId, actor = user, options = {}) {
    return executionLifecycle.stopRoom(this, roomId, actor, options);
  }

  retryExecution(request, actor = user) {
    return executionLifecycle.retryExecution(this, request, actor);
  }

  async settleBot(id, control) {
    return executionLifecycle.settleBot(this, id, control);
  }

  sessionDependsOn(session, ref) {
    return executionLifecycle.sessionDependsOn(this, session, ref);
  }

  async revokeSessions(affected) {
    return executionLifecycle.revokeSessions(this, affected);
  }

  async stopRevoked(session, call) {
    return executionLifecycle.stopRevoked(this, session, call);
  }

  deliverSessionAlert(sessionId, alert) {
    if (!sessionId || !alert) return null;
    const session = this.executions.record({ kind: 'session', id: sessionId });
    if (!session || session.authority_revoked) return null;
    const linkedTask = this.tasks?.findBySession?.(sessionId);
    if (linkedTask && !['completed', 'stopped'].includes(linkedTask.status)) {
      return this.tasks.deliverTaskAlert(linkedTask.id, alert, { sessionId });
    }
    const ownerBotId = session.owner?.kind === 'bot'
      ? session.owner.id
      : (session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null);
    const ownerBot = ownerBotId ? this.store.get(botRecords, ownerBotId) : null;
    if (!ownerBot || ownerBot.enabled === false || ownerBot.archivedAt) return null;
    const summary = String(alert.summary || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    if (!summary) return null;
    const originRoomId = session.origin_room?.id || null;
    const originRoom = originRoomId ? this.store.get('rooms', originRoomId) : null;
    const canRouteToRoom = Boolean(originRoom && !originRoom.archivedAt && originRoom.members?.includes(ownerBot.id));
    const space = canRouteToRoom ? { kind: 'room', id: originRoom.id } : { kind: 'bot', id: ownerBot.id };
    const nowIso = new Date().toISOString();
    const alertId = randomUUID().slice(0, 8);
    const shortSid = String(sessionId).slice(0, 8);
    const severity = alert.severity === 'critical' ? 'critical' : 'warn';
    const kind = String(alert.kind || 'stall').trim().slice(0, 32) || 'stall';
    const suggestedAction = String(alert.suggested_action || 'upgrade_engine').trim().slice(0, 32) || 'upgrade_engine';
    const recentSteps = Array.isArray(alert.recent_steps)
      ? alert.recent_steps.slice(-4).map(item => String(item || '').slice(0, 140)).filter(Boolean)
      : [];
    const alertRecord = {
      id: alertId,
      severity,
      kind,
      summary,
      suggested_action: suggestedAction,
      ...(Number.isSafeInteger(alert.step_count) ? { step_count: alert.step_count } : {}),
      ...(recentSteps.length ? { recent_steps: recentSteps } : {}),
      target_session_id: sessionId,
      at: nowIso,
    };
    const titleHint = session.work_summary ? `（${session.work_summary}）` : '';
    const event = this.store.save('platform-events', {
      id: keyOf('session.alert', sessionId, alertId),
      kind: 'event',
      type: 'session.alert',
      author: { kind: 'platform', id: 'platform' },
      bot_id: ownerBot.id,
      space,
      ...(canRouteToRoom ? { roomId: originRoom.id } : {}),
      time: nowIso,
      session_id: sessionId,
      target_session_id: sessionId,
      engine: session.engine || 'pi',
      ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      alert: alertRecord,
      guidance: `平台哨兵在监控轻量 Pi 会话 session:${shortSid}${titleHint} 时发现异常（${kind} / ${severity}）：${summary}。此预警仅私下投递给你（群聊不可见）。请立即复核进展并自行裁决：1) 属正常试错可静默忽略；2) 方向小偏用 send_input(target:"${shortSid}", kind:"steer") 给 Pi 纠偏；3) 确凿陷入死胡同、调用风暴或超出轻量 Pi 能力圈，立即 stop_session(target:"${shortSid}") 停掉 Pi，把已探明线索整包交给工作台中对口的可用工具继续推进，群内保持静默待办妥后一次交付。`,
    });
    this.deliveries.enqueue(
      ownerBot.id,
      event,
      [{ id: keyOf('session_sentinel', sessionId), revision: 1, kind: 'session_alert' }],
      [],
    );
    this.emit('execution', { session_id: sessionId, ...(canRouteToRoom ? { room_id: originRoom.id } : {}) });
    return alertRecord;
  }

  deliverResultToHost({ reason, session, callId, status, receipt }) {
    const terminalFallbackStates = new Set(['completed', 'failed', 'stopped', 'cancelled', 'not_submitted']);
    if (!session || !terminalFallbackStates.has(status)) return null;
    const latest = this.store.get(sessionRecords, session.id) || session;
    if (latest.host_fallback_delivered_at) return null;
    try {
      const originRoomId = latest.origin_room?.id || null;
      const originRoom = originRoomId ? this.store.get('rooms', originRoomId) : null;
      const ownerBot = latest.owner?.id ? this.store.get(botRecords, latest.owner.id) : null;
      const eggbot = this.listBots().find(bot => bot.built_in_role?.id === 'eggbot' && !bot.archivedAt);
      const senderBot = (ownerBot && !ownerBot.archivedAt) ? ownerBot : (eggbot || this.listBots().find(bot => !bot.archivedAt));
      if (!senderBot) return null;

      let direct = this.store.list('rooms').find(r =>
        r.mode === 'direct' && r.members.length === 2 && r.members.includes('user') && r.members.includes(senderBot.id));
      if (!direct) {
        direct = this.room.createRoom({ mode: 'direct', members: ['user', senderBot.id], title: senderBot.name }, 'user');
      }
      const reasonText = reason === 'origin_room_deleted' ? '原群已删除'
        : reason === 'owner_bot_paused' ? '原执行成员已暂停'
        : reason === 'owner_run_suspended' ? '原群主对话挂起未恢复'
        : '原群当前不可达';
      const summary = status === 'stopped'
        ? (latest.authority_revoked ? `因${reasonText}触发权限中止，任务已停止` : '任务已中止')
        : status === 'failed'
          ? (latest.last_error?.message || '任务执行失败，详见关联调用与事件记录')
          : '任务已结束，详见关联调用与事件记录';
      const lines = [
        `【原群成果转交】${reasonText}，已将后台任务终态结果同步至本私聊：`,
        `- 任务摘要：${latest.work_summary || latest.id}`,
        `- 执行状态：${status}`,
        `- 结果摘要：${summary}`,
        ...(originRoomId ? [`- 来源群：${originRoom?.name || originRoomId}（原消息：${latest.origin_message_id || '无'}）`] : []),
        `- 调用 / 会话：session ${latest.id} / call ${callId}`,
      ];
      const refs = [
        { kind: 'session', id: latest.id },
        ...(callId ? [{ kind: 'call', id: callId }] : []),
        ...(receipt?.kind && receipt?.id ? [receipt] : []),
      ].filter(ref => this.canReadReference(ref, { actor: user }));
      const sent = this.room.send(direct.id, { text: lines.join('\n'), references: refs }, senderBot.id, { callId: keyOf('host_fallback', latest.id, callId) });
      this.store.save(sessionRecords, {
        id: latest.id,
        host_fallback_delivered_at: new Date().toISOString(),
        host_fallback_reason: reason,
        host_fallback_room_id: direct.id,
        host_fallback_message_id: sent?.message?.id || null,
      });
      this.emit('execution');
      return sent;
    } catch {
      return null;
    }
  }

  naturalFallbackBot(room) {
    const members = (room?.members || []).filter(id => id !== 'user');
    const available = members
      .map(id => this.store.get(botRecords, id))
      .filter(bot => bot && bot.enabled && !bot.archivedAt && !bot.connection_initializer &&
        this.canUseModel({ kind: 'bot', id: bot.id }, this.botModelConnectionId(bot)));
    if (!available.length) return null;
    return (room?.lead_bot_id && available.find(bot => bot.id === room.lead_bot_id))
      || available.find(bot => bot.built_in_role?.id === groupLeadRole)
      || available.find(bot => bot.built_in_role?.id === 'eggbot')
      || available[0];
  }

  roomMessageStatus(roomId, message) {
    if (!message || message.senderId !== 'user') return null;
    const room = this.store.get('rooms', roomId);
    if (!room) return null;
    const deliveries = this.deliveries.deliveriesFor(message.id);
    const replies = this.room.repliesTo(roomId, message.id).filter(item => item.senderId !== 'user');
    const relatedSessions = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions'
      AND json_extract(data,'$.origin_message_id')=? AND json_extract(data,'$.origin_room.id')=? ORDER BY created_at,rowid`)
      .all(message.id, roomId).map(row => JSON.parse(row.data));
    const hasActiveSession = relatedSessions.some(session => !session.authority_revoked && this.isActiveSession(session));
    const hostFallback = relatedSessions.find(session => session.host_fallback_delivered_at) || null;
    const runtimeActivity = this.runtime?.messageActivity?.(roomId, message.id) || { inFlight: false, suspended: false };
    const deliveryInFlight = deliveries.some(item => ['pending', 'unknown', 'received'].includes(item.status));
    const inFlight = deliveryInFlight || runtimeActivity.inFlight || hasActiveSession;
    const fallbackRecord = this.store.get('unanswered-fallbacks', message.id);

    let state = 'in_flight';
    let unavailableReason = null;
    if (replies.length && !hasActiveSession) {
      state = 'answered';
    } else if (inFlight) {
      state = 'in_flight';
    } else if (replies.length) {
      state = 'answered';
    } else {
      state = 'unanswered';
      if (message.mentions?.length) {
        const mentionedBots = message.mentions.filter(id => id !== 'user').map(id => this.store.get(botRecords, id));
        const paused = mentionedBots.find(bot => !bot || !bot.enabled || bot.archivedAt);
        if (paused) unavailableReason = `被点名成员 ${paused.name || 'Bot'} 当前已暂停或不可用`;
        else if (runtimeActivity.suspended) unavailableReason = '被点名成员暂时无法回复';
      } else if (!this.naturalFallbackBot(room)) {
        unavailableReason = '当前群内无可用成员（均已暂停或缺少可用模型绑定）';
      } else if (fallbackRecord) {
        unavailableReason = runtimeActivity.suspended ? '兜底成员暂时无法回复，可另行点名' : '已由统筹成员检视但未公开发言，可点击点名指定成员';
      }
    }

    return {
      message_id: message.id,
      state,
      in_flight: inFlight,
      reply_count: replies.length,
      active_sessions: relatedSessions.filter(s => !s.authority_revoked && this.isActiveSession(s)).length,
      fallback_attempted: Boolean(fallbackRecord),
      fallback_bot_id: fallbackRecord?.bot_id || null,
      ...(unavailableReason ? { unavailable_reason: unavailableReason } : {}),
      ...(hostFallback ? {
        host_fallback_delivered: true,
        host_fallback_room_id: hostFallback.host_fallback_room_id,
        host_fallback_message_id: hostFallback.host_fallback_message_id,
      } : {}),
    };
  }

  checkUnansweredFallbacks() {
    if (this.draining || !this.runtime) return;
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const room of this.store.list('rooms')) {
      if (room.mode !== 'group' || room.archivedAt) continue;
      const recent = this.room.latestMessage.get(room.id);
      if (!recent) continue;
      const latest = JSON.parse(recent.data);
      const createdMs = Date.parse(latest.createdAt || 0);
      if (latest.senderId !== 'user' || createdMs < cutoff || latest.mentions?.length) continue;
      if (this.store.get('unanswered-fallbacks', latest.id)) continue;
      const msg = this.room.projectMessage(recent);
      const status = this.roomMessageStatus(room.id, msg);
      if (!status || status.state !== 'unanswered') continue;
      const fallbackBot = this.naturalFallbackBot(room);
      if (!fallbackBot) continue;
      this.store.save('unanswered-fallbacks', {
        id: latest.id,
        room_id: room.id,
        bot_id: fallbackBot.id,
        created_at: new Date().toISOString(),
      });
      const event = {
        ...this.room.messageEventFor(msg),
        fallback_reason: 'unanswered_by_team',
        fallback_guidance: 'All specialist members stayed quiet for this user message (possible duty gap). Respond directly to the user so the group is not left unanswered, and if the team lacks an appropriate duty/specialist, propose or create/invite one.',
      };
      this.deliveries.enqueue(fallbackBot.id, event, [{ id: keyOf('unanswered_fallback', latest.id), revision: 1, kind: 'unanswered_fallback' }], []);
      this.emit('room');
    }
  }

  async tick({ observations = true, deliveries = true } = {}) {
    this.selfUpdate?.onTick();
    if (!this.draining && observations) {
      this.deliveries.tickTime();
      this.checkUnansweredFallbacks();
      this.tasks.tick();
      this.nerves?.tick();
      this.attentionScheduler?.tick();
    }
    if (deliveries) await this.deliveries.flush(this.runtime);
  }

  recoverCalls() {
    this.store.transaction(() => {
      for (const row of this.store.db.prepare(`SELECT data FROM records INDEXED BY platform_unfinished_calls WHERE kind='platform-calls'
        AND json_extract(data,'$.status') IN ('prepared','submitted','unknown') AND (json_extract(data,'$.status')='prepared'
          OR (json_extract(data,'$.status')='submitted' AND json_extract(data,'$.tool')='stop_session')) ORDER BY created_at,rowid`).all()) {
        const call = JSON.parse(row.data);
        if (call.tool === 'stop_session' && call.status === 'submitted') {
          if (call.result?.targets) this.calls.finish(call.id, 'completed', call.result);
          continue;
        }
        if (call.status !== 'prepared' || call.tool === 'upload_attachment') continue;
        const bot = call.tool === 'create_bot' && this.store.get(botRecords, `bot-${call.id}`);
        if (bot) {
          this.calls.bind(call.id, { target: { kind: 'bot', id: bot.id } });
          this.calls.finish(call.id, 'completed', this.manager.view(bot, call.submitted_by));
        } else this.calls.finish(call.id, 'not_submitted', { status: 'not_submitted' });
      }
      const recoveringSessions = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions'
        AND (json_extract(data,'$.status')='opening' OR json_extract(data,'$.control.stop_status')='pending') ORDER BY created_at,rowid`).all();
      for (const row of recoveringSessions) {
        const session = JSON.parse(row.data);
        const call = this.store.get('platform-calls', session.latest_call_id);
        if (session.status === 'opening' && call?.status === 'not_submitted') this.store.save(sessionRecords, { id: session.id, status: 'not_submitted' });
        if (session.control?.stop_status === 'pending') {
          const { affected_targets: _ignored, ...restControl } = session.control;
          this.store.save(sessionRecords, { id: session.id, control: { ...restControl, state: 'active', stop_status: 'stopped' } });
        }
      }
      const recoveringConvs = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-conversations'
        AND (json_extract(data,'$.control.stop_status')='pending' OR json_extract(data,'$.control.state')='paused') ORDER BY created_at,rowid`).all();
      for (const row of recoveringConvs) {
        const conv = JSON.parse(row.data);
        const { affected_targets: _ignored, ...restControl } = conv.control;
        this.store.save(conversationRecords, { id: conv.id, control: { ...restControl, state: 'active', stop_status: 'stopped' } });
      }
      for (const bot of this.store.list(botRecords)) {
        if (bot.built_in_role?.id && !roleIds.includes(bot.built_in_role.id)) {
          this.store.save(botRecords, { id: bot.id, built_in_role: null });
        }
      }
    });
    for (const bot of this.manager.list()) {
      if (bot.control.state === 'paused' && bot.control.stop_status === 'pending') this.manager.settleStop(bot.id, bot.control.stop_id, 'stopped');
    }
    this.exec?.recoverInterrupted?.();
    this.deliveries.purgePausedDeliveries();
  }
}
