import { bindModel, boundModel } from '../agent/model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { textMessage } from '../context/projection.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';
import { extractChosenActions } from './reflection-actions.mjs';
import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';

const REFLECTION_SYSTEM_PROMPT = [
  '你是 Summon Bot 的独立认知反思会话（ReflectionRuntime）。',
  '你可按需查阅当前获准范围内的历史工作案例、正反证据、原件与未解问题。你没有公开发言、放行门禁、直接修改正式项目或自授权限的权力。',
  '请将独立客观证据、工具推断与模型派生结论严格分开；分别按需思考三个问题：(1) 再查一步能改变什么判断；(2) 现在做能带来什么增量收益及是否在有效委托内；(3) 用户此刻是否需要知道。',
  '没有增量价值、已有更好方案或缺乏决定性证据时，直接选择 silent / wait / abandon 并写明依据与重启条件，绝不为了证明存在感而制造工作。',
  '你必须在 `chosen_actions` 中显式列出本轮选定的具体动作（备选 `alternatives` 的顺序绝不代表决定）：',
  '- `investigate`：需要进一步查证某个具体问题（填 `question_to_verify`、`summary`，可选 `suggested_engine`）；平台会将其落盘并真正调度执行，结果带原决策 ID 回到你这里；',
  '- `wait`：主动等待未来时间点或外部条件（填 `wait_reason`、`reactivation_conditions`、可选 `reactivation_sources` 与 `next_check_at` ISO 时间）；',
  '- `update_claim`：记录或修订可证伪假设、反例或事实（同时填 `claim_updates`）；',
  '- `propose_idea`：确有高价值且需用户拍板的方向时提出建议卡（填 `title`、`summary`、`suggested_action`、`expected_gain`）；',
  '- `handoff_main`：发现值得推进的具体目标并交由所属群主对话承接（填 `summary`、`objective`、`expected_gain`、`delivery_scope`、可选 `target_room_id`、`mandate_id`、`suggested_engine`）；',
  '- `autonomous_experiment`：仅当 `active_mandates` 中存在已确认生效且范围/资源均覆盖本次动作的常驻委托时，才可选此项提交主对话按委托启动隔离实验（必须填匹配的 `mandate_id`、`title`、`objective`、`expected_improvement`、`baseline_summary`、`evaluation_plan`、可选 `engine_id`）；',
  '- `resolve` / `abandon` / `silent`：仅当目标确实已解决或确定无价值时选 `resolve`/`abandon`；仅本轮无需打扰但事项仍待跟踪时选 `silent`。',
  '若观察到已有历史决策的后续独立证据（非模型自述），可在 `outcome_updates` 中追加校准记录（`decision_id`、`verdict`: hit|miss|partial|unknown、`aspect`: direction|quality|timing|scope|general、`source_kind`、`source_id`、`summary`）。',
  '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","applicable_scope":"room|global","worth_notifying":false,"expected_gain":"","abandon":false,"abandon_reason":"","evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"chosen_actions":[{"kind":"investigate|wait|update_claim|propose_idea|handoff_main|autonomous_experiment|resolve|abandon|silent","summary":"","question_to_verify":"","objective":"","title":"","suggested_action":"","expected_gain":"","delivery_scope":"","target_room_id":null,"mandate_id":null,"engine_id":null,"baseline_summary":"","expected_improvement":"","evaluation_plan":"","wait_reason":"","next_check_at":null,"reactivation_conditions":[],"reactivation_sources":[]}],"alternatives":[{"kind":"","summary":"","why_not":""}],"restart_conditions":[""],"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample|fact","subject":"","proposition":"","capability_tags":[],"evidence_refs":[]}],"outcome_updates":[{"decision_id":"","verdict":"hit|miss|partial|unknown","aspect":"direction|quality|timing|scope|general","source_kind":"tool_result","source_id":"","summary":""}]}',
].join('\n');

