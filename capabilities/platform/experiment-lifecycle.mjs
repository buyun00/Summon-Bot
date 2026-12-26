import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanShort } from './cognition-store.mjs';
import { experimentRecords } from './cognition-evidence.mjs';
import { reject } from './contract.mjs';
import { captureGitDirtyBaseline, checkDeliveryMandate, deliverExperimentResult, collectWorkspaceChanges } from './experiment-completion.mjs';

export class ExperimentLifecycle {
  constructor({ platform, cognitionStore, cognitionResolver, activeExperiments, settings, checkQuota }) {
    this.platform = platform;
    this.cognitionStore = cognitionStore;
    this.cognitionResolver = cognitionResolver;
    this.activeExperiments = activeExperiments;
    this._proactiveSettings = settings;
    this.checkExternalQuotaAdmission = checkQuota;
  }

  _saveExperimentRecord(exp) {
    if (!exp?.experiment_id || !this.platform.store) return exp;
    return this.platform.store.save(experimentRecords, {
      ...exp,
      id: exp.experiment_id,
      updated_at: new Date().toISOString(),
    });
  }

  getExperiment(experimentId) {
    if (!experimentId) return null;
    return this.activeExperiments.get(experimentId)
      || this.platform.store?.get?.(experimentRecords, experimentId)
      || null;
  }

  listExperiments({ status = null, mandateId = null, roomId = null } = {}) {
    const statusSet = status ? new Set(Array.isArray(status) ? status : [status]) : null;
    return (this.platform.store?.list?.(experimentRecords) || [])
      .filter(exp => {
        if (statusSet && !statusSet.has(exp.status)) return false;
        if (mandateId && exp.mandate_id !== mandateId) return false;
        if (roomId && exp.room_id !== roomId) return false;
        return true;
      })
      .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  }

  activeExperimentCountForMandate(mandateId) {
    if (!mandateId) return 0;
    return this.listExperiments({ mandateId, status: ['prepared', 'running', 'preempting', 'unknown_start'] }).length;
  }

  inspectExperimentIsolation({ engineId, experimentId, prodWorkspacePaths = [] }) {
    const expWorkspacePath = join(resolve(this.platform.dataRoot), 'experiments', experimentId);
    const gaps = [];
    const normalizedProd = prodWorkspacePaths.filter(Boolean).map(p => resolve(p).toLowerCase());
    const normalizedExp = resolve(expWorkspacePath).toLowerCase();
    if (normalizedProd.some(p => normalizedExp === p || normalizedExp.startsWith(p + '\\') || normalizedExp.startsWith(p + '/'))) {
      gaps.push('experiment_path_overlaps_prod_workspace');
    }

    let engineSandboxMode = 'unsupported';
    let writeStepsAllowed = false;
    if (engineId === 'codex') {
      engineSandboxMode = 'workspace-write';
      writeStepsAllowed = true;
    } else if (engineId === 'pi' || engineId === 'exec') {
      engineSandboxMode = 'host_checked_workspace';
      writeStepsAllowed = true;
    } else {
      engineSandboxMode = 'unverified_engine_sandbox';
      writeStepsAllowed = false;
      gaps.push(`engine_${engineId}_lacks_verified_write_sandbox`);
    }

    return {
      experiment_id: experimentId,
      experiment_workspace: expWorkspacePath,
      engine_id: engineId,
      engine_sandbox_mode: engineSandboxMode,
      write_steps_allowed: writeStepsAllowed,
      platform_env_stripped: true,
      loopback_ephemeral_ports_only: true,
      gaps,
      fully_isolated: gaps.length === 0,
    };
  }

