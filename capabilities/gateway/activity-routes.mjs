import { botRecords } from '../bot-management/service.mjs';
import { readHostExperience } from '../memory/store.mjs';
import { roleCatalog, summonHubRoomId } from '../bot-management/roles.mjs';
import { isSurfaceLifecycleTension } from '../platform/attention-surface.mjs';
import { protocolVersion, user } from '../platform/contract.mjs';
import { readUserProfile } from '../platform/user-profile.mjs';
import { runCardAction } from './card-actions.mjs';
import { runIdeaAction } from './idea-actions.mjs';

function emptyWorkState() {
  return {
    stop_epoch: 0, open_prompts: [], live_executions: [], active_wakeups: [],
    summary: { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null },
  };
}

const slimTaskSummary = task => ({
  id: task.id,
  room_id: task.room_id,
  title: task.title,
  status: task.status,
  goal_revision: task.goal_revision || 1,
  revision: task.revision ?? 0,
  steps: [],
  ...(task.waiting_reason ? { waiting_reason: task.waiting_reason } : {}),
  ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
  ...(task.gate ? { gate: task.gate } : {}),
  ...(task.progress ? { progress: task.progress } : {}),
  updated_at: task.updated_at,
});

export function buildState({ platform, room, models, historyEpoch, userContext }) {
  const catalog = models.catalog();
  const visible = platform.listBots().filter(bot => platform.visibleBot(bot, userContext));
  const activeSessions = platform.activeSessionRecords();
  const liveConvIds = platform.executions?.liveConversationIds?.() || new Set();
  const openPromptsByRoom = new Map();
  const roomActivitiesByRoom = new Map();
  const dispatchBlocksByRoom = new Map();
  for (const block of platform.store.list('dispatch-blocks') || []) {
    if (!block?.room_id || !['blocked_by_update', 'ready_to_resume'].includes(block.status)) continue;
    let bucket = dispatchBlocksByRoom.get(block.room_id);
    if (!bucket) {
      bucket = [];
      dispatchBlocksByRoom.set(block.room_id, bucket);
    }
    bucket.push(block);
  }
  const getRoomActivities = roomId => {
    if (roomActivitiesByRoom.has(roomId)) return roomActivitiesByRoom.get(roomId);
    const list = platform.runtime?.roomActivities?.(roomId, activeSessions) || [];
    roomActivitiesByRoom.set(roomId, list);
    return list;
  };
  const shared = {
    activeSessions,
    liveConvIds,
    openPromptsByRoom,
    roomActivitiesByRoom,
    dispatchBlocksByRoom,
  };
  const enrichBot = bot => {
    const view = platform.manager.view(bot, user, { catalog, includeFolderFiles: false });
    const activity = platform.runtime?.botActivityState?.(bot, activeSessions) || (bot.enabled === false ? 'paused' : 'idle');
    return { ...view, activity };
  };
  const enrichRoom = roomItem => {
    const inference_speed = platform.inferenceSpeed?.roomSpeedSummary?.(roomItem.id, { activeSessions }) || null;
    if (roomItem.archived_at) {
      return { ...roomItem, activities: [], tasks: [], work_state: emptyWorkState(), inference_speed };
    }
    const activities = getRoomActivities(roomItem.id);
    const { tasks: fullTasks, ...work_state } = platform.tasks.buildWorkState(roomItem.id, userContext, {
      ...shared,
      activities,
    });
    const tasks = Array.isArray(fullTasks)
      ? fullTasks.filter(t => t && ['active', 'waiting'].includes(t.status)).map(slimTaskSummary)
      : [];
    return { ...roomItem, activities, tasks, work_state, inference_speed };
  };
  // Pre-populate per-room activities once before projectRoom() so attention evaluation and work_state share one scan.
  for (const rawRoom of platform.store.list('rooms')) {
    if (rawRoom && !rawRoom.archivedAt && rawRoom.members?.includes(user.id)) {
      getRoomActivities(rawRoom.id);
    }
  }
  const allRooms = room.rooms(user.id, shared).map(enrichRoom);
  const engines = platform.engines.list();
  const modelSettings = models.summary(catalog, engines.filter(item => item.available));
  const rawOpenIdeas = platform.field?.listIdeas() || [];
  const roomNameById = new Map(allRooms.map(item => [item.id, item.name]));
  const botNameById = new Map(visible.map(bot => [bot.id, bot.name]));
  const openIdeas = rawOpenIdeas.map(idea => ({
    ...idea,
    ...(idea.room_id && roomNameById.has(idea.room_id) ? { source_room_name: roomNameById.get(idea.room_id) } : {}),
    ...(idea.source_bot_id && botNameById.has(idea.source_bot_id) ? { source_bot_name: botNameById.get(idea.source_bot_id) } : {}),
  }));
  return {
    bots: visible.filter(bot => !bot.archivedAt).map(enrichBot),
    archivedBots: visible.filter(bot => Boolean(bot.archivedAt)).map(enrichBot),
    engines: engines.map(item => ({
      ...item,
      stamina: models.engineStaminaSummary?.(item, catalog, modelSettings?.tanks) || null,
    })),
    roles: roleCatalog,
    rooms: allRooms.filter(item => !item.archived_at && !item.shelved_at),
    shelvedRooms: allRooms.filter(item => !item.archived_at && Boolean(item.shelved_at)),
    archivedRooms: allRooms.filter(item => Boolean(item.archived_at)),
    modelSettings,
    onboarding: platform.onboardingState(catalog),
    userProfile: readUserProfile(platform.dataRoot),
    hostExperience: readHostExperience(platform.dataRoot),
    uiPreferences: platform.readUiPreferences(),
    proactiveSettings: platform.nerves?.readProactiveSettings?.() || null,
    openIdeas,
    mandates: platform.cognitionStore?.listMandates?.() || [],
    fieldSummary: {
      active_tensions: (platform.field?.listTensions({ actor: user, platform }) || []).filter(t => !isSurfaceLifecycleTension(t)).length,
      open_ideas: openIdeas.length,
      active_mandates: (platform.cognitionStore?.listMandates?.({ status: 'active' }) || []).length,
    },
    historyEpoch, protocolVersion,
  };
}