function buildReflectionPacket({ reflection, problemId, kind, roomId, record, structuralFacts, shadow, evidenceVersion, bot }) {
  const queryText = record?.decision_impact || record?.summary || record?.subject || problemId;
  const resolvedContext = reflection.platform.cognitionResolver?.resolveForQuery?.({
    actor: bot ? { kind: 'bot', id: bot.id } : { kind: 'user', id: 'user' },
    roomId,
    query: queryText,
    capabilityTags: record?.capability_tags || record?.meta?.capability_tags || [],
    allowCrossRoom: !roomId || record?.visibility === 'shared_signal',
  }) || { instructions: [], claims: [], counterexamples: [], related_cases: [] };

  const activeMandates = (reflection.platform.cognitionStore?.listMandates?.({ status: 'active', room_id: roomId || null }) || []).map(m => ({
    id: m.id,
    version: m.version,
    title: m.title,
    summary: m.summary,
    scope: m.scope,
    allowed_actions: m.allowed_actions,
    forbidden_actions: m.forbidden_actions,
    resources: m.resources,
    duration_limit_minutes: m.duration_limit_minutes,
  }));
  const envBudget = reflection._buildCapabilitiesAndBudget(problemId, shadow);

  const rawEvidenceRefs = Array.isArray(record?.evidence_refs) && record.evidence_refs.length
    ? record.evidence_refs
    : null;
  const rawRelatedCases = Array.isArray(record?.related_case_ids) && record.related_case_ids.length
    ? record.related_case_ids
    : null;
  const inputPacket = {
    type: 'reflection_input',
    mode: shadow ? 'l4_shadow' : 'reflection',
    problem_id: problemId,
    kind,
    evidence_version: evidenceVersion,
    decision_to_change: record?.decision_impact || record?.summary || '',
    ...(record?.unresolved_reason ? { unresolved_reason: record.unresolved_reason } : {}),
    ...(record?.target_session_id ? { target_session_id: record.target_session_id } : {}),
    trigger_evidence: kind === 'cognitive_tension'
      ? (rawEvidenceRefs || [])
      : (rawEvidenceRefs || rawRelatedCases || []),
    ...(rawRelatedCases ? { related_case_ids: rawRelatedCases } : {}),
    ...(Array.isArray(record?.pending_reactivation_signals) && record.pending_reactivation_signals.length
      ? { reactivation_signals: record.pending_reactivation_signals }
      : {}),
    ...(record?.wait_reason ? { prior_wait_reason: record.wait_reason } : {}),
    ...(Array.isArray(record?.reactivation_conditions || record?.restart_conditions) && (record.reactivation_conditions || record.restart_conditions).length
      ? { prior_reactivation_conditions: record.reactivation_conditions || record.restart_conditions }
      : {}),
    ...(structuralFacts ? { structural_facts: structuralFacts } : {}),
    existing_claims: resolvedContext.claims,
    counterexamples: resolvedContext.counterexamples,
    related_cases: resolvedContext.related_cases,
    active_instructions: resolvedContext.instructions.map(i => ({ scope: i.scope, subject: i.subject, proposition: i.proposition })),
    active_mandates: activeMandates,
    ...envBudget,
    stop_conditions: [
      '证据足以做决定即停',
      '继续无收益或缺少关键外部证据即停并写明等待/重启条件',
      '严禁越权发言、放行或自授执行权限',
    ],
  };
  return { envBudget, inputPacket };
}

