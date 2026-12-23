import { bindModel, boundModel } from '../agent/model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { textMessage } from '../context/projection.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';
import { randomUUID } from 'node:crypto';

const INVESTIGATION_SYSTEM_PROMPT = [
  '你是 Summon Bot 的定向调查执行会话（ReflectionRuntime · investigation）。',
  '你正在续接上一步反思/发现留下的明确待核实问题（`action.payload.question_to_verify`）。请先检查 `newer_evidence_notice`：如果原问题在新版本证据中已得到回答，立刻停止重复查询并直接转向下一步判断。',
  '充分利用你拥有的取证工具（summon_read、summon_find、summon_web_search、summon_exec 以及按需只读 summon_open_session(access:"read")）查清一手事实与反例，再基于实查结果在 `chosen_actions` 中给出明确去向（`handoff_main`、`autonomous_experiment`、`propose_idea`、`wait`、`update_claim`、`resolve`、`abandon` 或 `silent`）。',
  '不要编造未核实的事实，明确列出仍未知项和工具实查来源。',
  '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","answered_by_newer_evidence":false,"applicable_scope":"room|global","worth_notifying":false,"expected_gain":"","abandon":false,"abandon_reason":"","evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"chosen_actions":[{"kind":"investigate|wait|update_claim|propose_idea|handoff_main|autonomous_experiment|resolve|abandon|silent","summary":"","question_to_verify":"","objective":"","title":"","suggested_action":"","expected_gain":"","delivery_scope":"","target_room_id":null,"mandate_id":null,"engine_id":null,"baseline_summary":"","expected_improvement":"","evaluation_plan":"","wait_reason":"","next_check_at":null,"reactivation_conditions":[],"reactivation_sources":[]}],"alternatives":[{"kind":"","summary":"","why_not":""}],"restart_conditions":[""],"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample|fact","subject":"","proposition":"","capability_tags":[],"evidence_refs":[]}],"outcome_updates":[{"decision_id":"","verdict":"hit|miss|partial|unknown","aspect":"direction|quality|timing|scope|general","source_kind":"tool_result","source_id":"","summary":""}]}',
].join('\n');

