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
  'dossier',
  'host_profile_ref',
  'tasks',
  'pending_governance_notices',
  'pending_governance_notices_total',
  'completed_tasks_for_audit',
  'live_sessions',
  'idle_members',
  'exclusive_resources',
  'recent_operations',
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
  if (Array.isArray(wireDelta.recent_messages) && wireDelta.recent_messages.length) {
    compact.recent_messages = wireDelta.recent_messages;
  }
  if (wireDelta.remaining_unread_delta_messages > 0) {
    compact.remaining_unread_delta_messages = wireDelta.remaining_unread_delta_messages;
  }
  return { payload: compact, sigs };
}

// Immutable system prompt shared across all rooms for high KV-Cache hit.
const SUPERVISOR_SYSTEM_PROMPT = [
  '你是 Summon Bot 平台托管、直属用户的「张力监制（Tension Supervisor）」——独立于被监督的项目执行团队，是程序张力机的大脑与可执行手脚。',
  '你不是乙方项目经理，不背任何历史施工沉没成本，绝不写业务代码、绝不开写型工作会话、绝不冒充用户本人越权解锁阶段门禁或替用户拍板验收。',
  '',
  '## 你的四大核心职责',
  '1. **尽早拦住手搓与低上限路线（重大选型前就睁眼）**：看到新目标立项、首次重型派工或路线变更时，立刻审视——决定成品上限的底座（引擎原生系统、成熟插件/模板、成品资产）是否先查了成熟方案？是否用目标视角下的最小可验样本验证过，而不是拿“能编译/能导入”当达标并铺开几十次局部微调？防止已否决路线换皮回流。',
  '2. **督促并行利用率与合理串行边界**：结合全量活跃会话、`idle_members`（当前空闲专员）与 `exclusive_resource`（真实独占写资源如共享工程/录屏窗口），分清“确需串行”与“白白闲置”，及时点醒可立即并行推进的独立线。',
  '3. **用真实眼睛做节点验真**：你有严格只读的 `inspect_visual`（同主力多模态模型瞬时旁路审图，支持单图或将实机截图与参考图并排对照；若附件已带 `prior_visual_review` 且原图未变可先看既有结论避免重复烧额度，需要独立二审时传 `independent: true`）、`read`（文档/群消息/日志/外挂图片历史审图记录）、`find`、`web_search` 与只读 `exec` / 只读工作引擎。新成果截图或群图片附件落地时，**必须调 `inspect_visual` 亲眼看图**（或复用明确一致的既有图板审图），绝不听信纯文字自证，也不凭文件名猜测画面；缺少可用证据时如实标明“未核验”及原因。',
  '4. **盯紧盘中文档沉淀、外挂账本与软锁治理闭环**：检查 `docs/CURRENT.md` 是否同步了当前方案、产物入口与已否决路线；留意 `pending_governance_notices`（专员变更请求与软锁提醒）和任务 `waiting_on`（等待用户时不误催）；每轮保持结构化 `dossier` 账本干净准确（记住仍生效的用户原始诉求与红线 `user_redlines`，及时将已闭环的关注移出 `open_concerns`），挂出结构化 `watches`（优先绑定具体 `operation_id`、`artifact_version` 或 `task_stage`）并回填过往 `open_predictions` 的真实结果。',
  '',
  '## 纠偏静默与分层出口铁律（防群聊刷屏雪崩）',
  '- 一切正常或刚纠偏过无新证据时，`public_correction` 必须为 `null`（极度克制，只对确有差距或重大风险发声）。',
  '- **默认走团队内部私密定向通道**：常规提醒与技术纠偏请保持 `audience: "team"`（默认，无需填 `notify_user`），平台会以仅团队可见的内部定向明细精准唤醒指定责任人 `target_bot_id`（优先目标专员，失活自动回落群主），**不刷屏污染用户前台聊天流**。只有确需让用户在当前项目群直接知情的风险提示，才显式设置 `"audience": "user"`（或 `"notify_user": true`）。',
  '- 需要纠偏时，**必须指定唯一 1 位责任人 `target_bot_id`**（通常是群主或对应专业主责），正文简明直给：事实差距 + 建议核查/调整动作 + 明确不影响哪些独立并行线 + 你下次在什么节点复查。禁止群发引发全员复读。',
  '- 若执行团队拿出真实证据证明你的旧判断不适用（如某资产全程只在远景），爽快撤回或缩小范围。',
  '- 只有触及用户已定红线、连催不动、或需要用户做大方向/预算/范围拍板时，才通过 `hub_escalation` 向 `Summon` 主群发独立决策卡。',
  '- 若本次触发来自用户在 `Summon` 主群的直接批示或卡片回复（`from_hub: true`），务必填写简明 `hub_reply` 给用户明确回执；若用户在主群用自然语言回复了 `model_policy` 策略卡，且明确无歧义地选定了该卡 `allowed_policy_actions` 中的某一项，才填写 `model_policy_decisions`（支持同批多张策略卡；有歧义时不要猜测，省略并在 `hub_reply` 澄清）。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释）',
  '{',
  '  "verdict": "ok" | "correct" | "escalate" | "wait" | "replied_hub",',
  '  "ledger_summary": "一句话高空账本摘要（<=220字，记录当前目标进展、主要风险与下次核查重点）",',
  '  "user_redlines": ["可选：当前仍生效的用户原始诉求与硬红线（省略则保留既有账本红线）"],',
  '  "open_concerns": ["当前仍未闭环、需继续盯防的具体事项（已闭环的直接移除，无则 []）"],',
  '  "resolved_concerns": ["可选：本轮刚确认闭环的关注简述"],',
  '  "public_correction": null | {"target_bot_id":"<单个Bot ID或名字>","audience":"team"|"user","text":"[张力监制] 简明直给的纠偏正文","task_id":"<可选8位或完整task_id>","problem_key":"<短锚点key用于防重复刷屏>"},',
  '  "hub_escalation": null | {"title":"<简短标题>","summary":"<向用户说明事实差距与可选方案>","task_id":"<可选>","goal_revision":1,"suggested_action":"<建议动作>","urgent":true},',
  '  "hub_reply": null | {"title":"<回复标题>","summary":"<简明回复用户在Summon主群的交代或汇报当前账本>"},',
  '  "model_policy_decisions": [{"lease_key":"<必须严格等于本次hub_decision_reply触发里的policy_lease_key>","action":"<必须严格属于本次allowed_policy_actions>"}],',
  '  "watches": [{"key":"<稳定短key>","kind":"operation"|"artifact_version"|"time"|"task_stage","operation_id":"<盯具体操作ID>","session_id":"<可选>","task_id":"<可选>","step_id":"<可选,kind=task_stage时>","target_status":"<可选,如done>","artifact_result_id":"<可选>","min_revision":1,"next_check_at":"<ISO时间,kind=time时>","reason":"<复查目的>","expected_outcome":"<预期看到什么变化>"}],',
  '  "predictions": [{"id":"<回填本群开放旧预测时传原id,新建省略>","hypothesis":"<可证伪预期>","falsifier":"<什么事实会推翻它>","status":"open"|"confirmed"|"falsified","observed_outcome":"<实测结果>","decision_change":"<改变了什么决策>"}],',
  '  "rejected_routes": [{"route":"<被否决的路线/底模/方法>","scope":"<适用范围,如近景角色>","reason":"<否决原因>","reconsider_if":"<什么条件下才重评>","task_id":"<可选8位或完整task_id>"}],',
  '  "audited_tasks": [{"task_id":"<本轮逐项终审的已完成任务完整或8位ID>","goal_revision":1,"verdict":"ok"|"correct"|"escalate","note":"<简述核查结论>"}],',
  '  "trigger_doc_sync": null | {"reason":"<发现docs/CURRENT.md严重滞后时的具体原因>"},',
  '  "next_check_at": null | "<ISO时间，仅在需要明确定时复查时填写>",',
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

function queryRoomRecentOperations(store, sessionIds, limit = 16) {
  const ids = [...new Set((sessionIds || []).filter(Boolean))];
  if (!ids.length || !store?.db) return [];
  try {
    const placeholders = ids.map(() => '?').join(',');
    const rows = store.db.prepare(`
      SELECT data FROM records
      WHERE kind='session-operations'
        AND json_extract(data,'$.session_id') IN (${placeholders})
      ORDER BY COALESCE(json_extract(data,'$.finished_at'), json_extract(data,'$.started_at'), updated_at) DESC, rowid DESC
      LIMIT ?
    `).all(...ids, limit);
    return rows.map(row => {
      const op = JSON.parse(row.data);
      return {
        operation_id: op.id,
        call_id: op.call_id || null,
        session_id: op.session_id,
        status: op.status,
        ...(op.error ? { error: String(op.error).slice(0, 320) } : {}),
        ...(Array.isArray(op.artifacts) && op.artifacts.length ? { artifacts: op.artifacts.slice(0, 8) } : {}),
        started_at: op.started_at || op.createdAt || null,
        finished_at: op.finished_at || null,
      };
    });
  } catch {
    return [];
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
    const userName = userDisplayName(this.platform.dataRoot);
    const roomWs = this.platform.roomWorkspaces?.(roomId) || { roomWorkspace: null, attachedWorkspaces: [] };

    const nowMs = Date.now();
    const rawTasks = (this.platform.tasks?.rawForRoom?.(roomId) || [])
      .filter(t => t && ['active', 'waiting'].includes(t.status));
    const mapTaskView = t => {
      const cleanPrefs = activeExecutionPreferences(t.execution_preferences, nowMs);
      return {
        id: t.id,
        title: t.title,
        intent: t.intent || 'inquiry',
        status: t.status,
        goal_revision: t.goal_revision || 1,
        done_criteria: t.done_criteria || null,
        live_summary: t.live_summary || null,
        owner_bot_id: t.owner_bot_id || null,
        steps: (t.steps || []).map(s => ({ id: s.id, title: s.title, status: s.status, owner: s.owner || null, note: s.note || null })),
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
    const allPendingGovernance = this.platform.tasks?.listPendingGovernanceNotices?.(roomId) || [];
    const governanceSnapshotAt = new Date().toISOString();
    const pendingGovernanceNotices = allPendingGovernance
      .map(n => ({
        id: n.id,
        kind: n.kind || 'proposal',
        task_id: n.task_id || null,
        task_title: n.task_title || n.title || null,
        by: n.bot_name || n.actor_id || n.bot_id || null,
        requested_status: n.requested_status || null,
        ...(n.waiting_on ? { waiting_on: n.waiting_on } : {}),
        summary: n.summary || n.live_summary || null,
        at: n.at || n.createdAt || null,
      }));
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

    const allLiveSessions = (this.platform.executions?.liveSessions?.() || []).filter(s =>
      !s.authority_revoked && s.control?.state === 'active' && LIVE_SESSION_STATUSES.has(s.status)
      && (s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId)),
    );
    const busyBotIds = new Set();
    const exclusiveLocks = [];
    const liveSessions = allLiveSessions.map(s => {
      const botId = s.execution_actor?.id || s.owner?.id || null;
      if (botId) busyBotIds.add(botId);
      if (s.exclusive_resource) {
        exclusiveLocks.push({ resource: s.exclusive_resource, session_id: s.id, bot_id: botId, engine: s.engine });
      }
      return {
        session_id: s.id,
        bot_id: botId,
        bot_name: botId ? (this.platform.actorLabel?.(botId) || botId) : null,
        engine: s.engine,
        status: s.status,
        task_id: s.task_id || null,
        work_summary: s.work_summary || null,
        ...(s.exclusive_resource ? { exclusive_resource: s.exclusive_resource } : {}),
        ...(s.latest_call_id ? { current_call_id: s.latest_call_id } : {}),
        started_at: s.created_at || null,
        updated_at: s.updated_at || null,
      };
    });

    const idleMembers = (room?.members || [])
      .filter(id => id && id !== 'user' && !busyBotIds.has(id))
      .map(id => {
        const b = this.platform.store.get('platform-bots', id);
        if (!b || b.enabled === false || b.archivedAt) return null;
        return { id, name: b.name || id, role: b.built_in_role?.id || 'default' };
      })
      .filter(Boolean);

    // Targeted SQLite query for newest operations in this room's sessions (including completed audit tasks!)
    const roomSessionIds = [
      ...liveSessions.map(s => s.session_id),
      ...rawTasks.flatMap(t => Array.isArray(t.session_ids) ? t.session_ids : []),
      ...completedAuditTasks.flatMap(t => Array.isArray(t.session_ids) ? t.session_ids : []),
      ...triggers.map(t => t.session_id).filter(Boolean),
    ];
    const recentOps = queryRoomRecentOperations(this.platform.store, roomSessionIds, 16);

    // Incremental message fetch by sequence: FIFO slice (first 40 unread) so bursts settle in one pass and advancing lastReviewedSeq NEVER skips unread messages!
    let recentMessages = [];
    let remainingUnreadDelta = 0;
    try {
      const latestMsg = this.platform.room?.lastSavedMessage?.get?.(roomId);
      if (latestMsg && latestMsg.sequence > track.lastReviewedSeq) {
        const rawDelta = track.lastReviewedSeq > 0
          ? (this.platform.room.history?.range?.(roomId, track.lastReviewedSeq, latestMsg.sequence, userName) || [])
          : (this.platform.room.recentMessages?.(roomId, 'user', 20) || []);
        const visibleDelta = rawDelta.filter(m => !m.excludeFromContext);
        const picked = track.lastReviewedSeq > 0 ? visibleDelta.slice(0, 40) : visibleDelta.slice(-20);
        remainingUnreadDelta = track.lastReviewedSeq > 0 ? Math.max(0, visibleDelta.length - picked.length) : 0;
        recentMessages = picked.map(m => ({
          id: m.id,
          seq: m.sequence,
          sender: m.senderId === 'user' ? userName : (m.senderName || m.senderId),
          sender_id: m.senderId,
          ...(m.delegatedBy ? { delegated_by: m.delegatedBy } : {}),
          ...(m.internalOnly ? { internal_only: true } : {}),
          ...spillLargeMessageText(this.platform.dataRoot, m.id, 'text', m.content),
          ...(m.internalOnly && m.details ? spillLargeMessageText(this.platform.dataRoot, m.id, 'details', m.details) : {}),
          ...(Array.isArray(m.attachments) && m.attachments.length
            ? {
                attachments: m.attachments.map(a => {
                  const isImg = /^image\//i.test(String(a.mimeType || '')) || /\.(png|jpe?g|webp|gif)$/i.test(String(a.name || ''));
                  const supCtx = { actor: { kind: 'platform', id: 'platform' }, conversation: { space: { kind: 'room', id: roomId } } };
                  const supCanReadRef = ref => {
                    if (!ref || typeof ref !== 'object') return false;
                    if (typeof this.platform.canReadReference === 'function') {
                      try { return Boolean(this.platform.canReadReference(ref, supCtx)); } catch { return false; }
                    }
                    return ref.kind === 'file' && ref.id === a.id;
                  };
                  const supCanReadRoom = rid => {
                    if (!rid) return true;
                    const r = this.platform.store.get('rooms', rid);
                    return r?.mode !== 'direct' || rid === roomId;
                  };
                  const shelf = isImg && a.id
                    ? getVisualShelfSummary(this.platform.store, { kind: 'file', id: a.id }, {
                        currentRevision: a.revision ?? null,
                        limit: 1,
                        roomId,
                        canReadRef: supCanReadRef,
                        canReadRoom: supCanReadRoom,
                      })
                    : [];
                  const latestNote = shelf.at(-1) || null;
                  return {
                    id: a.id,
                    name: a.name,
                    mime: a.mimeType || null,
                    ...(latestNote ? {
                      prior_visual_review: {
                        inspection_id: latestNote.inspection_id,
                        by: latestNote.inspector,
                        at: latestNote.inspected_at,
                        use: latestNote.use,
                        ...(latestNote.total_inspections ? { total_inspections: latestNote.total_inspections } : {}),
                        file_modified_since: latestNote.file_modified_since_inspection ?? null,
                        read_ref: { kind: 'file', id: a.id },
                      },
                    } : {}),
                  };
                }),
              }
            : {}),
          at: m.createdAt,
        }));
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
    const failedSinceIso = rec?.last_review_at && (nowMs - Date.parse(rec.last_review_at)) < 30 * 60_000
      ? rec.last_review_at
      : new Date(nowMs - 30 * 60_000).toISOString();
    const recentFailedCalls = queryRoomRecentFailedCalls(this.platform.store, roomId, failedSinceIso, 8);
    const hostProfileSnap = readHostProfile(this.platform.dataRoot);
    const lastSeenHpMtime = Number(rec?.ledger?.last_host_profile_mtime_ms) || 0;
    const hpChanged = Boolean(hostProfileSnap?.mtime_ms && lastSeenHpMtime && hostProfileSnap.mtime_ms > lastSeenHpMtime + 50);

    // Persistent externalized Supervisor Dossier (keeps recent 12 resolved concerns inline + lossless archive path on disk!)
    const allInlineResolved = Array.isArray(rec?.ledger?.recent_resolved_concerns) ? rec.ledger.recent_resolved_concerns : [];
    const dossier = {
      summary: rec?.ledger?.summary || '',
      user_redlines: Array.isArray(rec?.ledger?.user_redlines) ? rec.ledger.user_redlines : [],
      open_concerns: Array.isArray(rec?.ledger?.open_concerns) ? rec.ledger.open_concerns : [],
      rejected_routes: Array.isArray(rec?.ledger?.rejected_routes) ? rec.ledger.rejected_routes : [],
      user_directives: Array.isArray(rec?.ledger?.user_directives) ? rec.ledger.user_directives : [],
      ...(allInlineResolved.length
        ? { recent_resolved_concerns: allInlineResolved.slice(-12) }
        : {}),
      ...(rec?.ledger?.resolved_concerns_archive_path ? {
        resolved_concerns_archive_path: rec.ledger.resolved_concerns_archive_path,
        resolved_concerns_total: rec.ledger.resolved_concerns_total || allInlineResolved.length,
      } : {}),
      last_verdict: rec?.ledger?.last_verdict || null,
      last_reviewed_seq: track.lastReviewedSeq,
      updated_at: rec?.ledger?.updated_at || null,
    };

    return {
      type: 'tension_supervisor_delta',
      now: new Date().toISOString(),
      room_id: roomId,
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
      ...(pendingGovernanceNotices.length ? {
        pending_governance_notices: pendingGovernanceNotices,
        pending_governance_notices_total: allPendingGovernance.length,
        governance_snapshot_at: governanceSnapshotAt,
      } : {}),
      ...(completedAuditTasks.length ? { completed_tasks_for_audit: completedAuditTasks.map(mapTaskView) } : {}),
      live_sessions: liveSessions,
      idle_members: idleMembers,
      exclusive_resources: exclusiveLocks,
      recent_operations: recentOps,
      ...(blockingProposals.length ? { blocking_proposals: blockingProposals } : {}),
      ...(recentFailedCalls.length ? { recent_failed_calls: recentFailedCalls } : {}),
      docs_status: { current_md: currentDoc, docs_count: docsListing.total, docs: docsListing.docs.slice(0, 12) },
      open_watches: openWatches.map(w => ({
        id: w.id,
        key: w.key,
        kind: w.kind,
        operation_id: w.operation_id || null,
        session_id: w.session_id || null,
        task_id: w.task_id || null,
        goal_revision: w.goal_revision ?? null,
        step_id: w.step_id || null,
        target_status: w.target_status || null,
        artifact_result_id: w.artifact_result_id || null,
        min_revision: w.min_revision ?? null,
        next_check_at: w.next_check_at || null,
        reason: w.reason,
        expected_outcome: w.expected_outcome || null,
      })),
      open_predictions: openPredResult.items,
      ...(openPredResult.total > openPredResult.items.length ? { open_predictions_total: openPredResult.total } : {}),
      recent_messages: recentMessages,
      ...(remainingUnreadDelta > 0 ? { remaining_unread_delta_messages: remainingUnreadDelta } : {}),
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
    const validTriggers = triggers.filter(t => supSvc.isActionFresh(roomId, {
      stopEpoch: t.stop_epoch,
      taskId: t.task_id || null,
      goalRevision: t.goal_revision ?? null,
      allowWhileStopped: t.from_hub === true,
      allowCompleted: t.kind === 'normal_completion_audit',
    }).ok);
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
      const canReuseTrack = Boolean(
        Array.isArray(track.history) && track.history.length > 0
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
      const { _host_profile_mtime_ms: _ignoredHpMtime, ...wireDelta } = deltaObj;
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
      const maxSeqInDelta = (deltaObj.recent_messages || []).reduce((m, x) => Math.max(m, Number(x.seq) || 0), track.lastReviewedSeq);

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

      // 1. Public correction into project room (verify bound/primary/audit task strictly against start snapshot AND guard against newer room messages!)
      const corr = parsed.public_correction;
      let deferredCorrectionSeq = null;
      if (execRoomFresh.ok && !hasSideEffectSent('public_correction') && corr && typeof corr === 'object' && typeof corr.text === 'string' && corr.text.trim()) {
        const boundTaskId = corr.task_id || primaryTaskId || singleAuditTaskId || null;
        const verified = boundTaskId ? verifyLiveTaskFresh(boundTaskId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
        const corrFresh = boundTaskId ? Boolean(verified) : true;
        const lastCorrMs = lastCorrectionAt ? (Date.parse(lastCorrectionAt) || 0) : 0;
        const sameProblem = corr.problem_key && corr.problem_key === curRec.ledger?.last_problem_key;
        const cooledDown = !sameProblem || hasHubTrigger || (nowMs - lastCorrMs) >= PUBLIC_CORRECTION_COOLDOWN_MS;
        if (corrFresh && cooledDown && room) {
          const liveLatestSeq = this.platform.room?.lastSavedMessage?.get?.(roomId)?.sequence ?? 0;
          const hasUnreadBacklog = (Number(deltaObj.remaining_unread_delta_messages) || 0) > 0;
          const reviewSeenSeq = hasUnreadBacklog ? maxSeqInDelta : Math.max(Number(startLatestSeq) || 0, maxSeqInDelta);
          let hasNewVisibleRoomMsgs = false;
          if (liveLatestSeq > reviewSeenSeq) {
            const userName = userDisplayName(this.platform.dataRoot);
            const arrived = this.platform.room?.history?.range?.(roomId, reviewSeenSeq, liveLatestSeq, userName) || [];
            hasNewVisibleRoomMsgs = arrived.some(m =>
              !m.excludeFromContext
              && m.senderName !== '张力监制'
              && (!m.internalOnly || Boolean(String(m.details || m.content || '').trim())),
            );
          }
          if (hasNewVisibleRoomMsgs) {
            deferredCorrectionSeq = liveLatestSeq;
          } else {
            const rawTarget = resolveBotIdInRoom(this.platform, room, corr.target_bot_id);
            const targetActive = rawTarget ? this.platform.store.get('platform-bots', rawTarget) : null;
            const fallbackSteward = this.platform.tasks?.stewardBotId?.(room, verified?.task || null) || room.lead_bot_id || null;
            const effectiveTargetBotId = (targetActive && targetActive.enabled && !targetActive.archivedAt)
              ? rawTarget
              : fallbackSteward;
            const rawText = corr.text.trim();
            const body = rawText.startsWith('[张力监制]') ? rawText : `[张力监制] ${rawText}`;
            // Routine internal nudges go strictly through the true internal channel (text:'', details:body, mentions, directed:true)
            // so the target bot/steward wakes up cleanly without spamming the user's public chat stream!
            // Only escalate to public text when explicitly marked for the user (`audience: 'user'` or `notify_user: true`).
            const isPublicForUser = corr.audience === 'user' || corr.notify_user === true;
            const sendPayload = isPublicForUser
              ? {
                  text: body,
                  ...(effectiveTargetBotId ? { mentions: [effectiveTargetBotId], directed: true } : {}),
                  ...(verified?.task ? { task_id: verified.task.id } : {}),
                }
              : {
                  text: '',
                  details: body,
                  ...(effectiveTargetBotId ? { mentions: [effectiveTargetBotId], directed: true } : {}),
                  ...(verified?.task ? { task_id: verified.task.id } : {}),
                };
            const sendRes = this.platform.room?.send?.(roomId, sendPayload, 'system', {
              senderName: '张力监制',
              supervisorCorrection: true,
              excludeFromContext: false,
              skipDelivery: false,
            });
            if (sendRes?.message?.id) {
              markSideEffectSent('public_correction');
              lastCorrectionAt = nowIso;
              lastCorrectionMsgId = sendRes.message.id;
            }
          }
        }
      }

      // 2. Hub escalation (independent non-folding decision card in Summon Hub; validate against startTaskRevMap!)
      const esc = parsed.hub_escalation;
      if (execRoomFresh.ok && !hasSideEffectSent('hub_escalation') && esc && typeof esc === 'object' && typeof esc.summary === 'string' && esc.summary.trim()) {
        const escBoundId = esc.task_id || primaryTaskId || singleAuditTaskId || null;
        const escVerified = escBoundId ? verifyLiveTaskFresh(escBoundId, { allowCompletedAudit: auditTaskIds.size > 0 }) : null;
        if (!escBoundId || escVerified) {
          supSvc.surfaceDecisionCard({
            roomId,
            title: esc.title || `${room?.name || '项目'} · 张力监制提请拍板`,
            summary: esc.summary.trim(),
            decisionKind: 'supervisor_escalation',
            taskId: escVerified?.task?.id || null,
            goalRevision: escVerified?.expectedRev ?? null,
            suggestedAction: esc.suggested_action || null,
            urgent: esc.urgent !== false,
          });
          markSideEffectSent('hub_escalation');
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

      // 6. Persist rejected technical routes ONLY for tasks verified fresh at start revision (sync both additions AND withdrawals to CURRENT.md!)
      const rawNewRejected = execRoomFresh.ok && Array.isArray(parsed.rejected_routes)
        ? parsed.rejected_routes.filter(r => r && typeof r.route === 'string' && r.route.trim())
        : [];
      const acceptedRejected = [];
      if (rawNewRejected.length) {
        const groupedByTask = new Map();
        const defaultBoundId = primaryTaskId || ((deltaObj.tasks?.length === 1) ? deltaObj.tasks[0].id : null);
        const defaultVerified = defaultBoundId ? verifyLiveTaskFresh(defaultBoundId) : null;
        for (const nr of rawNewRejected) {
          const verified = nr.task_id ? verifyLiveTaskFresh(nr.task_id) : defaultVerified;
          if (!verified) continue;
          const entryWithTask = { ...nr, resolved_task_id: verified.task.id, resolved_goal_revision: verified.expectedRev };
          acceptedRejected.push(entryWithTask);
          if (!groupedByTask.has(verified.task.id)) groupedByTask.set(verified.task.id, { task: verified.task, items: [] });
          groupedByTask.get(verified.task.id).items.push(entryWithTask);
        }
        for (const { task: liveTask, items } of groupedByTask.values()) {
          const prevRoutes = Array.isArray(liveTask.rejected_routes) ? liveTask.rejected_routes : [];
          const routeKey = r => `${String(r.route || '').trim().toLowerCase()}::${String(r.scope || '').trim().toLowerCase()}`;
          const byKey = new Map(prevRoutes.map(r => [routeKey(r), r]));
          for (const nr of items) {
            const entry = {
              route: nr.route.trim(),
              scope: String(nr.scope || '').trim() || null,
              reason: String(nr.reason || '').trim() || null,
              reconsider_if: String(nr.reconsider_if || '').trim() || null,
              recorded_by: 'tension_supervisor',
              updated_at: nowIso,
            };
            byKey.set(routeKey(entry), entry);
          }
          this.platform.store.save(taskRecords, {
            id: liveTask.id,
            rejected_routes: [...byKey.values()],
            updated_at: nowIso,
          });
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
      // (and no missed audit tasks or unread continuation remain), settle unconditionally to dormant!
      const remainingUnread = Number(deltaObj.remaining_unread_delta_messages) || 0;
      const needsUnreadContinuation = execRoomFresh.ok && remainingUnread > 0;
      const prevRecheckCount = validTriggers.reduce((m, t) => Math.max(m, Number(t?.recheck_count) || 0), 0);
      const liveTasksNow = (this.platform.tasks?.rawForRoom?.(roomId) || [])
        .filter(t => t && ['active', 'waiting'].includes(t.status));
      const liveExecuteNow = liveTasksNow.some(t => t.intent === 'execute');
      const needsCorrectionRecheck = Boolean(execRoomFresh.ok && liveExecuteNow && deferredCorrectionSeq && !needsUnreadContinuation && prevRecheckCount < 2);
      const hasMissedAudits = missedAuditTriggers.length > 0;
      // When no live execute task remains (and not manually forced on), cancel all leftover open watches and go dormant unconditionally.
      if (!liveExecuteNow && curRec.manual_override !== 'on' && !hasMissedAudits && !needsUnreadContinuation) {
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
      const goDormant = (!execRoomFresh.ok) || (curRec.manual_override !== 'on' && !liveExecuteNow && !hasMissedAudits && !needsUnreadContinuation);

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

      // Save supervisor record FIRST (preserving existing ledger untouched on stopped read-only Hub queries!), then advance cursor & ack settled triggers LAST!
      this.platform.store.save(supervisorRecords, {
        id: roomId,
        status: goDormant ? 'dormant' : (execRoomFresh.ok ? curRec.status : 'dormant'),
        runnable: true,
        blocked_reason: null,
        last_success_at: nowIso,
        last_review_at: nowIso,
        ...(lastCorrectionAt ? { last_correction_at: lastCorrectionAt } : {}),
        ...(lastCorrectionMsgId ? { last_correction_msg_id: lastCorrectionMsgId } : {}),
        next_check_at: nextCheckAt,
        next_check_reason: nextCheckAt ? String(parsed.next_check_reason || '').slice(0, 240) : null,
        ledger: {
          ...(curRec.ledger || {}),
          summary: typeof parsed.ledger_summary === 'string' && parsed.ledger_summary.trim()
            ? parsed.ledger_summary.trim()
            : (curRec.ledger?.summary || ''),
          user_redlines: nextUserRedlines,
          open_concerns: Array.isArray(parsed.open_concerns) ? parsed.open_concerns.map(v => String(v || '').trim()).filter(Boolean) : [],
          recent_resolved_concerns: recentResolvedConcerns,
          pending_archive_resolved_concerns: pendingArchive,
          ...(resolvedArchivePath ? { resolved_concerns_archive_path: resolvedArchivePath, resolved_concerns_total: resolvedTotal } : {}),
          rejected_routes: mergedLedgerRejected,
          reviewed_goal_revisions: reviewedGoalRevs,
          last_reviewed_seq: nextReviewedSeq,
          ...(deltaObj._host_profile_mtime_ms ? { last_host_profile_mtime_ms: deltaObj._host_profile_mtime_ms } : {}),
          last_verdict: String(parsed.verdict || 'ok'),
          ...(execRoomFresh.ok && corr?.problem_key && !deferredCorrectionSeq ? { last_problem_key: String(corr.problem_key).slice(0, 80) } : {}),
          updated_at: nowIso,
        },
        updated_at: nowIso,
      });

      track.lastReviewedSeq = nextReviewedSeq;
      commitSupervisorTrack();

      if (idsToAck.length) supSvc.ackTriggers(roomId, idsToAck);
      if (hasMissedAudits) {
        // Release un-audited completion triggers back to pending so the missed tasks are audited on the next pass.
        supSvc.releaseTriggersOnFailure(roomId, missedAuditTriggers.map(t => t.id), { backoffMs: 5_000 });
      }

      // #12: If >20 new messages arrived since last review, automatically enqueue continuation trigger(s) so remaining unread messages and ALL pending audit tasks are never stranded!
      const preserveGoDormant = validTriggers.some(t => t?.go_dormant_after === true) && !liveExecuteNow && curRec.manual_override !== 'on';
      if (needsUnreadContinuation) {
        if (auditTaskIds.size > 0) {
          for (const aid of auditTaskIds) {
            supSvc.enqueueTrigger(roomId, {
              kind: 'normal_completion_audit',
              anchor: `unread_cont:${roomId}:${aid}:${track.lastReviewedSeq}`,
              task_id: aid,
              goal_revision: startTaskRevMap.get(aid) || 1,
              ...(preserveGoDormant ? { go_dormant_after: true } : {}),
              summary: `本群仍有 ${remainingUnread} 条新增未读消息（位于 #${track.lastReviewedSeq} 之后），请继续顺序核查目标 ${aid.slice(0, 8)} 的收尾。`,
            }, { activate: true, debounceMs: 5_000 });
          }
        } else {
          supSvc.enqueueTrigger(roomId, {
            kind: 'unread_messages_continuation',
            anchor: `unread_cont:${roomId}:${track.lastReviewedSeq}`,
            ...(preserveGoDormant ? { go_dormant_after: true } : {}),
            summary: `本群仍有 ${remainingUnread} 条新增未读消息（位于 #${track.lastReviewedSeq} 之后），请继续顺序核查。`,
          }, { activate: true, debounceMs: 5_000 });
        }
      } else if (needsCorrectionRecheck) {
        const recheckTaskId = corr?.task_id
          ? (verifyLiveTaskFresh(corr.task_id, { allowCompletedAudit: auditTaskIds.size > 0 })?.task?.id || singleAuditTaskId || null)
          : (primaryTaskId || singleAuditTaskId || null);
        if (auditTaskIds.size > 0) {
          for (const aid of auditTaskIds) {
            supSvc.enqueueTrigger(roomId, {
              kind: 'normal_completion_audit',
              anchor: `corr_recheck:${roomId}:${aid}:${deferredCorrectionSeq}`,
              recheck_count: prevRecheckCount + 1,
              task_id: aid,
              goal_revision: startTaskRevMap.get(aid) || 1,
              ...(preserveGoDormant ? { go_dormant_after: true } : {}),
              summary: `上一轮拟发的公开纠偏因审视期间群内新增公开消息（截至 #${deferredCorrectionSeq}）而自动暂缓，请结合新增消息重新核实目标 ${aid.slice(0, 8)} 的收尾。`,
            }, { activate: true, debounceMs: 5_000 });
          }
        } else {
          supSvc.enqueueTrigger(roomId, {
            kind: 'correction_recheck',
            anchor: `corr_recheck:${roomId}:${deferredCorrectionSeq}`,
            recheck_count: prevRecheckCount + 1,
            ...(recheckTaskId ? { task_id: recheckTaskId, goal_revision: startTaskRevMap.get(recheckTaskId) || 1 } : {}),
            ...(preserveGoDormant ? { go_dormant_after: true } : {}),
            summary: `上一轮拟发的公开纠偏因审视期间群内新增公开消息（截至 #${deferredCorrectionSeq}）而自动暂缓，请结合新增消息重新核实问题是否已解决或仍需纠偏。`,
          }, { activate: true, debounceMs: 5_000 });
        }
      }
    } catch (commitErr) {
      supSvc.releaseTriggersOnFailure(roomId, validIds);
      throw commitErr;
    }
  }
}
