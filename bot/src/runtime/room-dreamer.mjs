import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { readHostExperience, readHostProfile, writeHostExperience, writeHostProfile } from '../../../capabilities/bot-management/folders.mjs';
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
const MAX_HOST_PROFILE_APPENDS = 2;
const MAX_HOST_EXPERIENCE_OPS = 3;
const MAX_KNOWLEDGE_UPDATES = 2;
const RETRY_BACKOFF_MS = 5 * 60_000;

const LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'needs_input', 'awaiting_input',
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
  '你是 Summon Bot 的后台异步记忆与活经验整理器（RoomDreamer）。你只负责把新增群对话提纯为精炼的增量记忆变更，并按需把已确认的长期取向、重复踩坑、新探通工具路径或实测环境变更增量融回活经验与共享文档（新覆旧、不堆废话）。',
  '',
  '## 任务一：`memory_ops`（四区群活体记忆增量编辑操作，总字数由宿主硬控 ≤2500 字）',
  LIVING_ROOM_MEMORY_RULES,
  LIVING_MEMORY_PATCH_SPEC,
  '- 凡 `active_anchors`（当前未结案任务或在途活跃工作会话）列出的事项，必须保留或写入 `open_loops` 区，绝不能提前删除；若 `active_anchors` 为空且对话已给出明确终局（如问题已解决/已发布），请及时清理旧的失败断点与过时 `open_loops`。',
  '',
  '## 任务二：`host_profile_append`（跨群永久个人画像与底线，默认 `[]`）',
  '- 仅当本段对话中出现**用户明确拍板、可跨群长期复用的身份背景/沟通偏好/硬红线**且 `current_host_profile` 尚未记录（或需替换旧表述）时输出，单次最多 2 条，每条 `rule` ≤120 字；',
  '- **严格排除**：单项目目录/构建规矩（写项目知识库）、工具/套餐取向与 CLI 踩坑（写任务三 `host_experience_ops`）、临时调试端口、一次性授权、任何密钥/密码/Token。',
  '',
  '## 任务三：`host_experience_ops`（本机活经验 `host-experience.md`，Bot 与工作引擎共读，默认 `[]`）',
  '- 容忍偶发单次试错，只提炼真正值得记住的 3 类短句（单次最多 3 条，每条 `text` ≤140 字）：',
  '  1. **用户工具取向与套餐/资源原则**（`section: "用户取向与资源原则"`）：用户随口表达的账号用途、额度省用原则、工具偏好或长期纠偏；',
  '  2. **重复出现的同类环境/CLI 踩坑（2次+或确认的宿主机怪癖）**（`section: "工具实操与避坑经验"`）；',
  '  3. **新探通并跑成功的本机工具路径或调用套路**（`section: "工具实操与避坑经验"`）。',
  '- 用 `replaces` 关键词直接覆盖过时旧条，保持极薄可读；严禁密钥/密码/Token 或单项目私有琐事。',
  '',
  '## 任务四：`knowledge_updates`（共享/项目知识文档原地融合更新，默认 `[]`）',
  '- 仅当本段对话中出现**经实测确认的真实环境、服务、端口、项目规矩或架构变更**且值得跨群复查时输出，单次最多 2 篇；`path` 必须是 `knowledge/` 下的合法 `.md` 相对路径（禁止 `_index.md`）；若 `current_knowledge_index` 已有对应主题文档请复用其路径；',
  '- **优先原地融合（新覆旧）**：传 `section`（如 `## 部署与发布`）即可原地替换同名小节，或在传 `replaces` 时原地替换过时条目；仅新增全新主题小节时才追加；严禁写入私钥正文/Token/密码（统一引用 `{{vault:<id>.<key>}}`）。',
  '',
  '## 任务五：`close_prompts` 与 `close_ideas`（未闭环提问与建议翻篇复核，默认 `[]`）',
  '- 仅当输入包含 `open_prompts` 或 `open_ideas` 时核查：',
  '  1. 对 `open_prompts`：若本段对话已用文字回答、改变方向、彻底翻篇或任务已结案，输出 `{"message_id":"...","reason":"15字内原因"}` 关闭；**若确实仍在等用户长期提供密钥/素材/拍板且未被取消，必须保留，绝不因放得久而误关**；',
  '  2. 对 `open_ideas`：若该建议提议的约定、调整或问题在本群后续对话中已经落地或前提已过时失效，输出 `{"idea_id":"...","reason":"15字内原因"}` 退场；仍具价值待用户拍板则保留。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"memory_ops":[{"op":"add","section":"open_loops","text":"..."},{"op":"update","id":"L1","text":"..."},{"op":"remove","id":"L2"}],"host_profile_append":[{"section":"类别","rule":"<=120字","replaces":"可选旧表述关键字"}],"host_experience_ops":[{"section":"用户取向与资源原则|工具实操与避坑经验","text":"<=140字","replaces":"可选旧表述关键字"}],"knowledge_updates":[{"path":"topic-name.md","mode":"merge","section":"可选小节标题(用于原地替换)","summary":"变更简述","content":"精简 Markdown 要点"}],"close_prompts":[{"message_id":"...","reason":"15字内原因"}],"close_ideas":[{"idea_id":"...","reason":"15字内原因"}]}',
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
        ...(task.parent_id ? { parent_id: task.parent_id } : {}),
        title: task.title,
        status: task.status,
        intent: task.intent || 'inquiry',
        ...(task.done_criteria ? { done_criteria: task.done_criteria } : {}),
        ...(task.gate ? { gate: { total: task.gate.total ?? null, current: task.gate.current ?? 0, every_n: task.gate.every_n ?? null, next_at: task.gate.next_at ?? null, locked: Boolean(task.gate.locked), ...(task.gate.reason ? { reason: task.gate.reason } : {}) } } : {}),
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

      const lastMsgMs = Date.parse(snapshot.messages.at(-1)?.createdAt || 0) || 0;
      const idleMs = lastMsgMs > 0 ? Math.max(0, nowMs - lastMsgMs) : 0;
      const anchors = this.collectActiveAnchors(room.id);
      const roomIsSettledIdle = idleMs >= IDLE_THRESHOLD_MS
        && anchors.active_tasks.length === 0
        && anchors.active_sessions.length === 0;

      // When settled idle with no active tasks/sessions, digest the final tail too so stale failure loops close cleanly.
      if (snapshot.messages.length <= KEEP_LIVE_TAIL_MESSAGES) {
        const worthFinalizingTail = Boolean(snapshot.summary?.summary) || snapshot.messages.length >= 4;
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
      const hostProfileSnap = readHostProfile(this.platform.dataRoot);
      const hostProfile = hostProfileSnap.content.trim();
      const hostExpSnap = readHostExperience(this.platform.dataRoot);
      const hostExperience = hostExpSnap.content.trim();
      const knowledgeIndex = (this.platform.knowledge?.list?.() || [])
        .slice(0, 30)
        .map(({ path, title, summary }) => ({ path, title, summary }));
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
        room: { id: roomId, name: snapshot.room?.name || roomId },
        trigger: triggerReason,
        previous_room_memory: formatLivingMemoryForPrompt(snapshot.summary?.summary),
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
      const cleanMemory = applied?.text || '';
      const parsed = applied?.parsed || null;
      if (!cleanMemory) {
        this.backoffUntil.set(roomId, Date.now() + RETRY_BACKOFF_MS);
        return;
      }

      const latestStored = this.platform.store.get('room-public-history', roomId);
      if ((latestStored?.through ?? null) !== (snapshot.summary?.through ?? null)) return;

      const updatedHostProfile = this.applyHostProfileAppends(parsed?.host_profile_append, hostProfileSnap.mtime_ms);
      const updatedHostExperience = this.applyHostExperienceOps(parsed?.host_experience_ops, hostExpSnap.mtime_ms);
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

  applyHostProfileAppends(items, expectedMtimeMs = null) {
    if (!Array.isArray(items) || !items.length) return false;
    const valid = [];
    for (const item of items) {
      if (valid.length >= MAX_HOST_PROFILE_APPENDS) break;
      if (!item || typeof item !== 'object') continue;
      const rule = typeof item.rule === 'string' ? item.rule.replace(/\s+/g, ' ').trim() : '';
      const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim().slice(0, 32) : '';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      if (!rule || rule.length > 160) continue;
      if (this.hasSecret(rule) || this.hasSecret(section) || this.hasSecret(replaces)) continue;
      if (TRANSIENT_HOST_PROFILE_PATTERNS.some(re => re.test(rule) || re.test(section))) continue;
      valid.push({ section, rule: rule.slice(0, 120), replaces });
    }
    if (!valid.length) return false;

    try {
      const snap = readHostProfile(this.platform.dataRoot);
      if (expectedMtimeMs !== null && snap.mtime_ms && Math.abs(snap.mtime_ms - expectedMtimeMs) > 50) {
        return false; // Respect newer manual edit made while dreaming
      }
      const currentRaw = snap.content.replace(/\r\n/g, '\n').trim();
      const lines = currentRaw ? currentRaw.split('\n') : [];
      let changed = false;
      for (const { section, rule, replaces } of valid) {
        const entry = section ? `- ${section}：${rule}` : `- ${rule}`;
        const lowerRule = rule.toLowerCase();
        if (lines.some(line => line.toLowerCase().includes(lowerRule))) continue;

        let replacedIdx = -1;
        if (replaces && replaces.length >= 2) {
          const needle = replaces.toLowerCase();
          replacedIdx = lines.findIndex(line => line.toLowerCase().includes(needle));
        }
        if (replacedIdx >= 0) {
          lines[replacedIdx] = entry;
          changed = true;
        } else {
          lines.push(entry);
          changed = true;
        }
      }
      if (!changed) return false;
      const nextContent = lines.join('\n').trim();
      if (nextContent.length > 8000) return false;
      const res = writeHostProfile(this.platform.dataRoot, nextContent, { expectedMtimeMs: expectedMtimeMs !== null ? snap.mtime_ms : null });
      if (res?.skipped) return false;
      try { this.platform.rebuildKnowledgeIndex?.(); } catch {}
      return true;
    } catch {
      return false;
    }
  }

  applyHostExperienceOps(items, expectedMtimeMs = null) {
    if (!Array.isArray(items) || !items.length) return false;
    const valid = [];
    for (const item of items) {
      if (valid.length >= MAX_HOST_EXPERIENCE_OPS) break;
      if (!item || typeof item !== 'object') continue;
      const text = typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
      const rawSection = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
      const section = /取向|偏好|套餐|额度|资源/.test(rawSection) ? '用户取向与资源原则' : '工具实操与避坑经验';
      const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
      if (!text || text.length > 180) continue;
      if (this.hasSecret(text) || this.hasSecret(replaces)) continue;
      if (TRANSIENT_HOST_PROFILE_PATTERNS.some(re => re.test(text))) continue;
      valid.push({ section, text: text.slice(0, 140), replaces });
    }
    if (!valid.length) return false;

    try {
      const snap = readHostExperience(this.platform.dataRoot);
      if (expectedMtimeMs !== null && snap.mtime_ms && Math.abs(snap.mtime_ms - expectedMtimeMs) > 50) {
        return false; // Never overwrite fresher manual Settings edit
      }
      const sections = new Map([
        ['用户取向与资源原则', []],
        ['工具实操与避坑经验', []],
      ]);
      let activeSec = '工具实操与避坑经验';
      for (const rawLine of snap.content.replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('##')) {
          const title = line.replace(/^#+\s*/, '').trim();
          activeSec = /取向|偏好|套餐|额度|资源/.test(title) ? '用户取向与资源原则' : '工具实操与避坑经验';
          continue;
        }
        if (line.startsWith('#')) continue;
        sections.get(activeSec).push(line.startsWith('-') ? line : `- ${line}`);
      }

      let changed = false;
      for (const { section, text, replaces } of valid) {
        const list = sections.get(section);
        const entry = `- ${text}`;
        const lower = text.toLowerCase();
        if (list.some(l => l.toLowerCase().includes(lower))) continue;
        let idx = -1;
        if (replaces && replaces.length >= 2) {
          const needle = replaces.toLowerCase();
          idx = list.findIndex(l => l.toLowerCase().includes(needle));
        }
        if (idx >= 0) {
          list[idx] = entry;
        } else {
          list.push(entry);
          if (list.length > 24) list.splice(0, list.length - 24);
        }
        changed = true;
      }
      if (!changed) return false;
      const out = [];
      for (const [title, list] of sections.entries()) {
        if (!list.length) continue;
        out.push(`## ${title}`, ...list, '');
      }
      const nextContent = out.join('\n').trim();
      if (nextContent.length > 15_000) return false;
      const res = writeHostExperience(this.platform.dataRoot, nextContent, { expectedMtimeMs: expectedMtimeMs !== null ? snap.mtime_ms : null });
      if (res?.skipped) return false;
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
