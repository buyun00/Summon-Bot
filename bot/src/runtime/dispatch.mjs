import { randomUUID } from 'node:crypto';
import { workGroup } from '../../../capabilities/platform/session-work.mjs';
import { activeRunStates, botRef, now, recordKey, refKey, runtimeRecords as R, sameRef } from '../storage/runtime-records.mjs';

const HOT_RUN_REOPEN_WINDOW_MS = 25 * 60_000;

const URGENT_EVENT_TYPES = new Set([
  'goal.gate_reached',
  'goal.gate_approved',
  'task.escalation',
  'task.audit',
  'task.alert',
  'session.alert',
  'execution.revoked',
]);

function routePriority(inbox, route) {
  const ev = route.event || inbox.event(route.event_id);
  if (ev?.type === 'message' && ev.author?.kind === 'user') return 0;
  if (ev && URGENT_EVENT_TYPES.has(ev.type)) return 1;
  return 2;
}

export class DeliveryDispatcher {
  constructor({ platform, jobs, controls, ledger, recovery, launcher, fastRead, pulseGlance, deepTrack = null, deepEngineRunner = null }) {
    this.platform = platform;
    this.jobs = jobs;
    this.controls = controls;
    this.ledger = ledger;
    this.recovery = recovery;
    this.launcher = launcher;
    this.fastRead = fastRead;
    this.pulseGlance = pulseGlance;
    this.deepTrack = deepTrack;
    this.deepEngineRunner = deepEngineRunner;
  }

  async dispatch(inbox, bot) {
    this.ledger.reconcileOrphanRoutes(inbox);
    const snapshot = inbox.pending();
    const settled = new Set(snapshot.filter(route =>
      this.ledger.settledProgress(inbox, route) || this.ledger.deadWaitRoute(inbox, route) || this.ledger.deadPiInputRoute(inbox, route) ||
      (!route.wait_id && route.event.type !== 'pi.input' && route.run_id && inbox.run(route.run_id)?.state === 'stopped')));
    if (settled.size) this.ledger.discard(inbox, [...settled], 'cancelled');
    const pending = snapshot.filter(route => !settled.has(route));
    const unassigned = new Map();
    const fastReadBatches = new Map();
    const deepEngineBatches = new Map();
    for (const route of pending) this.classifyRoute(inbox, bot, route, unassigned, fastReadBatches, deepEngineBatches);
    this.enqueueFastRead(inbox, bot, fastReadBatches);
    this.enqueueDeepEngine(inbox, bot, deepEngineBatches);
    for (const group of unassigned.values()) this.assignGroup(inbox, bot, group);
    this.launchReadyRuns(inbox, bot);
  }

