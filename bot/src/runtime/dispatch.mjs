import { randomUUID } from 'node:crypto';
import { workGroup } from '../../../capabilities/platform/session-work.mjs';
import { activeRunStates, botRef, now, recordKey, refKey, runtimeRecords as R, sameRef } from '../storage/runtime-records.mjs';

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
    if (this.fastRead()?.needsFastRead(inbox, bot, route)) {
      const roomId = route.event.space.id;
      if (!fastReadBatches.has(roomId)) fastReadBatches.set(roomId, []);
      fastReadBatches.get(roomId).push(route);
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
    const space = route.event?.type === 'field.activate'
      ? (route.pulse_glance_mode === 'room' && route.event.roomId ? { kind: 'room', id: route.event.roomId } : botRef(bot.id))
      : (route.event.space || botRef(bot.id));
    const related = route.event.ref?.kind === 'conversation' ? route.event.ref : null;
    if (!related && space.kind === 'room' && route.fast_read_decision === 'main' && route.fast_read_track === 'deep') {
      const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
      if (route.fast_read_deep_backend === 'engine' && deepRunner) {
        if (!deepEngineBatches.has(space.id)) deepEngineBatches.set(space.id, []);
        deepEngineBatches.get(space.id).push(route);
        return;
      }
      const key = recordKey(refKey(space), refKey(related), 'deep');
      if (!unassigned.has(key)) unassigned.set(key, { space, related, track: 'deep', routes: [] });
      unassigned.get(key).routes.push(route);
      return;
    }
    const key = recordKey(refKey(space), refKey(related), 'normal');
    if (!unassigned.has(key)) unassigned.set(key, { space, related, track: 'normal', routes: [] });
    unassigned.get(key).routes.push(route);
  }

  enqueueDeepEngine(inbox, bot, deepEngineBatches) {
    if (!deepEngineBatches.size) return;
    const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
    if (!deepRunner) return;
    for (const [roomId, routes] of deepEngineBatches) {
      if (this.platform.isRoomArchived?.(roomId)) {
        this.ledger.discard(inbox, routes, 'cancelled');
        continue;
      }
      if (!this.platform.canReadSpace(botRef(bot.id), { kind: 'room', id: roomId }, { actor: botRef(bot.id) })) {
        this.ledger.discard(inbox, routes, 'access_revoked');
        continue;
      }
      // Wait for any active room main conversation of this bot to settle before launching engine deep turn.
      if (this.jobs.activeRoomMainJob?.(bot.id, roomId)) continue;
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
      if (!this.platform.canReadSpace(botRef(bot.id), { kind: 'room', id: roomId }, { actor: botRef(bot.id) })) {
        this.ledger.discard(inbox, routes, 'access_revoked');
        continue;
      }
      this.fastRead().enqueue(inbox, bot, roomId, routes);
    }
  }

  assignGroup(inbox, bot, { space, routes, related, receiptGroup, track = 'normal' }) {
    if (space.kind === 'room' && this.platform.isRoomArchived?.(space.id)) {
      this.ledger.discard(inbox, routes, 'cancelled');
      return;
    }
    if (space.kind === 'room' && !this.platform.canReadSpace(botRef(bot.id), space, { actor: botRef(bot.id) })) {
      this.ledger.discard(inbox, routes, 'access_revoked');
      return;
    }
    const targetTrack = track === 'deep' ? 'deep' : 'normal';
    const retained = related?.kind === 'conversation' ? inbox.conversation(related.id) : null;
    const conversations = inbox.list(R.conversation, 'space.id', space.id).filter(item =>
      item.kind === 'room' && sameRef(item.space, space) && (item.track || 'normal') === targetTrack);
    const available = conversation => this.controls.conversationActive(conversation);
    let conversation = retained ? (available(retained) ? retained : null) : conversations.reverse().find(available);
    if (!conversation && (retained || conversations.length)) return;
    if (!conversation) {
      conversation = this.controls.register(inbox, inbox.putConversation({
        id: randomUUID(), kind: 'room', space, owner: botRef(bot.id),
        ...(targetTrack === 'deep' ? { track: 'deep' } : {}),
      }));
    }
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
    if (!handlingWork && running?.accepting && !running.signal.aborted && activePendingRoutes.length < 64)
      inbox.associate(running.runId, newRoutes);
    else if (!running && !this.jobs.starting.has(conversation.id) && !inbox.runsInStates(['pending','interrupted','retry'], conversation.id).length) {
      const waitingMainRun = conversation.kind === 'room' && !conversation.session_id
        ? inbox.runsInStates(['waiting'], conversation.id).find(r => !r.receipt_group)
        : null;
      if (waitingMainRun) {
        inbox.associate(waitingMainRun.id, newRoutes);
      } else if (retainedRun) {
        inbox.associate(retainedRun.id, newRoutes);
        inbox.putRun({ id: retainedRun.id, state: 'pending' });
      } else {
        this.startWithCarriedMessages(inbox, conversation, newRoutes);
      }
    }
  }

  startWithCarriedMessages(inbox, conversation, newRoutes) {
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
    inbox.createRun(conversation, combined);
    for (const prior of supersededRuns) inbox.putRun({ id: prior.id, state: 'cancelled' });
  }

  launchReadyRuns(inbox, bot) {
    for (const conversation of inbox.schedulableConversations()) {
      if (conversation.kind === 'material') continue;
      if (!this.controls.registered(conversation)) this.controls.register(inbox, conversation);
      if (this.jobs.active.has(conversation.id) || this.jobs.starting.has(conversation.id)) continue;
      if (!this.controls.conversationActive(conversation)) continue;
      if (conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id) {
        const roomId = conversation.space.id;
        const deepRunner = typeof this.deepEngineRunner === 'function' ? this.deepEngineRunner() : this.deepEngineRunner;
        if (deepRunner?.isActive?.(bot.id, roomId)) continue;
        const peerTrackBusy = [...this.jobs.active.values()].some(j =>
          j.botId === bot.id && j.conversation?.kind === 'room' && !j.conversation?.session_id &&
          j.conversation?.space?.id === roomId && j.conversation?.id !== conversation.id);
        if (peerTrackBusy) continue;
      }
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
          !this.platform.canReadSpace(botRef(bot.id), conversation.space)) {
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
