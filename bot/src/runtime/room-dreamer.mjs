import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import {
  ROOM_GC_SOFT_CHARS,
  ROOM_GC_SOFT_ENTRIES,
  mutateHostExperience,
  mutateHostProfile,
  mutateRoomMemory,
  readHostExperience,
  readHostProfile,
  readRoomMemory,
  resolveRoomMemoryKey,
  summarizeMemoryCatalog,
} from '../../../capabilities/memory/store.mjs';
import { validateKnowledgeRelPath } from '../../../capabilities/knowledge/service.mjs';
import { detectPlaintextSecret } from '../../../capabilities/shared/redaction.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { resolveSemanticThinkingLevel } from '../agent/connections.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import {
  LIVING_MEMORY_PATCH_SPEC,
  LIVING_ROOM_MEMORY_RULES,
  MAX_LIVING_MEMORY_CHARS,
  applyLivingMemoryResponse,
  formatLivingMemoryForPrompt,
} from '../context/living-memory.mjs';
import { contextTokens, formatRoomMessage, roomChatMessage, textMessage } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';

const IDLE_THRESHOLD_MS = 20 * 60_000;
const IDLE_MIN_MESSAGES = 12;
const IDLE_MIN_TOKENS = 10_000;
const BUSY_SOFT_WATERMARK_TOKENS = 45_000;
const KEEP_LIVE_TAIL_MESSAGES = 15;
const MAX_DREAM_CHUNK_TOKENS = 120_000;
const MAX_CONSOLIDATE_MSG_TOKENS = 32_000;
const MAX_SINGLE_DETAILS_INLINE_CHARS = 24_000;
const RETRY_BACKOFF_MS = 5 * 60_000;
const DIRECT_ROOM_MIN_MESSAGES = 12;
const PLATFORM_ACTOR = Object.freeze({ kind: 'platform', id: 'platform' });
const DREAM_META_STORE = 'room-dream-meta';

const LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);

function spillDreamMessageField(dataRoot, msgId, fieldName, body) {
  if (!dataRoot || typeof body !== 'string') return body;
  try {
    const dir = join(dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const safeId = String(msgId || randomUUID().slice(0, 8)).replace(/[^A-Za-z0-9._-]/g, '_');
    const target = join(dir, `dream-${safeId}-${fieldName}-${randomUUID().slice(0, 6)}.txt`);
    writeFileSync(target, body, 'utf8');
    let lines = 1;
    for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) lines++;
    return `[${fieldName} 完整原文共 ${body.length} 字符 / ${lines} 行，已完整落盘，请使用 read 或 exec 读取全文：${target}]`;
  } catch {
    return body;
  }
}

const DIGEST_SYSTEM_PROMPT = [
  '你是 Summon Bot 的后台增量浅梦消化器（RoomDreamer · digest）。你只做三件轻量增量工作：维护短期活体记忆、关闭已翻篇的提问与建议、抽取有原话依据的结构化认知条目。长期项目活规矩板整理与跨群晋升交由专门的深梦处理，本轮不要改写它们。',
  '',
  '## 任务一：`memory_ops`（四区群短期活体记忆增量编辑，篇幅由你自行把控精炼、避免冗余堆砌）',
  LIVING_ROOM_MEMORY_RULES,
  LIVING_MEMORY_PATCH_SPEC,
  '- 凡 `active_anchors`（当前未结案任务或在途活跃工作会话）列出的事项，必须保留或写入 `open_loops` 区，绝不能提前删除；临时“待验/待接包/阶段中间状态”只放在 `open_loops`，若 `active_anchors` 为空且对话已明确终局，请及时清理旧断点与过时 `open_loops`。',
  '- 若本段全为寒暄/无长期价值对话且 `previous_room_memory` 为空，直接输出 `memory_ops: []`（严禁编造占位条）。',
  '',
  '## 任务二：`close_prompts` 与 `close_ideas`（未闭环提问与建议翻篇复核，默认 `[]`）',
  '- 仅当输入包含 `open_prompts` 或 `open_ideas` 时核查：',
  '  1. 对 `open_prompts`：若本段对话已用文字回答、改变方向、彻底翻篇或任务已结案，输出 `{"message_id":"...","reason":"15字内原因"}` 关闭；若确实仍在等用户提供密钥/素材/拍板且未被取消，必须保留，绝不因放得久而误关；',
  '  2. 对 `open_ideas`：若提议在本群后续对话中已落地或前提过时失效，输出 `{"idea_id":"...","reason":"15字内原因"}` 退场；仍具价值则保留。',
  '',
  '## 任务三：`cognition_claims`、`open_questions` 与 `needs_consolidate`',
  '- 若本段对话出现明确的用户指令、反例、可复验偏好（须有明确正/反用户反馈，静默与系统默认选择不计）或尚未解决的跨轮根因问题，输出精简结构化条目。',
  '- 若本段对话形成了值得沉淀或修订到项目活规矩板（`project_memory`）的**新稳定基线、用户拍板口径或关键排障教训**，将 `needs_consolidate` 设为 `true`（否则 `false`），由后续空闲深梦整板整理。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"memory_ops":[{"op":"add","section":"open_loops","text":"..."},{"op":"update","id":"L1","text":"..."},{"op":"remove","id":"L2"}],"close_prompts":[{"message_id":"...","reason":"15字内原因"}],"close_ideas":[{"idea_id":"...","reason":"15字内原因"}],"cognition_claims":[{"claim_type":"instruction|fact|preference|counterexample","scope":"room|global","subject":"","proposition":"","polarity":"positive|negative","source_message_id":"","capability_tags":[]}],"open_questions":[{"decision_impact":"","unresolved_reason":"","source_message_id":"","capability_tags":[],"explicit_correction":false}],"needs_consolidate":false}',
].join('\n');

