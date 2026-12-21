import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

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

const DISCOVERY_SYSTEM_PROMPT = [
  '你是 Summon Bot 的 L4 开放式主动发现会话（ReflectionRuntime · discovery）。',
  '从获准查看的工作经历（包括成功案例、耗时较长案例、返工案例）、新变化、历史未解问题、低热度旧事项与能力目录中，自主寻找可能让用户少返工、节省时间或获得新能力的机会。',
  '你可以提出原先没有人布置的新目标；也可以在查阅原件与反例后判断“目前没有任何值得做的事情”并静默结束。不要为了证明自己的存在而制造工作。',
  '查阅足以改变决定的原件和反例，说明哪些仍是猜想。已经有承诺或成果时，先核对是否需要继续或复用。',
  '你可以自行查证（调用工具或在 `chosen_actions` 中提交 `investigate`）、安排条件复查（`wait` 并写明 `reactivation_conditions`/`reactivation_sources`/`next_check_at`）、记录认识/校准旧预测（`update_claim`/`outcome_updates`）、向用户提出清晰建议（`propose_idea`）、请求主对话承接（`handoff_main`），或仅在 `active_mandates` 明确覆盖时提交受托隔离实验（`autonomous_experiment`）。',
  '严禁把兴趣、预测、建议或额度充裕当作执行授权。若未找到增量价值，输出 `chosen_actions: [{"kind":"silent","summary":"当前无高价值增量机会"}]` 即可。',
  '严格只输出单个合法 JSON 对象（格式与反思会话一致，不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","applicable_scope":"room|global","worth_notifying":false,"expected_gain":"","abandon":false,"abandon_reason":"","evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"chosen_actions":[{"kind":"investigate|wait|update_claim|propose_idea|handoff_main|autonomous_experiment|silent","summary":"","question_to_verify":"","objective":"","title":"","suggested_action":"","expected_gain":"","delivery_scope":"","target_room_id":null,"mandate_id":null,"engine_id":null,"baseline_summary":"","expected_improvement":"","evaluation_plan":"","wait_reason":"","next_check_at":null,"reactivation_conditions":[],"reactivation_sources":[]}],"alternatives":[{"kind":"","summary":"","why_not":""}],"restart_conditions":[""],"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample|fact","subject":"","proposition":"","capability_tags":[],"evidence_refs":[]}],"outcome_updates":[{"decision_id":"","verdict":"hit|miss|partial|unknown","aspect":"direction|quality|timing|scope|general","source_kind":"tool_result","source_id":"","summary":""}]}',
].join('\n');

const INVESTIGATION_SYSTEM_PROMPT = [
  '你是 Summon Bot 的定向调查执行会话（ReflectionRuntime · investigation）。',
  '你正在续接上一步反思/发现留下的明确待核实问题（`action.payload.question_to_verify`）。请先检查 `newer_evidence_notice`：如果原问题在新版本证据中已得到回答，立刻停止重复查询并直接转向下一步判断。',
  '充分利用你拥有的取证工具（read、find、web_search、exec 以及按需只读 open_session(access:"read")）查清一手事实与反例，再基于实查结果在 `chosen_actions` 中给出明确去向（`handoff_main`、`autonomous_experiment`、`propose_idea`、`wait`、`update_claim`、`resolve`、`abandon` 或 `silent`）。',
  '不要编造未核实的事实，明确列出仍未知项和工具实查来源。',
  '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
  '{"conclusion":"","answered_by_newer_evidence":false,"applicable_scope":"room|global","worth_notifying":false,"expected_gain":"","abandon":false,"abandon_reason":"","evidence_refs":[{"source_kind":"tool_result","source_id":""}],"counterexamples":[""],"remaining_unknowns":[""],"chosen_actions":[{"kind":"investigate|wait|update_claim|propose_idea|handoff_main|autonomous_experiment|resolve|abandon|silent","summary":"","question_to_verify":"","objective":"","title":"","suggested_action":"","expected_gain":"","delivery_scope":"","target_room_id":null,"mandate_id":null,"engine_id":null,"baseline_summary":"","expected_improvement":"","evaluation_plan":"","wait_reason":"","next_check_at":null,"reactivation_conditions":[],"reactivation_sources":[]}],"alternatives":[{"kind":"","summary":"","why_not":""}],"restart_conditions":[""],"prediction":{"claim_id":null,"applicable_when":"","expected_observable":"","falsifier":"","confidence":0.55},"claim_updates":[{"claim_type":"hypothesis|counterexample|fact","subject":"","proposition":"","capability_tags":[],"evidence_refs":[]}],"outcome_updates":[{"decision_id":"","verdict":"hit|miss|partial|unknown","aspect":"direction|quality|timing|scope|general","source_kind":"tool_result","source_id":"","summary":""}]}',
].join('\n');

