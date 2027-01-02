import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupLeadRole, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { listRoomWorkspaceDocs } from '../../../capabilities/platform/project-workspaces.mjs';
import { readHostProfile } from '../../../capabilities/memory/store.mjs';
import { supervisorRecords } from '../../../capabilities/platform/tension-supervisor.mjs';
import { taskRecords } from '../../../capabilities/platform/task-records.mjs';
import { getVisualShelfSummary } from '../../../capabilities/platform/visual-shelf.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { bindModel, boundModel } from '../agent/model.mjs';
import { contextTokens, textMessage } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';
import {
  adviceAddressesDirectionCheck,
  buildRelevantAdviceSig,
  captureRoomSnapshotCutoff,
  collectRoomUserSources,
  collectTaskDirectionEvidence,
  computeTaskLightweightSignatures,
  extractReferencedSessionIds,
  formatEvidenceRecord,
  hasNewUserSources,
  isEvidenceRefCheckedForTask,
  mergeOpenConcerns,
  normalizeOpenConcerns,
  resolveCitedUserSources,
  resolveRoomLeadId,
  runDirectionCheck,
  runUserObjectiveExtraction,
  selectTasksForDirectionCheck,
} from './tension-supervisor-objective.mjs';

const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
const INTERRUPTED_OP_STATUSES = new Set(['failed', 'stopped', 'timed_out', 'timeout', 'cancelled', 'quota_exhausted']);
const PUBLIC_CORRECTION_COOLDOWN_MS = 3 * 60_000;
const MAX_INLINE_MSG_CHARS = 12_000;
const MAX_INLINE_HANDOFFS_CHARS = 28_000;
const SUPERVISOR_MAX_TRACK_TURNS = 16;
const SUPERVISOR_MAX_TRACK_TOKENS = 72_000;
const SUPERVISOR_TRACK_IDLE_TTL_MS = 25 * 60_000;

const SUPERVISOR_DELTA_TRACKED_KEYS = [
  'review_scope',
  'dossier',
  'cited_user_sources',
  'frozen_direction_checks',
  'host_profile_ref',
  'tasks',
  'window_execution_summary',
  'handoffs',
  'session_timeline',
  'window_records',
  'user_directives_history',
  'user_directives_file',
  'completed_tasks_for_audit',
  'live_sessions',
  'idle_members',
  'member_other_room_sessions',
  'exclusive_resources',
  'blocking_proposals',
  'recent_failed_calls',
  'docs_status',
  'open_watches',
  'open_predictions',
  'open_predictions_total',
];

function supervisorFieldSignatureValue(key, val) {
  if (val === undefined) return 'UNDEF';
  if (key === 'dossier' && val && typeof val === 'object') {
    const { updated_at: _u, last_reviewed_seq: _s, ...stableDossier } = val;
    return JSON.stringify(stableDossier);
  }
  if (key === 'live_sessions' && Array.isArray(val)) {
    return JSON.stringify(val.map(s => {
      if (!s || typeof s !== 'object') return s;
      const { updated_at: _u, ...stableSession } = s;
      return stableSession;
    }));
  }
  return JSON.stringify(val);
}

function buildCompactSupervisorWireDelta(wireDelta, prevSigs) {
  const sigs = {};
  for (const k of SUPERVISOR_DELTA_TRACKED_KEYS) {
    sigs[k] = supervisorFieldSignatureValue(k, wireDelta[k]);
  }
  if (!prevSigs) return { payload: wireDelta, sigs };
  const compact = {
    type: 'tension_supervisor_delta',
    now: wireDelta.now,
    room_id: wireDelta.room_id,
    triggers: wireDelta.triggers,
    unchanged_fields_omitted: true,
  };
  for (const k of SUPERVISOR_DELTA_TRACKED_KEYS) {
    if (sigs[k] === prevSigs[k]) continue;
    if (wireDelta[k] !== undefined) compact[k] = wireDelta[k];
    else compact[k] = null;
  }
  return { payload: compact, sigs };
}

// Immutable system prompt shared across all rooms for high KV-Cache hit.
const SUPERVISOR_SYSTEM_PROMPT = [
  '你是 Summon Bot 平台托管、直属用户的「单群张力监制（Tension Supervisor）」——独立于被监督的项目执行团队，负责站在用户最终目标和时间尺度上独立审视整个项目是否真的在向终局逼近。',
  '你不是乙方项目经理，不背任何历史施工沉没成本，绝不写业务代码、绝不开写型工作会话、绝不直接修改正式任务表（`room-tasks`）、绝不绕过本群主控 Summon 去指挥专员，也绝不替用户拍板验收。',
  '',
  '## 平台固定的用户目标与独立方向核对结论（只读，无权改写）',
  '- `dossier.user_objective` 由平台从用户原件独立提取并维护（含 `end_use`、`refs`、`counterexample`、`limits`）；你只读参照，无权改写用户目标。`counterexample` 仅作核对参照，不是必测项、禁止路线或额外打磨要求。',
  '- 若快照附带 `frozen_direction_checks`（含本轮独立核对结论或账本中尚未送达的有效 `correct` 结论），**你必须遵守其 `verdict`，绝不可改写或因当前派工合理而忽略方向纠偏**：',
  '  - `ok`：当前路径成立或正在做合理的局部工作 -> 照常检查进度、闲置资源和机会成本。',
  '  - `wait`：关键证据、条件或授权未明 -> 保留待核项；可继续其他工作，不因缺证直接判失败。',
  '  - `correct`：替代品被签收，或偏离目的的做法正在扩大 -> **必须**通过 `lead_advice`（显式设置 `"advice_kind":"direction"`，绑定对应 `task_id`，并**原样沿用**该条 `frozen_direction_checks` 的 `problem_key`）向本群 Summon 优先说明：保留什么已成立的局部工作、撤回哪项认定或调整哪项投入、下一步最小验证。**可以明确维持现有人员分工**，绝不因为当前派工合理就静默放过错误签收或偏航扩大。',
  '- **严格区分方向纠偏与普通调度**：只有匹配有效独立 `correct` 的 `task_id` 和 `problem_key` 时，平台才按方向纠偏处理；其余资源、补岗、改派、定约或中断续接建议一律使用 `"advice_kind":"dispatch"`，切勿将普通建议标为 `"direction"`。',
  '- **内部交接暴露新方向疑点**：若某任务本轮未做独立方向核对，但你在 `handoffs` / `window_records` 的内部交接中发现了新的偏航或误签疑点，在 `direction_recheck_requests` 中给出该 `task_id`、相关 `evidence_refs` 和 `reason`，由平台入队交独立方向核对判断；绝不要把复查信号塞进 `open_concerns`，也不要自行发 `"advice_kind":"direction"`。',
  '',
  '## 调度比较：交接之后发生了什么、继续与调整的机会成本',
  '1. **按独立交接逐条核对现状**：结合 `handoffs`（含 `mentions`、`directed`、已知 `acks`、`reply_to`、`direct_reply_refs`、问题卡 `prompt` 与 `referenced_session_ids`）、`session_timeline`（按 `session_id` 去重、按实际操作时间排列的会话启动/完成/中断与续接记录）、`window_execution_summary`、`live_sessions`、`exclusive_resources` 与各阶段 `steps[].status_changed_at` / `minutes_in_status` / `last_outcome` 判断真实推进：',
  '   - **回复或收到（`acks`）只证明沟通发生，不证明已开工或解决**。',
  '   - **按实际操作时间看先后，优先核对原会话（`session_id` 与运行状态）**；原会话已恢复运行时不要重复追问续接，若恢复后再次中断仍须核实续接。',
  '   - **角色的其他会话或任务不代表本项交接已接手**；看不到操作记录标未知，不凭空判失败。',
  '   - **已明确中断且未见恢复时**，建议先核实当前状态，再续接未完成部分。',
  '2. **只填两个临时比较字段（`allocation`）**：',
  '   - `allocation.alternative`：在同样授权、设备、人手和依赖下可行的替代安排，计入切换、返工和沟通成本；无更优可行方案则填 `null`。',
  '   - `allocation.uncovered_by_handoff`：**按独立交接分列**还需主控做的决定数组（无缺口返回 `[]`），绝不因为某一项更显眼而漏掉另一条并行工作线的缺口。',
  '   - 用 `ledger_summary` 记录维持的收益、会推迟什么、当前决定和下次预期（全局周期巡检时平台单独保留为 `last_periodic_summary` 供下轮对照）。',
  '3. **无净收益就静默，并行缺口合成一条建议**：耗时较长或有空闲成员本身不能强制换线；没有未覆盖净收益且无有效 `correct` 纠偏时，`lead_advice` 必须为 `null`（`verdict: "ok"`）。若存在多条可并行解决的独立缺口，合成一条 `lead_advice`，并在 `lead_advice.items` 中分列各独立动作（附各自 `task_id` / `step_id` / `target_bot_id` / `session_id` / `handoff_ref` / `action_kind`），以便平台在发送前如发现原会话已续上时仅撤掉该项并保留其余未解决项。',
  '',
  '## 你的工作方式与严格边界',
  '- **按需下钻原件**：已完成阶段默认给出状态、成果与证据引用；发现疑点时用只读工具（`read` / `find` / `inspect_visual` / `web_search` / 只读 `exec`）核查对应原消息、截图或文档原件。无任务 ID 的群级派工保留在 `handoffs` 中，可指出关联，不可强行按时间归属。',
  '- **只挂主线时间预期（`watches` 仅限 `kind:"time"`）**：仅在需要约定早于或独立于常规周期的**核心用户能力预期**（`expected_outcome`）复查时设置 `time` watch，严禁对单次代码复核、局部小修或具体操作挂 watch。',
  '- **记录主线可验证进展（`main_outcome_updates`）**：只有当本轮确认某个任务或具体阶段（可附 `step_id`）在**核心用户能力**上取得了更新的可验证实质进展时，才输出 `main_outcome_updates`；心跳、内部交接、重读旧消息、转派或改备注绝不刷新成果时间，任务级交包也不要盲目分摊给未出成果的其他阶段。',
  '- **唯一纠偏出口：只找本群 Summon（`lead_advice`）**：平台经内部事件 `enqueueStewardEvent` 定向送达本群 Summon，主控决定是否执行，无需另交回执，下轮直接看实际开工与结果。',
  '- **一般关注项按标识增量维护与真实关闭**：`open_concerns` 仅增量维护一般调度/资源风险（更新既有项时原样回传其 `id` 或 `problem_key`；省略或返回 `[]` 均保留未结项；方向项由独立核对维护）。`resolved_concerns` **只关闭** `dossier.open_concerns` 中已存在的未结一般项，必须给出原 `id`（或 `problem_key`）及 `evidence_refs` 解决依据；已关闭项不重复关闭，如有新反证可在 `open_concerns` 重开。',
  '- **不直写正式任务**：如发现已否决的技术路线，记在你的 `rejected_routes` 账本中并在 `lead_advice` 建议给 Summon，由 Summon 决定是否写入正式任务（暂时延后的体验项绝不要记成否决路线）。',
  '- **主群用户直接交互（`from_hub: true`）**：若本次触发来自用户在 `Summon` 主群的直接批示、查询或策略卡回复，填写简明 `hub_reply` 给用户明确回执；若用户无歧义地选定了 `model_policy` 策略卡的 `allowed_policy_actions` 之一，填写 `model_policy_decisions`（有歧义则省略并在 `hub_reply` 澄清）。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释）',
  '{',
  '  "verdict": "ok" | "correct" | "wait" | "replied_hub",',
  '  "allocation": {',
  '    "alternative": null | "在同样授权、设备、人手和依赖下可行的替代安排及切换/返工/沟通成本（无则null）",',
  '    "uncovered_by_handoff": [{"handoff_ref":"<#原交接序号或议题>","task_id":"<可选任务ID>","session_id":"<可选中断待核实的原会话ID>","target_bot_id":"<可选相关成员bot_id>","action_kind":"resume_interrupted"|"dispatch"|"decision","needed_decision":"<该条独立交接还需主控做出的具体决定>"}]',
  '  },',
  '  "ledger_summary": "一句话账本摘要（<=220字；全局周期巡检时写清维持的收益、会推迟什么、当前决定与下次预期）",',
  '  "open_concerns": [{"id":"<更新既有一般项时原样回传原id，新建省略>","task_id":"<可选任务ID>","problem_key":"<稳定短key>","summary":"<一般调度/资源风险说明>","evidence_refs":["#原件引用"]}],',
  '  "resolved_concerns": [{"id":"<待关闭既有一般项的原id>","problem_key":"<或原problem_key>","task_id":"<可选任务ID>","evidence_refs":["#证明已解决的原件引用"],"reason":"<简述解决依据>"}],',
  '  "direction_recheck_requests": [{"task_id":"<8位或完整task_id>","evidence_refs":["#仅在内部交接暴露新疑点的原件引用"],"reason":"<偏航或误签疑点说明>"}],',
  '  "main_outcome_updates": [{"task_id":"<8位或完整task_id>","step_id":"<可选阶段id>","outcome":"<本轮证实的核心用户能力进展>","source":"<结构化证据ID,如#消息序号、消息ID或产物result_id>"}],',
  '  "lead_advice": null | {"text":"简明直给给本群Summon的内部建议（方向纠偏写清保留什么、撤回哪项认定或调整哪项投入、下一步最小验证；调度建议可将可并行解决的独立缺口合并为一条）","advice_kind":"direction"|"dispatch","task_id":"<可选8位或完整task_id>","step_id":"<可选阶段id>","target_bot_id":"<可选相关成员bot_id>","session_id":"<可选涉及核实/续接的原会话ID>","problem_key":"<短锚点key；方向纠偏必须原样沿用frozen_direction_checks的problem_key>","items":[{"text":"<单条独立动作建议>","handoff_ref":"<可选>","task_id":"<可选>","step_id":"<可选>","target_bot_id":"<可选>","session_id":"<可选>","action_kind":"resume_interrupted"|"dispatch"|"decision"}]},',
  '  "hub_reply": null | {"title":"<回复标题>","summary":"<仅from_hub触发时回复用户在Summon主群的交代或汇报账本>"},',
  '  "model_policy_decisions": [{"lease_key":"<严格等于hub_decision_reply的policy_lease_key>","action":"<严格属于allowed_policy_actions>"}],',
  '  "watches": [{"key":"<稳定短key>","kind":"time","task_id":"<可选>","next_check_at":"<ISO时间>","reason":"<复查目的>","expected_outcome":"<预期缩短哪项核心目标缺口>"}],',
  '  "predictions": [{"id":"<回填开放旧预测时传原id,新建省略>","hypothesis":"<可证伪预期>","falsifier":"<什么事实会推翻它>","status":"open"|"confirmed"|"falsified","observed_outcome":"<实测结果>","decision_change":"<改变了什么决策>"}],',
  '  "rejected_routes": [{"route":"<真正否决的技术路线>","scope":"<适用范围>","reason":"<否决原因>","reconsider_if":"<重评条件>","task_id":"<可选>"}],',
  '  "audited_tasks": [{"task_id":"<本轮终审的已完成任务ID>","goal_revision":1,"verdict":"ok"|"correct"|"wait","note":"<简述核查结论>"}],',
  '  "trigger_doc_sync": null | {"reason":"<发现docs/CURRENT.md严重滞后时的原因>"},',
  '  "next_check_at": null | "<ISO时间，仅在需要明确定时复查主线进展时填写>",',
  '  "next_check_reason": null | "<定时复查原因>"',
  '}',
].join('\n');

function safeReadCurrentDocSummary(roomWorkspacePath) {
  if (!roomWorkspacePath) return { exists: false };
  const filePath = join(roomWorkspacePath, 'docs', 'CURRENT.md');
  if (!existsSync(filePath)) return { exists: false, path: 'docs/CURRENT.md' };
  try {
    const st = statSync(filePath);
    const raw = readFileSync(filePath, 'utf8');
    return {
      exists: true,
      path: 'docs/CURRENT.md',
      size_bytes: st.size,
      updated_at: st.mtime.toISOString(),
      lines: raw.split(/\r?\n/).length,
      ...(raw.length <= 2400 ? { content: raw } : {}),
      read_handle: { ref: { kind: 'workspace_file', path: 'docs/CURRENT.md' } },
    };
  } catch {
    return { exists: false, path: 'docs/CURRENT.md' };
  }
}

function spillLargeMessageText(dataRoot, msgId, field, raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return {};
  if (value.length <= MAX_INLINE_MSG_CHARS || !dataRoot) return { [field]: value };
  try {
    const dir = join(dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `sup-msg-${String(msgId || 'm').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)}-${field}.txt`);
    writeFileSync(target, value, 'utf8');
    return {
      [`${field}_file`]: target,
      [`${field}_total_chars`]: value.length,
    };
  } catch {
    return { [field]: value };
  }
}

function resolveBotIdInRoom(platform, room, rawTarget) {
  const members = Array.isArray(room?.members) ? room.members.filter(id => id && id !== 'user') : [];
  if (!members.length) return null;
  const leadId = room.lead_bot_id && members.includes(room.lead_bot_id)
    ? room.lead_bot_id
    : members.find(id => platform.store.get('platform-bots', id)?.built_in_role?.id === groupLeadRole) || members[0];
  const raw = String(rawTarget || '').trim();
  if (!raw) return leadId;
  if (members.includes(raw)) return raw;
  const lower = raw.toLowerCase();
  for (const id of members) {
    if (id.toLowerCase().startsWith(lower)) return id;
    const bot = platform.store.get('platform-bots', id);
    const name = String(bot?.name || '').trim().toLowerCase();
    if (name && (name === lower || name.includes(lower) || lower.includes(name))) return id;
  }
  return leadId;
}

// Strict in-room task resolver supporting both full task ID and 8-char prefix (optionally allowing completed audit tasks!)
function resolveLiveTaskInRoom(platform, roomId, rawTaskId, { allowCompletedIds = null } = {}) {
  if (!rawTaskId || !roomId) return null;
  const clean = String(rawTaskId).trim();
  if (!clean) return null;
  const isAllowedCompleted = id => Boolean(allowCompletedIds && allowCompletedIds.has(id));
  const roomTasks = (platform.tasks?.rawForRoom?.(roomId) || [])
    .filter(t => t && (['active', 'waiting'].includes(t.status) || (t.status === 'completed' && isAllowedCompleted(t.id))));
  const exact = roomTasks.find(t => t.id === clean);
  if (exact) return exact;
  const lower = clean.toLowerCase();
  const prefixMatches = roomTasks.filter(t => String(t.id).toLowerCase().startsWith(lower));
  return prefixMatches.length === 1 ? prefixMatches[0] : null;
}

function queryRoomWindowExecutionSummary(store, platform, roomId, windowStartMs, windowEndMs) {
  const windowMinutes = Math.max(0, Math.round((windowEndMs - windowStartMs) / 60_000));
  const windowStartIso = new Date(windowStartMs).toISOString();
  const windowEndIso = new Date(windowEndMs).toISOString();
  const empty = {
    window_start: windowStartIso,
    window_end: windowEndIso,
    window_minutes: windowMinutes,
    items: [],
  };
  if (!roomId || !store?.db || !(windowEndMs > windowStartMs)) return empty;
  try {
    // Project only lightweight scalar fields in SQLite instead of parsing full session/operation JSON blobs.
    const sessRows = store.db.prepare(`
      SELECT
        id,
        json_extract(data,'$.task_id') AS task_id,
        json_extract(data,'$.access') AS access,
        json_extract(data,'$.sandbox') AS sandbox,
        json_extract(data,'$.execution_actor.id') AS actor_id,
        json_extract(data,'$.owner.id') AS owner_id,
        json_extract(data,'$.status') AS status,
        json_extract(data,'$.work_summary') AS work_summary,
        json_extract(data,'$.created_at') AS created_at
      FROM records
      WHERE kind='platform-sessions'
        AND (json_extract(data,'$.origin_room.id')=?
          OR (json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?))
    `).all(roomId, roomId);
    if (!sessRows.length) return empty;
    const sessionById = new Map();
    for (const s of sessRows) {
      if (s?.id) sessionById.set(s.id, s);
    }
    const sessionIds = [...sessionById.keys()];
    if (!sessionIds.length) return empty;
    const placeholders = sessionIds.map(() => '?').join(',');
    const opRows = store.db.prepare(`
      SELECT
        json_extract(data,'$.session_id') AS session_id,
        json_extract(data,'$.status') AS status,
        json_extract(data,'$.started_at') AS started_at,
        json_extract(data,'$.created_at') AS created_at,
        json_extract(data,'$.finished_at') AS finished_at,
        updated_at
      FROM records
      WHERE kind='session-operations'
        AND json_extract(data,'$.session_id') IN (${placeholders})
        AND (COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) IS NULL
          OR COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) < ?)
        AND (json_extract(data,'$.finished_at') IS NULL
          OR json_extract(data,'$.finished_at') >= ?)
      ORDER BY COALESCE(json_extract(data,'$.started_at'), updated_at) ASC, rowid ASC
    `).all(...sessionIds, windowEndIso, windowStartIso);
    const groups = new Map();
    const maxWindowMs = Math.max(0, windowEndMs - windowStartMs);
    for (const op of opRows) {
      const session = op?.session_id ? sessionById.get(op.session_id) : null;
      if (!session) continue;
      const rawStart = Date.parse(op.started_at || op.created_at || op.updated_at || session.created_at || '');
      if (!Number.isFinite(rawStart)) continue;
      const isOngoing = !op.finished_at && LIVE_SESSION_STATUSES.has(op.status);
      const rawEnd = op.finished_at
        ? Date.parse(op.finished_at)
        : (isOngoing ? windowEndMs : (Date.parse(op.updated_at || '') || rawStart));
      if (!Number.isFinite(rawEnd)) continue;
      const opEndMs = Math.max(rawStart, rawEnd);
      // Include operations overlapping [windowStartMs, windowEndMs), including zero-duration instant ops inside the window.
      const overlaps = (rawStart < windowEndMs && opEndMs > windowStartMs)
        || (rawStart === opEndMs && rawStart >= windowStartMs && rawStart < windowEndMs);
      if (!overlaps) continue;
      const clippedMs = Math.max(0, Math.min(opEndMs, windowEndMs) - Math.max(rawStart, windowStartMs));
      const botId = session.actor_id || session.owner_id || null;
      const access = (session.access === 'read' || session.sandbox === 'read-only') ? 'read' : 'write';
      const taskId = session.task_id || null;
      const key = `${botId || ''}::${taskId || ''}::${access}`;
      let entry = groups.get(key);
      if (!entry) {
        entry = {
          bot_id: botId,
          bot_name: botId ? (platform?.actorLabel?.(botId) || botId) : null,
          task_id: taskId,
          access,
          ops_count: 0,
          _observed_ms: 0,
          _latest_ms: -1,
          latest_status: op.status || session.status || null,
          work_summary: session.work_summary || null,
          session_ids: [],
        };
        groups.set(key, entry);
      }
      entry.ops_count += 1;
      entry._observed_ms = Math.min(maxWindowMs, entry._observed_ms + clippedMs);
      if (opEndMs >= entry._latest_ms) {
        entry._latest_ms = opEndMs;
        entry.latest_status = op.status || session.status || entry.latest_status;
        if (session.work_summary) entry.work_summary = session.work_summary;
      }
      if (!entry.session_ids.includes(session.id) && entry.session_ids.length < 6) {
        entry.session_ids.push(session.id);
      }
    }
    const items = [...groups.values()]
      .sort((a, b) => {
        if (a.access !== b.access) return a.access === 'write' ? -1 : 1;
        return b._observed_ms - a._observed_ms || b.ops_count - a.ops_count;
      })
      .map(({ _observed_ms, _latest_ms, ...rest }) => ({
        ...rest,
        observed_minutes: _observed_ms >= 60_000
          ? Math.round(_observed_ms / 60_000)
          : (_observed_ms > 0 ? Math.round((_observed_ms / 60_000) * 10) / 10 : 0),
      }));
    return { ...empty, items };
  } catch {
    return empty;
  }
}

