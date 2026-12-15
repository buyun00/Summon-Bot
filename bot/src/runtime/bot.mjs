import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { assertInstallationWritable, readInstallationState } from '../../../scripts/installation/installation-state.mjs';
import { inspectServiceLock } from '../../../scripts/installation/service-lock.mjs';
import { botStateDbPath, readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { tools } from '../../../capabilities/platform/contract.mjs';
import { waitRecords } from '../../../capabilities/platform/calls.mjs';
import { BotStore } from '../storage/store.mjs';
import { Inbox } from '../storage/inbox.mjs';
import { executionRef, now, recordKey, runtimeFailure, runtimeRecords as R, terminalCallStates, botRef, sessionRef, activeRunStates, cleanError } from '../storage/runtime-records.mjs';
import { BotEngine } from '../agent/engine.mjs';
import { bindModel } from '../agent/model.mjs';
import { connectionPath } from '../agent/connections.mjs';
import { UsageLedger } from '../agent/usage.mjs';
import { createRedactor } from './config.mjs';
import { describeToolActivity } from './tool-activity.mjs';
import { FastReadRuntime } from './fast-read.mjs';
import { PulseGlanceRuntime } from './pulse-glance.mjs';
import { ReflectionRuntime } from './reflection-runtime.mjs';
import { TaskObserver } from './task-observer.mjs';
import { RoomDreamer } from './room-dreamer.mjs';
import * as runContext from '../context/run-context.mjs';
import * as conversationInspection from './conversation-inspection.mjs';
import * as roomPresence from './room-presence.mjs';
import * as sessionInput from './session-input.mjs';

import * as deliveryDispatch from './dispatch.mjs';

const conversationRef = executionRef;

export class BotRuntime {
  constructor({ dataRoot, model = { connectionStore: connectionPath(dataRoot) }, platform, emit = () => {}, releaseRoot, clean = null }) {
    this.dataRoot = resolve(dataRoot);
    this.releaseRoot = releaseRoot || platform.releaseRoot;
    this.model = model;
    this.platform = platform;
    this.emit = emit;
    this.clean = typeof clean === 'function' ? clean : createRedactor({ model, configDir: join(this.dataRoot, 'config') });
    this.inboxes = new Map();
    this.deliveryCheckpoints = new WeakMap();
    this.platformChanges = platform.store.db.prepare('SELECT total_changes() AS local,data_version AS external FROM pragma_data_version');
    this.active = new Map();
    this.liveActivities = new Map();
    this.conversationActivities = new Map();
    this.starting = new Map();
    this.opening = new Map();
    this.recoveringInputs = new Map();
    this.missingRecoveryInboxes = new Set();
    this.draining = false;
    this.closed = false;
    this.pi = { start: options => this.startPi(options), inspect: (session, options) => this.inspectPi(session, options),
      submit: options => this.submitInput(options, true), stop: ({ session, suppressReceipt = false }) => this.stopConversation(session.conversation_id || session.id, { suppressReceipt }) };
  }

  async initialize() {
    await assertInstallationWritable(this.dataRoot, this.releaseRoot);
    try { this.usage = new UsageLedger(join(this.dataRoot, 'usage.sqlite')); }
    catch { console.error('The local usage report is unavailable'); }
    this.engine = new BotEngine({ model: this.model, platform: this.platform, usage: this.usage,
      toolSpecs: tools, emit: this.emit, clean: this.clean, reportUsageError: () => {
        this.usageIncomplete = true;
        this.emit('engine.usage_unavailable');
      } });
    this.fastRead = new FastReadRuntime(this);
    this.pulseGlance = new PulseGlanceRuntime(this);
    this.reflection = new ReflectionRuntime(this);
    this.disambiguateGateRelease = opts => this.reflection.disambiguateGateRelease(opts);
    this.taskObserver = new TaskObserver(this);
    this.roomDreamer = new RoomDreamer(this);
    this.roomDreamer.start();
    const submissions = this.platform.executions.pendingPiSubmissions();
    if (submissions.length) {
      try { this.ownsGateway = (await inspectServiceLock(this.dataRoot, 'gateway'))?.pid === process.pid; }
      catch { this.ownsGateway = false; }
    }
    for (const item of submissions) {
      this.recoveringInputs.set(item.call_id, { ...item, writer_finished: this.inputWriterFinished(item.writer_pid) });
    }
    const recoveringBots = new Set(submissions.map(item => item.bot_id));
    for (const bot of this.platform.manager.list()) {
      try {
        const inbox = await this.inbox(bot.id, { create: false });
        if (!inbox && recoveringBots.has(bot.id)) this.missingRecoveryInboxes.add(bot.id);
      }
      catch (error) {
        if (error.code !== 'bot_inbox_unavailable') throw error;
        this.emit('engine.inbox_unavailable', { bot_id: bot.id });
      }
    }
    this.recoverInputs();
    this.reconcileOrphanPiSessions();
    this.interval = setInterval(() => this.wake(), 1000);
    this.interval.unref();
    this.wake();
    return this;
  }

  async inbox(botId, { create = true } = {}) {
    const existing = this.inboxes.get(botId);
    if (existing) return existing;
    if (this.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closed', 503);
    if (this.opening.has(botId)) {
      const pending = await this.opening.get(botId);
      return pending || (create ? this.inbox(botId) : null);
    }
    const opening = this.open(boxId(botId), create);
    this.opening.set(botId, opening);
    try { return await opening; } finally { this.opening.delete(botId); }
  }

  async open(botId, create) {
    const state = await readInstallationState(this.dataRoot);
    if (state?.phase === 'prepared' || state?.phase === 'draining') {
      if (state.intake_closed) throw runtimeFailure('updating', 'Installation is no longer accepting events', 503);
    } else await assertInstallationWritable(this.dataRoot, this.releaseRoot);
    const file = botStateDbPath(this.dataRoot, botId);
    let inbox, store;
    try {
      if (!create) {
        try { await stat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      } else {
        await mkdir(dirname(file), { recursive: true });
      }
      store = new BotStore(file);
      const resolvePlatformEvent = eventId => {
        const ev = this.platform.store.get('platform-events', eventId);
        if (ev) return ev;
        const msg = this.platform.room?.getMessage?.(eventId);
        return msg ? this.platform.room.messageEventFor(msg) : null;
      };
      inbox = new Inbox(store, botId, { resolvePlatformEvent });
      store.transaction(() => {
        for (const run of inbox.list(R.run, 'state', 'running')) inbox.putRun({ id: run.id, state: 'interrupted' });
        for (const conversation of store.listRecords(R.conversation)) this.syncConversationControl(inbox, conversation);
        this.reconcileReturnWaits(inbox);
      });
    } catch (error) {
      try { store?.close(); } catch {}
      throw Object.assign(runtimeFailure('bot_inbox_unavailable', 'The Bot inbox could not be opened', 503), { cause: error });
    }
    this.inboxes.set(botId, inbox);
    try { this.usage?.recoverBot(botId); }
    catch {
      this.usageRecoveryFailed = true;
      this.emit('engine.usage_unavailable', { bot_id: botId });
    }
    return inbox;
  }

  reconcileReturnWaits(inbox) {
    const owners = new Set();
    for (const wait of inbox.list(R.wait, 'status', 'waiting')) {
      const published = this.platform.store.get(waitRecords, wait.id);
      if (!published || published.bot_id !== inbox.botId || published.run_id !== wait.run_id ||
          published.call_id !== wait.call_id || published.conversation_id !== wait.conversation_id ||
          inbox.run(wait.run_id)?.conversation_id !== wait.conversation_id) continue;
      if (published.status === 'pending_delivery') {
        this.platform.deliveries.resumeAwaitedReceipt(published);
      } else if (published.status === 'inline') {
        inbox.store.putRecord(R.wait, { ...wait, status: 'inline', result_position: published.result_position });
        owners.add(wait.run_id);
      } else if (published.status === 'access_revoked' && published.latest_event_id === wait.latest_event_id) {
        const route = inbox.store.getRecord(R.route, recordKey(published.latest_event_id, wait.id));
        if (route?.state === 'access_revoked') {
          inbox.settleWait(route, route.state);
          owners.add(wait.run_id);
        }
      }
    }
    for (const id of owners) {
      const run = inbox.run(id);
      const conversation = inbox.conversation(run.conversation_id);
      if (run.state !== 'waiting' || !run.result || !['room', 'pi'].includes(conversation?.kind) || inbox.hasOpenWaits(id) ||
          run.route_ids.some(route => inbox.store.getRecord(R.route, route)?.state === 'pending')) continue;
      inbox.putRun({ id, state: 'completed' });
      this.stageInputs(inbox, conversation, id, 'completed', run.result);
      inbox.cleanupTerminalRun(run.conversation_id, id);
    }
  }

  reconcileOrphanPiSessions() {
    const activeSessions = this.platform.activeSessionRecords?.() || [];
    for (const session of activeSessions) {
      if (session.engine !== 'pi') continue;
      const botId = session.execution_actor?.id || session.bot_id;
      const inbox = botId ? this.inboxes.get(botId) : null;
      if (!inbox) continue;
      const convId = session.conversation_id || session.id;
      const conversation = inbox.conversation(convId) || null;
      const activeRuns = conversation ? inbox.runsInStates([...activeRunStates], conversation.id) : [];
      const isLiveRun = run => {
        if (run.state !== 'waiting') return true;
        if (inbox.hasOpenWaits(run.id)) return true;
        return (run.route_ids || []).some(routeId => inbox.store.getRecord(R.route, routeId)?.state === 'pending');
      };
      if (conversation && activeRuns.length) {
        const hollowWaiting = activeRuns.filter(run => run.state === 'waiting' && !isLiveRun(run));
        if (hollowWaiting.length) {
          inbox.store.transaction(() => {
            for (const run of hollowWaiting) {
              inbox.putRun({ id: run.id, state: run.result ? 'completed' : 'stopped' });
              inbox.cleanupTerminalRun(run.conversation_id, run.id);
            }
          });
        }
      }
      if (activeRuns.some(isLiveRun)) continue;

      if (conversation) {
        const danglingInputs = inbox.list(R.input, 'conversation_id', conversation.id)
          .filter(inp => !terminalCallStates.has(inp.status) || inp.status === 'unknown');
        if (danglingInputs.length) {
          inbox.store.transaction(() => {
            for (const inp of danglingInputs) {
              inbox.store.putRecord(R.input, { ...inp, status: 'failed', receipt_pending: 'saved', queued_receipts: undefined });
            }
          });
        }
      }

      const hasOpenChildren = (this.platform.executions?.openChildren?.(session.id) || []).length > 0;
      const safeToDisconnect = !hasOpenChildren;
      const errorText = '后台服务重启或异常中断后该 Pi 会话已无活跃任务，可按需用 send_input(kind:"next") 续跑或另开新会话。';
      const ts = now();
      const latestCall = session.latest_call_id ? this.platform.store.get('platform-calls', session.latest_call_id) : null;
      if (latestCall && (!terminalCallStates.has(latestCall.status) || latestCall.status === 'unknown')) {
        try {
          this.platform.recordReceipt(latestCall.id, {
            status: 'failed',
            code: 'interrupted_by_restart',
            safe_to_disconnect: safeToDisconnect,
            can_steer: false,
            can_continue: true,
            error: errorText,
            position: recordKey('pi', latestCall.id, 'recovered:orphan'),
          }, session.id);
        } catch {}
      }
      const refreshed = this.platform.store.get('platform-sessions', session.id);
      if (refreshed && this.platform.isActiveSession(refreshed)) {
        this.platform.store.save('platform-sessions', {
          id: session.id,
          status: 'failed',
          live_progress: null,
          pending_input: [],
          can_steer: false,
          can_continue: true,
          safe_to_disconnect: safeToDisconnect,
          last_error: { code: 'interrupted_by_restart', message: errorText },
          updated_at: ts,
        });
      }
    }
  }

  inputWriterFinished(pid) {
    return sessionInput.inputWriterFinished(this, pid);
  }

  recoverInputs() {
    return sessionInput.recoverInputs(this);
  }

  async receive(delivery) {
    if (this.closed) return { accepted: false, retryable: true, code: 'runtime_closed' };
    this.platform.getBot(delivery.bot_id);
    const inbox = this.inboxes.get(delivery.bot_id) || await this.inbox(delivery.bot_id);
    if (runContext.protectedEvent(delivery.event) &&
        !this.platform.canReadEvent(delivery.event, { actor: botRef(delivery.bot_id) }))
      return { accepted: false, retryable: false, code: 'access_revoked' };
    const receipt = inbox.receive(delivery);
    if (receipt.processed || receipt.waits.length) setImmediate(() => {
      if (!this.closed) this.consumeDeliveries(this.inboxes.get(delivery.bot_id), [receipt.event_id]);
    });
    this.wake();
    return receipt;
  }

  async inboxReceipt(botId, deliveryId) { return (await this.inbox(botId, { create: false }))?.receipt(deliveryId) || null; }

  retainReturnWait(wait, delivery, inboxChecked) {
    const inbox = this.inboxes.get(wait.bot_id);
    if (!inbox) return !inboxChecked;
    try {
      const owner = inbox.run(wait.run_id);
      if (owner && (activeRunStates.has(owner.state) || owner.state === 'suspended')) {
        const local = inbox.wait(wait.id);
        if (local?.status !== 'inline' && local?.status !== 'access_revoked' && !terminalCallStates.has(local?.status)) return true;
        if (local?.status === 'unknown' && local.latest_event_id !== wait.latest_event_id) return true;
      }
      if (inboxChecked || delivery.status !== 'unknown') return false;
      // A finished owner may already have processed this delivery before its acknowledgement was lost.
      const received = inbox.store.getRecord(R.delivery, delivery.id);
      return received?.state === 'received' && (received.revision ?? 1) >= (delivery.revision ?? 1);
    } catch {
      // A temporarily unreadable inbox still owns its outstanding receipts.
      return true;
    }
  }

  deliveryRuns(botId, eventId) {
    const inbox = this.inboxes.get(botId);
    if (!inbox) return [];
    const ids = new Set(inbox.list(R.route, 'event_id', eventId).map(route => route.run_id).filter(Boolean));
    for (const row of inbox.store.db.prepare('SELECT run_id FROM runtime_completed_events WHERE event_id=?').all(eventId)) {
      if (row.run_id) ids.add(row.run_id);
    }
    return [...ids].flatMap(id => {
      const run = inbox.run(id);
      return run ? [{ run_id: id, state: run.state, starts: run.start_count ?? null, first_started_at: run.first_started_at ?? null }] : [];
    });
  }

  roomDeliveryDetails(botId, eventId) {
    const route = this.inboxes.get(botId)?.store.getRecord(R.route, recordKey(eventId, 'observation'));
    return route?.fast_read_diagnostic ? { fast_read_diagnostic: route.fast_read_diagnostic } : {};
  }

  wake() {
    if (this.closed || this.draining || this.platform.draining || this.pumpTask) return;
    if (!this.scheduled) {
      this.scheduled = setImmediate(() => {
        this.scheduled = null;
        this.pumpTask = this.pump().catch(error => this.emit('engine.runtime_error', this.clean.error(cleanError(error))))
          .finally(() => { this.pumpTask = null; });
      });
    }
  }

  async pump() {
    if (this.pumping || this.closed || this.draining || this.platform.draining) return;
    this.pumping = true;
    try {
      await this.checkInstallation();
      this.recoverInputs();
      // Dispatch group-lead bots before specialists so lead fast_read runs first in the same tick
      // and updates live room presence before peer fast_read evaluates.
      const ordered = [...this.inboxes.values()].map(inbox => ({ inbox, bot: this.platform.store.get('platform-bots', inbox.botId) }))
        .sort((a, b) => Number(b.bot?.built_in_role?.id === groupLeadRole) - Number(a.bot?.built_in_role?.id === groupLeadRole));
      const shared = this.platformChanges.get();
      for (const { inbox, bot } of ordered) {
        try {
          this.flushInputs(inbox);
          const local = inbox.changes.get(), previous = this.deliveryCheckpoints.get(inbox);
          // Accepted receipts are also consumed when their routes settle. Recheck on a
          // database change, on restart, and periodically for an in-memory job transition.
          const stamp = [shared.local, shared.external, local.local, local.external].join('/');
          if (previous?.stamp !== stamp || Date.now() >= previous.nextCheck) {
            this.reconcileDeliveries(inbox);
            this.deliveryCheckpoints.set(inbox, { stamp, nextCheck: Date.now() + 15000 });
          }
          if (bot?.enabled) await this.dispatch(inbox, bot);
        } catch (error) {
          this.emit('engine.runtime_error', { bot_id: inbox.botId, ...this.clean.error(cleanError(error)) });
        }
      }
    } catch (error) {
      if (error.code !== 'updating') throw error;
    } finally { this.pumping = false; }
  }

  registered(conversation) {
    return this.platform.executions.record(conversationRef(conversation.id));
  }

  register(inbox, conversation) {
    const current = this.platform.executions.registerConversation(conversation);
    return inbox.putConversation({ ...conversation, registered: true, control: current.control });
  }

  syncConversationControl(inbox, conversation) {
    if (!conversation) return;
    const control = this.registered(conversation)?.control;
    if (!control || JSON.stringify(control) === JSON.stringify(conversation.control)) return;
    inbox.store.transaction(() => {
      inbox.putConversation({ id: conversation.id, control });
      if (control.state !== 'active') return;
      for (const run of inbox.runs(conversation.id)) {
        if (activeRunStates.has(run.state) && run.control_version !== control.control_version)
          inbox.putRun({ id: run.id, control_version: control.control_version });
      }
    });
  }

  controlChanged(record) {
    const inbox = this.inboxes.get(record.bot_id);
    if (inbox) this.syncConversationControl(inbox, inbox.conversation(record.id));
  }

  async dispatch(inbox, bot) {
    return deliveryDispatch.dispatch(this, inbox, bot);
  }

  waitReady(inbox, run) {
    return deliveryDispatch.waitReady(this, inbox, run);
  }

  routePaused(inbox, route) {
    return deliveryDispatch.routePaused(this, inbox, route);
  }

  routeReady(inbox, route) {
    return deliveryDispatch.routeReady(this, inbox, route);
  }

  supersededProgress(inbox, route) {
    return deliveryDispatch.supersededProgress(this, inbox, route);
  }

  settledProgress(inbox, route) {
    return deliveryDispatch.settledProgress(this, inbox, route);
  }

  deadWaitRoute(inbox, route) {
    return deliveryDispatch.deadWaitRoute(this, inbox, route);
  }

  deadPiInputRoute(inbox, route) {
    return deliveryDispatch.deadPiInputRoute(this, inbox, route);
  }

  runMatchesRecoveryScope(inbox, conversation, run, bot, scope) {
    if (!scope?.kind) return false;
    const actor = botRef(bot.id);
    const details = run.error?.details;
    const convSession = conversation.session_id ? this.platform.executions.record(sessionRef(conversation.session_id)) : null;
    if (scope.kind === 'model') {
      if (scope.id && !this.platform.canUseModel(actor, scope.id)) return false;
      const purpose = conversation.kind === 'fast_read' ? 'fast_read' : 'conversation';
      const runModelId = conversation.binding?.model?.connection_id || run.binding?.model?.connection_id ||
        this.platform.models.resolveForBot(bot, purpose)?.connection_id || null;
      return !scope.id || details?.connection_id === scope.id || runModelId === scope.id;
    }
    if (scope.kind === 'bot_access') {
      if (bot.id !== scope.bot_id) return false;
      const room = conversation.space?.kind === 'room' ? this.platform.store.get('rooms', conversation.space.id) : null;
      return Boolean(scope.model_ids?.length && (run.error?.code === 'connection_forbidden' || scope.model_ids.includes(details?.connection_id))) ||
        Boolean(scope.workspace_ids?.length && (scope.workspace_ids.includes(details?.workspace_id) ||
          scope.workspace_ids.includes(convSession?.workspace_ref?.id) || scope.workspace_ids.includes(room?.workspace?.id)));
    }
    if (scope.kind === 'workspace') {
      if (!scope.id || !this.platform.workspaceAvailable(scope.id, actor)) return false;
      const room = conversation.space?.kind === 'room' ? this.platform.store.get('rooms', conversation.space.id) : null;
      return details?.workspace_id === scope.id || convSession?.workspace_ref?.id === scope.id || room?.workspace?.id === scope.id;
    }
    return false;
  }

  resumeAuthorizedRuns(inbox, conversation, bot, recoveryScope = null) {
    const recoverableCodes = new Set(['connection_forbidden', 'connection_unavailable', 'access_changed', 'updating', 'auth_expired', 'quota_exhausted']);
    const candidates = inbox.runsInStates(recoveryScope ? ['suspended', 'retry'] : ['suspended'], conversation.id).filter(run =>
      (recoveryScope ? recoverableCodes.has(run.error?.code) : run.error?.code === 'connection_forbidden') &&
      (inbox.hasOpenWaits(run.id) || run.route_ids.some(id => inbox.store.getRecord(R.route, id)?.state === 'pending')));
    if (!candidates.length) return;
    const actor = botRef(bot.id);
    const fixedConnection = conversation.binding?.model?.connection_id || null;
    const purpose = conversation.kind === 'fast_read' ? 'fast_read' : 'conversation';
    const resolved = fixedConnection ? null : this.platform.models.resolveForBot(bot, purpose);
    const resolvedAuthorized = Boolean(resolved && this.platform.canUseModel(actor, resolved.connection_id));
    for (const run of candidates) {
      const runConnection = fixedConnection || run.binding?.model?.connection_id || null;
      const keepBinding = Boolean(runConnection && this.platform.canUseModel(actor, runConnection));
      if (!recoveryScope) {
        // Normal scheduling scan must never clear backoff timers/counts on retry runs
        // or wake non-authorization suspended runs without an explicit recovery event.
        if (run.state !== 'suspended' || run.error?.code !== 'connection_forbidden') continue;
        if (!keepBinding && (fixedConnection || !resolvedAuthorized)) continue;
      } else {
        if (run.error?.code === 'connection_forbidden' && !keepBinding && (fixedConnection || !resolvedAuthorized)) continue;
        if (!this.runMatchesRecoveryScope(inbox, conversation, run, bot, recoveryScope)) continue;
      }
      inbox.putRun({ id: run.id, state: 'pending', retry_at: null, error: null, transient_retry: null,
        ...(!keepBinding && run.binding ? { binding: null } : {}) });
    }
  }

  resumeRecoveredRuns(scope = null) {
    if (!scope || !scope.kind) return;
    for (const [botId, inbox] of this.inboxes) {
      if (scope.kind === 'bot_access' && scope.bot_id && botId !== scope.bot_id) continue;
      const bot = this.platform.store.get('platform-bots', botId);
      if (!bot?.enabled || bot.archivedAt) continue;
      for (const conversation of inbox.store.listRecords(R.conversation)) {
        if (!this.conversationActive(conversation)) continue;
        this.resumeAuthorizedRuns(inbox, conversation, bot, scope);
      }
    }
    this.wake();
  }

  conversationActive(conversation) {
    const control = this.registered(conversation)?.control || conversation.control;
    return control.state === 'active' && !this.targetPaused(conversation.session_id && sessionRef(conversation.session_id));
  }

  targetPaused(target) { return Boolean(target && this.platform.executions.record(target)?.control?.state === 'paused'); }
  localCallTarget(inbox, callId) {
    if (!callId) return undefined;
    const result = inbox.store.getRecord(R.call, callId)?.result;
    if (result?.target || result?.execution_ref) return result.target || result.execution_ref;
    const platformCall = this.platform.store.get('platform-calls', callId);
    return platformCall?.target || platformCall?.result?.execution_ref;
  }

  discard(inbox, routes, status) {
    return deliveryDispatch.discard(this, inbox, routes, status);
  }

  consumeDeliveries(inbox, eventIds) {
    return deliveryDispatch.consumeDeliveries(this, inbox, eventIds);
  }

  findCompletedRoomReply(botId, roomId, eventId) {
    return deliveryDispatch.findCompletedRoomReply(this, botId, roomId, eventId);
  }

  reconcileRoomReply(inbox, event) {
    return deliveryDispatch.reconcileRoomReply(this, inbox, event);
  }

  reconcileDeliveries(inbox) {
    return deliveryDispatch.reconcileDeliveries(this, inbox);
  }

  syncDelivery(inbox, receipt) {
    return deliveryDispatch.syncDelivery(this, inbox, receipt);
  }

  binding(bot, conversation) {
    if (conversation.binding) return conversation.binding;
    const purpose = conversation.kind === 'fast_read' ? 'fast_read' : 'conversation';
    const resolved = this.platform.models.resolveForBot(bot, purpose);
    const blocker = this.platform.modelAccessBlocker(botRef(bot.id), resolved?.connection_id);
    if (blocker) throw runtimeFailure('connection_forbidden', blocker.message, 403);
    return { name: bot.name, instructions: readBotInstructions(this.dataRoot, bot), public_duty: bot.public_duty || '', revision: bot.revision,
      built_in_role: bot.built_in_role ?? null, model: bindModel(this.model, resolved, purpose) };
  }

  activeRoomMainJob(botId, roomId) {
    if (!botId || !roomId) return null;
    for (const job of this.active.values()) {
      if (job.botId === botId && job.conversation?.kind === 'room' && job.conversation?.space?.id === roomId && !job.conversation?.session_id && !job.signal?.aborted) {
        return job;
      }
    }
    return null;
  }

  roomLivePresence(roomId) {
    return roomPresence.roomLivePresence(this, roomId);
  }

  applyFastReadDirective(botId, roomId, { runId, action, reason, source = 'fast_read' } = {}) {
    if (!action || action === 'continue') return false;
    const job = this.activeRoomMainJob(botId, roomId);
    if (!job || job.runId !== runId) return false;
    const MAX_INTERRUPTS_PER_RUN = 3;
    const notice = {
      action,
      reason: String(reason || '').trim().slice(0, 240) || (action === 'interrupt' ? '群内已有同伴接手或出现新的方向调整，请立即核对并停止重复工作' : '群内有新动态可供参考'),
      source,
      time: now(),
    };
    if (!Array.isArray(job.pendingFastReadNotices)) job.pendingFastReadNotices = [];
    job.pendingFastReadNotices.push(notice);
    if (job.pendingFastReadNotices.length > 8) job.pendingFastReadNotices.splice(0, job.pendingFastReadNotices.length - 8);
    if (action === 'interrupt' && (job.preemptCount ?? 0) < MAX_INTERRUPTS_PER_RUN) {
      job.preemptCount = (job.preemptCount ?? 0) + 1;
      job.fastReadInterrupted = true;
      if (job.activeStream && !job.inToolCall && !job.signal?.aborted) {
        job.activeStream.controller.abort(runtimeFailure('fast_read_interrupted', notice.reason, 409));
      }
    }
    return true;
  }

  notifyRoomActivity(roomId, activity) {
    if (!roomId || !activity || this.closed || this.draining) return;
    // No blind stream aborts on peer chat messages: fast_read governs live coordination.
    // When a peer launches a non-exec work session (pi/codex/agy), let active room main bots'
    // fast_read inspect the live room state and optionally hint/interrupt their own work.
    if (activity.tool === 'open_session' && activity.engine && activity.engine !== 'exec') {
      this.fastRead?.watchPeerActivity?.(roomId, activity);
    }
  }

  launch(inbox, conversation, run, bot) {
    this.starting.set(conversation.id, Promise.resolve().then(async () => {
      if (this.draining || this.closed || this.platform.draining) return;
        const binding = run.binding || this.binding(bot, conversation);
      const controller = new AbortController();
      const refs = { conversation_id: conversation.id, bot_id: bot.id, run_id: run.id };
      const job = this.job(inbox, conversation, run, bot, binding, controller);
      let settle;
      job.done = new Promise(resolveDone => { settle = resolveDone; });
      this.active.set(conversation.id, job);
      const piSessionId = conversation.session_id || null;
      const piStartedAtMs = piSessionId ? Date.now() : 0;
      try {
        job.check();
        inbox.putRun({ id: run.id, state: 'running', binding, retry_at: null, error: null, view_revision: run.view_revision,
          first_started_at: run.first_started_at ?? now(), start_count: (run.start_count ?? 0) + 1 });
        this.emit('engine.started', refs);
        if (piSessionId) {
          const piRecord = this.platform.executions.record(sessionRef(piSessionId));
          this.taskObserver?.onSignal(piSessionId, {
            type: 'started',
            engine: 'pi',
            program: piRecord?.work_summary || 'pi',
          });
        }
        await this.recoverCalls(job);
        const storedOutcome = inbox.run(run.id).model_outcome;
        const pendingForRun = () => inbox.pending().filter(route => route.run_id === run.id);
        const canProcess = route => this.routeReady(inbox, route);
        const pendingNow = pendingForRun().filter(canProcess);
        const startView = job.view();
        const restored = storedOutcome && pendingNow.every(route => storedOutcome.eventIds.includes(route.event_id)) &&
          runContext.canRetainAuthorizationView(inbox.run(run.id).model_outcome_uses_view, startView.view_revision) ? storedOutcome : null;
        const result = restored || await this.engine.execute(job);
        job.check();
        const view = job.view();
        const cancelledProgress = [];
        if (conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id) {
          const roomId = conversation.space.id;
          if (this.platform.deliveries.roomObservation(bot.id, roomId)) {
            const latestMsg = this.platform.room.lastSavedMessage?.get(roomId);
            const maxSeq = job.seenRoomSequence ?? latestMsg?.sequence ?? 0;
            const throughId = inbox.run(run.id).history_read_through ?? latestMsg?.id ?? null;
            const throughPos = maxSeq > 0 && throughId
              ? { id: throughId, sequence: maxSeq }
              : (latestMsg ? { id: latestMsg.id, sequence: latestMsg.sequence } : null);
            this.platform.deliveries.advanceObservationQuiet(bot.id, roomId, throughPos, result.eventIds);
            const base = this.platform.store.get('platform-wakeups', JSON.stringify(['room_base', bot.id, roomId]));
            if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
              this.platform.deliveries.queueDueObservation(base);
            }
          }
        }
        const cancelledPriorIds = [];
        const state = inbox.store.transaction(() => {
          inbox.complete(run.id, 'running', result.eventIds, { result: { text: result.text, model: result.model, response_id: result.response_id } },
            canProcess, view.canReadEvent);
          const outstanding = inbox.hasOpenWaits(run.id);
          const settledProgress = pendingForRun().filter(route => this.settledProgress(inbox, route));
          for (const { event, ...route } of settledProgress) {
            inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
            cancelledProgress.push(route.event_id);
          }
          const pending = pendingForRun();
          const next = pending.some(canProcess) ? 'pending' : outstanding || pending.length ? 'waiting' : 'completed';
          inbox.putRun({ id: run.id, state: next, model_outcome: null, model_outcome_uses_view: null,
            ...(run.transport_retry && { transport_retry: null }),
            ...(run.transient_retry && { transient_retry: null }) });
          if (next === 'completed' && conversation.kind === 'room' && !conversation.session_id) {
            const convRuns = inbox.runs(conversation.id);
            const ts = now();
            for (const prior of convRuns) {
              if (!roomPresence.isSupersededSuspendedRun(this, inbox, convRuns, prior)) continue;
              inbox.putRun({ id: prior.id, state: 'cancelled', retry_at: null });
              for (const routeId of prior.route_ids || []) {
                const route = inbox.store.getRecord(R.route, routeId);
                if (route && route.state === 'pending') {
                  inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts });
                  inbox.settleWait(route, 'cancelled');
                  cancelledProgress.push(route.event_id);
                }
              }
              cancelledPriorIds.push(prior.id);
            }
          }
          if (next === 'completed' || next === 'waiting') this.stageInputs(inbox, conversation, run.id, next, result);
          return next;
        });
        this.flushInputs(inbox);
        this.consumeDeliveries(inbox, [...result.eventIds, ...cancelledProgress]);
        for (const priorId of cancelledPriorIds) inbox.cleanupTerminalRun(conversation.id, priorId);
        if (state === 'completed') inbox.cleanupTerminalRun(conversation.id, run.id);
        if (piSessionId && state === 'completed') {
          this.taskObserver?.onSignal(piSessionId, {
            type: 'finished',
            engine: 'pi',
            status: 'completed',
            duration_ms: Date.now() - piStartedAtMs,
            resultPreview: typeof result?.text === 'string' ? result.text.slice(0, 260) : '',
          });
        }
        this.emit('engine.finished', { ...refs, state, model: result.model });
      } catch (error) {
        const code = error.code || 'runtime_error';
        const latestRun = inbox.run(run.id);
        let transportRetry;
        if ((code === 'model_transport_interrupted' || code === 'model_response_incomplete') && !controller.signal.aborted) {
          const completed = inbox.transcript(run.id).findLast(message => message.role === 'toolResult' ||
            message.role === 'assistant' && ['stop', 'toolUse'].includes(message.stopReason));
          const position = recordKey(latestRun.input_revision, latestRun.injected_event_ids.at(-1), completed?.timestamp);
          const attempts = latestRun.transport_retry?.position === position ? latestRun.transport_retry.attempts + 1 : 1;
          transportRetry = { position, attempts };
        }
        const transientCodes = ['access_changed', 'connection_unavailable', 'updating', 'call_result_unknown'];
        let transientRetry;
        if (transientCodes.includes(code) && !controller.signal.aborted) {
          const attempts = latestRun.transient_retry?.code === code ? latestRun.transient_retry.attempts + 1 : 1;
          transientRetry = { code, attempts };
        }
        const isRateLimited = code === 'model_transport_interrupted' && (
          error.details?.phase === 'rate-limited' ||
          /\b429\b|overloaded|rate.?limit/i.test(String(error.message || ''))
        );
        const maxTransportAttempts = isRateLimited ? 5 : 2;
        const maxTransientAttempts = 5;
        const retry = !controller.signal.aborted &&
          (transportRetry?.attempts <= maxTransportAttempts || (transientRetry && transientRetry.attempts <= maxTransientAttempts));
        const rateLimitDelays = [5000, 15000, 30000, 60000, 120000];
        const retryDelayMs = transportRetry
          ? (isRateLimited
              ? (rateLimitDelays[Math.min(rateLimitDelays.length - 1, Math.max(0, transportRetry.attempts - 1))])
              : (transportRetry.attempts === 2 ? 15000 : 5000))
          : transientRetry
            ? Math.min(160000, 10000 * (2 ** (transientRetry.attempts - 1)))
            : 10000;
        const retryAt = retry ? Date.now() + retryDelayMs : null;
        const roomRevoked = code === 'execution_not_found' && conversation.kind === 'room' &&
          !this.platform.canReadSpace(botRef(bot.id), conversation.space);
        const explicitInterrupt = controller.signal.aborted && controller.signal.reason?.code === 'execution_interrupted';
        const suppressReceipt = Boolean(controller.signal.reason?.suppressReceipt);
        const controlStopped = controller.signal.aborted && ['execution_paused', 'bot_paused', 'execution_interrupted'].includes(controller.signal.reason?.code);
        const stopped = controller.signal.aborted || code === 'execution_paused' || code === 'bot_paused' || code === 'execution_interrupted';
        const diagnostic = this.clean.error(cleanError(error));
        const finalState = retry ? 'retry' : roomRevoked ? 'access_revoked' : explicitInterrupt ? 'stopped' : stopped ? 'interrupted' : 'suspended';
        inbox.putRun({ id: run.id, state: finalState,
          retry_at: retryAt ? new Date(retryAt).toISOString() : null,
          error: diagnostic,
          ...(transportRetry && { transport_retry: transportRetry }),
          ...(transientRetry && { transient_retry: transientRetry }) });
        const processedSet = new Set(latestRun.processed_event_ids || []);
        const pendingRouteEventIds = inbox.pending()
          .filter(route => route.run_id === run.id)
          .map(route => route.event_id);
        const unprocessedIds = [...new Set([
          ...(Array.isArray(job.currentCycleEventIds) ? job.currentCycleEventIds : []),
          ...pendingRouteEventIds,
        ])].filter(id => !processedSet.has(id));
        if (finalState === 'suspended') {
          for (const eventId of unprocessedIds) {
            this.platform.deliveries.recordWakeupOutcome(eventId, bot.id, { outcome: 'failed', error: code });
            const ev = inbox.event(eventId);
            if (ev?.type === 'call.receipt' && ev.target?.kind === 'session') {
              const sess = this.platform.executions.record(ev.target);
              if (sess && sess.origin_room) {
                this.platform.deliverResultToHost?.({
                  reason: 'owner_run_suspended',
                  session: sess,
                  callId: ev.call_id,
                  status: ev.status,
                  receipt: { kind: 'event', id: ev.id },
                });
              }
            }
          }
        }
        if (roomRevoked) this.discard(inbox, inbox.pending().filter(route => route.run_id === run.id), 'access_revoked');
        if (finalState === 'stopped' || finalState === 'access_revoked') inbox.cleanupTerminalRun(conversation.id, run.id);
        if (!retry && !stopped && conversation.kind === 'room' && conversation.space.kind === 'room')
          this.platform.deliveries.releaseSuspendedObservation(bot.id, conversation.space.id, unprocessedIds);
        if (suppressReceipt) {
          for (const input of inbox.list(R.input, 'run_id', run.id)) {
            if (!terminalCallStates.has(input.status)) {
              inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
            }
          }
        } else if ((!retry && !stopped) || explicitInterrupt || (controlStopped && (this.targetPaused(conversationRef(conversation.id)) ||
            conversation.session_id && this.targetPaused(sessionRef(conversation.session_id))))) {
          const isSuspendedPi = Boolean(conversation.session_id && !controlStopped && !roomRevoked);
          const stageStatus = controlStopped ? 'stopped' : (roomRevoked || isSuspendedPi) ? 'failed' : 'unknown';
          const stageOptions = isSuspendedPi
            ? {
                safeToDisconnect: (this.platform.executions?.openChildren?.(conversation.session_id) || []).length === 0,
                error: diagnostic?.message || code,
              }
            : {};
          this.stageInputs(inbox, conversation, run.id, stageStatus, undefined, stageOptions);
          this.flushInputs(inbox);
        }
        if (piSessionId && !retry) {
          this.taskObserver?.onSignal(piSessionId, {
            type: 'finished',
            engine: 'pi',
            status: finalState === 'stopped' ? 'stopped' : 'failed',
            duration_ms: Date.now() - piStartedAtMs,
            error: diagnostic?.message || code,
          });
        }
        this.emit('engine.interrupted', { ...refs, ...diagnostic });
      } finally {
        this.active.delete(conversation.id);
        const roomId = this.roomIdForConversation(conversation);
        this.clearLiveActivity(bot.id, roomId, ['thinking', 'tool', 'planned'], conversation.id);
        try {
          for (const target of [conversationRef(conversation.id), ...(conversation.session_id ? [sessionRef(conversation.session_id)] : [])]) {
            const latest = this.platform.executions.record(target);
            if (latest?.control?.state === 'paused' && latest.control.stop_status === 'pending')
              this.platform.executions.saveControl(target, { ...latest.control, stop_status: 'stopped' });
          }
        } finally { settle(); }
      }
    }).catch(error => {
      const transient = error.status === 503;
      const latestRun = inbox.run(run.id);
      if (!transient && conversation.kind === 'room' && conversation.space.kind === 'room') {
        const processedSet = new Set(latestRun?.processed_event_ids || []);
        const pendingIds = inbox.pending().filter(route => route.run_id === run.id).map(route => route.event_id).filter(id => !processedSet.has(id));
        this.platform.deliveries.releaseSuspendedObservation(bot.id, conversation.space.id, pendingIds);
      }
      inbox.putRun({ id: run.id, state: transient ? 'retry' : 'suspended', retry_at: transient ? new Date(Date.now() + 30000).toISOString() : null,
        error: this.clean.error(cleanError(error)) });
      if (!transient && conversation.session_id) {
        const hasOpenChildren = (this.platform.executions?.openChildren?.(conversation.session_id) || []).length > 0;
        this.stageInputs(inbox, conversation, run.id, 'failed', undefined, {
          safeToDisconnect: !hasOpenChildren,
          error: error?.message || error?.code || 'runtime_error',
        });
        this.flushInputs(inbox);
      }
      this.emit('engine.runtime_error', { bot_id: bot.id, run_id: run.id, ...this.clean.error(cleanError(error)) });
    }).finally(() => { this.starting.delete(conversation.id); }));
  }

  job(inbox, conversation, run, bot, binding, controller) {
    const target = conversationRef(conversation.id);
    const record = () => this.registered(conversation);
    const authority = this.platform.executions.record(conversation.session_id ? sessionRef(conversation.session_id) : target);
    const control = record()?.control || conversation.control;
    const actor = botRef(bot.id);
    const session = conversation.session_id ? sessionRef(conversation.session_id) : null;
    const botVersion = bot.control?.control_version;
    const controls = [{ target: botRef(bot.id), control_version: botVersion }, { target, control_version: control.control_version }];
    if (session) controls.push({ target: session, control_version: authority?.control?.control_version });
    const context = () => {
      const latest = inbox.run(run.id);
      const cycleIds = Array.isArray(job.currentCycleEventIds) && job.currentCycleEventIds.length
        ? job.currentCycleEventIds
        : null;
      const event_ids = cycleIds || latest.injected_event_ids;
      const source = event_ids.map(id => inbox.event(id)).find(event => event?.author?.kind === 'user');
      return { actor, execution_actor: actor, controls, submitted_by: latest.submitted_by || source?.author || actor,
        input_refs: [], signal: controller.signal, origin: { bot_id: bot.id, conversation_id: conversation.id, run_id: run.id,
          event_ids, control_version: control.control_version, session_id: conversation.session_id || null,
          ...(Number.isSafeInteger(job.seenRoomSequence) ? { seen_room_sequence: job.seenRoomSequence } : {}),
          ...(Number.isSafeInteger(job.seenRoomActivitySeq) ? { seen_room_activity_seq: job.seenRoomActivitySeq } : {}),
          own_run_send_call_ids: job.ownRunSendCallIds,
          own_run_activity_call_ids: job.ownRunActivityCallIds } };
    };
    const check = () => {
      controller.signal.throwIfAborted();
      if (this.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
      if (this.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
      const currentBot = this.platform.getBot(bot.id);
      if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
        throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
      const current = this.registered(conversation)?.control || conversation.control;
      if (current.state !== 'active' || current.control_version !== control.control_version)
        throw runtimeFailure('execution_paused', 'The conversation control version changed', 409);
      if (!this.platform.canUseModel(actor, binding.model.connection_id)) throw runtimeFailure('connection_forbidden', 'The model connection is no longer authorized', 403);
      const currentSession = session && this.platform.executions.record(session);
      if (session && (currentSession?.control?.state !== 'active' || currentSession.control.control_version !== authority?.control?.control_version))
        throw runtimeFailure('execution_paused', 'The Session control version changed', 409);
      this.platform.assertRunAllowed?.(context());
    };
    const roomId = this.roomIdForConversation(conversation);
    const executionRef = conversation.session_id ? sessionRef(conversation.session_id) : target;
    const isRoomConv = conversation.kind === 'room' && conversation.space?.kind === 'room' && !conversation.session_id;
    if (isRoomConv && roomId && Array.isArray(run.injected_event_ids)) {
      for (const eventId of run.injected_event_ids) {
        this.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
      }
    }
    const initialActivitySeq = isRoomConv && this.platform.currentRoomActivitySeq
      ? this.platform.currentRoomActivitySeq(conversation.space.id) : null;
    const job = { inbox, conversation, botId: bot.id, runId: run.id, binding, controller, signal: controller.signal, context, check, accepting: true,
      startedAt: run.first_started_at || now(),
      seenRoomSequence: null,
      roomActivityStartSeq: initialActivitySeq,
      seenRoomActivitySeq: initialActivitySeq,
      ownRunSendCallIds: new Set(),
      ownRunActivityCallIds: new Set(),
      activeStream: null,
      inToolCall: false,
      lastPreemptedSeq: initialActivitySeq ?? 0,
      preemptCount: 0,
      preemptedForActivity: false,
      fastReadInterrupted: false,
      pendingFastReadNotices: [],
      toolCallCount: 0,
      lastToolName: null,
      currentCycleEventIds: [],
      cycleOpenedSession: false,
      canRetainAuthorizationView: runContext.canRetainAuthorizationView,
      onModelStep: ({ toolCount, lastTool, hasReceipt }) => {
        let text;
        if (toolCount === 0) {
          if (hasReceipt) {
            text = '正在核验执行结果';
          } else {
            const existing = roomId && this.liveActivities.get(recordKey(roomId, bot.id));
            text = existing?.phase === 'planned' && existing.text ? existing.text : '正在分析需求';
          }
        } else if (lastTool === 'open_session') {
          const existing = roomId && this.liveActivities.get(recordKey(roomId, bot.id));
          text = existing?.text || '正在推进执行任务';
        } else if (lastTool === 'send') {
          text = '正在收尾';
        } else {
          text = '正在分析结果，整理结论';
        }
        this.setLiveActivity(bot.id, roomId, {
          phase: 'thinking',
          text,
          execution_ref: executionRef,
          conversation_id: conversation.id,
        });
      },
      onToolActivity: (name, args) => {
        const text = describeToolActivity(name, args, this.platform);
        this.setLiveActivity(bot.id, roomId, {
          phase: 'tool',
          text,
          execution_ref: executionRef,
          conversation_id: conversation.id,
        });
      },
      view: () => {
        const view = this.authorizationView(context(), conversation, inbox, inbox.run(run.id));
        inbox.attachReturnWaits(conversation.id, run.id, view.pending_return_waits);
        return view;
      },
      refresh: window => this.contextBoundary(job, window),
      canReadReference: ref => this.platform.canReadReference(ref, this.platform.context(context())),
      checkInstallation: () => this.checkInstallation(),
      hasNewInput: ids => inbox.pending().some(route => route.run_id === run.id && !ids.includes(route.event_id) && this.routeReady(inbox, route)),
      finishInput() { job.accepting = false; },
    };
    return job;
  }

  authorizationView(context, conversation, inbox, run) {
    return runContext.authorizationView(this, context, conversation, inbox, run);
  }

  canReadPiInput(event, session) {
    return runContext.canReadPiInput(this, event, session);
  }

  async contextBoundary(job) {
    return runContext.contextBoundary(this, job);
  }

  sessionHistory(inbox, conversation, runId, view) {
    return runContext.sessionHistory(inbox, conversation, runId, view);
  }

  async readFor(job, ref) {
    try { return await this.platform.invoke('read', { ref }, job.context()); }
    catch (error) { if (error.status === 404 || error.status === 403) return null; throw error; }
  }

  async recoverCalls(job) {
    const { inbox, runId } = job;
    for (const record of inbox.calls(runId).filter(call => ['prepared', 'submitting', 'submitted', 'unknown'].includes(call.state))) {
      const actual = await this.readFor(job, { kind: 'call', id: record.id });
      if (actual) {
        inbox.store.transaction(() => {
          const status = actual.status === 'prepared' ? 'unknown' : actual.status;
          const slimRecovered = {
            call_id_ref: record.id,
            ...(actual.target ? { target: actual.target } : {}),
            ...(actual.result?.execution_ref ? { execution_ref: actual.result.execution_ref } : {}),
            status,
          };
          inbox.store.putRecord(R.call, { ...record, state: status, result: slimRecovered, recovered_at: now() });
          for (const wait of actual.wait_refs || []) {
            if (wait.run_id !== runId) continue;
            const prior = inbox.wait(wait.id);
            inbox.store.putRecord(R.wait, { ...wait, ...prior, target: wait.target || prior?.target,
              ...(wait.status === 'inline' && { status: 'inline', result_position: wait.result_position }) });
          }
        });
      } else if (record.state === 'prepared') inbox.store.putRecord(R.call, { ...record, state: 'not_submitted' });
    }
  }

  async firstRun(session) {
    return sessionInput.firstRun(this, session);
  }

  async startPi(options) {
    return sessionInput.startPi(this, options);
  }

  async submitConversation(options) {
    return sessionInput.submitConversation(this, options);
  }

  async submitInput(options, forSession) {
    return sessionInput.submitInput(this, options, forSession);
  }

  acceptInput(destination, call, input, kind, runId) {
    return sessionInput.acceptInput(destination, call, input, kind, runId);
  }

  stageInputs(inbox, conversation, runId, status, result, options) {
    return sessionInput.stageInputs(this, inbox, conversation, runId, status, result, options);
  }

  stageInput(inbox, conversation, input, status, result, options) {
    return sessionInput.stageInput(inbox, conversation, input, status, result, options);
  }

  flushInputs(inbox) {
    return sessionInput.flushInputs(this, inbox);
  }

  locate(id) {
    return conversationInspection.locate(this, id);
  }

  inspectConversation(id, options) {
    return conversationInspection.inspectConversation(this, id, options);
  }

  conversationSummary(id) {
    return conversationInspection.conversationSummary(this, id);
  }

  inputRun(inbox, conversation, runs) {
    return conversationInspection.inputRun(this, inbox, conversation, runs);
  }

  latestRun(runs, id) {
    return conversationInspection.latestRun(this, runs, id);
  }

  runSummary(id, run) {
    return conversationInspection.runSummary(this, id, run);
  }

  async inspectPi(session, options) {
    return conversationInspection.inspectPi(this, session, options);
  }

  piAtRest(session) {
    return conversationInspection.piAtRest(this, session);
  }

  localInputState(inbox, conversation, sessionInput, last = this.inputRun(inbox, conversation)) {
    return conversationInspection.localInputState(this, inbox, conversation, sessionInput, last);
  }

  collectSelfClones(inbox, currentConversation, activeRoomId = null, originRoomId = null) {
    return conversationInspection.collectSelfClones(this, inbox, currentConversation, activeRoomId, originRoomId);
  }

  inspectCloneInternal(inbox, conversation, options = {}) {
    return conversationInspection.inspectCloneInternal(this, inbox, conversation, options);
  }

  inspectLocal(inbox, conversation, options = {}) {
    return conversationInspection.inspectLocal(this, inbox, conversation, options);
  }

  async stopConversation(id, { suppressReceipt = false } = {}) {
    const job = this.active.get(id);
    if (job) {
      const reason = runtimeFailure('execution_interrupted', 'Execution was explicitly interrupted');
      if (suppressReceipt) reason.suppressReceipt = true;
      job.controller.abort(reason);
    }
    const item = this.locate(id);
    if (item) {
      const { inbox, conversation } = item;
      this.syncConversationControl(inbox, conversation);
      inbox.store.transaction(() => {
        for (const run of inbox.runs(id).filter(run => activeRunStates.has(run.state))) {
          const pending = inbox.pending().filter(route => route.run_id === run.id && inbox.event(route.event_id)?.type === 'pi.input' &&
            !run.injected_event_ids.includes(route.event_id));
          for (const { event, ...route } of pending) {
            inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
            const input = inbox.store.getRecord(R.input, event.call_id);
            if (input && !terminalCallStates.has(input.status)) {
              if (suppressReceipt) inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
              else this.stageInput(inbox, conversation, input, 'stopped');
            }
          }
          if (!job && (run.state === 'waiting' || run.state === 'pending' || run.state === 'retry')) {
            inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'execution_interrupted', message: 'Execution was explicitly interrupted' } });
            if (suppressReceipt) {
              for (const input of inbox.list(R.input, 'run_id', run.id)) {
                if (!terminalCallStates.has(input.status)) {
                  inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
                }
              }
            } else {
              this.stageInputs(inbox, conversation, run.id, 'stopped');
            }
          } else if (pending.length && !inbox.pending().some(route => route.run_id === run.id) && !run.injected_event_ids.length) {
            inbox.putRun({ id: run.id, state: 'cancelled' });
            if (!suppressReceipt) this.stageInputs(inbox, conversation, run.id, 'stopped');
          }
        }
      });
      if (!job && !suppressReceipt) this.flushInputs(inbox);
    }
    if (job) await Promise.race([job.done, new Promise(done => setTimeout(done, 1500))]).catch(() => {});
    return { status: 'stopped' };
  }

  async stopRoomBots(roomId, botIds = []) {
    if (!roomId || !Array.isArray(botIds) || !botIds.length) return;
    const uniqueBots = [...new Set(botIds.filter(id => id && id !== 'user'))];
    if (!uniqueBots.length) return;
    await Promise.allSettled(uniqueBots.map(async botId => {
      await this.fastRead?.stopBotInRoom?.(botId, roomId).catch(() => {});
      const inbox = await this.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) return;
      const roomConvIds = new Set(
        inbox.list(R.conversation, 'space.id', roomId)
          .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
          .map(conv => conv.id),
      );
      const activeJobs = [];
      for (const convId of roomConvIds) {
        const job = this.active.get(convId);
        if (job) {
          const reason = runtimeFailure('execution_interrupted', 'Task was explicitly cancelled');
          reason.suppressReceipt = true;
          job.controller.abort(reason);
          activeJobs.push(job);
        }
      }
      if (activeJobs.length) {
        await Promise.allSettled(activeJobs.map(job => Promise.race([job.done, new Promise(done => setTimeout(done, 1200))])));
      }
      inbox.store.transaction(() => {
        for (const convId of roomConvIds) {
          for (const run of inbox.runs(convId)) {
            if (activeRunStates.has(run.state) || run.state === 'suspended') {
              inbox.putRun({
                id: run.id,
                state: 'stopped',
                retry_at: null,
                error: { code: 'execution_interrupted', message: 'Task was explicitly cancelled' },
              });
            }
          }
        }
      });
    }));
  }

  async stopRoom(roomId, memberIds = []) {
    if (!roomId) return;
    await this.fastRead?.stopRoom?.(roomId);
    await this.reflection?.stopRoom?.(roomId);
    const botIds = new Set([...this.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
    const latestMsg = this.platform.room?.lastSavedMessage?.get(roomId) ?? null;
    const ts = now();
    for (const botId of botIds) {
      const inbox = await this.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = new Set(
        inbox.list(R.conversation, 'space.id', roomId)
          .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
          .map(conv => conv.id)
      );
      const activeJobs = [];
      for (const convId of roomConvIds) {
        const job = this.active.get(convId);
        if (job) {
          const reason = runtimeFailure('execution_interrupted', 'Room was explicitly stopped');
          reason.suppressReceipt = true;
          job.controller.abort(reason);
          activeJobs.push(job);
        }
      }
      if (activeJobs.length) {
        await Promise.allSettled(activeJobs.map(job => Promise.race([job.done, new Promise(done => setTimeout(done, 1500))])));
      }
      const cancelledEventIds = [];
      inbox.store.transaction(() => {
        for (const convId of roomConvIds) {
          for (const run of inbox.runs(convId)) {
            if (activeRunStates.has(run.state) || run.state === 'suspended') {
              inbox.putRun({
                id: run.id,
                state: 'stopped',
                retry_at: null,
                error: { code: 'execution_interrupted', message: 'Room was explicitly stopped' },
              });
            }
          }
        }
        for (const route of inbox.pending()) {
          const event = inbox.event(route.event_id);
          const inRoom = (route.conversation_id && roomConvIds.has(route.conversation_id))
            || (event?.space?.kind === 'room' && event.space.id === roomId)
            || event?.roomId === roomId
            || event?.origin_room?.id === roomId;
          if (!inRoom) continue;
          const { event: _e, ...stored } = route;
          inbox.store.putRecord(R.route, { ...stored, state: 'cancelled', processed_at: ts });
          cancelledEventIds.push(route.event_id);
        }
        // Advance fast-read watermark to the room's latest message so late pre-stop messages cannot resurrect bots
        if (latestMsg) {
          const prior = inbox.store.getRecord(R.fastRead, roomId);
          if ((prior?.read_through_sequence ?? 0) < latestMsg.sequence) {
            inbox.store.putRecord(R.fastRead, {
              ...prior,
              id: roomId,
              bot_id: botId,
              room_id: roomId,
              read_through_id: latestMsg.id,
              read_through_sequence: latestMsg.sequence,
              updated_at: ts,
            });
          }
        }
      });
      if (cancelledEventIds.length) this.consumeDeliveries(inbox, cancelledEventIds);
    }
  }

  async dismissSuspendedRuns(roomId, { runId = null, botId = null } = {}) {
    if (!roomId) return 0;
    const room = this.platform.store.get('rooms', roomId);
    const botIds = new Set(botId ? [botId] : [...this.inboxes.keys(), ...(room?.members || []).filter(id => id && id !== 'user')]);
    let dismissed = 0;
    const ts = now();
    for (const id of botIds) {
      const inbox = await this.inbox(id, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = new Set(
        inbox.list(R.conversation, 'space.id', roomId)
          .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
          .map(conv => conv.id)
      );
      const cancelledEventIds = [];
      inbox.store.transaction(() => {
        for (const convId of roomConvIds) {
          for (const run of inbox.runs(convId)) {
            if (run.state !== 'suspended') continue;
            if (runId && run.id !== runId) continue;
            inbox.putRun({ id: run.id, state: 'cancelled', retry_at: null });
            dismissed++;
            for (const routeId of run.route_ids || []) {
              const route = inbox.store.getRecord(R.route, routeId);
              if (route && route.state === 'pending') {
                inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts });
                cancelledEventIds.push(route.event_id);
              }
            }
          }
        }
      });
      if (cancelledEventIds.length) this.consumeDeliveries(inbox, cancelledEventIds);
    }
    if (dismissed) {
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId });
    }
    return dismissed;
  }

  async purgeArchivedRoom(roomId, memberIds = []) {
    if (!roomId) return;
    await this.fastRead?.stopRoom?.(roomId);
    await this.reflection?.stopRoom?.(roomId);
    const botIds = new Set([...this.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
    for (const botId of botIds) {
      const inbox = await this.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = new Set(
        inbox.list(R.conversation, 'space.id', roomId)
          .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
          .map(conv => conv.id)
      );
      const cancelledEventIds = [];
      inbox.store.transaction(() => {
        for (const convId of roomConvIds) {
          for (const run of inbox.runs(convId).filter(r => activeRunStates.has(r.state))) {
            inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'room_archived', message: 'Room is archived' } });
          }
        }
        for (const route of inbox.pending()) {
          const event = inbox.event(route.event_id);
          const inRoom = (route.conversation_id && roomConvIds.has(route.conversation_id))
            || (event?.space?.kind === 'room' && event.space.id === roomId)
            || event?.roomId === roomId;
          if (!inRoom) continue;
          const { event: _e, ...stored } = route;
          inbox.store.putRecord(R.route, { ...stored, state: 'cancelled', processed_at: now() });
          cancelledEventIds.push(route.event_id);
        }
      });
      if (cancelledEventIds.length) this.consumeDeliveries(inbox, cancelledEventIds);
    }
  }

  stopBot(id) {
    const jobs = [...this.active.values()].filter(job => job.inbox.botId === id);
    for (const job of jobs) job.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped'));
    return Promise.all([...jobs.map(job => job.done), this.fastRead?.stopBot(id), this.pulseGlance?.stopBot(id)]).then(() => ({ status: 'stopped' }));
  }

  async disposeBot(id) {
    await this.stopBot(id);
    if (this.pumpTask) await this.pumpTask.catch(() => {});
    const pendingOpen = this.opening.get(id);
    if (pendingOpen) await pendingOpen.catch(() => {});
    const inbox = this.inboxes.get(id);
    if (inbox) {
      this.inboxes.delete(id);
      try { inbox.store.close(); } catch {}
    }
    try {
      await rm(join(this.dataRoot, 'bots', boxId(id)), { recursive: true, force: true });
    } catch {}
  }

  async alignBotOnEnable(botId) {
    const inbox = await this.inbox(botId, { create: false }).catch(() => null);
    if (!inbox) return;
    const now = new Date().toISOString();
    const cancelledEventIds = [];
    inbox.store.transaction(() => {
      for (const item of inbox.pending()) {
        if (item.wait_id || item.event?.type === 'call.receipt') continue;
        const { event, ...route } = item;
        inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
        cancelledEventIds.push(route.event_id);
      }
      for (const room of this.platform.room.rooms(botId)) {
        const latest = this.platform.room.lastSavedMessage.get(room.id);
        if (!latest) continue;
        const prior = inbox.store.getRecord(R.fastRead, room.id);
        if ((prior?.read_through_sequence ?? 0) >= latest.sequence) continue;
        inbox.store.putRecord(R.fastRead, {
          ...prior,
          id: room.id,
          bot_id: botId,
          room_id: room.id,
          read_through_id: latest.id,
          read_through_sequence: latest.sequence,
          updated_at: now,
        });
      }
    });
    if (cancelledEventIds.length) this.consumeDeliveries(inbox, cancelledEventIds);
  }

  retrySuspended(conversationId, runId) {
    const item = this.locate(conversationId);
    if (!item) return null;
    const { inbox, conversation } = item;
    const runs = inbox.runs(conversation.id);
    const target = runId ? runs.find(run => run.id === runId) : runs.findLast(run => run.state === 'suspended');
    if (!target || target.state !== 'suspended') return null;
    inbox.putRun({
      id: target.id,
      state: 'pending',
      error: null,
      retry_at: null,
      transport_retry: null,
      transient_retry: null,
    });
    this.wake();
    return { conversation_id: conversation.id, run_id: target.id, bot_id: inbox.botId, state: 'pending' };
  }

  messageActivity(roomId, messageId) {
    return roomPresence.messageActivity(this, roomId, messageId);
  }

  roomIdForConversation(conversation) {
    if (!conversation) return null;
    if (conversation.space?.kind === 'room') return conversation.space.id;
    if (conversation.session_id) {
      const session = this.platform.executions.record(sessionRef(conversation.session_id));
      if (session?.origin_room?.id) return session.origin_room.id;
      if (session?.source_space?.kind === 'room') return session.source_space.id;
      if (session?.space?.kind === 'room') return session.space.id;
    }
    return null;
  }

  setLiveActivity(botId, roomId, options = {}) {
    return roomPresence.setLiveActivity(this, botId, roomId, options);
  }

  clearLiveActivity(botId, roomId, phases = null, conversation_id = null) {
    return roomPresence.clearLiveActivity(this, botId, roomId, phases, conversation_id);
  }

  conversationLiveProgress(conversationId) {
    return roomPresence.conversationLiveProgress(this, conversationId);
  }

  roomActivities(roomId, sessions) {
    return roomPresence.roomActivities(this, roomId, sessions);
  }

  roomHasActiveWork(roomId) {
    return roomPresence.roomHasActiveWork(this, roomId);
  }

  botActivityState(bot, sessions) {
    return roomPresence.botActivityState(this, bot, sessions);
  }

  suspendedRunsForRoom(roomId) {
    return roomPresence.suspendedRunsForRoom(this, roomId);
  }

  setDraining(value) { this.draining = value; if (!value) this.wake(); }
  beginDrain() {
    this.setDraining(true);
    return {
      running: [...this.active.values()].map(job => job.runId),
      fast_read: this.fastRead ? this.fastRead.drainActive().map(item => item.id) : [],
      pulse_glance: this.pulseGlance ? this.pulseGlance.drainActive().map(item => item.id) : [],
      reflection: this.reflection ? this.reflection.activeList().map(item => item.id) : [],
    };
  }

  drainStatus() {
    const active = [
      ...this.activeRuns().map(job => ({ ...job, id: job.run_id, kind: 'run', status: 'running' })),
      ...(this.fastRead ? this.fastRead.drainActive() : []),
      ...(this.pulseGlance ? this.pulseGlance.drainActive() : []),
      ...(this.reflection ? this.reflection.activeList() : []),
    ];
    if (this.pumping) active.push({ id: 'bot-runtime', kind: 'runtime', status: 'writing' });
    for (const inbox of this.inboxes.values()) {
      this.flushInputs(inbox);
      for (const input of inbox.list(R.input, 'receipt_pending', 'pending')) active.push({ id: input.id, kind: 'call_receipt', status: 'pending' });
    }
    for (const id of this.opening.keys()) active.push({ id, kind: 'bot', status: 'opening' });
    return { active };
  }

  activeRuns() { return [...this.active.values()].map(job => ({ run_id: job.runId, bot_id: job.inbox.botId, conversation_id: job.conversation.id })); }

  async checkInstallation() {
    const state = await readInstallationState(this.dataRoot);
    if (state && ['prepared', 'draining', 'converting', 'data_ready'].includes(state.phase)) this.beginDrain();
    if (this.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
  }

  reclaimFreePages(maxPages = 128) {
    this.usage?.reclaimFreePages?.(maxPages);
    for (const inbox of this.inboxes.values()) inbox.store.reclaimFreePages(maxPages);
  }

  async close() {
    this.draining = true;
    this.closed = true;
    clearInterval(this.interval);
    clearImmediate(this.scheduled);
    for (const job of this.active.values()) job.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    const fastReadClose = this.fastRead?.close();
    const pulseGlanceClose = this.pulseGlance?.close();
    const reflectionClose = this.reflection?.close();
    const observerClose = this.taskObserver?.close();
    const dreamerClose = this.roomDreamer?.close();
    this.engine?.stop();
    await Promise.allSettled([this.pumpTask, fastReadClose, pulseGlanceClose, reflectionClose, observerClose, dreamerClose, ...this.opening.values(), ...this.starting.values()]);
    this.reclaimFreePages(256);
    for (const inbox of this.inboxes.values()) inbox.store.close();
    this.usage?.close();
  }
}

function boxId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw runtimeFailure('invalid_identity', 'Invalid Bot identity', 400);
  return id;
}
