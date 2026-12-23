import { bindModel, boundModel } from '../agent/model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { textMessage } from '../context/projection.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';
import { extractChosenActions } from './reflection-actions.mjs';
import { randomUUID } from 'node:crypto';

const DISCOVERY_SYSTEM_PROMPT = [
  '你是 Summon Bot 的 L4 开放式主动发现会话（ReflectionRuntime · discovery）。',
  '从获准查看的工作经历（包括成功案例、耗时较长案例、返工案例）、新变化、历史未解问题、低热度旧事项与能力目录中，自主寻找可能让用户少返工、节省时间或获得新能力的机会。',
  '你可以提出原先没有人布置的新目标；也可以在查阅原件与反例后判断“目前没有任何值得做的事情”并静默结束。不要为了证明自己的存在而制造工作。',
  '查阅足以改变决定的原件和反例，说明哪些仍是猜想。已经有承诺或成果时，先核对是否需要继续或复用。',
  '你可以自行查证（调用工具或在 `chosen_actions` 中提交 `investigate`）、安排条件复查（`wait` 并写明 `reactivation_conditions`/`reactivation_sources`/`next_check_at`）、记录认识/校准旧预测（`update_claim`/`outcome_updates`）、向用户提出清晰建议（`propose_idea`）、请求主对话承接（`handoff_main`），或仅在 `active_mandates` 明确覆盖时提交受托隔离实验（`autonomous_experiment`）。',
  '请先核对 `recently_evaluated_refs`：若某条旧回执/旧证据在近期已被评估、等待或调查过，除非出现了更新版本的独立事实，否则严禁重复发起 `investigate` 或 `handoff_main`。',
  '严禁把兴趣、预测、建议或额度充裕当作执行授权。若未找到增量价值，输出 `chosen_actions: [{"kind":"silent","summary":"当前无高价值增量机会"}]` 即可。',
  '严格只输出单个合法 JSON 对象（格式与反思会话一致，不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","applicable_scope":"room|global","worth_notifying":false,"expected_gain":"","abandon":false,"abandon_reason":"","evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"chosen_actions":[{"kind":"investigate|wait|update_claim|propose_idea|handoff_main|autonomous_experiment|silent","summary":"","question_to_verify":"","objective":"","title":"","suggested_action":"","expected_gain":"","delivery_scope":"","target_room_id":null,"mandate_id":null,"engine_id":null,"baseline_summary":"","expected_improvement":"","evaluation_plan":"","wait_reason":"","next_check_at":null,"reactivation_conditions":[],"reactivation_sources":[]}],"alternatives":[{"kind":"","summary":"","why_not":""}],"restart_conditions":[""],"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample|fact","subject":"","proposition":"","capability_tags":[],"evidence_refs":[]}],"outcome_updates":[{"decision_id":"","verdict":"hit|miss|partial|unknown","aspect":"direction|quality|timing|scope|general","source_kind":"tool_result","source_id":"","summary":""}]}',
].join('\n');

async function requestDiscovery({ reflection, batchId, roomId, controller, shadow, bot, selection, actor, envBudget, inputPacket, runId, lease }) {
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
        { role: 'system', timestamp: 0, content: DISCOVERY_SYSTEM_PROMPT },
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
          purpose: shadow ? 'discovery_shadow' : 'discovery',
          botId: bot?.id || 'platform-discovery',
          roomId,
          sessionId: keyOf('discovery', batchId),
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
    throw error;
  }
  return { parsed, totalTokens, executedToolCallIds };
}