function queryRoomOpenPredictions(store, roomId, limit = 16) {
  if (!roomId || !store?.db) return { items: [], total: 0 };
  try {
    const countRow = store.db.prepare(`
      SELECT COUNT(*) AS cnt FROM records
      WHERE kind='cognition-decisions'
        AND json_extract(data,'$.room_id')=?
        AND json_extract(data,'$.decision_type')='supervisor_prediction'
        AND json_extract(data,'$.prediction_status')='open'
    `).get(roomId);
    const rows = store.db.prepare(`
      SELECT data FROM records
      WHERE kind='cognition-decisions'
        AND json_extract(data,'$.room_id')=?
        AND json_extract(data,'$.decision_type')='supervisor_prediction'
        AND json_extract(data,'$.prediction_status')='open'
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(roomId, limit);
    return {
      total: Number(countRow?.cnt) || rows.length,
      items: rows.map(row => {
        const d = JSON.parse(row.data);
        return { id: d.id, hypothesis: d.hypothesis, falsifier: d.falsifier, created_at: d.created_at };
      }),
    };
  } catch {
    return { items: [], total: 0 };
  }
}

function queryRoomBlockingProposals(store, roomId, liveStopEpoch = 0) {
  if (!roomId || !store?.db) return [];
  try {
    const rows = store.db.prepare(`
      SELECT data FROM records
      WHERE kind='cognition-decisions'
        AND json_extract(data,'$.room_id')=?
        AND json_extract(data,'$.decision_type')='proposal'
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 30
    `).all(roomId);
    const out = [];
    for (const row of rows) {
      const p = JSON.parse(row.data);
      if (Number.isSafeInteger(p.stop_epoch) && p.stop_epoch < liveStopEpoch) continue;
      const isDiscussOnly = p.original_user_request?.authorization_scope === 'discuss_only' && !p.user_approved_execution;
      const isBlockedStatus = p.proposal_status === 'contested' || p.proposal_status === 'rejected';
      if (!isDiscussOnly && !isBlockedStatus) continue;
      out.push({
        id: p.id,
        goal_id: p.goal_id || null,
        status: p.proposal_status || null,
        authorization_scope: p.original_user_request?.authorization_scope || null,
        summary: String(p.ai_introduced_choice || p.chosen_option || '').slice(0, 180),
        created_at: p.created_at || null,
      });
      if (out.length >= 10) break;
    }
    return out;
  } catch {
    return [];
  }
}

function queryRoomRecentFailedCalls(store, roomId, sinceIso, limit = 8) {
  if (!roomId || !store?.db) return [];
  try {
    const convRows = store.db.prepare(`
      SELECT id FROM records
      WHERE kind='platform-conversations'
        AND json_extract(data,'$.space.kind')='room'
        AND json_extract(data,'$.space.id')=?
    `).all(roomId);
    const convIds = convRows.map(r => r.id).filter(Boolean);
    if (!convIds.length) return [];
    const placeholders = convIds.map(() => '?').join(',');
    const rows = store.db.prepare(`
      SELECT updated_at, data FROM records
      WHERE kind='platform-calls'
        AND updated_at >= ?
        AND json_extract(data,'$.status')='failed'
        AND json_extract(data,'$.origin.conversation_id') IN (${placeholders})
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 40
    `).all(sinceIso, ...convIds);
    const grouped = new Map();
    for (const row of rows) {
      const c = JSON.parse(row.data);
      const code = String(c.result?.code || c.error?.code || 'failed');
      const errMsg = String(c.result?.error || (typeof c.error === 'string' ? c.error : c.error?.message) || '').slice(0, 220);
      const key = `${c.tool || 'tool'}|${code}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count++;
      } else {
        grouped.set(key, {
          tool: c.tool || 'tool',
          code,
          count: 1,
          sample_error: errMsg,
          last_at: row.updated_at || null,
        });
      }
    }
    return [...grouped.values()].slice(0, limit);
  } catch {
    return [];
  }
}

