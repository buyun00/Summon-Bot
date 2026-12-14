import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import {
  mutateHostExperience,
  mutateHostProfile,
  mutateRoomMemory,
  readHostExperience,
  readHostProfile,
  readRoomMemory,
  resolveRoomMemoryKey,
} from '../../../capabilities/memory/store.mjs';
import { validateKnowledgeRelPath } from '../../../capabilities/knowledge/service.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { auxiliaryOutputBudget, bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import {
  LIVING_MEMORY_PATCH_SPEC,
  LIVING_ROOM_MEMORY_RULES,
  MAX_LIVING_MEMORY_CHARS,
  applyLivingMemoryResponse,
  formatLivingMemoryForPrompt,
} from '../context/living-memory.mjs';
import { contextTokens, formatRoomMessage, roomChatMessage, textMessage } from '../context/projection.mjs';

const SCAN_INTERVAL_MS = 60_000;
const INITIAL_SCAN_DELAY_MS = 15_000;
const IDLE_THRESHOLD_MS = 30 * 60_000;
const IDLE_MIN_MESSAGES = 20;
const IDLE_MIN_TOKENS = 12_000;
const BUSY_SOFT_WATERMARK_TOKENS = 45_000;
const KEEP_LIVE_TAIL_MESSAGES = 15;
const DREAM_TIMEOUT_MS = 90_000;
const MAX_DREAM_CHUNK_TOKENS = 120_000;
const MAX_SINGLE_DETAILS_CHARS = 12_000;
const MAX_PROJECT_MEMORY_OPS = 4;
const MAX_HOST_PROFILE_APPENDS = 2;
const MAX_HOST_EXPERIENCE_OPS = 3;
const MAX_KNOWLEDGE_UPDATES = 2;
const RETRY_BACKOFF_MS = 5 * 60_000;
const DIRECT_ROOM_MIN_MESSAGES = 12;
const ROUND_LOG_FILENAME_RE = /(?:^|[/_-])(?:第?\d+轮|r\d{1,3}[a-z]?|cutover|切版|复盘轮次|流水账)/i;

const LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);

