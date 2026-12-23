import { _runReflection } from './reflection-run.mjs';
import { _runDiscovery } from './reflection-discovery.mjs';
import { _runInvestigation } from './reflection-investigation.mjs';
import { extractChosenActions, recordReflectionDecision, persistFollowups, advanceReflectionTarget } from './reflection-actions.mjs';
import { inferPrivateRoomsFromEvidence, applyClaimUpdates, applyOutcomeUpdates } from './reflection-evidence.mjs';
import { randomUUID } from 'node:crypto';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { textMessage } from '../context/projection.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

const GATE_DISAMBIG_PROMPT = [
  '你是 Summon Bot 阶段门禁放行核验器。判断用户在群里的这条原话是否明确表示“同意/放行当前锁定的目标任务阶段，可以继续推进下一阶段”。',
  '判断准则：',
  '- 只有明确肯定或授权继续推进当前目标阶段时输出 "approve"；',
  '- 若输入包含 `other_locked_tasks`（同时存在多个被锁定的阶段门禁），只有能确认用户明确针对当前 `task_title` / `stage_label` 放行时才输出 "approve"，指代不明时输出 "reject"；',
  '- 询问进度、表示先看看、提出修改意见、犹豫、讨论、否定或指代不明时一律输出 "reject"。',
  '严格只输出单个 JSON 对象：{"verdict":"approve"|"reject","reason":"15字内原因"}',
].join('\n');

