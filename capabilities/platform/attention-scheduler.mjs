import { ExperimentLifecycle } from './experiment-lifecycle.mjs';
import { checkDailyAutonomousBudget, checkProblemBudget, structuralPreScreen, checkExternalQuotaAdmission, DEFAULT_FOREGROUND_RESERVE_PCT, DEFAULT_BATCH_CAPACITY } from './attention-admission.mjs';
import { propagateSignalToDormantItems, pollDueSubscriptions, _handleSubscriptionChanges } from './attention-subscriptions.mjs';
import { dispatchPendingActions } from './attention-dispatch.mjs';
import { isRoomQuietForDream, isSystemQuietForPromote, scanCrossRoomPromotionTags, tickDreamTensions } from './attention-dreams.mjs';
import { collectIdleCandidates, dispatchIdleBatch } from './attention-candidates.mjs';

const DISCOVERY_MIN_GAP_MS = 3 * 60_000;

export class AttentionScheduler {
  constructor({ platform, cognitionStore, cognitionResolver }) {
    this.platform = platform;
    this.cognitionStore = cognitionStore;
    this.cognitionResolver = cognitionResolver;
    this.lastIdleScanMs = 0;
    this.lastDiscoveryDispatchMs = 0;
    this.lastCrossRoomTagScanMs = 0;
    this.promotedTagStamps = new Map();
    this.activeExperiments = new Map(); // experimentId -> persistent state mirror
    this.experiments = new ExperimentLifecycle({
      platform, cognitionStore, cognitionResolver, activeExperiments: this.activeExperiments,
      settings: () => this._proactiveSettings(),
      checkQuota: (...args) => this.checkExternalQuotaAdmission(...args),
    });
    this.autonomousModelCalls = 0;
    this.latestRoomMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
    this.latestAnyMsgStmt = platform.store?.db?.prepare?.(
      `SELECT created_at FROM records WHERE kind='messages' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ) || null;
  }

  _proactiveSettings() {
    return this.platform.nerves?.readProactiveSettings?.() || {};
  }

  checkDailyAutonomousBudget(nowMs, explicitMaxDailyCalls) {
    return checkDailyAutonomousBudget(this, nowMs, explicitMaxDailyCalls);
  }

  consumeDailyAutonomousBudget(nowMs = Date.now(), explicitMaxDailyCalls = null) {
    const check = this.checkDailyAutonomousBudget(nowMs, explicitMaxDailyCalls);
    if (!check.allowed) return check;
    this.autonomousModelCalls++;
    return { ...check, count: (check.count || 0) + 1 };
  }

  checkProblemBudget(problemId, options) {
    return checkProblemBudget(this, problemId, options);
  }

  structuralPreScreen(candidates, options) {
    return structuralPreScreen(this.cognitionStore, candidates, options);
  }

  checkExternalQuotaAdmission(engineId, options) {
    return checkExternalQuotaAdmission(this.platform, engineId, options);
  }

  preemptForForeground({ kind = 'models', engine_id = null, tank_id = null } = {}) {
    const preempted = [];
    for (const [expId, exp] of this.activeExperiments.entries()) {
      if (exp.status !== 'running' || !exp.yield_to_foreground) continue;
      const sameEngine = engine_id && exp.engine_id && exp.engine_id === engine_id;
      const sameTank = tank_id && exp.tank_id && exp.tank_id === tank_id;
      const quotaTight = exp.engine_id
        ? !this.checkExternalQuotaAdmission(exp.engine_id, { requireKnown: false }).allowed
        : false;
      if (sameEngine || sameTank || quotaTight) {
        exp.status = 'preempting';
        exp.preempted_at = new Date().toISOString();
        exp.preempt_reason = sameEngine ? 'foreground_engine_contention' : (sameTank ? 'foreground_quota_tank_contention' : 'foreground_priority');
        this._saveExperimentRecord(exp);
        preempted.push(expId);
        void this.teardownExperiment(expId, { reason: exp.preempt_reason, preempted: true }).catch(() => {});
      }
    }
    // Also yield active autonomous discovery/reflection when foreground competes for tight shared model quota
    let abortedAutonomousReflection = 0;
    if (kind === 'models' || kind === 'external') {
      try {
        const reflModel = this.platform.runtime?.reflection?.resolveReflectionModel?.();
        let sameReflTank = false;
        const quotaTight = reflModel?.connection_id && this.platform.models?.buildQuotaTanks && this.platform.models?.catalog
          ? (() => {
              const tanks = this.platform.models.buildQuotaTanks(
                this.platform.models.catalog(),
                this.platform.engines?.list?.({ fresh: false }) || [],
              );
              const tank = tanks.find(t => Array.isArray(t.connectionIds) && t.connectionIds.includes(reflModel.connection_id));
              if (tank_id && tank?.id === tank_id) sameReflTank = true;
              return Boolean(tank?.usage?.windows?.some(w => Number.isFinite(Number(w.remainingPercent)) && Number(w.remainingPercent) <= DEFAULT_FOREGROUND_RESERVE_PCT));
            })()
          : false;
        if ((quotaTight || sameReflTank) && this.platform.runtime?.reflection?.abortAutonomous) {
          abortedAutonomousReflection = this.platform.runtime.reflection.abortAutonomous({ reason: 'foreground_priority' }) || 0;
        }
      } catch {}
    }
    return { preempted, aborted_autonomous_reflection: abortedAutonomousReflection };
  }

  propagateSignalToDormantItems(signal, nowMs) {
    return propagateSignalToDormantItems(this, signal, nowMs);
  }

  pollDueSubscriptions(nowMs, options) {
    return pollDueSubscriptions(this, nowMs, options);
  }

  _handleSubscriptionChanges(sub, changes, nowMs) {
    return _handleSubscriptionChanges(this, sub, changes, nowMs);
  }

  dispatchPendingActions(nowMs, settings) {
    return dispatchPendingActions(this, nowMs, settings);
  }

  tickDiscovery(nowMs = Date.now(), settings = this._proactiveSettings()) {
    if (settings.implicit_proactive_enabled === false || settings.discovery_enabled === false) {
      return { triggered: false, reason: 'disabled' };
    }
    if (!this.platform.runtime?.reflection?.enqueueDiscovery) {
      return { triggered: false, reason: 'runtime_unavailable' };
    }
    // Only explore during foreground idle & not composing
    const activeRuns = this.platform.runtime?.activeRuns?.() || [];
    if (activeRuns.length > 0) return { triggered: false, reason: 'foreground_busy' };
    if (this.platform.nerves?.isUserComposing?.(null, nowMs)) return { triggered: false, reason: 'user_composing' };
    if (nowMs - this.lastDiscoveryDispatchMs < DISCOVERY_MIN_GAP_MS) {
      return { triggered: false, reason: 'cooldown' };
    }
    const budget = this.checkDailyAutonomousBudget(nowMs);
    if (!budget.allowed) return { triggered: false, reason: budget.code };

    const shadow = settings.l4_shadow_enabled === true;
    const cursorKey = shadow ? 'discovery_shadow:global' : 'discovery:global';
    const cursor = this.cognitionStore.getCursor(cursorKey);
    const sinceIso = cursor?.last_reviewed_at || cursor?.since_iso || null;
    const afterId = cursor?.last_signal_id || null;
    const caseOffset = Number.isSafeInteger(cursor?.case_offset) && cursor.case_offset > 0 ? cursor.case_offset : 0;

    // Zero-token check: only wake discovery LLM if genuinely new signals, new work cases (incl. successes), continuing page, or due plans exist!
    const newSignals = this.cognitionStore.listDiscoverySignals?.({ sinceIso, afterId, limit: 20 }) || [];
    const recentCases = this.cognitionStore.listWorkCases?.({ limit: 30 }) || [];
    const newCases = sinceIso
      ? recentCases.filter(c => String(c.updated_at || c.created_at || '') > sinceIso)
      : recentCases;
    const dueQuestions = (this.cognitionStore.listOpenQuestions?.({ status: ['open', 'waiting'] }) || []).filter(q => {
      const nextMs = q.next_check_at ? Date.parse(q.next_check_at) : 0;
      const due = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
      const newer = !sinceIso || String(q.updated_at || '') > sinceIso;
      return due || newer;
    });

    if (!newSignals.length && !newCases.length && !dueQuestions.length && caseOffset === 0) {
      return { triggered: false, reason: 'nothing_new_or_due' };
    }

    const res = this.platform.runtime.reflection.enqueueDiscovery({
      shadow,
      sinceIso,
      afterId,
      caseOffset,
      roomId: null,
      triggerReason: newSignals.length ? 'new_signals' : (newCases.length ? 'new_work_cases' : (caseOffset > 0 ? 'next_case_page' : 'due_questions')),
    });
    if (res?.queued) {
      this.lastDiscoveryDispatchMs = nowMs;
      return { triggered: true, shadow, batch_id: res.batch_id || null };
    }
    return { triggered: false, reason: res?.reason || 'not_queued' };
  }

  isRoomQuietForDream(roomId, minSilenceMs, nowMs) {
    return isRoomQuietForDream(this, roomId, minSilenceMs, nowMs);
  }

  isSystemQuietForPromote(nowMs) {
    return isSystemQuietForPromote(this, nowMs);
  }

  scanCrossRoomPromotionTags(nowMs) {
    return scanCrossRoomPromotionTags(this, nowMs);
  }

  tickDreamTensions(nowMs) {
    return tickDreamTensions(this, nowMs);
  }

  enforceExperimentTimeouts(nowMs = Date.now()) {
    let timedOut = 0;
    for (const [expId, exp] of [...this.activeExperiments.entries()]) {
      if (exp.status === 'prepared' && exp.prepared_at) {
        const preparedAgeMin = (nowMs - Date.parse(exp.prepared_at)) / 60_000;
        if (Number.isFinite(preparedAgeMin) && preparedAgeMin >= 15) {
          this.releasePreparedExperiment(expId, 'prepared_timeout_unstarted');
          timedOut++;
        }
        continue;
      }
      if (exp.status !== 'running' || !exp.started_at) continue;
      const limitMin = Number(exp.duration_limit_minutes) || 120;
      const elapsedMin = (nowMs - Date.parse(exp.started_at)) / 60_000;
      if (Number.isFinite(elapsedMin) && elapsedMin >= limitMin) {
        exp.status = 'preempting';
        this._saveExperimentRecord(exp);
        timedOut++;
        void this.teardownExperiment(expId, { reason: 'duration_limit_exceeded', preempted: true }).catch(() => {});
      }
    }
    return timedOut;
  }

  tick(nowMs = Date.now()) {
    if (this.platform.draining) return { polled: 0, screened: 0, dispatched: 0, dreams: 0 };

    // 1. Always enforce active L5 experiment duration limits & poll due zero-token subscriptions
    this.enforceExperimentTimeouts(nowMs);
    const subRes = this.pollDueSubscriptions(nowMs);

    if (nowMs - this.lastIdleScanMs < 30_000) {
      return { polled: subRes.checked, screened: 0, dispatched: 0, dreams: 0 };
    }
    this.lastIdleScanMs = nowMs;

    // 2. 0-token attention surface sweep (Focus cap <= 5, cooling warm-shelf, due resurface horizons)
    try { this.platform.attentionSurface?.reconcile?.(nowMs); } catch {}

    // 3. Unified Tension -> Dream background consolidation (always runs for context & memory hygiene)
    const dreamRes = this.tickDreamTensions(nowMs);

    const settings = this._proactiveSettings();

    // 4. Dispatch durable follow-up actions (including mandated handoffs & investigations)
    const actionRes = this.dispatchPendingActions(nowMs, settings);

    if (settings.implicit_proactive_enabled === false) {
      return {
        polled: subRes.checked,
        screened: 0,
        dispatched: actionRes.dispatched,
        actions_dispatched: actionRes.dispatched,
        dreams: dreamRes.dispatched,
        skipped: 'implicit_proactive_disabled',
      };
    }

    // 5. Gather open questions & non-dream cognitive tensions with unprocessed evidence, reactivation signals, or due re-check
    const candidates = collectIdleCandidates(this, nowMs);

    const l4ShadowMode = settings.l4_shadow_enabled === true;
    const dailyBudget = this.checkDailyAutonomousBudget(nowMs);
    if (!dailyBudget.allowed) {
      return {
        polled: subRes.checked,
        screened: 0,
        dispatched: actionRes.dispatched,
        actions_dispatched: actionRes.dispatched,
        dreams: dreamRes.dispatched,
        skipped_reason: dailyBudget.code,
      };
    }

    const batch = screenIdleBatch({ scheduler: this, candidates, settings, nowMs, l4ShadowMode });

    const dispatched = dispatchIdleBatch({ scheduler: this, batch, nowMs, l4ShadowMode });

    // 6. Open-ended L4 idle discovery (zero LLM calls when nothing new or due!)
    const discoveryRes = dispatched === 0 ? this.tickDiscovery(nowMs, settings) : { triggered: false, reason: 'reflection_batch_dispatched' };

    return {
      polled: subRes.checked,
      screened: batch.length,
      dispatched,
      actions_dispatched: actionRes.dispatched,
      discovery_triggered: Boolean(discoveryRes.triggered),
      dreams: dreamRes.dispatched,
      shadow: l4ShadowMode,
    };
  }

  _markCandidateProcessed(cand, nowMs) {
    if (cand.kind === 'open_question') {
      this.cognitionStore.upsertOpenQuestion({
        id: cand.id,
        decision_impact: cand.record.decision_impact,
        evidence_version_processed: cand.evidence_version,
        pending_reactivation_signals: [],
        last_checked_at: new Date(nowMs).toISOString(),
      });
    } else if (cand.kind === 'cognitive_tension') {
      this.platform.field?.markConsidered?.(cand.id, {
        processedEvidenceVersion: cand.evidence_version,
        nowMs,
      });
    }
  }

  _saveExperimentRecord(exp) {
    return this.experiments._saveExperimentRecord(exp);
  }

  getExperiment(experimentId) {
    return this.experiments.getExperiment(experimentId);
  }

  listExperiments(options) {
    return this.experiments.listExperiments(options);
  }

  activeExperimentCountForMandate(mandateId) {
    return this.experiments.activeExperimentCountForMandate(mandateId);
  }

  inspectExperimentIsolation(options) {
    return this.experiments.inspectExperimentIsolation(options);
  }

  prepareAutonomousExperiment(options) {
    return this.experiments.prepareAutonomousExperiment(options);
  }

  attachPendingSession(experimentId, sessionId) {
    return this.experiments.attachPendingSession(experimentId, sessionId);
  }

  registerExperimentSession(experimentId, sessionId) {
    return this.experiments.registerExperimentSession(experimentId, sessionId);
  }

  markExperimentRunning(experimentId, sessionId) {
    return this.experiments.markExperimentRunning(experimentId, sessionId);
  }

  markExperimentUnknown(experimentId, sessionId, reason) {
    return this.experiments.markExperimentUnknown(experimentId, sessionId, reason);
  }

  releasePreparedExperiment(experimentId, reason) {
    return this.experiments.releasePreparedExperiment(experimentId, reason);
  }

  onExperimentSessionSettled(session, facts) {
    return this.experiments.onExperimentSessionSettled(session, facts);
  }

  completeExperiment(experimentId, details) {
    return this.experiments.completeExperiment(experimentId, details);
  }

  teardownExperiment(experimentId, details) {
    return this.experiments.teardownExperiment(experimentId, details);
  }

  reconcileExperimentsOnStartup(activeSessions, nowMs) {
    return this.experiments.reconcileExperimentsOnStartup(activeSessions, nowMs);
  }

  cancelExperimentsForAction(actionId, details) {
    return this.experiments.cancelExperimentsForAction(actionId, details);
  }

  revokeMandateAndStopExperiments(mandateId, details) {
    return this.experiments.revokeMandateAndStopExperiments(mandateId, details);
  }
}

function screenIdleBatch({ scheduler, candidates, settings, nowMs, l4ShadowMode }) {
  const filteredCandidates = candidates.filter(c => {
    if (l4ShadowMode && scheduler.cognitionStore.hasCompletedShadow?.(c.id, c.evidence_version || 1)) return false;
    const hasNewEvidence = (c.evidence_version || 1) > (c.processed_evidence_version || 0)
      || (Array.isArray(c.pending_reactivation_signals) && c.pending_reactivation_signals.length > 0);
    if (!scheduler.checkProblemBudget(c.id, { shadow: l4ShadowMode, hasNewEvidence }).allowed) return false;
    if (!c.room_id) return true;
    const room = scheduler.platform.store.get('rooms', c.room_id);
    if (!room || room.archivedAt) return false;
    const policy = room.initiative_policy || (room.id === 'summon-hub' ? 'ambient' : 'important_only');
    return policy !== 'off';
  });

  const batchCapacity = Math.max(1, Number(settings.user_configured_limits?.max_concurrent_autonomous) || DEFAULT_BATCH_CAPACITY);
  const batch = scheduler.structuralPreScreen(filteredCandidates, {
    nowMs,
    maxK: batchCapacity,
    cursorKey: l4ShadowMode ? 'reflection_batch_shadow' : 'reflection_batch',
    persistCursor: true,
  });
  return batch;
}