  prepareAutonomousExperiment({
    mandateId,
    engineId = 'codex',
    roomId = null,
    title = '',
    objective = '',
    expectedImprovement = '',
    baselineSummary = '',
    evaluationPlan = '',
    decisionId = null,
    actionId = null,
    prodWorkspacePaths = [],
    expectedMandateVersion = null,
    estimatedCostUsd = 0,
    isExtraBilling = false,
  } = {}) {
    const { auth, quota } = requireExperimentAdmission({ scheduler: this, mandateId, expectedMandateVersion, engineId, roomId, estimatedCostUsd, isExtraBilling });

    const experimentId = `exp_${randomUUID().slice(0, 12)}`;
    const isolation = this.inspectExperimentIsolation({ engineId, experimentId, prodWorkspacePaths });
    if (!isolation.fully_isolated || !isolation.write_steps_allowed) {
      reject('experiment_isolation_insufficient', `自主实验隔离边界不满足要求：${isolation.gaps.join(', ') || isolation.engine_sandbox_mode}`, 409, { isolation });
    }
    mkdirSync(isolation.experiment_workspace, { recursive: true });

    const prodBaselines = {};
    for (const p of prodWorkspacePaths) {
      if (p) prodBaselines[resolve(p)] = captureGitDirtyBaseline(resolve(p));
    }

    const nowIso = new Date().toISOString();
    const rawLeaseId = `exp_res:${experimentId}`;
    const lease = this.platform.resources?.acquire?.('external', `experiment:${experimentId}`, {
      id: rawLeaseId,
      priority: 'autonomous',
      purpose: 'autonomous_experiment',
      mandate_id: mandateId,
      experiment_id: experimentId,
      engine_id: engineId,
      reserved_cost_usd: Number(estimatedCostUsd) || 0,
      estimated_cost_usd: Number(estimatedCostUsd) || 0,
    });
    const leaseId = lease?.id || rawLeaseId;

    // Status starts as 'prepared' — ONLY transitions to 'running' after open_session actually accepts and starts!
    const state = {
      id: experimentId,
      experiment_id: experimentId,
      mandate_id: mandateId,
      mandate_version: auth.mandate.version,
      room_id: roomId || auth.mandate.room_id || null,
      decision_id: decisionId || null,
      action_id: actionId || null,
      engine_id: engineId,
      tank_id: quota.tank?.id || null,
      lease_id: leaseId,
      title: cleanShort(title || 'Autonomous Experiment', 180),
      objective: String(objective || '').trim(),
      expected_improvement: String(expectedImprovement || '').trim() || null,
      baseline_summary: String(baselineSummary || '').trim() || null,
      evaluation_plan: String(evaluationPlan || '').trim() || null,
      isolation,
      prod_baselines: prodBaselines,
      yield_to_foreground: auth.mandate.resources?.yield_to_foreground !== false,
      duration_limit_minutes: Number.isSafeInteger(auth.mandate.duration_limit_minutes) && auth.mandate.duration_limit_minutes >= 5
        ? auth.mandate.duration_limit_minutes
        : null,
      delivery_target: auth.mandate.delivery_target || 'summon_hub',
      estimated_cost_usd: Number(estimatedCostUsd) || 0,
      session_ids: [],
      ephemeral_ports: [],
      status: 'prepared',
      prepared_at: nowIso,
      started_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this._saveExperimentRecord(state);
    this.activeExperiments.set(experimentId, state);
    return state;
  }

  attachPendingSession(experimentId, sessionId) {
    const exp = this.getExperiment(experimentId);
    if (!exp || !sessionId) return { ok: false, reason: 'experiment_not_found' };
    if (!['prepared', 'running'].includes(exp.status)) {
      return { ok: false, reason: `experiment_not_active:${exp.status}`, status: exp.status };
    }
    if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
    if (!exp.session_ids.includes(sessionId)) {
      exp.session_ids.push(sessionId);
    }
    this.activeExperiments.set(experimentId, exp);
    this._saveExperimentRecord(exp);
    return { ok: true, experiment: exp };
  }

  registerExperimentSession(experimentId, sessionId) {
    return this.attachPendingSession(experimentId, sessionId).experiment || null;
  }

  markExperimentRunning(experimentId, sessionId) {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    // Never resurrect an experiment already preempted, revoked, cancelled, or failed before start.
    if (!['prepared', 'running'].includes(exp.status)) {
      return null;
    }
    const nowIso = new Date().toISOString();
    if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
    if (sessionId && !exp.session_ids.includes(sessionId)) {
      exp.session_ids.push(sessionId);
    }
    const wasPrepared = exp.status === 'prepared';
    // Preserve original started_at across continuations so duration_limit_minutes is NEVER reset!
    exp.started_at = exp.started_at || nowIso;
    exp.status = 'running';
    this.activeExperiments.set(experimentId, exp);
    const saved = this._saveExperimentRecord(exp);
    if (wasPrepared) {
      this.cognitionStore.recordMandateRun(exp.mandate_id, {
        run_id: experimentId,
        decision_id: exp.decision_id || null,
        status: 'running',
        started_at: exp.started_at,
        duration_minutes: 0,
        nowIso,
      });
    }
    return saved;
  }

  markExperimentUnknown(experimentId, sessionId = null, reason = 'start_status_unknown') {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    if (sessionId) {
      if (!Array.isArray(exp.session_ids)) exp.session_ids = [];
      if (!exp.session_ids.includes(sessionId)) exp.session_ids.push(sessionId);
    }
    // Keep resource reservation & activeExperiments entry intact until live session state is confirmed!
    exp.status = 'unknown_start';
    exp.failure_reason = cleanShort(reason || 'start_status_unknown', 240);
    this.activeExperiments.set(experimentId, exp);
    return this._saveExperimentRecord(exp);
  }

  releasePreparedExperiment(experimentId, reason = 'start_failed') {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    if (exp.status !== 'prepared') return exp;
    const nowIso = new Date().toISOString();
    exp.status = 'start_failed';
    exp.failure_reason = cleanShort(reason || 'start_failed', 240);
    exp.finished_at = nowIso;
    if (exp.lease_id) {
      try { this.platform.resources?.finish?.(exp.lease_id, { outcome: 'failed' }); } catch {}
    }
    this.activeExperiments.delete(experimentId);
    return this._saveExperimentRecord(exp);
  }

  onExperimentSessionSettled(session, facts = {}) {
    if (!session?.experiment_id) return null;
    const exp = this.getExperiment(session.experiment_id);
    if (!exp) return null;
    exp.last_session_status = facts.status || session.status || null;
    exp.last_session_settled_at = new Date().toISOString();
    if (facts.stale_mandate === true && ['prepared', 'running'].includes(exp.status)) {
      void this.teardownExperiment(exp.experiment_id, { reason: 'mandate_revoked', preempted: true }).catch(() => {});
    }
    return this._saveExperimentRecord(exp);
  }

  async completeExperiment(experimentId, {
    observedResult = '',
    evaluationVerdict = 'inconclusive', // improved | no_improvement | regressed | inconclusive | rejected
    independentEvaluatorRef = null,
    unverifiedItems = [],
    deliverySummary = '',
    applicableConditions = '',
    knownLimitations = '',
    artifacts = [],
    costUsd = 0,
  } = {}) {
    const exp = this.getExperiment(experimentId);
    if (!exp) reject('experiment_not_found', `Experiment not found: ${experimentId}`, 404);
    if (['prepared', 'start_failed', 'cancelled_before_start'].includes(exp.status)) {
      reject('experiment_not_started', `自主实验 ${experimentId} 尚未实际运行（当前状态：${exp.status}），不能结案或交付成果`, 409);
    }
    const cleanEvaluatorRef = typeof independentEvaluatorRef === 'string' && independentEvaluatorRef.trim()
      ? independentEvaluatorRef.trim()
      : null;
    exp.observed_result = String(observedResult || '').trim() || null;
    exp.evaluation_verdict = String(evaluationVerdict || 'inconclusive').trim();
    exp.independent_evaluator_ref = cleanEvaluatorRef;
    exp.self_reported = !cleanEvaluatorRef;
    exp.unverified_items = Array.isArray(unverifiedItems) ? unverifiedItems : [];
    exp.delivery_summary = String(deliverySummary || '').trim() || null;
    exp.applicable_conditions = String(applicableConditions || '').trim() || null;
    exp.known_limitations = String(knownLimitations || '').trim() || null;
    if (Array.isArray(artifacts) && artifacts.length) exp.artifacts = artifacts;
    this._saveExperimentRecord(exp);

    // Check live mandate state (including expiry) & linked action cancellation BEFORE tearing down & delivering!
    const { mandateActive, actionCancelled, mandateExpired } = checkDeliveryMandate(this, exp);

    const tornDown = await this.teardownExperiment(experimentId, {
      reason: 'completed',
      preempted: false,
      costUsd,
      evaluationVerdict: exp.evaluation_verdict,
    });

    const { deliveryResult, deliveryMessage, deliveryChannel, deliveryError } = deliverExperimentResult({ scheduler: this, experimentId, mandateActive, actionCancelled, exp, cleanEvaluatorRef });
    if (exp.action_id && !actionCancelled) {
      try {
        const baseSummary = `[${exp.evaluation_verdict}] ${exp.delivery_summary || exp.observed_result || ''}`.trim();
        this.cognitionStore.updateFollowUpAction(exp.action_id, {
          status: 'completed',
          ...(deliveryError ? { last_error: deliveryError } : {}),
          result_summary: deliveryError ? `${baseSummary}（成果投递失败：${deliveryError}）` : baseSummary,
        });
      } catch {}
    }
    try {
      this.cognitionStore.noteDiscoverySignal?.({
        signal_type: 'experiment_completed',
        source_id: `experiment:${experimentId}`,
        room_id: exp.room_id || null,
        summary: `自主实验「${exp.title}」完成（结论：${exp.evaluation_verdict}）：${exp.observed_result || exp.delivery_summary || ''}`,
        capability_tags: [exp.engine_id, 'autonomous_experiment', exp.evaluation_verdict].filter(Boolean),
      });
    } catch {}
    return {
      experiment: tornDown || exp,
      delivery_result: deliveryResult,
      delivered: Boolean(deliveryMessage?.id),
      delivery_channel: deliveryChannel,
      ...(deliveryError ? { delivery_error: deliveryError } : {}),
      ...(actionCancelled ? { delivery_skipped_reason: 'action_cancelled' } : (!mandateActive ? { delivery_skipped_reason: mandateExpired ? 'mandate_expired' : 'mandate_inactive' } : {})),
    };
  }

  async teardownExperiment(experimentId, { reason = 'completed', preempted = false, costUsd = 0, evaluationVerdict = null } = {}) {
    const exp = this.getExperiment(experimentId);
    if (!exp) return null;
    const nowIso = new Date().toISOString();
    const startMs = Date.parse(exp.started_at || exp.prepared_at || nowIso);
    const elapsedMin = exp.started_at ? Math.max(0.1, (Date.now() - startMs) / 60_000) : 0;

    const stopUnconfirmed = [];
    for (const sid of (exp.session_ids || [])) {
      try { this.cognitionResolver?.revokeSessionQueryTokens?.(sid); } catch {}
      const sess = this.platform.store.get('platform-sessions', sid);
      if (sess && this.platform.isActiveSession(sess)) {
        try {
          const { record } = this.platform.calls.begin('stop_session', { actor: { kind: 'platform', id: 'attention_scheduler' } });
          await this.platform.executions.stop(
            { target: { kind: 'session', id: sid }, scope: 'target_and_owned_calls' },
            { actor: { kind: 'user', id: 'user' } },
            record,
            { suppressReceipt: true, suppressWake: true },
          );
          const afterSess = this.platform.store.get('platform-sessions', sid);
          if (afterSess && this.platform.isActiveSession(afterSess)) {
            stopUnconfirmed.push(sid);
          }
        } catch {
          stopUnconfirmed.push(sid);
        }
      }
    }

    const unattributedChanges = collectWorkspaceChanges(exp);
    const wasNeverStarted = exp.status === 'prepared';
    exp.status = wasNeverStarted ? 'cancelled_before_start' : (preempted ? 'preempted' : reason);
    exp.teardown_reason = reason;
    exp.finished_at = nowIso;
    exp.elapsed_minutes = Number(elapsedMin.toFixed(2));
    exp.cost_usd = Number((Number(costUsd) || exp.cost_usd || 0).toFixed(6));
    exp.unattributed_changes = unattributedChanges;
    if (stopUnconfirmed.length) {
      exp.stop_unconfirmed_sessions = stopUnconfirmed;
    }
    if (exp.lease_id) {
      try {
        this.platform.resources?.finish?.(exp.lease_id, {
          outcome: stopUnconfirmed.length ? 'unknown' : exp.status,
          cost_usd: exp.cost_usd || null,
          measuredCostUsd: exp.cost_usd || null,
        });
      } catch {}
    }
    this.activeExperiments.delete(experimentId);
    const saved = this._saveExperimentRecord(exp);

    if (!wasNeverStarted) {
      this.cognitionStore.recordMandateRun(exp.mandate_id, {
        run_id: experimentId,
        decision_id: exp.decision_id || null,
        evaluation_verdict: evaluationVerdict || exp.evaluation_verdict || null,
        status: exp.status,
        duration_minutes: Number(elapsedMin.toFixed(2)),
        cost_usd: exp.cost_usd,
        nowIso,
      });
    }
    if (preempted && exp.action_id) {
      try {
        const isMandateClosed = reason === 'mandate_paused' || reason === 'mandate_revoked';
        this.cognitionStore.updateFollowUpAction(exp.action_id, {
          status: isMandateClosed ? 'cancelled' : 'failed_retryable',
          retry_reason: reason,
          ...(isMandateClosed ? {} : { next_run_at: new Date(Date.now() + 10 * 60_000).toISOString() }),
        });
      } catch {}
    }
    return saved;
  }

  reconcileExperimentsOnStartup(activeSessions = [], nowMs = Date.now()) {
    const liveIds = new Set((Array.isArray(activeSessions) ? activeSessions : []).map(s => s?.id).filter(Boolean));
    const unresolved = this.listExperiments({ status: ['prepared', 'running', 'preempting', 'unknown_start'] });
    let restored = 0;
    let released = 0;
    let tornDown = 0;

    for (const exp of unresolved) {
      if (exp.status === 'prepared') {
        const hasLive = (exp.session_ids || []).some(sid => liveIds.has(sid));
        if (!hasLive) {
          this.releasePreparedExperiment(exp.experiment_id, 'restarted_before_session_start');
          released++;
          continue;
        }
      }
      const mAuth = this.cognitionStore.checkMandateAuthority(exp.mandate_id, {
        action: 'local_experiment',
        expectedVersion: exp.mandate_version ?? null,
        engineId: exp.engine_id,
        roomId: exp.room_id || null,
        experimentId: exp.experiment_id,
        experimentStartedAt: exp.started_at || exp.prepared_at,
        nowMs,
      });
      if (!mAuth.allowed) {
        void this.teardownExperiment(exp.experiment_id, { reason: `startup_invalid:${mAuth.code}`, preempted: true }).catch(() => {});
        tornDown++;
        continue;
      }
      const hasLive = (exp.session_ids || []).some(sid => liveIds.has(sid));
      if (!hasLive && (exp.status === 'running' || exp.status === 'unknown_start')) {
        void this.teardownExperiment(exp.experiment_id, { reason: 'interrupted_by_restart', preempted: true }).catch(() => {});
        tornDown++;
        continue;
      }
      this.activeExperiments.set(exp.experiment_id, exp);
      restored++;
    }
    return { restored, released, torn_down: tornDown };
  }

  async cancelExperimentsForAction(actionId, { reason = 'cancelled_by_user' } = {}) {
    if (!actionId) return { action_id: null, stopped_experiments: [] };
    const targetIds = new Set([
      ...[...this.activeExperiments.values()].filter(e => e.action_id === actionId).map(e => e.experiment_id),
      ...this.listExperiments({ status: ['prepared', 'running', 'preempting', 'unknown_start'] })
        .filter(e => e.action_id === actionId)
        .map(e => e.experiment_id),
    ]);
    const stopped = [];
    for (const expId of targetIds) {
      const res = await this.teardownExperiment(expId, { reason, preempted: true });
      if (res) stopped.push(expId);
    }
    return { action_id: actionId, stopped_experiments: stopped };
  }

  async revokeMandateAndStopExperiments(mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'revoked_by_user', pauseOnly = false } = {}) {
    const updated = pauseOnly
      ? this.cognitionStore.pauseMandate(mandateId, { actor, reason })
      : this.cognitionStore.revokeMandate(mandateId, { actor, reason });
    const teardownReason = pauseOnly ? 'mandate_paused' : 'mandate_revoked';
    try {
      this.cognitionStore.cancelFollowUpActionsFor?.({
        mandate_id: mandateId,
        reason: teardownReason,
      });
    } catch {}
    const stopped = [];
    const targetIds = new Set([
      ...[...this.activeExperiments.values()].filter(e => e.mandate_id === mandateId).map(e => e.experiment_id),
      ...this.listExperiments({ mandateId, status: ['prepared', 'running', 'preempting', 'unknown_start'] }).map(e => e.experiment_id),
    ]);
    for (const expId of targetIds) {
      const res = await this.teardownExperiment(expId, { reason: teardownReason, preempted: true });
      if (res) stopped.push(expId);
    }
    // Also stop any active non-experiment sessions bound to this mandate so pause/revoke takes effect immediately.
    const stoppedSessions = [];
    const activeSessions = this.platform.activeSessionRecords?.() || [];
    for (const sess of activeSessions) {
      if (!sess || sess.mandate_id !== mandateId || sess.experiment_id) continue;
      try {
        const stopCtx = { actor: actor || { kind: 'user', id: 'user' }, call_id: randomUUID() };
        const { record: stopCall } = this.platform.calls.begin('stop_session', stopCtx);
        await this.platform.executions?.stop?.({ target: { kind: 'session', id: sess.id }, scope: 'target' }, stopCtx, stopCall, { suppressReceipt: true });
        stoppedSessions.push(sess.id);
      } catch {}
    }
    return { mandate: updated, stopped_experiments: stopped, ...(stoppedSessions.length ? { stopped_sessions: stoppedSessions } : {}) };
  }
}