export class ReflectionRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map(); // jobKey -> { controller, done, roomId, mode, shadow, cooldownKey }
    this.cooldownUntil = new Map(); // cooldownKey -> timestampMs
    this.preemptCounts = new Map(); // cooldownKey -> consecutive preemption count
    this.closed = false;
  }

  activeList() {
    return [...this.active.entries()].map(([id, entry]) => ({
      kind: entry.mode || 'reflection',
      id,
      status: 'running',
      ...(entry.roomId ? { room_id: entry.roomId } : {}),
    }));
  }

  close() {
    this.closed = true;
    for (const entry of this.active.values()) {
      try { entry.controller.abort(); } catch {}
    }
  }

  stopRoom(roomId) {
    if (!roomId) return;
    for (const entry of this.active.values()) {
      if (entry.roomId === roomId) {
        try { entry.controller.abort(); } catch {}
      }
    }
  }

  abortAction(actionId, reason = 'cancelled_by_user') {
    if (!actionId) return 0;
    let aborted = 0;
    for (const [key, entry] of this.active.entries()) {
      if (key === `inv:${actionId}` || entry.actionId === actionId) {
        try {
          entry.controller.abort(new Error(reason));
          aborted++;
        } catch {}
      }
    }
    return aborted;
  }

  abortAutonomous({ reason = 'foreground_preempt' } = {}) {
    let aborted = 0;
    const nowMs = Date.now();
    for (const entry of this.active.values()) {
      // Skip runs already aborted (not yet settled) so bursty foreground calls never multiply backoff counts.
      if (entry.controller.signal.aborted) continue;
      try {
        const key = entry.cooldownKey || entry.problemId;
        if (key) {
          const nextCount = (this.preemptCounts.get(key) || 0) + 1;
          this.preemptCounts.set(key, nextCount);
          const backoffMs = Math.min(20, 5 * (2 ** Math.min(2, nextCount - 1))) * 60_000;
          this.cooldownUntil.set(key, Math.max(this.cooldownUntil.get(key) || 0, nowMs + backoffMs));
        }
        entry.controller.abort(new Error(reason));
        aborted++;
      } catch {}
    }
    return aborted;
  }

  resolveReflectionModel(bot = null, { preferHighCapability = false } = {}) {
    const models = this.platform.models;
    if (!models) return null;
    if (bot) {
      const resolved = models.resolveForBot?.(bot, 'reflection');
      if (resolved?.connection_id && resolved?.id) return resolved;
    }
    try {
      const catalog = models.catalog?.();
      const order = preferHighCapability
        ? [catalog?.roleRouting?.reflection, catalog?.roleRouting?.conversation, catalog?.roleRouting?.task_observer]
        : [catalog?.roleRouting?.reflection, catalog?.roleRouting?.conversation, catalog?.roleRouting?.task_observer];
      for (const slot of order) {
        const slotModel = slot?.model || slot?.id || null;
        if (slot?.connection_id && slotModel) {
          return {
            connection_id: slot.connection_id,
            id: slotModel,
            ...(slot.thinking_level !== undefined ? { thinking_level: slot.thinking_level } : {}),
          };
        }
      }
      const activeConn = catalog?.connections?.find(c => c.id === catalog.activeId && models.isConfigured?.(c));
      if (activeConn) {
        return { connection_id: activeConn.id, id: activeConn.model, thinking_level: activeConn.thinkingLevel || 'medium' };
      }
    } catch {}
    return null;
  }

  enqueue({
    problemId,
    kind = 'open_question',
    roomId = null,
    record = null,
    structuralFacts = null,
    botId = null,
    shadow = false,
    actionId = null,
    parentDecisionId = null,
  } = {}) {
    if (!problemId || this.closed || this.runtime.closed || this.runtime.draining || this.platform.draining) {
      return { queued: false, reason: 'runtime_unavailable' };
    }
    if (this.active.has(problemId)) {
      return { queued: false, reason: 'already_running' };
    }
    const isShadow = Boolean(shadow);
    const evidenceVersion = record?.evidence_version || 1;
    if (isShadow && this.platform.cognitionStore?.hasCompletedShadow?.(problemId, evidenceVersion)) {
      return { queued: false, reason: 'shadow_already_completed' };
    }
    const cooldownKey = isShadow ? `shadow:${problemId}:${evidenceVersion}` : problemId;
    if ((this.cooldownUntil.get(cooldownKey) || 0) > Date.now()) {
      return { queued: false, reason: 'cooldown_active' };
    }
    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    const budgetCheck = this.platform.resources?.checkAutonomousBudget?.({
      settings,
      reserveTokens: 6000,
    });
    if (budgetCheck && !budgetCheck.allowed) {
      return { queued: false, reason: budgetCheck.code || 'budget_exhausted' };
    }

    const controller = new AbortController();
    const entry = { problemId, cooldownKey, roomId, actionId: actionId || null, controller, done: null, shadow: isShadow, mode: 'reflection' };
    entry.done = _runReflection(this, {
      problemId,
      kind,
      roomId,
      record,
      structuralFacts,
      botId,
      controller,
      shadow: isShadow,
      cooldownKey,
      evidenceVersion,
      actionId,
      parentDecisionId,
    })
      .then(res => {
        if (!controller.signal.aborted && res) this.preemptCounts.delete(cooldownKey);
        return res;
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        this.runtime.emit('reflection.error', {
          problem_id: problemId,
          message: error?.message || 'reflection_failed',
        });
      })
      .finally(() => {
        this.active.delete(problemId);
      });
    this.active.set(problemId, entry);
    return { queued: true };
  }

  enqueueDiscovery({
    batchId,
    roomId = null,
    sinceIso = null,
    afterId = null,
    caseCursorAt = null,
    caseCursorId = null,
    triggerReason = 'idle_discovery',
    botId = null,
    shadow = false,
  } = {}) {
    const key = batchId || `discovery:${roomId || 'global'}:${Date.now().toString(36)}`;
    if (this.closed || this.runtime.closed || this.runtime.draining || this.platform.draining) {
      return { queued: false, reason: 'runtime_unavailable' };
    }
    if (this.active.has(key) || [...this.active.values()].some(e => e.mode === 'discovery' && e.roomId === roomId)) {
      return { queued: false, reason: 'discovery_already_running' };
    }
    const isShadow = Boolean(shadow);
    const cooldownKey = isShadow ? `shadow_discovery:${roomId || 'global'}` : `discovery:${roomId || 'global'}`;
    if ((this.cooldownUntil.get(cooldownKey) || 0) > Date.now()) {
      return { queued: false, reason: 'cooldown_active' };
    }
    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    const budgetCheck = this.platform.resources?.checkAutonomousBudget?.({
      settings,
      reserveTokens: 8000,
    });
    if (budgetCheck && !budgetCheck.allowed) {
      return { queued: false, reason: budgetCheck.code || 'budget_exhausted' };
    }

    const controller = new AbortController();
    const entry = { problemId: key, cooldownKey, roomId, controller, done: null, shadow: isShadow, mode: 'discovery' };
    entry.done = _runDiscovery(this, {
      batchId: key,
      roomId,
      sinceIso,
      afterId,
      caseCursorAt,
      caseCursorId,
      triggerReason,
      botId,
      controller,
      shadow: isShadow,
      cooldownKey,
    })
      .then(res => {
        if (!controller.signal.aborted && res) this.preemptCounts.delete(cooldownKey);
        return res;
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        this.runtime.emit('discovery.error', {
          batch_id: key,
          message: error?.message || 'discovery_failed',
        });
      })
      .finally(() => {
        this.active.delete(key);
      });
    this.active.set(key, entry);
    return { queued: true, batch_id: key };
  }

  enqueueInvestigation(action, { botId = null } = {}) {
    if (!action?.id || this.closed || this.runtime.closed || this.runtime.draining || this.platform.draining) {
      return { queued: false, reason: 'runtime_unavailable' };
    }
    const key = `inv:${action.id}`;
    if (this.active.has(key)) return { queued: false, reason: 'already_running' };
    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    const budgetCheck = this.platform.resources?.checkAutonomousBudget?.({
      settings,
      reserveTokens: 8000,
    });
    if (budgetCheck && !budgetCheck.allowed) {
      return { queued: false, reason: budgetCheck.code || 'budget_exhausted' };
    }

    const controller = new AbortController();
    const entry = { problemId: key, roomId: action.room_id || null, actionId: action.id, controller, done: null, shadow: false, mode: 'investigation' };
    entry.done = _runInvestigation(this, { action, botId: botId || action.owner_bot_id || null, controller })
      .catch(error => {
        this.runtime.emit('investigation.error', {
          action_id: action.id,
          message: error?.message || 'investigation_failed',
        });
      })
      .finally(() => {
        this.active.delete(key);
      });
    this.active.set(key, entry);
    return { queued: true };
  }

  _buildCapabilitiesAndBudget(problemId = null, shadow = false) {
    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    const budget = this.platform.resources?.autonomousBudgetSnapshot?.({ settings }) || null;
    const problemUsage = problemId
      ? this.platform.resources?.problemUsage?.(problemId, Date.now(), {
          excludePurposes: shadow ? ['reflection', 'discovery'] : ['reflection_shadow', 'discovery_shadow'],
        })
      : null;
    const capabilityMap = this.platform.capabilityProfile?.compactCapabilityMap?.(this.platform) || null;
    const engines = (this.platform.engines?.list?.({ fresh: false }) || []).map(e => ({
      id: e.id,
      name: e.name,
      available: Boolean(e.available),
    }));
    const foregroundBusy = (this.platform.runtime?.activeRuns?.() || []).length > 0;
    return {
      budget_snapshot: budget,
      ...(problemUsage ? { problem_usage_so_far: problemUsage } : {}),
      engines,
      ...(capabilityMap ? { capabilities_summary: capabilityMap } : {}),
      foreground_busy: foregroundBusy,
    };
  }

  // Commit the decision and all durable follow-ups before advancing the evidence cursor.
  _persistDecisionAndActions({
    parsed,
    decisionType,
    actor,
    roomId,
    targetKind,
    targetId,
    record,
    evidenceVersion,
    parentDecisionId = null,
    batchId = null,
    runId,
    totalTokens,
    executedToolCallIds = null,
    startStopEpochs = null,
    nowMs,
  }) {
    const nowIso = new Date(nowMs).toISOString();
    const chosenActions = extractChosenActions(parsed);
    const primaryKind = chosenActions[0]?.kind || (parsed.abandon ? 'abandon' : 'silent');
    const allAllowed = [
      ...new Set([
        ...chosenActions.map(a => a.kind),
        ...(Array.isArray(parsed.alternatives) ? parsed.alternatives.map(a => a?.kind).filter(Boolean) : []),
        ...(Array.isArray(parsed.next_options) ? parsed.next_options.map(a => a?.kind).filter(Boolean) : []),
      ]),
    ];
    const stopReason = parsed.abandon
      ? (parsed.abandon_reason || 'abandoned_low_value')
      : (chosenActions.some(a => a.kind === 'investigate')
        ? 'dispatched_investigation'
        : chosenActions.some(a => a.kind === 'handoff_main' || a.kind === 'autonomous_experiment')
          ? 'handed_off_to_main'
          : (parsed.remaining_unknowns?.length ? 'missing_evidence' : 'sufficient_for_decision'));

    const createdActionIds = [];
    const targetRoomForStop = roomId || chosenActions.find(a => a.target_room_id)?.target_room_id || null;
    const liveStopEpoch = targetRoomForStop ? (this.platform.deliveries?.roomStopEpoch?.(targetRoomForStop) ?? 0) : 0;
    const privateEvidenceRooms = inferPrivateRoomsFromEvidence(this.platform, parsed.evidence_refs || []);

    const decisionId = `dec_${randomUUID().slice(0, 12)}`;
    const requiredAuthority = chosenActions.some(a => a.kind === 'autonomous_experiment')
      ? 'active_mandate'
      : (chosenActions.some(a => a.kind === 'handoff_main') ? 'room_main_check' : 'read_only');

    let decisionRec = null;
    const persistAll = () => {
      // 1. Persist claim updates & outcome calibrations
      applyClaimUpdates(this.platform, parsed.claim_updates, { parsed, roomId, runId, nowIso });
      applyOutcomeUpdates(this.platform, parsed.outcome_updates, nowIso, executedToolCallIds);

      decisionRec = recordReflectionDecision({ platform: this.platform, parsed, decisionType, actor, roomId, targetKind, targetId, record, evidenceVersion,
        parentDecisionId, batchId, totalTokens, chosenActions, primaryKind, allAllowed, stopReason, decisionId,
        requiredAuthority });

      const { hasInvestigate, hasWait, hasResolve, hasAbandon, waitPayload } = persistFollowups({ platform: this.platform, parsed, decisionType, actor, roomId, targetKind, targetId, record, evidenceVersion,
        parentDecisionId, batchId, nowMs, nowIso, chosenActions, createdActionIds, liveStopEpoch, startStopEpochs,
        privateEvidenceRooms, decisionId, decisionRec });

      advanceReflectionTarget({ platform: this.platform, parsed, actor, roomId, targetKind, targetId, record, evidenceVersion, nowMs, nowIso,
        privateEvidenceRooms, decisionId, hasInvestigate, hasWait, hasResolve, hasAbandon, waitPayload });
    };

    if (this.platform.store?.transaction) {
      this.platform.store.transaction(persistAll);
    } else {
      persistAll();
    }

    // 5. Kick scheduler immediately to dispatch newly persisted follow-up actions
    if (createdActionIds.length) {
      setImmediate(() => {
        try { this.platform.attentionScheduler?.dispatchPendingActions?.(); } catch {}
      });
    }

    return { decisionRec, chosenActions, createdActionIds };
  }

  /**
   * Lightweight single-shot semantic disambiguation for ambiguous natural-language stage-gate approvals.
   * Always called strictly OUTSIDE any SQLite transaction (Section 4.3 / R04).
   */
  async disambiguateGateRelease({ roomId, task, message, lockedTasks = null } = {}) {
    if (!task || !message || this.closed || this.runtime.closed) return 'unavailable';
    const selection = this.platform.models?.resolveTaskObserver?.()
      || this.resolveReflectionModel(null);
    if (!selection) return 'unavailable';

    const modelSelection = bindModel(this.runtime.model, { ...selection, thinking_level: 'off' }, 'fast_read');
    const model = boundModel(this.runtime.model, modelSelection);
    const otherLocked = Array.isArray(lockedTasks)
      ? lockedTasks.filter(t => t && t.id !== task.id)
      : [];
    const payload = {
      room_id: roomId || null,
      task_id: task.id || null,
      task_title: task.title,
      stage_label: task.gate?.label || task.gate?.reason || '',
      locked_at: task.gate?.locked_at || null,
      ...(otherLocked.length ? { other_locked_tasks: otherLocked } : {}),
      message_id: message.id || null,
      user_message_text: String(message.content || ''),
      user_message_at: message.createdAt || null,
    };

    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        messages: [
          { role: 'system', timestamp: 0, content: GATE_DISAMBIG_PROMPT },
          textMessage(payload),
        ],
        roomId,
        actor: { kind: 'platform', id: 'platform' },
        allowReadOnlyEngine: true,
        streamOptions: {
          reasoning: lowestThinkingLevel(model),
          usageContext: {
            purpose: 'fast_read',
            roomId,
            runId: randomUUID(),
            chargeAccount: 'host',
          },
        },
      });
      if (auxRes.aborted || auxRes.message?.stopReason !== 'stop') return 'unavailable';
      const obj = extractJsonObject(auxRes.text || '');
      if (obj?.verdict === 'approve') return 'approve';
      if (obj?.verdict === 'reject') return 'reject';
      return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
}