  classifyRoute(inbox, bot, route, unassigned, fastReadBatches, deepEngineBatches) {
    if (route.run_id) return;
    if (!route.wait_id && route.event.type === 'message' && route.event.space?.kind === 'room' &&
        route.event.fallback_reason !== 'host_manual_fallback' &&
        !route.match_sources?.some(source => source.kind === 'unanswered_fallback')) {
      const observation = this.platform.deliveries.roomObservation(bot.id, route.event.space.id);
      if (observation && route.event.sequence <= (observation.through?.sequence ?? 0) &&
          route.match_sources?.some(source => source.kind === 'room_base')) {
        if (route.event.sequence > observation.start_sequence) {
          this.ledger.discard(inbox, [route], 'processed');
          return;
        }
        if (route.match_sources.every(source => source.kind === 'room_base')) {
          this.ledger.discard(inbox, [route], 'cancelled');
          return;
        }
      }
    }
    if (!route.wait_id && route.event.type === 'call.receipt') {
      const returns = inbox.list(R.route, 'event_id', route.event_id).filter(item => item.wait_id);
      if (returns.some(item => item.state === 'pending')) return;
      if (returns.length) {
        this.ledger.discard(inbox, [route], returns.some(item => item.state === 'processed') ? 'processed' : 'access_revoked');
        return;
      }
      if (this.controls.targetPaused(route.event.target)) return;
    }
    if (route.wait_id) {
      this.routeReturn(inbox, bot, route, unassigned);
      return;
    }
    if (this.pulseGlance()?.needsPulseGlance(route)) {
      this.pulseGlance().enqueue(inbox, bot, route);
      return;
    }
    if (!route.wait_id && route.event.type === 'message' && route.event.space?.kind === 'room' &&
        route.event.fallback_reason !== 'host_manual_fallback') {
      const existingReply = this.ledger.findCompletedRoomReply(bot.id, route.event.space.id, route.event_id);
      if (existingReply) {
        const { event: _event, ...stored } = route;
        inbox.store.putRecord(R.route, { ...stored, state: 'processed', processed_at: now(), public_reply: existingReply });
        this.ledger.consumeDeliveries(inbox, [route.event_id]);
        return;
      }
    }
    if (this.fastRead()?.needsFastRead(inbox, bot, route)) {
      const roomId = route.event.space.id;
      const bypassed = !fastReadBatches.has(roomId)
        ? this.fastRead().tryDirectBypass?.(inbox, bot, route)
        : null;
      if (bypassed) {
        route = bypassed;
      } else {
        if (!fastReadBatches.has(roomId)) fastReadBatches.set(roomId, []);
        fastReadBatches.get(roomId).push(route);
        return;
      }
    }
    const space = route.event?.type === 'field.activate'
      ? (route.pulse_glance_mode === 'room' && route.event.roomId ? { kind: 'room', id: route.event.roomId } : botRef(bot.id))
      : (route.event.space || botRef(bot.id));
    const related = route.event.ref?.kind === 'conversation' ? route.event.ref : null;
    // #5 & #6: True order-independent multi-target fan-out — allocate a distinct secondary R.route for ANY target after primaryAssigned
    // (including when [progress, main] puts main second!), and keep research vs main deep-engine batches separated!
    const pushDeepBatch = (roomIdKey, modeKey, item) => {
      const bKey = `${roomIdKey}:${modeKey}`;
      if (!deepEngineBatches.has(bKey)) deepEngineBatches.set(bKey, { roomId: roomIdKey, routes: [] });
      deepEngineBatches.get(bKey).routes.push(item);
    };
    const normalizeWorkMatterKey = (kind, rawKey) => {
      if (kind === 'team_management') return 'default';
      if (kind === 'progress') {
        const candidate = String(rawKey || '').trim().toLowerCase();
        if (candidate && candidate !== 'default' && space.kind === 'room') {
          const liveTasks = (this.platform.tasks?.rawForRoom?.(space.id) || []).filter(t => ['active', 'waiting'].includes(t.status));
          const matched = liveTasks.find(t => {
            const id = String(t.id || '').toLowerCase();
            return id === candidate || (candidate.length >= 6 && id.startsWith(candidate));
          });
          if (matched?.id) return String(matched.id).slice(0, 8);
        }
        return 'default';
      }
      return String(rawKey || 'default').trim().slice(0, 48) || 'default';
    };
    const allocateSecondaryRoute = (targetTo, matterKey, tgt, siblingTargets = []) => {
      const fanoutId = recordKey('fanout', route.id, targetTo, matterKey || 'main');
      const existingFanout = inbox.store.getRecord(R.route, fanoutId);
      if (existingFanout) return null;
      const { event: _ev, ...storedBase } = route;
      const allowTargetElevation = targetTo === 'main' || targetTo === 'research';
      const fanoutRecord = {
        ...storedBase,
        id: fanoutId,
        state: 'pending',
        run_id: null,
        fast_read_decision: 'main',
        fast_read_work_kind: targetTo === 'main' ? null : targetTo,
        fast_read_matter_key: targetTo === 'main' ? null : (matterKey || 'default'),
        fast_read_track: allowTargetElevation ? storedBase.fast_read_track : 'normal',
        fast_read_deep_backend: targetTo === 'research' ? storedBase.fast_read_deep_backend : (allowTargetElevation && storedBase.fast_read_track === 'deep' ? 'chat' : null),
        elevated_effort: allowTargetElevation ? storedBase.elevated_effort : null,
        fast_read_targets: [tgt],
        ...(siblingTargets.length ? { sibling_work_targets: siblingTargets } : {}),
        secondary_fanout_of: route.id,
      };
      inbox.store.putRecord(R.route, fanoutRecord);
      return { ...fanoutRecord, event: route.event };
    };
    const isFocusRoom = space.kind === 'room' && this.platform.store?.get?.('rooms', space.id)?.room_lifecycle === 'focus';
    const rawTargets = !related && space.kind === 'room' && Array.isArray(route.fast_read_targets)
      ? route.fast_read_targets
          .filter(t => t && ['wake', 'hint', 'interrupt'].includes(t.action))
          .map(t => (isFocusRoom && t.to === 'team_management' ? { ...t, to: 'main' } : t))
      : [];
    if (rawTargets.length > 0) {
      const uniqueTargetKinds = [...new Set(rawTargets.map(t => t.to).filter(Boolean))];
      const dispatchedKeys = new Set();
      let primaryAssigned = false;
      for (const tgt of rawTargets) {
        const siblingTargets = uniqueTargetKinds.filter(k => k !== tgt.to);
        if (tgt.to === 'main') {
          if (dispatchedKeys.has('main')) continue;
          dispatchedKeys.add('main');
          let mainEntry = { ...route, fast_read_work_kind: null, ...(siblingTargets.length ? { sibling_work_targets: siblingTargets } : {}) };
          if (primaryAssigned) {
            const secondary = allocateSecondaryRoute('main', null, tgt, siblingTargets);
            if (!secondary) continue;
            mainEntry = secondary;
          } else if (siblingTargets.length) {
            const { event: _ev, ...storedPrimary } = route;
            inbox.store.putRecord(R.route, { ...storedPrimary, fast_read_work_kind: null, sibling_work_targets: siblingTargets });
          }
          // Core main conversation NEVER gets hijacked to deepEngineRunner; deep elevation happens in-place inside main!
          const key = recordKey(refKey(space), refKey(related), 'main');
          if (!unassigned.has(key)) unassigned.set(key, { space, related, track: 'normal', routes: [] });
          unassigned.get(key).routes.push(mainEntry);
          primaryAssigned = true;
        } else if (['team_management', 'progress', 'research'].includes(tgt.to)) {
          const matterKey = normalizeWorkMatterKey(tgt.to, tgt.matter_key || route.fast_read_matter_key);
          const targetDedup = `${tgt.to}:${matterKey}`;
          if (dispatchedKeys.has(targetDedup)) continue;
          dispatchedKeys.add(targetDedup);
          let routedEntry = {
            ...route,
            fast_read_work_kind: tgt.to,
            fast_read_matter_key: matterKey,
            ...(siblingTargets.length ? { sibling_work_targets: siblingTargets } : {}),
          };
          if (primaryAssigned) {
            const secondary = allocateSecondaryRoute(tgt.to, matterKey, tgt, siblingTargets);
            if (!secondary) continue;
            routedEntry = secondary;
          } else if (siblingTargets.length) {
            const { event: _ev, ...storedPrimary } = route;
            inbox.store.putRecord(R.route, {
              ...storedPrimary,
              fast_read_work_kind: tgt.to,
              fast_read_matter_key: matterKey,
              sibling_work_targets: siblingTargets,
            });
          }
          if (tgt.to === 'research' && route.fast_read_deep_backend === 'engine') {
            const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
            if (deepRunner) {
              pushDeepBatch(space.id, 'research', routedEntry);
              primaryAssigned = true;
              continue;
            }
          }
          const key = recordKey(refKey(space), 'work', tgt.to, matterKey);
          if (!unassigned.has(key)) unassigned.set(key, { space, related, workKind: tgt.to, matterKey, routes: [] });
          unassigned.get(key).routes.push(routedEntry);
          primaryAssigned = true;
        }
      }
      if (primaryAssigned) return;
    }
    // P2: Single work_kind fallback when targets[] was not supplied
    const rawWorkKind = !related && space.kind === 'room' && typeof route.fast_read_work_kind === 'string' && ['team_management', 'progress', 'research'].includes(route.fast_read_work_kind)
      ? route.fast_read_work_kind
      : null;
    const workKind = isFocusRoom && rawWorkKind === 'team_management' ? null : rawWorkKind;
    if (workKind) {
      const matterKey = normalizeWorkMatterKey(workKind, route.fast_read_matter_key);
      if (workKind === 'research' && route.fast_read_deep_backend === 'engine') {
        const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
        if (deepRunner) {
          pushDeepBatch(space.id, 'research', route);
          return;
        }
      }
      const key = recordKey(refKey(space), 'work', workKind, matterKey);
      if (!unassigned.has(key)) unassigned.set(key, { space, related, workKind, matterKey, routes: [] });
      unassigned.get(key).routes.push(route);
      return;
    }
    // P2: Unified core main conversation per (bot, room) — raising reasoning/model depth continues the SAME conversation!
    // deep_engine runs EXCLUSIVELY for explicit `research` work targets (never hijacks `main`).
    const key = recordKey(refKey(space), refKey(related), 'main');
    if (!unassigned.has(key)) unassigned.set(key, { space, related, track: 'normal', routes: [] });
    unassigned.get(key).routes.push(route);
  }