function requireExperimentAdmission({ scheduler, mandateId, expectedMandateVersion, engineId, roomId, estimatedCostUsd, isExtraBilling }) {
  const reservedUsage = scheduler.platform.resources?.mandateReservedUsage?.(mandateId) || { reserved_cost_usd: 0 };
  const activeRunCount = scheduler.activeExperimentCountForMandate(mandateId);
  const auth = scheduler.cognitionStore.checkMandateAuthority(mandateId, {
    action: 'local_experiment',
    expectedVersion: expectedMandateVersion,
    engineId,
    roomId,
    estimatedCostUsd,
    reservedCostUsd: reservedUsage.reserved_cost_usd || 0,
    activeRunCount,
    isExtraBilling: Boolean(isExtraBilling || Number(estimatedCostUsd) > 0),
  });
  if (!auth.allowed) {
    reject(auth.code || 'mandate_denied', auth.reason || 'Mandate authority check failed', 403);
  }
  const settings = scheduler._proactiveSettings();
  const budgetCheck = scheduler.platform.resources?.checkAutonomousBudget?.({
    settings,
    estimatedCostUsd,
  });
  if (budgetCheck && !budgetCheck.allowed) {
    reject(budgetCheck.code || 'autonomous_budget_exceeded', budgetCheck.reason || 'Autonomous budget check failed', 409, { budget: budgetCheck });
  }
  const quota = scheduler.checkExternalQuotaAdmission(engineId, { requireKnown: true });
  if (!quota.allowed) {
    reject(quota.code || 'quota_denied', quota.reason || 'External quota check failed', 409, { quota });
  }
  return { auth, quota };
}