function runtimeActivity(platform, room, userContext) {
  const activeSessions = platform.activeSessionRecords();
  const liveConvIds = platform.executions?.liveConversationIds?.() || new Set();
  const allRooms = room.rooms(user.id) || [];
  const activeRooms = [];
  let activeExecutions = 0;
  for (const roomItem of allRooms) {
    if (roomItem.archived_at) continue;
    const activities = platform.runtime?.roomActivities?.(roomItem.id, activeSessions) || [];
    const ws = platform.tasks.buildWorkState(roomItem.id, userContext, { activeSessions, liveConvIds, activities });
    const liveExecs = Array.isArray(ws?.live_executions) ? ws.live_executions : [];
    const isLive = Boolean(ws?.summary?.live || liveExecs.length || activities.length);
    if (isLive) {
      activeExecutions += Math.max(liveExecs.length, activities.length, 1);
      activeRooms.push({
        id: roomItem.id,
        name: roomItem.name || roomItem.id,
        detail: ws?.summary?.title || ws?.summary?.detail || 'Bot 正在执行任务',
      });
    }
  }
  const running = activeRooms.length > 0 || activeSessions.length > 0 || liveConvIds.size > 0;
  return {
    running,
    active_executions: Math.max(activeExecutions, activeSessions.length),
    active_conversations: liveConvIds.size,
    active_rooms: activeRooms,
  };
}

async function stopAll(platform, room) {
  const allRooms = room.rooms(user.id) || [];
  const stoppedRoomIds = [];
  for (const roomItem of allRooms) {
    if (roomItem.archived_at) continue;
    try {
      await platform.stopRoom(roomItem.id, user, { pauseWakeups: false });
      try { platform.cognitionStore?.cancelFollowUpActionsFor?.({ room_id: roomItem.id, reason: 'stop_all' }); } catch {}
      stoppedRoomIds.push(roomItem.id);
    } catch {}
  }
  try { platform.runtime?.reflection?.abortAutonomous?.({ reason: 'stop_all' }); } catch {}
  return { stopped: true, room_ids: stoppedRoomIds };
}