  enqueueDeepEngine(inbox, bot, deepEngineBatches) {
    if (!deepEngineBatches.size) return;
    const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
    if (!deepRunner) return;
    for (const entry of deepEngineBatches.values()) {
      const { roomId, routes } = entry;
      if (this.platform.isRoomArchived?.(roomId)) {
        this.ledger.discard(inbox, routes, 'cancelled');
        continue;
      }
      const canJoin = this.platform.canParticipateInSpace
        ? this.platform.canParticipateInSpace(botRef(bot.id), { kind: 'room', id: roomId }, { requireUnarchived: true })
        : this.platform.canReadSpace(botRef(bot.id), { kind: 'room', id: roomId });
      if (!canJoin) {
        this.ledger.discard(inbox, routes, 'access_revoked');
        continue;
      }
      // Read-only research engine runs in parallel with core main without waiting for main to finish.
      deepRunner.enqueue(inbox, bot, roomId, routes);
    }
  }

  routeReturn(inbox, bot, route, unassigned) {
    if (!this.ledger.routeReady(inbox, route)) return;
    const wait = inbox.wait(route.wait_id);
    if (wait && inbox.canReturnToOwner(wait)) {
      inbox.associate(wait.run_id, [route]);
      return;
    }
    const targetConversation = route.conversation_id ? inbox.conversation(route.conversation_id) : null;
    if (!targetConversation) return;
    const space = targetConversation.space || route.event.space || botRef(bot.id);
    const related = { kind: 'conversation', id: targetConversation.id };
    const target = inbox.wait(route.wait_id)?.target;
    const session = target?.kind === 'session' && this.platform.executions.record(target);
    const receiptGroup = session ? workGroup(session) : recordKey(route.event.call_id);
    const key = recordKey(refKey(space), refKey(related), receiptGroup);
    if (!unassigned.has(key)) unassigned.set(key, { space, related, receiptGroup, routes: [] });
    unassigned.get(key).routes.push(route);
  }