const GATE_DISAMBIG_PROMPT = [
  '你是 Summon Bot 阶段门禁放行核验器。判断用户在群里的这条原话是否明确表示“同意/放行当前锁定的目标任务阶段，可以继续推进下一阶段”。',
  '判断准则：',
  '- 只有明确肯定或授权继续推进当前目标阶段时输出 "approve"；',
  '- 若输入包含 `other_locked_tasks`（同时存在多个被锁定的阶段门禁），只有能确认用户明确针对当前 `task_title` / `stage_label` 放行时才输出 "approve"，指代不明时输出 "reject"；',
  '- 询问进度、表示先看看、提出修改意见、犹豫、讨论、否定或指代不明时一律输出 "reject"。',
  '严格只输出单个 JSON 对象：{"verdict":"approve"|"reject","reason":"15字内原因"}',
].join('\n');

function extractChosenActions(parsed) {
  if (Array.isArray(parsed?.chosen_actions) && parsed.chosen_actions.length) {
    return parsed.chosen_actions
      .filter(a => a && typeof a === 'object' && typeof a.kind === 'string' && a.kind.trim())
      .map(a => ({ ...a, kind: a.kind.trim().toLowerCase() }));
  }
  if (parsed?.chosen_action && typeof parsed.chosen_action === 'object' && typeof parsed.chosen_action.kind === 'string') {
    return [{ ...parsed.chosen_action, kind: parsed.chosen_action.kind.trim().toLowerCase() }];
  }
  if (typeof parsed?.chosen_option === 'string' && parsed.chosen_option.trim()) {
    return [{ kind: parsed.chosen_option.trim().toLowerCase(), summary: parsed.conclusion || '' }];
  }
  // Never blindly assume alternatives/next_options[0] is selected when abandon/silent is indicated
  if (parsed?.abandon === true) {
    return [{ kind: 'abandon', summary: parsed.abandon_reason || parsed.conclusion || '' }];
  }
  if (Array.isArray(parsed?.restart_conditions) && parsed.restart_conditions.length) {
    return [{ kind: 'wait', summary: parsed.conclusion || '', reactivation_conditions: parsed.restart_conditions }];
  }
  return [{ kind: 'silent', summary: parsed?.conclusion || '' }];
}

