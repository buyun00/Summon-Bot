import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { botMaintenanceRoomId, eggbotRole, groupLeadRole, roleNames } from '../../../capabilities/bot-management/roles.mjs';
import { listMemberWatches } from '../../../capabilities/bot-management/service.mjs';
import { roomHasInspectableAttachedWorkspace } from '../../../capabilities/models/service.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { wakeupRecords } from '../../../capabilities/platform/delivery.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { auxiliaryOutputBudget, bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { classifyFallbackRoute, extractJsonObject, fallbackDecisions, parseFastReadResponse } from './fast-read-decision.mjs';
import { contextTokens, textMessage } from '../context/projection.mjs';
import { now, recordKey, runtimeFailure, runtimeRecords as R, botRef } from '../storage/runtime-records.mjs';
import { buildFastReadRequest, FAST_READ_MAX_TRACK_TOKENS, resolveFastReadAuthAndWorkspace } from './fast-read-request.mjs';

const MAX_BATCH_SIZE = 16;
const FAST_READ_TIMEOUT_MS = 40_000;
const FAST_READ_RETRY_DELAY_MS = 1_500;
const FAST_READ_MAX_RETRIES = 1;
const PEER_WATCH_TIMEOUT_MS = 45_000;
const NON_RETRYABLE_CODES = new Set([
  'access_revoked', 'room_forbidden', 'bot_paused', 'updating', 'runtime_closed', 'cancelled',
  'connection_forbidden', 'model_grant_required', 'model_binding_changed', 'context_limit',
  'auth_failed', 'quota_exhausted',
]);

function shortKeyPart(value, max = 16) {
  const cleaned = String(value || '').trim().replace(/^bot-/, '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleaned) return 'x';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 5)}${cleaned.slice(-5)}`;
}

function fastReadSessionKey(prefix, botId, roomId) {
  return `${prefix}:${shortKeyPart(botId, 16)}:${shortKeyPart(roomId, 16)}`;
}

function normalizeWorkspacePath(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isRetryableFastReadFailure({ answer = null, error = null, signal = null } = {}) {
  if (signal?.aborted) return false;
  if (error) {
    if (NON_RETRYABLE_CODES.has(error.code)) return false;
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return false;
    if (error.code === 'MODEL_DEADLINE' || error.status === 408 || error.status === 429 || error.status >= 500) return true;
    return /timed?\s*out|timeout|econnreset|econnrefused|etimedout|fetch failed|socket|502|503|504|429/i.test(String(error.message || ''));
  }
  if (answer) {
    if (answer.stopReason === 'stop') return false;
    if (answer.providerFault?.code) return false;
    if (answer.transportFailure?.retryable) return true;
    const msg = String(answer.errorMessage || '');
    if (/400|401|403|404|422|bad.?request|invalid.?request|invalid.?api.?key|unauthorized|forbidden|context.?length|model.?not.?found|quota/i.test(msg)) return false;
    return true;
  }
  return false;
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolveWait, rejectAbort) => {
    if (signal?.aborted) {
      rejectAbort(signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      rejectAbort(signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolveWait();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function permissionFallback(stage, connectionId) {
  const preflight = stage === 'preflight';
  return { stage, code: preflight ? 'model_grant_required' : 'connection_forbidden',
    connection_id: connectionId, route: 'main', ...(preflight ? {} : { status: 403 }),
    message: preflight ? `快读预检发现此 Bot 缺少模型连接 ${connectionId} 的授权。消息已转交群主对话。` :
      `发送快读请求前，模型连接 ${connectionId} 的权限检查未通过（平台 403）。消息已转交群主对话。` };
}

const TRIVIAL_ACK_RE = /^(?:好(?:的|吧|呀|啊|滴)?|行(?:的|吧)?|收到|明白|了解|知道了|ok|okay|yes|yep|no|nope|嗯+|哦+|谢谢|多谢|辛苦了?|可以|没问题|继续|改吧|发吧|开工|执行|动手|开始吧?)[!！。.~～?？]*$/i;
const DEEP_CUE_RE = /(?:方案|架构|设计|重构|权衡|对比|比较|取舍|怎么(?:设计|做|搞|实现|兼顾|解决|选|规划|拆)|如何(?:设计|实现|兼顾|选型|重构)|思路|讨论|聊一?聊|想法|建议|优缺点|利弊|策略|机制|原理|评估|评审|根因|为什么会)/i;

function looksWorthDeepEval(batch, directMainIds, msgById, activeSelfDeep) {
  if (activeSelfDeep) return true;
  for (const route of batch) {
    if (!directMainIds.has(route.event_id)) continue;
    const ev = route.event;
    const stored = msgById.get(route.event_id);
    const authorKind = ev?.author?.kind || (stored?.senderId === 'user' ? 'user' : 'other');
    if (authorKind !== 'user') continue;
    const text = String(ev?.text ?? stored?.content ?? '').trim();
    if (!text) continue;
    if (TRIVIAL_ACK_RE.test(text)) continue;
    if (DEEP_CUE_RE.test(text) || text.length >= 18) return true;
  }
  return false;
}

function batchHasImages(batch, msgById, room) {
  if (Array.isArray(room?.pins) && room.pins.some(p => p?.kind === 'file' || p?.kind === 'workspace_file')) return true;
  for (const route of batch) {
    const atts = route.event?.attachments || msgById?.get?.(route.event_id)?.attachments || [];
    if (Array.isArray(atts) && atts.some(a => String(a?.mimeType || a?.mime_type || '').startsWith('image/'))) return true;
  }
  return false;
}

function buildTaskOwnershipMaps(roomTasks) {
  const list = Array.isArray(roomTasks) ? roomTasks : [];
  const taskOwnerById = new Map(list.map(t => [t.id, t.owner_bot_id]));
  const taskStepOwnersById = new Map(list.map(t => [
    t.id,
    new Set((t.steps || []).filter(s => !['done', 'completed', 'skipped'].includes(s.status) && s.owner).map(s => s.owner)),
  ]));
  return { taskOwnerById, taskStepOwnersById };
}

function classifyBatchTargets(batch, botId, msgById, roomTasks, { isGroupLead = false, hasSpecialistMember = false } = {}) {
  const directMainIds = new Set();
  const directQuietIds = new Set();
  const needsEvalRoutes = [];
  let directFromUser = false;
  let directFromKickoff = false;
  let allDirectedToOthers = true;
  let allExplicitlyMentionedOthersUnrelated = batch.length > 0;
  const { taskOwnerById, taskStepOwnersById } = buildTaskOwnershipMaps(roomTasks);
  for (const route of batch) {
    const ev = route.event;
    const stored = msgById.get(route.event_id);
    const authorKind = ev?.author?.kind || (stored?.senderId === 'user' ? 'user' : stored?.senderId === 'system' ? 'platform' : 'bot');
    const mentions = ev?.mentions || stored?.mentions || [];
    const replyToId = typeof ev?.reply_to === 'string' ? ev.reply_to : (ev?.reply_to?.id || stored?.replyTo || null);
    const repliedAuthor = replyToId ? msgById.get(replyToId)?.senderId : null;
    const promptTargetId = ev?.prompt_response?.prompt_message_id || stored?.promptResponse?.prompt_message_id || null;
    const promptAuthor = promptTargetId ? msgById.get(promptTargetId)?.senderId : null;
    const taskId = ev?.task_id || stored?.taskId || null;
    const taskOwner = taskId ? taskOwnerById.get(taskId) : null;
    const stepOwners = taskId ? taskStepOwnersById.get(taskId) : null;
    const isStepOwner = Boolean(stepOwners?.has(botId));
    const isSelfTask = Boolean((taskOwner && taskOwner === botId) || isStepOwner);
    const isPureDetailsBot = authorKind === 'bot'
      && !(ev?.text || stored?.content || '').trim()
      && Boolean((ev?.details || stored?.details || '').trim());
    const isUnmentionedInternalHandoff = isPureDetailsBot && mentions.length === 0;
    const isKickoff = Boolean(ev?.room_kickoff || stored?.roomKickoff);

    const mentionedSelf = mentions.includes(botId);
    const repliedSelf = repliedAuthor === botId || promptAuthor === botId;
    const isLeadMultiMentionHandoff = Boolean(
      isGroupLead && isPureDetailsBot && mentionedSelf && mentions.length >= 2 && !repliedSelf,
    );
    const isUnclaimedLeadKickoff = Boolean(isGroupLead && !hasSpecialistMember && isKickoff && mentions.length === 0);
    const anchoredToSelf = Boolean(isSelfTask && authorKind === 'user');
    const anchoredToOther = Boolean(taskOwner && taskOwner !== botId && !isStepOwner && !mentionedSelf && !repliedSelf && !isUnmentionedInternalHandoff);
    const explicitMentionOthers = mentions.length > 0 && !mentionedSelf && !repliedSelf;

    if ((mentionedSelf && !isLeadMultiMentionHandoff) || repliedSelf || anchoredToSelf || isUnclaimedLeadKickoff) {
      directMainIds.add(route.event_id);
      if (authorKind === 'user') directFromUser = true;
      if (isKickoff) directFromKickoff = true;
    } else if (explicitMentionOthers || anchoredToOther) {
      directQuietIds.add(route.event_id);
    } else {
      needsEvalRoutes.push(route);
    }
    const directedElsewhere = !anchoredToSelf && !isUnclaimedLeadKickoff && (explicitMentionOthers || anchoredToOther);
    if (!directedElsewhere) {
      allDirectedToOthers = false;
    }
    if (!explicitMentionOthers || isSelfTask || isUnclaimedLeadKickoff) {
      allExplicitlyMentionedOthersUnrelated = false;
    }
  }
  return {
    directMainIds,
    directQuietIds,
    needsEvalRoutes,
    directFromUser,
    directFromKickoff,
    allDirectedToOthers,
    allExplicitlyMentionedOthersUnrelated,
  };
}

export class FastReadRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map();
    this.watching = new Map();
    this.cacheChains = new Map();
    this.tracks = new Map();
  }

  clearTracks({ botId = null, roomId = null } = {}) {
    if (!botId && !roomId) {
      this.tracks.clear();
      return;
    }
    for (const [k, track] of this.tracks.entries()) {
      if ((botId && track.botId !== botId) || (roomId && track.roomId !== roomId)) continue;
      this.tracks.delete(k);
    }
  }

  watchPeerActivity(roomId, activity) {
    if (!roomId || !activity || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    if (activity.access === 'read') return;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group') return;
    const peerSession = activity.target?.kind === 'session'
      ? this.platform.executions.record(activity.target)
      : null;
    if (peerSession?.access === 'read') return;
    const rawPeerWs = peerSession?.workspace?.path
      || (activity.workspace
        ? (this.platform.workspaceRecords?.().find(w => w.id === activity.workspace)?.path || activity.workspace)
        : '');
    const peerWs = rawPeerWs ? normalizeWorkspacePath(rawPeerWs) : '';
    const peerTaskId = peerSession?.task_id || null;
    for (const memberId of (room.members || [])) {
      if (memberId === 'user' || memberId === activity.actor_id) continue;
      const mainJob = this.runtime.activeRoomMainJob?.(memberId, roomId);
      if (!mainJob) continue;
      const watchKey = recordKey('watch', memberId, roomId);
      if (this.watching.has(watchKey)) continue;
      const bot = this.platform.store.get('platform-bots', memberId);
      if (!bot || bot.enabled === false || bot.built_in_role?.id === eggbotRole) continue;
      if (peerWs) {
        const selfSessions = this.platform.executions.activeRoomSessions(memberId, roomId) || [];
        const selfWriteWorkspaces = selfSessions
          .filter(s => s.access !== 'read')
          .map(s => normalizeWorkspacePath(s.workspace?.path || ''))
          .filter(Boolean);
        const sharesTask = Boolean(peerTaskId && selfSessions.some(s => s.task_id === peerTaskId));
        if (selfWriteWorkspaces.length > 0 && !selfWriteWorkspaces.includes(peerWs) && !sharesTask) {
          continue;
        }
      }
      const controller = new AbortController();
      const entry = { key: watchKey, botId: memberId, roomId, controller, done: null };
      entry.done = this.runPeerWatch(bot, room, activity, mainJob, controller)
        .catch(() => {})
        .finally(() => { this.watching.delete(watchKey); });
      this.watching.set(watchKey, entry);
    }
  }

  async runPeerWatch(bot, room, activity, mainJob, controller) {
    const actor = botRef(bot.id);
    const resolved = this.platform.models.resolveForBot(bot, 'fast_read');
    if (!resolved || this.platform.modelAccessBlocker(actor, resolved.connection_id)) return;
    if (!mainJob || this.runtime.activeRoomMainJob?.(bot.id, room.id)?.runId !== mainJob.runId) return;
    const onMainEnd = () => {
      if (!controller.signal.aborted) controller.abort(runtimeFailure('cancelled', 'Main job ended', 409));
    };
    mainJob.signal?.addEventListener?.('abort', onMainEnd, { once: true });
    mainJob.done?.finally?.(onMainEnd);
    const modelSelection = bindModel(this.runtime.model, resolved, 'fast_read');
    const model = boundModel(this.runtime.model, modelSelection);
    const livePresence = this.runtime.roomLivePresence?.(room.id) || [];
    const selfPresence = livePresence.find(p => p.bot_id === bot.id) || { phase: 'thinking', text: '正在处理中' };
    const memberNameById = new Map((room.members || []).map(id => [id, id === 'user' ? userDisplayName(this.platform.dataRoot) : (this.platform.store.get('platform-bots', id)?.name || id)]));
    const payload = {
      type: 'fast_read_peer_watch',
      self: { id: bot.id, name: bot.name, role: bot.built_in_role?.id || 'default', current_work: selfPresence.text },
      peer_activity: {
        actor_id: activity.actor_id,
        actor_name: activity.actor_name,
        tool: activity.tool,
        engine: activity.engine || null,
        ...(activity.workspace ? { workspace: activity.workspace } : {}),
        summary: activity.summary,
      },
      room_sessions: this.listAllRoomSessions(room.id, memberNameById, bot.id),
      room_tasks: (this.platform.tasks?.listForRoom(room.id) || [])
        .filter(t => ['active', 'waiting', 'awaiting_user'].includes(t.status))
        .map(t => ({ id: String(t.id).slice(0, 8), title: t.title, status: t.status, owner_bot_id: t.owner_bot_id })),
    };
    const messages = [
      {
        role: 'system',
        timestamp: 0,
        content: `你是 ${bot.name}（Bot ID: ${bot.id}，角色：${roleNames[bot.built_in_role?.id || 'default'] || 'default'}）专属的快速协同守门员。你自己的主对话此刻正在群里干活，刚监测到同伴新发起了一个工作会话。请判断同伴是否已经接手了你主对话正在做的同一件事，只输出单个 JSON 对象：{"action":"continue"|"hint"|"interrupt","reason":"20字以内中文原因"}。若互不冲突输出 continue；若有新背景值得告知输出 hint；若同伴明显已接走同一项活应立刻停止重复工作则输出 interrupt。`,
      },
      textMessage(payload),
    ];
    const runId = randomUUID();
    const convId = keyOf('fast_read_watch', bot.id, room.id);
    const peerSessionKey = fastReadSessionKey('frw', bot.id, room.id);
    const lease = this.platform.acquireModel({
      actor, execution_actor: actor, submitted_by: actor,
      origin: { bot_id: bot.id, conversation_id: convId, conversation_kind: 'fast_read', run_id: runId,
        event_ids: mainJob.context().origin.event_ids, space: { kind: 'room', id: room.id } },
    }, { reserve_tokens: 1500 });
    try {
      const stream = this.runtime.engine.provider.stream(model, { messages }, {
        signal: controller.signal,
        maxTokens: auxiliaryOutputBudget(model, { targetOutputTokens: 256, reasoningHeadroom: 3584, cap: 4096, reasoning: model.thinkingLevel || lowestThinkingLevel(model) }),
        timeoutMs: PEER_WATCH_TIMEOUT_MS,
        // #12: Honor configured fast_read thinkingLevel instead of hard-locking to lowestThinkingLevel!
        reasoning: model.thinkingLevel || lowestThinkingLevel(model),
        cacheSessionId: peerSessionKey,
        usageContext: {
          purpose: 'fast_read',
          botId: bot.id,
          roomId: room.id,
          sessionId: peerSessionKey,
          runId,
          chargeAccount: 'host',
          hostUsageId: lease.id,
          submittedBy: actor,
        },
      });
      const answer = await stream.result();
      lease.finish({ outcome: answer?.stopReason || 'unknown' });
      if (controller.signal.aborted || answer?.stopReason !== 'stop') return;
      if (this.runtime.activeRoomMainJob?.(bot.id, room.id)?.runId !== mainJob.runId) return;
      const raw = (answer.content || []).filter(p => p?.type === 'text').map(p => p.text).join('\n');
      const parsed = extractJsonObject(raw);
      const action = typeof parsed?.action === 'string' ? parsed.action.trim().toLowerCase() : 'continue';
      if (action === 'hint' || action === 'interrupt') {
        this.runtime.applyFastReadDirective?.(bot.id, room.id, {
          action,
          reason: parsed?.reason || `${activity.actor_name} 已启动 ${activity.engine || '工作会话'}：${activity.summary}`,
          source: 'fast_read_peer_watch',
          runId: mainJob.runId,
        });
      }
    } catch {
      lease.finish({ outcome: 'failed' });
    } finally {
      mainJob.signal?.removeEventListener?.('abort', onMainEnd);
    }
  }

  needsFastRead(inbox, bot, route) {
    if (!route || route.run_id || route.wait_id || route.fast_read_decision) return false;
    const event = route.event || inbox.event(route.event_id);
    if (!event || event.type !== 'message' || event.space?.kind !== 'room') return false;
    // Unanswered fallback deliveries explicitly ask the coordinator to step in directly.
    if (route.match_sources?.some(source => source.kind === 'unanswered_fallback')) {
      return false;
    }
    return true;
  }

  listActiveSessions(bot, roomId) {
    return this.platform.executions.activeRoomSessions(bot.id, roomId).map(session => ({
      session_id: String(session.id || '').slice(0, 8),
      engine: session.engine,
      status: session.status || 'idle',
      origin_message_id: session.origin_message_id || null,
      work_summary: session.work_summary || null,
      pending_requests: session.pending_input?.length ? session.pending_input : undefined,
    }));
  }

  listAllRoomSessions(roomId, memberNameById, viewerBotId = null) {
    const list = this.platform.executions.activeAllRoomSessions?.(roomId) || [];
    // #8: Filter out private_work sessions (and verify canRead) so private sessions never leak into another Bot's fast_read / peer_watch!
    const visible = list.filter(session => {
      if (!session) return false;
      const ownerId = session.owner?.id || session.bot_id || session.execution_actor?.id || null;
      if (session.private_work && viewerBotId && ownerId !== viewerBotId) return false;
      if (viewerBotId && this.platform.executions.canRead) {
        return this.platform.executions.canRead({ kind: 'session', id: session.id }, session, { actor: { kind: 'bot', id: viewerBotId } });
      }
      return !session.private_work;
    });
    return visible.slice(0, 12).map(session => {
      const ownerId = session.owner?.id || session.bot_id || null;
      return {
        session_id: String(session.id || '').slice(0, 8),
        owner_bot_id: ownerId,
        owner_name: (ownerId && memberNameById?.get(ownerId)) || ownerId,
        engine: session.engine,
        status: session.status || 'idle',
        ...(session.task_id ? { task_id: String(session.task_id).slice(0, 8) } : {}),
        ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      };
    });
  }

  leadBotIdForRoom(room) {
    if (!room || room.mode !== 'group') return null;
    if (room.lead_bot_id) return room.lead_bot_id;
    for (const memberId of (room.members || [])) {
      if (memberId === 'user') continue;
      const memberBot = this.platform.store.get('platform-bots', memberId);
      if (memberBot?.built_in_role?.id === groupLeadRole) return memberId;
    }
    return null;
  }

  enqueue(inbox, bot, roomId, routes) {
    if (!routes?.length || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey(bot.id, roomId);
    if (this.active.has(key)) return;

    const prioritized = routes
      .map((route, index) => ({ route, index, isUser: route.event?.type === 'message' && route.event?.author?.kind === 'user' ? 0 : 1 }))
      .sort((left, right) => left.isUser - right.isUser || left.index - right.index)
      .map(item => item.route);
    const batch = prioritized.slice(0, MAX_BATCH_SIZE);
    const controller = new AbortController();
    const entry = { key, botId: bot.id, roomId, controller, done: null };
    const roomRecord = this.platform.store.get('rooms', roomId);
    const liveBotRecord = this.platform.store.get('platform-bots', bot.id) || bot;
    const isAutoNaming = Boolean(
      roomRecord && roomRecord.mode === 'group' && roomRecord.id !== botMaintenanceRoomId &&
      (roomRecord.lead_bot_id === bot.id || liveBotRecord.built_in_role?.id === groupLeadRole) &&
      roomRecord.auto_title_pending,
    );
    this.runtime.setLiveActivity?.(bot.id, roomId, {
      phase: 'fast_read',
      text: isAutoNaming ? '正在理解需求并命名群聊' : '正在查看消息',
    });
    entry.done = this.runBatch(inbox, bot, roomId, batch, controller)
      .catch(error => {
        this.runtime.emit('fast_read.error', {
          bot_id: bot.id,
          room_id: roomId,
          ...this.runtime.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        this.active.delete(key);
        this.runtime.clearLiveActivity?.(bot.id, roomId, ['fast_read']);
        if (!this.runtime.closed && !this.runtime.draining) this.runtime.wake();
      });
    this.active.set(key, entry);
  }

  async runBatch(inbox, bot, roomId, batch, controller) {
    const actor = botRef(bot.id);
    const space = { kind: 'room', id: roomId };
    const botVersion = bot.control?.control_version;
    const fastReadRunId = randomUUID();
    const eventIds = batch.map(route => route.event_id);
    const conversationId = keyOf('fast_read', bot.id, roomId);
    const context = () => ({
      actor,
      execution_actor: actor,
      controls: [{ target: actor, control_version: botVersion }],
      submitted_by: actor,
      signal: controller.signal,
      origin: {
        bot_id: bot.id,
        conversation_id: conversationId,
        conversation_kind: 'fast_read',
        run_id: fastReadRunId,
        event_ids: eventIds,
        space,
      },
    });
    const check = () => {
      controller.signal.throwIfAborted();
      if (this.runtime.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
      if (this.runtime.draining || this.platform.draining)
        throw runtimeFailure('updating', 'Fast-read intake is paused for the update window', 503);
      const currentBot = this.platform.getBot(bot.id);
      if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
        throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
      if (!this.platform.canReadSpace(actor, space, { actor }))
        throw runtimeFailure('access_revoked', 'Room access was revoked', 403);
      this.platform.assertRunAllowed(context());
    };

    try {
      await this.runtime.checkInstallation();
      check();

      const room = this.platform.room.room(roomId, bot.id);
      const liveBot = this.platform.store.get('platform-bots', bot.id) || bot;
      const batchSequences = batch.map(route => route.event?.sequence).filter(Number.isSafeInteger);
      const latestEnd = Math.max(this.platform.room.observationEnd(roomId, bot.id), ...batchSequences);
      const snapshot = this.platform.room.publicHistory(roomId, bot.id, latestEnd);

      const isGroupLead = room.mode === 'group' && room.id !== botMaintenanceRoomId && (
        room.lead_bot_id === bot.id || liveBot.built_in_role?.id === groupLeadRole
      );
      const needsRoomTitle = isGroupLead && room.auto_title_pending === true;
      const userMessageIds = new Set();
      for (const msg of snapshot.messages) if (msg.senderId === 'user') userMessageIds.add(msg.id);
      for (const route of batch) if (route.event?.author?.kind === 'user') userMessageIds.add(route.event_id);
      const namingContext = needsRoomTitle
        ? { needsRoomTitle, allowDeferNaming: userMessageIds.size <= 1 }
        : null;

      // Deterministic structural fast-paths: rely strictly on unambiguous structured routing fields
      // (direct @mentions, reply_to, prompt_response, task/step owner); never silently swallow
      // unmentioned pure-details internal handoffs, lead multi-mention CCs, or mixed-batch siblings.
      const msgById = new Map(snapshot.messages.map(msg => [msg.id, msg]));
      const roomTasks = this.platform.tasks?.listForRoom?.(roomId) || [];
      const fallbackContext = { msgById, roomTasks };
      const fallbackRouteForId = this.makeFallbackRouteResolver(bot.id, roomId, batch, fallbackContext);
      const selfMainJobEarly = this.runtime.activeRoomMainJob?.(bot.id, roomId) || null;
      const selfRoleEarly = liveBot.built_in_role?.id || 'default';
      let preResolvedDecisions = null;
      let evalBatch = batch;
      let evalEventIds = eventIds;
      const forcedMainIds = new Set();

      if (!namingContext) {
        const activeSessions = this.listActiveSessions(bot, roomId);
        const hasSpecialistMember = (room.members || []).some(memberId => {
          if (memberId === 'user') return false;
          const memberRole = this.platform.store.get('platform-bots', memberId)?.built_in_role?.id || 'default';
          return memberRole !== groupLeadRole && memberRole !== eggbotRole;
        });
        const {
          directMainIds,
          directQuietIds,
          needsEvalRoutes,
          directFromUser,
          directFromKickoff,
          allDirectedToOthers,
          allExplicitlyMentionedOthersUnrelated,
        } = classifyBatchTargets(batch, bot.id, msgById, roomTasks, { isGroupLead, hasSpecialistMember });

        // #08: Check active member watches BEFORE early-quiet shortcuts so specialists with registered watches still evaluate incoming messages!
        const activeWatches = listMemberWatches(this.platform.store, { roomId, botId: bot.id });
        const hasActiveWatches = activeWatches.length > 0;

        if (allExplicitlyMentionedOthersUnrelated && !hasActiveWatches) {
          const quietDecisions = new Map(eventIds.map(id => [id, { route: 'quiet', track: 'normal', activity: null, fallback: false }]));
          await this.commitDecisions(inbox, bot, room, batch, quietDecisions, null, check);
          return;
        }
        if (!selfMainJobEarly && directMainIds.size > 0) {
          const existingDeep = this.runtime.deepTrack?.get?.(roomId, Date.now(), bot.id) || null;
          const activeSelfDeep = Boolean(existingDeep && existingDeep.lead_bot_id === bot.id);
          const deepAvailable = selfRoleEarly !== eggbotRole && directFromUser && (
            activeSelfDeep || (this.platform.models?.resolveDeepTrack?.(liveBot, { roomId })?.mode !== 'none')
          );
          const needsDeepClassify = deepAvailable && looksWorthDeepEval(batch, directMainIds, msgById, activeSelfDeep);

          if (needsDeepClassify) {
            for (const id of directMainIds) forcedMainIds.add(id);
            const resolvedQuiet = new Map();
            for (const id of directQuietIds) resolvedQuiet.set(id, { route: 'quiet', track: 'normal', activity: null, fallback: false });
            if (resolvedQuiet.size) preResolvedDecisions = resolvedQuiet;
            evalBatch = batch.filter(r => !directQuietIds.has(r.event_id));
            evalEventIds = evalBatch.map(r => r.event_id);
          } else {
            const activity = directFromUser
              ? '正在查看你的消息'
              : (directFromKickoff ? '正在承接新群开场任务' : '正在承接同伴交接');
            const resolvedMap = new Map();
            for (const id of directMainIds) resolvedMap.set(id, { route: 'main', track: 'normal', activity, fallback: false });
            for (const id of directQuietIds) resolvedMap.set(id, { route: 'quiet', track: 'normal', activity: null, fallback: false });
            if (needsEvalRoutes.length === 0) {
              await this.commitDecisions(inbox, bot, room, batch, resolvedMap, null, check);
              return;
            }
            // Mixed batch: preserve directMain/directQuiet decisions and run fast_read only on remaining ambiguous items.
            preResolvedDecisions = resolvedMap;
            evalBatch = needsEvalRoutes;
            evalEventIds = needsEvalRoutes.map(r => r.event_id);
          }
        } else if (allDirectedToOthers && activeSessions.length === 0 && !selfMainJobEarly && !hasActiveWatches) {
          const quietDecisions = new Map(eventIds.map(id => [id, { route: 'quiet', track: 'normal', activity: null, fallback: false }]));
          await this.commitDecisions(inbox, bot, room, batch, quietDecisions, null, check);
          return;
        } else if (!selfMainJobEarly && activeSessions.length === 0 && directQuietIds.size > 0 && needsEvalRoutes.length > 0 && !hasActiveWatches) {
          const resolvedMap = new Map();
          for (const id of directQuietIds) resolvedMap.set(id, { route: 'quiet', track: 'normal', activity: null, fallback: false });
          preResolvedDecisions = resolvedMap;
          evalBatch = needsEvalRoutes;
          evalEventIds = needsEvalRoutes.map(r => r.event_id);
        }
      }

      // P3: No lead-first T+0 stagger wait — each room member's fast_read evaluates independently!
      const resolved = this.platform.models.resolveForBot(bot, 'fast_read');
      const blocker = this.platform.modelAccessBlocker(actor, resolved?.connection_id);
      if (!resolved || blocker) {
        return await this.commitFallback(inbox, bot, roomId, batch, check,
          blocker?.message || 'Fast-read model is unavailable', blocker?.code || 'connection_unconfigured',
          blocker?.code === 'model_grant_required' ? permissionFallback('preflight', resolved.connection_id) : null,
          fallbackContext);
      }

      const modelSelection = bindModel(this.runtime.model, resolved, 'fast_read');
      const model = boundModel(this.runtime.model, modelSelection);
      const modelKey = `${modelSelection.connection_id}:${model.id}`;
      const trackKey = recordKey(bot.id, roomId);
      const existingTrack = this.tracks.get(trackKey) || null;

      const request = buildFastReadRequest(this, {
        bot,
        liveBot,
        room,
        roomId,
        batch: evalBatch,
        eventIds: evalEventIds,
        snapshot,
        namingContext,
        model,
        modelKey,
        connectionId: modelSelection.connection_id,
        track: existingTrack,
      });
      if (!request) return this.runBatch(inbox, bot, roomId, batch.slice(0, Math.ceil(batch.length / 2)), controller);
      const { messages, maxTokens, selfMainPresence, openPromptIds, trackPlan } = request;
      const mainRunId = selfMainPresence && this.runtime.activeRoomMainJob(bot.id, roomId)?.runId;

      const cacheSessionId = fastReadSessionKey('fr', bot.id, roomId);
      // Serialize concurrent fast_read calls only for the SAME (bot, room) cacheSessionId.
      let releaseCacheSlot = null;
      if (cacheSessionId) {
        const prev = this.cacheChains.get(cacheSessionId) || Promise.resolve();
        let doneSlot;
        const next = new Promise(r => { doneSlot = r; });
        const tailChain = prev.then(() => next);
        this.cacheChains.set(cacheSessionId, tailChain);
        releaseCacheSlot = doneSlot;
        void tailChain.then(() => {
          if (this.cacheChains.get(cacheSessionId) === tailChain) this.cacheChains.delete(cacheSessionId);
        });
        try {
          await Promise.race([
            prev,
            new Promise((_, rejectAbort) => {
              if (controller.signal.aborted) rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
              else controller.signal.addEventListener('abort', () => rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409)), { once: true });
            }),
          ]);
          check();
        } catch (waitErr) {
          releaseCacheSlot();
          throw waitErr;
        }
      }
      let beforeFetchError = null;
      let answer = null;
      let usedAttempt = 0;
      try {
        const estimate = contextTokens(messages);

        for (let attempt = 0; attempt <= FAST_READ_MAX_RETRIES; attempt++) {
          usedAttempt = attempt;
          check();
          beforeFetchError = null;
          let lease = null;
          try {
            lease = this.platform.acquireModel(context(), { reserve_tokens: estimate + maxTokens });
            const stream = this.runtime.engine.provider.stream(model, { messages }, {
              signal: controller.signal,
              maxTokens,
              timeoutMs: FAST_READ_TIMEOUT_MS,
              // #12: Honor configured fast_read thinkingLevel instead of hard-locking to lowestThinkingLevel!
              reasoning: model.thinkingLevel || lowestThinkingLevel(model),
              cacheSessionId,
              usageContext: {
                purpose: 'fast_read',
                botId: bot.id,
                roomId,
                sessionId: cacheSessionId,
                runId: attempt === 0 ? fastReadRunId : randomUUID(),
                chargeAccount: 'host',
                hostUsageId: lease.id,
                submittedBy: actor,
              },
              beforeFetch: async () => {
                try {
                  await this.runtime.checkInstallation();
                  check();
                  if (!this.platform.canUseModel(actor, modelSelection.connection_id)) {
                    throw runtimeFailure('connection_forbidden', 'The fast-read model connection is no longer authorized', 403,
                      permissionFallback('before_fetch', modelSelection.connection_id));
                  }
                  boundModel(this.runtime.model, modelSelection);
                } catch (error) {
                  beforeFetchError = error;
                  throw error;
                }
              },
            });
            answer = await stream.result();
            const tokens = answer?.generationBudget?.input == null || answer?.generationBudget?.output == null
              ? undefined
              : answer.generationBudget.input + answer.generationBudget.output;
            lease.finish({ tokens, outcome: answer?.stopReason || 'unknown' });
          } catch (error) {
            lease?.finish({ outcome: 'failed' });
            const effectiveErr = beforeFetchError || error;
            if (attempt < FAST_READ_MAX_RETRIES && !beforeFetchError && isRetryableFastReadFailure({ error: effectiveErr, signal: controller.signal })) {
              await sleepWithSignal(FAST_READ_RETRY_DELAY_MS, controller.signal);
              continue;
            }
            throw effectiveErr;
          }

          if (beforeFetchError) throw beforeFetchError;
          if (answer?.stopReason === 'stop') break;
          if (attempt < FAST_READ_MAX_RETRIES && isRetryableFastReadFailure({ answer, signal: controller.signal })) {
            await sleepWithSignal(FAST_READ_RETRY_DELAY_MS, controller.signal);
            continue;
          }
          break;
        }
      } finally {
        releaseCacheSlot?.();
      }

      if (beforeFetchError) throw beforeFetchError;
      check();
      if (answer?.stopReason !== 'stop') {
        throw runtimeFailure('fast_read_model_error', answer?.errorMessage || 'Fast-read model did not finish cleanly', 503);
      }

      const parsed = parseFastReadResponse(answer, evalEventIds, namingContext, fallbackRouteForId, openPromptIds);
      const mergedDecisions = preResolvedDecisions ? new Map(preResolvedDecisions) : new Map();
      for (const [id, decision] of parsed.decisions.entries()) {
        if (forcedMainIds.has(id) && decision.route !== 'main') {
          mergedDecisions.set(id, { ...decision, route: 'main', activity: decision.activity || '正在查看你的消息' });
        } else {
          mergedDecisions.set(id, decision);
        }
      }
      const commitResult = await this.commitDecisions(inbox, bot, room, batch, mergedDecisions, answer.roomCacheThroughMessageId, check, parsed.reason, null, parsed.ok ? parsed.naming : null, msgById);
      const committedSet = new Set(commitResult?.committedEventIds || []);
      const allEvalCommitted = evalEventIds.length > 0 && evalEventIds.every(id => committedSet.has(id));

      if (parsed.ok && committedSet.size > 0) {
        if (parsed.closePrompts?.length) {
          try {
            this.platform.room?.closePrompts?.(roomId, parsed.closePrompts, {
              by: bot.id,
              defaultReason: '已随对话翻篇',
              allowedSenderId: isGroupLead ? null : bot.id,
            });
          } catch {}
        }
        if (parsed.mainDirective && mainRunId && this.runtime.activeRoomMainJob(bot.id, roomId)?.runId === mainRunId) {
          for (const route of batch) {
            if (committedSet.has(route.event_id) && (route.event?.author?.id === 'user' || route.event?.senderId === 'user')) {
              this.platform.room?.ackMessage?.(roomId, route.event_id, bot.id, '收到');
            }
          }
          this.runtime.applyFastReadDirective?.(bot.id, roomId, {
            action: parsed.mainDirective.action,
            reason: parsed.mainDirective.reason,
            source: 'fast_read_message',
            runId: mainRunId,
          });
        }
      }

      // Commit to FastReadTrack ONLY when: first-attempt clean parse, all evaluated items actually committed,
      // same epoch & auth stamp still valid, and resulting track fits within 10K token budget.
      if (parsed.ok && usedAttempt === 0 && allEvalCommitted && trackPlan && !controller.signal.aborted) {
        const latestRoom = this.platform.room.room(roomId, bot.id);
        const latestAuth = resolveFastReadAuthAndWorkspace(this.platform, bot.id, latestRoom, modelSelection.connection_id);
        if (latestAuth.authStamp !== trackPlan.authStamp || (namingContext && parsed.naming?.roomTitle)) {
          this.tracks.delete(trackKey);
        } else {
          const current = this.tracks.get(trackKey);
          const cleanAssistant = this.runtime.clean(answer);
          if (trackPlan.reuse) {
            if (current && current.epochId === trackPlan.epochId) {
              const nextHistory = [...current.history, trackPlan.deltaMessage, cleanAssistant];
              if (contextTokens([current.systemMessage, current.anchorMessage, ...nextHistory]) <= FAST_READ_MAX_TRACK_TOKENS) {
                current.history = nextHistory;
                current.turns += 1;
                current.lastUsedMs = Date.now();
                current.lastSeenSeq = Math.max(current.lastSeenSeq || 0, trackPlan.maxBatchSeq || 0);
                current.lastStateSigs = trackPlan.stateSigs;
                current.lastStateNonEmpty = trackPlan.stateNonEmpty;
              } else {
                this.tracks.delete(trackKey);
              }
            }
          } else {
            const nextHistory = [trackPlan.deltaMessage, cleanAssistant];
            if (contextTokens([trackPlan.systemMessage, trackPlan.anchorMessage, ...nextHistory]) <= FAST_READ_MAX_TRACK_TOKENS) {
              this.tracks.set(trackKey, {
                botId: bot.id,
                roomId,
                epochId: trackPlan.epochId,
                anchorFingerprint: trackPlan.anchorFingerprint,
                systemMessage: trackPlan.systemMessage,
                anchorMessage: trackPlan.anchorMessage,
                history: nextHistory,
                turns: 1,
                lastUsedMs: Date.now(),
                lastSeenSeq: trackPlan.maxBatchSeq || 0,
                lastStateSigs: trackPlan.stateSigs,
                lastStateNonEmpty: trackPlan.stateNonEmpty,
              });
            } else {
              this.tracks.delete(trackKey);
            }
          }
        }
      }
    } catch (error) {
      const code = error.code || 'fast_read_error';
      if (code === 'access_revoked' || code === 'room_forbidden') {
        this.tracks.delete(recordKey(bot.id, roomId));
        if (!this.platform.canReadSpace(actor, space, { actor })) {
          this.runtime.discard(inbox, batch, 'access_revoked');
        }
        return;
      }
      if (controller.signal.aborted || ['bot_paused', 'updating', 'runtime_closed', 'cancelled'].includes(code)) {
        return;
      }
      try {
        await this.commitFallback(inbox, bot, roomId, batch, check, error.message || 'Fast-read failed', code,
          code === 'connection_forbidden' && error.details?.stage === 'before_fetch' ? error.details : null);
      } catch (commitError) {
        if (!controller.signal.aborted && !['bot_paused', 'updating', 'runtime_closed', 'access_revoked', 'room_forbidden'].includes(commitError.code)) {
          throw commitError;
        }
      }
    }
  }

  makeFallbackRouteResolver(botId, roomId, batch, fallbackContext = null) {
    const routeById = new Map(batch.map(route => [route.event_id, route]));
    const msgById = fallbackContext?.msgById || null;
    const roomTasks = fallbackContext?.roomTasks || this.platform.tasks?.listForRoom?.(roomId) || [];
    const { taskOwnerById, taskStepOwnersById } = buildTaskOwnershipMaps(roomTasks);
    return id => classifyFallbackRoute(routeById.get(id), {
      botId,
      msgById,
      store: this.platform.store,
      taskOwnerById,
      taskStepOwnersById,
    });
  }

  async commitFallback(inbox, bot, roomId, batch, check, message, code, diagnostic = null, fallbackContext = null) {
    const fallbackRouteForId = this.makeFallbackRouteResolver(bot.id, roomId, batch, fallbackContext);
    const decisions = fallbackDecisions(batch.map(route => route.event_id), fallbackRouteForId);
    const room = { id: roomId, name: roomId };
    await this.commitDecisions(inbox, bot, room, batch, decisions, null, check, `${code}: ${message}`, diagnostic);
  }

  async commitDecisions(inbox, bot, room, batch, decisions, cacheThroughMessageId, check, fallbackReason = null, diagnostic = null, naming = null, msgById = null) {
    const roomId = room.id;
    check();

    const quietEventIds = [];
    const mainEventIds = [];
    const fallbackEventIds = [];
    let maxSeqRoute = null;
    let maxQuietPos = null;
    let plannedActivity = null;

    const liveBot = this.platform.store.get('platform-bots', bot.id) || bot;
    const isEggBot = (liveBot.built_in_role?.id || 'default') === eggbotRole;
    const liveRoom = this.platform.store.get('rooms', roomId) || room;
    let batchWantsDeep = false;
    let batchHasResearch = false;
    let batchHasMain = false;
    let explicitlyAddressed = false;
    for (const route of batch) {
      const dec = decisions.get(route.event_id);
      if (dec?.route === 'main') {
        batchHasMain = true;
        if (dec.track === 'deep') batchWantsDeep = true;
        const hasResearchTarget = dec.work_kind === 'research'
          || (Array.isArray(dec.targets) && dec.targets.some(t => t.to === 'research' && ['wake', 'hint', 'interrupt'].includes(t.action)));
        if (hasResearchTarget) batchHasResearch = true;
        const mentions = route.event?.mentions || msgById?.get?.(route.event_id)?.mentions || [];
        if (Array.isArray(mentions) && mentions.includes(bot.id)) explicitlyAddressed = true;
      }
    }

    let resolvedMainTrack = 'normal';
    let resolvedResearchTrack = 'normal';
    let resolvedResearchBackend = null;
    const deepTrack = this.runtime.deepTrack || null;
    if (!isEggBot && batchHasMain && deepTrack) {
      const hasImages = batchHasImages(batch, msgById, liveRoom);
      if (batchHasResearch) {
        const existing = deepTrack.get(roomId, Date.now(), bot.id);
        if (existing && existing.backend === 'engine') {
          deepTrack.touch(roomId, Date.now(), bot.id);
          resolvedResearchTrack = 'deep';
          resolvedResearchBackend = 'engine';
        } else {
          const batchTexts = batch.map(r => String(r.event?.text || msgById?.get?.(r.event_id)?.content || '')).join('\n');
          const hasAttachedWs = roomHasInspectableAttachedWorkspace(this.platform, roomId);
          const mentionsCode = /\b(?:repo|src|code|bug|stack|error|diff|commit|branch|build|test|api|schema|function|class|\.mjs|\.js|\.ts|\.py|\.swift|\.kt|\.rs|\.cpp)\b|源码|代码|仓库|架构|重构|报错|排查|接口|文件|工程/i.test(batchTexts);
          const needsCodeInspection = hasAttachedWs && mentionsCode;
          const originalsToInspect = needsCodeInspection ? ['workspace_code'] : (hasImages ? ['attachments'] : []);
          const target = this.platform.models?.resolveDeepTrack?.(liveBot, {
            roomId,
            hasWorkspace: hasAttachedWs,
            hasImages,
            needsCodeInspection,
            originalsToInspect,
            allowEngine: true,
          });
          if (target && target.mode !== 'none') {
            const entered = deepTrack.enter(roomId, bot.id, target);
            if (entered) {
              resolvedResearchTrack = 'deep';
              resolvedResearchBackend = entered.backend;
            }
          }
        }
      }
      if (batchWantsDeep) {
        // Core main conversation ALWAYS elevates in-place via chat deep upgrade (never hijacked to deep_engine).
        const chatTarget = this.platform.models?.resolveDeepTrack?.(liveBot, {
          roomId,
          hasImages,
          allowEngine: false,
        });
        if (chatTarget && chatTarget.mode === 'chat') {
          if (!batchHasResearch) deepTrack.enter(roomId, bot.id, chatTarget);
          resolvedMainTrack = 'deep';
        } else {
          resolvedMainTrack = 'deep';
        }
      } else if (!batchHasResearch) {
        // Explicit normal route for this member cleanly exits its own deep elevation window.
        deepTrack.exit(roomId, 'switched_to_normal', { onlyIfBotId: bot.id });
      }
    }

    inbox.store.transaction(() => {
      for (const route of batch) {
        const live = inbox.store.getRecord(R.route, route.id);
        if (!live || live.state !== 'pending' || live.run_id || live.fast_read_decision) continue;
        const seq = route.event?.sequence ?? 0;
        if (!maxSeqRoute || seq > (maxSeqRoute.event?.sequence ?? 0)) maxSeqRoute = route;
        const decision = decisions.get(route.event_id) || { route: 'main', track: 'normal', activity: null, fallback: true };
        if (decision.route === 'quiet') {
          inbox.store.putRecord(R.route, {
            ...live,
            state: 'processed',
            fast_read_decision: 'quiet',
            ...(Array.isArray(decision.targets) && decision.targets.length ? { fast_read_targets: decision.targets } : {}),
            ...(decision.fallback ? { fast_read_fallback: true } : {}),
            processed_at: now(),
          });
          quietEventIds.push(route.event_id);
          if (decision.fallback) fallbackEventIds.push(route.event_id);
          if (Number.isSafeInteger(seq) && (!maxQuietPos || seq > maxQuietPos.sequence)) {
            maxQuietPos = { id: route.event_id, sequence: seq };
          }
        } else {
          // #12: Only stamp deep track onto routes that actually asked for deep (or research); only research may use engine backend!
          const routeWantsResearch = decision.work_kind === 'research'
            || (Array.isArray(decision.targets) && decision.targets.some(t => t.to === 'research' && ['wake', 'hint', 'interrupt'].includes(t.action)));
          const routeTrack = routeWantsResearch
            ? (resolvedResearchBackend ? resolvedResearchTrack : (decision.track === 'deep' ? resolvedMainTrack : 'normal'))
            : (decision.track === 'deep' ? resolvedMainTrack : 'normal');
          const routeDeepBackend = routeWantsResearch
            ? resolvedResearchBackend
            : (routeTrack === 'deep' ? 'chat' : null);
          inbox.store.putRecord(R.route, {
            ...live,
            fast_read_decision: 'main',
            fast_read_track: routeTrack,
            ...(routeTrack === 'deep' && routeDeepBackend ? { fast_read_deep_backend: routeDeepBackend } : {}),
            ...(decision.work_kind ? { fast_read_work_kind: decision.work_kind } : {}),
            ...(decision.matter_key ? { fast_read_matter_key: decision.matter_key } : {}),
            ...(decision.elevated_effort ? { elevated_effort: decision.elevated_effort } : {}),
            ...(Array.isArray(decision.targets) && decision.targets.length ? { fast_read_targets: decision.targets } : {}),
            ...(decision.fallback ? { fast_read_fallback: true } : {}),
            ...(decision.fallback && diagnostic ? { fast_read_diagnostic: diagnostic } : {}),
            fast_read_at: now(),
          });
          mainEventIds.push(route.event_id);
          if (decision.activity) plannedActivity = decision.activity;
          if (decision.fallback) fallbackEventIds.push(route.event_id);
        }
      }
      const prior = inbox.store.getRecord(R.fastRead, roomId);
      const maxSeq = maxSeqRoute?.event?.sequence ?? 0;
      const nextSeq = Math.max(prior?.read_through_sequence ?? 0, maxSeq);
      const nextId = maxSeq > (prior?.read_through_sequence ?? 0)
        ? maxSeqRoute.event_id
        : (prior?.read_through_id ?? maxSeqRoute?.event_id ?? null);
      inbox.store.putRecord(R.fastRead, {
        ...prior,
        id: roomId,
        bot_id: bot.id,
        room_id: roomId,
        read_through_id: nextId,
        read_through_sequence: nextSeq,
        cache_through_message_id: cacheThroughMessageId ?? prior?.cache_through_message_id ?? null,
        updated_at: now(),
      });
    });

    if (naming && (naming.roomTitle || naming.leadName)) {
      try {
        this.platform.applyAutoGroupNaming?.(roomId, bot.id, naming);
      } catch {}
    }

    if (mainEventIds.length) {
      for (const eventId of mainEventIds) {
        this.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
      }
      const deepDefaultActivity = resolvedDeepBackend === 'engine' && Boolean(liveRoom?.attached_workspaces?.length)
        ? '正在结合源码深度推演方案'
        : '正在深度推演方案';
      const displayActivity = resolvedTrack === 'deep'
        ? (plannedActivity && /深|推演|方案|架构/.test(plannedActivity) ? plannedActivity : deepDefaultActivity)
        : (plannedActivity || '正在分析需求');
      this.runtime.setLiveActivity?.(bot.id, roomId, {
        phase: 'planned',
        text: displayActivity,
      });
    } else {
      this.runtime.clearLiveActivity?.(bot.id, roomId, ['fast_read']);
    }

    if (quietEventIds.length) {
      this.runtime.consumeDeliveries(inbox, quietEventIds);
      if (maxQuietPos) {
        this.platform.deliveries.advanceObservationQuiet(bot.id, roomId, maxQuietPos, quietEventIds);
      } else {
        this.platform.deliveries.releaseSuspendedObservation(bot.id, roomId, quietEventIds);
      }
      const base = this.platform.store.get(wakeupRecords, keyOf('room_base', bot.id, roomId));
      if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
        this.platform.deliveries.queueDueObservation(base);
      }
    }

    this.runtime.emit('fast_read.completed', {
      bot_id: bot.id,
      room_id: roomId,
      quiet: quietEventIds.length,
      main: mainEventIds.length,
      fallback: fallbackEventIds.length,
    });
    if (fallbackEventIds.length) {
      this.runtime.emit('fast_read.fallback', {
        bot_id: bot.id,
        room_id: roomId,
        event_ids: fallbackEventIds,
        reason: fallbackReason || 'incomplete_fields',
      });
    }
    return {
      committedEventIds: [...quietEventIds, ...mainEventIds],
      quietEventIds,
      mainEventIds,
      fallbackEventIds,
    };
  }

  isActive(botId, roomId) {
    return this.active.has(recordKey(botId, roomId));
  }

  isActiveBot(botId) {
    for (const entry of this.active.values()) {
      if (entry.botId === botId) return true;
    }
    return false;
  }

  isActiveRoom(roomId) {
    for (const entry of this.active.values()) {
      if (entry.roomId === roomId) return true;
    }
    return false;
  }

  stopBot(botId) {
    this.clearTracks({ botId });
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.botId === botId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  stopBotInRoom(botId, roomId) {
    this.clearTracks({ botId, roomId });
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.botId === botId && entry.roomId === roomId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('execution_interrupted', 'Task was explicitly cancelled', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  stopRoom(roomId) {
    this.clearTracks({ roomId });
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.roomId === roomId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('execution_interrupted', 'Room was archived or stopped', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  drainActive() {
    return [...this.active.values()].map(entry => ({
      id: entry.key,
      kind: 'fast_read',
      bot_id: entry.botId,
      room_id: entry.roomId,
      status: 'running',
    }));
  }

  async close() {
    this.clearTracks();
    const entries = [...this.active.values(), ...this.watching.values()];
    for (const entry of entries) entry.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    await Promise.allSettled(entries.map(entry => entry.done));
  }
}