  enqueueFastRead(inbox, bot, fastReadBatches) {
    for (const [roomId, routes] of fastReadBatches) {
      if (this.platform.isRoomArchived?.(roomId)) {
        this.ledger.discard(inbox, routes, 'cancelled');
        continue;
      }
      const canJoin = this.platform.canParticipateInSpace
        ? this.platform.canParticipateInSpace(botRef(bot.id), { kind: 'room', id: roomId }, { requireUnarchived: true })
        : this.platform.canReadSpace(botRef(bot.id), { kind: 'room', id: roomId });
      if (!canJoin) {
        this.ledger.discard(inbox, routes, 'access_revoked');
        continue;
      }
      this.fastRead().enqueue(inbox, bot, roomId, routes);
    }
  }

  assignGroup(inbox, bot, { space, routes, related, receiptGroup, track = 'normal', workKind = null, matterKey = null }) {
    if (space.kind === 'room' && this.platform.isRoomArchived?.(space.id)) {
      this.ledger.discard(inbox, routes, 'cancelled');
      return;
    }
    if (space.kind === 'room' && !(this.platform.canParticipateInSpace
        ? this.platform.canParticipateInSpace(botRef(bot.id), space, { requireUnarchived: true })
        : this.platform.canReadSpace(botRef(bot.id), space))) {
      this.ledger.discard(inbox, routes, 'access_revoked');
      return;
    }
    const retained = related?.kind === 'conversation' ? inbox.conversation(related.id) : null;
    const conversations = inbox.list(R.conversation, 'space.id', space.id).filter(item => {
      if (item.kind !== 'room' || !sameRef(item.space, space)) return false;
      if (workKind) return item.work_kind === workKind && (item.matter_key || 'default') === (matterKey || 'default');
      // Unified core main conversation: exclude work sub-conversations and legacy split deep-track conversations
      return !item.work_kind && (item.track || 'normal') === 'normal';
    });
    const available = conversation => this.controls.conversationActive(conversation);
    let conversation = retained ? (available(retained) ? retained : null) : conversations.reverse().find(available);
    if (!conversation && (retained || conversations.length)) return;
    if (!conversation) {
      conversation = this.controls.register(inbox, inbox.putConversation({
        id: randomUUID(), kind: 'room', space, owner: botRef(bot.id),
        ...(workKind ? { work_kind: workKind, matter_key: matterKey || 'default' } : {}),
      }));
    }
    // Only core main and research elevate reasoning depth; team_management and progress stay on standard effort.
    const allowElevation = !workKind || workKind === 'research';
    const wantsDeepElevation = allowElevation && routes.some(r => r?.fast_read_track === 'deep' || r?.elevated_deep === true);
    const requestedEffort = allowElevation
      ? (routes.find(r => typeof r?.elevated_effort === 'string' && r.elevated_effort)?.elevated_effort || null)
      : null;
    const elevationPatch = {
      ...(wantsDeepElevation ? { elevated_deep: true } : {}),
      ...(requestedEffort ? { requested_effort: requestedEffort } : {}),
    };
    const prioritized = routes
      .map((route, index) => ({ route, index, priority: routePriority(inbox, route) }))
      .sort((left, right) => left.priority - right.priority || left.index - right.index)
      .map(item => item.route);
    const newRoutes = prioritized.slice(0, 32);
    if (receiptGroup) {
      const acceptance = inbox.runsInStates([...activeRunStates], conversation.id).find(run => run.receipt_group === receiptGroup);
      if (acceptance) inbox.associate(acceptance.id, newRoutes);
      else inbox.createRun(conversation, newRoutes, { receipt_group: receiptGroup });
      return;
    }
    const running = this.jobs.active.get(conversation.id);
    const retainedRun = conversation.kind !== 'room' && inbox.runsInStates(['suspended'], conversation.id)[0];
    const activePendingRoutes = running ? inbox.pending().filter(r => r.run_id === running.runId) : [];
    const handlingWork = running && conversation.kind === 'room' && (
      inbox.run(running.runId).receipt_group ||
      running.cycleOpenedSession === true ||
      activePendingRoutes.some(r => r.event?.type === 'call.receipt')
    );
    if (!handlingWork && running?.accepting && !running.signal.aborted && activePendingRoutes.length < 64) {
      inbox.associate(running.runId, newRoutes);
      if (Object.keys(elevationPatch).length) inbox.putRun({ id: running.runId, ...elevationPatch });
    } else if (!running && !this.jobs.starting.has(conversation.id) && !inbox.runsInStates(['pending','interrupted','retry'], conversation.id).length) {
      const waitingMainRun = conversation.kind === 'room' && !conversation.session_id
        ? inbox.runsInStates(['waiting'], conversation.id).find(r => !r.receipt_group)
        : null;
      const hotCompletedRun = (!waitingMainRun && !retainedRun)
        ? this.findHotCompletedRun(inbox, bot, conversation, { wantsDeepElevation, requestedEffort })
        : null;
      if (waitingMainRun) {
        inbox.associate(waitingMainRun.id, newRoutes);
        if (Object.keys(elevationPatch).length) inbox.putRun({ id: waitingMainRun.id, ...elevationPatch });
      } else if (retainedRun) {
        inbox.associate(retainedRun.id, newRoutes);
        inbox.putRun({ id: retainedRun.id, state: 'pending', ...elevationPatch });
      } else if (hotCompletedRun) {
        inbox.store.transaction(() => {
          const liveRouteIds = (hotCompletedRun.route_ids || []).filter(rid => Boolean(inbox.store.getRecord(R.route, rid)));
          const processedSet = new Set(hotCompletedRun.processed_event_ids || []);
          const remainingPending = (hotCompletedRun.pending_event_ids || []).filter(eid => !processedSet.has(eid));
          inbox.putRun({
            id: hotCompletedRun.id,
            state: 'pending',
            route_ids: liveRouteIds,
            pending_event_ids: remainingPending,
            result: null,
            retry_at: null,
            error: null,
            model_outcome: null,
            model_outcome_uses_view: null,
            ...elevationPatch,
          });
          inbox.associate(hotCompletedRun.id, newRoutes);
        });
      } else {
        this.startWithCarriedMessages(inbox, conversation, newRoutes, { elevatedDeep: wantsDeepElevation, requestedEffort });
      }
    }
  }

