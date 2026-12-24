import { MAX_SINGLE_DETAILS_INLINE_CHARS, MAX_CONSOLIDATE_MSG_TOKENS, DREAM_META_STORE, RETRY_BACKOFF_MS,
  PLATFORM_ACTOR } from './dream-settings.mjs';
import { spillDreamMessageField } from './dream-digest.mjs';
import { formatRoomMessage, contextTokens, textMessage } from '../context/projection.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { resolveRoomMemoryKey, readRoomMemory, readHostProfile, ROOM_GC_SOFT_CHARS, ROOM_GC_SOFT_ENTRIES } from '../../../capabilities/memory/store.mjs';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listRoomWorkspaceDocs } from '../../../capabilities/platform/project-workspaces.mjs';
import { formatLivingMemoryForPrompt } from '../context/living-memory.mjs';
import { applyKnowledgeUpdates, applyRoomDocUpdates, applyProjectMemoryOps, applyHostProfileAppends } from './dream-archives.mjs';
import { deferTension, resolveTension, bindDreamModel, resolveBalancedThinking, parseJsonObject } from './dream-model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { randomUUID } from 'node:crypto';

const MAX_INLINE_CURRENT_DOC_CHARS = 64_000;

const CONSOLIDATE_SYSTEM_PROMPT = [
  '你是 Summon Bot 的后台项目整板整理深梦（RoomDreamer · consolidate）。你面对的是当前群完整的「项目活规矩板（L1 热工作记忆）」、现行 `docs/CURRENT.md` 原文、近期结案的工作案例与对话语境，请执行**无损整板整理与详略分层**，绝不丢弃任何仍有效的技术细节。',
  '',
  '## 四项核心动作',
  '1. **`project_memory_ops`（整板整理，按 `[topic]` 槽位原地编辑；理想常驻板简洁有序，但不硬砍有效信息）**：',
  '   - **合并同义槽位**：把语义重叠或分裂的多条 `[topic]` 合并为 1 条最新完整口径，并对冗余旧槽位显式输出 `{"topic":"旧槽位","remove":true}`；',
  '   - **淘汰已失效过程项**：删除已经完结的临时过程项以及已被正式版明确取代的旧样机口径；',
  '   - **L1 → L2 无损详略下沉**：对于仍然有效、但无需每轮全量注入上下文的大段技术细节，先通过 `knowledge_updates`（`projects/<slug>/<topic>.md`）或 `room_doc_updates`（群工作区 `docs/<topic>.md`）完整归档，再把 L1 槽位精炼为 **1 句核心断言 + 精确文件路径指针**；',
  '   - **补齐结案新基线**：把近期结案任务确立的新基线、用户拍板口径或实操避坑补进合适分区（`section` 标题自由，按当前群语言与结构组织，无固定模板限制）；',
  '   - **严格尊重平台实时生效设置（`live_platform_settings`）**：关于本群当前是否开启推理加速、默认引擎与停工状态，必须以 `live_platform_settings` 为唯一现行事实，严禁把聊天历史里早先已被关闭的加速或已撤销偏好复活写进 `project_memory`！',
  '2. **`knowledge_updates` 与 `room_doc_updates`（写前先读/先查 + 自由重写，严禁堆砌重复小节或按轮次建流水账文件名）**：',
  '   - `knowledge_updates`：写 `projects/<slug>/<topic>.md`（单项目长手册/完整参数归档）；',
  '   - `room_doc_updates`：当群存在 `room_workspace` 时，维护群协作文档 `docs/CURRENT.md` 及专题 `docs/<topic>.md`；**动笔前必须先通读现行原文**（`current_doc_content` 已直接提供 `docs/CURRENT.md` 原文，改其他专题文档前先用 `read` / `find` 核查最新内容与任务真相）；整理 `docs/CURRENT.md` 时**完整拥有 `mode: "replace"` 重写权**，请按当前群语言自由排版、去重合并并淘汰已过时快照，把当下唯一真相（当前目标与产物入口、各线有效方案、已否决路线、专题索引）一次写干净；前台最新用户指令与实测结论永远优先于旧聊天推断；',
  '   - 严禁写入明文密钥/Token/密码（统一引用 `{{vault:<id>.<key>}}`）。',
  '3. **`promotion_candidates`（跨群晋升候选，默认 `[]`）**：',
  '   - 提炼本项目踩出、具备**跨项目复用价值**的宿主机环境/工具避坑、通用工程原则或需用户拍板的长期策略调整（附 `capability_tags` 与证据理由），交由后续全局 `promote` 深梦统一审定；单项目专有细节绝不放进此项！',
  '4. **`host_profile_append`（严格限定跨一切项目永久成立的个人偏好与无条件通用底线，默认 `[]`，最多 2 条）**：',
  '   - **作用域边界**：`host-profile.md` 仅存跨一切项目永久成立的个人偏好与无条件通用底线；单仓库开发规范、特定平台/后台操作习惯（如苹果后台/某浏览器端口）、垂类项目设计规矩（如游戏首屏要求）一律归对应群的 `project_memory` 或 `knowledge/`，绝不混入 `host_profile_append`！',
  '   - 可通过 `claim_type: "instruction" | "preference"` 显式标明硬红线或偏好，`section` 标题自由。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"project_memory_ops":[{"topic":"canonical-slug","section":"自由小节标题","text":"...","replaces":"可选旧表述关键字","remove":false},{"topic":"duplicate-or-expired-slug","remove":true}],"knowledge_updates":[{"path":"projects/<slug>/<topic>.md","mode":"replace|merge","section":"可选小节标题","summary":"归档简述","content":"完整 Markdown 内容"}],"room_doc_updates":[{"path":"docs/CURRENT.md","mode":"replace","summary":"现行真相板","content":"完整干净的 Markdown 原文"}],"promotion_candidates":[{"topic":"cross-project-slug","category":"host_experience|knowledge|policy_idea","summary":"跨项目通用教训或原则","rationale":"来源证据与复现说明","capability_tags":["codex","windows"]}],"host_profile_append":[{"topic":"style-slug","section":"自由小节标题","claim_type":"instruction|preference","text":"...","replaces":"可选旧表述关键字"}]}',
].join('\n');