export function routeRuntime({ method, path, userContext }, { platform, room }) {
  if (method === 'GET' && path === '/api/runtime/activity') return runtimeActivity(platform, room, userContext);
  if (method === 'POST' && path === '/api/runtime/stop-all') return stopAll(platform, room);
}

function cognitionOverview(platform, params) {
  const roomFilter = params.get('room') || null;
  const settings = platform.nerves?.readProactiveSettings?.() || {};
  return {
    claims: platform.cognitionStore.listClaims({ room_id: roomFilter }).slice(0, 80),
    work_cases: platform.cognitionStore.listWorkCases({ room_id: roomFilter, limit: 40 }),
    open_questions: platform.cognitionStore.listOpenQuestions({ room_id: roomFilter }).slice(0, 40),
    decisions: platform.cognitionStore.listDecisions({ room_id: roomFilter, limit: 40 }),
    mandates: platform.cognitionStore.listMandates({ room_id: roomFilter }),
    follow_up_actions: platform.cognitionStore.listFollowUpActions?.({ room_id: roomFilter }).slice(0, 40) || [],
    subscriptions: platform.cognitionStore.listSubscriptions?.({ room_id: roomFilter }) || [],
    experiments: platform.attentionScheduler?.listExperiments?.({ roomId: roomFilter }).slice(0, 30) || [],
    budget_ledger: platform.resources?.autonomousBudgetSnapshot?.({ settings }) || null,
    undisplayed_results: platform.cognitionStore.listUndisplayedResults({ user_id: user.id, room_id: roomFilter }),
  };
}

function fieldOverview(platform, params) {
  const roomFilter = params.get('room') || null;
  const includeClosed = params.get('include_closed') === '1';
  const tensions = (platform.field.listTensions({ actor: user, platform, room_id: roomFilter, includeClosed }) || []).filter(t => !isSurfaceLifecycleTension(t));
  const mandates = platform.cognitionStore.listMandates({ room_id: roomFilter });
  const decisions = platform.cognitionStore.listDecisions({ room_id: roomFilter, limit: 100 });
  const followUpActions = platform.cognitionStore.listFollowUpActions?.({
    room_id: roomFilter,
    status: ['pending', 'claimed', 'running', 'waiting_receipt', 'failed_retryable'],
  }) || [];
  const subscriptions = platform.cognitionStore.listSubscriptions?.({ room_id: roomFilter }) || [];
  const allExperiments = platform.attentionScheduler?.listExperiments?.({ roomId: roomFilter }) || [];
  const experiments = allExperiments.slice(0, 20);
  const proactiveSettings = platform.nerves.readProactiveSettings();
  const externalEventTensions = tensions.filter(t =>
    t.domain === 'external.watch' || Boolean(t.meta?.webhook_id) || Boolean(t.meta?.subscription_source_id),
  ).length;
  const followupTensions = tensions.filter(t =>
    Boolean(t.task_id) || (t.domain === 'room.work' && !t.meta?.autonomous_discovery_handoff),
  ).length;
  const discoveryBatches = decisions.filter(d => !d.shadow && d.decision_type === 'discovery').length;
  const autonomousDiscoveries = decisions.filter(d =>
    !d.shadow
    && d.decision_type === 'discovery'
    && Array.isArray(d.chosen_actions)
    && d.chosen_actions.some(a => a?.kind && !['silent', 'abandon'].includes(a.kind)),
  ).length;
  const calibratedDecisions = decisions.filter(d => Array.isArray(d.outcomes) && d.outcomes.length > 0).length;

  return {
    tensions,
    ideas: platform.field.listIdeas({ room_id: roomFilter, includeClosed }),
    mandates,
    follow_up_actions: followUpActions.slice(0, 40),
    subscriptions,
    active_experiments: experiments,
    recent_decisions: decisions.slice(0, 25),
    budget_ledger: platform.resources?.autonomousBudgetSnapshot?.({ settings: proactiveSettings }) || null,
    cognition_summary: {
      work_cases: platform.cognitionStore.listWorkCases({ room_id: roomFilter, limit: 200 }).length,
      open_questions: platform.cognitionStore.listOpenQuestions({ room_id: roomFilter }).length,
      external_event_tensions: externalEventTensions,
      followup_tensions: followupTensions,
      autonomous_discoveries: autonomousDiscoveries,
      discovery_batches: discoveryBatches,
      shadow_decisions: decisions.filter(d => d.shadow === true).length,
      calibrated_decisions: calibratedDecisions,
      pending_actions: followUpActions.length,
      active_experiments: allExperiments.filter(e => ['prepared', 'running', 'preempting', 'unknown_start'].includes(e.status)).length,
      subscriptions: subscriptions.filter(s => s.enabled !== false).length,
      active_mandates: mandates.filter(m => m.status === 'active').length,
    },
    recent_pulse: platform.field.readRecentPulse(),
    wake_stats: platform.deliveries.autonomousWakeStats(),
    proactive_settings: proactiveSettings,
    active_devices: platform.nerves.activeDeviceSummary(),
  };
}