const SECRET_PATTERNS = [
  /\b(?:Bearer|Basic)\s+[^\s,"'\\}]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:sk-|xai-|ghp_|gho_|AIza|AKIA|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/i,
  /(?:["']?(?:access_token|refresh_token|api_key|apiKey|password|passwd|secret|cookie|private_key|authorization)["']?\s*[:=]\s*["']?)(?!\[redacted\]|null|none|false|true|\*+)[^\s,"'\\}]{6,}/i,
];

const TRANSIENT_HOST_PROFILE_PATTERNS = [
  /\b(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}\b/i,
  /\b(?:remote-debugging-port|cdp)\b/i,
  /(?:调试端口|临时端口|临时授权|一次性授权|单次授权|本次允许|此次允许|本轮|当前阶段|仅限本群|仅限此群|当前群|本群结论|阶段结论)/,
];

const DREAM_SYSTEM_PROMPT = [
  '你是 Summon Bot 的后台异步记忆整理器（RoomDreamer）。你只负责把新增群对话提纯为精炼的增量记忆变更，严格按「项目/群活规矩」「全局活经验」「个人画像」「长青知识」四层各归其位（新覆旧、按 [topic] 槽位覆盖、绝不造流水账）。',
  '',
  '## 任务一：`memory_ops`（四区群短期活体记忆增量编辑，总字数硬控 ≤2800 字、单条 ≤240 字）',
  LIVING_ROOM_MEMORY_RULES,
  LIVING_MEMORY_PATCH_SPEC,
  '- 凡 `active_anchors`（当前未结案任务或在途活跃工作会话）列出的事项，必须保留或写入 `open_loops` 区，绝不能提前删除；若 `active_anchors` 为空且对话已给出明确终局（如问题已解决/已发布），请及时清理旧的失败断点与过时 `open_loops`。',
  '- 若本段全为寒暄/无长期价值对话且 `previous_room_memory` 为空，直接输出 `memory_ops: []`（严禁编造“无新增事项”占位条）。',
  '',
  '## 任务二：`project_memory_ops`（当前群「项目活规矩板」，同群与工作引擎共读，默认 `[]`，单次最多 4 条）',
  '- 吸收本项目的稳定现状与避坑，每条必须带稳定小写 `topic` 槽位（同 `topic` 原地覆写，绝不堆叠；无需填任何房间 ID；单条 ≤300 字）：',
  '  1. `项目基线与现状`：当前线上/测试部署基线、生效版本/回滚点、关键仓库与架构锚点；',
  '  2. `生效口径与红线`：本项目用户拍板的视觉/交互/发布/自检硬口径；',
  '  3. `实操避坑与探针口径`：本项目的真实节点名、固定探针账号、高频踩坑与排障要点。',
  '- 若旧版本/旧口径已过时，复用相同 `topic` 原地覆盖或传 `remove: true` 删除；完整长手册落文档后只在此留 1 句断言 + 路径指针。',
  '',
  '## 任务三：`host_profile_append`（跨群永久个人画像与底线，默认 `[]`，单次最多 2 条）',
  '- 仅当出现**用户明确拍板、可跨群长期复用的身份背景/沟通偏好/通用工程红线**且 `current_host_profile` 尚未记录（或需替换旧表述）时输出，每条带 `topic` 槽位、`section`（`身份与沟通偏好` | `通用工程与交互红线`）与 `text`（≤220 字）；',
  '- **严格排除**：单项目规矩（写任务二 `project_memory_ops`）、工具/套餐取向与 CLI 踩坑（写任务四 `host_experience_ops`）、临时端口、一次性授权、任何密钥/密码/Token。',
  '',
  '## 任务四：`host_experience_ops`（跨项目本机活经验 `host-experience.md`，默认 `[]`，单次最多 3 条）',
  '- **仅收跨项目通用经验**（单项目规矩/节点名/切版演练一律放任务二 `project_memory_ops`，绝不写进本区！），每条必须带 `topic` 槽位与 `text`（≤300 字）：',
  '  1. `用户取向与资源原则`：跨项目的账号用途、额度省用原则、工作引擎/模型选择取向；',
  '  2. `工具实操与避坑经验`：跨项目复现的宿主机环境/CLI 踩坑或新探通的本机工具调用套路。',
  '- 同主题必须复用既有 `topic`（或 `replaces`）原地覆盖，绝不叠多条冲突规则；过时规则传 `remove: true`。',
  '',
  '## 任务五：`knowledge_updates`（跨项目长青知识或大型项目专题文档原地合并，默认 `[]`，单次最多 2 篇）',
  '- 仅当出现**跨项目长青通用模式**（根目录 `<topic>.md`）或**结构完整的大型项目架构/运维手册**（`projects/<slug>/<topic>.md`）且已有明确实测变更时原地合并；',
  '- **严禁按轮次/版本号/日期新建碎片流水文件**（如 `第31轮.md`、`r29c切版.md`、`xxx-cutover.md`），单轮过程产物应留群消息或用 `project_memory_ops` 更新当前状态槽位；',
  '- 严禁写入私钥正文/Token/密码（统一引用 `{{vault:<id>.<key>}}`）。',
  '',
  '## 任务六：`close_prompts` 与 `close_ideas`（未闭环提问与建议翻篇复核，默认 `[]`）',
  '- 仅当输入包含 `open_prompts` 或 `open_ideas` 时核查：',
  '  1. 对 `open_prompts`：若本段对话已用文字回答、改变方向、彻底翻篇或任务已结案，输出 `{"message_id":"...","reason":"15字内原因"}` 关闭；**若确实仍在等用户长期提供密钥/素材/拍板且未被取消，必须保留，绝不因放得久而误关**；',
  '  2. 对 `open_ideas`：若该建议提议的约定、调整或问题在本群后续对话中已经落地或前提已过时失效，输出 `{"idea_id":"...","reason":"15字内原因"}` 退场；仍具价值待用户拍板则保留。',
  '',
  '## 任务七：`cognition_claims` 与 `open_questions`（可选结构化认知沉淀，默认 `[]`，不增加额外模型调用）',
  '- 若本段对话出现明确的用户指令、反例、可复验偏好（须有明确正/反用户反馈，静默与系统默认选择不计）或尚未解决的跨轮根因问题，顺带输出精简结构化条目，便于后续按作用域精准召回与空闲反思。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"memory_ops":[{"op":"add","section":"open_loops","text":"..."},{"op":"update","id":"L1","text":"..."},{"op":"remove","id":"L2"}],"project_memory_ops":[{"topic":"pvp-server-prod","section":"项目基线与现状|生效口径与红线|实操避坑与探针口径","text":"<=300字","replaces":"可选旧表述关键字","remove":false}],"host_profile_append":[{"topic":"style-slug","section":"身份与沟通偏好|通用工程与交互红线","text":"<=220字","replaces":"可选旧表述关键字"}],"host_experience_ops":[{"topic":"tool-slug","section":"用户取向与资源原则|工具实操与避坑经验","text":"<=300字","replaces":"可选旧表述关键字","remove":false}],"knowledge_updates":[{"path":"topic-name.md","mode":"merge","section":"可选小节标题(用于原地替换)","summary":"变更简述","content":"精简 Markdown 要点"}],"close_prompts":[{"message_id":"...","reason":"15字内原因"}],"close_ideas":[{"idea_id":"...","reason":"15字内原因"}],"cognition_claims":[{"claim_type":"instruction|fact|preference|counterexample","scope":"room|global","subject":"","proposition":"","polarity":"positive|negative","source_message_id":"","capability_tags":[]}],"open_questions":[{"decision_impact":"","unresolved_reason":"","source_message_id":"","capability_tags":[],"explicit_correction":false}]}',
].join('\n');

function formatDateTag(ts = Date.now()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

export class RoomDreamer {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.inFlightRooms = new Set();
    this.controllers = new Map();
    this.backoffUntil = new Map();
    this.quietRooms = new Map();
    this.initialTimer = null;
    this.interval = null;
    this.closed = false;
  }

  start() {
    if (this.closed || this.interval) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      this.scan();
    }, INITIAL_SCAN_DELAY_MS);
    this.initialTimer.unref?.();
    this.interval = setInterval(() => this.scan(), SCAN_INTERVAL_MS);
    this.interval.unref?.();
  }

  hasSecret(value) {
    if (typeof value !== 'string' || !value) return false;
    if (SECRET_PATTERNS.some(re => re.test(value))) return true;
    try {
      const redacted = this.runtime.clean(value);
      if (typeof redacted === 'string' && redacted !== value) return true;
    } catch {}
    return false;
  }

  resolveModel() {
    const observer = this.platform.models?.resolveTaskObserver?.();
    if (observer?.connection_id && observer?.id) return observer;
    try {
      const catalog = this.platform.models?.catalog?.();
      const fastSlot = catalog?.roleRouting?.fast_read;
      if (fastSlot?.connection_id && fastSlot?.id) return fastSlot;
    } catch {}
    return null;
  }

  collectActiveAnchors(roomId) {
    const activeTasks = (this.platform.tasks?.listForRoom?.(roomId) || [])
      .filter(task => !['completed', 'cancelled'].includes(task.status))
      .map(task => ({
        id: task.id,
        title: task.title,
        status: task.status,
        intent: task.intent || 'inquiry',
        ...(task.done_criteria ? { done_criteria: task.done_criteria } : {}),
        ...(task.gate ? { gate: { total: task.gate.total ?? null, current: task.gate.current ?? 0, locked: Boolean(task.gate.locked), ...(task.gate.reason ? { reason: task.gate.reason } : {}) } } : {}),
        owner_bot_id: task.owner_bot_id || null,
        ...(task.live_summary ? { live_summary: task.live_summary } : {}),
      }));

    const activeSessions = [];
    for (const session of this.platform.executions.liveSessions()) {
      if (session.authority_revoked || session.control?.state !== 'active') continue;
      if (!LIVE_SESSION_STATUSES.has(session.status)) continue;
      const inRoom = session.origin_room?.id === roomId
        || (session.source_space?.kind === 'room' && session.source_space.id === roomId)
        || (session.space?.kind === 'room' && session.space.id === roomId);
      if (!inRoom) continue;
      activeSessions.push({
        session_id: session.id,
        engine: session.engine,
        status: session.status,
        ...(session.task_id ? { task_id: session.task_id } : {}),
        ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      });
    }
    return { active_tasks: activeTasks, active_sessions: activeSessions };
  }

  scan() {
    if (this.closed || this.runtime.draining || this.platform.draining) return;
    if (!this.resolveModel()) return;

    const nowMs = Date.now();
    const userName = userDisplayName(this.platform.dataRoot);
    const rooms = this.platform.store.list('rooms');
    for (const room of rooms) {
      if (!room?.id || room.archivedAt) continue;
      if (this.inFlightRooms.has(room.id)) continue;
      if (nowMs < (this.backoffUntil.get(room.id) || 0)) continue;

      const latest = this.platform.room.lastSavedMessage.get(room.id);
      if (!latest) continue;
      const summary = this.platform.store.get('room-public-history', room.id) || null;
      const stamp = [latest.sequence, summary?.sequence ?? 0, this.platform.room.lastMessageChange.get(room.id)?.updated_at, userName].join('/');
      const quiet = this.quietRooms.get(room.id);
      if (quiet?.stamp === stamp && nowMs < quiet.until) continue;
      const snapshot = this.platform.room.publicHistoryForPlatform(room.id, latest, summary);
      if (!snapshot || !snapshot.messages.length) {
        this.quietRooms.set(room.id, { stamp, until: Infinity });
        continue;
      }

      // Skip trivial short direct rooms until they have real conversational substance.
      if (room.mode === 'direct' && !snapshot.summary?.summary && snapshot.messages.length < DIRECT_ROOM_MIN_MESSAGES) {
        this.quietRooms.set(room.id, { stamp, until: Infinity });
        continue;
      }

      const lastMsgMs = Date.parse(snapshot.messages.at(-1)?.createdAt || 0) || 0;
      const idleMs = lastMsgMs > 0 ? Math.max(0, nowMs - lastMsgMs) : 0;
      const anchors = this.collectActiveAnchors(room.id);
      const roomIsSettledIdle = idleMs >= IDLE_THRESHOLD_MS
        && anchors.active_tasks.length === 0
        && anchors.active_sessions.length === 0;

      // When settled idle with no active tasks/sessions, digest the final tail too so stale failure loops close cleanly.
      if (snapshot.messages.length <= KEEP_LIVE_TAIL_MESSAGES) {
        const minForFresh = room.mode === 'direct' ? DIRECT_ROOM_MIN_MESSAGES : 6;
        const worthFinalizingTail = Boolean(snapshot.summary?.summary) || snapshot.messages.length >= minForFresh;
        if (!worthFinalizingTail) {
          this.quietRooms.set(room.id, { stamp, until: Infinity });
          continue;
        }
        if (!roomIsSettledIdle) {
          this.quietRooms.set(room.id, { stamp, until: lastMsgMs ? lastMsgMs + IDLE_THRESHOLD_MS : Infinity });
          continue;
        }
        this.quietRooms.delete(room.id);
        void this.dreamRoom(room.id, snapshot, snapshot.messages, userName, 'idle_finalize');
        continue;
      }

      const candidates = roomIsSettledIdle
        ? snapshot.messages
        : snapshot.messages.slice(0, snapshot.messages.length - KEEP_LIVE_TAIL_MESSAGES);

      const prefixTokenCost = contextTokens(
        candidates.map(msg => roomChatMessage(this.platform.room.messageEventFor(msg), userName)),
      );
      const idleTriggered = idleMs >= IDLE_THRESHOLD_MS && (
        roomIsSettledIdle || candidates.length >= IDLE_MIN_MESSAGES || prefixTokenCost >= IDLE_MIN_TOKENS
      );
      const busyTriggered = prefixTokenCost >= BUSY_SOFT_WATERMARK_TOKENS;
      if (!idleTriggered && !busyTriggered) {
        const eligibleWhenIdle = lastMsgMs && (
          snapshot.messages.length >= 4
          || candidates.length >= IDLE_MIN_MESSAGES
          || prefixTokenCost >= IDLE_MIN_TOKENS
          || Boolean(snapshot.summary?.summary)
        );
        this.quietRooms.set(room.id, { stamp, until: eligibleWhenIdle ? lastMsgMs + IDLE_THRESHOLD_MS : Infinity });
        continue;
      }

      this.quietRooms.delete(room.id);
      void this.dreamRoom(room.id, snapshot, candidates, userName, busyTriggered ? 'busy_watermark' : (roomIsSettledIdle ? 'idle_finalize' : 'idle'));
    }
  }

  async dreamRoom(roomId, snapshot, candidates, userName, triggerReason) {
    if (this.closed || this.runtime.draining || this.platform.draining) return;
    if (this.inFlightRooms.has(roomId)) return;

    const resolved = this.resolveModel();
    if (!resolved) return;

    let modelSelection, model;
    try {
      modelSelection = bindModel(this.runtime.model, resolved, 'task_observer');
      model = boundModel(this.runtime.model, modelSelection);
    } catch {
      return;
    }

    this.inFlightRooms.add(roomId);
    const controller = new AbortController();
    this.controllers.set(roomId, controller);

    try {
      const maxChunkTokens = Math.min(
        MAX_DREAM_CHUNK_TOKENS,
        Math.max(4_000, Math.floor((model.contextWindow || 64_000) * 0.5)),
      );
      const formattedChunk = [];
      let usedTokens = 0;
      let chunkCount = 0;
      for (const msg of candidates) {
        const rawEvent = this.platform.room.messageEventFor(msg);
        const boundedEvent = typeof rawEvent.details === 'string' && rawEvent.details.length > MAX_SINGLE_DETAILS_CHARS
          ? { ...rawEvent, details: `${rawEvent.details.slice(0, MAX_SINGLE_DETAILS_CHARS)}…[truncated]` }
          : rawEvent;
        const formatted = formatRoomMessage(boundedEvent, userName, { includeDetails: true });
        const cost = contextTokens([textMessage(formatted)]);
        if (chunkCount > 0 && usedTokens + cost > maxChunkTokens) break;
        formattedChunk.push(chunkCount === 0 && cost > maxChunkTokens
          ? formatted.slice(0, maxChunkTokens * 2)
          : formatted);
        usedTokens += cost;
        chunkCount++;
      }
      if (!chunkCount) return;

      const throughMessage = candidates[chunkCount - 1];
      const roomMemorySnap = readRoomMemory(this.platform.dataRoot, roomId);
      const projectMemory = roomMemorySnap.content.trim();
      const roomShortId = resolveRoomMemoryKey(this.platform.dataRoot, roomId);
      const hostProfileSnap = readHostProfile(this.platform.dataRoot);
      const hostProfile = hostProfileSnap.content.trim();
      const hostExpSnap = readHostExperience(this.platform.dataRoot);
      const hostExperience = hostExpSnap.content.trim();
      const boundWs = snapshot.room?.workspace?.id
        ? this.platform.workspaceRecords?.().find(w => w.id === snapshot.room.workspace.id)
        : null;
      const knowledgeSplit = this.platform.knowledge?.listForContext?.({
        roomName: snapshot.room?.name || '',
        workspaceName: boundWs?.name || '',
        workspacePath: boundWs?.path || '',
        projectMemoryContent: projectMemory,
        maxEvergreen: 20,
        maxProject: 10,
      });
      const knowledgeIndex = knowledgeSplit
        ? [...knowledgeSplit.evergreen, ...knowledgeSplit.projectDocs]
        : (this.platform.knowledge?.list?.() || []).slice(0, 20).map(({ path, title }) => ({ path, title }));
      const activeAnchors = this.collectActiveAnchors(roomId);
      const openPrompts = (this.platform.room?.listOpenPrompts?.(roomId, userName) || []).map(item => ({
        message_id: item.message_id,
        sender: item.sender_name,
        kind: item.kind,
        title: item.title,
        summary: item.preview,
        ...(item.task_id ? { task_id: String(item.task_id).slice(0, 8) } : {}),
      }));
      const openIdeas = (this.platform.field?.listIdeas?.({ room_id: roomId }) || [])
        .filter(item => item.status === 'open')
        .slice(0, 8)
        .map(item => ({
          idea_id: item.id,
          title: item.title,
          summary: String(item.summary || '').slice(0, 220),
          ...(item.suggested_action ? { suggested_action: String(item.suggested_action).slice(0, 160) } : {}),
        }));

      const payload = {
        room: { short_id: roomShortId, name: snapshot.room?.name || roomShortId },
        trigger: triggerReason,
        previous_room_memory: formatLivingMemoryForPrompt(snapshot.summary?.summary),
        current_project_memory: projectMemory || null,
        active_anchors: activeAnchors,
        ...(openPrompts.length ? { open_prompts: openPrompts } : {}),
        ...(openIdeas.length ? { open_ideas: openIdeas } : {}),
        current_host_profile: hostProfile || null,
        current_host_experience: hostExperience || null,
        current_knowledge_index: knowledgeIndex,
        new_messages: formattedChunk,
      };

      const messages = [
        { role: 'system', timestamp: Date.now(), content: DREAM_SYSTEM_PROMPT },
        textMessage(payload),
      ];

      const stream = this.runtime.engine.provider.stream(model, { messages }, {
        signal: controller.signal,
        maxTokens: auxiliaryOutputBudget(model, { targetOutputTokens: 4096, reasoningHeadroom: 12288, cap: 24576 }),
        timeoutMs: DREAM_TIMEOUT_MS,
        reasoning: lowestThinkingLevel(model),
        usageContext: {
          purpose: 'room_dream',
          botId: 'platform-dreamer',
          roomId,
          sessionId: `room-dream:${roomId}`,
          runId: randomUUID(),
          chargeAccount: 'host',
          submittedBy: { kind: 'platform', id: 'platform' },
        },
      });
      const answer = await stream.result();
      if (this.closed || controller.signal.aborted) return;
      if (answer?.stopReason !== 'stop') {
        this.backoffUntil.set(roomId, Date.now() + RETRY_BACKOFF_MS);
        return;
      }

      const raw = (answer.content || [])
        .filter(part => part?.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n');
      const applied = applyLivingMemoryResponse(raw, snapshot.summary?.summary, {
        maxChars: MAX_LIVING_MEMORY_CHARS,
        opsField: 'memory_ops',
        fallbackTextField: 'room_memory',
        sanitize: value => this.runtime.clean(value),
      });
      if (!applied) {
        this.backoffUntil.set(roomId, Date.now() + RETRY_BACKOFF_MS);
        return;
      }
      const cleanMemory = applied.empty ? '' : (applied.text || '');
      const parsed = applied.parsed || null;

      const latestStored = this.platform.store.get('room-public-history', roomId);
      if ((latestStored?.through ?? null) !== (snapshot.summary?.through ?? null)) return;

      const updatedProjectMemory = this.applyProjectMemoryOps(roomId, parsed?.project_memory_ops, roomMemorySnap);
      const updatedHostProfile = this.applyHostProfileAppends(parsed?.host_profile_append, hostProfileSnap);
      const updatedHostExperience = this.applyHostExperienceOps(parsed?.host_experience_ops, hostExpSnap);
      const updatedKnowledgePaths = this.applyKnowledgeUpdates(parsed?.knowledge_updates);
      const openPromptIdSet = new Set(openPrompts.map(item => item.message_id));
      const openIdeaIdSet = new Set(openIdeas.map(item => item.idea_id));
      if (Array.isArray(parsed?.close_prompts) && openPromptIdSet.size) {
        const validClosures = parsed.close_prompts
          .map(item => {
            const msgId = typeof item === 'string'
              ? item.trim()
              : (typeof item?.message_id === 'string' ? item.message_id.trim() : typeof item?.id === 'string' ? item.id.trim() : '');
            if (!msgId || !openPromptIdSet.has(msgId)) return null;
            const reason = typeof item === 'object' && typeof item?.reason === 'string'
              ? item.reason.replace(/\s+/g, ' ').trim().slice(0, 60)
              : '已随对话翻篇';
            return { message_id: msgId, reason: reason || '已随对话翻篇' };
          })
          .filter(Boolean);
        if (validClosures.length) {
          try {
            this.platform.room?.closePrompts?.(roomId, validClosures, { by: 'platform', defaultReason: '已随对话翻篇' });
          } catch {}
        }
      }
      if (Array.isArray(parsed?.close_ideas) && openIdeaIdSet.size) {
        for (const item of parsed.close_ideas) {
          const ideaId = typeof item === 'string'
            ? item.trim()
            : (typeof item?.idea_id === 'string' ? item.idea_id.trim() : typeof item?.id === 'string' ? item.id.trim() : '');
          if (!ideaId || !openIdeaIdSet.has(ideaId)) continue;
          try {
            this.platform.field?.actOnIdea?.(ideaId, 'dismiss');
          } catch {}
        }
      }
      if (this.platform.cognitionStore) {
        // Build batch lookup map supporting full UUID, 8-char short ID, #shortId, sequence, and #sequence!
        const candidateByRef = new Map();
        for (const m of candidates) {
          if (!m?.id) continue;
          const full = String(m.id);
          const short8 = full.slice(0, 8).toLowerCase();
          candidateByRef.set(full, m);
          candidateByRef.set(full.toLowerCase(), m);
          candidateByRef.set(`#${full.toLowerCase()}`, m);
          if (!candidateByRef.has(short8)) candidateByRef.set(short8, m);
          if (!candidateByRef.has(`#${short8}`)) candidateByRef.set(`#${short8}`, m);
          if (m.sequence != null) {
            const seqStr = String(m.sequence);
            candidateByRef.set(seqStr, m);
            candidateByRef.set(`#${seqStr}`, m);
          }
        }
        const resolveBatchMessage = rawRef => {
          const clean = typeof rawRef === 'string' || typeof rawRef === 'number'
            ? String(rawRef).trim().replace(/^\[|\]$/g, '').trim()
            : '';
          if (!clean) return null;
          const hit = candidateByRef.get(clean)
            || candidateByRef.get(clean.toLowerCase())
            || candidateByRef.get(clean.replace(/^#/, '').toLowerCase());
          if (hit) return hit;
          const direct = this.platform.room?.getMessage?.(clean.replace(/^#/, ''));
          return direct && direct.roomId === roomId ? direct : null;
        };

        if (Array.isArray(parsed?.cognition_claims)) {
          for (const item of parsed.cognition_claims.slice(0, 6)) {
            if (!item?.subject || !item?.proposition) continue;
            if (this.hasSecret(item.subject) || this.hasSecret(item.proposition)) continue;
            try {
              const verifiedMsg = resolveBatchMessage(item.source_message_id);
              const isVerifiedUserMsg = Boolean(verifiedMsg && verifiedMsg.roomId === roomId && verifiedMsg.senderId === 'user');
              const evRef = [{
                source_kind: isVerifiedUserMsg ? 'user_message' : 'external_event',
                source_id: isVerifiedUserMsg ? verifiedMsg.id : `dream:${roomId}:${throughMessage.id}`,
                room_id: roomId,
                derived: !isVerifiedUserMsg,
              }];
              // Never let an unverified AI summary masquerade as a 1.0-confidence explicit user instruction!
              const rawClaimType = item.claim_type || 'fact';
              const effectiveClaimType = (rawClaimType === 'instruction' && !isVerifiedUserMsg) ? 'hypothesis' : rawClaimType;
              const isNeg = item.polarity === 'negative' || effectiveClaimType === 'counterexample';
              this.platform.cognitionStore.upsertClaim({
                claim_type: effectiveClaimType,
                subject: item.subject,
                proposition: item.proposition,
                scope: item.scope === 'global' ? { kind: 'global', id: null } : { kind: 'room', id: roomId },
                source_room_id: roomId,
                visibility: item.scope === 'global' ? 'shared_signal' : 'domain_private',
                allowed_reuse: item.scope === 'global' && isVerifiedUserMsg,
                capability_tags: Array.isArray(item.capability_tags) ? item.capability_tags : [],
                ...(isNeg ? { negative_evidence: evRef } : { positive_evidence: evRef }),
              });
            } catch {}
          }
        }
        if (Array.isArray(parsed?.open_questions)) {
          for (const q of parsed.open_questions.slice(0, 4)) {
            if (!q?.decision_impact || this.hasSecret(q.decision_impact)) continue;
            try {
              const qMsg = resolveBatchMessage(q.source_message_id);
              const hasNewIndependentEvidence = Boolean(qMsg && qMsg.roomId === roomId);
              this.platform.cognitionStore.upsertOpenQuestion({
                decision_impact: q.decision_impact,
                unresolved_reason: q.unresolved_reason || '',
                room_id: roomId,
                visibility: 'domain_private',
                capability_tags: Array.isArray(q.capability_tags) ? q.capability_tags : [],
                explicit_correction: Boolean(q.explicit_correction && hasNewIndependentEvidence && qMsg.senderId === 'user'),
                bump_evidence: hasNewIndependentEvidence,
              });
            } catch {}
          }
        }
      }

      const saved = this.platform.room.savePublicSummary(
        roomId,
        'platform',
        snapshot.summary,
        throughMessage.id,
        cleanMemory,
        {
          lastDreamAt: new Date().toISOString(),
          dreamCount: (snapshot.summary?.dreamCount || 0) + 1,
          updatedKnowledgePaths,
          updatedHostProfile,
        },
      );

      this.backoffUntil.delete(roomId);
      try {
        this.platform.nerves?.noteMemoryConsolidated?.(roomId, {
          through: saved?.through || throughMessage.id,
          updatedProjectMemory,
          updatedHostProfile,
          updatedHostExperience,
          updatedKnowledgePaths,
        });
      } catch {}
      this.runtime.emit('room_dream.completed', {
        room_id: roomId,
        trigger: triggerReason,
        digested_messages: chunkCount,
        through: saved?.through || throughMessage.id,
        updated_project_memory: updatedProjectMemory,
        updated_host_profile: updatedHostProfile,
        updated_host_experience: updatedHostExperience,
        updated_knowledge_paths: updatedKnowledgePaths,
      });
    } catch {
      this.backoffUntil.set(roomId, Date.now() + RETRY_BACKOFF_MS);
    } finally {
      this.inFlightRooms.delete(roomId);
      if (this.controllers.get(roomId) === controller) this.controllers.delete(roomId);
    }
  }

  /**
   * Apply [topic]-slotted ops with optimistic mtime check (preserving mtime=0 for brand-new files).
   * On concurrent conflict, re-read once and merge ONLY ops whose topic was NOT touched concurrently,
   * so parallel room dreams never drop unrelated topics while newer manual edits stay protected.
   */
  applySlottedOpsWithMergeRetry(readFn, mutateFn, ops, beforeSnap) {
    const expectedMtimeMs = beforeSnap ? (beforeSnap.mtime_ms ?? 0) : null;
    const first = mutateFn(ops, { expectedMtimeMs, strict: false });
    if (!first?.conflict) return first;
    const freshSnap = readFn();
    const beforeByTopic = new Map(
      (beforeSnap?.entries || []).filter(e => e.topic).map(e => [e.topic, `${e.section}|${e.text}`]),
    );
    const freshByTopic = new Map(
      (freshSnap?.entries || []).filter(e => e.topic).map(e => [e.topic, `${e.section}|${e.text}`]),
    );
    const safeOps = ops.filter(op => {
      const slug = String(op.topic || '').trim().toLowerCase().replace(/^\[+|\]+$/g, '');
      if (!slug) return false;
      // If file was newly created concurrently and already contains this topic, or this topic changed concurrently, defer to newer write.
      if (beforeByTopic.get(slug) !== freshByTopic.get(slug)) return false;
      // For brand-new file created concurrently with freeform human text, avoid clobbering unslotted edits via replaces
      if (op.replaces && !beforeSnap?.content && freshSnap?.content) return false;
      return true;
    });
    if (!safeOps.length) return { skipped: true, conflict: true };
    return mutateFn(safeOps, { expectedMtimeMs: freshSnap?.mtime_ms ?? 0, strict: false });
  }

  applyProjectMemoryOps(roomId, items, beforeSnap = null) {
    if (!Array.isArray(items) || !items.length) return false;
    const ops = [];
    for (const item of items) {
      if (ops.length >= MAX_PROJECT_MEMORY_OPS) break;
      if (!item || typeof item !== 'object') continue;
      const remove = item.remove === true || item.op === 'remove';
      const topic = typeof item.topic === 'string' ? item.topic.trim() : '';
      const section = typeof item.section === 'string' ? item.section.trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.trim() : '';
      const rawText = typeof (item.text ?? item.rule ?? item.content) === 'string'
        ? String(item.text ?? item.rule ?? item.content).replace(/\s+/g, ' ').trim()
        : '';
      if (!topic && !(remove && replaces)) continue;
      if (!remove && !rawText) continue;
      if (this.hasSecret(topic) || this.hasSecret(section) || this.hasSecret(replaces) || this.hasSecret(rawText)) continue;
      ops.push({
        ...(topic ? { topic } : {}),
        ...(section ? { section } : {}),
        ...(rawText ? { text: rawText } : {}),
        ...(replaces ? { replaces } : {}),
        ...(remove ? { remove: true } : {}),
      });
    }
    if (!ops.length) return false;
    try {
      const res = this.applySlottedOpsWithMergeRetry(
        () => readRoomMemory(this.platform.dataRoot, roomId),
        (batch, opts) => mutateRoomMemory(this.platform.dataRoot, roomId, batch, opts),
        ops,
        beforeSnap,
      );
      if (res?.skipped || !res?.changed) return false;
      try { this.platform.emit?.('room_memory', { roomId }); } catch {}
      return true;
    } catch {
      return false;
    }
  }

  applyHostProfileAppends(items, beforeSnap = null) {
    if (!Array.isArray(items) || !items.length) return false;
    const ops = [];
    for (const item of items) {
      if (ops.length >= MAX_HOST_PROFILE_APPENDS) break;
      if (!item || typeof item !== 'object') continue;
      const remove = item.remove === true || item.op === 'remove';
      const rawText = typeof (item.text ?? item.rule) === 'string'
        ? String(item.text ?? item.rule).replace(/\s+/g, ' ').trim()
        : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      const topic = typeof item.topic === 'string' && item.topic.trim()
        ? item.topic.trim()
        : (section ? section.slice(0, 32) : rawText.slice(0, 24));
      if (!topic && !(remove && replaces)) continue;
      if (!remove && !rawText) continue;
      if (this.hasSecret(rawText) || this.hasSecret(section) || this.hasSecret(replaces) || this.hasSecret(topic)) continue;
      if (TRANSIENT_HOST_PROFILE_PATTERNS.some(re => re.test(rawText) || re.test(section))) continue;
      ops.push({
        ...(topic ? { topic } : {}),
        ...(section ? { section } : {}),
        ...(rawText ? { text: rawText } : {}),
        ...(replaces ? { replaces } : {}),
        ...(remove ? { remove: true } : {}),
      });
    }
    if (!ops.length) return false;
    try {
      const res = this.applySlottedOpsWithMergeRetry(
        () => readHostProfile(this.platform.dataRoot),
        (batch, opts) => mutateHostProfile(this.platform.dataRoot, batch, opts),
        ops,
        beforeSnap,
      );
      if (res?.skipped || !res?.changed) return false;
      try {
        this.platform.rebuildKnowledgeIndex?.();
        this.platform.emit?.('host_profile');
      } catch {}
      return true;
    } catch {
      return false;
    }
  }

  applyHostExperienceOps(items, beforeSnap = null) {
    if (!Array.isArray(items) || !items.length) return false;
    const ops = [];
    for (const item of items) {
      if (ops.length >= MAX_HOST_EXPERIENCE_OPS) break;
      if (!item || typeof item !== 'object') continue;
      const remove = item.remove === true || item.op === 'remove';
      const rawText = typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      const topic = typeof item.topic === 'string' && item.topic.trim()
        ? item.topic.trim()
        : (replaces ? replaces.slice(0, 32) : rawText.slice(0, 24));
      if (!topic && !(remove && replaces)) continue;
      if (!remove && !rawText) continue;
      if (this.hasSecret(rawText) || this.hasSecret(replaces) || this.hasSecret(topic)) continue;
      if (TRANSIENT_HOST_PROFILE_PATTERNS.some(re => re.test(rawText))) continue;
      ops.push({
        ...(topic ? { topic } : {}),
        ...(section ? { section } : {}),
        ...(rawText ? { text: rawText } : {}),
        ...(replaces ? { replaces } : {}),
        ...(remove ? { remove: true } : {}),
      });
    }
    if (!ops.length) return false;
    try {
      const res = this.applySlottedOpsWithMergeRetry(
        () => readHostExperience(this.platform.dataRoot),
        (batch, opts) => mutateHostExperience(this.platform.dataRoot, batch, opts),
        ops,
        beforeSnap,
      );
      if (res?.skipped || !res?.changed) return false;
      try {
        this.platform.rebuildKnowledgeIndex?.();
        this.platform.emit?.('host_experience');
      } catch {}
      return true;
    } catch {
      return false;
    }
  }

  applyKnowledgeUpdates(items) {
    const updated = [];
    if (!Array.isArray(items) || !items.length || !this.platform.knowledge) return updated;
    const dateTag = formatDateTag();

    const mergeMarkdownSection = (existing, sectionHeading, newBody, replaces = '') => {
      const cleanHeading = sectionHeading.replace(/^#+\s*/, '').trim();
      const lines = existing.split('\n');
      const headingRe = /^##\s+(.+?)\s*$/;
      let startIdx = -1;
      let endIdx = lines.length;
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(headingRe);
        if (!m) continue;
        if (startIdx >= 0) {
          endIdx = i;
          break;
        }
        if (m[1].trim().toLowerCase() === cleanHeading.toLowerCase()) {
          startIdx = i;
        }
      }
      // Strip redundant leading ## heading from newBody so we merge entries cleanly inside the matched section
      const newEntriesRaw = newBody.replace(/^##\s+[^\n]+\n*/m, '').trim();
      const newEntryLines = newEntriesRaw ? newEntriesRaw.split('\n') : [];
      if (startIdx >= 0) {
        const sectionHeader = lines[startIdx];
        const existingSectionLines = lines.slice(startIdx + 1, endIdx);
        const replaceNeedle = String(replaces || '').trim().toLowerCase();
        let mergedSection;
        if (replaceNeedle) {
          let replaced = false;
          const out = [];
          for (const line of existingSectionLines) {
            if (!replaced && line.toLowerCase().includes(replaceNeedle)) {
              out.push(...newEntryLines);
              replaced = true;
            } else {
              out.push(line);
            }
          }
          if (!replaced) out.push('', ...newEntryLines);
          mergedSection = out;
        } else {
          // Entry-level deduplicated append: preserve all unrelated lines in the same section!
          const existingSet = new Set(existingSectionLines.map(l => l.trim().toLowerCase()).filter(Boolean));
          const toAdd = newEntryLines.filter(l => {
            const t = l.trim().toLowerCase();
            return !t || !existingSet.has(t);
          });
          if (!toAdd.some(l => l.trim())) return existing + '\n';
          const trimmedExisting = [...existingSectionLines];
          while (trimmedExisting.length && !trimmedExisting.at(-1).trim()) trimmedExisting.pop();
          mergedSection = [...trimmedExisting, ...(trimmedExisting.length ? [''] : []), ...toAdd];
        }
        return [...lines.slice(0, startIdx), sectionHeader, '', ...mergedSection, '', ...lines.slice(endIdx)]
          .join('\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim() + '\n';
      }
      const bodyLines = newBody.startsWith('## ') ? newBody.split('\n') : [`## ${cleanHeading}`, '', ...newBody.split('\n')];
      return `${existing}\n\n${bodyLines.join('\n')}\n`.replace(/\n{3,}/g, '\n\n');
    };

    for (const item of items) {
      if (updated.length >= MAX_KNOWLEDGE_UPDATES) break;
      if (!item || typeof item !== 'object') continue;
      const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
      const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
      const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      const mode = item.mode === 'replace' ? 'replace' : 'merge';
      if (!rawPath || !rawContent || rawContent.length > 16_000) continue;

      let relPath;
      try {
        relPath = validateKnowledgeRelPath(rawPath);
      } catch {
        continue;
      }
      if (relPath === '_index.md' || !relPath.toLowerCase().endsWith('.md')) continue;
      if (!this.platform.knowledge.exists(relPath) && ROUND_LOG_FILENAME_RE.test(relPath)) continue;
      if (this.hasSecret(relPath) || this.hasSecret(summary) || this.hasSecret(rawContent)) continue;

      try {
        let nextDoc;
        if (this.platform.knowledge.exists(relPath)) {
          const existing = this.platform.knowledge.read(relPath).content.replace(/\r\n/g, '\n').trim();
          if (existing.includes(rawContent)) continue;
          if (mode === 'replace') {
            nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${summary || posix.basename(relPath, '.md')}\n\n${rawContent}\n`;
          } else if (section) {
            nextDoc = mergeMarkdownSection(existing, section, rawContent, replaces);
          } else {
            const firstH2 = rawContent.match(/^##\s+(.+)$/m)?.[1]?.trim();
            if (firstH2) {
              nextDoc = mergeMarkdownSection(existing, firstH2, rawContent, replaces);
            } else {
              const heading = summary ? `## ${summary}（${dateTag}）` : `## 补充记录（${dateTag}）`;
              nextDoc = mergeMarkdownSection(existing, heading, rawContent, replaces);
            }
          }
        } else {
          const title = summary || posix.basename(relPath, '.md');
          nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${title}\n\n${rawContent}\n`;
        }
        if (nextDoc.length > 500_000) continue;
        this.platform.knowledge.write(relPath, nextDoc);
        this.platform.rebuildKnowledgeIndex?.();
        updated.push(relPath);
      } catch {
        // Non-fatal: skip failed knowledge write
      }
    }
    return updated;
  }

  async close() {
    this.closed = true;
    clearTimeout(this.initialTimer);
    this.initialTimer = null;
    clearInterval(this.interval);
    this.interval = null;
    for (const controller of this.controllers.values()) {
      try { controller.abort(); } catch {}
    }
    this.controllers.clear();
  }
}