function activeExecutionPreferences(prefs, nowMs = Date.now()) {
  if (!prefs || typeof prefs !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(prefs)) {
    if (!v || typeof v !== 'object') continue;
    const expMs = v.expires_at ? Date.parse(v.expires_at) : NaN;
    if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

function hasNewHubDirectiveSince(store, supSvc, roomId, cutoffSeq, cutoffIso, snapshotLedgerDirIds = null) {
  if (!roomId) return false;
  try {
    // 1. Check live persisted ledger.user_directives (covers instruct_supervisor and Hub card replies written after snapshot).
    const liveRec = supSvc?.getRecord?.(roomId) || null;
    const liveDirs = Array.isArray(liveRec?.ledger?.user_directives) ? liveRec.ledger.user_directives : [];
    for (let i = 0; i < liveDirs.length; i++) {
      const d = liveDirs[i];
      if (!d || typeof d !== 'object') continue;
      if (cutoffIso && d.at && d.at > cutoffIso) return true;
      if (snapshotLedgerDirIds) {
        const key = d.id || (d.message_id ? `hub_msg:${d.message_id}` : `hub_dir:${d.at || i}:${i}`);
        if (!snapshotLedgerDirIds.has(key)) return true;
      }
    }
    // 2. Also check raw Hub user card replies in SQLite arriving after cutoffSeq.
    if (store?.db) {
      const hubRows = store.db.prepare(`
        SELECT rowid AS sequence, data FROM records
        WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND json_extract(data,'$.senderId')='user'
          AND json_extract(data,'$.replyTo') IS NOT NULL
          AND rowid > ?
        ORDER BY rowid ASC
      `).all(summonHubRoomId, Number(cutoffSeq) || 0);
      if (hubRows.length) {
        const parentStmt = store.db.prepare(`SELECT data FROM records WHERE kind='messages' AND id=?`);
        for (const row of hubRows) {
          let m;
          try { m = JSON.parse(row.data); } catch { continue; }
          if (!m || m.excludeFromContext || m.delegatedBy || !m.replyTo) continue;
          const pRow = parentStmt.get(m.replyTo);
          if (!pRow) continue;
          let parent;
          try { parent = JSON.parse(pRow.data); } catch { continue; }
          const targetRoom = parent?.card?.supervisor_room_id || parent?.card?.source_room_id || null;
          if (targetRoom === roomId && parent?.card?.decision_kind !== 'model_policy') return true;
        }
      }
    }
  } catch {}
  return false;
}

function hasDirectionStageStatusChanged(prevTaskSnap, liveTask) {
  if (!prevTaskSnap || !Array.isArray(liveTask?.steps)) return null;
  for (const s of liveTask.steps) {
    if (!s?.id) continue;
    const ps = prevTaskSnap.steps?.[s.id];
    if (ps && ps.status !== s.status) {
      return `step_status_changed:${s.id}`;
    }
  }
  return null;
}

function spillJsonlRecords(dataRoot, filename, records) {
  if (!dataRoot || !Array.isArray(records) || !records.length) return null;
  try {
    const dir = join(dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const safeName = String(filename).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const filePath = join(dir, safeName);
    const fullText = records.map(r => JSON.stringify(r)).join('\n');
    writeFileSync(filePath, fullText, 'utf8');
    let lines = 1;
    for (let i = 0; i < fullText.length; i++) if (fullText.charCodeAt(i) === 10) lines++;
    return { file_path: filePath, total_records: records.length, total_chars: fullText.length, total_lines: lines };
  } catch {
    return null;
  }
}

function collectRoomHandoffsAndExecution({
  platform,
  room,
  roomId,
  liveTasks = [],
  cutoffSeq,
  cutoffIso,
  windowStartMs,
  windowEndMs,
}) {
  const store = platform.store;
  const dataRoot = platform.dataRoot || null;
  const roomLeadId = resolveRoomLeadId(platform, room);
  const windowStartIso = new Date(windowStartMs).toISOString();
  const empty = {
    handoffs: [],
    session_timeline: [],
    window_records: [],
    latestOpBySession: {},
    latestInterruptedOpByTask: new Map(),
    latestInterruptedOpBySession: new Map(),
    latestRoomLeadDispatchSeq: 0,
    roomLeadId,
    roomSessionIds: new Set(),
  };
  if (!store?.db || !roomId) return empty;

  // 1. Load lightweight session metadata for this room.
  const sessionById = new Map();
  const roomSessionIds = new Set();
  try {
    const sessRows = store.db.prepare(`
      SELECT
        id,
        json_extract(data,'$.task_id') AS task_id,
        json_extract(data,'$.access') AS access,
        json_extract(data,'$.sandbox') AS sandbox,
        json_extract(data,'$.execution_actor.id') AS actor_id,
        json_extract(data,'$.owner.id') AS owner_id,
        json_extract(data,'$.status') AS status,
        json_extract(data,'$.work_summary') AS work_summary,
        json_extract(data,'$.exclusive_resource') AS exclusive_resource,
        json_extract(data,'$.can_continue') AS can_continue,
        json_extract(data,'$.latest_call_id') AS latest_call_id,
        json_extract(data,'$.created_at') AS created_at,
        json_extract(data,'$.updated_at') AS updated_at
      FROM records
      WHERE kind='platform-sessions'
        AND (json_extract(data,'$.origin_room.id')=?
          OR (json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?))
    `).all(roomId, roomId);
    for (const s of sessRows) {
      if (!s?.id) continue;
      roomSessionIds.add(s.id);
      sessionById.set(s.id, s);
    }
  } catch {}

  // 2. Collect answered prompt IDs up to cutoffSeq so open question cards are accurately identified.
  const answeredPromptIds = new Set();
  try {
    const respRows = store.db.prepare(`
      SELECT json_extract(data,'$.promptResponse.prompt_message_id') AS pid
      FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND rowid <= ?
        AND json_extract(data,'$.promptResponse.prompt_message_id') IS NOT NULL
    `).all(roomId, cutoffSeq);
    for (const r of respRows) {
      if (typeof r?.pid === 'string' && r.pid) answeredPromptIds.add(r.pid);
    }
  } catch {}

  // 3. Collect window team/system messages + cross-window still-relevant lead dispatches (per recipient & referenced session) + open prompt cards.
  const msgById = new Map();
  const addRawRow = (row, { isCrossWindow = false } = {}) => {
    if (!row?.data) return null;
    let m;
    try { m = JSON.parse(row.data); } catch { return null; }
    if (!m || !m.id || m.excludeFromContext || m.senderId === 'user') return null;
    const msgAt = m.createdAt || row.created_at || '';
    if (msgAt && msgAt > cutoffIso) return null;
    if (msgById.has(m.id)) return msgById.get(m.id);
    const entry = { row, m, seq: Number(row.sequence) || 0, at: msgAt, isCrossWindow };
    msgById.set(m.id, entry);
    return entry;
  };

  let latestRoomLeadDispatchSeq = 0;
  try {
    const windowQueryStartIso = new Date(Math.max(0, windowStartMs - 5 * 60_000)).toISOString();
    const winRows = store.db.prepare(`
      SELECT rowid AS sequence, created_at, data FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND rowid <= ?
        AND created_at >= ?
      ORDER BY rowid ASC
    `).all(roomId, cutoffSeq, windowQueryStartIso);
    for (const row of winRows) {
      let m;
      try { m = JSON.parse(row.data); } catch { continue; }
      if (!m || m.excludeFromContext || m.senderId === 'user') continue;
      const msgAt = m.createdAt || row.created_at || '';
      if (msgAt && msgAt <= windowStartIso) continue;
      if (msgAt && msgAt > cutoffIso) continue;
      addRawRow(row, { isCrossWindow: false });
    }
  } catch {}

  // Keep the latest cross-window lead dispatch per independent workstream (task/room x recipient & referenced session)
  // so parallel dispatches inside the same task never evict each other across windows.
  const liveTaskIds = new Set(liveTasks.map(t => t.id));
  const earliestLiveTaskMs = liveTasks.reduce((min, t) => {
    const ms = Date.parse(t.created_at || '');
    return Number.isFinite(ms) && ms > 0 ? Math.min(min, ms) : min;
  }, windowEndMs);
  const crossWindowFloorIso = new Date(Math.max(
    windowEndMs - 24 * 3_600_000,
    Math.min(earliestLiveTaskMs, windowEndMs - 6 * 3_600_000),
  )).toISOString();

  if (roomLeadId) {
    try {
      const leadRows = store.db.prepare(`
        SELECT rowid AS sequence, created_at, data FROM records
        WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND json_extract(data,'$.senderId')=?
          AND rowid <= ?
          AND created_at >= ?
        ORDER BY rowid DESC
      `).all(roomId, roomLeadId, cutoffSeq, crossWindowFloorIso);
      const seenWorkstreamKeys = new Set();
      for (const row of leadRows) {
        let m;
        try { m = JSON.parse(row.data); } catch { continue; }
        if (!m || m.excludeFromContext) continue;
        const msgAt = m.createdAt || row.created_at || '';
        if (msgAt && msgAt > cutoffIso) continue;
        const mentions = Array.isArray(m.mentions) ? m.mentions.filter(id => id && id !== 'user' && id !== roomLeadId) : [];
        const refSids = extractReferencedSessionIds(m, roomSessionIds);
        const isDispatch = m.directed === true || mentions.length > 0 || refSids.length > 0;
        if (!isDispatch) continue;
        const seq = Number(row.sequence) || 0;
        if (!m.taskId && seq > latestRoomLeadDispatchSeq) latestRoomLeadDispatchSeq = seq;
        if (m.taskId && !liveTaskIds.has(m.taskId)) continue;
        const taskScope = m.taskId || 'room';
        const keys = [
          ...mentions.map(botId => `${taskScope}:to:${botId}`),
          ...refSids.map(sid => `${taskScope}:sess:${sid}`),
        ];
        if (!keys.length) keys.push(`${taskScope}:general`);
        const coversNewWorkstream = keys.some(k => !seenWorkstreamKeys.has(k));
        if (!coversNewWorkstream) continue;
        for (const k of keys) seenWorkstreamKeys.add(k);
        if (!msgById.has(m.id)) {
          addRawRow(row, { isCrossWindow: Boolean(msgAt && msgAt <= windowStartIso) });
        }
      }
    } catch {}
  }

  // Open (unanswered) question cards up to cutoffSeq.
  try {
    const promptRows = store.db.prepare(`
      SELECT rowid AS sequence, created_at, data FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND rowid <= ?
        AND json_extract(data,'$.prompt') IS NOT NULL
      ORDER BY rowid DESC
      LIMIT 12
    `).all(roomId, cutoffSeq);
    for (const row of promptRows) {
      let m;
      try { m = JSON.parse(row.data); } catch { continue; }
      if (!m || m.excludeFromContext || m.senderId === 'user' || answeredPromptIds.has(m.id)) continue;
      const msgAt = m.createdAt || row.created_at || '';
      if (msgAt && msgAt > cutoffIso) continue;
      if (!msgById.has(m.id)) addRawRow(row, { isCrossWindow: Boolean(msgAt && msgAt <= windowStartIso) });
    }
  } catch {}

  const orderedEntries = [...msgById.values()].sort((a, b) => a.seq - b.seq);
  const projectedEntries = orderedEntries.map(entry => ({
    ...entry,
    proj: formatEvidenceRecord(entry.row, entry.m, platform, dataRoot, { cutoffIso, roomSessionIds }),
  }));

  // Index ONLY exact reply_to links (never inferring replies from shared task_id!), and track per-session / per-bot
  // earliest handoff anchors so session_timeline projects only relevant operations rather than a session's entire history.
  const directRepliesByParentId = new Map();
  const allReferencedSessions = new Set();
  const earliestHandoffAtBySession = new Map();
  const earliestHandoffAtByBot = new Map();
  const recordEarlier = (map, key, iso) => {
    if (!key || !iso) return;
    const prev = map.get(key);
    if (!prev || iso < prev) map.set(key, iso);
  };
  let earliestRelevantMs = windowStartMs;
  for (const item of projectedEntries) {
    if (item.proj.reply_to) {
      let list = directRepliesByParentId.get(item.proj.reply_to);
      if (!list) { list = []; directRepliesByParentId.set(item.proj.reply_to, list); }
      list.push(item.proj.ref);
    }
    for (const sid of (item.proj.referenced_session_ids || [])) {
      allReferencedSessions.add(sid);
      recordEarlier(earliestHandoffAtBySession, sid, item.at);
    }
    for (const mObj of (item.proj.mentions || [])) {
      if (mObj?.id && mObj.id !== 'user' && mObj.id !== item.proj.author_id) {
        recordEarlier(earliestHandoffAtByBot, mObj.id, item.at);
      }
    }
    const ms = Date.parse(item.at || '');
    if (Number.isFinite(ms) && ms > 0 && ms < earliestRelevantMs) earliestRelevantMs = ms;
  }

  // 4. Query session-operations once and project per-session ops structurally (last op before anchor + all ops
  // overlapping [anchor, cutoff] + current op), preserving full session history handle on demand.
  const opsBySession = new Map();
  const totalOpsBySession = new Map();
  const latestOpBySession = {};
  const sessionIds = [...sessionById.keys()];
  if (sessionIds.length > 0) {
    try {
      const placeholders = sessionIds.map(() => '?').join(',');
      const opRows = store.db.prepare(`
        SELECT
          id,
          json_extract(data,'$.session_id') AS session_id,
          json_extract(data,'$.status') AS status,
          json_extract(data,'$.started_at') AS started_at,
          json_extract(data,'$.created_at') AS created_at,
          json_extract(data,'$.finished_at') AS finished_at,
          json_extract(data,'$.interrupted_by_restart') AS interrupted_by_restart,
          json_extract(data,'$.timed_out') AS timed_out,
          json_extract(data,'$.error') AS error,
          updated_at
        FROM records
        WHERE kind='session-operations'
          AND json_extract(data,'$.session_id') IN (${placeholders})
          AND (COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) IS NULL
            OR COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) <= ?)
        ORDER BY COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) ASC, rowid ASC
      `).all(...sessionIds, cutoffIso);
      for (const op of opRows) {
        const sess = op?.session_id ? sessionById.get(op.session_id) : null;
        if (!sess) continue;
        totalOpsBySession.set(sess.id, (totalOpsBySession.get(sess.id) || 0) + 1);
        const startedAt = op.started_at || op.created_at || op.updated_at || sess.created_at || null;
        const finishedAt = (op.finished_at && op.finished_at <= cutoffIso) ? op.finished_at : null;
        const isLiveAtCutoff = !finishedAt && LIVE_SESSION_STATUSES.has(op.status);
        const effectiveStatus = finishedAt ? op.status : (isLiveAtCutoff ? 'running' : op.status);
        const isInterrupted = Boolean(
          op.interrupted_by_restart === 1 || op.interrupted_by_restart === true
          || op.timed_out === 1 || op.timed_out === true
          || (finishedAt && INTERRUPTED_OP_STATUSES.has(op.status)),
        );
        const opView = {
          op_id: op.id,
          started_at: startedAt,
          finished_at: finishedAt,
          status: effectiveStatus,
          is_live_at_cutoff: isLiveAtCutoff,
          is_interrupted: isInterrupted,
          ...(op.interrupted_by_restart === 1 || op.interrupted_by_restart === true ? { interrupted_by_restart: true } : {}),
          ...(op.timed_out === 1 || op.timed_out === true ? { timed_out: true } : {}),
          ...(typeof op.error === 'string' && op.error.trim() ? { error: op.error.trim().slice(0, 260) } : {}),
        };
        let sList = opsBySession.get(sess.id);
        if (!sList) { sList = []; opsBySession.set(sess.id, sList); }
        sList.push(opView);
        latestOpBySession[sess.id] = {
          op_id: op.id,
          started_at: startedAt,
          finished_at: finishedAt,
          status: effectiveStatus,
          is_interrupted: isInterrupted,
        };
      }
    } catch {}
  }

  // 5. Partition messages strictly by ID into handoffs and remaining window_records (no repeated op copies per handoff!).
  const handoffs = [];
  const windowRecords = [];
  for (const item of projectedEntries) {
    const p = item.proj;
    const mentionIds = (p.mentions || []).map(x => x.id).filter(id => id && id !== 'user' && id !== p.author_id);
    const hasPrompt = Boolean(p.prompt);
    const refSids = Array.isArray(p.referenced_session_ids) ? p.referenced_session_ids : [];
    const isHandoff = Boolean(mentionIds.length > 0 || p.directed || hasPrompt || refSids.length > 0);
    if (!isHandoff) {
      if (!item.isCrossWindow) windowRecords.push(p);
      continue;
    }
    const handoffMs = Date.parse(p.at || '') || 0;
    const minutesSince = handoffMs > 0 ? Math.max(0, Math.round((windowEndMs - handoffMs) / 60_000)) : 'unknown';
    const directReplies = directRepliesByParentId.get(p.id) || [];
    handoffs.push({
      ...p,
      ...(item.isCrossWindow ? { cross_window: true } : {}),
      minutes_since_handoff: minutesSince,
      ...(hasPrompt ? { prompt_answered: answeredPromptIds.has(p.id) } : {}),
      ...(directReplies.length ? { direct_reply_refs: directReplies } : {}),
    });
  }

  // 6. Single deduplicated session_timeline (1 entry per relevant session_id; projects last op before handoff/window anchor
  // + all ops overlapping [anchor, cutoff] + current op, plus read handle for full history when earlier ops are omitted).
  const sessionTimeline = [];
  const latestInterruptedOpByTask = new Map();
  const latestInterruptedOpBySession = new Map();
  const candidateSessionIds = new Set([...allReferencedSessions, ...opsBySession.keys()]);
  for (const [sid, sess] of sessionById.entries()) {
    if (LIVE_SESSION_STATUSES.has(sess.status)) candidateSessionIds.add(sid);
  }
  for (const sid of candidateSessionIds) {
    const sess = sessionById.get(sid);
    if (!sess) continue;
    const botId = sess.actor_id || sess.owner_id || null;
    const sOps = opsBySession.get(sid) || [];
    const latest = sOps.at(-1) || null;
    const liveNow = Boolean(sOps.some(o => o.is_live_at_cutoff) || (LIVE_SESSION_STATUSES.has(sess.status) && !latest?.finished_at));
    const refAnchor = earliestHandoffAtBySession.get(sid) || null;
    const botAnchor = botId ? (earliestHandoffAtByBot.get(botId) || null) : null;
    let anchorIso = windowStartIso;
    if (refAnchor && refAnchor < anchorIso) anchorIso = refAnchor;
    if (botAnchor && botAnchor < anchorIso) anchorIso = botAnchor;

    const overlappingOps = sOps.filter(o =>
      !o.finished_at
      || o.finished_at >= anchorIso
      || (o.started_at && o.started_at >= anchorIso),
    );
    const isReferenced = allReferencedSessions.has(sid);
    // Include session ONLY if referenced by a handoff, currently live, or overlapping the relevant handoff/window span.
    if (!isReferenced && !liveNow && overlappingOps.length === 0) continue;

    if (latest?.is_interrupted) {
      latestInterruptedOpBySession.set(sid, latest.op_id);
      if (sess.task_id) latestInterruptedOpByTask.set(sess.task_id, latest.op_id);
    }

    const preAnchorOps = sOps.filter(o => o.finished_at && o.finished_at < anchorIso && (!o.started_at || o.started_at < anchorIso));
    const lastBeforeAnchor = preAnchorOps.at(-1) || null;
    const projectedMap = new Map();
    if (lastBeforeAnchor) projectedMap.set(lastBeforeAnchor.op_id, lastBeforeAnchor);
    for (const o of overlappingOps) projectedMap.set(o.op_id, o);
    if (latest) projectedMap.set(latest.op_id, latest);
    const projectedOps = [...projectedMap.values()];
    const totalOps = totalOpsBySession.get(sid) || sOps.length;

    const access = (sess.access === 'read' || sess.sandbox === 'read-only') ? 'read' : 'write';
    sessionTimeline.push({
      session_id: sid,
      bot_id: botId,
      bot_name: botId ? (platform.actorLabel?.(botId) || botId) : null,
      task_id: sess.task_id || null,
      access,
      status: liveNow ? 'running' : (latest?.status || sess.status || 'unknown'),
      live_now: liveNow,
      ...(isReferenced ? { referenced_by_handoff: true } : {}),
      ...(sess.can_continue === 1 || sess.can_continue === true ? { can_continue: true } : {}),
      ...(sess.exclusive_resource ? { exclusive_resource: sess.exclusive_resource } : {}),
      ...(sess.work_summary ? { work_summary: sess.work_summary } : {}),
      ops: projectedOps.map(o => ({
        started_at: o.started_at,
        ...(o.finished_at ? { finished_at: o.finished_at } : {}),
        status: o.status,
        ...(o.interrupted_by_restart ? { interrupted_by_restart: true } : {}),
        ...(o.timed_out ? { timed_out: true } : {}),
        ...(o.error ? { error: o.error } : {}),
      })),
      ...(totalOps > projectedOps.length ? {
        total_ops_count: totalOps,
        history_ref: { kind: 'session', id: sid },
      } : {}),
    });
  }
  sessionTimeline.sort((a, b) => {
    const ta = a.ops.at(-1)?.started_at || '';
    const tb = b.ops.at(-1)?.started_at || '';
    return tb.localeCompare(ta);
  });

  // Lossless spill guard for unusually large handoff/window batches.
  let handoffsField = handoffs;
  if (JSON.stringify(handoffs).length > MAX_INLINE_HANDOFFS_CHARS) {
    const sp = spillJsonlRecords(dataRoot, `sup-handoffs-${roomId.slice(0, 8)}-${cutoffSeq}.jsonl`, handoffs);
    if (sp) {
      handoffsField = {
        ...sp,
        index: handoffs.map(h => ({
          ref: h.ref,
          id: h.id,
          at: h.at,
          author: h.author,
          task_id: h.task_id || null,
          directed: Boolean(h.directed),
          mentions: (h.mentions || []).map(m => m.name),
          acks: h.acks || [],
          referenced_session_ids: h.referenced_session_ids || [],
          minutes_since_handoff: h.minutes_since_handoff,
        })),
        note: '本轮交接完整原文已无损落盘，请按需用 read 查阅完整消息正文。',
      };
    }
  }
  let windowRecordsField = windowRecords;
  if (JSON.stringify(windowRecords).length > MAX_INLINE_HANDOFFS_CHARS) {
    const sp = spillJsonlRecords(dataRoot, `sup-winrec-${roomId.slice(0, 8)}-${cutoffSeq}.jsonl`, windowRecords);
    if (sp) {
      windowRecordsField = {
        ...sp,
        index: windowRecords.map(r => ({ ref: r.ref, id: r.id, at: r.at, author: r.author, task_id: r.task_id || null })),
        note: '窗口其余消息已无损落盘，请按需用 read 查阅。',
      };
    }
  }

  return {
    handoffs: handoffsField,
    session_timeline: sessionTimeline,
    window_records: windowRecordsField,
    latestOpBySession,
    latestInterruptedOpByTask,
    latestInterruptedOpBySession,
    latestRoomLeadDispatchSeq,
    roomLeadId,
    roomSessionIds,
  };
}

function resolveSessionIdPrefix(store, roomId, rawSid) {
  if (!rawSid || typeof rawSid !== 'string') return null;
  const clean = rawSid.trim();
  if (!clean) return null;
  const direct = store?.get?.('platform-sessions', clean);
  if (direct) {
    const sRoom = direct.origin_room?.id || (direct.space?.kind === 'room' ? direct.space.id : null);
    if (sRoom === roomId) return direct.id;
  }
  if (!store?.db || clean.length < 6) return null;
  try {
    const rows = store.db.prepare(`
      SELECT id FROM records
      WHERE kind='platform-sessions'
        AND (json_extract(data,'$.origin_room.id')=?
          OR (json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?))
        AND LOWER(id) LIKE ?
      LIMIT 3
    `).all(roomId, roomId, `${clean.toLowerCase()}%`);
    return rows.length === 1 ? rows[0].id : null;
  } catch {
    return null;
  }
}

// Unified authoritative check for whether a session has genuinely resumed or made new progress since snapshot
// (shared by BOTH original-session resumption checks and write-session work-started checks so a session that
// restarted and failed/interrupted again is NEVER treated as resumed OR as work_started!).
function evaluateSessionProgressSinceSnapshot(store, roomId, rawSessionId, dispatchSnapshot, snapshotCapturedAt, prevWriteSnap = null) {
  const sid = resolveSessionIdPrefix(store, roomId, rawSessionId);
  if (!sid) return { sid: null, resumed: false, progressing: false, interrupted: false };
  const liveSession = store?.get?.('platform-sessions', sid) || null;
  const wasLive = Boolean(dispatchSnapshot?.allLiveSessions?.[sid]);
  const prevOp = dispatchSnapshot?.latestOpBySession?.[sid] || null;
  const callAdvanced = Boolean(
    liveSession?.latest_call_id
    && prevWriteSnap?.latest_call_id
    && liveSession.latest_call_id !== prevWriteSnap.latest_call_id,
  );

  if (store?.db) {
    try {
      const latestRow = store.db.prepare(`
        SELECT
          id,
          json_extract(data,'$.status') AS status,
          json_extract(data,'$.started_at') AS started_at,
          json_extract(data,'$.created_at') AS created_at,
          json_extract(data,'$.finished_at') AS finished_at,
          json_extract(data,'$.interrupted_by_restart') AS interrupted_by_restart,
          json_extract(data,'$.timed_out') AS timed_out,
          updated_at
        FROM records
        WHERE kind='session-operations'
          AND json_extract(data,'$.session_id')=?
        ORDER BY COALESCE(json_extract(data,'$.started_at'), json_extract(data,'$.created_at'), updated_at) DESC, rowid DESC
        LIMIT 1
      `).get(sid);
      if (latestRow) {
        const latestInterrupted = Boolean(
          latestRow.interrupted_by_restart === 1 || latestRow.interrupted_by_restart === true
          || latestRow.timed_out === 1 || latestRow.timed_out === true
          || INTERRUPTED_OP_STATUSES.has(latestRow.status),
        );
        // If the latest operation failed/interrupted/stopped again, the session is neither recovered nor progressing!
        if (latestInterrupted) return { sid, resumed: false, progressing: false, interrupted: true };
        const latestIsLive = !latestRow.finished_at && LIVE_SESSION_STATUSES.has(latestRow.status);
        const latestCompleted = latestRow.status === 'completed';
        const opStarted = latestRow.started_at || latestRow.created_at || latestRow.updated_at || '';
        const prevRefTime = prevOp?.finished_at || prevOp?.started_at || '';
        const isNewerOp = prevOp
          ? (latestRow.id !== prevOp.op_id && opStarted && (!prevRefTime || opStarted > prevRefTime))
          : Boolean(snapshotCapturedAt && opStarted && opStarted > snapshotCapturedAt);
        const resumed = Boolean((latestIsLive && (!wasLive || isNewerOp)) || (latestCompleted && isNewerOp));
        const progressing = Boolean(resumed || (latestIsLive && (!prevWriteSnap || callAdvanced)));
        return { sid, resumed, progressing, interrupted: false };
      }
    } catch {}
  }

  const sessionInterrupted = Boolean(liveSession && INTERRUPTED_OP_STATUSES.has(liveSession.status));
  if (sessionInterrupted) return { sid, resumed: false, progressing: false, interrupted: true };
  const sessionLiveNow = Boolean(
    liveSession
    && !liveSession.authority_revoked
    && liveSession.control?.state === 'active'
    && LIVE_SESSION_STATUSES.has(liveSession.status),
  );
  const resumed = Boolean(!wasLive && sessionLiveNow);
  const progressing = Boolean(resumed || (sessionLiveNow && (!prevWriteSnap || callAdvanced)));
  return { sid, resumed, progressing, interrupted: false };
}

function hasSessionResumedSinceSnapshot(store, roomId, rawSessionId, dispatchSnapshot, snapshotCapturedAt) {
  return evaluateSessionProgressSinceSnapshot(store, roomId, rawSessionId, dispatchSnapshot, snapshotCapturedAt).resumed;
}

// Check only lead dispatches genuinely relevant to THIS item's session or recipient (do not let an unrelated
// parallel dispatch to a different bot on the same task invalidate this item!).
function hasNewRelatedHandoffSince(store, roomId, cutoffSeq, { taskId = null, targetBotId = null, sessionId = null, roomLeadId = null, roomSessionIds = null } = {}) {
  if (!store?.db || !roomId) return false;
  try {
    const rows = store.db.prepare(`
      SELECT rowid AS sequence, data FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND rowid > ?
      ORDER BY rowid ASC
    `).all(roomId, Number(cutoffSeq) || 0);
    const resolvedSid = sessionId ? resolveSessionIdPrefix(store, roomId, sessionId) : null;
    const hasSpecificTarget = Boolean(resolvedSid || targetBotId);
    for (const row of rows) {
      let m;
      try { m = JSON.parse(row.data); } catch { continue; }
      if (!m || m.excludeFromContext || m.senderId === 'user') continue;
      const mentions = Array.isArray(m.mentions) ? m.mentions : [];
      const isLeadDispatch = Boolean(roomLeadId && m.senderId === roomLeadId && (m.directed === true || mentions.some(id => id && id !== 'user' && id !== roomLeadId)));
      if (!isLeadDispatch) continue;
      if (resolvedSid) {
        const refs = extractReferencedSessionIds(m, roomSessionIds || new Set([resolvedSid]));
        if (refs.includes(resolvedSid)) return true;
      }
      if (hasSpecificTarget) {
        if (taskId && m.taskId && m.taskId !== taskId) continue;
        if (targetBotId && mentions.includes(targetBotId)) return true;
        continue;
      }
      if (taskId && m.taskId === taskId) return true;
      if (!taskId && !m.taskId) return true;
    }
  } catch {}
  return false;
}

export class TensionSupervisorRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.tracks = new Map(); // roomId -> { roomId, anchorSig, anchorMessage, history, lastReviewedSeq }
    this.active = new Map(); // roomId -> { id, roomId, controller, done, startedAt }
    this.committedSideEffects = new Set(); // bounded dedup keys to prevent double-sending if a partial commit retries
    this.closed = false;
  }

  isRoomBusy(roomId) {
    return this.active.has(roomId);
  }

  activeList() {
    return [...this.active.values()].map(item => ({
      id: item.id,
      kind: 'tension_supervisor',
      room_id: item.roomId,
      status: 'running',
    }));
  }

  stopRoom(roomId) {
    const running = this.active.get(roomId);
    if (running) {
      try { running.controller.abort(new Error('room_stopped')); } catch {}
    }
  }

  close() {
    this.closed = true;
    for (const item of this.active.values()) {
      try { item.controller.abort(new Error('runtime_closed')); } catch {}
    }
  }

  resolveSupervisorModel() {
    const models = this.platform.models;
    if (!models) return null;
    try {
      const catalog = models.catalog?.();
      const order = [
        catalog?.roleRouting?.reflection,
        catalog?.roleRouting?.conversation,
      ];
      for (const slot of order) {
        const slotModel = slot?.model || slot?.id || null;
        if (slot?.connection_id && slotModel) {
          return {
            connection_id: slot.connection_id,
            id: slotModel,
            thinking_level: slot.thinking_level || 'medium',
          };
        }
      }
      const activeConn = catalog?.connections?.find(c => c.id === catalog.activeId && models.isConfigured?.(c));
      if (activeConn) {
        return {
          connection_id: activeConn.id,
          id: activeConn.model,
          thinking_level: activeConn.thinkingLevel || 'medium',
        };
      }
    } catch {}
    return null;
  }

  buildAnchor(room) {
    const roomWs = this.platform.roomWorkspaces?.(room.id) || { roomWorkspace: null, attachedWorkspaces: [] };
    const members = (room.members || []).filter(id => id !== 'user').map(id => {
      const b = this.platform.store.get('platform-bots', id);
      return {
        id,
        name: b?.name || id,
        role: b?.built_in_role?.id || 'default',
        ...(b?.public_duty ? { duty: b.public_duty } : {}),
      };
    });
    // D1-2: Keep Anchor #0 strictly immutable per room (NO mutable host_profile content!).
    const anchor = {
      type: 'tension_supervisor_anchor',
      room_id: room.id,
      room_name: room.name || room.id.slice(0, 8),
      lead_bot_id: room.lead_bot_id || null,
      members,
      ...(roomWs.roomWorkspace ? { room_workspace: { id: roomWs.roomWorkspace.id, path: roomWs.roomWorkspace.path } } : {}),
      ...(roomWs.attachedWorkspaces?.length ? { attached_workspaces: roomWs.attachedWorkspaces.map(w => ({ id: w.id, name: w.name, path: w.path })) } : {}),
      host_profile_handle: { ref: { kind: 'user', id: 'user' }, path: 'host-profile.md' },
    };
    const sig = JSON.stringify({
      name: anchor.room_name,
      lead: anchor.lead_bot_id,
      members,
      rw: anchor.room_workspace?.path || null,
      aw: (anchor.attached_workspaces || []).map(w => w.path),
    });
    return { anchor, sig };
  }

  getOrCreateTrack(roomId) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return null;
    const { anchor, sig } = this.buildAnchor(room);
    const existing = this.tracks.get(roomId);
    if (existing) {
      if (existing.anchorSig !== sig) {
        existing.anchorSig = sig;
        existing.anchorMessage = textMessage(anchor, Date.now());
        existing.history = [];
        existing.turns = 0;
        existing.lastUsedMs = 0;
        existing.lastDeltaSigs = null;
        existing.lastHistoryTokens = 0;
      }
      return existing;
    }
    const persistedRec = this.platform.tensionSupervisor?.getRecord?.(roomId) || null;
    const persistedSeq = Number.isSafeInteger(persistedRec?.ledger?.last_reviewed_seq)
      ? persistedRec.ledger.last_reviewed_seq
      : 0;
    const track = {
      roomId,
      anchorSig: sig,
      anchorMessage: textMessage(anchor, Date.now()),
      lastReviewedSeq: persistedSeq,
      history: [],
      turns: 0,
      lastUsedMs: 0,
      modelKey: null,
      lastDeltaSigs: null,
      lastHistoryTokens: 0,
    };
    this.tracks.set(roomId, track);
    return track;
  }

  buildRoomDeltaSnapshot(roomId, track, triggers, {
    snapshotCutoff = null,
    userObjectiveOverride = undefined,
    frozenDirectionChecks = null,
    citedUserSources = null,
    precomputedWindowExec = undefined,
    precomputedHandoffs = undefined,
    frozenTasks = null,
  } = {}) {
    const room = this.platform.store.get('rooms', roomId);
    const supSvc = this.platform.tensionSupervisor;
    const rec = supSvc?.getRecord?.(roomId) || null;
    const roomWs = this.platform.roomWorkspaces?.(roomId) || { roomWorkspace: null, attachedWorkspaces: [] };

    const effectiveCutoff = snapshotCutoff || captureRoomSnapshotCutoff(this.platform.store);
    const windowEndMs = effectiveCutoff.atMs;
    const windowEndIso = effectiveCutoff.atIso;
    const cutoffMaxSeq = effectiveCutoff.maxMessageSeq;
    const prevPeriodicMs = rec?.last_periodic_check_at ? Date.parse(rec.last_periodic_check_at) : NaN;
    const activatedMs = rec?.activated_at ? Date.parse(rec.activated_at) : NaN;
    const windowStartMs = (Number.isFinite(prevPeriodicMs) && prevPeriodicMs > 0 && prevPeriodicMs <= windowEndMs)
      ? prevPeriodicMs
      : ((Number.isFinite(activatedMs) && activatedMs > 0 && activatedMs <= windowEndMs)
        ? activatedMs
        : (windowEndMs - 25 * 60_000));

    const hasPeriodicTrigger = triggers.some(t => t && (
      t.kind === 'periodic_stagnation_check'
      || (t.kind === 'correction_recheck' && t.from_periodic === true)
    ));
    const hasFocusedTrigger = triggers.some(t => t && (
      t.kind === 'watch_time_due'
      || t.kind === 'scheduled_checkpoint'
      || t.kind === 'normal_completion_audit'
      || t.kind === 'direction_recheck'
      || t.from_hub === true
    ));
    const isFocusedOnly = hasFocusedTrigger && !hasPeriodicTrigger;
    const reviewScope = hasPeriodicTrigger
      ? (hasFocusedTrigger ? 'combined_global_and_focused' : 'global_periodic')
      : (hasFocusedTrigger ? 'focused_review' : 'room_review');

    const rawTasks = Array.isArray(frozenTasks?.rawTasks)
      ? frozenTasks.rawTasks
      : (this.platform.tasks?.rawForRoom?.(roomId) || [])
          .filter(t => t && ['active', 'waiting'].includes(t.status));
    const taskOutcomes = (rec?.ledger?.task_outcomes && typeof rec.ledger.task_outcomes === 'object')
      ? rec.ledger.task_outcomes
      : {};
    const stepOutcomes = (rec?.ledger?.step_outcomes && typeof rec.ledger.step_outcomes === 'object')
      ? rec.ledger.step_outcomes
      : {};
    const formatOutcome = (outcomeRec, goalRev) => {
      if (!outcomeRec || typeof outcomeRec !== 'object') return 'unknown';
      const sameGoalRev = outcomeRec.goal_revision == null || outcomeRec.goal_revision === goalRev;
      if (!sameGoalRev) return 'unknown';
      const atMs = outcomeRec.at ? Date.parse(outcomeRec.at) : NaN;
      const minutesAgo = Number.isFinite(atMs) && atMs > 0
        ? Math.max(0, Math.round((windowEndMs - atMs) / 60_000))
        : null;
      return {
        outcome: outcomeRec.outcome || null,
        at: outcomeRec.at || 'unknown',
        source: outcomeRec.source || null,
        goal_revision: outcomeRec.goal_revision ?? goalRev,
        minutes_ago: minutesAgo,
      };
    };
    const mapTaskView = t => {
      const cleanPrefs = activeExecutionPreferences(t.execution_preferences, windowEndMs);
      const createdMs = Date.parse(t.created_at || '') || 0;
      const elapsedMinutes = createdMs > 0 ? Math.max(0, Math.round((windowEndMs - createdMs) / 60_000)) : null;
      const goalRev = t.goal_revision || 1;
      return {
        id: t.id,
        title: t.title,
        intent: t.intent || 'inquiry',
        status: t.status,
        goal_revision: goalRev,
        created_at: t.created_at || null,
        elapsed_minutes: elapsedMinutes,
        last_main_outcome: formatOutcome(taskOutcomes[t.id], goalRev),
        done_criteria: t.done_criteria || null,
        live_summary: t.live_summary || null,
        owner_bot_id: t.owner_bot_id || null,
        steps: (t.steps || []).map(s => {
          const lastOutcome = formatOutcome(stepOutcomes[`${t.id}:${s.id}`], goalRev);
          // Completed stages default to compact status, outcome, and evidence reference; full originals remain readable on demand.
          if (s.status === 'done' || s.status === 'skipped') {
            return {
              id: s.id,
              title: s.title,
              status: s.status,
              last_outcome: lastOutcome,
            };
          }
          const changedMs = s.status_changed_at ? Date.parse(s.status_changed_at) : NaN;
          const minutesInStatus = Number.isFinite(changedMs) && changedMs > 0
            ? Math.max(0, Math.round((windowEndMs - changedMs) / 60_000))
            : 'unknown';
          return {
            id: s.id,
            title: s.title,
            status: s.status,
            owner: s.owner || null,
            status_changed_at: s.status_changed_at || 'unknown',
            minutes_in_status: minutesInStatus,
            last_outcome: lastOutcome,
            ...(!hasPeriodicTrigger ? { note: s.note || null } : {}),
          };
        }),
        ...(Array.isArray(t.active_constraints) && t.active_constraints.length ? { active_constraints: t.active_constraints } : {}),
        ...(cleanPrefs ? { execution_preferences: cleanPrefs } : {}),
        ...(Array.isArray(t.rejected_routes) && t.rejected_routes.length ? { rejected_routes: t.rejected_routes } : {}),
        ...(Array.isArray(t.active_alerts) && t.active_alerts.length ? { active_alerts: t.active_alerts.filter(a => !a.resolved) } : {}),
        ...(t.waiting_on ? { waiting_on: t.waiting_on } : {}),
        ...(t.waiting_reason ? { waiting_reason: t.waiting_reason } : {}),
        ...(t.gate ? { gate: t.gate } : {}),
      };
    };
    const tasks = rawTasks.map(mapTaskView);
    const activeTaskIds = new Set(rawTasks.map(t => t.id));
    // Reuse frozen audit task snapshot when supplied so Stage 2 and Stage 3 share identical task revisions.
    let completedAuditTasks;
    if (Array.isArray(frozenTasks?.completedAuditTasks)) {
      completedAuditTasks = frozenTasks.completedAuditTasks.filter(t => t && !activeTaskIds.has(t.id));
    } else {
      const seenAuditIds = new Set();
      completedAuditTasks = [];
      for (const trig of triggers) {
        if (trig.kind !== 'normal_completion_audit' || !trig.task_id) continue;
        if (activeTaskIds.has(trig.task_id) || seenAuditIds.has(trig.task_id)) continue;
        seenAuditIds.add(trig.task_id);
        const t = this.platform.tasks?.get?.(trig.task_id);
        if (t && t.room_id === roomId) completedAuditTasks.push(t);
      }
    }

    const allActiveGlobalSessions = (this.platform.executions?.liveSessions?.() || []).filter(s =>
      !s.authority_revoked && s.control?.state === 'active' && LIVE_SESSION_STATUSES.has(s.status),
    );
    const allLiveSessions = allActiveGlobalSessions.filter(s =>
      s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId),
    );
    const busyBotIds = new Set();
    const exclusiveLocks = [];
    const dispatchWriteSessions = [];
    const dispatchAllLiveSessions = {};
    const liveSessions = allLiveSessions.map(s => {
      const botId = s.execution_actor?.id || s.owner?.id || null;
      const access = (s.access === 'read' || s.sandbox === 'read-only') ? 'read' : 'write';
      if (botId) busyBotIds.add(botId);
      dispatchAllLiveSessions[s.id] = {
        id: s.id,
        status: s.status,
        access,
        task_id: s.task_id || null,
        bot_id: botId,
        latest_call_id: s.latest_call_id || null,
      };
      if (access === 'write') {
        dispatchWriteSessions.push({
          id: s.id,
          task_id: s.task_id || null,
          bot_id: botId,
          latest_call_id: s.latest_call_id || null,
        });
      }
      if (s.exclusive_resource) {
        exclusiveLocks.push({ resource: s.exclusive_resource, session_id: s.id, bot_id: botId, engine: s.engine });
      }
      return {
        session_id: s.id,
        bot_id: botId,
        bot_name: botId ? (this.platform.actorLabel?.(botId) || botId) : null,
        engine: s.engine,
        access,
        status: s.status,
        task_id: s.task_id || null,
        work_summary: s.work_summary || null,
        ...(s.exclusive_resource ? { exclusive_resource: s.exclusive_resource } : {}),
        ...(s.latest_call_id ? { current_call_id: s.latest_call_id } : {}),
        started_at: s.created_at || null,
        updated_at: s.updated_at || null,
      };
    });
    const handoffsBundle = precomputedHandoffs || collectRoomHandoffsAndExecution({
      platform: this.platform,
      room,
      roomId,
      liveTasks: rawTasks,
      cutoffSeq: cutoffMaxSeq,
      cutoffIso: windowEndIso,
      windowStartMs,
      windowEndMs,
    });
    const dispatchTaskSnapshots = {};
    for (const t of [...rawTasks, ...completedAuditTasks]) {
      const stepMap = {};
      for (const s of (t.steps || [])) {
        if (s?.id) stepMap[s.id] = { status: s.status, owner: s.owner || null };
      }
      dispatchTaskSnapshots[t.id] = { owner_bot_id: t.owner_bot_id || null, steps: stepMap };
    }
    const dispatchSnapshot = {
      tasks: dispatchTaskSnapshots,
      writeSessions: dispatchWriteSessions,
      allLiveSessions: dispatchAllLiveSessions,
      latestOpBySession: handoffsBundle.latestOpBySession || {},
      roomLeadId: handoffsBundle.roomLeadId || null,
      roomSessionIds: handoffsBundle.roomSessionIds || new Set(),
    };
    const windowExecutionSummary = precomputedWindowExec !== undefined
      ? precomputedWindowExec
      : (!isFocusedOnly
        ? queryRoomWindowExecutionSummary(this.platform.store, this.platform, roomId, windowStartMs, windowEndMs)
        : null);

    // Privacy-safe cross-room member occupancy counts (counts & exclusive resource tags only — zero other-room content!).
    const roomMemberSet = new Set((room?.members || []).filter(id => id && id !== 'user'));
    const otherRoomCounts = new Map();
    for (const s of allActiveGlobalSessions) {
      const sessRoomId = s.origin_room?.id || (s.space?.kind === 'room' ? s.space.id : null);
      if (!sessRoomId || sessRoomId === roomId) continue;
      const botId = s.execution_actor?.id || s.owner?.id || null;
      if (!botId || !roomMemberSet.has(botId)) continue;
      const cur = otherRoomCounts.get(botId) || { bot_id: botId, bot_name: this.platform.actorLabel?.(botId) || botId, active_sessions_in_other_rooms: 0 };
      cur.active_sessions_in_other_rooms += 1;
      otherRoomCounts.set(botId, cur);
    }
    const memberOtherRoomSessions = [...otherRoomCounts.values()];

    const idleMembers = (room?.members || [])
      .filter(id => id && id !== 'user' && !busyBotIds.has(id))
      .map(id => {
        const b = this.platform.store.get('platform-bots', id);
        if (!b || b.enabled === false || b.archivedAt) return null;
        return { id, name: b.name || id, role: b.built_in_role?.id || 'default' };
      })
      .filter(Boolean);

    // Query user messages up to snapshot cutoff and deduplicate by original message ID against cited_user_sources
    // (preserving full lossless history on disk whenever uncited messages exceed inline budget).
    const citedUserMsgIds = new Set((citedUserSources?.messages || []).map(m => m.id).filter(Boolean));
    const citedHubSourceIds = new Set((citedUserSources?.hub_directives || []).map(h => h.source_id).filter(Boolean));
    let userDirectivesHistory = [];
    let userDirectivesSpill = null;
    let latestUserSeq = 0;
    try {
      const userRows = this.platform.store.db.prepare(`
        SELECT rowid AS sequence, data FROM records
        WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')='user'
          AND rowid <= ?
        ORDER BY rowid
      `).all(roomId, cutoffMaxSeq);
      const allUserItems = [];
      const uncitedUserItems = [];
      let totalUncitedChars = 0;
      for (const row of userRows) {
        let m;
        try { m = JSON.parse(row.data); } catch { continue; }
        if (!m || m.excludeFromContext || m.delegatedBy) continue;
        if (Number.isSafeInteger(row.sequence) && row.sequence > latestUserSeq) latestUserSeq = row.sequence;
        const textParts = [];
        if (typeof m.content === 'string' && m.content.trim()) textParts.push(m.content.trim());
        if (m.promptAnswer) textParts.push(`[卡片回复] ${JSON.stringify(m.promptAnswer)}`);
        else if (m.promptResponse) textParts.push(`[卡片选择] ${JSON.stringify(m.promptResponse)}`);
        if (Array.isArray(m.attachments) && m.attachments.length) {
          const attNames = m.attachments.map(a => a?.name || a?.id).filter(Boolean);
          if (attNames.length) textParts.push(`[附件: ${attNames.join(', ')}]`);
        }
        const rawText = textParts.join('\n').trim();
        if (!rawText) continue;
        const item = { id: m.id, seq: row.sequence, at: m.createdAt || null, text: rawText };
        allUserItems.push(item);
        if (!citedUserMsgIds.has(m.id)) {
          totalUncitedChars += rawText.length;
          uncitedUserItems.push(item);
        }
      }
      const MAX_INLINE_USER_DIRECTIVES_CHARS = 24_000;
      if (totalUncitedChars <= MAX_INLINE_USER_DIRECTIVES_CHARS) {
        userDirectivesHistory = uncitedUserItems;
      } else if (this.platform.dataRoot) {
        try {
          const dir = join(this.platform.dataRoot, 'capabilities', 'tool-spills');
          mkdirSync(dir, { recursive: true });
          const safeRoom = String(roomId).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48);
          const filePath = join(dir, `sup-user-directives-${safeRoom}.txt`);
          const fullText = allUserItems.map(u => `#${u.seq} [${u.at || ''}] (${u.id})\n${u.text}`).join('\n\n---\n\n');
          writeFileSync(filePath, fullText, 'utf8');
          let linesCount = 1;
          for (let i = 0; i < fullText.length; i++) if (fullText.charCodeAt(i) === 10) linesCount++;
          userDirectivesSpill = {
            file_path: filePath,
            total_messages: allUserItems.length,
            total_chars: fullText.length,
            total_lines: linesCount,
            note: '本群用户完整原话与纠偏已无损落盘，请用 read 工具查阅任意区段，绝不遗漏中间指令。',
          };
        } catch {
          userDirectivesHistory = uncitedUserItems;
        }
      } else {
        userDirectivesHistory = uncitedUserItems;
      }
    } catch {}

    const docsListing = roomWs.roomWorkspace?.path
      ? listRoomWorkspaceDocs(roomWs.roomWorkspace.path, { maxFiles: 20 })
      : { docs: [], total: 0 };
    const currentDoc = safeReadCurrentDocSummary(roomWs.roomWorkspace?.path);

    const openWatches = supSvc?.listWatches?.(roomId, { status: 'open' }) || [];
    const openPredResult = queryRoomOpenPredictions(this.platform.store, roomId, 16);
    const liveStopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    const blockingProposals = queryRoomBlockingProposals(this.platform.store, roomId, liveStopEpoch);
    const failedSinceIso = rec?.last_review_at && (windowEndMs - Date.parse(rec.last_review_at)) < 30 * 60_000
      ? rec.last_review_at
      : new Date(windowEndMs - 30 * 60_000).toISOString();
    const recentFailedCalls = hasPeriodicTrigger
      ? []
      : queryRoomRecentFailedCalls(this.platform.store, roomId, failedSinceIso, 8);
    const hostProfileSnap = readHostProfile(this.platform.dataRoot);
    const lastSeenHpMtime = Number(rec?.ledger?.last_host_profile_mtime_ms) || 0;
    const hpChanged = Boolean(hostProfileSnap?.mtime_ms && lastSeenHpMtime && hostProfileSnap.mtime_ms > lastSeenHpMtime + 50);

    // Persistent externalized Supervisor Dossier: never re-inject resolved inspection detail texts inline
    // (expose archive path on demand only), and keep global periodic judgment isolated in last_periodic_summary.
    const allInlineResolved = Array.isArray(rec?.ledger?.recent_resolved_concerns) ? rec.ledger.recent_resolved_concerns : [];
    const lastPeriodicSummary = typeof rec?.ledger?.last_periodic_summary === 'string'
      ? rec.ledger.last_periodic_summary
      : '';
    const focusedSummary = typeof rec?.ledger?.summary === 'string' ? rec.ledger.summary : '';
    const effectiveUserObjective = userObjectiveOverride !== undefined
      ? userObjectiveOverride
      : (rec?.ledger?.user_objective || null);
    const structuredOpenConcerns = normalizeOpenConcerns(rec?.ledger?.open_concerns || [], windowEndIso);
    const dedupedLedgerUserDirectives = (Array.isArray(rec?.ledger?.user_directives) ? rec.ledger.user_directives : [])
      .filter((d, idx) => {
        if (!d || typeof d !== 'object') return false;
        const sid = d.id || (d.message_id ? `hub_msg:${d.message_id}` : `hub_dir:${d.at || idx}:${idx}`);
        return !citedHubSourceIds.has(sid);
      });
    const dossier = {
      user_objective: Array.isArray(effectiveUserObjective?.objectives) ? effectiveUserObjective.objectives : [],
      ...(Number.isSafeInteger(effectiveUserObjective?.objective_revision) ? { user_objective_revision: effectiveUserObjective.objective_revision } : {}),
      ...(dedupedLedgerUserDirectives.length ? { user_directives: dedupedLedgerUserDirectives } : {}),
      rejected_routes: Array.isArray(rec?.ledger?.rejected_routes) ? rec.ledger.rejected_routes : [],
      ...(rec?.ledger?.resolved_concerns_archive_path ? {
        resolved_concerns_archive_path: rec.ledger.resolved_concerns_archive_path,
        resolved_concerns_total: rec.ledger.resolved_concerns_total || allInlineResolved.length,
      } : (allInlineResolved.length ? { resolved_concerns_total: allInlineResolved.length } : {})),
      open_concerns: structuredOpenConcerns,
      ...(!isFocusedOnly ? { last_periodic_summary: lastPeriodicSummary } : {}),
      ...(!hasPeriodicTrigger ? { summary: focusedSummary } : {}),
      last_verdict: rec?.ledger?.last_verdict || null,
      last_reviewed_seq: track.lastReviewedSeq,
      updated_at: rec?.ledger?.updated_at || null,
    };

    const formattedOpenWatches = openWatches
      .filter(w => w.kind === 'time')
      .map(w => (hasPeriodicTrigger
        ? {
            id: w.id,
            key: w.key,
            next_check_at: w.next_check_at || null,
          }
        : {
            id: w.id,
            key: w.key,
            kind: w.kind,
            task_id: w.task_id || null,
            goal_revision: w.goal_revision ?? null,
            next_check_at: w.next_check_at || null,
            reason: w.reason,
            expected_outcome: w.expected_outcome || null,
          }));

    const hasHandoffs = Array.isArray(handoffsBundle.handoffs)
      ? handoffsBundle.handoffs.length > 0
      : Boolean(handoffsBundle.handoffs);
    const hasWindowRecords = Array.isArray(handoffsBundle.window_records)
      ? handoffsBundle.window_records.length > 0
      : Boolean(handoffsBundle.window_records);

    // Full snapshots are JSON-serialized in this order. Rebuild every field from
    // this review, keeping shared sources ahead of changing ledger and window data.
    return {
      type: 'tension_supervisor_delta',
      room_id: roomId,
      room_read_handle: { ref: { kind: 'room', id: roomId } },
      ...(citedUserSources && (citedUserSources.messages?.length || citedUserSources.hub_directives?.length)
        ? { cited_user_sources: citedUserSources }
        : {}),
      ...(userDirectivesHistory.length ? { user_directives_history: userDirectivesHistory } : {}),
      ...(userDirectivesSpill ? { user_directives_file: userDirectivesSpill } : {}),
      ...(hostProfileSnap?.file_path ? {
        host_profile_ref: {
          file_path: hostProfileSnap.file_path,
          updated_at: hostProfileSnap.updated_at || null,
          ...(hpChanged ? { changed_since_last_review: true } : {}),
        },
        _host_profile_mtime_ms: hostProfileSnap.mtime_ms || 0,
      } : {}),
      dossier,
      review_scope: reviewScope,
      ...(Array.isArray(frozenDirectionChecks) && frozenDirectionChecks.length
        ? { frozen_direction_checks: frozenDirectionChecks }
        : {}),
      tasks,
      ...(windowExecutionSummary ? { window_execution_summary: windowExecutionSummary } : {}),
      ...(hasHandoffs ? { handoffs: handoffsBundle.handoffs } : {}),
      ...(handoffsBundle.session_timeline?.length ? { session_timeline: handoffsBundle.session_timeline } : {}),
      ...(hasWindowRecords ? { window_records: handoffsBundle.window_records } : {}),
      _latest_user_seq: latestUserSeq,
      _snapshot_cutoff_seq: cutoffMaxSeq,
      _snapshot_captured_at: windowEndIso,
      _dispatch_snapshot: dispatchSnapshot,
      _handoffs_bundle: handoffsBundle,
      ...(completedAuditTasks.length ? { completed_tasks_for_audit: completedAuditTasks.map(mapTaskView) } : {}),
      live_sessions: liveSessions,
      idle_members: idleMembers,
      ...(memberOtherRoomSessions.length ? { member_other_room_sessions: memberOtherRoomSessions } : {}),
      exclusive_resources: exclusiveLocks,
      ...(blockingProposals.length ? { blocking_proposals: blockingProposals } : {}),
      ...(recentFailedCalls.length ? { recent_failed_calls: recentFailedCalls } : {}),
      docs_status: { current_md: currentDoc, docs_count: docsListing.total, docs: docsListing.docs.slice(0, 12) },
      open_watches: formattedOpenWatches,
      open_predictions: openPredResult.items,
      ...(openPredResult.total > openPredResult.items.length ? { open_predictions_total: openPredResult.total } : {}),
      triggers,
      now: windowEndIso,
    };
  }

  enqueueRoomReview(roomId, triggers = []) {
    if (this.closed || this.runtime.draining || this.platform.draining) return false;
    if (!roomId || this.active.has(roomId)) return false;
    const supSvc = this.platform.tensionSupervisor;
    if (!supSvc) return false;

    const batch = Array.isArray(triggers) ? [...triggers] : [];
    if (!batch.length) return false;

    const controller = new AbortController();
    const runId = `tsup_${randomUUID().slice(0, 10)}`;
    const entry = { id: runId, roomId, controller, startedAt: Date.now(), done: null };
    entry.done = this.runRoomReview(roomId, batch, controller, runId)
      .catch(err => {
        if (controller.signal.aborted) return;
        this.runtime.emit?.('tension_supervisor.error', {
          room_id: roomId,
          error: err?.message || String(err),
        });
      })
      .finally(() => {
        if (this.active.get(roomId) === entry) this.active.delete(roomId);
      });
    this.active.set(roomId, entry);
    return true;
  }

  async runRoomReview(roomId, triggers, controller, runId) {
    const supSvc = this.platform.tensionSupervisor;
    const rec = supSvc.getRecord(roomId);
    if (!rec) return;
    const triggerIds = triggers.map(t => t.id);

    // Filter out triggers that are already stale based on their OWN original stop_epoch / task / goal_revision!
    // Allow completed tasks ONLY for normal_completion_audit triggers (never misclassify completed tasks as cancelled).
    // Room-wide periodic triggers also require an actionable live execute task (unless manually forced on).
    const hasActionableExecuteNow = (this.platform.tasks?.rawForRoom?.(roomId) || [])
      .some(t => t && t.intent === 'execute' && (
        t.status === 'active'
        || (t.status === 'waiting' && (t.waiting_on === 'team' || t.waiting_on === 'external'))
      ));
    const validTriggers = triggers.filter(t => {
      if (t.kind === 'periodic_stagnation_check' && rec.manual_override !== 'on' && !hasActionableExecuteNow) {
        return false;
      }
      return supSvc.isActionFresh(roomId, {
        stopEpoch: t.stop_epoch,
        taskId: t.task_id || null,
        goalRevision: t.goal_revision ?? null,
        allowWhileStopped: t.from_hub === true,
        allowCompleted: t.kind === 'normal_completion_audit',
      }).ok;
    });
    const staleIds = triggers.filter(t => !validTriggers.includes(t)).map(t => t.id);
    if (staleIds.length) supSvc.ackTriggers(roomId, staleIds);
    if (!validTriggers.length) {
      const latestRec = supSvc.getRecord(roomId) || rec;
      const hadGoDormant = triggers.some(t => t?.go_dormant_after === true);
      const liveExecuteNow = (this.platform.tasks?.rawForRoom?.(roomId) || [])
        .some(t => t && t.intent === 'execute' && ['active', 'waiting'].includes(t.status));
      if (!liveExecuteNow) {
        // Prune open watches tied to terminal tasks so they never strand the supervisor in active state.
        for (const w of supSvc.listWatches(roomId, { status: 'open' })) {
          if (!w.task_id) continue;
          const lt = this.platform.tasks?.get?.(w.task_id);
          if (!lt || ['completed', 'cancelled'].includes(lt.status)) {
            supSvc.cancelRoomWatches(roomId, 'task_terminal', { taskId: w.task_id });
          }
        }
      }
      if ((hadGoDormant || !liveExecuteNow) && latestRec.status === 'active' && latestRec.manual_override !== 'on') {
        const hasOpenWatchesNow = supSvc.listWatches(roomId, { status: 'open' }).length > 0;
        const remainingPending = (latestRec.pending_triggers || []).length > 0;
        if (!liveExecuteNow && !hasOpenWatchesNow && !remainingPending) {
          this.platform.store.save(supervisorRecords, {
            id: roomId,
            status: 'dormant',
            next_check_at: null,
            next_check_reason: null,
            updated_at: new Date().toISOString(),
          });
        }
      }
      return;
    }

    const fromHubTriggers = validTriggers.filter(t => t.from_hub === true);
    const hasHubTrigger = fromHubTriggers.length > 0;
    const isReadOnlyStoppedBatch = validTriggers.every(t => t.read_only_stopped === true);
    const nonHubTriggers = validTriggers.filter(t => !t.from_hub);
    const minNonHubEpoch = nonHubTriggers.length
      ? Math.min(...nonHubTriggers.map(t => t.stop_epoch ?? 0))
      : (this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0);
    const primaryTaskTrigger = validTriggers.find(t => t.task_id && t.kind !== 'normal_completion_audit') || null;
    const primaryTaskId = primaryTaskTrigger?.task_id || null;
    const auditTriggers = validTriggers.filter(t => t.kind === 'normal_completion_audit' && t.task_id);
    const auditTaskIds = new Set(auditTriggers.map(t => t.task_id));
    const singleAuditTaskId = auditTaskIds.size === 1 ? auditTriggers[0].task_id : null;
    const directionRecheckTriggers = validTriggers.filter(t => t.kind === 'direction_recheck' && t.task_id);
    const recheckRequestsByTask = new Map();
    for (const trig of directionRecheckTriggers) {
      const existingReq = recheckRequestsByTask.get(trig.task_id) || { evidence_refs: [], reasons: [] };
      for (const r of (Array.isArray(trig.evidence_refs) ? trig.evidence_refs : [])) {
        if (r && !existingReq.evidence_refs.includes(r)) existingReq.evidence_refs.push(r);
      }
      if (trig.recheck_reason && !existingReq.reasons.includes(trig.recheck_reason)) {
        existingReq.reasons.push(trig.recheck_reason);
      }
      recheckRequestsByTask.set(trig.task_id, existingReq);
    }
    const hasDirectionRecheckTrigger = recheckRequestsByTask.size > 0;
    const hasPeriodicScopeTrigger = validTriggers.some(t => t && (
      t.kind === 'periodic_stagnation_check'
      || (t.kind === 'correction_recheck' && t.from_periodic === true)
    ));
    const hasAuditTrigger = auditTaskIds.size > 0;
    const hasKickoffTrigger = validTriggers.some(t => t && t.kind === 'route_kickoff');
    const hasNonPolicyHubDirective = fromHubTriggers.some(t => t && !t.policy_lease_key);
    const isUserRoomMessageOnly = validTriggers.every(t => t && t.kind === 'user_room_message');

    const selection = this.resolveSupervisorModel();
    if (!selection) {
      if (hasHubTrigger && supSvc.canSendOfflineCard(roomId)) {
        supSvc.surfaceDecisionCard({
          roomId,
          title: '张力监制暂时离线（模型未就绪）',
          summary: '当前没有可用的推理模型连接，未能执行本次项目监制核查；模型恢复后将自动继续处理你的指令。',
          decisionKind: 'supervisor_brief',
          urgent: false,
        });
      }
      supSvc.releaseTriggersOnFailure(roomId, validTriggers.map(t => t.id), { backoffMs: 5 * 60_000 });
      return;
    }

    const track = this.getOrCreateTrack(roomId);
    if (!track) return;

    // Mark in_flight (NOT deleted yet — only acked AFTER commit succeeds so errors/restarts never swallow directives!)
    const validIds = validTriggers.map(t => t.id);
    supSvc.markTriggersInFlight(roomId, validIds);

    // Autonomous supervisor reviews MUST acquire & settle an autonomous model resource lease across ALL calls (Stage 1 + Stage 2 + Stage 3).
    const isAutonomousRun = !hasHubTrigger;
    const actor = { kind: 'platform', id: 'platform' };
    let autoLease = null;
    if (isAutonomousRun && this.platform.resources?.acquire) {
      try {
        autoLease = this.platform.resources.acquire('models', {
          submitted_by: actor,
          execution_actor: actor,
          origin_bot: 'platform-supervisor',
          space: { kind: 'room', id: roomId },
        }, {
          id: runId,
          reserve_tokens: 8000,
          problem_id: roomId,
          purpose: 'tension_supervisor',
          priority: 'autonomous',
          ...(selection?.connection_id ? { connection_id: selection.connection_id } : {}),
        });
      } catch {
        supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 2 * 60_000 });
        return;
      }
    }

    // Unified usage accumulator & guaranteed single settlement across Stage 1, Stage 2, and Stage 3 (including failures/aborts).
    const runUsage = { totalTokens: 0, hasTokens: false, totalCostUsd: 0, hasCost: false, costUnknown: false };
    let leaseSettled = false;
    const addStageUsage = u => {
      if (!u || typeof u !== 'object') return;
      if (u.hasTokens || (Number.isSafeInteger(u.totalTokens) && u.totalTokens >= 0)) {
        runUsage.totalTokens += Number(u.totalTokens) || 0;
        runUsage.hasTokens = true;
      }
      if (u.hasCost || (typeof u.totalCostUsd === 'number' && Number.isFinite(u.totalCostUsd) && u.totalCostUsd >= 0)) {
        runUsage.totalCostUsd += Number(u.totalCostUsd) || 0;
        runUsage.hasCost = true;
      }
      if (u.costUnknown) runUsage.costUnknown = true;
    };
    const settleLease = outcome => {
      if (leaseSettled) return;
      leaseSettled = true;
      autoLease?.finish?.({
        outcome,
        tokens: runUsage.hasTokens ? runUsage.totalTokens : null,
        ...(runUsage.hasCost ? { cost_usd: runUsage.totalCostUsd } : {}),
        ...(runUsage.costUnknown || !runUsage.hasCost ? { cost_unknown: true } : {}),
      });
    };
    const checkBudgetBeforeNextStage = () => {
      if (!isAutonomousRun || !this.platform.resources?.checkAutonomousBudget) return { allowed: true };
      const settings = this.platform.nerves?.readProactiveSettings?.() || {};
      const caps = settings.user_configured_limits || {};
      if (caps.daily_autonomous_token_limit == null && caps.daily_autonomous_cost_usd == null) return { allowed: true };
      const check = this.platform.resources.checkAutonomousBudget({
        settings,
        parentLeaseId: autoLease?.id || null,
        reserveTokens: (runUsage.hasTokens ? runUsage.totalTokens : 0) + 4000,
        estimatedCostUsd: runUsage.hasCost ? runUsage.totalCostUsd : 0,
      });
      if (!check.allowed && ['user_daily_token_cap', 'user_daily_cost_cap'].includes(check.code)) {
        return { allowed: false, code: check.code };
      }
      return { allowed: true };
    };

    const snapshotCutoff = captureRoomSnapshotCutoff(this.platform.store);
    const snapshotLedgerDirIds = new Set(
      (Array.isArray(rec?.ledger?.user_directives) ? rec.ledger.user_directives : [])
        .map((d, idx) => (d && typeof d === 'object' ? (d.id || (d.message_id ? `hub_msg:${d.message_id}` : `hub_dir:${d.at || idx}:${idx}`)) : null))
        .filter(Boolean),
    );
    // Freeze ONE task snapshot at the start of the review so Stage 2, Stage 3, and commit freshness all share the exact same task revisions!
    const frozenRawLiveTasks = (this.platform.tasks?.rawForRoom?.(roomId) || [])
      .filter(t => t && ['active', 'waiting'].includes(t.status))
      .map(t => structuredClone(t));
    const frozenRawAuditTasks = [];
    const seenFrozenAuditIds = new Set();
    for (const trig of auditTriggers) {
      if (!trig.task_id || seenFrozenAuditIds.has(trig.task_id)) continue;
      seenFrozenAuditIds.add(trig.task_id);
      const t = this.platform.tasks?.get?.(trig.task_id);
      if (t && t.room_id === roomId) frozenRawAuditTasks.push(structuredClone(t));
    }
    const startTaskRevMap = new Map();
    for (const t of frozenRawLiveTasks) startTaskRevMap.set(t.id, t.goal_revision || 1);
    for (const t of frozenRawAuditTasks) startTaskRevMap.set(t.id, t.goal_revision || 1);
    for (const trig of validTriggers) {
      if (trig.task_id && !startTaskRevMap.has(trig.task_id) && Number.isSafeInteger(trig.goal_revision)) {
        startTaskRevMap.set(trig.task_id, trig.goal_revision);
      }
    }

    const prevUserObjective = (rec?.ledger?.user_objective && Array.isArray(rec.ledger.user_objective.objectives))
      ? rec.ledger.user_objective
      : null;
    const prevObjRev = Number(prevUserObjective?.objective_revision) || 0;
    const prevDirectionState = (rec?.ledger?.direction_state && typeof rec.ledger.direction_state === 'object')
      ? rec.ledger.direction_state
      : null;
    const prevOpenConcerns = normalizeOpenConcerns(rec?.ledger?.open_concerns || [], snapshotCutoff.atIso);

    let activeUserObjective = prevUserObjective;
    let userObjectiveUpdatedThisRun = false;
    let objectiveChangedThisRun = false;
    let userSources = null;
    let frozenDirectionChecks = null; // Map<taskId, check> when Stage 2 runs and succeeds
    let effectiveDirectionChecksMap = new Map(); // fresh Stage 2 checks + valid undelivered ledger `correct` findings
    let directionTaskSignatures = {};
    let linkedSeqsByTask = new Map();
    let selectedExtraRefsByTask = new Map();

    // Persist Stage 1 user_objective (and any Stage 2 unresolved direction concerns) without advancing window clocks
    // or acking pending triggers when a subsequent stage fails/aborts/hits budget.
    const persistPartialProgressIfFresh = ({ includeDirectionConcerns = false } = {}) => {
      if (isReadOnlyStoppedBatch) return;
      const stillFresh = supSvc.isActionFresh(roomId, { stopEpoch: minNonHubEpoch, allowWhileStopped: false }).ok;
      if (!stillFresh) return;
      const latest = supSvc.getRecord(roomId) || rec;
      const { user_redlines: _retiredRedlines, ...baseLedger } = latest.ledger || {};
      const patchLedger = { ...baseLedger };
      let dirty = false;
      if (userObjectiveUpdatedThisRun && activeUserObjective) {
        patchLedger.user_objective = activeUserObjective;
        dirty = true;
      }
      if (includeDirectionConcerns && frozenDirectionChecks && frozenDirectionChecks.size > 0) {
        const allRoomTasksNow = this.platform.tasks?.rawForRoom?.(roomId) || [];
        const roomTaskById = new Map(allRoomTasksNow.map(t => [t.id, t]));
        const merged = mergeOpenConcerns({
          prevConcerns: latest.ledger?.open_concerns || [],
          directionChecks: frozenDirectionChecks,
          schedulerOpenConcerns: undefined,
          deliveredAdvice: null,
          taskSignatures: directionTaskSignatures,
          roomTasksById: roomTaskById,
          objectiveRevision: Number(activeUserObjective?.objective_revision) || 0,
          nowIso: new Date().toISOString(),
        });
        patchLedger.open_concerns = merged.openConcerns;
        dirty = true;
      }
      if (dirty) {
        const tsIso = new Date().toISOString();
        patchLedger.updated_at = tsIso;
        this.platform.store.save(supervisorRecords, {
          id: roomId,
          ledger: patchLedger,
          updated_at: tsIso,
        });
      }
    };

    let parsed = null;
    let deltaObj = null;
    let deltaMsg = null;
    let model = null;
    let modelKey = null;
    let nextDeltaSigs = null;
    let pendingTurnMsgs = [];
    const startLatestSeq = this.platform.room?.lastSavedMessage?.get?.(roomId)?.sequence ?? track.lastReviewedSeq;
    try {
      const modelSelection = bindModel(this.runtime.model, selection, 'reflection');
      model = boundModel(this.runtime.model, modelSelection);
      modelKey = `${model.provider}/${model.id}/${modelSelection?.thinking_level ?? 'off'}`;

      // --- STAGE 1: Isolated Per-Room User Objective Extraction / Incremental Update ---
      if (!isReadOnlyStoppedBatch) {
        userSources = await collectRoomUserSources({
          platform: this.platform,
          roomId,
          ledger: rec?.ledger,
          cutoffSeq: snapshotCutoff.maxMessageSeq,
          cutoffIso: snapshotCutoff.atIso,
        });
        const needInitialObjective = !prevUserObjective && (
          hasPeriodicScopeTrigger || hasAuditTrigger || hasDirectionRecheckTrigger || hasKickoffTrigger || hasNonPolicyHubDirective || isUserRoomMessageOnly
        );
        const needObjectiveExtract = needInitialObjective || hasNewUserSources(prevUserObjective, userSources);

        if (needObjectiveExtract) {
          const stage1Res = await runUserObjectiveExtraction({
            runtime: this.runtime,
            platform: this.platform,
            model,
            roomId,
            prevObjective: prevUserObjective,
            userSources,
            controller,
            runId,
            isAutonomousRun,
            autoLeaseId: autoLease?.id || null,
            nowIso: snapshotCutoff.atIso,
          });
          addStageUsage(stage1Res.usage);
          if (!stage1Res.ok) {
            settleLease(stage1Res.aborted ? 'aborted' : 'failed');
            supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: stage1Res.aborted ? 2 * 60_000 : null });
            return;
          }
          activeUserObjective = stage1Res.user_objective;
          userObjectiveUpdatedThisRun = true;
          objectiveChangedThisRun = stage1Res.changed;

          // Ordinary room user questions that do not alter user objectives advance the read cursor without
          // triggering an extra direction check or resetting the global periodic clock.
          if (isUserRoomMessageOnly && !objectiveChangedThisRun) {
            const stillFresh = supSvc.isActionFresh(roomId, { stopEpoch: minNonHubEpoch, allowWhileStopped: false }).ok;
            settleLease('complete');
            if (stillFresh) {
              const latest = supSvc.getRecord(roomId) || rec;
              const { user_redlines: _retiredRedlines, ...baseLedger } = latest.ledger || {};
              const tsIso = new Date().toISOString();
              const nextSeq = Math.max(track.lastReviewedSeq, activeUserObjective.last_room_user_seq || 0, Number(startLatestSeq) || 0);
              this.platform.store.save(supervisorRecords, {
                id: roomId,
                runnable: true,
                blocked_reason: null,
                last_success_at: tsIso,
                last_review_at: tsIso,
                ledger: {
                  ...baseLedger,
                  user_objective: activeUserObjective,
                  last_reviewed_seq: nextSeq,
                  updated_at: tsIso,
                },
                updated_at: tsIso,
              });
              track.lastReviewedSeq = nextSeq;
            }
            supSvc.ackTriggers(roomId, validIds);
            return;
          }
        }
      }

      // --- STAGE 2: Select Tasks via Lightweight Signatures BEFORE Expanding Evidence; Batch Selected Tasks in One Independent Direction Check ---
      const rawLiveTasksNow = frozenRawLiveTasks;
      const rawLiveExecuteTasks = rawLiveTasksNow.filter(t => t.intent === 'execute');
      const rawAuditTasks = frozenRawAuditTasks;
      const prevPeriodicMs = rec?.last_periodic_check_at ? Date.parse(rec.last_periodic_check_at) : NaN;
      const activatedMs = rec?.activated_at ? Date.parse(rec.activated_at) : NaN;
      const periodicWindowStartMs = (Number.isFinite(prevPeriodicMs) && prevPeriodicMs > 0 && prevPeriodicMs <= snapshotCutoff.atMs)
        ? prevPeriodicMs
        : ((Number.isFinite(activatedMs) && activatedMs > 0 && activatedMs <= snapshotCutoff.atMs)
          ? activatedMs
          : (snapshotCutoff.atMs - 25 * 60_000));
      const hasFocusedTrigger = validTriggers.some(t => t && (
        t.kind === 'watch_time_due'
        || t.kind === 'scheduled_checkpoint'
        || t.kind === 'normal_completion_audit'
        || t.kind === 'direction_recheck'
        || t.from_hub === true
      ));
      const isFocusedOnly = hasFocusedTrigger && !hasPeriodicScopeTrigger;
      const precomputedWindowExec = !isFocusedOnly
        ? queryRoomWindowExecutionSummary(this.platform.store, this.platform, roomId, periodicWindowStartMs, snapshotCutoff.atMs)
        : null;
      const roomSnap = this.platform.store.get('rooms', roomId);

      // Compute lightweight signatures for ALL live & audit tasks once (used for selection, scheduling, and pre-send dedup).
      const allSignatureTasksMap = new Map();
      for (const t of [...rawLiveTasksNow, ...rawAuditTasks]) allSignatureTasksMap.set(t.id, t);
      const allSignatureTasks = [...allSignatureTasksMap.values()];
      const sigBundle = !isReadOnlyStoppedBatch && allSignatureTasks.length > 0
        ? computeTaskLightweightSignatures({
            platform: this.platform,
            room: roomSnap,
            roomId,
            tasks: allSignatureTasks,
            cutoffSeq: snapshotCutoff.maxMessageSeq,
            cutoffIso: snapshotCutoff.atIso,
          })
        : {
            taskSignatures: {},
            sessionsByTask: new Map(),
            deliveriesByTask: new Map(),
            linkedSeqsByTask: new Map(),
            roomSessionIds: new Set(),
            roomLeadId: resolveRoomLeadId(this.platform, roomSnap),
          };
      directionTaskSignatures = sigBundle.taskSignatures;
      linkedSeqsByTask = sigBundle.linkedSeqsByTask;

      const candidateMap = new Map();
      if (!isReadOnlyStoppedBatch) {
        if (hasPeriodicScopeTrigger) {
          for (const t of rawLiveExecuteTasks) candidateMap.set(t.id, t);
        }
        if (hasAuditTrigger) {
          for (const t of rawAuditTasks) candidateMap.set(t.id, t);
        }
        if (hasDirectionRecheckTrigger) {
          for (const tid of recheckRequestsByTask.keys()) {
            const matched = allSignatureTasksMap.get(tid);
            if (matched) candidateMap.set(tid, matched);
          }
        }
      }
      const selectionResult = !isReadOnlyStoppedBatch
        ? selectTasksForDirectionCheck({
            candidateTasks: [...candidateMap.values()],
            allRoomTasks: allSignatureTasks,
            auditTaskIds,
            recheckRequestsByTask,
            taskSignatures: directionTaskSignatures,
            linkedSeqsByTask,
            prevDirectionState,
            prevOpenConcerns,
            activeObjRev: Number(activeUserObjective?.objective_revision) || 0,
            prevObjRev,
            objectiveChangedThisRun,
            hasPeriodicScopeTrigger,
          })
        : { selectedTasks: [], selectedTaskIds: new Set(), carriedLedgerCorrections: [] };

      selectedExtraRefsByTask = new Map();

      if (selectionResult.selectedTasks.length > 0) {
        const budgetCheck = checkBudgetBeforeNextStage();
        if (!budgetCheck.allowed) {
          persistPartialProgressIfFresh();
          settleLease('budget_stopped');
          supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 5 * 60_000 });
          return;
        }
        // Expand raw direction evidence ONLY for selected tasks, using per-task incremental cursors.
        const { taskEvidenceList, resolvedExtraRefsByTask } = collectTaskDirectionEvidence({
          platform: this.platform,
          roomId,
          selectedTasks: selectionResult.selectedTasks,
          sessionsByTask: sigBundle.sessionsByTask,
          deliveriesByTask: sigBundle.deliveriesByTask,
          roomSessionIds: sigBundle.roomSessionIds,
          prevDirectionState,
          ledger: rec?.ledger,
          cutoffSeq: snapshotCutoff.maxMessageSeq,
          cutoffIso: snapshotCutoff.atIso,
        });
        selectedExtraRefsByTask = resolvedExtraRefsByTask || new Map();
        const selectedTargetTasks = selectionResult.selectedTasks.map(s => s.task);
        const stage2Res = await runDirectionCheck({
          runtime: this.runtime,
          model,
          roomId,
          userObjective: activeUserObjective,
          userSources,
          taskEvidenceList,
          targetTasks: selectedTargetTasks,
          snapshotAtIso: snapshotCutoff.atIso,
          controller,
          runId,
          isAutonomousRun,
          autoLeaseId: autoLease?.id || null,
        });
        addStageUsage(stage2Res.usage);
        if (!stage2Res.ok) {
          // Preserve original window start, per-task cursors & pending triggers so scheduling success can NEVER skip a missed check!
          persistPartialProgressIfFresh();
          settleLease(stage2Res.aborted ? 'aborted' : 'failed');
          supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: stage2Res.aborted ? 2 * 60_000 : null });
          return;
        }
        frozenDirectionChecks = stage2Res.checksByTaskId;

        // If any selected task's goal_revision advanced or was cancelled mid-Stage-2, release cleanly for fresh reevaluation
        // without advancing its cursor or wasting Stage 3 tokens on stale findings.
        const anyCheckedTaskStale = selectedTargetTasks.some(t => {
          const live = this.platform.tasks?.get?.(t.id);
          if (!live || live.status === 'cancelled') return true;
          if ((live.goal_revision || 1) !== (startTaskRevMap.get(t.id) || t.goal_revision || 1)) return true;
          return false;
        });
        if (anyCheckedTaskStale) {
          persistPartialProgressIfFresh();
          settleLease('stale_mid_review');
          supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 5_000 });
          return;
        }
      }

      effectiveDirectionChecksMap = new Map();
      if (frozenDirectionChecks) {
        for (const [tid, check] of frozenDirectionChecks.entries()) effectiveDirectionChecksMap.set(tid, check);
      }
      for (const carried of selectionResult.carriedLedgerCorrections) {
        if (!effectiveDirectionChecksMap.has(carried.task_id)) {
          effectiveDirectionChecksMap.set(carried.task_id, carried);
        }
      }

      // --- STAGE 3: Global Scheduling Review (sees handoffs & post-handoff execution even when Stage 2 is skipped; sole producer of lead_advice) ---
      const stage3BudgetCheck = checkBudgetBeforeNextStage();
      if (!stage3BudgetCheck.allowed) {
        persistPartialProgressIfFresh({ includeDirectionConcerns: true });
        settleLease('budget_stopped');
        supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 5 * 60_000 });
        return;
      }

      // Clean context on every autonomous review so the supervisor evaluates fresh from the user's end goal
      // without inheriting sunk-cost production context; only reuse warm track for rapid Hub user exchanges.
      const canReuseTrack = Boolean(
        !isAutonomousRun
        && Array.isArray(track.history) && track.history.length > 0
        && track.turns < SUPERVISOR_MAX_TRACK_TURNS
        && track.modelKey === modelKey
        && track.lastUsedMs > 0
        && (Date.now() - track.lastUsedMs) < SUPERVISOR_TRACK_IDLE_TTL_MS
        && track.lastHistoryTokens < SUPERVISOR_MAX_TRACK_TOKENS,
      );
      if (!canReuseTrack) {
        track.history = [];
        track.turns = 0;
        track.lastDeltaSigs = null;
        track.lastHistoryTokens = 0;
      }
      const citedRefs = (activeUserObjective?.objectives || []).flatMap(o => (Array.isArray(o.refs) ? o.refs : []));
      const citedUserSources = (userSources && citedRefs.length)
        ? resolveCitedUserSources(userSources, citedRefs)
        : null;
      deltaObj = this.buildRoomDeltaSnapshot(roomId, track, validTriggers, {
        snapshotCutoff,
        userObjectiveOverride: activeUserObjective,
        frozenDirectionChecks: effectiveDirectionChecksMap.size > 0 ? [...effectiveDirectionChecksMap.values()] : null,
        citedUserSources,
        precomputedWindowExec,
        frozenTasks: { rawTasks: frozenRawLiveTasks, completedAuditTasks: frozenRawAuditTasks },
      });
      const {
        _host_profile_mtime_ms: _ignoredHpMtime,
        _latest_user_seq: _ignoredUserSeq,
        _snapshot_cutoff_seq: _ignoredCutoffSeq,
        _snapshot_captured_at: _ignoredCapturedAt,
        _dispatch_snapshot: _ignoredDispatchSnap,
        _handoffs_bundle: _ignoredHandoffsBundle,
        ...wireDelta
      } = deltaObj;
      const deltaBuilt = buildCompactSupervisorWireDelta(
        wireDelta,
        canReuseTrack ? track.lastDeltaSigs : null,
      );
      const compactWireDelta = deltaBuilt.payload;
      nextDeltaSigs = deltaBuilt.sigs;
      deltaMsg = textMessage(compactWireDelta, Date.now());
      // Only a warm Hub exchange can include history. Autonomous reviews always
      // send the room anchor and a complete, freshly ordered snapshot.
      const messages = [
        track.anchorMessage,
        ...track.history,
        deltaMsg,
      ];

      const auxResult = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        systemPrompt: SUPERVISOR_SYSTEM_PROMPT,
        messages,
        roomId,
        actor,
        allowReadOnlyEngine: true,
        readOnlyMode: true,
        maxSteps: 16,
        checkpointInterval: 6,
        streamOptions: {
          signal: controller.signal,
          cacheSessionId: `tension-supervisor:${roomId}`,
          usageContext: {
            purpose: isAutonomousRun ? 'tension_supervisor' : 'tension_supervisor_hub',
            botId: 'platform-supervisor',
            roomId,
            sessionId: `tension-supervisor:${roomId}`,
            runId,
            stage: 'schedule',
            chargeAccount: 'host',
            ...(autoLease?.id ? { hostUsageId: autoLease.id } : {}),
            submittedBy: actor,
          },
        },
        enableTools: true,
      });

      const s3Tokens = Number.isSafeInteger(auxResult?.totalTokens)
        ? auxResult.totalTokens
        : (Number.isSafeInteger(auxResult?.message?.usage?.totalTokens) ? auxResult.message.usage.totalTokens : null);
      const s3RawCost = auxResult?.totalCostUsd !== undefined
        ? auxResult.totalCostUsd
        : (auxResult?.message?.usage?.cost?.total ?? auxResult?.message?.usage?.cost ?? null);
      const s3CostUsd = s3RawCost !== null && s3RawCost !== undefined && Number.isFinite(Number(s3RawCost)) && Number(s3RawCost) >= 0
        ? Number(s3RawCost)
        : undefined;
      addStageUsage({
        totalTokens: s3Tokens,
        hasTokens: s3Tokens !== null,
        totalCostUsd: s3CostUsd,
        hasCost: s3CostUsd !== undefined,
        costUnknown: Boolean(auxResult?.costUnknown || s3CostUsd === undefined),
      });

      if (controller.signal.aborted || auxResult?.aborted || auxResult?.budgetStopped) {
        persistPartialProgressIfFresh({ includeDirectionConcerns: true });
        settleLease(auxResult?.budgetStopped ? 'budget_stopped' : 'aborted');
        supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 2 * 60_000 });
        return;
      }
      parsed = extractJsonObject(auxResult?.text || '');
      if (!parsed || typeof parsed !== 'object') {
        persistPartialProgressIfFresh({ includeDirectionConcerns: true });
        settleLease('unparseable');
        supSvc.releaseTriggersOnFailure(roomId, validIds);
        return;
      }
      pendingTurnMsgs = Array.isArray(auxResult?.turnMessages) && auxResult.turnMessages.length
        ? auxResult.turnMessages
        : (auxResult?.message ? [auxResult.message] : []);
      settleLease('complete');
    } catch (err) {
      const partial = err?.partialUsage || null;
      if (partial) {
        addStageUsage({
          totalTokens: Number.isSafeInteger(partial.totalTokens) ? partial.totalTokens : null,
          hasTokens: Number.isSafeInteger(partial.totalTokens),
          totalCostUsd: typeof partial.totalCostUsd === 'number' && Number.isFinite(partial.totalCostUsd) ? partial.totalCostUsd : undefined,
          hasCost: typeof partial.totalCostUsd === 'number' && Number.isFinite(partial.totalCostUsd),
          costUnknown: Boolean(partial.costUnknown || typeof partial.totalCostUsd !== 'number'),
        });
      }
      persistPartialProgressIfFresh({ includeDirectionConcerns: true });
      settleLease(controller.signal.aborted ? 'aborted' : 'failed');
      supSvc.releaseTriggersOnFailure(roomId, validIds);
      throw err;
    }

    const commitSupervisorTrack = () => {
      if (!pendingTurnMsgs.length || !deltaMsg) return;
      // Persist only the compact final assistant verdict into the cross-review warm track
      // instead of dragging multi-step raw toolCall/toolResult dumps across future reviews
      // (intra-review steps still append verbatim inside aux-tool-loop for warm KV-cache hits).
      const finalAssistant = [...pendingTurnMsgs].reverse().find(m => m?.role === 'assistant') || null;
      const finalText = (finalAssistant?.content || [])
        .filter(p => p?.type === 'text' && typeof p.text === 'string')
        .map(p => p.text)
        .join('')
        .trim();
      const hasIntermediateTools = pendingTurnMsgs.length > 1
        || (finalAssistant?.content || []).some(p => p?.type === 'toolCall');
      if (hasIntermediateTools) {
        const compactVerdictText = finalText || (parsed ? JSON.stringify(parsed) : '');
        if (!compactVerdictText) return;
        track.history.push(deltaMsg, {
          role: 'assistant',
          content: [{ type: 'text', text: compactVerdictText }],
          timestamp: finalAssistant?.timestamp || Date.now(),
        });
      } else if (finalAssistant) {
        track.history.push(deltaMsg, finalAssistant);
      } else {
        return;
      }
      track.turns += 1;
      track.lastUsedMs = Date.now();
      track.modelKey = modelKey;
      track.lastDeltaSigs = nextDeltaSigs;
      const fixedOverheadTokens = contextTokens([{ role: 'system', content: SUPERVISOR_SYSTEM_PROMPT }]) + 1500;
      track.lastHistoryTokens = fixedOverheadTokens + contextTokens([track.anchorMessage, ...track.history]);
      if (track.lastHistoryTokens >= SUPERVISOR_MAX_TRACK_TOKENS || track.turns >= SUPERVISOR_MAX_TRACK_TURNS) {
        track.history = [];
        track.turns = 0;
        track.lastDeltaSigs = null;
        track.lastHistoryTokens = 0;
      }
    };

    // Wrap entire commit phase in try/catch so ANY failure releases in_flight triggers back to pending instead of stranding them (#04)!
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const maxSeqInDelta = Math.max(track.lastReviewedSeq, Number(deltaObj._latest_user_seq) || 0, Number(startLatestSeq) || 0);

      // Pure stopped-room read-only Hub queries NEVER upgrade to executable permissions even if user unstopped the room mid-flight (#05)!
      const execRoomFresh = isReadOnlyStoppedBatch
        ? { ok: false, reason: 'originated_while_stopped_read_only' }
        : supSvc.isActionFresh(roomId, { stopEpoch: minNonHubEpoch, allowWhileStopped: false });
      const hubRoomFresh = hasHubTrigger ? supSvc.isActionFresh(roomId, { allowWhileStopped: true }) : { ok: false };

      const verifyLiveTaskFresh = (rawId, { allowCompletedAudit = false } = {}) => {
        const liveTask = resolveLiveTaskInRoom(this.platform, roomId, rawId, {
          allowCompletedIds: allowCompletedAudit ? auditTaskIds : null,
        });
        if (!liveTask) return null;
        if (!startTaskRevMap.has(liveTask.id)) return null; // Reject tasks not present in start snapshot!
        const expectedRev = startTaskRevMap.get(liveTask.id);
        const trigSnap = validTriggers.find(t => t.task_id === liveTask.id);
        const fresh = supSvc.isActionFresh(roomId, {
          stopEpoch: trigSnap?.stop_epoch ?? minNonHubEpoch,
          taskId: liveTask.id,
          goalRevision: expectedRev,
          allowWhileStopped: false,
          allowCompleted: Boolean(allowCompletedAudit && auditTaskIds.has(liveTask.id)),
        });
        if (!fresh.ok) return null;
        if ((liveTask.goal_revision || 1) !== expectedRev) return null;
        return { task: liveTask, expectedRev };
      };

      const curRec = supSvc.getRecord(roomId) || rec;
      const room = this.platform.store.get('rooms', roomId);
      let lastCorrectionAt = curRec.last_correction_at || null;
      let lastCorrectionMsgId = curRec.last_correction_msg_id || null;

      // Scoped side-effect dedup keys: never let advice sent for Task A block sibling Task B when Task B retries!
      const addDedupKey = key => {
        this.committedSideEffects.add(key);
        if (this.committedSideEffects.size > 400) {
          const first = this.committedSideEffects.values().next().value;
          if (first) this.committedSideEffects.delete(first);
        }
      };
      const adviceScopeTriggerIds = targetTaskId => {
        if (!targetTaskId) return validTriggers.filter(t => !t.task_id).map(t => t.id);
        const matching = validTriggers.filter(t => t.task_id === targetTaskId || !t.task_id).map(t => t.id);
        return matching.length ? matching : validIds;
      };
      const hasAdviceSentFor = (targetTaskId, isDir, probKey) => {
        const scopeIds = adviceScopeTriggerIds(targetTaskId);
        const suffix = `lead_advice:${targetTaskId || 'room'}:${isDir ? 'dir' : 'disp'}:${probKey || 'default'}`;
        return scopeIds.some(tid => this.committedSideEffects.has(`${roomId}:${tid}:${suffix}`));
      };
      const markAdviceSentFor = (targetTaskId, isDir, probKey) => {
        const scopeIds = adviceScopeTriggerIds(targetTaskId);
        const suffix = `lead_advice:${targetTaskId || 'room'}:${isDir ? 'dir' : 'disp'}:${probKey || 'default'}`;
        for (const tid of scopeIds) addDedupKey(`${roomId}:${tid}:${suffix}`);
      };
      const hasSideEffectSent = kind => {
        const scopeIds = kind === 'hub_reply' ? fromHubTriggers.map(t => t.id) : validIds;
        return scopeIds.some(tid => this.committedSideEffects.has(`${roomId}:${tid}:${kind}`));
      };
      const markSideEffectSent = kind => {
        const scopeIds = kind === 'hub_reply' ? fromHubTriggers.map(t => t.id) : validIds;
        for (const tid of scopeIds) addDedupKey(`${roomId}:${tid}:${kind}`);
      };

      // 1. Project advice routed EXCLUSIVELY to this room's Summon lead via enqueueStewardEvent (never broadcast, never directly to specialists, never automatic Hub escalation cards).
      const corr = (parsed.lead_advice && typeof parsed.lead_advice === 'object')
        ? parsed.lead_advice
        : ((parsed.public_correction && typeof parsed.public_correction === 'object') ? parsed.public_correction : null);
      const hasRoomWidePeriodic = hasPeriodicScopeTrigger;
      const distinctNonAuditTaskIds = [...new Set(validTriggers
        .filter(t => t.task_id && t.kind !== 'normal_completion_audit')
        .map(t => t.task_id))];
      const scopedTaskIds = new Set([
        ...(deltaObj.tasks || []).map(t => t.id),
        ...auditTaskIds,
      ]);
      const unambiguousTaskId = scopedTaskIds.size === 1 && auditTaskIds.size === 0
        ? deltaObj.tasks[0].id
        : (!hasRoomWidePeriodic && auditTaskIds.size === 0 && distinctNonAuditTaskIds.length === 1 ? distinctNonAuditTaskIds[0] : null);
      const activeObjRev = Number(activeUserObjective?.objective_revision) || 0;
      const curAdvisedProblems = (curRec.ledger?.advised_problems && typeof curRec.ledger.advised_problems === 'object')
        ? { ...curRec.ledger.advised_problems }
        : {};
      const curNormalizedConcerns = normalizeOpenConcerns(curRec.ledger?.open_concerns || [], nowIso);

      // Check mid-flight user sources unconditionally before committing advice OR silent final-audit acks!
      let midFlightUserSeq = null;
      let midFlightHubSource = null;
      if (execRoomFresh.ok && (hasAuditTrigger || (corr && typeof corr.text === 'string' && corr.text.trim()))) {
        let liveLatestUserSeq = 0;
        try {
          const latestUserRow = this.platform.store.db.prepare(`
            SELECT rowid AS sequence FROM records
            WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')='user'
              AND COALESCE(json_extract(data,'$.excludeFromContext'), 0) != 1
              AND json_extract(data,'$.delegatedBy') IS NULL
            ORDER BY rowid DESC LIMIT 1
          `).get(roomId);
          liveLatestUserSeq = Number(latestUserRow?.sequence) || 0;
        } catch {}
        if (liveLatestUserSeq > (Number(deltaObj._latest_user_seq) || 0)) {
          midFlightUserSeq = liveLatestUserSeq;
        } else if (hasNewHubDirectiveSince(
          this.platform.store,
          supSvc,
          roomId,
          deltaObj._snapshot_cutoff_seq || snapshotCutoff.maxMessageSeq,
          deltaObj._snapshot_captured_at || snapshotCutoff.atIso,
          snapshotLedgerDirIds,
        )) {
          midFlightHubSource = 'hub_directive';
        }
      }

      let deferredCorrectionSeq = midFlightUserSeq;
      let deferredNewUserSource = midFlightHubSource;
      let deferredDispatchReason = null;
      let deferredBoundTaskId = null;
      let partialDeferredItems = [];
      let heldMissingLead = false;
      let deliveredAdvice = null;
      let suppressedUnchangedAdvice = null;

      if (execRoomFresh.ok && corr && typeof corr.text === 'string' && corr.text.trim()) {
        const boundTaskId = corr.task_id
          || unambiguousTaskId
          || (scopedTaskIds.size === 1 ? singleAuditTaskId : null);
        const verified = boundTaskId ? verifyLiveTaskFresh(boundTaskId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
        const corrFresh = boundTaskId ? Boolean(verified) : true;
        const tidForAdvice = verified?.task?.id || null;
        const rawStepId = typeof corr.step_id === 'string' && corr.step_id.trim() ? corr.step_id.trim() : null;
        const boundStep = (rawStepId && verified?.task)
          ? ((verified.task.steps || []).find(s => s && s.id === rawStepId) || null)
          : null;
        const rawCorrSessionId = typeof corr.session_id === 'string' && corr.session_id.trim() ? corr.session_id.trim() : null;

        // Platform verification: ONLY effectiveDirectionChecksMap (fresh Stage 2 findings + valid inherited
        // undelivered `correct` findings) is authoritative — NEVER fall back to stale ledger concerns after
        // Stage 2 already cleared them as `ok`, and never let self-declared `advice_kind` bypass dispatch checks!
        const dirCheckForAdvice = tidForAdvice ? (effectiveDirectionChecksMap.get(tidForAdvice) || null) : null;
        const existingDirConcern = tidForAdvice
          ? curNormalizedConcerns.find(c => c.kind === 'direction' && c.task_id === tidForAdvice)
          : null;
        const validCorrectForTask = dirCheckForAdvice?.verdict === 'correct' ? dirCheckForAdvice : null;
        const explicitAdviceKind = typeof corr.advice_kind === 'string' ? corr.advice_kind.trim().toLowerCase() : '';
        const rawCorrKey = typeof corr.problem_key === 'string' && corr.problem_key.trim() ? corr.problem_key.trim().slice(0, 80) : null;
        const matchesValidIndependentCorrect = Boolean(
          validCorrectForTask
          && validCorrectForTask.problem_key
          && rawCorrKey
          && rawCorrKey.toLowerCase() === validCorrectForTask.problem_key.toLowerCase(),
        );
        const isDirectionAdvice = explicitAdviceKind !== 'dispatch' && matchesValidIndependentCorrect;
        const effectiveProblemKey = isDirectionAdvice
          ? validCorrectForTask.problem_key
          : rawCorrKey;
        const alreadySentForTask = hasAdviceSentFor(tidForAdvice, isDirectionAdvice, effectiveProblemKey);
        const adviceKindTag = isDirectionAdvice ? 'dir' : 'disp';
        const problemLookupKey = effectiveProblemKey ? `${tidForAdvice || 'room'}:${adviceKindTag}:${effectiveProblemKey}` : null;
        const prevAdvised = (problemLookupKey && curAdvisedProblems[problemLookupKey])
          || (isDirectionAdvice && existingDirConcern?.last_advised_at && (
              !effectiveProblemKey
              || (existingDirConcern.problem_key && existingDirConcern.problem_key.toLowerCase() === effectiveProblemKey.toLowerCase())
            )
            ? {
                at: existingDirConcern.last_advised_at,
                fact_sig: existingDirConcern.last_advised_sig,
                done_steps: existingDirConcern.last_advised_done_steps || [],
                task_status: existingDirConcern.last_advised_status || null,
                latest_msg_seq: existingDirConcern.last_advised_msg_seq || 0,
              }
            : null);

        const taskSig = tidForAdvice
          ? (directionTaskSignatures[tidForAdvice] || {
              goal_revision: verified.task.goal_revision || 1,
              status: verified.task.status,
              done_steps: (verified.task.steps || []).filter(s => s && s.status === 'done').map(s => s.id).sort(),
              latest_msg_seq: 0,
              latest_lead_dispatch_seq: 0,
              latest_delivery_at: null,
              delivery_keys: [],
            })
          : null;
        const handoffsBundleNow = deltaObj._handoffs_bundle || null;
        const resolvedCorrSid = rawCorrSessionId
          ? resolveSessionIdPrefix(this.platform.store, roomId, rawCorrSessionId)
          : null;
        const dispatchAssignmentSig = isDirectionAdvice
          ? null
          : (verified?.task
            ? {
                owner: verified.task.owner_bot_id || null,
                step: boundStep
                  ? { id: boundStep.id, status: boundStep.status, owner: boundStep.owner || null }
                  : (verified.task.steps || []).map(s => `${s.id}:${s.status}:${s.owner || ''}`),
                lead_seq: taskSig?.latest_lead_dispatch_seq || 0,
                int_op: handoffsBundleNow?.latestInterruptedOpByTask?.get?.(tidForAdvice) || null,
                ...(resolvedCorrSid ? { sid: resolvedCorrSid, sid_op: deltaObj._dispatch_snapshot?.latestOpBySession?.[resolvedCorrSid]?.op_id || null } : {}),
              }
            : {
                room_lead_seq: handoffsBundleNow?.latestRoomLeadDispatchSeq || 0,
                int_ops: [...(handoffsBundleNow?.latestInterruptedOpBySession?.values?.() || [])].sort(),
                ...(resolvedCorrSid ? { sid: resolvedCorrSid } : {}),
              });
        const curFactSig = buildRelevantAdviceSig({
          kind: isDirectionAdvice ? 'direction' : 'dispatch',
          sig: taskSig,
          objectiveRevision: activeObjRev,
          evidenceRefs: isDirectionAdvice ? (validCorrectForTask?.evidence_refs || []) : [],
          assignmentSig: dispatchAssignmentSig,
        });
        const prevDoneSet = new Set(Array.isArray(prevAdvised?.done_steps) ? prevAdvised.done_steps : []);
        const hasNewDoneStep = Boolean(taskSig && taskSig.done_steps.some(sid => !prevDoneSet.has(sid)));
        const hasNewTaskCompleted = Boolean(verified?.task?.status === 'completed' && prevAdvised?.task_status !== 'completed');
        const hasNewCompletionClaim = hasNewDoneStep || hasNewTaskCompleted;
        // Reconsider advised_problems on relevant evidence and assignment changes only;
        // routine new messages and routine write ops alone do NOT lift suppression.
        const isUnchangedSinceLastAdvice = Boolean(
          prevAdvised
          && prevAdvised.fact_sig
          && curFactSig
          && prevAdvised.fact_sig === curFactSig
          && !hasNewCompletionClaim
          && !hasHubTrigger,
        );

        const lastCorrMs = lastCorrectionAt ? (Date.parse(lastCorrectionAt) || 0) : 0;
        const prevAdvisedMs = prevAdvised?.at
          ? (Date.parse(prevAdvised.at) || 0)
          : (problemLookupKey && problemLookupKey === curRec.ledger?.last_problem_key ? lastCorrMs : 0);
        const sameProblem = Boolean(problemLookupKey && (prevAdvised || problemLookupKey === curRec.ledger?.last_problem_key));
        // Within 3-min cooldown, a new unsupported completion claim counts as new facts; unchanged state does not repeat reminders.
        const cooledDown = !isUnchangedSinceLastAdvice
          && (!sameProblem || hasHubTrigger || hasNewCompletionClaim || (nowMs - prevAdvisedMs) >= PUBLIC_CORRECTION_COOLDOWN_MS);

        if (isUnchangedSinceLastAdvice && tidForAdvice) {
          suppressedUnchangedAdvice = {
            task_id: tidForAdvice,
            problem_key: effectiveProblemKey,
            is_direction: isDirectionAdvice,
          };
        }
        if (corrFresh && !alreadySentForTask && cooledDown && room) {
          if (midFlightUserSeq || midFlightHubSource) {
            deferredBoundTaskId = tidForAdvice;
          } else {
            // Scoped pre-send recheck:
            // - Direction corrections NEVER cancel over new write sessions or routine progress chatter; only explicit stage status changes defer.
            // - Normal dispatch/resumption advice rechecks related handoffs, original-session resumption, and live work:
            //   drop a resumed session's request while preserving other unresolved actions!
            let finalAdviceText = corr.text.trim();
            let cancelledByResumption = false;

            const evaluateDispatchScope = ({ itemTaskId, itemStepId, itemTargetBot, itemSessionId }) => {
              const snap = deltaObj._dispatch_snapshot;
              let resolvedSessionOwner = null;
              if (itemSessionId) {
                if (hasSessionResumedSinceSnapshot(this.platform.store, roomId, itemSessionId, snap, deltaObj._snapshot_captured_at)) {
                  return { status: 'drop_resumed', reason: `session_resumed:${String(itemSessionId).slice(0, 8)}` };
                }
                const resolvedSid = resolveSessionIdPrefix(this.platform.store, roomId, itemSessionId);
                const sessRec = resolvedSid ? this.platform.store?.get?.('platform-sessions', resolvedSid) : null;
                resolvedSessionOwner = sessRec?.execution_actor?.id || sessRec?.owner?.id || null;
              }
              const effectiveTargetBot = itemTargetBot || resolvedSessionOwner || null;
              const itemVerified = itemTaskId ? verifyLiveTaskFresh(itemTaskId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
              if (itemTaskId && !itemVerified) {
                return { status: 'defer', reason: `task_stale:${String(itemTaskId).slice(0, 8)}` };
              }
              const resolvedTid = itemVerified?.task?.id || null;
              const resolvedStep = (itemStepId && itemVerified?.task)
                ? ((itemVerified.task.steps || []).find(s => s && s.id === itemStepId) || null)
                : null;
              if (hasNewRelatedHandoffSince(this.platform.store, roomId, deltaObj._snapshot_cutoff_seq || snapshotCutoff.maxMessageSeq, {
                taskId: resolvedTid,
                targetBotId: effectiveTargetBot || resolvedStep?.owner || null,
                sessionId: itemSessionId || null,
                roomLeadId: snap?.roomLeadId || null,
                roomSessionIds: snap?.roomSessionIds || null,
              })) {
                return { status: 'defer', reason: `handoff_changed:${(resolvedTid || 'room').slice(0, 8)}` };
              }
              if (itemVerified?.task && snap) {
                const tid = itemVerified.task.id;
                const prevTaskSnap = snap.tasks?.[tid] || null;
                const prevWriteSessions = (snap.writeSessions || []).filter(s => s.task_id === tid);
                const prevSessionMap = new Map(prevWriteSessions.map(s => [s.id, s]));
                const candidateWriteMap = new Map();
                const addWriteCandidate = s => {
                  if (!s?.id || s.authority_revoked || s.access === 'read' || s.sandbox === 'read-only') return;
                  if (s.task_id !== tid) return;
                  const sRoom = s.origin_room?.id || (s.space?.kind === 'room' ? s.space.id : null);
                  if (sRoom !== roomId) return;
                  candidateWriteMap.set(s.id, s);
                };
                for (const s of (this.platform.executions?.liveSessions?.() || [])) {
                  if (s && s.control?.state === 'active' && LIVE_SESSION_STATUSES.has(s.status)) addWriteCandidate(s);
                }
                if (deltaObj._snapshot_captured_at && this.platform.store?.db) {
                  try {
                    const recentRows = this.platform.store.db.prepare(`
                      SELECT data FROM records
                      WHERE kind='platform-sessions'
                        AND json_extract(data,'$.task_id')=?
                        AND (json_extract(data,'$.created_at') > ? OR updated_at > ?)
                    `).all(tid, deltaObj._snapshot_captured_at, deltaObj._snapshot_captured_at);
                    for (const row of recentRows) {
                      try { addWriteCandidate(JSON.parse(row.data)); } catch {}
                    }
                  } catch {}
                }
                const changedOrNewWriteSessions = [...candidateWriteMap.values()].filter(s => {
                  const prev = prevSessionMap.get(s.id) || null;
                  // Reuse the unified session progress/resumption check so a session that restarted and failed/interrupted again
                  // is NEVER mistaken for active work_started!
                  return evaluateSessionProgressSinceSnapshot(
                    this.platform.store,
                    roomId,
                    s.id,
                    snap,
                    deltaObj._snapshot_captured_at,
                    prev,
                  ).progressing;
                });
                if (resolvedStep) {
                  const prevStep = prevTaskSnap?.steps?.[resolvedStep.id] || null;
                  const stepChanged = Boolean(prevStep && (
                    prevStep.status !== resolvedStep.status
                    || (prevStep.owner || null) !== (resolvedStep.owner || null)
                  ));
                  const relevantBots = new Set([resolvedStep.owner || null, effectiveTargetBot].filter(Boolean));
                  const relevantSessionStarted = relevantBots.size > 0 && changedOrNewWriteSessions.some(s => {
                    const botId = s.execution_actor?.id || s.owner?.id || null;
                    return Boolean(botId && relevantBots.has(botId));
                  });
                  if (stepChanged || relevantSessionStarted) {
                    return { status: 'defer', reason: stepChanged ? `step_changed:${resolvedStep.id}` : `work_started:${resolvedStep.id}` };
                  }
                } else {
                  const ownerChanged = Boolean(!effectiveTargetBot && prevTaskSnap && (prevTaskSnap.owner_bot_id || null) !== (itemVerified.task.owner_bot_id || null));
                  const anyStepChanged = Boolean(!effectiveTargetBot && prevTaskSnap && (itemVerified.task.steps || []).some(s => {
                    const ps = prevTaskSnap.steps?.[s.id];
                    return ps && (ps.status !== s.status || (ps.owner || null) !== (s.owner || null));
                  }));
                  const relevantSessionStarted = effectiveTargetBot
                    ? changedOrNewWriteSessions.some(s => (s.execution_actor?.id || s.owner?.id) === effectiveTargetBot)
                    : changedOrNewWriteSessions.length > 0;
                  if (ownerChanged || anyStepChanged || relevantSessionStarted) {
                    return { status: 'defer', reason: relevantSessionStarted ? `work_started:${tid.slice(0, 8)}` : `dispatch_changed:${tid.slice(0, 8)}` };
                  }
                }
              }
              return { status: 'keep', reason: null };
            };

            if (isDirectionAdvice) {
              if (verified?.task && deltaObj._dispatch_snapshot) {
                const prevTaskSnap = deltaObj._dispatch_snapshot.tasks?.[verified.task.id] || null;
                const stageStatusChange = hasDirectionStageStatusChanged(prevTaskSnap, verified.task);
                if (stageStatusChange) {
                  deferredDispatchReason = stageStatusChange;
                  deferredBoundTaskId = verified.task.id;
                }
              }
            } else {
              const rawItems = Array.isArray(corr.items)
                ? corr.items.filter(it => it && typeof it === 'object' && typeof it.text === 'string' && it.text.trim())
                : [];
              const explicitTargetBot = typeof corr.target_bot_id === 'string' && corr.target_bot_id.trim()
                ? corr.target_bot_id.trim()
                : null;
              if (rawItems.length > 0) {
                const keptItems = [];
                const deferItems = [];
                for (const it of rawItems) {
                  const itemTaskId = (typeof it.task_id === 'string' && it.task_id.trim()) ? it.task_id.trim() : tidForAdvice;
                  const itemStepId = (typeof it.step_id === 'string' && it.step_id.trim()) ? it.step_id.trim() : (boundStep?.id || null);
                  const itemTargetBot = (typeof it.target_bot_id === 'string' && it.target_bot_id.trim()) ? it.target_bot_id.trim() : null;
                  const itemSessionId = (typeof it.session_id === 'string' && it.session_id.trim()) ? it.session_id.trim() : null;
                  const checkRes = evaluateDispatchScope({ itemTaskId, itemStepId, itemTargetBot, itemSessionId });
                  if (checkRes.status === 'keep') keptItems.push(it);
                  else if (checkRes.status === 'defer' && checkRes.reason) {
                    deferItems.push({ taskId: itemTaskId, reason: checkRes.reason });
                  }
                }
                if (keptItems.length === 0) {
                  if (deferItems.length > 0) {
                    deferredDispatchReason = deferItems[0].reason;
                    deferredBoundTaskId = deferItems[0].taskId || tidForAdvice;
                  } else {
                    cancelledByResumption = true;
                  }
                } else if (keptItems.length < rawItems.length) {
                  // Drop resumed items and send remaining ready items immediately, while queuing deferred items for recheck!
                  finalAdviceText = keptItems.length === 1
                    ? keptItems[0].text.trim()
                    : keptItems.map((it, idx) => `${idx + 1}. ${it.text.trim()}`).join('\n');
                  if (deferItems.length > 0) {
                    partialDeferredItems = deferItems;
                  }
                }
              } else {
                // Single-text dispatch advice: also inspect allocation.uncovered_by_handoff for any resumed original session.
                const uncoveredList = Array.isArray(parsed.allocation?.uncovered_by_handoff)
                  ? parsed.allocation.uncovered_by_handoff.filter(u => u && typeof u === 'object')
                  : [];
                const resumedUncovered = uncoveredList.filter(u =>
                  typeof u.session_id === 'string' && u.session_id.trim()
                  && hasSessionResumedSinceSnapshot(this.platform.store, roomId, u.session_id.trim(), deltaObj._dispatch_snapshot, deltaObj._snapshot_captured_at),
                );
                if (rawCorrSessionId && hasSessionResumedSinceSnapshot(this.platform.store, roomId, rawCorrSessionId, deltaObj._dispatch_snapshot, deltaObj._snapshot_captured_at)) {
                  const hasOtherUnresolved = uncoveredList.length > Math.max(1, resumedUncovered.length);
                  if (hasOtherUnresolved) {
                    deferredDispatchReason = `session_resumed_partial:${rawCorrSessionId.slice(0, 8)}`;
                    deferredBoundTaskId = tidForAdvice;
                  } else {
                    cancelledByResumption = true;
                  }
                } else if (resumedUncovered.length > 0) {
                  if (resumedUncovered.length >= uncoveredList.length) {
                    cancelledByResumption = true;
                  } else {
                    deferredDispatchReason = `session_resumed_partial:${String(resumedUncovered[0].session_id).slice(0, 8)}`;
                    deferredBoundTaskId = tidForAdvice;
                  }
                } else {
                  const singleCheck = evaluateDispatchScope({
                    itemTaskId: tidForAdvice,
                    itemStepId: boundStep?.id || null,
                    itemTargetBot: explicitTargetBot,
                    itemSessionId: rawCorrSessionId,
                  });
                  if (singleCheck.status === 'drop_resumed') {
                    cancelledByResumption = true;
                  } else if (singleCheck.status === 'defer') {
                    deferredDispatchReason = singleCheck.reason;
                    deferredBoundTaskId = tidForAdvice;
                  }
                }
              }
            }

            if (!deferredDispatchReason && !cancelledByResumption && finalAdviceText) {
              const leadId = (room.lead_bot_id && Array.isArray(room.members) && room.members.includes(room.lead_bot_id))
                ? room.lead_bot_id
                : null;
              const leadBot = leadId ? this.platform.store.get('platform-bots', leadId) : null;
              const hasActiveLead = Boolean(leadBot && leadBot.enabled !== false && !leadBot.archivedAt);
              if (!hasActiveLead) {
                // Never fall back to an ordinary specialist: hold pending until the room's Summon lead recovers.
                heldMissingLead = true;
              } else {
                const ev = this.platform.tasks?.enqueueStewardEvent?.(room, leadId, {
                  id: `tension.advice:${roomId}:${verified?.task?.id || 'room'}:${nowMs}`,
                  type: 'tension.advice',
                  ...(verified?.task ? { task_id: verified.task.id, task_title: verified.task.title, goal_revision: verified.expectedRev } : {}),
                  ...(boundStep ? { step_id: boundStep.id, step_title: boundStep.title } : {}),
                  ...(effectiveProblemKey ? { problem_key: effectiveProblemKey } : {}),
                  ...(isDirectionAdvice ? { advice_kind: 'direction' } : { advice_kind: 'dispatch' }),
                  summary: finalAdviceText,
                  guidance: `张力监制独立周期复盘意见（仅送达本群主控 Summon）：${finalAdviceText}\n你可以结合最新事实决定采纳调向或维持原计划，无需单独回报采纳回执。`,
                });
                if (ev) {
                  this.platform.runtime?.wake?.();
                  markAdviceSentFor(tidForAdvice, isDirectionAdvice, effectiveProblemKey);
                  lastCorrectionAt = nowIso;
                  lastCorrectionMsgId = ev.id;
                  deliveredAdvice = {
                    task_id: tidForAdvice,
                    problem_key: effectiveProblemKey,
                    lookup_key: problemLookupKey,
                    is_direction: isDirectionAdvice,
                    fact_sig: curFactSig,
                  };
                  if (problemLookupKey && partialDeferredItems.length === 0) {
                    curAdvisedProblems[problemLookupKey] = {
                      at: nowIso,
                      task_id: tidForAdvice,
                      problem_key: effectiveProblemKey,
                      fact_sig: curFactSig,
                      done_steps: taskSig?.done_steps || [],
                      task_status: taskSig?.status || null,
                      latest_msg_seq: taskSig?.latest_msg_seq || 0,
                      objective_revision: activeObjRev,
                    };
                  }
                }
              }
            }
          }
        }
      }

      // 3a. Execute model_policy_decisions exhaustively across EVERY replied policy card in this batch BEFORE hub_reply (#06 & #08)!
      const rawPolicyDecisions = [];
      if (Array.isArray(parsed.model_policy_decisions)) rawPolicyDecisions.push(...parsed.model_policy_decisions);
      if (parsed.model_policy_decision && typeof parsed.model_policy_decision === 'object') {
        rawPolicyDecisions.push(parsed.model_policy_decision);
      }
      const policyReplyTrigs = fromHubTriggers.filter(t => t.kind === 'hub_decision_reply' && t.policy_lease_key);
      const policyOutcomes = [];
      const usedDecisionIndices = new Set();
      for (const replyTrig of policyReplyTrigs) {
        const allowedLower = Array.isArray(replyTrig.allowed_policy_actions)
          ? replyTrig.allowed_policy_actions.map(a => String(a).toLowerCase())
          : [];
        const matchIdx = rawPolicyDecisions.findIndex((mpd, idx) =>
          !usedDecisionIndices.has(idx)
          && mpd && typeof mpd === 'object'
          && typeof mpd.lease_key === 'string' && mpd.lease_key.trim() === replyTrig.policy_lease_key
          && typeof mpd.action === 'string' && allowedLower.includes(mpd.action.trim().toLowerCase()),
        );
        if (matchIdx < 0) {
          // Model omitted this card or chose an invalid action: never silently drop it or leave card stuck on "正在核对"!
          if (replyTrig.hub_message_id) {
            const cardMsg = this.platform.room?.getMessage?.(replyTrig.hub_message_id);
            if (cardMsg?.card && (!cardMsg.card.status || cardMsg.card.status === 'open')) {
              this.platform.room?.updateMessageCard?.(replyTrig.hub_message_id, {
                updated_status_note: '文字回复未明确匹配任一策略选项，请直接点击上方按钮或回复更明确的选项',
              });
            }
          }
          policyOutcomes.push({ lease_key: replyTrig.policy_lease_key, status: 'needs_clarification', detail: '未明确匹配可选动作，需点击按钮或补充说明' });
          continue;
        }
        usedDecisionIndices.add(matchIdx);
        const cleanAction = rawPolicyDecisions[matchIdx].action.trim().toLowerCase();
        try {
          const res = supSvc.resolveModelPolicyAction(replyTrig.policy_lease_key, cleanAction, {
            messageId: replyTrig.hub_message_id,
            decisionId: replyTrig.decision_id,
          });
          policyOutcomes.push({ lease_key: replyTrig.policy_lease_key, status: 'applied', detail: res?.status_label || '已生效' });
        } catch (err) {
          if (replyTrig.hub_message_id) {
            const cardMsg = this.platform.room?.getMessage?.(replyTrig.hub_message_id);
            if (cardMsg?.card && (!cardMsg.card.status || cardMsg.card.status === 'open')) {
              this.platform.room?.updateMessageCard?.(replyTrig.hub_message_id, {
                updated_status_note: `未写入（${err?.message || String(err)}）`,
              });
            }
          }
          policyOutcomes.push({ lease_key: replyTrig.policy_lease_key, status: 'failed', detail: err?.message || String(err) });
        }
      }

      // 3b. Hub direct reply AFTER policy persistence, reporting factual per-card outcomes!
      const hubReply = parsed.hub_reply;
      const hasPolicyReplies = policyOutcomes.length > 0;
      const nonAppliedPolicies = policyOutcomes.filter(p => p.status !== 'applied');
      if (hubRoomFresh.ok && !hasSideEffectSent('hub_reply') && ((hubReply && typeof hubReply === 'object' && typeof hubReply.summary === 'string' && hubReply.summary.trim()) || hasPolicyReplies)) {
        const replySummary = typeof hubReply?.summary === 'string' ? hubReply.summary.trim() : '';
        const baseSummary = nonAppliedPolicies.length
          ? '已逐项核对你的策略回复。'
          : (replySummary || '已核对并落实你的策略回复。');
        const outcomeLines = hasPolicyReplies
          ? `\n\n【策略实际处理结果】\n${policyOutcomes.map(p => `- ${p.lease_key}：${p.status === 'applied' ? `已生效（${p.detail}）` : p.status === 'needs_clarification' ? `待澄清（${p.detail}）` : `未写入（${p.detail}）`}`).join('\n')}`
          : '';
        supSvc.surfaceDecisionCard({
          roomId,
          title: hubReply?.title || `${room?.name || '项目'} · 张力监制回执`,
          summary: `${baseSummary}${outcomeLines}`,
          decisionKind: 'supervisor_brief',
          taskId: primaryTaskId || singleAuditTaskId || null,
          urgent: false,
          badge: '监制回执',
        });
        markSideEffectSent('hub_reply');
      }

      // A stopped-room query owns only its Hub response. The project may already
      // have resumed while the model was running, with new work and unread messages.
      if (isReadOnlyStoppedBatch) {
        supSvc.ackTriggers(roomId, validIds);
        commitSupervisorTrack();
        return;
      }

      // 4. Register structured watches (ONLY when room is active & bound task is still fresh at start revision!)
      let registeredNewWatch = false;
      if (execRoomFresh.ok && Array.isArray(parsed.watches)) {
        for (const w of parsed.watches.slice(0, 8)) {
          if (!w || typeof w !== 'object') continue;
          const wBoundId = w.task_id || primaryTaskId || null;
          const wVerified = wBoundId ? verifyLiveTaskFresh(wBoundId) : null;
          if (w.task_id && !wVerified) continue;
          if (!w.task_id && wBoundId && !wVerified) continue;
          const savedWatch = supSvc.registerWatch(roomId, {
            ...w,
            task_id: wVerified?.task?.id || null,
            goal_revision: wVerified?.expectedRev ?? null,
          });
          if (savedWatch?.status === 'open') registeredNewWatch = true;
        }
      }

      // 5. Record / backfill testable predictions strictly scoped to THIS active room (never create taskless orphans when bound task failed!)
      if (execRoomFresh.ok && Array.isArray(parsed.predictions) && this.platform.cognitionStore) {
        for (const pred of parsed.predictions.slice(0, 6)) {
          if (!pred || typeof pred !== 'object') continue;
          try {
            if (pred.id && ['confirmed', 'falsified'].includes(pred.status)) {
              const existing = this.platform.store.get('cognition-decisions', pred.id);
              if (existing
                && existing.room_id === roomId
                && existing.decision_type === 'supervisor_prediction'
                && existing.prediction_status === 'open') {
                this.platform.store.save('cognition-decisions', {
                  id: pred.id,
                  prediction_status: pred.status,
                  observed_outcome: String(pred.observed_outcome || '').slice(0, 400),
                  decision_change: String(pred.decision_change || '').slice(0, 300),
                  calibrated_at: nowIso,
                  updated_at: nowIso,
                });
              }
            } else if (pred.hypothesis) {
              const predBoundId = pred.task_id || primaryTaskId || singleAuditTaskId || null;
              const predTask = predBoundId ? verifyLiveTaskFresh(predBoundId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
              if (predBoundId && !predTask) continue;
              this.platform.store.save('cognition-decisions', {
                id: `pred_${randomUUID().slice(0, 10)}`,
                decision_type: 'supervisor_prediction',
                room_id: roomId,
                task_id: predTask?.task?.id || null,
                hypothesis: String(pred.hypothesis).slice(0, 320),
                falsifier: String(pred.falsifier || '').slice(0, 320),
                prediction_status: 'open',
                created_at: nowIso,
                updated_at: nowIso,
              });
            }
          } catch {}
        }
      }

      // 6. Keep rejected technical routes ONLY in the supervisor's own ledger (Summon main is the sole writer of room-tasks).
      const rawNewRejected = execRoomFresh.ok && Array.isArray(parsed.rejected_routes)
        ? parsed.rejected_routes.filter(r => r && typeof r.route === 'string' && r.route.trim())
        : [];
      const acceptedRejected = [];
      if (rawNewRejected.length) {
        const defaultBoundId = primaryTaskId || ((deltaObj.tasks?.length === 1) ? deltaObj.tasks[0].id : null);
        const defaultVerified = defaultBoundId ? verifyLiveTaskFresh(defaultBoundId) : null;
        for (const nr of rawNewRejected) {
          const verified = nr.task_id ? verifyLiveTaskFresh(nr.task_id) : defaultVerified;
          if (!verified) continue;
          acceptedRejected.push({ ...nr, resolved_task_id: verified.task.id, resolved_goal_revision: verified.expectedRev });
        }
      }

      // 6b. Record verified core-capability main-path outcome updates in supervisor ledger (both task-level and optional step_id).
      // Bind to goal_revision, resolve ONLY structured evidence timestamps (never review-time `nowIso` fallback),
      // and enforce monotonic progression: within the same goal_revision, older or undated evidence NEVER overwrites a known newer outcome!
      const nextTaskOutcomes = {
        ...((curRec.ledger?.task_outcomes && typeof curRec.ledger.task_outcomes === 'object') ? curRec.ledger.task_outcomes : {}),
      };
      const nextStepOutcomes = {
        ...((curRec.ledger?.step_outcomes && typeof curRec.ledger.step_outcomes === 'object') ? curRec.ledger.step_outcomes : {}),
      };
      const resolveOutcomeEvidenceTime = rawSource => {
        if (!rawSource) return null;
        const seqMatch = rawSource.match(/#(\d{1,12})\b/);
        if (seqMatch) {
          try {
            const row = this.platform.store.db.prepare(
              `SELECT data FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND rowid=?`,
            ).get(roomId, Number(seqMatch[1]));
            if (row) {
              const msg = JSON.parse(row.data);
              if (msg?.createdAt && Number.isFinite(Date.parse(msg.createdAt))) return msg.createdAt;
            }
          } catch {}
        }
        const trimmed = rawSource.trim();
        // Direct message ID lookup
        try {
          const directMsg = this.platform.store.get('messages', trimmed);
          if (directMsg && directMsg.roomId === roomId && directMsg.createdAt && Number.isFinite(Date.parse(directMsg.createdAt))) {
            return directMsg.createdAt;
          }
        } catch {}
        // Structured delivery-result ID lookup
        try {
          const deliveries = (this.platform.store.list('delivery-results') || [])
            .filter(r => r && r.room_id === roomId && r.result_id && (r.result_id === trimmed || trimmed.includes(r.result_id)));
          if (deliveries.length) {
            const latest = deliveries.sort((a, b) => String(b.delivered_at || b.updated_at || b.created_at || '')
              .localeCompare(String(a.delivered_at || a.updated_at || a.created_at || '')))[0];
            const ts = latest?.delivered_at || latest?.updated_at || latest?.created_at || null;
            if (ts && Number.isFinite(Date.parse(ts))) return ts;
          }
        } catch {}
        return null;
      };
      const shouldAdvanceOutcome = (prev, expectedRev, cleanOutcome, cleanSource, evidenceAt) => {
        if (!prev || typeof prev !== 'object') return true;
        const sameRev = prev.goal_revision == null || prev.goal_revision === expectedRev;
        if (!sameRev) return true;
        const sameSource = Boolean(cleanSource && prev.source && cleanSource.toLowerCase() === prev.source.toLowerCase());
        const sameOutcome = Boolean(prev.outcome && cleanOutcome.toLowerCase() === prev.outcome.toLowerCase());
        if (sameSource || sameOutcome) return false;
        const prevAtMs = prev.at ? Date.parse(prev.at) : NaN;
        const nextAtMs = evidenceAt ? Date.parse(evidenceAt) : NaN;
        if (Number.isFinite(prevAtMs)) {
          // Never regress or erase a known newer timestamp with older or undated evidence.
          if (!Number.isFinite(nextAtMs) || nextAtMs <= prevAtMs) return false;
        }
        return true;
      };
      if (execRoomFresh.ok && Array.isArray(parsed.main_outcome_updates)) {
        for (const item of parsed.main_outcome_updates.slice(0, 8)) {
          if (!item || typeof item !== 'object' || typeof item.outcome !== 'string' || !item.outcome.trim()) continue;
          const verified = item.task_id
            ? verifyLiveTaskFresh(item.task_id)
            : (unambiguousTaskId ? verifyLiveTaskFresh(unambiguousTaskId) : null);
          if (!verified) continue;
          const cleanOutcome = item.outcome.trim().slice(0, 260);
          const cleanSource = typeof item.source === 'string' && item.source.trim() ? item.source.trim().slice(0, 120) : null;
          const evidenceAt = resolveOutcomeEvidenceTime(cleanSource);
          const rawStepId = typeof item.step_id === 'string' && item.step_id.trim() ? item.step_id.trim() : null;
          if (rawStepId) {
            const matchedStep = (verified.task.steps || []).find(s => s && s.id === rawStepId);
            if (!matchedStep) continue;
            const stepKey = `${verified.task.id}:${matchedStep.id}`;
            if (!shouldAdvanceOutcome(nextStepOutcomes[stepKey], verified.expectedRev, cleanOutcome, cleanSource, evidenceAt)) {
              continue;
            }
            nextStepOutcomes[stepKey] = {
              outcome: cleanOutcome,
              source: cleanSource,
              goal_revision: verified.expectedRev,
              at: evidenceAt || null,
            };
          } else {
            if (!shouldAdvanceOutcome(nextTaskOutcomes[verified.task.id], verified.expectedRev, cleanOutcome, cleanSource, evidenceAt)) {
              continue;
            }
            nextTaskOutcomes[verified.task.id] = {
              outcome: cleanOutcome,
              source: cleanSource,
              goal_revision: verified.expectedRev,
              at: evidenceAt || null,
            };
          }
        }
      }

      // 7. Trigger in-flight doc consolidation if docs/CURRENT.md lags behind
      if (execRoomFresh.ok && parsed.trigger_doc_sync && typeof parsed.trigger_doc_sync === 'object') {
        try {
          this.platform.nerves?.postDreamTension?.({
            roomId,
            mode: 'consolidate',
            reason: `张力监制催补盘中文档：${String(parsed.trigger_doc_sync.reason || '同步最新路线与索引').slice(0, 200)}`,
            forceInFlight: true,
          });
        } catch {}
      }

      // 8. Record per-task reviewed_goal_revisions (both route_kickoff AND per-task normal_completion_audit),
      // enforce that omitted/deferred direction corrections CANNOT close as plain ok, and keep last-task audits recheckable!
      const VALID_AUDIT_VERDICTS = new Set(['ok', 'correct', 'escalate', 'wait']);
      const topVerdict = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
      const reviewedGoalRevs = { ...(curRec.ledger?.reviewed_goal_revisions || {}) };
      const auditedTaskRevs = new Map(); // taskId -> audited goal_revision
      if (execRoomFresh.ok && Array.isArray(parsed.audited_tasks)) {
        for (const item of parsed.audited_tasks) {
          if (!item || typeof item !== 'object' || !item.task_id) continue;
          const itemVerdict = typeof item.verdict === 'string' ? item.verdict.trim().toLowerCase() : '';
          if (!VALID_AUDIT_VERDICTS.has(itemVerdict)) continue;
          const resolved = resolveLiveTaskInRoom(this.platform, roomId, item.task_id, { allowCompletedIds: auditTaskIds });
          if (!resolved || !auditTaskIds.has(resolved.id)) continue;
          const rev = Number.isSafeInteger(Number(item.goal_revision))
            ? Number(item.goal_revision)
            : (startTaskRevMap.get(resolved.id) || resolved.goal_revision || 1);
          auditedTaskRevs.set(resolved.id, rev);
        }
      }
      // Single-task completion audit convenience: ONLY accept when AI returned a real valid verdict (never empty `{}`).
      if (execRoomFresh.ok && auditTaskIds.size === 1 && singleAuditTaskId && !auditedTaskRevs.has(singleAuditTaskId) && VALID_AUDIT_VERDICTS.has(topVerdict)) {
        auditedTaskRevs.set(singleAuditTaskId, startTaskRevMap.get(singleAuditTaskId) || 1);
      }

      const deferredReason = deferredCorrectionSeq
        ? `user_msg:#${deferredCorrectionSeq}`
        : (deferredNewUserSource || deferredDispatchReason || null);
      const prevRecheckCount = validTriggers.reduce((m, t) => Math.max(m, Number(t?.recheck_count) || 0), 0);
      const liveTasksNow = (this.platform.tasks?.rawForRoom?.(roomId) || [])
        .filter(t => t && ['active', 'waiting'].includes(t.status));
      const liveExecuteNow = liveTasksNow.some(t => t.intent === 'execute');
      // Last-task final audit can also trigger reevaluation independently of liveExecuteNow!
      const canRecheckDeferred = Boolean(liveExecuteNow || auditTaskIds.size > 0);
      const needsCorrectionRecheck = Boolean(execRoomFresh.ok && canRecheckDeferred && deferredReason && prevRecheckCount < 2);

      // Detect any valid `verdict: "correct"` finding (fresh Stage 2 OR carried undelivered from ledger)
      // that scheduling omitted, deferred, held, or answered only with an unrelated dispatch note.
      const unhandledCorrectionTaskIds = new Set();
      if (execRoomFresh.ok && effectiveDirectionChecksMap.size > 0) {
        for (const [tid, check] of effectiveDirectionChecksMap.entries()) {
          if (check.verdict !== 'correct') continue;
          if (adviceAddressesDirectionCheck(deliveredAdvice, check)) continue;
          if (adviceAddressesDirectionCheck(suppressedUnchangedAdvice, check)) continue;
          const prevDir = curNormalizedConcerns.find(c => c.kind === 'direction' && c.task_id === tid);
          const curSigStr = buildRelevantAdviceSig({
            kind: 'direction',
            sig: directionTaskSignatures[tid] || null,
            objectiveRevision: activeObjRev,
            evidenceRefs: check.evidence_refs || [],
          });
          const alreadyAdvisedUnchanged = Boolean(
            prevDir
            && prevDir.advice_sent === true
            && prevDir.verdict === 'correct'
            && prevDir.problem_key === check.problem_key
            && prevDir.last_advised_sig
            && curSigStr
            && prevDir.last_advised_sig === curSigStr
            && !auditTaskIds.has(tid),
          );
          if (alreadyAdvisedUnchanged) continue;
          unhandledCorrectionTaskIds.add(tid);
        }
      }

      const idsToAck = [];
      const missedAuditTriggers = [];
      const deferredAuditTaskIds = new Set();
      for (const trig of validTriggers) {
        if (trig.kind === 'normal_completion_audit' && trig.task_id && execRoomFresh.ok) {
          const aid = trig.task_id;
          const expectedRev = trig.goal_revision || startTaskRevMap.get(aid) || 1;
          // Re-verify live task freshness before acknowledging audit (catches mid-flight reopen / goal_revision bump / cancellation even on silent ok!).
          const liveAuditTask = verifyLiveTaskFresh(aid, { allowCompletedAudit: true });
          if (!liveAuditTask) {
            // Task was reopened/revised or cancelled mid-audit; drop obsolete v1 audit trigger without recording completion_audited_rev.
            idsToAck.push(trig.id);
            continue;
          }
          const auditedRev = auditedTaskRevs.get(aid);
          const dirCheck = frozenDirectionChecks?.get(aid) || null;
          const hasValidDirCheck = Boolean(dirCheck && ['ok', 'wait', 'correct'].includes(dirCheck.verdict));
          const auditStageChanged = Boolean(hasDirectionStageStatusChanged(deltaObj._dispatch_snapshot?.tasks?.[aid], liveAuditTask.task));
          const isThisAuditDeferred = Boolean(
            midFlightUserSeq
            || midFlightHubSource
            || auditStageChanged
            || (deferredDispatchReason && (deferredBoundTaskId === aid || auditTaskIds.size === 1)),
          );
          const isAuditAdviceUnhandled = unhandledCorrectionTaskIds.has(aid);
          if (auditedRev != null && auditedRev === expectedRev && hasValidDirCheck && !isAuditAdviceUnhandled && !isThisAuditDeferred && !heldMissingLead) {
            const prevEntry = typeof reviewedGoalRevs[aid] === 'object' && reviewedGoalRevs[aid]
              ? { ...reviewedGoalRevs[aid] }
              : {};
            prevEntry.completion_audited_rev = auditedRev;
            reviewedGoalRevs[aid] = prevEntry;
            idsToAck.push(trig.id);
          } else if (isThisAuditDeferred && needsCorrectionRecheck && !heldMissingLead) {
            // Re-enqueued cleanly as a fresh normal_completion_audit recheck below (do NOT mark completion_audited_rev!).
            deferredAuditTaskIds.add(aid);
            idsToAck.push(trig.id);
          } else {
            missedAuditTriggers.push(trig);
          }
          continue;
        }
        if (execRoomFresh.ok && trig.kind === 'route_kickoff' && trig.task_id) {
          const rev = trig.goal_revision || 1;
          const prevEntry = typeof reviewedGoalRevs[trig.task_id] === 'object' && reviewedGoalRevs[trig.task_id]
            ? { ...reviewedGoalRevs[trig.task_id] }
            : {};
          if (trig.session_id) prevEntry.heavy_reviewed_rev = rev;
          else prevEntry.plan_reviewed_rev = rev;
          reviewedGoalRevs[trig.task_id] = prevEntry;
        }
        idsToAck.push(trig.id);
      }

      // Recalculate dormancy: keep supervisor active while any audit trigger is missed, deferred for recheck, or held!
      const hasMissedAudits = missedAuditTriggers.length > 0;
      const keepAwakeForAudit = hasMissedAudits || deferredAuditTaskIds.size > 0 || (heldMissingLead && auditTaskIds.size > 0);
      if (!liveExecuteNow && curRec.manual_override !== 'on' && !keepAwakeForAudit) {
        supSvc.cancelRoomWatches(roomId, 'no_active_execute_task');
      } else if (!liveExecuteNow) {
        for (const w of supSvc.listWatches(roomId, { status: 'open' })) {
          if (!w.task_id) continue;
          const lt = this.platform.tasks?.get?.(w.task_id);
          if (!lt || ['completed', 'cancelled'].includes(lt.status)) {
            supSvc.cancelRoomWatches(roomId, 'task_terminal', { taskId: w.task_id });
          }
        }
      }
      const goDormant = (!execRoomFresh.ok) || (curRec.manual_override !== 'on' && !liveExecuteNow && !keepAwakeForAudit);

      const nextCheckAt = (!goDormant && execRoomFresh.ok && typeof parsed.next_check_at === 'string' && Number.isFinite(Date.parse(parsed.next_check_at)))
        ? new Date(Date.parse(parsed.next_check_at)).toISOString()
        : null;

      // Sync ledger rejected_routes ONLY against explicit task-level withdrawals (withdrawn_rejected_routes);
      // NEVER wipe active direction concerns or silently truncate active routes!
      const allRoomTasksNow = this.platform.tasks?.rawForRoom?.(roomId) || [];
      const roomTaskById = new Map(allRoomTasksNow.map(t => [t.id, t]));
      const rKey = r => `${String(r.route || '').trim().toLowerCase()}::${String(r.scope || '').trim().toLowerCase()}`;
      const prevRejectedLedger = (Array.isArray(curRec.ledger?.rejected_routes) ? curRec.ledger.rejected_routes : [])
        .filter(r => {
          if (!r?.task_id) return true;
          const lt = roomTaskById.get(r.task_id);
          if (!lt) return true;
          const explicitWithdrawn = Array.isArray(lt.withdrawn_rejected_routes) ? lt.withdrawn_rejected_routes : [];
          if (!explicitWithdrawn.length) return true;
          const exactKey = rKey(r);
          const bareKey = `${String(r.route || '').trim().toLowerCase()}::`;
          return !explicitWithdrawn.includes(exactKey) && !explicitWithdrawn.includes(bareKey);
        });
      const mergedLedgerRejected = [...new Map([
        ...prevRejectedLedger.map(r => [`${r.task_id || ''}:${rKey(r)}`, r]),
        ...acceptedRejected.map(r => [
          `${r.resolved_task_id || ''}:${rKey(r)}`,
          { task_id: r.resolved_task_id || null, route: r.route.trim(), scope: r.scope || null, reason: r.reason || null, reconsider_if: r.reconsider_if || null },
        ]),
      ]).values()];

      // Merge structured open_concerns incrementally by identity; omission and [] preserve open items;
      // resolved_concerns closes ONLY existing open general items with valid original identity & evidence!
      const mergedConcernsResult = mergeOpenConcerns({
        prevConcerns: curRec.ledger?.open_concerns || [],
        directionChecks: execRoomFresh.ok ? frozenDirectionChecks : null,
        schedulerOpenConcerns: execRoomFresh.ok ? parsed.open_concerns : undefined,
        schedulerResolvedConcerns: execRoomFresh.ok ? parsed.resolved_concerns : undefined,
        recentlyClosedConcerns: curRec.ledger?.recent_resolved_concerns || [],
        deliveredAdvice,
        taskSignatures: directionTaskSignatures,
        roomTasksById: roomTaskById,
        objectiveRevision: activeObjRev,
        nowIso,
      });
      const nextOpenConcerns = mergedConcernsResult.openConcerns;

      const nextReviewedSeq = Math.max(track.lastReviewedSeq, maxSeqInDelta, activeUserObjective?.last_room_user_seq || 0);
      // Archive ONLY actual closures (verified open general closures + Stage 2 ok direction closures); ignore duplicates!
      const newlyResolved = [
        ...(Array.isArray(mergedConcernsResult.closedGeneral) ? mergedConcernsResult.closedGeneral : []),
        ...mergedConcernsResult.autoResolved,
      ];
      const prevResolved = Array.isArray(curRec.ledger?.recent_resolved_concerns) ? curRec.ledger.recent_resolved_concerns : [];
      const prevPendingArchive = Array.isArray(curRec.ledger?.pending_archive_resolved_concerns)
        ? curRec.ledger.pending_archive_resolved_concerns
        : [];
      const combinedResolved = [...prevResolved, ...newlyResolved];
      // Track unflushed entries explicitly so if disk write fails on turn N, turn N+1 flushes BOTH turn N and turn N+1!
      let resolvedArchivePath = curRec.ledger?.resolved_concerns_archive_path || null;
      const toFlush = (!resolvedArchivePath && prevResolved.length > 0 && prevPendingArchive.length === 0)
        ? combinedResolved
        : [...prevPendingArchive, ...newlyResolved];
      let resolvedTotal = Number(curRec.ledger?.resolved_concerns_total || prevResolved.length) + newlyResolved.length;
      let pendingArchive = toFlush;
      let archiveWriteOk = false;
      if (this.platform.dataRoot && (toFlush.length > 0 || combinedResolved.length > 12)) {
        try {
          const ledgerDir = join(this.platform.dataRoot, 'capabilities', 'supervisor-ledgers');
          mkdirSync(ledgerDir, { recursive: true });
          const safeRoom = String(roomId).replace(/[^a-zA-Z0-9_.-]/g, '_');
          const archiveFile = join(ledgerDir, `${safeRoom}-resolved-concerns.jsonl`);
          if (toFlush.length) {
            appendFileSync(archiveFile, toFlush.map(item => JSON.stringify(item)).join('\n') + '\n', 'utf8');
          }
          resolvedArchivePath = archiveFile;
          if (resolvedTotal < combinedResolved.length) resolvedTotal = combinedResolved.length;
          pendingArchive = [];
          archiveWriteOk = true;
        } catch {
          archiveWriteOk = false;
        }
      }
      const recentResolvedConcerns = (archiveWriteOk && pendingArchive.length === 0)
        ? combinedResolved.slice(-12)
        : combinedResolved;

      const isPeriodicScopeBatch = execRoomFresh.ok && hasPeriodicScopeTrigger;
      const hasCommittedPeriodic = execRoomFresh.ok
        && validTriggers.some(t => t && t.kind === 'periodic_stagnation_check')
        && !heldMissingLead;
      const periodicWindowCommitted = isPeriodicScopeBatch && !deferredReason && !heldMissingLead;
      const cleanLedgerSummary = typeof parsed.ledger_summary === 'string' && parsed.ledger_summary.trim()
        ? parsed.ledger_summary.trim()
        : '';
      // Never write an invalidated/deferred global judgment into last_periodic_summary;
      // let the resulting periodic correction_recheck update it once verified against fresh facts.
      const canUpdatePeriodicSummary = periodicWindowCommitted;
      const nextPeriodicSummary = canUpdatePeriodicSummary
        ? (cleanLedgerSummary || curRec.ledger?.last_periodic_summary || '')
        : (curRec.ledger?.last_periodic_summary || '');
      const nextFocusedSummary = !isPeriodicScopeBatch
        ? (cleanLedgerSummary || curRec.ledger?.summary || '')
        : (curRec.ledger?.summary || (canUpdatePeriodicSummary ? cleanLedgerSummary : '') || '');

      // Advance per-task direction cursors ONLY for tasks that actually completed Stage 2 and were not deferred/missed/held;
      // skipped, failed, stale, or deferred tasks preserve their previous cursor positions untouched!
      const prevDirTaskSigs = (curRec.ledger?.direction_state?.task_signatures && typeof curRec.ledger.direction_state.task_signatures === 'object')
        ? { ...curRec.ledger.direction_state.task_signatures }
        : {};
      const missedAuditTaskIds = new Set(missedAuditTriggers.map(t => t.task_id).filter(Boolean));
      if (execRoomFresh.ok && frozenDirectionChecks && frozenDirectionChecks.size > 0 && !heldMissingLead && !midFlightUserSeq && !midFlightHubSource) {
        for (const tid of frozenDirectionChecks.keys()) {
          if (deferredAuditTaskIds.has(tid) || missedAuditTaskIds.has(tid)) continue;
          if (deferredDispatchReason && (!deferredBoundTaskId || deferredBoundTaskId === tid)) continue;
          const curSig = directionTaskSignatures[tid];
          if (!curSig) continue;
          const prevTaskSig = prevDirTaskSigs[tid] || null;
          const thisRunExtraRefs = selectedExtraRefsByTask.get(tid) || [];
          prevDirTaskSigs[tid] = {
            goal_revision: curSig.goal_revision,
            status: curSig.status,
            done_steps: curSig.done_steps,
            latest_msg_seq: curSig.latest_msg_seq,
            checked_msg_seq: Math.max(curSig.latest_msg_seq, snapshotCutoff.maxMessageSeq),
            latest_delivery_at: curSig.latest_delivery_at,
            checked_delivery_keys: curSig.delivery_keys,
            checked_objective_revision: activeObjRev,
            rechecked_evidence_refs: [...new Set([
              ...(Array.isArray(prevTaskSig?.rechecked_evidence_refs) ? prevTaskSig.rechecked_evidence_refs : []),
              ...thisRunExtraRefs,
            ])],
            checked_at: deltaObj._snapshot_captured_at || snapshotCutoff.atIso,
          };
        }
      }
      // Prune deleted/cancelled tasks from direction_state.task_signatures and advised_problems.
      for (const tid of Object.keys(prevDirTaskSigs)) {
        const lt = roomTaskById.get(tid);
        if (!lt || lt.status === 'cancelled') delete prevDirTaskSigs[tid];
      }
      const nextAdvisedProblems = {};
      for (const [k, v] of Object.entries(curAdvisedProblems)) {
        if (!v || typeof v !== 'object') continue;
        if (v.task_id) {
          const lt = roomTaskById.get(v.task_id);
          if (!lt || lt.status === 'cancelled') continue;
        }
        nextAdvisedProblems[k] = v;
      }
      const periodicDirectionCommitted = Boolean(periodicWindowCommitted && frozenDirectionChecks && frozenDirectionChecks.size > 0);
      const nextDirectionState = {
        last_checked_at: periodicDirectionCommitted
          ? (deltaObj._snapshot_captured_at || snapshotCutoff.atIso)
          : (curRec.ledger?.direction_state?.last_checked_at || null),
        checked_objective_revision: periodicDirectionCommitted
          ? activeObjRev
          : (Number(curRec.ledger?.direction_state?.checked_objective_revision) || 0),
        task_signatures: prevDirTaskSigs,
        updated_at: nowIso,
      };

      const rawVerdict = String(parsed.verdict || 'ok');
      const effectiveLastVerdict = (unhandledCorrectionTaskIds.size > 0 && rawVerdict.trim().toLowerCase() === 'ok')
        ? 'correct_pending_advice'
        : rawVerdict;

      const { user_redlines: _retiredRedlines, ...baseCurLedger } = curRec.ledger || {};
      // Save supervisor record FIRST (preserving existing ledger untouched on stopped read-only Hub queries!), then advance cursor & ack settled triggers LAST!
      this.platform.store.save(supervisorRecords, {
        id: roomId,
        status: goDormant ? 'dormant' : (execRoomFresh.ok ? curRec.status : 'dormant'),
        runnable: true,
        blocked_reason: null,
        last_success_at: nowIso,
        last_review_at: nowIso,
        ...(hasCommittedPeriodic ? { last_periodic_check_at: deltaObj._snapshot_captured_at || nowIso } : {}),
        ...(lastCorrectionAt ? { last_correction_at: lastCorrectionAt } : {}),
        ...(lastCorrectionMsgId ? { last_correction_msg_id: lastCorrectionMsgId } : {}),
        next_check_at: nextCheckAt,
        next_check_reason: nextCheckAt ? String(parsed.next_check_reason || '').slice(0, 240) : null,
        ledger: {
          ...baseCurLedger,
          summary: nextFocusedSummary,
          last_periodic_summary: nextPeriodicSummary,
          user_objective: activeUserObjective,
          direction_state: nextDirectionState,
          open_concerns: nextOpenConcerns,
          advised_problems: nextAdvisedProblems,
          recent_resolved_concerns: recentResolvedConcerns,
          pending_archive_resolved_concerns: pendingArchive,
          ...(resolvedArchivePath ? { resolved_concerns_archive_path: resolvedArchivePath, resolved_concerns_total: resolvedTotal } : {}),
          rejected_routes: mergedLedgerRejected,
          task_outcomes: nextTaskOutcomes,
          step_outcomes: nextStepOutcomes,
          reviewed_goal_revisions: reviewedGoalRevs,
          last_reviewed_seq: nextReviewedSeq,
          ...(deltaObj._host_profile_mtime_ms ? { last_host_profile_mtime_ms: deltaObj._host_profile_mtime_ms } : {}),
          last_verdict: effectiveLastVerdict,
          ...(execRoomFresh.ok && deliveredAdvice?.lookup_key ? { last_problem_key: deliveredAdvice.lookup_key } : {}),
          updated_at: nowIso,
        },
        updated_at: nowIso,
      });

      track.lastReviewedSeq = nextReviewedSeq;
      commitSupervisorTrack();

      if (heldMissingLead) {
        supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 5 * 60_000 });
        return;
      }
      if (idsToAck.length) supSvc.ackTriggers(roomId, idsToAck);
      if (hasMissedAudits) {
        // Release un-audited or advice-pending completion triggers back to pending with backoff for reevaluation.
        supSvc.releaseTriggersOnFailure(roomId, missedAuditTriggers.map(t => t.id), { backoffMs: 60_000 });
      }

      // Queue on-demand independent direction rechecks when internal handoffs alone expose a NEW suspicion
      // (coalesced by task & pending evidence; skips refs already checked so successful rechecks never loop;
      // does not alter the global periodic clock).
      if (execRoomFresh.ok && Array.isArray(parsed.direction_recheck_requests)) {
        for (const req of parsed.direction_recheck_requests) {
          if (!req || typeof req !== 'object' || !req.task_id) continue;
          const verifiedReq = verifyLiveTaskFresh(req.task_id, { allowCompletedAudit: auditTaskIds.size > 0 });
          if (!verifiedReq) continue;
          const tid = verifiedReq.task.id;
          const rawRefs = Array.isArray(req.evidence_refs)
            ? [...new Set(req.evidence_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
            : [];
          if (!rawRefs.length) continue;
          const latestTaskSig = prevDirTaskSigs[tid] || null;
          const taskLinkedSeqs = linkedSeqsByTask.get(tid) || null;
          const justCheckedExtras = frozenDirectionChecks?.has(tid)
            ? new Set((selectedExtraRefsByTask.get(tid) || []).map(r => String(r).trim().toLowerCase()))
            : null;
          const uncheckedRefs = rawRefs.filter(r => {
            if (justCheckedExtras && justCheckedExtras.has(r.toLowerCase())) return false;
            return !isEvidenceRefCheckedForTask(r, latestTaskSig, taskLinkedSeqs);
          });
          if (!uncheckedRefs.length) continue;
          const reasonText = typeof req.reason === 'string' && req.reason.trim()
            ? req.reason.trim().slice(0, 260)
            : '内部交接暴露新偏航疑点，待独立方向核对';
          supSvc.enqueueTrigger(roomId, {
            kind: 'direction_recheck',
            anchor: `direction_recheck:${tid}`,
            task_id: tid,
            goal_revision: verifiedReq.expectedRev,
            evidence_refs: uncheckedRefs,
            recheck_reason: reasonText,
            summary: `调度在内部交接中发现目标「${verifiedReq.task.title}」偏航疑点（依据：${uncheckedRefs.join('、')}）：${reasonText}`,
          }, { activate: true, debounceMs: 5_000 });
        }
      }

      const preserveGoDormant = validTriggers.some(t => t?.go_dormant_after === true) && !liveExecuteNow && curRec.manual_override !== 'on';
      if (needsCorrectionRecheck) {
        const recheckTaskId = corr?.task_id
          ? (verifyLiveTaskFresh(corr.task_id, { allowCompletedAudit: auditTaskIds.size > 0 })?.task?.id || (scopedTaskIds.size === 1 ? singleAuditTaskId : null))
          : (unambiguousTaskId || (scopedTaskIds.size === 1 ? singleAuditTaskId : null));
        const recheckCause = deferredCorrectionSeq
          ? `审视期间群内新增用户消息（截至 #${deferredCorrectionSeq}）`
          : (deferredNewUserSource
            ? '审视期间收到新的主群用户批示'
            : `审视期间相关事实或派工状态已变化（${deferredDispatchReason}）`);
        if (deferredAuditTaskIds.size > 0) {
          for (const aid of deferredAuditTaskIds) {
            supSvc.enqueueTrigger(roomId, {
              kind: 'normal_completion_audit',
              anchor: `corr_recheck:${roomId}:${aid}:${deferredReason}`,
              recheck_count: prevRecheckCount + 1,
              task_id: aid,
              goal_revision: startTaskRevMap.get(aid) || 1,
              ...(preserveGoDormant ? { go_dormant_after: true } : {}),
              summary: `上一轮拟发建议因${recheckCause}而自动暂缓，请结合最新事实重新核实目标 ${aid.slice(0, 8)} 的收尾。`,
            }, { activate: true, debounceMs: 5_000 });
          }
        }
        if (liveExecuteNow && (isPeriodicScopeBatch || deferredAuditTaskIds.size === 0)) {
          supSvc.enqueueTrigger(roomId, {
            kind: 'correction_recheck',
            anchor: `corr_recheck:${roomId}:${deferredReason}`,
            recheck_count: prevRecheckCount + 1,
            ...(isPeriodicScopeBatch ? { from_periodic: true } : {}),
            ...(recheckTaskId ? { task_id: recheckTaskId, goal_revision: startTaskRevMap.get(recheckTaskId) || 1 } : {}),
            ...(preserveGoDormant ? { go_dormant_after: true } : {}),
            summary: `上一轮拟发建议因${recheckCause}而自动暂缓，请结合最新事实与进展重新核实是否仍需纠偏。`,
          }, { activate: true, debounceMs: 5_000 });
        }
      }
      // When a multi-item advice sent its ready items immediately and deferred another item whose facts changed mid-flight,
      // queue a scoped correction_recheck for the deferred item(s) so they are never silently dropped!
      if (execRoomFresh.ok && liveExecuteNow && partialDeferredItems.length > 0 && prevRecheckCount < 2) {
        const groupedByTask = new Map();
        for (const item of partialDeferredItems) {
          const key = item.taskId || 'room';
          let reasons = groupedByTask.get(key);
          if (!reasons) { reasons = []; groupedByTask.set(key, reasons); }
          if (item.reason && !reasons.includes(item.reason)) reasons.push(item.reason);
        }
        for (const [taskKey, reasons] of groupedByTask.entries()) {
          const resolvedTask = taskKey !== 'room'
            ? verifyLiveTaskFresh(taskKey, { allowCompletedAudit: auditTaskIds.size > 0 })
            : null;
          if (taskKey !== 'room' && !resolvedTask) continue;
          const tid = resolvedTask?.task?.id || null;
          const reasonTag = reasons.join(',');
          supSvc.enqueueTrigger(roomId, {
            kind: 'correction_recheck',
            anchor: `corr_recheck_partial:${roomId}:${tid || 'room'}:${reasonTag}`,
            recheck_count: prevRecheckCount + 1,
            ...(tid ? { task_id: tid, goal_revision: resolvedTask.expectedRev } : {}),
            summary: `上一轮合并建议中的其余分项已送出，但该分项在发送前检测到状态变化（${reasonTag}），请结合最新事实复核是否仍需建议。`,
          }, { activate: true, debounceMs: 5_000 });
        }
      }
    } catch (commitErr) {
      supSvc.releaseTriggersOnFailure(roomId, validIds);
      throw commitErr;
    }
  }
}