  findHotCompletedRun(inbox, bot, conversation, { wantsDeepElevation = false, requestedEffort = null } = {}) {
    if (conversation.kind !== 'room' || conversation.session_id || conversation.work_kind) return null;
    if (wantsDeepElevation || requestedEffort) return null;
    const hasCarryableSuspended = inbox.runsInStates(['suspended'], conversation.id)
      .some(prior => prior.error?.code === 'model_response_incomplete' && !inbox.hasOpenWaits(prior.id));
    if (hasCarryableSuspended) return null;
    const latest = inbox.latestRun?.(conversation.id, true);
    if (!latest || !this.launcher?.factory?.canHotReopenRun) return null;
    return this.launcher.factory.canHotReopenRun(inbox, bot, conversation, latest, { maxWindowMs: HOT_RUN_REOPEN_WINDOW_MS })
      ? latest
      : null;
  }

  startWithCarriedMessages(inbox, conversation, newRoutes, { elevatedDeep = false, requestedEffort = null } = {}) {
    const carried = [];
    const supersededRuns = [];
    if (conversation.kind === 'room') {
      for (const prior of inbox.runsInStates(['suspended'], conversation.id)) {
        if (prior.error?.code !== 'model_response_incomplete' || inbox.hasOpenWaits(prior.id)) continue;
        const priorPending = prior.route_ids
          .map(id => inbox.store.getRecord(R.route, id))
          .filter(route => route?.state === 'pending' && !route.wait_id && inbox.event(route.event_id)?.type === 'message');
        if (priorPending.length) {
          carried.push(...priorPending);
          supersededRuns.push(prior);
        }
      }
    }
    const combined = [...carried, ...newRoutes].filter((route, index, all) =>
      all.findIndex(other => other.id === route.id) === index);
    const runExtra = {
      ...(elevatedDeep ? { elevated_deep: true } : {}),
      ...(requestedEffort ? { requested_effort: requestedEffort } : {}),
    };
    inbox.createRun(conversation, combined, runExtra);
    for (const prior of supersededRuns) inbox.putRun({ id: prior.id, state: 'cancelled' });
  }

