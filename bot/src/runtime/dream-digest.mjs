import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { LIVING_ROOM_MEMORY_RULES, LIVING_MEMORY_PATCH_SPEC, formatLivingMemoryForPrompt,
  applyLivingMemoryResponse, MAX_LIVING_MEMORY_CHARS } from '../context/living-memory.mjs';
import { MAX_DREAM_CHUNK_TOKENS, MAX_SINGLE_DETAILS_INLINE_CHARS, RETRY_BACKOFF_MS, IDLE_THRESHOLD_MS,
  KEEP_LIVE_TAIL_MESSAGES, PLATFORM_ACTOR } from './dream-settings.mjs';
import { formatRoomMessage, contextTokens, textMessage } from '../context/projection.mjs';
import { readRoomMemory, summarizeMemoryCatalog, resolveRoomMemoryKey } from '../../../capabilities/memory/store.mjs';
import { deferTension, resolveTension, bindDreamModel } from './dream-model.mjs';
import { applyPromptAndIdeaClosures, applyCognitionExtractions } from './dream-extractions.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { lowestThinkingLevel } from '../agent/model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';

export function spillDreamMessageField(dataRoot, msgId, fieldName, body) {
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
  '- 若输入附带只读 `newer_tail_context`（尚未合入摘要的更晚群消息）：**不要把 `newer_tail_context` 的内容提前总结进 `memory_ops`**，但必须拿它做事实校对——凡已被 `newer_tail_context` 澄清、解决、取消或推翻的旧问题/旧阻塞，严禁写入 `open_loops` 或 `open_questions`！',
  '- 若输入标记 `room_stopped: true`（用户已显式喊停本群），仅归档事实总结与停工状态，**`open_questions` 必须输出 `[]`**，绝不为已停项目新建未解待办。',
  '- 若本段对话形成了值得沉淀或修订到项目活规矩板（`project_memory`）的**新稳定基线、用户拍板口径或关键排障教训**，将 `needs_consolidate` 设为 `true`（否则 `false`），由后续空闲深梦整板整理。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"memory_ops":[{"op":"add","section":"open_loops","text":"..."},{"op":"update","id":"L1","text":"..."},{"op":"remove","id":"L2"}],"close_prompts":[{"message_id":"...","reason":"15字内原因"}],"close_ideas":[{"idea_id":"...","reason":"15字内原因"}],"cognition_claims":[{"claim_type":"instruction|fact|preference|counterexample","scope":"room|global","subject":"","proposition":"","polarity":"positive|negative","source_message_id":"","capability_tags":[]}],"open_questions":[{"decision_impact":"","unresolved_reason":"","source_message_id":"","capability_tags":[],"explicit_correction":false}],"needs_consolidate":false}',
].join('\n');

function formatDigestChunk(dream, model, userName, candidates) {
  const maxChunkTokens = Math.min(
    MAX_DREAM_CHUNK_TOKENS,
    Math.max(4_000, Math.floor((model.contextWindow || 64_000) * 0.5)),
  );
  const formattedChunk = [];
  let usedTokens = 0;
  let chunkCount = 0;
  for (const msg of candidates) {
    const rawEvent = dream.platform.room.messageEventFor(msg);
    const boundedEvent = { ...rawEvent };
    if (typeof boundedEvent.text === 'string' && boundedEvent.text.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
      boundedEvent.text = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'text', boundedEvent.text);
    }
    if (typeof boundedEvent.details === 'string' && boundedEvent.details.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
      boundedEvent.details = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'details', boundedEvent.details);
    }
    const formatted = formatRoomMessage(boundedEvent, userName, { includeDetails: true });
    const cost = contextTokens([textMessage(formatted)]);
    if (chunkCount > 0 && usedTokens + cost > maxChunkTokens) break;
    formattedChunk.push(
      chunkCount === 0 && cost > maxChunkTokens
        ? spillDreamMessageField(dream.platform.dataRoot, msg.id, 'formatted', formatted)
        : formatted,
    );
    usedTokens += cost;
    chunkCount++;
  }
  return { formattedChunk, chunkCount };
}