const CONSOLIDATE_SYSTEM_PROMPT = [
  '你是 Summon Bot 的后台项目整板整理深梦（RoomDreamer · consolidate）。你面对的是当前群完整的「项目活规矩板（L1 热工作记忆）」、近期结案的工作案例与对话语境，请执行**无损整板整理与详略分层**，绝不丢弃任何仍有效的技术细节。',
  '',
  '## 四项核心动作',
  '1. **`project_memory_ops`（整板整理，按 `[topic]` 槽位原地编辑，单条 ≤300 字；理想常驻板 ≤3500 字 / ≤15 条，但不硬砍有效信息）**：',
  '   - **合并同义槽位**：把语义重叠或分裂的多条 `[topic]`（例如多个同主题旧槽位）合并为 1 条最新完整口径，并对冗余旧槽位显式输出 `{"topic":"旧槽位","remove":true}`；',
  '   - **淘汰已失效过程项**：删除已经完结的临时“待验/待主程通知/待接包/阶段中间状态”（临时过程项属于短期 `open_loops`，不应滞留项目活规矩板），以及已被正式版明确取代的旧样机口径；',
  '   - **L1 → L2 无损详略下沉**：对于仍然有效、但无需每轮全量注入上下文的大段技术细节（如多卷坐标清单、长关卡 ID 表、完整部署核对表、参数矩阵），先通过 `knowledge_updates`（`projects/<slug>/<topic>.md`）或 `room_doc_updates`（群工作区 `docs/<topic>.md`）完整归档，再把 L1 槽位精炼为 **1 句核心断言 + 精确文件路径指针**；',
  '   - **补齐结案新基线**：把近期结案任务刚确立且板面遗漏的稳定线上基线、用户拍板红线或实操避坑补进对应分区（`项目基线与现状` | `生效口径与红线` | `实操避坑与探针口径`）。',
  '2. **`knowledge_updates` 与 `room_doc_updates`（L2 详略归档，原地合并，严禁按轮次/日期建流水账文件名）**：',
  '   - `knowledge_updates`：仅写 `projects/<slug>/<topic>.md`（单项目长手册/完整参数归档）；',
  '   - `room_doc_updates`：当群存在 `room_workspace` 时，可将项目协作文档原地合并写入 `docs/<topic>.md`；',
  '   - 严禁写入明文密钥/Token/密码（统一引用 `{{vault:<id>.<key>}}`）。',
  '3. **`promotion_candidates`（跨群晋升候选，默认 `[]`，最多 6 条）**：',
  '   - 提炼本项目踩出、具备**跨项目复用价值**的宿主机环境/工具避坑、通用工程原则或需用户拍板的长期策略调整（附 `capability_tags` 与证据理由），交由后续全局 `promote` 深梦统一审定；单项目专有细节绝不放进此项！',
  '4. **`host_profile_append`（仅明确永久个人偏好/通用红线，默认 `[]`，最多 2 条）**：',
  '   - 仅当出现用户明确拍板、可跨群永久复用的身份/沟通偏好/通用工程红线且 `current_host_profile` 尚未记录时输出（≤220 字）；单项目规矩与工具踩坑严禁写此处。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"project_memory_ops":[{"topic":"canonical-slug","section":"项目基线与现状|生效口径与红线|实操避坑与探针口径","text":"<=300字","replaces":"可选旧表述关键字","remove":false},{"topic":"duplicate-or-expired-slug","remove":true}],"knowledge_updates":[{"path":"projects/<slug>/<topic>.md","mode":"merge","section":"可选小节标题","summary":"归档简述","content":"完整 Markdown 细节"}],"room_doc_updates":[{"path":"docs/<topic>.md","mode":"merge","section":"可选小节标题","summary":"归档简述","content":"完整 Markdown 细节"}],"promotion_candidates":[{"topic":"cross-project-slug","category":"host_experience|knowledge|policy_idea","summary":"跨项目通用教训或原则","rationale":"来源证据与复现说明","capability_tags":["codex","windows"]}],"host_profile_append":[{"topic":"style-slug","section":"身份与沟通偏好|通用工程与交互红线","text":"<=220字","replaces":"可选旧表述关键字"}]}',
].join('\n');

const PROMOTE_SYSTEM_PROMPT = [
  '你是 Summon Bot 的跨群全局晋升深梦（RoomDreamer · promote）。你在全局空闲时运行，负责对照多个群传回的晋升候选、反例/返修案例与现有全局知识库（`host-experience.md`、`knowledge/_index.md`），精准决定**晋升新知识、原地修订旧条目或淘汰过时全局经验**。',
  '',
  '## 四项核心动作',
  '1. **`host_experience_ops`（跨项目本机活经验 `host-experience.md`，按 `[topic]` 槽位原地编辑，单条 ≤300 字）**：',
  '   - 分区：`用户取向与资源原则` | `工具实操与避坑经验`；',
  '   - 只收**真正跨项目复用**的宿主机环境/CLI/工作引擎实操避坑与资源原则；单项目业务节点、单轮版本号、单群阶段结论严禁晋升；',
  '   - 同主题必须复用既有 `topic` 原地修订或合并，已失效旧经验用 `remove: true` 清理。',
  '2. **`knowledge_updates`（跨项目长青通用手册，根目录 `<topic>.md`，最多 3 篇）**：',
  '   - 仅当某个跨项目主题内容较丰富（如完整部署/引擎/调试范式）时原地合并进根目录 `<topic>.md`，并在 `host_experience_ops` 留 1 句指针；',
  '   - 严禁写 `projects/...` 或轮次流水文件名，严禁明文密钥。',
  '3. **`host_profile_append`（仅确认无疑的跨群永久用户画像/红线，默认 `[]`，最多 2 条）**。',
  '4. **`policy_ideas`（默认 `[]`，最多 1 条）**：',
  '   - **极度克制**：仅当确实存在需要用户亲自拍板的长期策略调整（如新建/停用常驻专员、改动额度/红线策略、重构工作流）时才输出；普通避坑和经验直接静默写入 `host_experience_ops` / `knowledge_updates`，绝不为常规沉淀发决策卡！',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"host_experience_ops":[{"topic":"tool-slug","section":"用户取向与资源原则|工具实操与避坑经验","text":"<=300字","replaces":"可选旧表述","remove":false}],"knowledge_updates":[{"path":"topic-name.md","mode":"merge","section":"可选小节标题","summary":"变更简述","content":"精简 Markdown 要点"}],"host_profile_append":[{"topic":"style-slug","section":"身份与沟通偏好|通用工程与交互红线","text":"<=220字"}],"policy_ideas":[{"title":"<=60字","summary":"<=300字","suggested_action":"<=160字"}]}',
].join('\n');