export class ReflectionRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map(); // jobKey -> { controller, done, roomId, mode, shadow }
    this.cooldownUntil = new Map(); // cooldownKey -> timestampMs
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
    for (const entry of this.active.values()) {
      try {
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
    const entry = { problemId, roomId, actionId: actionId || null, controller, done: null, shadow: isShadow, mode: 'reflection' };
    entry.done = this._runReflection({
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
    return { queued: true };
  }

  enqueueDiscovery({
    batchId,
    roomId = null,
    sinceIso = null,
    afterId = null,
    caseOffset = 0,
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
    const entry = { problemId: key, roomId, controller, done: null, shadow: isShadow, mode: 'discovery' };
    entry.done = this._runDiscovery({
      batchId: key,
      roomId,
      sinceIso,
      afterId,
      caseOffset,
      triggerReason,
      botId,
      controller,
      shadow: isShadow,
      cooldownKey,
    })
      .catch(error => {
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
    entry.done = this._runInvestigation({ action, botId: botId || action.owner_bot_id || null, controller })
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

  _verifyOutcomeEvidenceExists(sourceKind, sourceId, executedToolCallIds = null) {
    const sid = typeof sourceId === 'string' ? sourceId.trim() : '';
    if (!sid) return false;
    if (executedToolCallIds && executedToolCallIds.has(sid)) return true;
    const store = this.platform.store;
    if (!store) return false;
    if (sourceKind === 'user_message') {
      return Boolean(store.get('messages', sid));
    }
    if (sourceKind === 'engine_receipt') {
      return Boolean(store.get('platform-sessions', sid) || store.get('platform-calls', sid) || store.get('delivery-results', sid));
    }
    if (sourceKind === 'tool_result' || sourceKind === 'test_result') {
      return Boolean(
        store.get('platform-calls', sid)
        || store.get('platform-sessions', sid)
        || store.get('delivery-results', sid)
        || store.get('autonomous-experiments', sid)
        || store.get('work-cases', sid)
        || store.get('room-tasks', sid),
      );
    }
    if (sourceKind === 'external_event' || sourceKind === 'user_action') {
      return Boolean(
        store.get('discovery-signals', sid)
        || store.get('platform-events', sid)
        || store.get('attention-field', sid)
        || store.get('messages', sid)
        || store.get('delivery-results', sid)
        || store.get('platform-ideas', sid)
        || store.get('platform-mandates', sid),
      );
    }
    return false;
  }

  _inferPrivateRoomsFromEvidence(evidenceRefs = []) {
    const rooms = new Set();
    if (!Array.isArray(evidenceRefs) || !this.platform.store) return rooms;
    for (const ref of evidenceRefs) {
      const sid = String(ref?.source_id || ref?.id || '').trim();
      if (!sid) continue;
      const msg = this.platform.store.get('messages', sid);
      if (msg?.roomId) { rooms.add(msg.roomId); continue; }
      const wc = this.platform.store.get('work-cases', sid);
      if (wc?.room_id && wc.visibility !== 'shared_signal') { rooms.add(wc.room_id); continue; }
      const t = this.platform.store.get('attention-field', sid);
      if (t?.room_id && t.visibility !== 'shared_signal') { rooms.add(t.room_id); continue; }
      const oq = this.platform.store.get('open-questions', sid);
      if (oq?.room_id && oq.visibility !== 'shared_signal') { rooms.add(oq.room_id); continue; }
      const cl = this.platform.store.get('cognition-claims', sid);
      if (cl?.source_room_id && cl.visibility !== 'shared_signal' && cl.allowed_reuse !== true) { rooms.add(cl.source_room_id); continue; }
      const sig = this.platform.store.get('discovery-signals', sid);
      if (sig?.room_id && sig.visibility !== 'shared_signal') { rooms.add(sig.room_id); continue; }
    }
    return rooms;
  }

  _applyOutcomeUpdates(outcomeUpdates, nowIso, executedToolCallIds = null) {
    if (!Array.isArray(outcomeUpdates) || !outcomeUpdates.length || !this.platform.cognitionStore?.recordDecisionOutcome) return;
    for (const ou of outcomeUpdates) {
      if (!ou?.decision_id || !ou?.source_kind || !ou?.source_id) continue;
      if (!this._verifyOutcomeEvidenceExists(ou.source_kind, ou.source_id, executedToolCallIds)) continue;
      try {
        this.platform.cognitionStore.recordDecisionOutcome(ou.decision_id, {
          verdict: ou.verdict || 'unknown',
          aspect: ou.aspect || 'general',
          source_kind: ou.source_kind,
          source_id: String(ou.source_id).trim(),
          summary: ou.summary || '',
          observed_at: ou.observed_at || nowIso,
        });
      } catch {}
    }
  }

  _applyClaimUpdates(claimUpdates, { parsed, roomId, runId, nowIso }) {
    if (!Array.isArray(claimUpdates) || !claimUpdates.length || !this.platform.cognitionStore?.upsertClaim) return;
    for (const cu of claimUpdates) {
      if (!cu?.subject || !cu?.proposition) continue;
      const hasIndependent = Array.isArray(cu.evidence_refs) && cu.evidence_refs.some(e => e?.source_kind && e?.source_id);
      const cType = cu.claim_type === 'counterexample'
        ? 'counterexample'
        : (cu.claim_type === 'fact' && hasIndependent ? 'fact' : 'hypothesis');
      const evList = hasIndependent
        ? cu.evidence_refs
        : [{ source_kind: 'reflection', source_id: `ref:${runId}`, derived: true, observed_at: nowIso }];
      const evPrivateRooms = this._inferPrivateRoomsFromEvidence(cu.evidence_refs || parsed.evidence_refs || []);
      const inferredRoomId = cu.room_id || roomId || (evPrivateRooms.size === 1 ? [...evPrivateRooms][0] : null);
      const isPrivate = Boolean(inferredRoomId || evPrivateRooms.size > 0);
      try {
        this.platform.cognitionStore.upsertClaim({
          claim_type: cType,
          subject: cu.subject,
          proposition: cu.proposition,
          scope: (!isPrivate && parsed.applicable_scope === 'global')
            ? { kind: 'global', id: null }
            : (inferredRoomId ? { kind: 'room', id: inferredRoomId } : { kind: 'global', id: null }),
          source_room_id: inferredRoomId,
          visibility: isPrivate ? 'domain_private' : 'shared_signal',
          allowed_reuse: !isPrivate,
          capability_tags: Array.isArray(cu.capability_tags) ? cu.capability_tags : [],
          positive_evidence: evList,
          confidence: hasIndependent ? 0.65 : 0.45,
        });
      } catch {}
    }
  }

  /**
   * Persist decision + durable follow-up actions FIRST, then advance target processed cursor/version.
   * Ensures NO chosen action (investigate / handoff_main / autonomous_experiment / wait / propose_idea) is ever dropped!
   */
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
    const privateEvidenceRooms = this._inferPrivateRoomsFromEvidence(parsed.evidence_refs || []);

    const decisionId = `dec_${randomUUID().slice(0, 12)}`;
    const requiredAuthority = chosenActions.some(a => a.kind === 'autonomous_experiment')
      ? 'active_mandate'
      : (chosenActions.some(a => a.kind === 'handoff_main') ? 'room_main_check' : 'read_only');

    let decisionRec = null;
    const persistAll = () => {
      // 1. Persist claim updates & outcome calibrations
      this._applyClaimUpdates(parsed.claim_updates, { parsed, roomId, runId, nowIso });
      this._applyOutcomeUpdates(parsed.outcome_updates, nowIso, executedToolCallIds);

      // 2. Save decision record first so follow-up actions bind to its stable decision_id
      decisionRec = this.platform.cognitionStore?.recordDecision?.({
        id: decisionId,
        decision_type: decisionType,
        actor,
        room_id: roomId,
        question_id: targetKind === 'open_question' ? targetId : null,
        tension_id: targetKind === 'cognitive_tension' ? targetId : null,
        parent_decision_id: parentDecisionId,
        batch_id: batchId,
        evidence_version: evidenceVersion,
        target_version: record?.revision ?? null,
        allowed_options: allAllowed.length ? allAllowed : ['silent'],
        chosen_option: primaryKind,
        chosen_actions: chosenActions,
        required_authority: requiredAuthority,
        expected_gain: parsed.expected_gain || chosenActions.find(a => a.expected_gain)?.expected_gain || null,
        abandon_reason: parsed.abandon ? (parsed.abandon_reason || parsed.conclusion || null) : null,
        stop_reason: stopReason,
        rationale: parsed.conclusion || '',
        evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
        actual_cost: { measured_tokens: totalTokens },
        prediction: parsed.prediction?.expected_observable ? parsed.prediction : null,
      });

      // 3. Persist durable follow-up actions for EVERY actionable choice
      let hasInvestigate = false;
      let hasWait = false;
      let hasResolve = false;
      let hasAbandon = Boolean(parsed.abandon);
      let waitPayload = null;

      for (let idx = 0; idx < chosenActions.length; idx++) {
        const act = chosenActions[idx];
        const rawActRoom = act.target_room_id || roomId || null;
        // Cross-room privacy fence: never push private room A evidence into a different room B or public global space!
        const actPrivateRooms = new Set([
          ...privateEvidenceRooms,
          ...this._inferPrivateRoomsFromEvidence(act.evidence_refs || []),
        ]);
        if (rawActRoom && [...actPrivateRooms].some(r => r !== rawActRoom)) {
          continue;
        }
        const actRoomId = rawActRoom || (actPrivateRooms.size === 1 ? [...actPrivateRooms][0] : null);
        const actStopEpoch = actRoomId ? (this.platform.deliveries?.roomStopEpoch?.(actRoomId) ?? 0) : liveStopEpoch;
        const idempKey = `${decisionId}:${act.kind}:${idx}`;

        if (act.kind === 'investigate') {
          hasInvestigate = true;
          const savedAct = this.platform.cognitionStore?.upsertFollowUpAction?.({
            idempotency_key: idempKey,
            action_kind: 'investigate',
            decision_id: decisionId,
            parent_decision_id: parentDecisionId,
            batch_id: batchId,
            target_kind: targetKind,
            target_id: targetId,
            room_id: actRoomId,
            evidence_version: evidenceVersion,
            target_version: record?.revision ?? null,
            owner_bot_id: actor?.kind === 'bot' ? actor.id : null,
            stop_epoch: actStopEpoch,
            payload: {
              question_to_verify: act.question_to_verify || act.summary || parsed.conclusion || '',
              summary: act.summary || parsed.conclusion || '',
              suggested_engine: act.engine_id || act.suggested_engine || null,
              evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
            },
            now_ms: nowMs,
          });
          if (savedAct?.id) createdActionIds.push(savedAct.id);
        } else if (act.kind === 'handoff_main') {
          const savedAct = this.platform.cognitionStore?.upsertFollowUpAction?.({
            idempotency_key: idempKey,
            action_kind: 'handoff_main',
            decision_id: decisionId,
            parent_decision_id: parentDecisionId,
            batch_id: batchId,
            target_kind: targetKind,
            target_id: targetId,
            room_id: actRoomId,
            mandate_id: act.mandate_id || null,
            mandate_version: act.mandate_id ? (this.platform.cognitionStore?.getMandate?.(act.mandate_id)?.version ?? null) : null,
            evidence_version: evidenceVersion,
            target_version: record?.revision ?? null,
            stop_epoch: actStopEpoch,
            payload: {
              objective: act.objective || act.summary || parsed.conclusion || '',
              summary: act.summary || parsed.conclusion || '',
              expected_gain: act.expected_gain || parsed.expected_gain || '',
              delivery_scope: act.delivery_scope || 'room_or_hub',
              suggested_engine: act.engine_id || act.suggested_engine || null,
              evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
            },
            now_ms: nowMs,
          });
          if (savedAct?.id) createdActionIds.push(savedAct.id);
        } else if (act.kind === 'autonomous_experiment') {
          // Verify candidate mandate exists & is active BEFORE queuing; if missing/invalid, downgrade cleanly to propose_idea!
          const mandate = act.mandate_id ? this.platform.cognitionStore?.getMandate?.(act.mandate_id) : null;
          if (mandate && mandate.status === 'active') {
            const savedAct = this.platform.cognitionStore?.upsertFollowUpAction?.({
              idempotency_key: idempKey,
              action_kind: 'autonomous_experiment',
              decision_id: decisionId,
              parent_decision_id: parentDecisionId,
              batch_id: batchId,
              target_kind: targetKind,
              target_id: targetId,
              room_id: actRoomId || mandate.room_id || null,
              mandate_id: mandate.id,
              mandate_version: mandate.version,
              evidence_version: evidenceVersion,
              target_version: record?.revision ?? null,
              stop_epoch: actStopEpoch,
              payload: {
                title: act.title || act.summary || parsed.conclusion || '自主实验',
                objective: act.objective || act.summary || parsed.conclusion || '',
                engine_id: act.engine_id || mandate.resources?.engines?.[0] || 'codex',
                baseline_summary: act.baseline_summary || '',
                expected_improvement: act.expected_improvement || act.expected_gain || parsed.expected_gain || '',
                evaluation_plan: act.evaluation_plan || '',
                delivery_target: mandate.delivery_target || 'summon_hub',
                evidence_refs: Array.isArray(parsed.evidence_refs) ? parsed.evidence_refs : [],
              },
              now_ms: nowMs,
            });
            if (savedAct?.id) createdActionIds.push(savedAct.id);
          } else if (this.platform.field?.recordIdea && (act.title || act.summary || parsed.conclusion)) {
            try {
              this.platform.field.recordIdea({
                domain: 'team.reflect',
                room_id: actRoomId,
                visibility: (actRoomId || actPrivateRooms.size > 0) ? 'domain_private' : 'shared_signal',
                subject: `${decisionType}:${targetId || decisionId}`,
                title: String(act.title || act.summary || parsed.conclusion),
                summary: `${parsed.conclusion || act.summary}（当前无有效常驻授权覆盖此实验，转为建议供确认）`,
                suggested_action: act.objective || act.suggested_action || act.summary || null,
                blocked_by: ['missing_active_mandate'],
                decision_id: decisionId,
                tension_id: targetKind === 'cognitive_tension' ? targetId : null,
                evidence_refs: Array.isArray(parsed.evidence_refs)
                  ? parsed.evidence_refs.map(e => ({ kind: e.source_kind || 'tool_result', id: e.source_id || targetId || decisionId }))
                  : [],
              }, actor);
            } catch {}
          }
        } else if (act.kind === 'propose_idea' && this.platform.field?.recordIdea) {
          try {
            const idea = this.platform.field.recordIdea({
              domain: 'team.reflect',
              room_id: actRoomId,
              visibility: (actRoomId || actPrivateRooms.size > 0) ? 'domain_private' : 'shared_signal',
              subject: `${decisionType}:${targetId || decisionId}`,
              title: String(act.title || act.summary || parsed.conclusion),
              summary: parsed.conclusion || act.summary || '',
              suggested_action: act.suggested_action || act.summary || null,
              blocked_by: Array.isArray(parsed.restart_conditions) ? parsed.restart_conditions.map(String) : [],
              decision_id: decisionId,
              tension_id: targetKind === 'cognitive_tension' ? targetId : null,
              evidence_refs: Array.isArray(parsed.evidence_refs)
                ? parsed.evidence_refs.map(e => ({ kind: e.source_kind || 'tool_result', id: e.source_id || targetId || decisionId }))
                : [],
            }, actor);
            if (idea?.id) createdActionIds.push(`idea:${idea.id}`);
          } catch {}
        } else if (act.kind === 'wait' || act.kind === 'defer') {
          hasWait = true;
          waitPayload = act;
        } else if (act.kind === 'resolve') {
          hasResolve = true;
        } else if (act.kind === 'abandon') {
          hasAbandon = true;
        }
      }

      // Attach created action_ids onto decision record for complete end-to-end traceability
      if (createdActionIds.length && decisionRec?.id) {
        try {
          this.platform.store.save('cognition-decisions', {
            id: decisionRec.id,
            action_ids: createdActionIds,
            updated_at: nowIso,
          });
        } catch {}
      }

      // 4. ONLY AFTER decision + follow-up actions are persisted, advance target processed_evidence_version!
      // Check live evidence_version so an old decision NEVER closes a newer concurrent evidence_version!
      const restartConds = [
        ...(Array.isArray(waitPayload?.reactivation_conditions) ? waitPayload.reactivation_conditions : []),
        ...(Array.isArray(parsed.restart_conditions) ? parsed.restart_conditions : []),
      ].map(String).filter(Boolean);
      const reactSources = Array.isArray(waitPayload?.reactivation_sources) ? waitPayload.reactivation_sources.filter(Boolean) : undefined;
      const waitReason = waitPayload?.wait_reason || waitPayload?.summary || restartConds[0] || null;
      const nextCheckAt = waitPayload?.next_check_at && Number.isFinite(Date.parse(waitPayload.next_check_at))
        ? new Date(Date.parse(waitPayload.next_check_at)).toISOString()
        : null;

      if (targetKind === 'open_question' && targetId) {
        const liveQ = this.platform.store.get('open-questions', targetId) || record;
        if (liveQ) {
          const liveEv = liveQ.evidence_version || 1;
          const concurrentNewer = liveEv > evidenceVersion;
          // CRITICAL FIX (Section 4.3 #4): Empty restart_conditions NEVER implies resolved!
          // Only mark resolved/abandoned when explicitly chosen (and no concurrent newer evidence arrived).
          const nextStatus = concurrentNewer
            ? 'open'
            : (hasAbandon
              ? 'abandoned'
              : hasResolve
                ? 'resolved'
                : (hasWait || restartConds.length ? 'waiting' : 'open'));
          this.platform.cognitionStore.upsertOpenQuestion({
            id: liveQ.id,
            decision_impact: liveQ.decision_impact,
            evidence_version_processed: Math.max(liveQ.evidence_version_processed || 0, evidenceVersion),
            wait_reason: waitReason,
            restart_conditions: restartConds,
            ...(reactSources ? { reactivation_sources: reactSources } : {}),
            pending_reactivation_signals: concurrentNewer ? liveQ.pending_reactivation_signals : [],
            next_check_at: nextCheckAt,
            last_decision_id: decisionId,
            status: nextStatus,
            last_checked_at: nowIso,
          });
        }
      } else if (targetKind === 'cognitive_tension' && targetId) {
        const liveT = this.platform.field?.getTension?.(targetId) || record;
        if (liveT) {
          const liveEv = liveT.evidence_version || 1;
          const concurrentNewer = liveEv > evidenceVersion;
          if (!concurrentNewer && (hasAbandon || hasResolve) && !hasInvestigate) {
            try {
              this.platform.field.resolveTension(
                liveT.id,
                liveT.revision,
                actor,
                parsed.abandon_reason || parsed.conclusion || '反思判断已结案',
              );
            } catch {}
          } else {
            // Always pass nextCheckAt explicitly (including null) so expired next_check_at is cleared after re-check!
            this.platform.field.markConsidered(liveT.id, {
              processedEvidenceVersion: Math.max(liveT.processed_evidence_version || 0, evidenceVersion),
              waitReason,
              reactivationConditions: restartConds,
              ...(reactSources ? { reactivationSources: reactSources } : {}),
              nextCheckAt,
              clearPendingSignals: !concurrentNewer,
              nowMs,
            });
          }
        }
      } else if (targetKind === 'discovery_batch') {
        // If discovery left a future wait/observation condition, persist a real cognitive tension with processed_evidence_version: 1
        // so it waits cleanly for nextCheckAt or reactivation_sources instead of waking early on the next tick!
        if (hasWait && waitPayload && this.platform.field?.postTension) {
          try {
            const waitRoomId = roomId || waitPayload.target_room_id || (privateEvidenceRooms.size === 1 ? [...privateEvidenceRooms][0] : null);
            this.platform.field.postTension({
              domain: 'team.reflect',
              tension_type: 'cognitive',
              subject: `discovery:${waitPayload.subject || decisionId}`,
              summary: waitPayload.summary || parsed.conclusion || '主动发现留下的待观察事项',
              visibility: (waitRoomId || privateEvidenceRooms.size > 0) ? 'domain_private' : 'shared_signal',
              room_id: waitRoomId,
              processed_evidence_version: 1,
              wait_reason: waitReason,
              reactivation_conditions: restartConds,
              reactivation_sources: reactSources || [],
              ...(nextCheckAt ? { next_check_at: nextCheckAt } : {}),
              energy: 0.65,
              expires_in_hours: 168,
              now_ms: nowMs,
            }, actor);
          } catch {}
        }
      }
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

  async _runReflection({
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
    const bot = botId ? this.platform.store.get('platform-bots', botId) : null;
    const selection = this.resolveReflectionModel(bot, { preferHighCapability: true });
    if (!selection) {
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
      if (actionId) {
        this.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
          status: 'failed_retryable',
          retry_reason: 'reflection_model_unavailable',
          next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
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

    const activeMandates = (this.platform.cognitionStore?.listMandates?.({ status: 'active', room_id: roomId || null }) || []).map(m => ({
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
    const envBudget = this._buildCapabilitiesAndBudget(problemId, shadow);

    const inputPacket = {
      type: 'reflection_input',
      mode: shadow ? 'l4_shadow' : 'reflection',
      problem_id: problemId,
      kind,
      evidence_version: evidenceVersion,
      decision_to_change: record?.decision_impact || record?.summary || '',
      trigger_evidence: kind === 'cognitive_tension' ? (record?.evidence_refs || []) : (record?.evidence_refs || record?.related_case_ids || []),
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
    let executedToolCallIds = new Set();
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
      parsed = extractJsonObject(auxRes.text || '');
      lease.finish({ outcome: parsed ? 'complete' : 'unparseable', tokens: totalTokens });
    } catch (error) {
      lease.finish({ outcome: controller.signal.aborted ? 'aborted' : 'failed', tokens: totalTokens });
      if (actionId) {
        this.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
          status: 'failed_retryable',
          retry_reason: controller.signal.aborted ? 'aborted' : 'reflection_error',
          last_error: error?.message || 'reflection_error',
          next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        });
      }
      throw error;
    }

    if (!parsed) {
      if (actionId) {
        this.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
          status: 'failed_retryable',
          retry_reason: 'unparseable_output',
          next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      return null;
    }

    // Re-check live abort, cancellation, and shadow toggle AFTER async model work finishes!
    if (controller.signal.aborted) return null;
    if (actionId) {
      const liveAct = this.platform.cognitionStore?.getFollowUpAction?.(actionId);
      if (liveAct && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(liveAct.status)) {
        return null;
      }
    }
    const effectiveShadow = Boolean(shadow || this.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true);

    const nowMs = Date.now();
    if (effectiveShadow) {
      const chosenActions = extractChosenActions(parsed);
      this.platform.cognitionStore?.recordDecision?.({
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

    const { decisionRec } = this._persistDecisionAndActions({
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
      this.platform.cognitionStore?.updateFollowUpAction?.(actionId, {
        status: 'completed',
        receipt_ref: decisionRec?.id ? { kind: 'decision', id: decisionRec.id } : null,
        outcome_summary: parsed.conclusion || '反思完成',
      });
    }

    return parsed;
  }

  async _runDiscovery({
    batchId,
    roomId,
    sinceIso,
    afterId = null,
    caseOffset = 0,
    triggerReason = 'idle_discovery',
    botId,
    controller,
    shadow = false,
    cooldownKey,
  }) {
    const bot = botId ? this.platform.store.get('platform-bots', botId) : null;
    const selection = this.resolveReflectionModel(bot, { preferHighCapability: true });
    if (!selection) {
      this.cooldownUntil.set(cooldownKey, Date.now() + 15 * 60_000);
      return null;
    }

    const nowMs = Date.now();
    const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'discovery_runtime' };
    const directory = this.platform.cognitionResolver?.buildDiscoveryDirectory?.({
      actor: bot ? { kind: 'bot', id: bot.id } : { kind: 'user', id: 'user' },
      roomId,
      sinceIso,
      afterId,
      caseOffset,
      includeLowEnergy: true,
      allowCrossRoom: !roomId,
      nowMs,
    });
    if (!directory) return null;

    const envBudget = this._buildCapabilitiesAndBudget(batchId, shadow);
    const inputPacket = {
      type: 'discovery_input',
      mode: shadow ? 'l4_shadow_discovery' : 'discovery',
      batch_id: batchId,
      trigger_reason: triggerReason,
      since: sinceIso || null,
      directory,
      ...envBudget,
    };

    const runId = randomUUID();
    const lease = this.platform.resources.acquire('models', {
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

    const modelSelection = bindModel(this.runtime.model, selection, 'reflection');
    const model = boundModel(this.runtime.model, modelSelection);
    let parsed = null;
    let totalTokens = null;
    let executedToolCallIds = new Set();
    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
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
      parsed = extractJsonObject(auxRes.text || '');
      lease.finish({ outcome: parsed ? 'complete' : 'unparseable', tokens: totalTokens });
    } catch (error) {
      lease.finish({ outcome: controller.signal.aborted ? 'aborted' : 'failed', tokens: totalTokens });
      throw error;
    }

    if (!parsed || controller.signal.aborted) return null;

    const effectiveShadow = Boolean(shadow || this.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true);
    const cursorKey = effectiveShadow ? `discovery_shadow:${roomId || 'global'}` : `discovery:${roomId || 'global'}`;
    const nextCaseOffset = directory.work_cases_catalog?.has_more ? directory.work_cases_catalog.next_offset : 0;
    const nextReviewedAt = directory.signals_has_more && directory.signals_cursor_at
      ? directory.signals_cursor_at
      : directory.as_of;
    const nextSignalId = directory.signals_has_more ? (directory.signals_cursor_id || null) : null;

    if (effectiveShadow) {
      const chosenActions = extractChosenActions(parsed);
      this.platform.cognitionStore?.recordDecision?.({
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
      this.platform.cognitionStore?.saveCursor?.(cursorKey, {
        last_reviewed_at: nextReviewedAt,
        last_signal_id: nextSignalId,
        case_offset: nextCaseOffset,
        last_batch_id: batchId,
      });
      return parsed;
    }

    // Persist decision & follow-ups BEFORE advancing formal discovery cursor!
    this._persistDecisionAndActions({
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
      nowMs: Date.now(),
    });

    this.platform.cognitionStore?.saveCursor?.(cursorKey, {
      last_reviewed_at: nextReviewedAt,
      last_signal_id: nextSignalId,
      case_offset: nextCaseOffset,
      last_batch_id: batchId,
    });
    return parsed;
  }

  async _runInvestigation({ action, botId, controller }) {
    const bot = botId ? this.platform.store.get('platform-bots', botId) : null;
    const selection = this.resolveReflectionModel(bot, { preferHighCapability: true });
    if (!selection) {
      this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'failed_retryable',
        retry_count: (action.retry_count || 0) + 1,
        retry_reason: 'investigation_model_unavailable',
        next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      return null;
    }

    // Re-read live target BEFORE running so v4 arriving while v3 was queued is immediately visible!
    let liveRecord = null;
    let liveEvidenceVersion = action.evidence_version || 1;
    if (action.target_kind === 'open_question' && action.target_id) {
      liveRecord = this.platform.store.get('open-questions', action.target_id) || null;
      liveEvidenceVersion = liveRecord?.evidence_version || liveEvidenceVersion;
    } else if (action.target_kind === 'cognitive_tension' && action.target_id) {
      liveRecord = this.platform.field?.getTension?.(action.target_id) || null;
      liveEvidenceVersion = liveRecord?.evidence_version || liveEvidenceVersion;
    }
    const newerEvidenceArrived = liveEvidenceVersion > (action.evidence_version || 1);
    const parentDecision = action.decision_id ? this.platform.cognitionStore?.getDecision?.(action.decision_id) : null;
    const actor = bot ? { kind: 'bot', id: bot.id } : { kind: 'platform', id: 'investigation_runtime' };
    const envBudget = this._buildCapabilitiesAndBudget(action.target_id || action.id, false);
    const activeMandates = (this.platform.cognitionStore?.listMandates?.({ status: 'active', room_id: action.room_id || null }) || []).map(m => ({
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

    this.platform.cognitionStore?.updateFollowUpAction?.(action.id, { status: 'running' });

    const runId = randomUUID();
    const lease = this.platform.resources.acquire('models', {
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

    const modelSelection = bindModel(this.runtime.model, selection, 'reflection');
    const model = boundModel(this.runtime.model, modelSelection);
    let parsed = null;
    let totalTokens = null;
    let executedToolCallIds = new Set();
    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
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
      this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'failed_retryable',
        retry_count: (action.retry_count || 0) + 1,
        retry_reason: controller.signal.aborted ? 'aborted' : 'investigation_error',
        last_error: error?.message || 'investigation_error',
        next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
      throw error;
    }

    if (!parsed) {
      this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'failed_retryable',
        retry_count: (action.retry_count || 0) + 1,
        retry_reason: 'unparseable_output',
        next_run_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      return null;
    }

    // Re-check live abort, cancellation, shadow toggle, stop_epoch & mandate validity AFTER async investigation completes!
    const nowMs = Date.now();
    if (controller.signal.aborted) return null;
    const liveAction = this.platform.cognitionStore?.getFollowUpAction?.(action.id);
    if (liveAction && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(liveAction.status)) {
      return null;
    }
    if (!action.mandate_id && this.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true) {
      this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
        status: 'pending',
        retry_reason: 'deferred_by_l4_shadow',
      });
      return parsed;
    }
    if (action.mandate_id) {
      const m = this.platform.cognitionStore?.getMandate?.(action.mandate_id);
      if (!m || m.status !== 'active' || (action.mandate_version != null && m.version !== action.mandate_version)) {
        this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
          status: 'cancelled',
          outcome_summary: '调查完成时关联常驻授权已暂停、撤销或变更，不推进后续动作',
        });
        return parsed;
      }
    }
    if (action.room_id) {
      const currentEpoch = this.platform.deliveries?.roomStopEpoch?.(action.room_id) ?? 0;
      if (currentEpoch > (action.stop_epoch ?? 0)) {
        this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
          status: 'cancelled',
          outcome_summary: '调查完成时该群已触发停止指令，保留历史记录但不推进动作',
        });
        return parsed;
      }
    }

    const { decisionRec } = this._persistDecisionAndActions({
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

    this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
      status: parsed.answered_by_newer_evidence ? 'superseded' : 'completed',
      receipt_ref: decisionRec?.id ? { kind: 'decision', id: decisionRec.id } : null,
      outcome_summary: parsed.conclusion || '调查已完成',
    });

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