function buildDigestPrompt({ dream, roomId, userName, snapshot, triggerReason, anchors, candidates, formattedChunk, chunkCount, newerTailFormatted, roomStopped }) {
  const throughMessage = candidates[chunkCount - 1];
  const roomMemorySnap = readRoomMemory(dream.platform.dataRoot, roomId);
  const roomMemoryCatalog = summarizeMemoryCatalog(dream.platform.dataRoot, 'room', { roomId });
  const roomShortId = resolveRoomMemoryKey(dream.platform.dataRoot, roomId);
  const openPrompts = (dream.platform.room?.listOpenPrompts?.(roomId, userName) || []).map(item => ({
    message_id: item.message_id,
    sender: item.sender_name,
    kind: item.kind,
    title: item.title,
    summary: item.preview,
    ...(item.task_id ? { task_id: String(item.task_id).slice(0, 8) } : {}),
  }));
  const openIdeas = (dream.platform.field?.listIdeas?.({ room_id: roomId }) || [])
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
    ...(roomStopped ? { room_stopped: true } : {}),
    previous_room_memory: formatLivingMemoryForPrompt(snapshot.summary?.summary),
    current_project_memory_index: roomMemoryCatalog.exists ? roomMemoryCatalog : null,
    active_anchors: anchors,
    ...(openPrompts.length ? { open_prompts: openPrompts } : {}),
    ...(openIdeas.length ? { open_ideas: openIdeas } : {}),
    new_messages: formattedChunk,
    ...(newerTailFormatted.length ? { newer_tail_context: newerTailFormatted } : {}),
  };

  const messages = [
    { role: 'system', timestamp: Date.now(), content: DIGEST_SYSTEM_PROMPT },
    textMessage(payload),
  ];
  return { throughMessage, roomMemorySnap, roomShortId, openPrompts, openIdeas, messages };
}

