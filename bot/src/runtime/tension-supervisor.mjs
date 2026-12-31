import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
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

const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
const PUBLIC_CORRECTION_COOLDOWN_MS = 3 * 60_000;
const MAX_INLINE_MSG_CHARS = 12_000;
const SUPERVISOR_MAX_TRACK_TURNS = 16;
const SUPERVISOR_MAX_TRACK_TOKENS = 72_000;
const SUPERVISOR_TRACK_IDLE_TTL_MS = 25 * 60_000;

const SUPERVISOR_DELTA_TRACKED_KEYS = [
  'review_scope',
  'dossier',
  'host_profile_ref',
  'tasks',
  'window_execution_summary',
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
  '## 每轮周期巡检必须从用户最终目标重新回答的三个问题',
  '1. **距离用户最终想要的成果，还有什么关键能力没有实现？**（对照用户原始诉求与历次纠偏，不被手头的局部修补带偏）',
  '2. **过去这段时间，团队实际缩短了哪一部分距离？**（优先对照 `dossier.last_periodic_summary`、`window_execution_summary`（各成员读写投入）与每个阶段的 `steps[].last_outcome`；区分可写开发、只读评审与未观察到投入的方向，不让单一阶段交付掩盖其他关键阶段停滞）',
  '3. **如果维持当前派工，会推迟哪些用户目标？在相同授权、资源和依赖条件下，有没有更好的并行、补岗或改派方案？**（现有人手已合理并行、或存在真实依赖/写入冲突/冻结版本时，有依据地维持现状并静默 `verdict:"ok"`，不要为表现存在感而制造多余派工，也不要把局部审图或单次验收当成全局巡检）',
  '',
  '## 你的工作方式与严格边界',
  '- **按需下钻原件**：默认快照按触发类型优先呈现最相关的全局对照或到期专项证据；发现疑点时，再用只读工具（`read` / `find` / `inspect_visual` / `web_search` / 只读 `exec`）核查对应群消息、截图或文档原件。不要把日常施工细节、单次提交复核当作全局监督对象。',
  '- **只挂主线时间预期（`watches` 仅限 `kind:"time"`）**：仅在需要约定早于或独立于常规周期的**核心用户能力预期**（`expected_outcome`）复查时设置 `time` watch，严禁对单次代码复核、局部小修或具体操作挂 watch。',
  '- **记录主线可验证进展（`main_outcome_updates`）**：只有当本轮确认某个任务或具体阶段（可附 `step_id`）在**核心用户能力**上取得了更新的可验证实质进展时，才输出 `main_outcome_updates`；心跳、内部交接、重读旧消息、转派或改备注绝不刷新成果时间，任务级交包也不要盲目分摊给未出成果的其他阶段。',
  '- **唯一纠偏出口：只找本群 Summon（`lead_advice`）**：现状合理或无新证据/决定变化时，`lead_advice` 必须为 `null`。确需调整安排时，附清 `task_id`（针对具体阶段时附可选 `step_id`）与 `problem_key`，平台经内部事件定向送达本群 Summon（绝不发群聊广播、绝不点名专员、绝不自动发主群常规纠偏卡）。正文简明直给四件事：核心目标缺口/投入对比事实 + 受影响交付 + 建议调整哪项安排/补岗及待核依赖 + 下次看什么。不要求主控另交采纳回执，下轮直接看实际开工与结果。',
  '- **全局与专项摘要分离**：本轮包含全局周期巡检时，用 `ledger_summary` 简述本轮维持或调整派工的理由、受影响用户目标和下次预期（平台会单独保留到 `last_periodic_summary` 供下轮对照）；专项复查省略 `open_concerns` 时平台会保留既有未决项，显式返回数组才会更新。',
  '- **不直写正式任务**：如发现已否决的技术路线，记在你的 `rejected_routes` 账本中并在 `lead_advice` 建议给 Summon，由 Summon 决定是否写入正式任务（暂时延后的体验项绝不要记成否决路线）。',
  '- **主群用户直接交互（`from_hub: true`）**：若本次触发来自用户在 `Summon` 主群的直接批示、查询或策略卡回复，填写简明 `hub_reply` 给用户明确回执；若用户无歧义地选定了 `model_policy` 策略卡的 `allowed_policy_actions` 之一，填写 `model_policy_decisions`（有歧义则省略并在 `hub_reply` 澄清）。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释）',
  '{',
  '  "verdict": "ok" | "correct" | "wait" | "replied_hub",',
  '  "ledger_summary": "一句话账本摘要（<=220字；全局周期巡检时写清维持/调整派工理由、受影响目标与下次预期）",',
  '  "user_redlines": ["可选：当前仍生效的用户原始诉求与硬红线（省略则保留既有账本红线）"],',
  '  "open_concerns": ["可选：当前仍未闭环的核心主线风险（省略则保留既有列表；已闭环请显式移除，无则 []）"],',
  '  "resolved_concerns": ["可选：本轮刚确认闭环的关注简述"],',
  '  "main_outcome_updates": [{"task_id":"<8位或完整task_id>","step_id":"<可选阶段id>","outcome":"<本轮证实的核心用户能力进展>","source":"<结构化证据ID,如#消息序号、消息ID或产物result_id>"}],',
  '  "lead_advice": null | {"text":"简明直给给本群Summon的内部纠偏建议（投入与停滞事实、受影响交付、建议调整/并行与待核约束、下次看什么）","task_id":"<可选8位或完整task_id>","step_id":"<可选阶段id>","target_bot_id":"<可选相关成员bot_id>","problem_key":"<短锚点key防重复>"},',
  '  "hub_reply": null | {"title":"<回复标题>","summary":"<仅from_hub触发时回复用户在Summon主群的交代或汇报账本>"},',
  '  "model_policy_decisions": [{"lease_key":"<严格等于hub_decision_reply的policy_lease_key>","action":"<严格属于allowed_policy_actions>"}],',
  '  "watches": [{"key":"<稳定短key>","kind":"time","task_id":"<可选>","next_check_at":"<ISO时间>","reason":"<复查目的>","expected_outcome":"<预期缩短哪项核心目标缺口>"}],',
  '  "predictions": [{"id":"<回填开放旧预测时传原id,新建省略>","hypothesis":"<可证伪预期>","falsifier":"<什么事实会推翻它>","status":"open"|"confirmed"|"falsified","observed_outcome":"<实测结果>","decision_change":"<改变了什么决策>"}],',
  '  "rejected_routes": [{"route":"<真正否决的技术路线>","scope":"<适用范围>","reason":"<否决原因>","reconsider_if":"<重评条件>","task_id":"<可选>"}],',
  '  "audited_tasks": [{"task_id":"<本轮终审的已完成任务ID>","goal_revision":1,"verdict":"ok"|"correct","note":"<简述核查结论>"}],',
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

  buildRoomDeltaSnapshot(roomId, track, triggers) {
    const room = this.platform.store.get('rooms', roomId);
    const supSvc = this.platform.tensionSupervisor;
    const rec = supSvc?.getRecord?.(roomId) || null;
    const roomWs = this.platform.roomWorkspaces?.(roomId) || { roomWorkspace: null, attachedWorkspaces: [] };

    const windowEndMs = Date.now();
    const windowEndIso = new Date(windowEndMs).toISOString();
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
      || t.from_hub === true
    ));
    const isFocusedOnly = hasFocusedTrigger && !hasPeriodicTrigger;
    const reviewScope = hasPeriodicTrigger
      ? (hasFocusedTrigger ? 'combined_global_and_focused' : 'global_periodic')
      : (hasFocusedTrigger ? 'focused_review' : 'room_review');

    const rawTasks = (this.platform.tasks?.rawForRoom?.(roomId) || [])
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
        steps: (t.steps || []).map(s => ({
          id: s.id,
          title: s.title,
          status: s.status,
          owner: s.owner || null,
          last_outcome: formatOutcome(stepOutcomes[`${t.id}:${s.id}`], goalRev),
          ...(!hasPeriodicTrigger ? { note: s.note || null } : {}),
        })),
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
    // Include ALL completed tasks referenced by normal_completion_audit (deduplicated) so wrap-up audit sees every completed task's done_criteria & session_ids!
    const seenAuditIds = new Set();
    const completedAuditTasks = [];
    for (const trig of triggers) {
      if (trig.kind !== 'normal_completion_audit' || !trig.task_id) continue;
      if (activeTaskIds.has(trig.task_id) || seenAuditIds.has(trig.task_id)) continue;
      seenAuditIds.add(trig.task_id);
      const t = this.platform.tasks?.get?.(trig.task_id);
      if (t && t.room_id === roomId) completedAuditTasks.push(t);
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
    const liveSessions = allLiveSessions.map(s => {
      const botId = s.execution_actor?.id || s.owner?.id || null;
      const access = (s.access === 'read' || s.sandbox === 'read-only') ? 'read' : 'write';
      if (botId) busyBotIds.add(botId);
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
    const dispatchTaskSnapshots = {};
    for (const t of rawTasks) {
      const stepMap = {};
      for (const s of (t.steps || [])) {
        if (s?.id) stepMap[s.id] = { status: s.status, owner: s.owner || null };
      }
      dispatchTaskSnapshots[t.id] = { owner_bot_id: t.owner_bot_id || null, steps: stepMap };
    }
    const dispatchSnapshot = { tasks: dispatchTaskSnapshots, writeSessions: dispatchWriteSessions };
    const windowExecutionSummary = !isFocusedOnly
      ? queryRoomWindowExecutionSummary(this.platform.store, this.platform, roomId, windowStartMs, windowEndMs)
      : null;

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

    // Query ONLY user messages directly from SQLite with zero head/tail sampling:
    // pass all user directives inline when under budget, or spill the complete lossless log to disk with file handle.
    let userDirectivesHistory = [];
    let userDirectivesSpill = null;
    let latestUserSeq = 0;
    try {
      const userRows = this.platform.store.db.prepare(`
        SELECT rowid AS sequence, data FROM records
        WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')='user'
        ORDER BY rowid
      `).all(roomId);
      const userItems = [];
      let totalUserChars = 0;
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
        totalUserChars += rawText.length;
        userItems.push({ id: m.id, seq: row.sequence, at: m.createdAt || null, text: rawText });
      }
      const MAX_INLINE_USER_DIRECTIVES_CHARS = 24_000;
      if (totalUserChars <= MAX_INLINE_USER_DIRECTIVES_CHARS) {
        userDirectivesHistory = userItems;
      } else if (this.platform.dataRoot) {
        try {
          const dir = join(this.platform.dataRoot, 'capabilities', 'tool-spills');
          mkdirSync(dir, { recursive: true });
          const safeRoom = String(roomId).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48);
          const filePath = join(dir, `sup-user-directives-${safeRoom}.txt`);
          const fullText = userItems.map(u => `#${u.seq} [${u.at || ''}] (${u.id})\n${u.text}`).join('\n\n---\n\n');
          writeFileSync(filePath, fullText, 'utf8');
          let linesCount = 1;
          for (let i = 0; i < fullText.length; i++) if (fullText.charCodeAt(i) === 10) linesCount++;
          userDirectivesSpill = {
            file_path: filePath,
            total_messages: userItems.length,
            total_chars: fullText.length,
            total_lines: linesCount,
            note: '本群用户完整原话与纠偏已无损落盘，请用 read 工具查阅任意区段，绝不遗漏中间指令。',
          };
        } catch {
          userDirectivesHistory = userItems;
        }
      } else {
        userDirectivesHistory = userItems;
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
    const dossier = {
      ...(!isFocusedOnly ? { last_periodic_summary: lastPeriodicSummary } : {}),
      ...(!hasPeriodicTrigger ? { summary: focusedSummary } : {}),
      user_redlines: Array.isArray(rec?.ledger?.user_redlines) ? rec.ledger.user_redlines : [],
      open_concerns: Array.isArray(rec?.ledger?.open_concerns) ? rec.ledger.open_concerns : [],
      rejected_routes: Array.isArray(rec?.ledger?.rejected_routes) ? rec.ledger.rejected_routes : [],
      user_directives: Array.isArray(rec?.ledger?.user_directives) ? rec.ledger.user_directives : [],
      ...(rec?.ledger?.resolved_concerns_archive_path ? {
        resolved_concerns_archive_path: rec.ledger.resolved_concerns_archive_path,
        resolved_concerns_total: rec.ledger.resolved_concerns_total || allInlineResolved.length,
      } : (allInlineResolved.length ? { resolved_concerns_total: allInlineResolved.length } : {})),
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

    return {
      type: 'tension_supervisor_delta',
      now: windowEndIso,
      room_id: roomId,
      review_scope: reviewScope,
      triggers,
      dossier,
      ...(hostProfileSnap?.file_path ? {
        host_profile_ref: {
          file_path: hostProfileSnap.file_path,
          updated_at: hostProfileSnap.updated_at || null,
          ...(hpChanged ? { changed_since_last_review: true } : {}),
        },
        _host_profile_mtime_ms: hostProfileSnap.mtime_ms || 0,
      } : {}),
      tasks,
      ...(windowExecutionSummary ? { window_execution_summary: windowExecutionSummary } : {}),
      ...(userDirectivesHistory.length ? { user_directives_history: userDirectivesHistory } : {}),
      ...(userDirectivesSpill ? { user_directives_file: userDirectivesSpill } : {}),
      _latest_user_seq: latestUserSeq,
      _snapshot_captured_at: windowEndIso,
      _dispatch_snapshot: dispatchSnapshot,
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
      room_read_handle: { ref: { kind: 'room', id: roomId } },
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
    const primaryTaskTrigger = validTriggers.find(t => t.task_id && t.kind !== 'normal_completion_audit') || null;
    const primaryTaskId = primaryTaskTrigger?.task_id || null;
    const auditTriggers = validTriggers.filter(t => t.kind === 'normal_completion_audit' && t.task_id);
    const auditTaskIds = new Set(auditTriggers.map(t => t.task_id));
    const singleAuditTaskId = auditTaskIds.size === 1 ? auditTriggers[0].task_id : null;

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

    // Autonomous supervisor reviews MUST acquire & settle an autonomous model resource lease; if acquisition fails, defer cleanly instead of bypassing budget (#05 & #09)!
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

    let parsed = null;
    let deltaObj = null;
    let deltaMsg = null;
    let model = null;
    let modelKey = null;
    let nextDeltaSigs = null;
    let pendingTurnMsgs = [];
    let totalTokens = null;
    const startLatestSeq = this.platform.room?.lastSavedMessage?.get?.(roomId)?.sequence ?? track.lastReviewedSeq;
    try {
      const modelSelection = bindModel(this.runtime.model, selection, 'reflection');
      model = boundModel(this.runtime.model, modelSelection);
      modelKey = `${model.provider}/${model.id}/${modelSelection?.thinking_level ?? 'off'}`;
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
      deltaObj = this.buildRoomDeltaSnapshot(roomId, track, validTriggers);
      const {
        _host_profile_mtime_ms: _ignoredHpMtime,
        _latest_user_seq: _ignoredUserSeq,
        _snapshot_captured_at: _ignoredCapturedAt,
        _dispatch_snapshot: _ignoredDispatchSnap,
        ...wireDelta
      } = deltaObj;
      const deltaBuilt = buildCompactSupervisorWireDelta(
        wireDelta,
        canReuseTrack ? track.lastDeltaSigs : null,
      );
      const compactWireDelta = deltaBuilt.payload;
      nextDeltaSigs = deltaBuilt.sigs;
      deltaMsg = textMessage(compactWireDelta, Date.now());
      // Bounded append-only supervisor track: preserves warm KV-Cache prefix & recent read evidence
      // across reviews (up to 16 turns / 72K tokens / 25m idle), then resets cleanly to cap cached cost.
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
            chargeAccount: 'host',
            ...(autoLease?.id ? { hostUsageId: autoLease.id } : {}),
            submittedBy: actor,
          },
        },
        enableTools: true,
      });

      totalTokens = Number.isSafeInteger(auxResult?.totalTokens)
        ? auxResult.totalTokens
        : (Number.isSafeInteger(auxResult?.message?.usage?.totalTokens) ? auxResult.message.usage.totalTokens : null);
      const rawCost = auxResult?.totalCostUsd !== undefined
        ? auxResult.totalCostUsd
        : (auxResult?.message?.usage?.cost?.total ?? auxResult?.message?.usage?.cost ?? null);
      const measuredCostUsd = rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0
        ? Number(rawCost)
        : undefined;
      const costUnknown = Boolean(auxResult?.costUnknown || measuredCostUsd === undefined);

      if (controller.signal.aborted || auxResult?.aborted) {
        autoLease?.finish?.({
          outcome: 'aborted',
          tokens: totalTokens,
          ...(measuredCostUsd !== undefined ? { cost_usd: measuredCostUsd } : {}),
          ...(costUnknown ? { cost_unknown: true } : {}),
        });
        supSvc.releaseTriggersOnFailure(roomId, validIds, { backoffMs: 2 * 60_000 });
        return;
      }
      parsed = extractJsonObject(auxResult?.text || '');
      if (!parsed || typeof parsed !== 'object') {
        autoLease?.finish?.({
          outcome: 'unparseable',
          tokens: totalTokens,
          ...(measuredCostUsd !== undefined ? { cost_usd: measuredCostUsd } : {}),
          ...(costUnknown ? { cost_unknown: true } : {}),
        });
        supSvc.releaseTriggersOnFailure(roomId, validIds);
        return;
      }
      pendingTurnMsgs = Array.isArray(auxResult?.turnMessages) && auxResult.turnMessages.length
        ? auxResult.turnMessages
        : (auxResult?.message ? [auxResult.message] : []);
      autoLease?.finish?.({
        outcome: 'complete',
        tokens: totalTokens,
        ...(measuredCostUsd !== undefined ? { cost_usd: measuredCostUsd } : {}),
        ...(costUnknown ? { cost_unknown: true } : {}),
      });
    } catch (err) {
      const partial = err?.partialUsage || null;
      const errTokens = Number.isSafeInteger(partial?.totalTokens) ? partial.totalTokens : totalTokens;
      const errCost = typeof partial?.totalCostUsd === 'number' && Number.isFinite(partial.totalCostUsd) && partial.totalCostUsd >= 0
        ? partial.totalCostUsd
        : undefined;
      autoLease?.finish?.({
        outcome: controller.signal.aborted ? 'aborted' : 'failed',
        tokens: errTokens,
        ...(errCost !== undefined ? { cost_usd: errCost } : {}),
        cost_unknown: Boolean(partial?.costUnknown || errCost === undefined),
      });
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

    // Capture start-of-review task revisions (including completed audit tasks) so mid-run cancellations, v1->v2 edits, or invented task IDs NEVER commit stale work (#03 & #06)!
    const startTaskRevMap = new Map();
    for (const t of (deltaObj.tasks || [])) startTaskRevMap.set(t.id, t.goal_revision || 1);
    for (const t of (deltaObj.completed_tasks_for_audit || [])) startTaskRevMap.set(t.id, t.goal_revision || 1);
    for (const trig of validTriggers) {
      if (trig.task_id && !startTaskRevMap.has(trig.task_id) && Number.isSafeInteger(trig.goal_revision)) {
        startTaskRevMap.set(trig.task_id, trig.goal_revision);
      }
    }

    // Wrap entire commit phase in try/catch so ANY failure releases in_flight triggers back to pending instead of stranding them (#04)!
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const maxSeqInDelta = Math.max(track.lastReviewedSeq, Number(deltaObj._latest_user_seq) || 0, Number(startLatestSeq) || 0);

      // Pure stopped-room read-only Hub queries NEVER upgrade to executable permissions even if user unstopped the room mid-flight (#05)!
      const isReadOnlyStoppedBatch = validTriggers.every(t => t.read_only_stopped === true);
      const nonHubTriggers = validTriggers.filter(t => !t.from_hub);
      const minNonHubEpoch = nonHubTriggers.length
        ? Math.min(...nonHubTriggers.map(t => t.stop_epoch ?? 0))
        : (this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0);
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

      // Per-trigger side-effect dedup keys (resilient even if retry mixes in a new trigger!)
      const hasSideEffectSent = kind => validIds.some(tid => this.committedSideEffects.has(`${roomId}:${tid}:${kind}`));
      const markSideEffectSent = kind => {
        for (const tid of validIds) {
          this.committedSideEffects.add(`${roomId}:${tid}:${kind}`);
          if (this.committedSideEffects.size > 400) {
            const first = this.committedSideEffects.values().next().value;
            if (first) this.committedSideEffects.delete(first);
          }
        }
      };

      // 1. Project advice routed EXCLUSIVELY to this room's Summon lead via enqueueStewardEvent (never broadcast, never directly to specialists, never automatic Hub escalation cards).
      const corr = (parsed.lead_advice && typeof parsed.lead_advice === 'object')
        ? parsed.lead_advice
        : ((parsed.public_correction && typeof parsed.public_correction === 'object') ? parsed.public_correction : null);
      const hasRoomWidePeriodic = validTriggers.some(t => t && (
        t.kind === 'periodic_stagnation_check'
        || (t.kind === 'correction_recheck' && t.from_periodic === true)
      ));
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
      let deferredCorrectionSeq = null;
      let deferredDispatchReason = null;
      let heldMissingLead = false;
      if (execRoomFresh.ok && !hasSideEffectSent('lead_advice') && corr && typeof corr.text === 'string' && corr.text.trim()) {
        const boundTaskId = corr.task_id
          || unambiguousTaskId
          || (scopedTaskIds.size === 1 ? singleAuditTaskId : null);
        const verified = boundTaskId ? verifyLiveTaskFresh(boundTaskId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
        const corrFresh = boundTaskId ? Boolean(verified) : true;
        const rawStepId = typeof corr.step_id === 'string' && corr.step_id.trim() ? corr.step_id.trim() : null;
        const boundStep = (rawStepId && verified?.task)
          ? ((verified.task.steps || []).find(s => s && s.id === rawStepId) || null)
          : null;
        const lastCorrMs = lastCorrectionAt ? (Date.parse(lastCorrectionAt) || 0) : 0;
        const sameProblem = corr.problem_key && corr.problem_key === curRec.ledger?.last_problem_key;
        const cooledDown = !sameProblem || hasHubTrigger || (nowMs - lastCorrMs) >= PUBLIC_CORRECTION_COOLDOWN_MS;
        if (corrFresh && cooledDown && room) {
          // Guard against newer user instructions arriving while the supervisor was evaluating.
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
            deferredCorrectionSeq = liveLatestUserSeq;
          } else {
            // Scoped pre-send recheck: defer only when evidence clearly ties a mid-flight change to the advised
            // stage/owner/target bot (never suppress advice over an unrelated or unattributed session on the same broad goal).
            if (verified?.task && deltaObj._dispatch_snapshot) {
              const tid = verified.task.id;
              const prevTaskSnap = deltaObj._dispatch_snapshot.tasks?.[tid] || null;
              const prevWriteSessions = (deltaObj._dispatch_snapshot.writeSessions || []).filter(s => s.task_id === tid);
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
                const prev = prevSessionMap.get(s.id);
                if (!prev) return true;
                if (s.latest_call_id && prev.latest_call_id && s.latest_call_id !== prev.latest_call_id) return true;
                return false;
              });
              const explicitTargetBot = typeof corr.target_bot_id === 'string' && corr.target_bot_id.trim()
                ? corr.target_bot_id.trim()
                : null;
              if (boundStep) {
                const prevStep = prevTaskSnap?.steps?.[boundStep.id] || null;
                const stepChanged = Boolean(prevStep && (
                  prevStep.status !== boundStep.status
                  || (prevStep.owner || null) !== (boundStep.owner || null)
                ));
                const relevantBots = new Set([boundStep.owner || null, explicitTargetBot].filter(Boolean));
                // Only match a write session when it explicitly belongs to the stage's owner or target_bot_id.
                // Unattributed sessions on a broad goal never suppress advice for an unassigned stage.
                const relevantSessionStarted = relevantBots.size > 0 && changedOrNewWriteSessions.some(s => {
                  const botId = s.execution_actor?.id || s.owner?.id || null;
                  return Boolean(botId && relevantBots.has(botId));
                });
                if (stepChanged || relevantSessionStarted) {
                  deferredDispatchReason = stepChanged ? `step_changed:${boundStep.id}` : `work_started:${boundStep.id}`;
                }
              } else {
                const ownerChanged = Boolean(prevTaskSnap && (prevTaskSnap.owner_bot_id || null) !== (verified.task.owner_bot_id || null));
                const anyStepChanged = Boolean(prevTaskSnap && (verified.task.steps || []).some(s => {
                  const ps = prevTaskSnap.steps?.[s.id];
                  return ps && (ps.status !== s.status || (ps.owner || null) !== (s.owner || null));
                }));
                const relevantSessionStarted = explicitTargetBot
                  ? changedOrNewWriteSessions.some(s => (s.execution_actor?.id || s.owner?.id) === explicitTargetBot)
                  : changedOrNewWriteSessions.length > 0;
                if (ownerChanged || anyStepChanged || relevantSessionStarted) {
                  deferredDispatchReason = relevantSessionStarted ? `work_started:${tid.slice(0, 8)}` : `dispatch_changed:${tid.slice(0, 8)}`;
                }
              }
            }
            if (!deferredDispatchReason) {
              const leadId = (room.lead_bot_id && Array.isArray(room.members) && room.members.includes(room.lead_bot_id))
                ? room.lead_bot_id
                : null;
              const leadBot = leadId ? this.platform.store.get('platform-bots', leadId) : null;
              const hasActiveLead = Boolean(leadBot && leadBot.enabled !== false && !leadBot.archivedAt);
              if (!hasActiveLead) {
                // Never fall back to an ordinary specialist: hold pending until the room's Summon lead recovers.
                heldMissingLead = true;
              } else {
                const rawText = corr.text.trim();
                const ev = this.platform.tasks?.enqueueStewardEvent?.(room, leadId, {
                  id: `tension.advice:${roomId}:${verified?.task?.id || 'room'}:${nowMs}`,
                  type: 'tension.advice',
                  ...(verified?.task ? { task_id: verified.task.id, task_title: verified.task.title, goal_revision: verified.expectedRev } : {}),
                  ...(boundStep ? { step_id: boundStep.id, step_title: boundStep.title } : {}),
                  ...(corr.problem_key ? { problem_key: String(corr.problem_key).slice(0, 80) } : {}),
                  summary: rawText,
                  guidance: `张力监制独立周期复盘意见（仅送达本群主控 Summon）：${rawText}\n你可以结合最新事实决定采纳调向或维持原计划，无需单独回报采纳回执。`,
                });
                if (ev) {
                  this.platform.runtime?.wake?.();
                  markSideEffectSent('lead_advice');
                  lastCorrectionAt = nowIso;
                  lastCorrectionMsgId = ev.id;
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

      // 8. Record per-task reviewed_goal_revisions (both route_kickoff AND per-task normal_completion_audit)
      // and settle ONLY triggers with a valid explicit verdict matching the exact audited goal_revision!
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

      const idsToAck = [];
      const missedAuditTriggers = [];
      for (const trig of validTriggers) {
        if (trig.kind === 'normal_completion_audit' && trig.task_id && execRoomFresh.ok) {
          const expectedRev = trig.goal_revision || startTaskRevMap.get(trig.task_id) || 1;
          const auditedRev = auditedTaskRevs.get(trig.task_id);
          if (auditedRev != null && auditedRev === expectedRev) {
            const prevEntry = typeof reviewedGoalRevs[trig.task_id] === 'object' && reviewedGoalRevs[trig.task_id]
              ? { ...reviewedGoalRevs[trig.task_id] }
              : {};
            prevEntry.completion_audited_rev = auditedRev;
            reviewedGoalRevs[trig.task_id] = prevEntry;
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

      // Recalculate dormancy: when NO live execute task remains and manual_override !== 'on'
      // (and no missed audit tasks remain), settle unconditionally to dormant!
      const prevRecheckCount = validTriggers.reduce((m, t) => Math.max(m, Number(t?.recheck_count) || 0), 0);
      const liveTasksNow = (this.platform.tasks?.rawForRoom?.(roomId) || [])
        .filter(t => t && ['active', 'waiting'].includes(t.status));
      const liveExecuteNow = liveTasksNow.some(t => t.intent === 'execute');
      const deferredReason = deferredCorrectionSeq
        ? `user_msg:#${deferredCorrectionSeq}`
        : (deferredDispatchReason || null);
      const needsCorrectionRecheck = Boolean(execRoomFresh.ok && liveExecuteNow && deferredReason && prevRecheckCount < 2);
      const hasMissedAudits = missedAuditTriggers.length > 0;
      // When no live execute task remains (and not manually forced on), cancel all leftover open watches and go dormant unconditionally.
      if (!liveExecuteNow && curRec.manual_override !== 'on' && !hasMissedAudits) {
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
      const goDormant = (!execRoomFresh.ok) || (curRec.manual_override !== 'on' && !liveExecuteNow && !hasMissedAudits);

      const nextCheckAt = (!goDormant && execRoomFresh.ok && typeof parsed.next_check_at === 'string' && Number.isFinite(Date.parse(parsed.next_check_at)))
        ? new Date(Date.parse(parsed.next_check_at)).toISOString()
        : null;

      // Sync ledger rejected_routes ONLY against explicit task-level withdrawals (withdrawn_rejected_routes);
      // NEVER wipe v1 redlines or silently truncate active redlines/concerns!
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

      const nextReviewedSeq = Math.max(track.lastReviewedSeq, maxSeqInDelta);
      const nextUserRedlines = Array.isArray(parsed.user_redlines)
        ? parsed.user_redlines.map(v => String(v || '').trim()).filter(Boolean)
        : (Array.isArray(curRec.ledger?.user_redlines) ? curRec.ledger.user_redlines : []);
      const newlyResolved = Array.isArray(parsed.resolved_concerns)
        ? parsed.resolved_concerns.map(v => String(v || '').trim()).filter(Boolean).map(text => ({ text, at: nowIso }))
        : [];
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

      const hasCommittedPeriodic = execRoomFresh.ok && validTriggers.some(t => t && t.kind === 'periodic_stagnation_check');
      const isPeriodicScopeBatch = execRoomFresh.ok && validTriggers.some(t => t && (
        t.kind === 'periodic_stagnation_check'
        || (t.kind === 'correction_recheck' && t.from_periodic === true)
      ));
      const cleanLedgerSummary = typeof parsed.ledger_summary === 'string' && parsed.ledger_summary.trim()
        ? parsed.ledger_summary.trim()
        : '';
      // Never write an invalidated/deferred global judgment into last_periodic_summary;
      // let the resulting periodic correction_recheck update it once verified against fresh facts.
      const canUpdatePeriodicSummary = isPeriodicScopeBatch && !deferredReason && !heldMissingLead;
      const nextPeriodicSummary = canUpdatePeriodicSummary
        ? (cleanLedgerSummary || curRec.ledger?.last_periodic_summary || '')
        : (curRec.ledger?.last_periodic_summary || '');
      const nextFocusedSummary = !isPeriodicScopeBatch
        ? (cleanLedgerSummary || curRec.ledger?.summary || '')
        : (curRec.ledger?.summary || (canUpdatePeriodicSummary ? cleanLedgerSummary : '') || '');
      const nextOpenConcerns = Array.isArray(parsed.open_concerns)
        ? parsed.open_concerns.map(v => String(v || '').trim()).filter(Boolean)
        : (Array.isArray(curRec.ledger?.open_concerns) ? curRec.ledger.open_concerns : []);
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
          ...(curRec.ledger || {}),
          summary: nextFocusedSummary,
          last_periodic_summary: nextPeriodicSummary,
          user_redlines: nextUserRedlines,
          open_concerns: nextOpenConcerns,
          recent_resolved_concerns: recentResolvedConcerns,
          pending_archive_resolved_concerns: pendingArchive,
          ...(resolvedArchivePath ? { resolved_concerns_archive_path: resolvedArchivePath, resolved_concerns_total: resolvedTotal } : {}),
          rejected_routes: mergedLedgerRejected,
          task_outcomes: nextTaskOutcomes,
          step_outcomes: nextStepOutcomes,
          reviewed_goal_revisions: reviewedGoalRevs,
          last_reviewed_seq: nextReviewedSeq,
          ...(deltaObj._host_profile_mtime_ms ? { last_host_profile_mtime_ms: deltaObj._host_profile_mtime_ms } : {}),
          last_verdict: String(parsed.verdict || 'ok'),
          ...(execRoomFresh.ok && corr?.problem_key && !deferredReason && !heldMissingLead ? { last_problem_key: String(corr.problem_key).slice(0, 80) } : {}),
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
        // Release un-audited completion triggers back to pending so the missed tasks are audited on the next pass.
        supSvc.releaseTriggersOnFailure(roomId, missedAuditTriggers.map(t => t.id), { backoffMs: 5_000 });
      }

      const preserveGoDormant = validTriggers.some(t => t?.go_dormant_after === true) && !liveExecuteNow && curRec.manual_override !== 'on';
      if (needsCorrectionRecheck) {
        const recheckTaskId = corr?.task_id
          ? (verifyLiveTaskFresh(corr.task_id, { allowCompletedAudit: auditTaskIds.size > 0 })?.task?.id || (scopedTaskIds.size === 1 ? singleAuditTaskId : null))
          : (unambiguousTaskId || (scopedTaskIds.size === 1 ? singleAuditTaskId : null));
        const recheckCause = deferredCorrectionSeq
          ? `审视期间群内新增用户消息（截至 #${deferredCorrectionSeq}）`
          : `审视期间相关派工或阶段状态已变化（${deferredDispatchReason}）`;
        if (auditTaskIds.size > 0) {
          for (const aid of auditTaskIds) {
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
        } else {
          supSvc.enqueueTrigger(roomId, {
            kind: 'correction_recheck',
            anchor: `corr_recheck:${roomId}:${deferredReason}`,
            recheck_count: prevRecheckCount + 1,
            ...(isPeriodicScopeBatch ? { from_periodic: true } : {}),
            ...(recheckTaskId ? { task_id: recheckTaskId, goal_revision: startTaskRevMap.get(recheckTaskId) || 1 } : {}),
            ...(preserveGoDormant ? { go_dormant_after: true } : {}),
            summary: `上一轮拟发建议因${recheckCause}而自动暂缓，请结合最新派工与进展重新核实是否仍需纠偏。`,
          }, { activate: true, debounceMs: 5_000 });
        }
      }
    } catch (commitErr) {
      supSvc.releaseTriggersOnFailure(roomId, validIds);
      throw commitErr;
    }
  }
}
