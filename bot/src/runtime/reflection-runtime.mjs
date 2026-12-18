import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { auxiliaryOutputBudget, bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

const REFLECTION_TIMEOUT_MS = 45_000;
const GATE_DISAMBIG_TIMEOUT_MS = 30_000;

const REFLECTION_SYSTEM_PROMPT = [
  '你是 Summon Bot 的单次独立认知反思会话（ReflectionRuntime）。',
  '你只读当前获准范围内的历史工作案例、正反证据与未解问题。你没有发言、放行、修改正式项目或直接派发重型工作的权限。',
  '你的输出必须基于独立证据，区分确定事实、可证伪假设与剩余未知；若没有增量价值或缺乏决定性证据，明确停下并写出重启条件。',
  '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","applicable_scope":"room|global","worth_notifying":false,"evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"next_options":[{"kind":"wait|investigate|propose_idea|update_claim","summary":"","confidence":0.5}],"restart_conditions":[""],"abandon":false,"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample","subject":"","proposition":"","capability_tags":[]}]}',
].join('\n');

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
    this.active = new Map(); // problemId -> { controller, done, roomId }
    this.cooldownUntil = new Map(); // problemId -> timestampMs (for model unavailable backoff & shadow dedupe)
    this.closed = false;
  }

  activeList() {
    return [...this.active.entries()].map(([id, entry]) => ({
      kind: 'reflection',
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

  resolveReflectionModel(bot = null) {
    const models = this.platform.models;
    if (!models) return null;
    if (bot) {
      const resolved = models.resolveForBot?.(bot, 'reflection');
      if (resolved?.connection_id && resolved?.id) return resolved;
    }
    try {
      const catalog = models.catalog?.();
      const slot = catalog?.roleRouting?.reflection || catalog?.roleRouting?.conversation || catalog?.roleRouting?.task_observer;
      const slotModel = slot?.model || slot?.id || null;
      if (slot?.connection_id && slotModel) {
        return {
          connection_id: slot.connection_id,
          id: slotModel,
          ...(slot.thinking_level !== undefined ? { thinking_level: slot.thinking_level } : {}),
        };
      }
      const activeConn = catalog?.connections?.find(c => c.id === catalog.activeId && models.isConfigured?.(c));
      if (activeConn) {
        return { connection_id: activeConn.id, id: activeConn.model, thinking_level: activeConn.thinkingLevel || 'medium' };
      }
    } catch {}
    return null;
  }

  enqueue({ problemId, kind = 'open_question', roomId = null, record = null, structuralScore = 0, botId = null, shadow = false } = {}) {
    if (!problemId || this.closed || this.runtime.closed || this.runtime.draining || this.platform.draining) return false;
    if (this.active.has(problemId)) return false;
    const isShadow = Boolean(shadow);
    const evidenceVersion = record?.evidence_version || 1;
    // Persistent shadow completion check: same (problemId, evidence_version) never re-runs after 30m or restart!
    if (isShadow && this.platform.cognitionStore?.hasCompletedShadow?.(problemId, evidenceVersion)) {
      return false;
    }
    const cooldownKey = isShadow ? `shadow:${problemId}:${evidenceVersion}` : problemId;
    if ((this.cooldownUntil.get(cooldownKey) || 0) > Date.now()) return false;
    // Separate per-problem budgets for shadow vs formal reflection, unified daily autonomous cap across ALL callers (Scheduler + PulseGlance)!
    const budget = this.platform.attentionScheduler?.checkProblemBudget?.(problemId, { shadow: isShadow });
    if (budget && !budget.allowed) return false;
    const daily = this.platform.attentionScheduler?.consumeDailyAutonomousBudget?.();
    if (daily && !daily.allowed) return false;

    const controller = new AbortController();
    const entry = { problemId, roomId, controller, done: null, shadow: isShadow };
    entry.done = this._runReflection({ problemId, kind, roomId, record, structuralScore, botId, controller, shadow: isShadow, cooldownKey, evidenceVersion })
      .catch(error => {
        this.runtime.emit('reflection.error', {
          problem_id: problemId,
          message: error?.message || 'reflection_failed',
        });
      })
      .finally(() => {
        this.active.delete(problemId);
      });
    this.active.set(problemId, entry);
    return true;
  }

  async _runReflection({ problemId, kind, roomId, record, structuralScore, botId, controller, shadow = false, cooldownKey = problemId, evidenceVersion = 1 }) {
    const bot = botId ? this.platform.store.get('platform-bots', botId) : null;
    const selection = this.resolveReflectionModel(bot);
    if (!selection) {
      // Model unavailable: apply backoff so scheduler doesn't spam wait decisions every tick
      this.cooldownUntil.set(cooldownKey, Date.now() + 10 * 60_000);
      this.platform.cognitionStore?.recordDecision?.({
        decision_type: shadow ? 'l4_shadow' : 'cognition',
        shadow: Boolean(shadow),
        actor: { kind: 'platform', id: 'reflection_runtime' },
        room_id: roomId,
        question_id: kind === 'open_question' ? problemId : null,
        tension_id: kind === 'cognitive_tension' ? problemId : null,
        evidence_version: evidenceVersion,
        allowed_options: ['reflect', 'wait'],
        chosen_option: 'wait',
        stop_reason: 'reflection_model_unavailable',
        rationale: '反思模型当前不可用，保留既有事实与未完成状态，退避 10 分钟后重试。',
      });
      return null;
    }

    const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'reflection_runtime' };
    const queryText = record?.decision_impact || record?.summary || record?.subject || problemId;
    const resolvedContext = this.platform.cognitionResolver?.resolveForQuery?.({
      actor: bot ? { kind: 'bot', id: bot.id } : { kind: 'user', id: 'user' },
      roomId,
      query: queryText,
      capabilityTags: record?.capability_tags || record?.meta?.capability_tags || [],
      allowCrossRoom: !roomId || record?.visibility === 'shared_signal',
    }) || { instructions: [], claims: [], counterexamples: [], related_cases: [] };

    const inputPacket = {
      type: 'reflection_input',
      problem_id: problemId,
      kind,
      decision_to_change: record?.decision_impact || record?.summary || '',
      trigger_evidence: kind === 'cognitive_tension' ? (record?.evidence_refs || []) : (record?.related_case_ids || []),
      structural_score: structuralScore,
      existing_claims: resolvedContext.claims,
      counterexamples: resolvedContext.counterexamples,
      related_cases: resolvedContext.related_cases,
      active_instructions: resolvedContext.instructions.map(i => ({ scope: i.scope, subject: i.subject, proposition: i.proposition })),
      stop_conditions: [
        '证据足以做决定即停',
        '继续无收益或缺少关键外部证据即停并写明重启条件',
        '严禁越权发言、放行或派发重型写执行',
      ],
    };

    const runId = randomUUID();
    const convId = keyOf('reflection', problemId);
    const lease = this.platform.resources.acquire('models', {
      submitted_by: actor,
      execution_actor: actor,
      origin_bot: bot?.id || null,
      space: roomId ? { kind: 'room', id: roomId } : { kind: 'platform', id: 'reflection' },
    }, {
      id: runId,
      reserve_tokens: 6000,
      problem_id: problemId,
      purpose: shadow ? 'reflection_shadow' : 'reflection',
      priority: 'autonomous',
    });

    const modelSelection = bindModel(this.runtime.model, selection, 'reflection');
    const model = boundModel(this.runtime.model, modelSelection);
    let parsed = null;
    let totalTokens = null;
    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        messages: [
          { role: 'system', timestamp: 0, content: REFLECTION_SYSTEM_PROMPT },
          textMessage(inputPacket),
        ],
        roomId,
        actor,
        allowReadOnlyEngine: true,
        streamOptions: {
          signal: controller.signal,
          maxTokens: auxiliaryOutputBudget(model, { targetOutputTokens: 1200, reasoningHeadroom: 3072, cap: 4096 }),
          timeoutMs: REFLECTION_TIMEOUT_MS,
          usageContext: {
            purpose: 'reflection',
            botId: bot?.id || 'platform-reflection',
            roomId,
            sessionId: convId,
            runId,
            chargeAccount: 'host',
            hostUsageId: lease.id,
            submittedBy: actor,
          },
        },
      });
      const answer = auxRes.message;
      totalTokens = Number.isSafeInteger(auxRes.totalTokens)
        ? auxRes.totalTokens
        : (Number.isSafeInteger(answer?.usage?.totalTokens) ? answer.usage.totalTokens : null);
      parsed = extractJsonObject(auxRes.text || '');
      lease.finish({ outcome: parsed ? 'complete' : 'unparseable', tokens: totalTokens });
    } catch (error) {
      lease.finish({ outcome: controller.signal.aborted ? 'aborted' : 'failed', tokens: totalTokens });
      throw error;
    }

    if (!parsed) return null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const chosen = Array.isArray(parsed.next_options) && parsed.next_options[0]?.kind
      ? parsed.next_options[0].kind
      : (parsed.abandon ? 'abandon' : 'wait');

    // Shadow evaluation mode: run the REAL reflection model & persist its completed shadow decision for this evidence_version,
    // while strictly isolating all write/idea/formal-processed side effects (Section 8.2 / Step 4)!
    if (shadow) {
      this.platform.cognitionStore?.recordDecision?.({
        decision_type: 'l4_shadow',
        shadow: true,
        actor,
        room_id: roomId,
        question_id: kind === 'open_question' ? problemId : null,
        tension_id: kind === 'cognitive_tension' ? problemId : null,
        evidence_version: evidenceVersion,
        allowed_options: Array.isArray(parsed.next_options) ? parsed.next_options.map(o => o.kind).filter(Boolean) : ['wait'],
        chosen_option: chosen,
        stop_reason: parsed.abandon ? 'shadow_abandoned_low_value' : (parsed.remaining_unknowns?.length ? 'shadow_missing_evidence' : 'shadow_evaluated'),
        rationale: parsed.conclusion || '',
        evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
        actual_cost: { measured_tokens: totalTokens },
        prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
      });
      return parsed;
    }

    // Persist derived claims strictly as derived (source_kind: 'reflection', NEVER counting as independent evidence!)
    if (Array.isArray(parsed.claim_updates)) {
      for (const cu of parsed.claim_updates) {
        if (!cu?.subject || !cu?.proposition) continue;
        const cType = cu.claim_type === 'counterexample' ? 'counterexample' : 'hypothesis';
        try {
          this.platform.cognitionStore.upsertClaim({
            claim_type: cType,
            subject: cu.subject,
            proposition: cu.proposition,
            scope: (parsed.applicable_scope === 'global' && !roomId) ? { kind: 'global', id: null } : (roomId ? { kind: 'room', id: roomId } : { kind: 'global', id: null }),
            source_room_id: roomId,
            visibility: roomId ? 'domain_private' : 'shared_signal',
            capability_tags: Array.isArray(cu.capability_tags) ? cu.capability_tags : [],
            positive_evidence: [{ source_kind: 'reflection', source_id: `ref:${runId}`, derived: true, observed_at: nowIso }],
            confidence: 0.45,
          });
        } catch {}
      }
    }

    // Record traceable cognitive decision with pre-decision falsifiable prediction
    const decisionRec = this.platform.cognitionStore?.recordDecision?.({
      decision_type: 'cognition',
      actor,
      room_id: roomId,
      question_id: kind === 'open_question' ? problemId : null,
      tension_id: kind === 'cognitive_tension' ? problemId : null,
      evidence_version: evidenceVersion,
      allowed_options: Array.isArray(parsed.next_options) ? parsed.next_options.map(o => o.kind).filter(Boolean) : ['wait'],
      chosen_option: chosen,
      stop_reason: parsed.abandon ? 'abandoned_low_value' : (parsed.remaining_unknowns?.length ? 'missing_evidence' : 'sufficient_for_decision'),
      rationale: parsed.conclusion || '',
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
      actual_cost: { measured_tokens: totalTokens },
      prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
    });

    // Mark processed so identical evidence version never re-triggers reflection!
    const restartConds = Array.isArray(parsed.restart_conditions) ? parsed.restart_conditions.map(String) : [];
    if (kind === 'open_question' && record) {
      this.platform.cognitionStore.upsertOpenQuestion({
        id: record.id,
        decision_impact: record.decision_impact,
        evidence_version_processed: record.evidence_version || 1,
        restart_conditions: restartConds,
        status: parsed.abandon ? 'abandoned' : (restartConds.length ? 'waiting' : 'resolved'),
        last_checked_at: nowIso,
      });
    } else if (kind === 'cognitive_tension' && record) {
      if (parsed.abandon) {
        try { this.platform.field.resolveTension(record.id, record.revision, actor, parsed.conclusion || '反思判断无增量收益，结案'); } catch {}
      } else {
        this.platform.field.markConsidered(record.id, {
          processedEvidenceVersion: record.evidence_version || 1,
          waitReason: restartConds[0] || null,
          reactivationConditions: restartConds,
          nowMs,
        });
      }
    }

    // If reflection proposes a user-facing idea, record silently into platform-ideas bound to exact decision_id!
    if (parsed.worth_notifying === true && parsed.conclusion && this.platform.field) {
      const proposeOpt = Array.isArray(parsed.next_options) ? parsed.next_options.find(o => o.kind === 'propose_idea') : null;
      if (proposeOpt) {
        try {
          this.platform.field.recordIdea({
            domain: 'team.reflect',
            room_id: roomId,
            visibility: roomId ? 'domain_private' : 'shared_signal',
            subject: `reflect:${problemId}`,
            title: String(proposeOpt.summary || parsed.conclusion),
            summary: parsed.conclusion,
            suggested_action: proposeOpt.summary || null,
            blocked_by: restartConds,
            decision_id: decisionRec?.id || null,
            tension_id: kind === 'cognitive_tension' ? problemId : null,
            evidence_refs: Array.isArray(parsed.evidence_refs)
              ? parsed.evidence_refs.map(e => ({ kind: e.source_kind || 'tool_result', id: e.source_id || problemId }))
              : [],
          }, actor);
        } catch {}
      }
    }

    return parsed;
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
          maxTokens: auxiliaryOutputBudget(model, { targetOutputTokens: 120, reasoningHeadroom: 512, cap: 1024 }),
          timeoutMs: GATE_DISAMBIG_TIMEOUT_MS,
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