function buildInvestigationPacket(reflection, action, bot) {
  // Re-read live target BEFORE running so v4 arriving while v3 was queued is immediately visible!
  let liveRecord = null;
  let liveEvidenceVersion = action.evidence_version || 1;
  if (action.target_kind === 'open_question' && action.target_id) {
    liveRecord = reflection.platform.store.get('open-questions', action.target_id) || null;
    liveEvidenceVersion = liveRecord?.evidence_version || liveEvidenceVersion;
  } else if (action.target_kind === 'cognitive_tension' && action.target_id) {
    liveRecord = reflection.platform.field?.getTension?.(action.target_id) || null;
    liveEvidenceVersion = liveRecord?.evidence_version || liveEvidenceVersion;
  }
  const newerEvidenceArrived = liveEvidenceVersion > (action.evidence_version || 1);
  const parentDecision = action.decision_id ? reflection.platform.cognitionStore?.getDecision?.(action.decision_id) : null;
  const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'investigation_runtime' };
  const envBudget = reflection._buildCapabilitiesAndBudget(action.target_id || action.id, false);
  const activeMandates = (reflection.platform.cognitionStore?.listMandates?.({ status: 'active', room_id: action.room_id || null }) || []).map(m => ({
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

  const inputPacket = {
    type: 'investigation_input',
    action_id: action.id,
    parent_decision_id: action.decision_id,
    target_kind: action.target_kind,
    target_id: action.target_id,
    action_evidence_version: action.evidence_version || 1,
    live_evidence_version: liveEvidenceVersion,
    ...(newerEvidenceArrived ? {
      newer_evidence_notice: `原调查基于证据版本 v${action.evidence_version || 1}，当前目标已更新至 v${liveEvidenceVersion}。请先核对最新证据；若原待查问题已被新证据回答，请勿重复查询，设 answered_by_newer_evidence: true 并直接转向最新判断。`,
    } : {}),
    question_to_verify: action.payload?.question_to_verify || action.payload?.summary || '',
    parent_decision_rationale: parentDecision?.rationale || '',
    live_target: liveRecord,
    active_mandates: activeMandates,
    ...envBudget,
  };

  reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, { status: 'running' });

  return { liveRecord, liveEvidenceVersion, actor, inputPacket };
}

async function requestInvestigation({ reflection, action, controller, bot, selection, actor, inputPacket, runId, lease }) {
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
        { role: 'system', timestamp: 0, content: INVESTIGATION_SYSTEM_PROMPT },
        textMessage(inputPacket),
      ],
      roomId: action.room_id || null,
      actor,
      allowReadOnlyEngine: true,
      shadowMode: false,
      streamOptions: {
        signal: controller.signal,
        usageContext: {
          purpose: 'investigation',
          botId: bot?.id || 'platform-investigation',
          roomId: action.room_id || null,
          sessionId: keyOf('investigation', action.id),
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
    parsed = extractJsonObject(auxRes.text || '');
    lease.finish({ outcome: parsed ? 'complete' : 'unparseable', tokens: totalTokens });
  } catch (error) {
    lease.finish({ outcome: controller.signal.aborted ? 'aborted' : 'failed', tokens: totalTokens });
    reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: controller.signal.aborted ? 'aborted' : 'investigation_error',
      last_error: error?.message || 'investigation_error',
      next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    throw error;
  }

  return { parsed, totalTokens, executedToolCallIds };
}

function commitInvestigation({ reflection, action, controller, liveRecord, liveEvidenceVersion, actor, runId, parsed, totalTokens,
  executedToolCallIds }) {
  // Re-check live abort, cancellation, shadow toggle, stop_epoch & mandate validity AFTER async investigation completes!
  const nowMs = Date.now();
  if (controller.signal.aborted) return null;
  const liveAction = reflection.platform.cognitionStore?.getFollowUpAction?.(action.id);
  if (liveAction && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(liveAction.status)) {
    return null;
  }
  if (!action.mandate_id && reflection.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true) {
    reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
      status: 'pending',
      retry_reason: 'deferred_by_l4_shadow',
    });
    return parsed;
  }
  if (action.mandate_id) {
    const m = reflection.platform.cognitionStore?.getMandate?.(action.mandate_id);
    if (!m || m.status !== 'active' || (action.mandate_version != null && m.version !== action.mandate_version)) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'cancelled',
        outcome_summary: '调查完成时关联常驻授权已暂停、撤销或变更，不推进后续动作',
      });
      return parsed;
    }
  }
  if (action.room_id) {
    const currentEpoch = reflection.platform.deliveries?.roomStopEpoch?.(action.room_id) ?? 0;
    if (currentEpoch > (action.stop_epoch ?? 0)) {
      reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'cancelled',
        outcome_summary: '调查完成时该群已触发停止指令，保留历史记录但不推进动作',
      });
      return parsed;
    }
  }

  const { decisionRec } = reflection._persistDecisionAndActions({
    parsed,
    decisionType: 'investigation',
    actor,
    roomId: action.room_id || null,
    targetKind: action.target_kind,
    targetId: action.target_id,
    record: liveRecord,
    evidenceVersion: liveEvidenceVersion,
    parentDecisionId: action.decision_id,
    batchId: action.batch_id,
    runId,
    totalTokens,
    executedToolCallIds,
    nowMs,
  });

  reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
    status: parsed.answered_by_newer_evidence ? 'superseded' : 'completed',
    receipt_ref: decisionRec?.id ? { kind: 'decision', id: decisionRec.id } : null,
    outcome_summary: parsed.conclusion || '调查已完成',
  });

  return parsed;
}

export async function _runInvestigation(reflection, { action, botId, controller }) {
  const bot = botId ? reflection.platform.store.get('platform-bots', botId) : null;
  const selection = reflection.resolveReflectionModel(bot, { preferHighCapability: true });
  if (!selection) {
    reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: 'investigation_model_unavailable',
      next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    return null;
  }

  const { liveRecord, liveEvidenceVersion, actor, inputPacket } = buildInvestigationPacket(reflection, action, bot);
  const runId = randomUUID();
  const lease = reflection.platform.resources.acquire('models', {
    submitted_by: actor,
    execution_actor: actor,
    origin_bot: bot?.id || null,
    space: action.room_id ? { kind: 'room', id: action.room_id } : { kind: 'platform', id: 'investigation' },
  }, {
    id: runId,
    reserve_tokens: 8000,
    problem_id: action.target_id || action.id,
    purpose: 'investigation',
    priority: 'autonomous',
  });

  const { parsed, totalTokens, executedToolCallIds } = await requestInvestigation({ reflection, action, controller, bot, selection, actor, inputPacket, runId, lease });
  if (!parsed) {
    reflection.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
      status: 'failed_retryable',
      retry_count: (action.retry_count || 0) + 1,
      retry_reason: 'unparseable_output',
      next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    return null;
  }

  return commitInvestigation({ reflection, action, controller, liveRecord, liveEvidenceVersion, actor, runId, parsed, totalTokens,
    executedToolCallIds });
}