function summonDetail(platform) {
  const nowMs = Date.now();
  const allRooms = new Map(platform.store.list('rooms').map(r => [r.id, r]));
  const allBots = new Map(platform.store.list(botRecords).map(b => [b.id, b]));
  const upcomingReminders = platform.store.list('platform-wakeups')
    .filter(w => w && w.enabled && !w.archived && w.rule?.kind === 'time')
    .map(w => {
      const dueIso = w.next_due || w.rule?.at || null;
      const dueMs = dueIso ? Date.parse(dueIso) : NaN;
      const scopeRoomId = w.rule?.scope?.kind === 'room' ? w.rule.scope.id : null;
      return {
        id: w.id,
        revision: w.revision,
        bot_id: w.bot_id,
        bot_name: allBots.get(w.bot_id)?.name || w.bot_id,
        at: dueIso,
        due_ms: Number.isFinite(dueMs) ? dueMs : Number.MAX_SAFE_INTEGER,
        interval_ms: w.rule?.interval_ms || null,
        note: w.rule?.note || '',
        room_id: scopeRoomId,
        room_name: scopeRoomId ? (allRooms.get(scopeRoomId)?.name || scopeRoomId) : null,
        overdue: Number.isFinite(dueMs) && dueMs < nowMs,
      };
    })
    .sort((a, b) => a.due_ms - b.due_ms)
    .map(({ due_ms, ...rest }) => rest);
  return {
    room_id: summonHubRoomId,
    upcoming_reminders: upcomingReminders,
    surface_preferences: platform.readSurfacePreferences(),
    proactive_settings: platform.nerves.readProactiveSettings(),
  };
}