function collectProjectArchives({ dream, roomId, room, roomMemorySnap, attachedWsList, primaryAttachedWs }) {
  const knowledgeSplit = dream.platform.knowledge?.listForContext?.({
    roomName: room.name || '',
    workspaceName: primaryAttachedWs?.name || '',
    workspacePath: primaryAttachedWs?.path || '',
    workspaces: attachedWsList,
    projectMemoryContent: roomMemorySnap.content,
  });
  const projectKnowledgeIndex = knowledgeSplit?.projectDocs || [];

  const recentCases = (dream.platform.cognitionStore?.listWorkCases?.({ room_id: roomId, limit: 20 }) || []).map(wc => ({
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
  return { projectKnowledgeIndex, recentCases };
}

function collectConsolidationTail(dream, roomId, userName, summaryRec) {
  const activeAnchors = dream.collectActiveAnchors(roomId);
  const recentFormatted = [];
  const latestMsg = dream.platform.room.lastSavedMessage.get(roomId);
  if (latestMsg) {
    const snap = dream.platform.room.publicHistoryForPlatform(roomId, latestMsg, summaryRec);
    const tail = (snap?.messages || []).slice(-30);
    let tokensUsed = 0;
    for (const msg of tail) {
      const rawEv = dream.platform.room.messageEventFor(msg);
      const boundedEv = { ...rawEv };
      if (typeof boundedEv.text === 'string' && boundedEv.text.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
        boundedEv.text = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'text', boundedEv.text);
      }
      if (typeof boundedEv.details === 'string' && boundedEv.details.length > MAX_SINGLE_DETAILS_INLINE_CHARS) {
        boundedEv.details = spillDreamMessageField(dream.platform.dataRoot, msg.id, 'details', boundedEv.details);
      }
      const line = formatRoomMessage(boundedEv, userName, { includeDetails: true });
      const cost = contextTokens([textMessage(line)]);
      if (recentFormatted.length > 0 && tokensUsed + cost > MAX_CONSOLIDATE_MSG_TOKENS) break;
      recentFormatted.push(line);
      tokensUsed += cost;
    }
  }
  return { activeAnchors, recentFormatted };
}

function buildConsolidationPrompt(dream, roomId, tension, room) {
  const userName = userDisplayName(dream.platform.dataRoot);
  const roomShortId = resolveRoomMemoryKey(dream.platform.dataRoot, roomId);
  const roomMemorySnap = readRoomMemory(dream.platform.dataRoot, roomId);
  const hostProfileSnap = readHostProfile(dream.platform.dataRoot);
  const summaryRec = dream.platform.store.get('room-public-history', roomId) || null;
  const roomWs = dream.platform.roomWorkspaces?.(roomId) || null;
  const attachedWsList = roomWs?.attachedWorkspaces || [];
  const primaryAttachedWs = attachedWsList[0] || null;
  const projectSlug = String(primaryAttachedWs?.name || room.name || roomShortId)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || roomShortId;

  const { projectKnowledgeIndex, recentCases } = collectProjectArchives({ dream, roomId, room, roomMemorySnap, attachedWsList, primaryAttachedWs });

  const { activeAnchors, recentFormatted } = collectConsolidationTail(dream, roomId, userName, summaryRec);

  const roomStopped = Boolean(dream.platform.deliveries?.isRoomStopped?.(roomId));
  const roomStopEpoch = dream.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
  const speedSummary = dream.platform.inferenceSpeed?.roomSpeedSummary?.(roomId, { includePanel: false }) || null;
  const speedItems = Array.isArray(speedSummary?.items) ? speedSummary.items : [];
  const projectSpeedItem = it => ({
    scope_kind: it.scope_kind,
    ...(it.engine_id ? { engine_id: it.engine_id } : {}),
    ...(it.task_id ? { task_id: String(it.task_id).slice(0, 8) } : {}),
    speed: it.speed || null,
    label: it.label || null,
    eligibility: it.eligibility || 'unknown',
    ...(it.last_result?.status ? { last_result_status: it.last_result.status } : {}),
  });
  const roomChatSpeeds = speedItems.filter(it => it.scope_kind === 'room_chat').map(projectSpeedItem);
  const roomEngineSpeeds = speedItems.filter(it => it.scope_kind === 'room_engine').map(projectSpeedItem);
  const taskEngineSpeeds = speedItems.filter(it => it.scope_kind === 'task_engine').map(projectSpeedItem);
  const livePlatformSettings = {
    room_stopped_by_user: roomStopped,
    stop_epoch: roomStopEpoch,
    inference_speed: speedSummary
      ? {
          active: Boolean(speedSummary.active),
          primary_speed: speedSummary.primary_speed || null,
          downgraded: Boolean(speedSummary.downgraded),
          paused: Boolean(speedSummary.paused),
          room_chat: roomChatSpeeds,
          room_engine: roomEngineSpeeds,
          task_engines: taskEngineSpeeds,
        }
      : { status: 'unknown' },
  };

  // Read existing docs/CURRENT.md & docs/ directory BEFORE asking the model to edit, and record mtime snapshot for conflict detection.
  const docStartMtimes = new Map();
  let roomDocsListing = { docs: [], total: 0 };
  let currentDocSnapshot = null;
  if (roomWs?.roomWorkspace?.path) {
    // Capture mtime for ALL existing docs/ files (not just the first 60) so later docs are never misclassified as new!
    const allDocsListing = listRoomWorkspaceDocs(roomWs.roomWorkspace.path, { maxFiles: 10000 });
    for (const d of allDocsListing.docs) {
      if (d?.path && Number.isFinite(d.mtime_ms)) {
        docStartMtimes.set(String(d.path).toLowerCase(), d.mtime_ms);
      }
    }
    roomDocsListing = { docs: allDocsListing.docs.slice(0, 60), total: allDocsListing.total };
    const curPath = join(roomWs.roomWorkspace.path, 'docs', 'CURRENT.md');
    try {
      if (existsSync(curPath)) {
        const st = statSync(curPath);
        docStartMtimes.set('docs/current.md', st.mtimeMs);
        const rawCur = readFileSync(curPath, 'utf8').replace(/\r\n/g, '\n');
        currentDocSnapshot = {
          exists: true,
          path: 'docs/CURRENT.md',
          size_bytes: st.size,
          updated_at: st.mtime.toISOString(),
          ...(rawCur.length <= MAX_INLINE_CURRENT_DOC_CHARS
            ? { content: rawCur }
            : {
                total_chars: rawCur.length,
                read_handle: { ref: { kind: 'workspace_file', workspace_id: roomWs.roomWorkspace.id, path: 'docs/CURRENT.md' } },
              }),
        };
      } else {
        docStartMtimes.set('docs/current.md', 0);
        currentDocSnapshot = { exists: false, path: 'docs/CURRENT.md' };
      }
    } catch {
      docStartMtimes.set('docs/current.md', 0);
    }
  }

  const payload = {
    room: {
      id: roomId,
      short_id: roomShortId,
      name: room.name || roomShortId,
      suggested_project_slug: projectSlug,
      has_room_workspace: Boolean(roomWs?.roomWorkspace?.path && roomWs.roomWorkspace.write !== false),
      ...(roomWs?.roomWorkspace?.path ? {
        room_workspace_id: roomWs.roomWorkspace.id,
        room_workspace_docs_dir: join(roomWs.roomWorkspace.path, 'docs'),
      } : {}),
    },
    trigger: tension.meta?.trigger_reason || 'consolidate',
    live_platform_settings: livePlatformSettings,
    soft_watermark: { chars: ROOM_GC_SOFT_CHARS, entries: ROOM_GC_SOFT_ENTRIES },
    current_project_memory_file: roomMemorySnap.file_path,
    current_project_memory_stats: {
      chars: roomMemorySnap.content.length,
      entry_count: roomMemorySnap.entry_count,
      over_soft_watermark: Boolean(roomMemorySnap.needs_gc),
    },
    current_project_memory: roomMemorySnap.content || null,
    ...(currentDocSnapshot ? { current_doc: currentDocSnapshot } : {}),
    ...(roomDocsListing.total ? {
      current_room_docs_index: roomDocsListing.docs.map(d => ({ path: d.path, ...(d.title ? { title: d.title } : {}), size: d.size })),
    } : {}),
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
  return { roomMemorySnap, hostProfileSnap, docStartMtimes, messages };
}

async function commitConsolidation({ dream, roomId, tension, roomMemorySnap, hostProfileSnap, docStartMtimes = null, parsed }) {
  // Write L2 archives FIRST so lossless pointers in L1 always land on persisted files!
  const knowledgeRes = applyKnowledgeUpdates(dream, parsed.knowledge_updates, { projectOnly: true });
  const roomDocsRes = await applyRoomDocUpdates(dream, roomId, parsed.room_doc_updates, { docStartMtimes });
  const updatedKnowledgePaths = knowledgeRes.updated;
  const updatedRoomDocs = roomDocsRes.updated;
  const failedArchives = [...knowledgeRes.failed, ...roomDocsRes.failed];

  // Strict lossless guard: if any requested L2 archive write failed/rejected, defer ALL L1 memory edits
  // in this batch so existing details are NEVER overwritten by summary/pointer edits before archiving succeeds.
  const safeProjectOps = failedArchives.length > 0
    ? []
    : (Array.isArray(parsed.project_memory_ops) ? parsed.project_memory_ops : []);

  const projectMemRes = applyProjectMemoryOps(dream, roomId, safeProjectOps, roomMemorySnap);
  const updatedProjectMemory = Boolean(projectMemRes?.changed);
  if (projectMemRes?.failed) failedArchives.push('project_memory');
  const hostProfileRes = applyHostProfileAppends(dream, parsed.host_profile_append, hostProfileSnap);
  const updatedHostProfile = Boolean(hostProfileRes?.changed);
  if (hostProfileRes?.failed) failedArchives.push('host-profile.md');

  const afterSnap = readRoomMemory(dream.platform.dataRoot, roomId);
  if (failedArchives.length === 0) {
    try {
      dream.platform.store.save(DREAM_META_STORE, {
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
      dream.platform.nerves?.notePromotionCandidates?.(promoCandidates, {
        roomId,
        reason: 'consolidate_candidates',
      });
    } catch {}
  }

  dream.backoffUntil.delete(`consolidate:${roomId}`);
  if (failedArchives.length > 0) {
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
  } else {
    resolveTension(dream,
      tension.id,
      `consolidated(${roomMemorySnap.entry_count}->${afterSnap.entry_count} entries, ${roomMemorySnap.content.length}->${afterSnap.content.length} chars)`,
      tension.revision,
    );
  }

  dream.runtime.emit('room_dream.completed', {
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

export async function runConsolidate(dream, roomId, tension, controller) {
  if (dream.closed || dream.runtime.draining || dream.platform.draining) return;
  const bound = bindDreamModel(dream);
  if (!bound) {
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }
  const { model } = bound;
  const room = dream.platform.store.get('rooms', roomId);
  if (!room || room.archivedAt) {
    resolveTension(dream, tension.id, 'room_unavailable');
    return;
  }

  const { roomMemorySnap, hostProfileSnap, docStartMtimes, messages } = buildConsolidationPrompt(dream, roomId, tension, room);

  const reasoning = resolveBalancedThinking(model);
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
        sessionId: `room-dream:consolidate:${roomId}`,
        runId: randomUUID(),
        chargeAccount: 'host',
        submittedBy: PLATFORM_ACTOR,
      },
    },
  });
  const answer = auxRes.message;
  if (dream.closed || controller.signal.aborted) return;
  if (answer?.stopReason !== 'stop') {
    dream.backoffUntil.set(`consolidate:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }

  const raw = auxRes.text || '';
  const parsed = parseJsonObject(raw);
  if (!parsed) {
    dream.backoffUntil.set(`consolidate:${roomId}`, Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }

  return await commitConsolidation({ dream, roomId, tension, roomMemorySnap, hostProfileSnap, docStartMtimes, parsed });
}