function commitDiscovery({ reflection, batchId, roomId, shadow, actor, directory, runId, parsed, totalTokens, executedToolCallIds, startStopEpochs }) {
  const effectiveShadow = Boolean(shadow || reflection.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true);
  const cursorKey = effectiveShadow ? `discovery_shadow:${roomId || 'global'}` : `discovery:${roomId || 'global'}`;
  const prevCursor = reflection.platform.cognitionStore?.getCursor?.(cursorKey) || null;
  const prevSilent = Number.isSafeInteger(prevCursor?.consecutive_silent) ? prevCursor.consecutive_silent : 0;
  const chosenActions = extractChosenActions(parsed);
  const isSilent = chosenActions.length === 0 || chosenActions.every(a => a.kind === 'silent');
  const nextReviewedAt = directory.signals_has_more && directory.signals_cursor_at
    ? directory.signals_cursor_at
    : directory.as_of;
  const nextSignalId = directory.signals_has_more ? (directory.signals_cursor_id || null) : null;
  const caseCat = directory.work_cases_catalog || {};
  const nextCaseCursorAt = caseCat.has_more && caseCat.cursor_at
    ? caseCat.cursor_at
    : (caseCat.cursor_at || directory.as_of);
  const nextCaseCursorId = caseCat.has_more ? (caseCat.cursor_id || null) : null;
  const nowIso = new Date().toISOString();

  if (effectiveShadow) {
    reflection.platform.cognitionStore?.recordDecision?.({
      decision_type: 'l4_shadow',
      shadow: true,
      actor,
      room_id: roomId,
      batch_id: batchId,
      evidence_version: 1,
      allowed_options: [...new Set(chosenActions.map(a => a.kind))],
      chosen_option: chosenActions[0]?.kind || 'silent',
      chosen_actions: chosenActions,
      expected_gain: parsed.expected_gain || null,
      abandon_reason: parsed.abandon ? (parsed.abandon_reason || parsed.conclusion || null) : null,
      stop_reason: chosenActions.every(a => a.kind === 'silent') ? 'shadow_no_incremental_value' : 'shadow_discovery_evaluated',
      rationale: parsed.conclusion || '',
      evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
      actual_cost: { measured_tokens: totalTokens },
      prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
    });
    reflection.platform.cognitionStore?.saveCursor?.(cursorKey, {
      last_reviewed_at: nextReviewedAt,
      last_signal_id: nextSignalId,
      case_cursor_at: nextCaseCursorAt,
      case_cursor_id: nextCaseCursorId,
      case_offset: 0,
      consecutive_silent: isSilent ? prevSilent + 1 : 0,
      last_discovery_at: nowIso,
      last_batch_id: batchId,
    });
    return parsed;
  }

  // Persist decision & follow-ups BEFORE advancing formal discovery cursor!
  reflection._persistDecisionAndActions({
    parsed,
    decisionType: 'discovery',
    actor,
    roomId,
    targetKind: 'discovery_batch',
    targetId: batchId,
    record: null,
    evidenceVersion: 1,
    batchId,
    runId,
    totalTokens,
    executedToolCallIds,
    startStopEpochs,
    nowMs: Date.now(),
  });

  reflection.platform.cognitionStore?.saveCursor?.(cursorKey, {
    last_reviewed_at: nextReviewedAt,
    last_signal_id: nextSignalId,
    case_cursor_at: nextCaseCursorAt,
    case_cursor_id: nextCaseCursorId,
    case_offset: 0,
    consecutive_silent: isSilent ? prevSilent + 1 : 0,
    last_discovery_at: nowIso,
    last_batch_id: batchId,
  });
  return parsed;
}

export async function _runDiscovery(reflection, {
  batchId,
  roomId,
  sinceIso,
  afterId = null,
  caseCursorAt = null,
  caseCursorId = null,
  triggerReason = 'idle_discovery',
  botId,
  controller,
  shadow = false,
  cooldownKey,
}) {
  const bot = botId ? reflection.platform.store.get('platform-bots', botId) : null;
  const selection = reflection.resolveReflectionModel(bot, { preferHighCapability: true });
  if (!selection) {
    reflection.cooldownUntil.set(cooldownKey, Date.now() + 15 * 60_000);
    return null;
  }

  const nowMs = Date.now();
  const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'discovery_runtime' };
  // Snapshot per-room stop_epoch at discovery start so rooms stopped mid-discovery cannot receive stale follow-ups.
  const startStopEpochs = new Map();
  try {
    for (const r of (reflection.platform.store?.list?.('rooms') || [])) {
      if (r?.id) startStopEpochs.set(r.id, reflection.platform.deliveries?.roomStopEpoch?.(r.id) ?? 0);
    }
  } catch {}
  const directory = reflection.platform.cognitionResolver?.buildDiscoveryDirectory?.({
    actor: bot ? { kind: 'bot', id: bot.id } : { kind: 'user', id: 'user' },
    roomId,
    sinceIso,
    afterId,
    caseCursorAt,
    caseCursorId,
    includeLowEnergy: true,
    allowCrossRoom: !roomId,
    nowMs,
  });
  if (!directory) return null;

  const envBudget = reflection._buildCapabilitiesAndBudget(batchId, shadow);
  // Keep genuinely stable catalogs/mandates/memory handles at the front, and volatile per-turn counters
  // (budget_snapshot, problem_usage_so_far, foreground_busy, batch_id, as_of, recent_signals) at the tail for KV cache reuse.
  const { engines, capabilities_summary, budget_snapshot, problem_usage_so_far, foreground_busy } = envBudget;
  const { memory_handles, active_mandates, ...volatileDirectory } = directory;
  const inputPacket = {
    type: 'discovery_input',
    mode: shadow ? 'l4_shadow_discovery' : 'discovery',
    engines,
    ...(capabilities_summary ? { capabilities_summary } : {}),
    memory_handles,
    active_mandates,
    directory: volatileDirectory,
    since: sinceIso || null,
    trigger_reason: triggerReason,
    batch_id: batchId,
    budget_snapshot,
    ...(problem_usage_so_far ? { problem_usage_so_far } : {}),
    foreground_busy,
  };

  const runId = randomUUID();
  const lease = reflection.platform.resources.acquire('models', {
    submitted_by: actor,
    execution_actor: actor,
    origin_bot: bot?.id || null,
    space: roomId ? { kind: 'room', id: roomId } : { kind: 'platform', id: 'discovery' },
  }, {
    id: runId,
    reserve_tokens: 8000,
    problem_id: batchId,
    purpose: shadow ? 'discovery_shadow' : 'discovery',
    priority: 'autonomous',
  });

  const { parsed, totalTokens, executedToolCallIds } = await requestDiscovery({ reflection, batchId, roomId, controller, shadow, bot, selection, actor, envBudget, inputPacket, runId, lease });

  if (!parsed || controller.signal.aborted) return null;

  return commitDiscovery({ reflection, batchId, roomId, shadow, actor, directory, runId, parsed, totalTokens, executedToolCallIds, startStopEpochs });
}