  launchReadyRuns(inbox, bot) {
    for (const conversation of inbox.schedulableConversations()) {
      if (conversation.kind === 'material') continue;
      if (!this.controls.registered(conversation)) this.controls.register(inbox, conversation);
      if (this.jobs.active.has(conversation.id) || this.jobs.starting.has(conversation.id)) continue;
      if (!this.controls.conversationActive(conversation)) continue;
      // Core main conversation and read-only research engine run independently without blocking each other.
      this.recovery.resumeAuthorizedRuns(inbox, conversation, bot);
      let runs = inbox.runsInStates([...activeRunStates], conversation.id);
      if (runs.length && conversation.kind === 'room' && conversation.space?.kind === 'room' &&
          this.platform.isRoomArchived?.(conversation.space.id)) {
        for (const run of runs) {
          inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'room_archived', message: 'Room is archived' } });
          this.ledger.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'cancelled');
        }
        continue;
      }
      if (runs.length && conversation.kind === 'room' && conversation.space?.kind === 'room' &&
          !(this.platform.canParticipateInSpace
            ? this.platform.canParticipateInSpace(botRef(bot.id), conversation.space, { requireUnarchived: true })
            : this.platform.canReadSpace(botRef(bot.id), conversation.space))) {
        for (const run of runs) {
          inbox.putRun({ id: run.id, state: 'access_revoked' });
          this.ledger.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'access_revoked');
        }
        continue;
      }
      runs = runs.filter(run => !run.retry_at || Date.parse(run.retry_at) <= Date.now());
      const eligible = runs.find(run => run.state === 'waiting' && this.ledger.waitReady(inbox, run));
      let run = eligible || runs.find(run => run.state !== 'waiting');
      if (run && run.state === 'pending' && !run.receipt_group && !inbox.hasOpenWaits(run.id) &&
          conversation.kind === 'room' && Array.isArray(run.pending_event_ids) && run.pending_event_ids.length) {
        const pendingRoutes = inbox.pending().filter(route => route.run_id === run.id);
        const messageOnly = pendingRoutes.length > 0 && pendingRoutes.every(route => !route.wait_id && inbox.event(route.event_id)?.type === 'message');
        if (messageOnly && inbox.alreadyProcessed(run)) {
          inbox.putRun({ id: run.id, state: 'cancelled' });
          this.ledger.discard(inbox, pendingRoutes, 'processed');
          continue;
        }
      }
      if (!run) continue;
      this.launcher.launch(inbox, conversation, inbox.run(run.id), bot);
    }
  }
}