async function requestReflection({ reflection, roomId, controller, shadow, actionId, bot, selection, actor, envBudget, inputPacket, runId,
  convId, lease }) {
  const modelSelection = bindModel(reflection.runtime.model, selection, 'reflection');
  const model = boundModel(reflection.runtime.model, modelSelection);
  let parsed = null;
  let totalTokens = null;
  let executedToolCallIds = new Set();
  try {
    const auxRes = await runAuxModelWithTools({
      runtime: reflection.runtime,
      model,
      messages: [
        { role: 'system', timestamp: 0, content: REFLECTION_SYSTEM_PROMPT },
        textMessage(inputPacket),
      ],
      roomId,
      actor,
      allowReadOnlyEngine: !shadow,
      shadowMode: Boolean(shadow),
      budgetHint: envBudget.budget_snapshot
        ? `今日自主调用 ${envBudget.budget_snapshot.autonomous_calls_today} 次，实测 ${envBudget.budget_snapshot.measured_tokens_today} tokens`
        : null,
      streamOptions: {
        signal: controller.signal,
        usageContext: {
          purpose: shadow ? 'reflection_shadow' : 'reflection',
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
    executedToolCallIds = new Set(auxRes.executedToolCallIds || []);
    totalTokens = Number.isSafeInteger(auxRes.totalTokens)
      ? auxRes.totalTokens
      : (Number.isSafeInteger(answer?.usage?.totalTokens) ? answer.usage.totalTokens : null);
    parsed = controller.signal.aborted ? null : extractJsonObject(auxRes.text || '');
    lease.finish({ outcome: controller.signal.aborted ? 'aborted' : (parsed ? 'complete' : 'unparseable'), tokens: totalTokens });
  } catch (error) {
    lease.finish({ outcome: controller.signal.aborted ? 'aborted' : 'failed', tokens: totalTokens });
    if (actionId) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'failed_retryable',
        retry_reason: controller.signal.aborted ? 'aborted' : 'reflection_error',
        last_error: error?.message || 'reflection_error',
        next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
    }
    throw error;
  }
  return { parsed, totalTokens, executedToolCallIds };
}

function commitReflection({ reflection, problemId, kind, roomId, record, controller, shadow, evidenceVersion, actionId, parentDecisionId,
  actor, runId, parsed, totalTokens, executedToolCallIds, startStopEpoch = 0 }) {
  // Re-check live abort, cancellation, target terminal status, room stop_epoch, and shadow toggle AFTER async model work finishes!
  if (controller.signal.aborted) return null;
  if (actionId) {
    const liveAct = reflection.platform.cognitionStore?.getFollowUpAction?.(actionId);
    if (liveAct && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(liveAct.status)) {
      return null;
    }
  }
  const effectiveShadow = Boolean(shadow || reflection.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true);

  let staleReason = null;
  if (kind === 'open_question') {
    const liveQ = reflection.platform.store.get('open-questions', problemId);
    if (liveQ && ['resolved', 'abandoned'].includes(liveQ.status)) {
      staleReason = `stale_target_already_${liveQ.status}`;
    } else if (liveQ && (liveQ.evidence_version || 1) > evidenceVersion) {
      staleReason = 'stale_evidence_version';
    }
  } else if (kind === 'cognitive_tension') {
    const liveT = reflection.platform.field?.getTension?.(problemId);
    if (liveT && ['resolved', 'dismissed', 'expired'].includes(liveT.status)) {
      staleReason = `stale_target_already_${liveT.status}`;
    } else if (liveT && (liveT.evidence_version || 1) > evidenceVersion) {
      staleReason = 'stale_evidence_version';
    }
  }
  if (!staleReason && roomId) {
    const liveStopEpoch = reflection.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (liveStopEpoch > startStopEpoch || reflection.platform.deliveries?.isRoomStopped?.(roomId)) {
      staleReason = 'room_stopped_during_reflection';
    }
  }
  if (staleReason) {
    reflection.platform.cognitionStore?.recordDecision?.({
      decision_type: effectiveShadow ? 'l4_shadow' : 'cognition',
      shadow: effectiveShadow,
      actor,
      room_id: roomId,
      question_id: kind === 'open_question' ? problemId : null,
      tension_id: kind === 'cognitive_tension' ? problemId : null,
      parent_decision_id: parentDecisionId,
      evidence_version: evidenceVersion,
      allowed_options: ['silent'],
      chosen_option: 'silent',
      chosen_actions: [],
      stop_reason: staleReason,
      rationale: `${parsed.conclusion || ''}（反思完成时目标状态已收口或房间已停止，保留只读审计记录，不覆写终态）`.trim(),
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
      actual_cost: { measured_tokens: totalTokens },
    });
    if (actionId) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'superseded',
        outcome_summary: `目标在反思期间已变更为终态（${staleReason}），跳过写回`,
      });
    }
    return null;
  }

  const nowMs = Date.now();
  if (effectiveShadow) {
    const chosenActions = extractChosenActions(parsed);
    reflection.platform.cognitionStore?.recordDecision?.({
      decision_type: 'l4_shadow',
      shadow: true,
      actor,
      room_id: roomId,
      question_id: kind === 'open_question' ? problemId : null,
      tension_id: kind === 'cognitive_tension' ? problemId : null,
      evidence_version: evidenceVersion,
      allowed_options: [...new Set(chosenActions.map(a => a.kind))],
      chosen_option: chosenActions[0]?.kind || 'silent',
      chosen_actions: chosenActions,
      expected_gain: parsed.expected_gain || null,
      abandon_reason: parsed.abandon ? (parsed.abandon_reason || parsed.conclusion || null) : null,
      stop_reason: parsed.abandon ? 'shadow_abandoned_low_value' : (parsed.remaining_unknowns?.length ? 'shadow_missing_evidence' : 'shadow_evaluated'),
      rationale: parsed.conclusion || '',
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
      actual_cost: { measured_tokens: totalTokens },
      prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
    });
    return parsed;
  }

  const { decisionRec } = reflection._persistDecisionAndActions({
    parsed,
    decisionType: 'cognition',
    actor,
    roomId,
    targetKind: kind,
    targetId: problemId,
    record,
    evidenceVersion,
    parentDecisionId,
    runId,
    totalTokens,
    executedToolCallIds,
    nowMs,
  });

  if (actionId) {
    reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
      status: 'completed',
      receipt_ref: decisionRec?.id ? { kind: 'decision', id: decisionRec.id } : null,
      outcome_summary: parsed.conclusion || '反思完成',
    });
  }

  return parsed;
}