function commitDigest({ dream, roomId, tension, snapshot, triggerReason, candidates, chunkCount, throughMessage, roomMemorySnap,
  roomShortId, openPrompts, openIdeas, auxRes, roomStopped }) {
  const raw = auxRes.text || '';
  const applied = applyLivingMemoryResponse(raw, snapshot.summary?.summary, {
    maxChars: MAX_LIVING_MEMORY_CHARS,
    opsField: 'memory_ops',
    fallbackTextField: 'room_memory',
    sanitize: value => dream.runtime.clean(value),
  });
  if (!applied) {
    dream.backoffUntil.set(`digest:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }
  const cleanMemory = applied.empty ? '' : (applied.text || '');
  const parsed = applied.parsed || null;

  const latestStored = dream.platform.store.get('room-public-history', roomId);
  if ((latestStored?.through ?? null) !== (snapshot.summary?.through ?? null)) {
    resolveTension(dream, tension.id, 'superseded_by_newer_digest');
    return;
  }

  const liveRoomStopped = Boolean(roomStopped || dream.platform.deliveries?.isRoomStopped?.(roomId));
  const latestSavedMsg = dream.platform.room.lastSavedMessage.get(roomId);
  const newerMessageArrivedDuringDigest = Boolean(
    latestSavedMsg && snapshot.messages.at(-1)?.sequence != null
    && latestSavedMsg.sequence > snapshot.messages.at(-1).sequence,
  );

  applyPromptAndIdeaClosures(dream, roomId, parsed, openPrompts, openIdeas);
  applyCognitionExtractions(dream, roomId, parsed, candidates, throughMessage, {
    roomStopped: liveRoomStopped || newerMessageArrivedDuringDigest,
  });

  const saved = dream.platform.room.savePublicSummary(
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

  dream.backoffUntil.delete(`digest:${roomId}`);
  resolveTension(dream, tension.id, `digested_${chunkCount}_messages`);

  if (parsed?.needs_consolidate === true || roomMemorySnap.needs_gc) {
    dream.platform.nerves?.postDreamTension?.({
      mode: 'consolidate',
      roomId,
      summary: `群「${snapshot.room?.name || roomShortId}」浅梦检测到${parsed?.needs_consolidate ? '新项目规矩/基线变化' : '项目活规矩板超软水位'}，待群静默后执行无损整板整理。`,
      evidenceRefs: [{ kind: 'external_event', id: `digest_consolidate:${roomShortId}:${throughMessage.id.slice(0, 8)}`, at: new Date().toISOString() }],
      energy: 0.7,
      delayMs: 2 * 60_000,
      meta: { trigger_reason: parsed?.needs_consolidate ? 'digest_flagged_rules' : 'memory_soft_watermark' },
    });
  }

  dream.runtime.emit('room_dream.completed', {
    mode: 'digest',
    room_id: roomId,
    trigger: triggerReason,
    digested_messages: chunkCount,
    through: saved?.through || throughMessage.id,
    flagged_consolidate: Boolean(parsed?.needs_consolidate),
  });
}

export async function runDigest(dream, roomId, tension, controller) {
  if (dream.closed || dream.runtime.draining || dream.platform.draining) return;
  const bound = bindDreamModel(dream);
  if (!bound) {
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }
  const { model } = bound;
  const userName = userDisplayName(dream.platform.dataRoot);
  const latest = dream.platform.room.lastSavedMessage.get(roomId);
  if (!latest) {
    resolveTension(dream, tension.id, 'no_messages_to_digest');
    return;
  }
  const summary = dream.platform.store.get('room-public-history', roomId) || null;
  const snapshot = dream.platform.room.publicHistoryForPlatform(roomId, latest, summary);
  if (!snapshot || !snapshot.messages.length) {
    resolveTension(dream, tension.id, 'already_digested');
    return;
  }

  const triggerReason = tension.meta?.trigger_reason || 'idle';
  const anchors = dream.collectActiveAnchors(roomId);
  const lastMsgMs = Date.parse(snapshot.messages.at(-1)?.createdAt || 0) || 0;
  const idleMs = lastMsgMs > 0 ? Math.max(0, Date.now() - lastMsgMs) : 0;
  const roomStopped = Boolean(dream.platform.deliveries?.isRoomStopped?.(roomId));
  const settledIdleThresholdMs = roomStopped ? 60_000 : IDLE_THRESHOLD_MS;
  const roomIsSettledIdle = idleMs >= settledIdleThresholdMs
    && anchors.active_tasks.length === 0
    && anchors.active_sessions.length === 0;
  const candidates = (roomIsSettledIdle || snapshot.messages.length <= KEEP_LIVE_TAIL_MESSAGES)
    ? snapshot.messages
    : snapshot.messages.slice(0, snapshot.messages.length - KEEP_LIVE_TAIL_MESSAGES);
  if (!candidates.length) {
    resolveTension(dream, tension.id, 'no_candidate_prefix');
    return;
  }

  const { formattedChunk, chunkCount } = formatDigestChunk(dream, model, userName, candidates);
  if (!chunkCount) {
    resolveTension(dream, tension.id, 'empty_chunk');
    return;
  }

  // Collect the LATEST live-tail messages backward from the newest message (up to 8k tokens), then reverse back
  // into chronological order so recent clarifications / stop commands are NEVER dropped by backlog overflow.
  const newerTailMsgs = snapshot.messages.slice(chunkCount);
  const newerTailReversed = [];
  let newerTailTokens = 0;
  for (let i = newerTailMsgs.length - 1; i >= 0; i--) {
    const msg = newerTailMsgs[i];
    const rawEvent = dream.platform.room.messageEventFor(msg);
    const boundedEvent = { ...rawEvent };
    if (typeof boundedEvent.text === 'string' && boundedEvent.text.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
      boundedEvent.text = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'text', boundedEvent.text);
    }
    if (typeof boundedEvent.details === 'string' && boundedEvent.details.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
      boundedEvent.details = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'details', boundedEvent.details);
    }
    const line = formatRoomMessage(boundedEvent, userName, { includeDetails: false });
    const cost = contextTokens([textMessage(line)]);
    if (newerTailReversed.length > 0 && newerTailTokens + cost > 8_000) break;
    newerTailReversed.push(line);
    newerTailTokens += cost;
  }
  const newerTailFormatted = newerTailReversed.reverse();

  const { throughMessage, roomMemorySnap, roomShortId, openPrompts, openIdeas, messages } = buildDigestPrompt({
    dream, roomId, userName, snapshot, triggerReason, anchors, candidates, formattedChunk, chunkCount, newerTailFormatted, roomStopped,
  });

  const reasoning = lowestThinkingLevel(model);
  const auxRes = await runAuxModelWithTools({
    runtime: dream.runtime,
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
  if (dream.closed || controller.signal.aborted) return;
  if (answer?.stopReason !== 'stop') {
    dream.backoffUntil.set(`digest:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }

  return commitDigest({ dream, roomId, tension, snapshot, triggerReason, candidates, chunkCount, throughMessage, roomMemorySnap,
    roomShortId, openPrompts, openIdeas, auxRes, roomStopped });
}