export function routeActivity({ method, path, params, args, clientId }, { platform, room, mutation, emit }) {
  let match;
  if (path === '/api/ui-preferences') {
    if (method === 'GET') return platform.readUiPreferences();
    if (method === 'PUT' || method === 'PATCH') return platform.writeUiPreferences(args);
  }
  if (path === '/api/proactive-settings') {
    if (method === 'GET') return platform.nerves.readProactiveSettings();
    if (method === 'PUT' || method === 'PATCH') return platform.nerves.writeProactiveSettings(args);
  }
  if (path === '/api/presence/transition' && method === 'POST') {
    return platform.nerves.recordPresenceTransition(args);
  }
  if (path === '/api/delivery/visibility' && method === 'POST') {
    return platform.cognitionStore.recordClientVisibilitySnapshot({
      user_id: user.id,
      device_id: args.device_id || 'web-default',
      room_id: args.room_id || null,
      last_read_seq: args.last_read_seq != null ? Number(args.last_read_seq) : null,
      visible_results: Array.isArray(args.visible_results) ? args.visible_results : [],
    });
  }
  if (path === '/api/mandates') {
    if (method === 'GET') return { items: platform.cognitionStore.listMandates({ status: params.get('status') || null, room_id: params.get('room') || null }) };
    if (method === 'POST') return platform.cognitionStore.createMandateDraft(args, user);
  }
  if ((match = path.match(/^\/api\/mandates\/([^/]+)\/(confirm|pause|resume|revoke)$/)) && method === 'POST') {
    const mandateId = decodeURIComponent(match[1]);
    const action = match[2];
    if (action === 'confirm') return platform.cognitionStore.confirmMandate(mandateId, { version: args.version, actor: user, source_message_id: args.source_message_id || null });
    if (action === 'pause') return platform.attentionScheduler.revokeMandateAndStopExperiments(mandateId, { actor: user, reason: args.reason || 'paused_by_user', pauseOnly: true });
    if (action === 'resume') return platform.cognitionStore.resumeMandate(mandateId, { version: args.version, actor: user });
    if (action === 'revoke') return platform.attentionScheduler.revokeMandateAndStopExperiments(mandateId, { actor: user, reason: args.reason || 'revoked_by_user', pauseOnly: false });
  }
  if (path === '/api/cognition/overview' && method === 'GET') return cognitionOverview(platform, params);
  if ((match = path.match(/^\/api\/cognition\/decisions\/([^/]+)\/outcome$/)) && method === 'POST') {
    return platform.cognitionStore.recordDecisionOutcome(decodeURIComponent(match[1]), args);
  }
  if (path === '/api/field/overview' && method === 'GET') return fieldOverview(platform, params);
  if ((match = path.match(/^\/api\/field\/tensions\/([^/]+)\/dismiss$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    return (async () => {
      const res = platform.field.dismissTension(id, args.revision, user, args.reason || '用户已取消关注');
      try {
        const cancelledActions = platform.cognitionStore?.cancelFollowUpActionsFor?.({ target_id: id, reason: 'tension_dismissed_by_user' }) || [];
        for (const act of cancelledActions) {
          if (!act?.id) continue;
          try { platform.runtime?.reflection?.abortAction?.(act.id, 'tension_dismissed_by_user'); } catch {}
          try { await platform.attentionScheduler?.cancelExperimentsForAction?.(act.id, { reason: 'tension_dismissed_by_user' }); } catch {}
        }
      } catch {}
      return res;
    })();
  }
  if ((match = path.match(/^\/api\/field\/actions\/([^/]+)\/cancel$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    const cancelReason = args.reason || 'cancelled_by_user';
    return (async () => {
      try { platform.runtime?.reflection?.abortAction?.(id, cancelReason); } catch {}
      const updated = platform.cognitionStore?.updateFollowUpAction?.(id, {
        status: 'cancelled',
        retry_reason: cancelReason,
      });
      let stoppedExperiments = [];
      try {
        const stopRes = await platform.attentionScheduler?.cancelExperimentsForAction?.(id, { reason: cancelReason });
        stoppedExperiments = stopRes?.stopped_experiments || [];
      } catch {}
      return {
        ...(updated || { id, status: 'cancelled' }),
        ...(stoppedExperiments.length ? { stopped_experiments: stoppedExperiments } : {}),
      };
    })();
  }
  if ((match = path.match(/^\/api\/field\/ideas\/([^/]+)\/action$/)) && method === 'POST') {
    return runIdeaAction({ platform, room, mutation, clientId }, decodeURIComponent(match[1]), args);
  }
  if ((match = path.match(/^\/api\/messages\/([^/]+)\/card-action$/)) && method === 'POST') {
    return runCardAction({ platform, room, mutation, clientId, emit }, decodeURIComponent(match[1]), args);
  }
  if (method === 'GET' && path === '/api/summon/detail') return summonDetail(platform);
  if ((method === 'DELETE' && path === '/api/summon/preferences')
      || (method === 'POST' && path === '/api/summon/preferences/remove')) {
    const rule = typeof args.rule === 'string' ? args.rule : params.get('rule');
    const res = platform.removeSurfacePreference(rule);
    if (res.removed) emit('host_profile');
    return { ok: true, ...res };
  }
}