export async function _runReflection(reflection, {
  problemId,
  kind,
  roomId,
  record,
  structuralFacts,
  botId,
  controller,
  shadow = false,
  cooldownKey = problemId,
  evidenceVersion = 1,
  actionId = null,
  parentDecisionId = null,
}) {
  const bot = botId ? reflection.platform.store.get('platform-bots', botId) : null;
  const selection = reflection.resolveReflectionModel(bot, { preferHighCapability: true });
  if (!selection) {
    reflection.cooldownUntil.set(cooldownKey, Date.now() + 10 * 60_000);
    reflection.platform.cognitionStore?.recordDecision?.({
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
    if (actionId) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'failed_retryable',
        retry_reason: 'reflection_model_unavailable',
        next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    }
    return null;
  }

  const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'reflection_runtime' };
  const startStopEpoch = roomId ? (reflection.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0) : 0;
  const { envBudget, inputPacket } = buildReflectionPacket({ reflection, problemId, kind, roomId, record, structuralFacts, shadow, evidenceVersion, bot });

  const runId = randomUUID();
  const convId = keyOf('reflection', problemId);
  const lease = reflection.platform.resources.acquire('models', {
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

  const { parsed, totalTokens, executedToolCallIds } = await requestReflection({ reflection, roomId, controller, shadow, actionId, bot, selection, actor, envBudget, inputPacket, runId,
    convId, lease });

  if (controller.signal.aborted) {
    if (actionId) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'failed_retryable',
        retry_reason: 'aborted',
        next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
    }
    return null;
  }

  if (!parsed) {
    if (actionId) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'failed_retryable',
        retry_reason: 'unparseable_output',
        next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    }
    return null;
  }

  return commitReflection({ reflection, problemId, kind, roomId, record, controller, shadow, evidenceVersion, actionId, parentDecisionId,
    actor, runId, parsed, totalTokens, executedToolCallIds, startStopEpoch });
}
