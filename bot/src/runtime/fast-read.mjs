import { resolve } from 'node:path';
import { recordKey, botRef, runtimeRecords as R, now, runtimeFailure } from '../storage/runtime-records.mjs';
import { eggbotRole, botMaintenanceRoomId, groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { runPeerWatch } from './fast-read-peer.mjs';
import { createFastReadGuard, permissionFallback } from './fast-read-access.mjs';
import { collectBatchSnapshot, planBatchRouting, buildTaskOwnershipMaps } from './fast-read-routing.mjs';
import { commitDecisions } from './fast-read-commit.mjs';
import { buildBatchRequest, mergeBatchDecisions, publishBatchObservations, commitFastReadTrack } from './fast-read-batch.mjs';
import { reserveFastReadCache, requestFastRead } from './fast-read-model.mjs';
import { classifyFallbackRoute, fallbackDecisions } from './fast-read-decision.mjs';

const MAX_BATCH_SIZE = 16;
const FAST_READ_BROADCAST_COALESCE_MS = 1200;

function isImmediateFastReadRoute(route, botId) {
  const ev = route?.event;
  if (!ev) return true;
  if (ev.author?.kind === 'user') return true;
  if (ev.room_kickoff) return true;
  if (Array.isArray(ev.mentions) && ev.mentions.includes(botId)) return true;
  if (ev.replyAuthorId === botId) return true;
  return false;
}

function normalizeWorkspacePath(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export class FastReadRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map();
    this.watching = new Map();
    this.cacheChains = new Map();
    this.tracks = new Map();
    this.pendingCoalesce = new Map();
  }

  #clearCoalesce(predicate = null) {
    for (const [key, item] of [...this.pendingCoalesce.entries()]) {
      if (predicate && !predicate(item)) continue;
      clearTimeout(item.timer);
      this.pendingCoalesce.delete(key);
    }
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
      entry.done = runPeerWatch(this, bot, room, activity, mainJob, controller)
        .catch(() => {})
        .finally(() => { this.watching.delete(watchKey); });
      this.watching.set(watchKey, entry);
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

  tryDirectBypass(inbox, bot, route) {
    if (this.runtime.closed || this.runtime.draining || this.platform.draining) return null;
    if (!bot || bot.enabled === false || bot.archivedAt) return null;
    if (!this.needsFastRead(inbox, bot, route)) return null;
    const event = route.event || inbox.event(route.event_id);
    const roomId = event?.space?.id;
    if (!roomId || this.isActive(bot.id, roomId)) return null;

    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return null;
    const actor = botRef(bot.id);
    const canJoinRoom = this.platform.canParticipateInSpace
      ? this.platform.canParticipateInSpace(actor, { kind: 'room', id: roomId }, { requireUnarchived: true })
      : this.platform.canReadSpace(actor, { kind: 'room', id: roomId });
    if (!canJoinRoom) return null;

    const members = Array.isArray(room.members) ? room.members : [];
    if (!members.includes(bot.id)) return null;
    const hasOtherActiveBot = members.some(memberId => {
      if (memberId === 'user' || memberId === bot.id) return false;
      const memberBot = this.platform.store.get('platform-bots', memberId);
      return Boolean(memberBot && memberBot.enabled !== false && !memberBot.archivedAt);
    });
    if (hasOtherActiveBot) return null;

    // Keep fast_read when an unnamed group still needs its initial auto-title.
    const isGroupLead = room.mode === 'group' && room.id !== botMaintenanceRoomId && (
      room.lead_bot_id === bot.id || bot.built_in_role?.id === groupLeadRole
    );
    if (isGroupLead && room.auto_title_pending === true) return null;

    // Keep fast_read when the main conversation is actively running/starting so user interjections can hint or interrupt.
    if (this.runtime.isRoomMainBusy?.(bot.id, roomId, inbox) || this.runtime.activeRoomMainJob?.(bot.id, roomId)) {
      return null;
    }

    const stored = this.platform.store.get('messages', route.event_id);
    const authorKind = event.author?.kind
      || (stored?.senderId === 'user' ? 'user' : stored?.senderId === 'system' ? 'platform' : 'bot');
    const isKickoff = Boolean(event.room_kickoff || stored?.roomKickoff);
    const mentions = event.mentions || stored?.mentions || [];
    if (mentions.length > 0 && !mentions.includes(bot.id)) return null;
    if (authorKind !== 'user' && !isKickoff) return null;

    const live = inbox.store.getRecord(R.route, route.id);
    if (!live || live.state !== 'pending' || live.run_id || live.fast_read_decision) return null;

    const seq = event.sequence ?? 0;
    const ts = now();
    const updatedRoute = {
      ...live,
      fast_read_decision: 'main',
      fast_read_track: 'normal',
      fast_read_at: ts,
    };
    inbox.store.transaction(() => {
      inbox.store.putRecord(R.route, updatedRoute);
      const prior = inbox.store.getRecord(R.fastRead, roomId);
      const nextSeq = Math.max(prior?.read_through_sequence ?? 0, seq);
      const nextId = seq > (prior?.read_through_sequence ?? 0)
        ? route.event_id
        : (prior?.read_through_id ?? route.event_id ?? null);
      inbox.store.putRecord(R.fastRead, {
        ...prior,
        id: roomId,
        bot_id: bot.id,
        room_id: roomId,
        read_through_id: nextId,
        read_through_sequence: nextSeq,
        cache_through_message_id: prior?.cache_through_message_id ?? null,
        updated_at: ts,
      });
    });

    this.runtime.deepTrack?.exit?.(roomId, 'switched_to_normal', { onlyIfBotId: bot.id });
    this.platform.room?.ackMessage?.(roomId, route.event_id, bot.id, '收到');
    this.runtime.setLiveActivity?.(bot.id, roomId, {
      phase: 'planned',
      text: isKickoff ? '正在承接话题' : '正在查看你的消息',
    });
    return { ...updatedRoute, event };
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
      if (session.delivery_mode === 'silent' || session.internal_deep_discuss === true) return false;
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

    const roomRecord = this.platform.store.get('rooms', roomId);
    const liveBotRecord = this.platform.store.get('platform-bots', bot.id) || bot;
    const isAutoNaming = Boolean(
      roomRecord && roomRecord.mode === 'group' && roomRecord.id !== botMaintenanceRoomId &&
      (roomRecord.lead_bot_id === bot.id || liveBotRecord.built_in_role?.id === groupLeadRole) &&
      roomRecord.auto_title_pending,
    );
    const isMultiBotGroup = Boolean(
      roomRecord && roomRecord.mode === 'group' && (roomRecord.members || []).filter(m => m !== 'user').length >= 2,
    );
    const immediate = isAutoNaming || !isMultiBotGroup || routes.some(route => isImmediateFastReadRoute(route, bot.id));

    const existingCoalesce = this.pendingCoalesce.get(key);
    if (!immediate) {
      if (existingCoalesce) {
        for (const r of routes) existingCoalesce.routesById.set(r.id, r);
        return;
      }
      const routesById = new Map(routes.map(r => [r.id, r]));
      const timer = setTimeout(() => {
        const entry = this.pendingCoalesce.get(key);
        if (!entry) return;
        this.pendingCoalesce.delete(key);
        if (this.runtime.closed || this.runtime.draining || this.platform.draining || this.active.has(key)) return;
        const freshRoutes = [...entry.routesById.values()].filter(r => {
          const live = entry.inbox.store.getRecord(R.route, r.id);
          return live && live.state === 'pending' && !live.run_id && !live.fast_read_decision;
        });
        if (freshRoutes.length) this.#launchBatch(entry.inbox, entry.bot, entry.roomId, freshRoutes);
      }, FAST_READ_BROADCAST_COALESCE_MS);
      timer.unref?.();
      this.pendingCoalesce.set(key, { key, botId: bot.id, roomId, inbox, bot, routesById, timer });
      return;
    }

    let mergedRoutes = routes;
    if (existingCoalesce) {
      clearTimeout(existingCoalesce.timer);
      this.pendingCoalesce.delete(key);
      const map = new Map();
      for (const r of existingCoalesce.routesById.values()) {
        const live = inbox.store.getRecord(R.route, r.id);
        if (live && live.state === 'pending' && !live.run_id && !live.fast_read_decision) {
          map.set(r.id, r);
        }
      }
      for (const r of routes) map.set(r.id, r);
      mergedRoutes = [...map.values()];
    }
    this.#launchBatch(inbox, bot, roomId, mergedRoutes, { isAutoNaming });
  }

  #launchBatch(inbox, bot, roomId, routes, { isAutoNaming = false } = {}) {
    if (!routes?.length || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey(bot.id, roomId);
    if (this.active.has(key)) return;

    const prioritized = routes
      .map((route, index) => ({
        route,
        index,
        priority: route.event?.type === 'message' && route.event?.author?.kind === 'user'
          ? 0
          : (isImmediateFastReadRoute(route, bot.id) ? 1 : 2),
      }))
      .sort((left, right) => left.priority - right.priority || left.index - right.index)
      .map(item => item.route);
    const batch = prioritized.slice(0, MAX_BATCH_SIZE);
    const controller = new AbortController();
    const entry = { key, botId: bot.id, roomId, controller, done: null };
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
    const { actor, space, fastReadRunId, eventIds, context, check } = createFastReadGuard({ reader: this, bot, roomId, batch, controller });

    try {
      await this.runtime.checkInstallation();
      check();

      const { room, liveBot, snapshot, isGroupLead, namingContext, msgById, roomTasks, fallbackContext, fallbackRouteForId } = collectBatchSnapshot(this, bot, roomId, batch);
      const routing = planBatchRouting({ reader: this, bot, roomId, batch, eventIds, room, liveBot, isGroupLead, namingContext, msgById, roomTasks });
      if (routing.direct) {
        await commitDecisions(this, inbox, bot, room, batch, routing.direct, null, check);
        return;
      }
      const { preResolvedDecisions, evalBatch, evalEventIds, forcedMainIds } = routing;

      // P3: No lead-first T+0 stagger wait — each room member's fast_read evaluates independently!
      const resolved = this.platform.models.resolveForBot(bot, 'fast_read');
      const blocker = this.platform.modelAccessBlocker(actor, resolved?.connection_id);
      if (!resolved || blocker) {
        return await this.commitFallback(inbox, bot, roomId, batch, check,
          blocker?.message || 'Fast-read model is unavailable', blocker?.code || 'connection_unconfigured',
          blocker?.code === 'model_grant_required' ? permissionFallback('preflight', resolved.connection_id) : null,
          fallbackContext);
      }

      const { modelSelection, model, trackKey, request } = buildBatchRequest({ reader: this, bot, roomId, room, liveBot, snapshot, namingContext, evalBatch, evalEventIds, resolved });
      if (!request) return this.runBatch(inbox, bot, roomId, batch.slice(0, Math.ceil(batch.length / 2)), controller);
      const { messages, selfMainPresence, openPromptIds, trackPlan } = request;
      const mainRunId = selfMainPresence && this.runtime.activeRoomMainJob(bot.id, roomId)?.runId;

      const { cacheSessionId, releaseCacheSlot } = await reserveFastReadCache({ reader: this, bot, roomId, controller, check });
      const { beforeFetchError, answer, usedAttempt, toolCallsUsed } = await requestFastRead({ reader: this, bot, roomId, controller, actor, fastReadRunId, context, check, modelSelection, model, messages,
        cacheSessionId, releaseCacheSlot });

      if (beforeFetchError) throw beforeFetchError;
      check();
      if (answer?.stopReason !== 'stop') {
        throw runtimeFailure('fast_read_model_error', answer?.errorMessage || 'Fast-read model did not finish cleanly', 503);
      }

      const { parsed, mergedDecisions } = mergeBatchDecisions({ namingContext, fallbackRouteForId, preResolvedDecisions, evalEventIds, forcedMainIds, openPromptIds, answer });
      const commitResult = await commitDecisions(this, inbox, bot, room, batch, mergedDecisions, answer.roomCacheThroughMessageId, check, parsed.reason, null, parsed.ok ? parsed.naming : null, msgById);
      const allEvalCommitted = publishBatchObservations({ reader: this, bot, roomId, batch, isGroupLead, evalEventIds, mainRunId, parsed, commitResult });

      commitFastReadTrack({ reader: this, bot, roomId, controller, namingContext, modelSelection, trackKey, trackPlan, answer, usedAttempt,
        toolCallsUsed, parsed, allEvalCommitted });
    } catch (error) {
      const code = error.code || 'fast_read_error';
      if (code === 'access_revoked' || code === 'room_forbidden') {
        this.tracks.delete(recordKey(bot.id, roomId));
        const canJoinSpace = this.platform.canParticipateInSpace
        ? this.platform.canParticipateInSpace(actor, space, { requireUnarchived: true })
        : this.platform.canReadSpace(actor, space);
      if (!canJoinSpace) {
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
    await commitDecisions(this, inbox, bot, room, batch, decisions, null, check, `${code}: ${message}`, diagnostic);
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
    this.#clearCoalesce(item => item.botId === botId);
    this.clearTracks({ botId });
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.botId === botId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  stopBotInRoom(botId, roomId) {
    this.#clearCoalesce(item => item.botId === botId && item.roomId === roomId);
    this.clearTracks({ botId, roomId });
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.botId === botId && entry.roomId === roomId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('execution_interrupted', 'Task was explicitly cancelled', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  stopRoom(roomId) {
    this.#clearCoalesce(item => item.roomId === roomId);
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
    this.#clearCoalesce();
    this.clearTracks();
    const entries = [...this.active.values(), ...this.watching.values()];
    for (const entry of entries) entry.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    await Promise.allSettled(entries.map(entry => entry.done));
  }
}
