import { callRecords, waitRecords } from '../../../capabilities/platform/calls.mjs';
import {
  activeRunStates, botRef, now, recordKey, runtimeRecords as R, sessionRef, terminalCallStates,
} from '../storage/runtime-records.mjs';

const terminalRunStates = new Set(['completed', 'stopped', 'failed', 'cancelled', 'access_revoked', 'archived']);

export class RunRecovery {
  constructor({ platform, inboxes, controls, receipts, inspection, wake, readFor }) {
    this.platform = platform;
    this.inboxes = inboxes;
    this.controls = controls;
    this.receipts = receipts;
    this.inspection = inspection;
    this.wake = wake;
    this.readFor = readFor;
  }

  reconcileReturnWaits(inbox, extraOwnerRunIds = []) {
    const owners = new Set((extraOwnerRunIds || []).filter(Boolean));
    const ts = now();
    // Reconcile both 'waiting' and 'pending_delivery' local waits against platform truth.
    const openWaits = [
      ...inbox.list(R.wait, 'status', 'waiting'),
      ...inbox.list(R.wait, 'status', 'pending_delivery'),
    ];
    for (const wait of openWaits) {
      const ownerRun = inbox.run(wait.run_id);
      if (!ownerRun || terminalRunStates.has(ownerRun.state)) {
        inbox.store.putRecord(R.wait, { ...wait, status: 'cancelled', result_position: wait.result_position || 'cancelled' });
        continue;
      }
      const published = this.platform.store.get(waitRecords, wait.id);
      if (!published) {
        if (ownerRun.conversation_id !== wait.conversation_id) continue;
        const call = this.platform.store.get(callRecords, wait.call_id);
        const targetSession = wait.target?.kind === 'session' ? this.platform.executions?.record?.(wait.target) : null;
        const sessionGoneOrTerminal = Boolean(
          wait.target?.kind === 'session' && (!targetSession || !this.platform.isActiveSession?.(targetSession)),
        );
        if (!call || terminalCallStates.has(call.status) || sessionGoneOrTerminal) {
          const nextStatus = call && terminalCallStates.has(call.status) ? call.status : 'cancelled';
          inbox.store.putRecord(R.wait, { ...wait, status: nextStatus, result_position: call?.result_ref?.id || nextStatus });
          for (const route of inbox.list(R.route, 'wait_id', wait.id)) {
            if (route.state === 'pending' && (!inbox.event(route.event_id) || nextStatus === 'cancelled')) {
              inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts, orphan_cleanup: true });
            }
          }
          owners.add(wait.run_id);
        }
        continue;
      }
      if (published.bot_id !== inbox.botId || published.run_id !== wait.run_id ||
          published.call_id !== wait.call_id || published.conversation_id !== wait.conversation_id ||
          ownerRun.conversation_id !== wait.conversation_id) continue;
      if (published.status === 'pending_delivery') {
        this.platform.deliveries.resumeAwaitedReceipt(published);
      } else if (published.status === 'inline' || terminalCallStates.has(published.status)) {
        inbox.store.putRecord(R.wait, { ...wait, status: published.status, result_position: published.result_position || published.status });
        owners.add(wait.run_id);
      } else if (published.status === 'access_revoked' && published.latest_event_id === wait.latest_event_id) {
        const route = inbox.store.getRecord(R.route, recordKey(published.latest_event_id, wait.id));
        if (route?.state === 'access_revoked') {
          inbox.settleWait(route, route.state);
          owners.add(wait.run_id);
        }
      }
    }
    // Heal any pending routes whose backing event no longer exists.
    for (const route of inbox.list(R.route, 'state', 'pending')) {
      if (inbox.event(route.event_id)) continue;
      inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts, dangling_event_cleanup: true });
      if (route.run_id) owners.add(route.run_id);
    }
    for (const id of owners) {
      const run = inbox.run(id);
      if (!run || run.state !== 'waiting') continue;
      const conversation = inbox.conversation(run.conversation_id);
      const hasResolvablePending = (run.route_ids || []).some(routeId => {
        const r = inbox.store.getRecord(R.route, routeId);
        return r?.state === 'pending' && Boolean(inbox.event(r.event_id));
      });
      if (inbox.hasOpenWaits(id) || hasResolvablePending) continue;
      const finalState = run.result ? 'completed' : 'stopped';
      inbox.putRun({ id, state: finalState });
      if (['room', 'pi'].includes(conversation?.kind) && run.result) {
        this.receipts.stageInputs(inbox, conversation, id, finalState, run.result);
      }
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
      const errorText = '后台服务重启或异常中断后该 Pi 会话已无活跃任务，可按需用 summon_send_input(kind:"next") 续跑或另开新会话。';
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
        try {
          this.platform.tasks?.onSessionStateChange?.(session.id, 'failed', {
            engine_id: 'pi',
            error: errorText,
          });
        } catch {}
      }
    }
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
      const attachedIds = (room?.attached_workspaces || []).map(w => w?.id).filter(Boolean);
      return Boolean(scope.model_ids?.length && (run.error?.code === 'connection_forbidden' || scope.model_ids.includes(details?.connection_id))) ||
        Boolean(scope.workspace_ids?.length && (scope.workspace_ids.includes(details?.workspace_id) ||
          scope.workspace_ids.includes(convSession?.workspace_ref?.id) ||
          attachedIds.some(id => scope.workspace_ids.includes(id))));
    }
    if (scope.kind === 'workspace') {
      if (!scope.id || !this.platform.workspaceAvailable(scope.id, actor)) return false;
      const room = conversation.space?.kind === 'room' ? this.platform.store.get('rooms', conversation.space.id) : null;
      const attachedIds = (room?.attached_workspaces || []).map(w => w?.id).filter(Boolean);
      const roomWsId = room?.id ? `ws-room-${room.id}` : null;
      return details?.workspace_id === scope.id || convSession?.workspace_ref?.id === scope.id || roomWsId === scope.id || attachedIds.includes(scope.id);
    }
    return false;
  }

  resumeAuthorizedRuns(inbox, conversation, bot, recoveryScope = null) {
    const recoverableCodes = new Set([
      'connection_forbidden',
      'connection_unavailable',
      'access_changed',
      'updating',
      'auth_expired',
      'quota_exhausted',
      ...(recoveryScope?.kind === 'model' ? ['provider_request_rejected', 'model_response_incomplete'] : []),
    ]);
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
      const clearBindingForModelChange = recoveryScope?.kind === 'model' && Boolean(run.binding);
      inbox.putRun({ id: run.id, state: 'pending', retry_at: null, error: null, transient_retry: null,
        ...(clearBindingForModelChange ? { transport_retry: null, binding: null } : (!keepBinding && run.binding ? { binding: null } : {})) });
    }
  }

  resumeRecoveredRuns(scope = null) {
    if (!scope || !scope.kind) return;
    for (const [botId, inbox] of this.inboxes) {
      if (scope.kind === 'bot_access' && scope.bot_id && botId !== scope.bot_id) continue;
      const bot = this.platform.store.get('platform-bots', botId);
      if (!bot?.enabled || bot.archivedAt) continue;
      for (const conversation of inbox.store.listRecords(R.conversation)) {
        if (!this.controls.conversationActive(conversation)) continue;
        this.resumeAuthorizedRuns(inbox, conversation, bot, scope);
      }
    }
    this.wake();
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

  retrySuspended(conversationId, runId) {
    const item = this.inspection.locate(conversationId);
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
      ...(target.binding ? { binding: null } : {}),
    });
    this.wake();
    return { conversation_id: conversation.id, run_id: target.id, bot_id: inbox.botId, state: 'pending' };
  }
}