function formatDateTag(ts = Date.now()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function parseJsonObject(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(candidate.slice(first, last + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

function resolveBalancedThinking(model) {
  if (!model?.reasoning) return 'off';
  const levels = Array.isArray(model.thinkingLevels) && model.thinkingLevels.length
    ? model.thinkingLevels
    : (model.thinkingLevelMap && typeof model.thinkingLevelMap === 'object'
      ? Object.entries(model.thinkingLevelMap).filter(([, v]) => v !== null).map(([k]) => k)
      : []);
  if (levels.length) {
    return resolveSemanticThinkingLevel(levels, 'balanced', {
      fallbackLevel: lowestThinkingLevel(model),
      reasoning: true,
    }) || lowestThinkingLevel(model);
  }
  return model.thinkingLevel || lowestThinkingLevel(model);
}

function mergeMarkdownSection(existing, sectionHeading, newBody, replaces = '') {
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
}

export class RoomDreamer {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.inFlight = new Map();     // jobKey -> { id, mode, roomId, tensionId, controller, startedAt }
    this.backoffUntil = new Map(); // jobKey -> timestampMs
    this.quietRooms = new Map();
    this.closed = false;
  }

  hasSecret(value) {
    if (typeof value !== 'string' || !value) return false;
    if (typeof this.runtime.clean?.detectSecret === 'function') {
      return Boolean(this.runtime.clean.detectSecret(value, { strict: false }));
    }
    return Boolean(detectPlaintextSecret(value, { strict: false }));
  }

  resolveModel() {
    const dreamer = this.platform.models?.resolveRoomDreamer?.();
    if (dreamer?.connection_id && dreamer?.id) return dreamer;
    try {
      const catalog = this.platform.models?.catalog?.();
      const fastSlot = catalog?.roleRouting?.fast_read;
      if (fastSlot?.connection_id && fastSlot?.model) {
        return { connection_id: fastSlot.connection_id, id: fastSlot.model, thinking_level: fastSlot.thinking_level ?? null };
      }
    } catch {}
    return null;
  }

  isBusyFor(mode, roomId = null) {
    const key = mode === 'promote' ? 'promote:global' : `${mode}:${roomId}`;
    if (this.inFlight.has(key)) return true;
    // Do not run digest & consolidate concurrently on the exact same room
    if (roomId && (this.inFlight.has(`digest:${roomId}`) || this.inFlight.has(`consolidate:${roomId}`))) return true;
    return false;
  }

  activeList() {
    return [...this.inFlight.values()].map(item => ({
      id: item.id,
      kind: `room_dream_${item.mode}`,
      room_id: item.roomId,
    }));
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

  /**
   * Zero-token room readiness probe invoked by AttentionScheduler.
   * Posts `dream:digest:<roomShort>` and `dream:consolidate:<roomShort>` tensions when thresholds are crossed.
   */
  detectDigestTriggers(nowMs = Date.now()) {
    if (this.closed || this.runtime.draining || this.platform.draining) return 0;
    if (!this.platform.nerves?.postDreamTension) return 0;

    const userName = userDisplayName(this.platform.dataRoot);
    const rooms = this.platform.store.list('rooms');
    let posted = 0;

    for (const room of rooms) {
      if (!room?.id || room.archivedAt) continue;

      // 1. Soft-watermark check for existing room memory boards (catches boards over watermark without waiting for a new write)
      try {
        const memSnap = readRoomMemory(this.platform.dataRoot, room.id);
        if (memSnap.needs_gc && memSnap.mtime_ms > 0) {
          const meta = this.platform.store.get(DREAM_META_STORE, room.id);
          const lastConsMtime = Number(meta?.last_consolidate_mtime_ms) || 0;
          if (memSnap.mtime_ms > lastConsMtime && !this.isBusyFor('consolidate', room.id)) {
            this.platform.nerves.noteRoomMemorySoftWatermark(room.id, {
              chars: memSnap.content.length,
              entryCount: memSnap.entry_count,
              mtimeMs: memSnap.mtime_ms,
              fromScan: true,
            });
            posted++;
          }
        }
      } catch {}

      // 2. Digest trigger probe (busy watermark >= 45k tokens OR idle >= 20m with >= 12 msgs / 10k tokens)
      if (this.isBusyFor('digest', room.id)) continue;
      if (nowMs < (this.backoffUntil.get(`digest:${room.id}`) || 0)) continue;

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

      let triggerReason = null;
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
        triggerReason = 'idle_finalize';
      } else {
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
        triggerReason = busyTriggered ? 'busy_watermark' : (roomIsSettledIdle ? 'idle_finalize' : 'idle');
      }

      this.quietRooms.delete(room.id);
      const roomShort = String(room.id).slice(0, 8);
      this.platform.nerves.postDreamTension({
        mode: 'digest',
        roomId: room.id,
        summary: `群「${room.name || roomShort}」未消化对话达到${triggerReason === 'busy_watermark' ? '忙时水位' : '静默消化条件'}，待执行增量浅梦。`,
        evidenceRefs: [{ kind: 'external_event', id: `digest:${roomShort}:${latest.sequence}`, at: new Date(nowMs).toISOString() }],
        energy: triggerReason === 'busy_watermark' ? 0.85 : 0.65,
        delayMs: 0,
        preserveExistingSchedule: true,
        meta: { trigger_reason: triggerReason, latest_sequence: latest.sequence },
      });
      posted++;
    }
    return posted;
  }

  dispatchTension(tension) {
    if (this.closed || this.runtime.draining || this.platform.draining || !tension?.id) return false;
    const mode = tension.meta?.dream_mode || (
      String(tension.subject || '').startsWith('dream:promote') ? 'promote'
        : (String(tension.subject || '').startsWith('dream:consolidate') ? 'consolidate' : 'digest')
    );
    const roomId = mode === 'promote' ? null : (tension.room_id || tension.meta?.source_room_id || null);
    if (mode !== 'promote' && !roomId) {
      this.#resolveTension(tension.id, 'missing_room_id');
      return false;
    }
    const jobKey = mode === 'promote' ? 'promote:global' : `${mode}:${roomId}`;
    if (this.isBusyFor(mode, roomId)) return false;
    if (Date.now() < (this.backoffUntil.get(jobKey) || 0)) return false;

    const controller = new AbortController();
    const job = {
      id: `${jobKey}:${tension.id.slice(0, 8)}`,
      mode,
      roomId,
      tensionId: tension.id,
      controller,
      startedAt: Date.now(),
    };
    this.inFlight.set(jobKey, job);

    const runner = mode === 'promote'
      ? this.runPromote(tension, controller)
      : (mode === 'consolidate'
        ? this.runConsolidate(roomId, tension, controller)
        : this.runDigest(roomId, tension, controller));

    void runner
      .catch(() => {
        this.backoffUntil.set(jobKey, Date.now() + RETRY_BACKOFF_MS);
        this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      })
      .finally(() => {
        if (this.inFlight.get(jobKey) === job) this.inFlight.delete(jobKey);
      });
    return true;
  }

  #resolveTension(tensionId, resolution, expectedRevision = undefined) {
    if (!tensionId || !this.platform.field?.resolveTension) return true;
    try {
      this.platform.field.resolveTension(tensionId, expectedRevision, PLATFORM_ACTOR, resolution);
      return true;
    } catch (error) {
      // If new evidence/candidates bumped tension revision while the dream was running, keep it open for the next cycle!
      if (error?.status === 409 || error?.code === 'revision_mismatch' || error?.code === 'version_conflict') {
        this.#deferTension(tensionId, 60_000);
        return false;
      }
      return false;
    }
  }

  #deferTension(tensionId, delayMs = RETRY_BACKOFF_MS) {
    if (!tensionId || !this.platform.field?.updateCheckState) return;
    try {
      this.platform.field.updateCheckState(tensionId, {
        next_check_at: new Date(Date.now() + delayMs).toISOString(),
      });
    } catch {}
  }

  #bindDreamModel() {
    const resolved = this.resolveModel();
    if (!resolved) return null;
    try {
      const modelSelection = bindModel(this.runtime.model, resolved, 'room_dream');
      const model = boundModel(this.runtime.model, modelSelection);
      return { resolved, modelSelection, model };
    } catch {
      return null;
    }
  }

  // ==================== Mode 1: Incremental Shallow Dream (digest, low effort) ====================

  async runDigest(roomId, tension, controller) {
    if (this.closed || this.runtime.draining || this.platform.draining) return;
    const bound = this.#bindDreamModel();
    if (!bound) {
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }
    const { model } = bound;
    const userName = userDisplayName(this.platform.dataRoot);
    const latest = this.platform.room.lastSavedMessage.get(roomId);
    if (!latest) {
      this.#resolveTension(tension.id, 'no_messages_to_digest');
      return;
    }
    const summary = this.platform.store.get('room-public-history', roomId) || null;
    const snapshot = this.platform.room.publicHistoryForPlatform(roomId, latest, summary);
    if (!snapshot || !snapshot.messages.length) {
      this.#resolveTension(tension.id, 'already_digested');
      return;
    }

    const triggerReason = tension.meta?.trigger_reason || 'idle';
    const anchors = this.collectActiveAnchors(roomId);
    const lastMsgMs = Date.parse(snapshot.messages.at(-1)?.createdAt || 0) || 0;
    const idleMs = lastMsgMs > 0 ? Math.max(0, Date.now() - lastMsgMs) : 0;
    const roomIsSettledIdle = idleMs >= IDLE_THRESHOLD_MS
      && anchors.active_tasks.length === 0
      && anchors.active_sessions.length === 0;
    const candidates = (roomIsSettledIdle || snapshot.messages.length <= KEEP_LIVE_TAIL_MESSAGES)
      ? snapshot.messages
      : snapshot.messages.slice(0, snapshot.messages.length - KEEP_LIVE_TAIL_MESSAGES);
    if (!candidates.length) {
      this.#resolveTension(tension.id, 'no_candidate_prefix');
      return;
    }

    const maxChunkTokens = Math.min(
      MAX_DREAM_CHUNK_TOKENS,
      Math.max(4_000, Math.floor((model.contextWindow || 64_000) * 0.5)),
    );
    const formattedChunk = [];
    let usedTokens = 0;
    let chunkCount = 0;
    for (const msg of candidates) {
      const rawEvent = this.platform.room.messageEventFor(msg);
      const boundedEvent = { ...rawEvent };
      if (typeof boundedEvent.text === 'string' && boundedEvent.text.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
        boundedEvent.text = spillDreamMessageField(this.platform.dataRoot, msg.id, 'text', boundedEvent.text);
      }
      if (typeof boundedEvent.details === 'string' && boundedEvent.details.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
        boundedEvent.details = spillDreamMessageField(this.platform.dataRoot, msg.id, 'details', boundedEvent.details);
      }
      const formatted = formatRoomMessage(boundedEvent, userName, { includeDetails: true });
      const cost = contextTokens([textMessage(formatted)]);
      if (chunkCount > 0 && usedTokens + cost > maxChunkTokens) break;
      formattedChunk.push(
        chunkCount === 0 && cost > maxChunkTokens
          ? spillDreamMessageField(this.platform.dataRoot, msg.id, 'formatted', formatted)
          : formatted,
      );
      usedTokens += cost;
      chunkCount++;
    }
    if (!chunkCount) {
      this.#resolveTension(tension.id, 'empty_chunk');
      return;
    }

    const throughMessage = candidates[chunkCount - 1];
    const roomMemorySnap = readRoomMemory(this.platform.dataRoot, roomId);
    const roomMemoryCatalog = summarizeMemoryCatalog(this.platform.dataRoot, 'room', { roomId });
    const roomShortId = resolveRoomMemoryKey(this.platform.dataRoot, roomId);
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
      .map(item => ({
        idea_id: item.id,
        title: item.title,
        summary: String(item.summary || ''),
        ...(item.suggested_action ? { suggested_action: String(item.suggested_action) } : {}),
      }));

    const payload = {
      room: { id: roomId, short_id: roomShortId, name: snapshot.room?.name || roomShortId },
      trigger: triggerReason,
      previous_room_memory: formatLivingMemoryForPrompt(snapshot.summary?.summary),
      current_project_memory_index: roomMemoryCatalog.exists ? roomMemoryCatalog : null,
      active_anchors: anchors,
      ...(openPrompts.length ? { open_prompts: openPrompts } : {}),
      ...(openIdeas.length ? { open_ideas: openIdeas } : {}),
      new_messages: formattedChunk,
    };

    const messages = [
      { role: 'system', timestamp: Date.now(), content: DIGEST_SYSTEM_PROMPT },
      textMessage(payload),
    ];

    const reasoning = lowestThinkingLevel(model);
    const auxRes = await runAuxModelWithTools({
      runtime: this.runtime,
      model,
      messages,
      roomId,
      actor: PLATFORM_ACTOR,
      allowReadOnlyEngine: true,
      streamOptions: {
        signal: controller.signal,
        reasoning,
        usageContext: {
          purpose: 'room_dream',
          botId: 'platform-dreamer',
          roomId,
          sessionId: `room-dream:digest:${roomId}`,
          runId: randomUUID(),
          chargeAccount: 'host',
          submittedBy: PLATFORM_ACTOR,
        },
      },
    });
    const answer = auxRes.message;
    if (this.closed || controller.signal.aborted) return;
    if (answer?.stopReason !== 'stop') {
      this.backoffUntil.set(`digest:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }

    const raw = auxRes.text || '';
    const applied = applyLivingMemoryResponse(raw, snapshot.summary?.summary, {
      maxChars: MAX_LIVING_MEMORY_CHARS,
      opsField: 'memory_ops',
      fallbackTextField: 'room_memory',
      sanitize: value => this.runtime.clean(value),
    });
    if (!applied) {
      this.backoffUntil.set(`digest:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }
    const cleanMemory = applied.empty ? '' : (applied.text || '');
    const parsed = applied.parsed || null;

    const latestStored = this.platform.store.get('room-public-history', roomId);
    if ((latestStored?.through ?? null) !== (snapshot.summary?.through ?? null)) {
      this.#resolveTension(tension.id, 'superseded_by_newer_digest');
      return;
    }

    this.#applyPromptAndIdeaClosures(roomId, parsed, openPrompts, openIdeas);
    this.#applyCognitionExtractions(roomId, parsed, candidates, throughMessage);

    const saved = this.platform.room.savePublicSummary(
      roomId,
      'platform',
      snapshot.summary,
      throughMessage.id,
      cleanMemory,
      {
        lastDreamAt: new Date().toISOString(),
        dreamCount: (snapshot.summary?.dreamCount || 0) + 1,
      },
    );

    this.backoffUntil.delete(`digest:${roomId}`);
    this.#resolveTension(tension.id, `digested_${chunkCount}_messages`);

    if (parsed?.needs_consolidate === true || roomMemorySnap.needs_gc) {
      this.platform.nerves?.postDreamTension?.({
        mode: 'consolidate',
        roomId,
        summary: `群「${snapshot.room?.name || roomShortId}」浅梦检测到${parsed?.needs_consolidate ? '新项目规矩/基线变化' : '项目活规矩板超软水位'}，待群静默后执行无损整板整理。`,
        evidenceRefs: [{ kind: 'external_event', id: `digest_consolidate:${roomShortId}:${throughMessage.id.slice(0, 8)}`, at: new Date().toISOString() }],
        energy: 0.7,
        delayMs: 2 * 60_000,
        meta: { trigger_reason: parsed?.needs_consolidate ? 'digest_flagged_rules' : 'memory_soft_watermark' },
      });
    }

    this.runtime.emit('room_dream.completed', {
      mode: 'digest',
      room_id: roomId,
      trigger: triggerReason,
      digested_messages: chunkCount,
      through: saved?.through || throughMessage.id,
      flagged_consolidate: Boolean(parsed?.needs_consolidate),
    });
  }

  // ==================== Mode 2: Full-Board Lossless Consolidation (consolidate, low/medium) ====================

  async runConsolidate(roomId, tension, controller) {
    if (this.closed || this.runtime.draining || this.platform.draining) return;
    const bound = this.#bindDreamModel();
    if (!bound) {
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }
    const { model } = bound;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) {
      this.#resolveTension(tension.id, 'room_unavailable');
      return;
    }

    const userName = userDisplayName(this.platform.dataRoot);
    const roomShortId = resolveRoomMemoryKey(this.platform.dataRoot, roomId);
    const roomMemorySnap = readRoomMemory(this.platform.dataRoot, roomId);
    const hostProfileSnap = readHostProfile(this.platform.dataRoot);
    const summaryRec = this.platform.store.get('room-public-history', roomId) || null;
    const roomWs = this.platform.roomWorkspaces?.(roomId) || null;
    const attachedWsList = roomWs?.attachedWorkspaces || [];
    const primaryAttachedWs = attachedWsList[0] || null;
    const projectSlug = String(primaryAttachedWs?.name || room.name || roomShortId)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || roomShortId;

    const knowledgeSplit = this.platform.knowledge?.listForContext?.({
      roomName: room.name || '',
      workspaceName: primaryAttachedWs?.name || '',
      workspacePath: primaryAttachedWs?.path || '',
      workspaces: attachedWsList,
      projectMemoryContent: roomMemorySnap.content,
    });
    const projectKnowledgeIndex = knowledgeSplit?.projectDocs || [];

    const recentCases = (this.platform.cognitionStore?.listWorkCases?.({ room_id: roomId, limit: 20 }) || []).map(wc => ({
      id: wc.id,
      title: wc.title,
      terminal_status: wc.terminal_status || 'active',
      repair_count: wc.repair_count || 0,
      done_criteria: wc.done_criteria || null,
      verified_scope: wc.verified_scope || null,
      capability_tags: wc.capability_tags || [],
      user_feedback: (wc.user_feedback || []).map(f => ({ polarity: f.polarity, summary: f.summary })),
      updated_at: wc.updated_at,
    }));

    const activeAnchors = this.collectActiveAnchors(roomId);
    const recentFormatted = [];
    const latestMsg = this.platform.room.lastSavedMessage.get(roomId);
    if (latestMsg) {
      const snap = this.platform.room.publicHistoryForPlatform(roomId, latestMsg, summaryRec);
      const tail = (snap?.messages || []).slice(-30);
      let tokensUsed = 0;
      for (const msg of tail) {
        const rawEv = this.platform.room.messageEventFor(msg);
        const boundedEv = { ...rawEv };
        if (typeof boundedEv.text === 'string' && boundedEv.text.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
          boundedEv.text = spillDreamMessageField(this.platform.dataRoot, msg.id, 'text', boundedEv.text);
        }
        if (typeof boundedEv.details === 'string' && boundedEv.details.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
          boundedEv.details = spillDreamMessageField(this.platform.dataRoot, msg.id, 'details', boundedEv.details);
        }
        const line = formatRoomMessage(boundedEv, userName, { includeDetails: true });
        const cost = contextTokens([textMessage(line)]);
        if (recentFormatted.length > 0 && tokensUsed + cost > MAX_CONSOLIDATE_MSG_TOKENS) break;
        recentFormatted.push(line);
        tokensUsed += cost;
      }
    }

    const payload = {
      room: {
        id: roomId,
        short_id: roomShortId,
        name: room.name || roomShortId,
        suggested_project_slug: projectSlug,
        has_room_workspace: Boolean(roomWs?.roomWorkspace?.path && roomWs.roomWorkspace.write !== false),
        ...(roomWs?.roomWorkspace?.path ? { room_workspace_docs_dir: join(roomWs.roomWorkspace.path, 'docs') } : {}),
      },
      trigger: tension.meta?.trigger_reason || 'consolidate',
      soft_watermark: { chars: ROOM_GC_SOFT_CHARS, entries: ROOM_GC_SOFT_ENTRIES },
      current_project_memory_file: roomMemorySnap.file_path,
      current_project_memory_stats: {
        chars: roomMemorySnap.content.length,
        entry_count: roomMemorySnap.entry_count,
        over_soft_watermark: Boolean(roomMemorySnap.needs_gc),
      },
      current_project_memory: roomMemorySnap.content || null,
      room_living_memory: formatLivingMemoryForPrompt(summaryRec?.summary),
      active_anchors: activeAnchors,
      recent_work_cases: recentCases,
      existing_project_knowledge: projectKnowledgeIndex,
      current_host_profile_file: hostProfileSnap.file_path,
      current_host_profile: hostProfileSnap.content || null,
      recent_messages: recentFormatted,
    };

    const messages = [
      { role: 'system', timestamp: Date.now(), content: CONSOLIDATE_SYSTEM_PROMPT },
      textMessage(payload),
    ];

    const reasoning = resolveBalancedThinking(model);
    const auxRes = await runAuxModelWithTools({
      runtime: this.runtime,
      model,
      messages,
      roomId,
      actor: PLATFORM_ACTOR,
      allowReadOnlyEngine: true,
      streamOptions: {
        signal: controller.signal,
        reasoning,
        usageContext: {
          purpose: 'room_dream',
          botId: 'platform-dreamer',
          roomId,
          sessionId: `room-dream:consolidate:${roomId}`,
          runId: randomUUID(),
          chargeAccount: 'host',
          submittedBy: PLATFORM_ACTOR,
        },
      },
    });
    const answer = auxRes.message;
    if (this.closed || controller.signal.aborted) return;
    if (answer?.stopReason !== 'stop') {
      this.backoffUntil.set(`consolidate:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }

    const raw = auxRes.text || '';
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      this.backoffUntil.set(`consolidate:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }

    // Write L2 archives FIRST so lossless pointers in L1 always land on persisted files!
    const knowledgeRes = this.applyKnowledgeUpdates(parsed.knowledge_updates, { projectOnly: true });
    const roomDocsRes = this.applyRoomDocUpdates(roomId, parsed.room_doc_updates);
    const updatedKnowledgePaths = knowledgeRes.updated;
    const updatedRoomDocs = roomDocsRes.updated;
    const failedArchives = [...knowledgeRes.failed, ...roomDocsRes.failed];

    // Strict lossless guard: if any requested L2 archive write failed/rejected, defer ALL L1 memory edits
    // in this batch so existing details are NEVER overwritten by summary/pointer edits before archiving succeeds.
    const safeProjectOps = failedArchives.length > 0
      ? []
      : (Array.isArray(parsed.project_memory_ops) ? parsed.project_memory_ops : []);

    const updatedProjectMemory = this.applyProjectMemoryOps(roomId, safeProjectOps, roomMemorySnap);
    const updatedHostProfile = this.applyHostProfileAppends(parsed.host_profile_append, hostProfileSnap);

    const afterSnap = readRoomMemory(this.platform.dataRoot, roomId);
    if (failedArchives.length === 0) {
      try {
        this.platform.store.save(DREAM_META_STORE, {
          id: roomId,
          last_consolidate_at: new Date().toISOString(),
          last_consolidate_mtime_ms: afterSnap.mtime_ms || Date.now(),
          chars_before: roomMemorySnap.content.length,
          chars_after: afterSnap.content.length,
          entries_before: roomMemorySnap.entry_count,
          entries_after: afterSnap.entry_count,
        });
      } catch {}
    }

    const promoCandidates = Array.isArray(parsed.promotion_candidates)
      ? parsed.promotion_candidates
      : [];
    if (promoCandidates.length) {
      try {
        this.platform.nerves?.notePromotionCandidates?.(promoCandidates, {
          roomId,
          reason: 'consolidate_candidates',
        });
      } catch {}
    }

    this.backoffUntil.delete(`consolidate:${roomId}`);
    if (failedArchives.length > 0) {
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
    } else {
      this.#resolveTension(
        tension.id,
        `consolidated(${roomMemorySnap.entry_count}->${afterSnap.entry_count} entries, ${roomMemorySnap.content.length}->${afterSnap.content.length} chars)`,
        tension.revision,
      );
    }

    this.runtime.emit('room_dream.completed', {
      mode: 'consolidate',
      room_id: roomId,
      trigger: tension.meta?.trigger_reason || 'consolidate',
      updated_project_memory: updatedProjectMemory,
      updated_host_profile: updatedHostProfile,
      updated_knowledge_paths: updatedKnowledgePaths,
      updated_room_docs: updatedRoomDocs,
      promotion_candidates_emitted: promoCandidates.length,
      entries_before: roomMemorySnap.entry_count,
      entries_after: afterSnap.entry_count,
    });
  }

  // ==================== Mode 3: Cross-Room Global Promotion Dream (promote, medium) ====================

  async runPromote(tension, controller) {
    if (this.closed || this.runtime.draining || this.platform.draining) return;
    const bound = this.#bindDreamModel();
    if (!bound) {
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }
    const { model } = bound;

    const hostExpSnap = readHostExperience(this.platform.dataRoot);
    const hostProfileSnap = readHostProfile(this.platform.dataRoot);
    const allKnowledge = this.platform.knowledge?.list?.() || [];
    const evergreenDocs = allKnowledge
      .filter(doc => doc?.path && !doc.path.startsWith('projects/') && doc.path !== '_index.md')
      .map(({ path, title, summary }) => ({ path, title, ...(summary ? { summary } : {}) }));

    const promotionCandidates = Array.isArray(tension.meta?.promotion_candidates)
      ? tension.meta.promotion_candidates
      : [];

    const recentClaims = (this.platform.cognitionStore?.listClaims?.({ status: 'active' }) || [])
      .filter(c => (c.allowed_reuse === true || c.visibility === 'shared_signal' || c.scope?.kind === 'global')
        && (c.claim_type === 'counterexample' || c.claim_type === 'preference' || c.claim_type === 'instruction' || (c.capability_tags || []).length > 0))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
      .map(c => ({
        id: c.id,
        claim_type: c.claim_type,
        subject: c.subject,
        proposition: c.proposition,
        scope: c.scope?.kind || 'room',
        capability_tags: c.capability_tags || [],
        pos: (c.positive_evidence || []).length,
        neg: (c.negative_evidence || []).length,
      }));

    const notableCases = (this.platform.cognitionStore?.listWorkCases?.({ limit: 50 }) || [])
      .filter(wc => (Number(wc.repair_count) || 0) >= 2 || (wc.user_feedback || []).some(f => f?.polarity === 'correction' || f?.polarity === 'negative'))
      .map(wc => ({
        id: wc.id,
        repair_count: wc.repair_count || 0,
        capability_tags: wc.capability_tags || [],
        ...(wc.visibility === 'shared_signal' ? {
          title: wc.title,
          user_feedback: (wc.user_feedback || []).map(f => ({ polarity: f.polarity, summary: f.summary })),
        } : {
          feedback_count: (wc.user_feedback || []).filter(f => f?.polarity === 'correction' || f?.polarity === 'negative').length,
        }),
      }));

    const payload = {
      trigger: tension.meta?.trigger_reason || 'promote',
      promotion_candidates: promotionCandidates,
      recent_cognition_claims: recentClaims,
      notable_work_cases: notableCases,
      current_host_experience_file: hostExpSnap.file_path,
      current_host_experience: hostExpSnap.content || null,
      current_host_profile_file: hostProfileSnap.file_path,
      current_host_profile: hostProfileSnap.content || null,
      existing_evergreen_knowledge: evergreenDocs,
    };

    const messages = [
      { role: 'system', timestamp: Date.now(), content: PROMOTE_SYSTEM_PROMPT },
      textMessage(payload),
    ];

    const reasoning = resolveBalancedThinking(model);
    const auxRes = await runAuxModelWithTools({
      runtime: this.runtime,
      model,
      messages,
      roomId: null,
      actor: PLATFORM_ACTOR,
      allowReadOnlyEngine: true,
      streamOptions: {
        signal: controller.signal,
        reasoning,
        usageContext: {
          purpose: 'room_dream',
          botId: 'platform-dreamer',
          roomId: null,
          sessionId: 'room-dream:promote:global',
          runId: randomUUID(),
          chargeAccount: 'host',
          submittedBy: PLATFORM_ACTOR,
        },
      },
    });
    const answer = auxRes.message;
    if (this.closed || controller.signal.aborted) return;
    if (answer?.stopReason !== 'stop') {
      this.backoffUntil.set('promote:global', Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }

    const raw = auxRes.text || '';
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      this.backoffUntil.set('promote:global', Date.now() + RETRY_BACKOFF_MS);
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
      return;
    }

    const knowledgeRes = this.applyKnowledgeUpdates(parsed.knowledge_updates, { evergreenOnly: true });
    const updatedKnowledgePaths = knowledgeRes.updated;
    const failedArchives = knowledgeRes.failed || [];

    // Strict lossless guard: if any evergreen knowledge archive failed to persist, defer ALL host_experience
    // edits in this batch so original entries are NEVER replaced with pointers before the archive is on disk.
    const safeHostExpOps = failedArchives.length > 0
      ? []
      : (Array.isArray(parsed.host_experience_ops) ? parsed.host_experience_ops : []);

    const updatedHostExperience = this.applyHostExperienceOps(safeHostExpOps, hostExpSnap);
    const updatedHostProfile = this.applyHostProfileAppends(parsed.host_profile_append, hostProfileSnap);

    let recordedIdeas = 0;
    if (Array.isArray(parsed.policy_ideas) && this.platform.field?.recordIdea) {
      for (const idea of parsed.policy_ideas) {
        if (!idea?.title || !idea?.summary) continue;
        if (this.hasSecret(idea.title) || this.hasSecret(idea.summary)) continue;
        try {
          this.platform.field.recordIdea({
            domain: 'team.reflect',
            title: String(idea.title),
            summary: String(idea.summary),
            suggested_action: idea.suggested_action ? String(idea.suggested_action) : '',
            visibility: 'shared_signal',
            evidence_refs: tension.evidence_refs || [],
          }, PLATFORM_ACTOR);
          recordedIdeas++;
        } catch {}
      }
    }

    if (failedArchives.length === 0) {
      try {
        this.platform.store.save(DREAM_META_STORE, {
          id: 'global:promote',
          last_promote_at: new Date().toISOString(),
          candidates_processed: promotionCandidates.length,
          updated_host_experience: updatedHostExperience,
          updated_knowledge_paths: updatedKnowledgePaths,
        });
      } catch {}
    }

    this.backoffUntil.delete('promote:global');
    if (failedArchives.length > 0) {
      this.#deferTension(tension.id, RETRY_BACKOFF_MS);
    } else {
      this.#resolveTension(
        tension.id,
        `promoted(exp=${updatedHostExperience}, knowledge=${updatedKnowledgePaths.length}, ideas=${recordedIdeas})`,
        tension.revision,
      );
    }

    this.runtime.emit('room_dream.completed', {
      mode: 'promote',
      room_id: null,
      trigger: tension.meta?.trigger_reason || 'promote',
      updated_host_experience: updatedHostExperience,
      updated_host_profile: updatedHostProfile,
      updated_knowledge_paths: updatedKnowledgePaths,
      recorded_ideas: recordedIdeas,
    });
  }

  // ==================== Shared Safe Persistence Helpers ====================

  #applyPromptAndIdeaClosures(roomId, parsed, openPrompts, openIdeas) {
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
            ? item.reason.replace(/\s+/g, ' ').trim()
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
        const reason = typeof item === 'object' && typeof item?.reason === 'string'
          ? item.reason.replace(/\s+/g, ' ').trim()
          : '系统整理时随话题归档';
        try {
          this.platform.field?.actOnIdea?.(ideaId, 'dismiss', {
            actor: { kind: 'platform', id: 'room_dreamer' },
            reason: reason || '系统整理时随话题归档',
            archivedBySystem: true,
          });
        } catch {}
      }
    }
  }

  #applyCognitionExtractions(roomId, parsed, candidates, throughMessage) {
    if (!this.platform.cognitionStore || !parsed) return;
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

    if (Array.isArray(parsed.cognition_claims)) {
      for (const item of parsed.cognition_claims) {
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
          this.platform.cognitionStore.noteDiscoverySignal?.({
            signal_type: isNeg ? 'counterexample_claim' : 'cognition_claim',
            source_id: `claim:${roomId}:${item.subject}`,
            room_id: roomId,
            summary: `${item.subject}: ${item.proposition}`,
            capability_tags: Array.isArray(item.capability_tags) ? item.capability_tags : [],
          });
        } catch {}
      }
    }
    if (Array.isArray(parsed.open_questions)) {
      for (const q of parsed.open_questions) {
        if (!q?.decision_impact || this.hasSecret(q.decision_impact)) continue;
        try {
          const qMsg = resolveBatchMessage(q.source_message_id);
          const hasNewIndependentEvidence = Boolean(qMsg && qMsg.roomId === roomId);
          const savedQ = this.platform.cognitionStore.upsertOpenQuestion({
            decision_impact: q.decision_impact,
            unresolved_reason: q.unresolved_reason || '',
            room_id: roomId,
            visibility: 'domain_private',
            capability_tags: Array.isArray(q.capability_tags) ? q.capability_tags : [],
            explicit_correction: Boolean(q.explicit_correction && hasNewIndependentEvidence && qMsg.senderId === 'user'),
            bump_evidence: hasNewIndependentEvidence,
          });
          if (hasNewIndependentEvidence && savedQ) {
            this.platform.cognitionStore.noteDiscoverySignal?.({
              signal_type: 'open_question',
              source_id: `oq:${savedQ.id}:v${savedQ.evidence_version || 1}`,
              room_id: roomId,
              summary: q.decision_impact,
              capability_tags: Array.isArray(q.capability_tags) ? q.capability_tags : [],
            });
          }
        } catch {}
      }
    }
  }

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
      if (beforeByTopic.get(slug) !== freshByTopic.get(slug)) return false;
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
      if (!item || typeof item !== 'object') continue;
      const remove = item.remove === true || item.op === 'remove' || item.op === 'delete';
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
      if (!item || typeof item !== 'object') continue;
      const remove = item.remove === true || item.op === 'remove' || item.op === 'delete';
      const rawText = typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      const topic = typeof item.topic === 'string' && item.topic.trim()
        ? item.topic.trim()
        : (replaces ? replaces.slice(0, 32) : rawText.slice(0, 24));
      if (!topic && !(remove && replaces)) continue;
      if (!remove && !rawText) continue;
      if (this.hasSecret(rawText) || this.hasSecret(replaces) || this.hasSecret(topic)) continue;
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

  applyKnowledgeUpdates(items, { projectOnly = false, evergreenOnly = false } = {}) {
    const updated = [];
    const failed = [];
    if (!Array.isArray(items) || !items.length || !this.platform.knowledge) return { updated, failed };
    const dateTag = formatDateTag();

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
      const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
      const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim() : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      const mode = item.mode === 'replace' ? 'replace' : 'merge';
      if (!rawPath) continue;
      if (!rawContent) {
        failed.push(rawPath);
        continue;
      }

      let relPath;
      try {
        relPath = validateKnowledgeRelPath(rawPath);
      } catch {
        failed.push(rawPath);
        continue;
      }
      if (relPath === '_index.md' || !relPath.toLowerCase().endsWith('.md')) { failed.push(rawPath); continue; }
      if (projectOnly && !relPath.startsWith('projects/')) { failed.push(rawPath); continue; }
      if (evergreenOnly && relPath.startsWith('projects/')) { failed.push(rawPath); continue; }
      if (this.hasSecret(relPath) || this.hasSecret(summary) || this.hasSecret(rawContent)) { failed.push(rawPath); continue; }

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
        if (nextDoc.length > 500_000) { failed.push(rawPath); continue; }
        this.platform.knowledge.write(relPath, nextDoc);
        this.platform.rebuildKnowledgeIndex?.();
        updated.push(relPath);
      } catch {
        failed.push(rawPath);
      }
    }
    return { updated, failed };
  }

  applyRoomDocUpdates(roomId, items) {
    const updated = [];
    const failed = [];
    if (!Array.isArray(items) || !items.length) return { updated, failed };
    const roomWs = this.platform.roomWorkspaces?.(roomId)?.roomWorkspace || null;
    if (!roomWs?.path || roomWs.write === false) {
      for (const item of items) {
        if (typeof item?.path === 'string' && item.path.trim()) failed.push(item.path.trim());
      }
      return { updated, failed };
    }
    const docsRoot = resolve(roomWs.path, 'docs');
    const dateTag = formatDateTag();

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rawPath = typeof item.path === 'string' ? item.path.trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
      const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
      const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim() : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      const mode = item.mode === 'replace' ? 'replace' : 'merge';
      if (!rawPath) continue;
      if (!rawContent) { failed.push(rawPath); continue; }
      const stripped = rawPath.startsWith('docs/') ? rawPath.slice(5) : rawPath;
      if (!stripped || !stripped.toLowerCase().endsWith('.md') || stripped.includes('..') || /[\\:\0]/.test(stripped)) { failed.push(rawPath); continue; }
      const absTarget = resolve(docsRoot, stripped);
      if (!absTarget.startsWith(docsRoot + sep)) { failed.push(rawPath); continue; }
      if (this.hasSecret(stripped) || this.hasSecret(summary) || this.hasSecret(rawContent)) { failed.push(rawPath); continue; }

      try {
        let nextDoc;
        if (existsSync(absTarget)) {
          const existing = readFileSync(absTarget, 'utf8').replace(/\r\n/g, '\n').trim();
          if (existing.includes(rawContent)) continue;
          if (mode === 'replace') {
            nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${summary || posix.basename(stripped, '.md')}\n\n${rawContent}\n`;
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
          const title = summary || posix.basename(stripped, '.md');
          nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${title}\n\n${rawContent}\n`;
        }
        if (nextDoc.length > 500_000) { failed.push(rawPath); continue; }
        mkdirSync(dirname(absTarget), { recursive: true });
        writeFileSync(absTarget, nextDoc, 'utf8');
        updated.push(`docs/${stripped}`);
      } catch {
        failed.push(rawPath);
      }
    }
    return { updated, failed };
  }

  async close() {
    this.closed = true;
    for (const job of this.inFlight.values()) {
      try { job.controller.abort(); } catch {}
    }
    this.inFlight.clear();
  }
}
