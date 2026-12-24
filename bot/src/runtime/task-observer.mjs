import { randomUUID } from 'node:crypto';
import { hostProfilePath, readHostProfile, summarizeMemoryCatalog } from '../../../capabilities/memory/store.mjs';
import { knowledgeIndexPath } from '../../../capabilities/knowledge/service.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';

const SHORT_RUN_BYPASS_MS = 20_000;
const MIN_FLUSH_GAP_MS = 30_000;
const RESPONSIVE_FLUSH_GAP_MS = 8_000;
const HEARTBEAT_FLUSH_MS = 60_000;
const FIRST_MUTATION_MIN_MS = 10_000;
const BATCH_EVENT_THRESHOLD = 8;
const ALERT_COOLDOWN_MS = 90_000;
const ESCALATION_COOLDOWN_MS = 180_000;
const MAX_HISTORY_PAIRS = 24;
const MAX_PENDING_DELTA = 28;
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);

// Immutable platform-shared system prompt across all rooms for maximum KV-Cache hit.
const observerSystemPrompt = [
  '你是 Summon Bot 平台托管的房级「任务专属快读（Room TaskObserver）」。你独立于各业务 Bot，绝不发群聊消息，只输出单个合法 JSON 对象。',
  '你的职责像消息层的 fast_read：统一审理本群的任务暂存池（专员暂存的 update_task 提报、重型引擎 work_summary 与工具进展、用户与 Bot 关键发言/交接），并把变化精准分成“自己直接消化的小变更”和“必须升级给群主 Summon 裁决的大变更”：',
  '1. `panel_updates`（数组，小变更直接落盘，0 唤醒群主；无更新则输出 `[]`）：',
  '   每项针对本群一个已有正式目标：`{"task_id":"<8位id>","worth_showing":true|false,"live_summary":"..."|null,"milestone":"..."|null,"step_updates":[{"id":"...","status":"in_progress"|"done","note":"..."}]|null}`',
  '   - `live_summary`：8–42 字自然中文概括该目标此刻整体在推进什么（融合多路并行 work_summary 与真实进展；无底层命令堆砌、不因旁路只读小查证倒退主线表述；不要在开头硬加单个人名除非此刻确实只有一人在动）。',
  '   - `milestone`：仅在出现明确阶段节点（如“已定位根因”“r13 实机通过”“抖音包压至 16.95MB”）时输出 8–48 字，否则必须为 null。',
  '   - `step_updates`：仅针对已有阶段 id 做小进展注记或明确完结推进，绝不臆造新阶段、删除阶段或擅自将整个目标结案（目标结案与方向判断一律交回 Summon 主对话）。',
  '2. `escalate_to_lead`（对象或 null，大变更升级给群主 Summon 裁决；默认必须为 null，极度克制防刷屏）：',
  '   仅在发现以下 5 类真正大变更且群主尚未处理时输出：`{"kind":"new_goal"|"scope_change"|"stage_ready"|"wrap_up"|"conflict_or_stall","task_id":"<8位id>"|null,"summary":"具体事实与建议（<=180字）"}`',
  '   - `new_goal`：用户或团队开启了需要长期跟踪的新独立主线（如新增抖音小游戏打包线），但正式目标表里尚未立项；',
  '   - `scope_change`：用户中途大改方向或要求增删宏观阶段（如插入阶段 3.5/3.6），需群主增量调整路线图；',
  '   - `stage_ready`：当前宏观大阶段已全部完成并验收过关，需群主核实勾选阶段、决定是否锁门控汇报用户；',
  '   - `wrap_up`：用户明确指令收官，或全群目标已交付完毕但仍有残留未结案目标需群主统一清场；',
  '   - `conflict_or_stall`：多方需求冲突或目标长期停滞无人管。',
  '   注意：阶段内部的日常返修、专员互 @ 接力、常规单步报错自修、或群主刚刚自己说过正在处理的事，**严禁**触发 escalate_to_lead！',
  '3. `alert`（对象或 null，私有异常吹哨，仅投递给目标主责 Bot；默认必须为 null，极度克制）：',
  '   仅在确凿发现 `drift`（偏离目标/触红线/发布指纹错误）、`stall`（同一错误连撞 3+ 次死循环）、`conflict`（多写会话同时重叠修改同一文件/交付包）或 `scope_violation`（擅自缩水需求）时输出：',
  '   `{"task_id":"<8位id>","session_id":"<8位出错会话id>"|null,"severity":"warn"|"critical","kind":"drift"|"stall"|"conflict"|"scope_violation","summary":"具体证据（<=120字）","suggested_action":"steer"|"hard_redirect"|"ask_user"|"inspect"}`',
  '严格只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释：',
  '{"panel_updates":[],"escalate_to_lead":null,"alert":null}',
].join('\n');

function extractJson(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

function isMutationTool(toolName = '', command = '') {
  const name = String(toolName || '').toLowerCase();
  if (['filechange', 'edit_file', 'write_file', 'replace_file_content', 'multi_replace_file_content', 'apply_patch'].includes(name)) {
    return true;
  }
  return /\b(edit|write|patch|commit|deploy|release|build)\b/i.test(String(command || ''));
}

function compactWorkspaceLabel(session) {
  const raw = session?.workspace?.path || session?.workspace_ref?.id || '';
  if (!raw) return '';
  const parts = String(raw).replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length ? parts.slice(-2).join('/') : '';
}

function normalizeObserverErrorKey(raw) {
  return String(raw || 'error')
    .toLowerCase()
    .replace(/\b0x[0-9a-f]+\b/g, '#')
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
}

function getSessionBookkeeping(track, sessionId) {
  let state = track.sessionBookkeeping.get(sessionId);
  if (!state) {
    state = {
      sessionId,
      startedAtMs: Date.now(),
      lastActivityMs: Date.now(),
      routineCount: 0,
      lastProgressText: '',
      errorBuckets: new Map(), // errorKey -> { firstAtMs, lastAtMs, count, recovered }
    };
    track.sessionBookkeeping.set(sessionId, state);
    if (track.sessionBookkeeping.size > 64) {
      const oldest = track.sessionBookkeeping.keys().next().value;
      if (oldest !== undefined) track.sessionBookkeeping.delete(oldest);
    }
  }
  return state;
}

function hasCriticalPending(track) {
  return Array.isArray(track?.pendingDelta) && track.pendingDelta.some(item => item?.critical === true);
}

function trimPendingDelta(items) {
  while (items.length > MAX_PENDING_DELTA) {
    const nonCriticalIdx = items.findIndex(item => !item?.critical);
    if (nonCriticalIdx >= 0) items.splice(nonCriticalIdx, 1);
    else items.splice(0, 1);
  }
}

function pushPendingDelta(track, text, critical = false) {
  track.pendingDelta.push({ text, critical: Boolean(critical), retries: 0 });
  trimPendingDelta(track.pendingDelta);
}

function requeueCriticalDelta(track, batch) {
  const critical = batch
    .filter(item => item?.critical && (item.retries || 0) < 2)
    .map(item => ({ ...item, retries: (item.retries || 0) + 1 }));
  if (!critical.length) return;
  const capped = critical.length > 10 ? critical.slice(-10) : critical;
  track.pendingDelta.unshift(...capped);
  trimPendingDelta(track.pendingDelta);
}

export class TaskObserver {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.tracks = new Map(); // roomId -> RoomTrack
    this.closed = false;
  }

  getOrCreateTrack(roomId) {
    const existing = this.tracks.get(roomId);
    if (existing) return existing;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return null;
    const leadId = this.platform.tasks?.stewardBotId?.(room) || room.lead_bot_id || null;
    const leadName = leadId ? (this.platform.actorLabel?.(leadId) || leadId) : null;
    const hostProfileSnap = readHostProfile(this.platform.dataRoot);
    const roomWs = this.platform.roomWorkspaces?.(roomId) || { roomWorkspace: null, attachedWorkspaces: [] };
    const attachedWsList = roomWs.attachedWorkspaces || [];
    const projectMemoryCatalog = summarizeMemoryCatalog(this.platform.dataRoot, 'room', { roomId });
    const hostExperienceCatalog = summarizeMemoryCatalog(this.platform.dataRoot, 'host_experience');
    const matchedProjectKnowledge = [];
    try {
      const candidates = (this.platform.knowledge?.list?.() || []).filter(item => item.path.startsWith('projects/'));
      const norm = v => String(v || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      const wsNorms = attachedWsList.map(w => norm(w?.name)).filter(s => s.length >= 2);
      const roomNorm = norm(room.name);
      for (const doc of candidates) {
        const stem = norm(doc.path.replace(/^projects\//, '').replace(/\.[^.]+$/, ''));
        const title = norm(doc.title);
        if (wsNorms.some(wsNorm => stem === wsNorm || title === wsNorm)
          || (roomNorm.length >= 2 && (stem === roomNorm || title === roomNorm))) {
          matchedProjectKnowledge.push({
            path: doc.path,
            title: doc.title || null,
            ...(doc.summary ? { summary: doc.summary } : {}),
            read_handle: { tool: 'read', ref: { kind: 'knowledge', id: doc.path } },
          });
        }
      }
    } catch {}

    const anchor = {
      type: 'room_observer_anchor',
      room_id: room.id,
      room_name: room.name || String(room.id).slice(0, 8),
      ...(leadName ? { lead_bot: leadName } : {}),
      ...(roomWs.roomWorkspace ? { room_workspace: { id: roomWs.roomWorkspace.id, name: roomWs.roomWorkspace.name, path: roomWs.roomWorkspace.path } } : {}),
      ...(attachedWsList.length ? { attached_workspaces: attachedWsList.map(w => ({ id: w.id, name: w.name, path: w.path })) } : {}),
      ...(projectMemoryCatalog.exists ? { project_memory_index: projectMemoryCatalog } : {}),
      ...(hostExperienceCatalog.exists ? { host_experience_index: hostExperienceCatalog } : {}),
      ...(matchedProjectKnowledge.length ? { project_knowledge_index: matchedProjectKnowledge } : {}),
      knowledge_index_file: knowledgeIndexPath(this.platform.dataRoot),
      // D1-2: Keep Anchor #0 immutable across host-profile edits (read on demand via read tool).
      host_profile_file: hostProfileSnap?.file_path || hostProfilePath(this.platform.dataRoot),
    };

    const track = {
      roomId: room.id,
      createdAtMs: Date.now(),
      anchorMessage: textMessage(anchor, Date.now()),
      lastHostProfileMtimeMs: hostProfileSnap?.mtime_ms || 0,
      history: [], // append-only [userDelta, assistantJson, ...]
      pendingDelta: [],
      announcedSessions: new Set(),
      lastHeaderSnapshot: '',
      errorCountInBatch: 0,
      sawFirstMutation: false,
      inFlight: false,
      lastFlushMs: 0,
      lastAlertAtByKind: new Map(),
      lastEscalationAtByKind: new Map(),
      heartbeatTimer: null,
      lastSignalAtMs: Date.now(),
      controller: null,
      lastSignalSessionByTask: new Map(),
      lastSignalSessionId: null,
      sessionBookkeeping: new Map(),
    };
    this.tracks.set(room.id, track);
    return track;
  }

  resolveRoomForSession(sessionId, session = null) {
    const rec = session || this.platform.store.get('platform-sessions', sessionId);
    const directRoom = rec?.origin_room?.id || (rec?.space?.kind === 'room' ? rec.space.id : null);
    if (directRoom) return directRoom;
    const task = this.platform.tasks?.findBySession?.(sessionId);
    return task?.room_id || null;
  }

  hasObservableRoomTasks(roomId) {
    const tasks = this.platform.tasks?.rawForRoom?.(roomId) || [];
    return tasks.some(t => ['active', 'waiting'].includes(t.status));
  }

  hasActiveDeepResearch(roomId) {
    return Boolean(this.platform.runtime?.deepEngineRunner?.isActiveRoom?.(roomId));
  }

  onSignal(sessionId, signal) {
    if (this.closed || !sessionId || !signal) return;
    const session = this.platform.store.get('platform-sessions', sessionId);
    const isDeepResearch = session?.internal_deep_discuss === true;
    const roomId = this.resolveRoomForSession(sessionId, session);
    if (!roomId) return;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group' || room.archivedAt) return;

    const engine = String(session?.engine || signal.engine || 'exec').toLowerCase();
    const isReadOnlyExec = engine === 'exec' && session?.access !== 'write';
    const isReadOnlySession = session?.access === 'read' || isReadOnlyExec;
    const hasTasks = this.hasObservableRoomTasks(roomId);
    const hasTrack = this.tracks.has(roomId);
    // Deep-research heavy sessions are observable even when read-only; plain read-only sessions still skip spinning up a track in idle rooms.
    if (!hasTasks && !hasTrack && isReadOnlySession && !isDeepResearch) return;
    // Skip noisy read-only execs if room has no formal goals and no error
    if (!hasTasks && isReadOnlyExec && signal.status !== 'failed' && !signal.error) return;

    const track = this.getOrCreateTrack(roomId);
    if (!track) return;

    const shortSid = String(sessionId).slice(0, 8);
    const actorName = session?.bot_id ? this.platform.actorLabel?.(session.bot_id) : '';
    const isFirstForSession = !track.announcedSessions.has(sessionId);
    let sessionTag = `${actorName ? `${actorName}:` : ''}${engine}/${shortSid}`;
    if (isFirstForSession) {
      track.announcedSessions.add(sessionId);
      const wsLabel = compactWorkspaceLabel(session);
      const accessTag = isDeepResearch ? '[深研/只读]' : (session?.access === 'read' ? '[只读]' : '');
      const wsTag = wsLabel ? `@${wsLabel}` : '';
      const wsText = session?.work_summary ? `(${String(session.work_summary).trim()})` : '';
      sessionTag = `${sessionTag}${accessTag}${wsTag}${wsText}`;
    }

    track.lastSignalSessionId = sessionId;
    const boundTaskId = session?.task_id || this.platform.tasks?.findBySession?.(sessionId)?.id || null;
    if (boundTaskId) {
      track.lastSignalSessionByTask.set(boundTaskId, sessionId);
    }
    const nowMs = Date.now();
    track.lastSignalAtMs = nowMs;
    const elapsedSec = Math.max(0, Math.round((nowMs - track.createdAtMs) / 1000));
    const book = getSessionBookkeeping(track, sessionId);
    book.lastActivityMs = nowMs;

    if (signal.type === 'started') {
      if (!isReadOnlyExec) {
        book.routineCount++;
        if (boundTaskId) this.platform.tasks?.noteDeterministicProgress?.(roomId, boundTaskId, { sessionId });
      }
      return;
    }

    if (signal.type === 'progress' && signal.text) {
      if (isReadOnlyExec) return;
      const trimmedText = String(signal.text).trim();
      if (!trimmedText) return;
      const isArtifactOrMilestone = Boolean(
        signal.deliverable_ready === true
        || signal.milestone === true
        || signal.critical === true
        || (Array.isArray(signal.artifacts) && signal.artifacts.length > 0),
      );
      if (boundTaskId) this.platform.tasks?.noteDeterministicProgress?.(roomId, boundTaskId, { sessionId });
      // Deduplicate identical consecutive progress strings without hiding new progress semantics from the observer model.
      if (!isArtifactOrMilestone && trimmedText === book.lastProgressText) {
        book.routineCount++;
        return;
      }
      book.lastProgressText = trimmedText;
      const label = isArtifactOrMilestone ? '关键进展' : '进展';
      pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] ${label}：${trimmedText}`, isArtifactOrMilestone);
      if (isArtifactOrMilestone) {
        this.scheduleFlush(track, { minGapMs: RESPONSIVE_FLUSH_GAP_MS });
      } else {
        this.scheduleFlush(track, { minGapMs: MIN_FLUSH_GAP_MS });
      }
      return;
    } else if (signal.type === 'tool') {
      const failed = signal.status === 'failed';
      if (isReadOnlyExec && !failed) return;
      if (boundTaskId) this.platform.tasks?.noteDeterministicProgress?.(roomId, boundTaskId, { sessionId, recovered: !failed });
      if (!failed) {
        // Routine successful commands/tools are absorbed deterministically; mark prior open errors as recovered if any.
        book.routineCount++;
        for (const bucket of book.errorBuckets.values()) bucket.recovered = true;
        if (!track.sawFirstMutation && isMutationTool(signal.tool, signal.command)) {
          track.sawFirstMutation = true;
        }
        return;
      }
      const detail = String(signal.text || signal.command || '').trim();
      const errKey = normalizeObserverErrorKey(`${signal.tool || ''}:${detail}`);
      const bucket = book.errorBuckets.get(errKey) || { firstAtMs: nowMs, lastAtMs: nowMs, count: 0, recovered: false };
      bucket.count++;
      bucket.lastAtMs = nowMs;
      bucket.recovered = false;
      book.errorBuckets.set(errKey, bucket);
      if (boundTaskId) this.platform.tasks?.noteDeterministicProgress?.(roomId, boundTaskId, { sessionId, lastError: `${signal.tool}: ${detail}` });
      // First single transient tool error may auto-recover; escalate to observer model only when repeated (new blocker / stall)
      if (bucket.count >= 2) {
        track.errorCountInBatch++;
        pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] 重复报错(×${bucket.count})[${signal.tool}]: ${detail}`, true);
        this.scheduleFlush(track, { minGapMs: RESPONSIVE_FLUSH_GAP_MS });
      }
      return;
    } else if (signal.type === 'finished') {
      const durationMs = Number(signal.duration_ms || 0);
      const failed = Boolean(signal.error || signal.status === 'failed');
      const hasArtifacts = Array.isArray(signal.artifacts) && signal.artifacts.length > 0;
      const expectedFeedbackPoint = session?.first_feedback_point || null;
      // #19: Plain text resultPreview does NOT prove an agreed deliverable/artifact was produced!
      const expectedMissing = Boolean(expectedFeedbackPoint && !failed && !hasArtifacts);
      // Short clean read-only exec NEVER wakes the observer model!
      if (isReadOnlyExec && !failed && !hasArtifacts && !expectedFeedbackPoint && durationMs < SHORT_RUN_BYPASS_MS && signal.status === 'completed') {
        return;
      }
      const stateTag = failed
        ? '状态:失败'
        : signal.status === 'completed'
          ? '状态:完成'
          : `状态:${signal.status || '结束'}`;
      const artifactTag = hasArtifacts ? ` [产物:${signal.artifacts.length}项]` : '';
      const feedbackTag = expectedMissing
        ? ` [约定首个可看成果未附产物: ${expectedFeedbackPoint}]`
        : (expectedFeedbackPoint ? ` [首个可看成果节点: ${expectedFeedbackPoint}]` : '');
      const preview = signal.error
        ? `失败：${String(signal.error)}`
        : (signal.resultPreview ? `摘要：${String(signal.resultPreview)}` : `结束(${signal.status})`);
      const isHeavyFinish = engine !== 'exec' || durationMs >= SHORT_RUN_BYPASS_MS || hasArtifacts || Boolean(expectedFeedbackPoint);
      if (boundTaskId) this.platform.tasks?.noteDeterministicProgress?.(roomId, boundTaskId, { sessionId, recovered: !failed });
      // #10: Delivery version registration happens ONLY in execution-receipts.mjs (single authoritative registrar) to avoid double-bumping revisions!
      if (failed || isHeavyFinish || expectedMissing) {
        pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] [${stateTag}]${artifactTag}${feedbackTag} ${preview}`, true);
        this.scheduleFlush(track, { minGapMs: RESPONSIVE_FLUSH_GAP_MS });
      }
      return;
    }

    // Only flush if critical judgment events are queued — routine noise never triggers observer LLM calls (P0.7).
    if (hasCriticalPending(track)) {
      this.scheduleFlush(track, { minGapMs: MIN_FLUSH_GAP_MS });
    }
  }

  onStagedProposal(roomId, proposal) {
    if (this.closed || !roomId || !proposal) return;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group' || room.archivedAt) return;
    const track = this.getOrCreateTrack(roomId);
    if (!track) return;
    const elapsedSec = Math.max(0, Math.round((Date.now() - track.createdAtMs) / 1000));
    const parts = [];
    if (proposal.task_id) parts.push(`task:${String(proposal.task_id).slice(0, 8)}`);
    if (proposal.title) parts.push(`标题:${proposal.title}`);
    if (proposal.intent) parts.push(`意图:${proposal.intent}`);
    if (proposal.owner) parts.push(`负责人:${proposal.owner}`);
    if (proposal.requested_status) parts.push(`期望状态:${proposal.requested_status}`);
    if (proposal.clear) parts.push('请求清除');
    if (proposal.done_criteria) parts.push(`验收:${proposal.done_criteria}`);
    if (proposal.live_summary) parts.push(`摘要:${proposal.live_summary}`);
    if (proposal.waiting_reason) parts.push(`等待原因:${proposal.waiting_reason}`);
    if (proposal.replace_steps) parts.push('请求替换全部阶段');
    if (Array.isArray(proposal.remove_step_ids) && proposal.remove_step_ids.length) {
      parts.push(`删除阶段:${proposal.remove_step_ids.join(',')}`);
    }
    if (proposal.gate !== undefined) {
      const gateStr = proposal.gate === null
        ? '解除门控'
        : `门控(${proposal.gate?.locked ? '锁' : '开'}${proposal.gate?.reason ? `:${String(proposal.gate.reason)}` : ''})`;
      parts.push(gateStr);
    }
    if (Array.isArray(proposal.steps) && proposal.steps.length) {
      parts.push(`提议阶段:${proposal.steps.map(s => `${s.id || ''}:${s.title || ''}(${s.status || ''})`).join('; ')}`);
    }
    if (Array.isArray(proposal.step_updates) && proposal.step_updates.length) {
      parts.push(`步骤更新:${proposal.step_updates.map(s => `${s.id}:${s.status || ''}${s.note ? `(${s.note})` : ''}`).join('; ')}`);
    }
    if (!parts.length) parts.push('空变更建议');
    pushPendingDelta(track, `[+${elapsedSec}s 暂存提报/${proposal.bot_name}] ${parts.join(' | ')}`, true);
    this.scheduleFlush(track, { minGapMs: RESPONSIVE_FLUSH_GAP_MS });
  }

  onHandoff(roomIdOrTaskId, taskIdOrMsg, maybeMsg = null) {
    if (this.closed) return;
    let roomId = null;
    let message = null;
    if (maybeMsg !== null) {
      roomId = roomIdOrTaskId;
      message = maybeMsg;
    } else {
      const task = this.platform.tasks?.get?.(roomIdOrTaskId);
      roomId = task?.room_id || null;
      message = taskIdOrMsg;
    }
    if (!roomId || !message) return;
    this.onRoomMessage(roomId, message, { isUser: false, isHandoff: true });
  }

  onRoomMessage(roomId, message, { isUser = false, isHandoff = false, hasPrompt = false } = {}) {
    if (this.closed || !roomId || !message) return;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group' || room.archivedAt) return;
    const hasTasks = this.hasObservableRoomTasks(roomId);
    const hasTrack = this.tracks.has(roomId);
    const body = String(message.content || message.details || '').replace(/\s+/g, ' ').trim();
    if (!body) return;
    // Do not spin up or keep waking an observer track on casual chat when room has neither formal tasks nor live deep research.
    if (!hasTasks && !this.hasActiveDeepResearch(roomId)) return;

    const track = this.getOrCreateTrack(roomId);
    if (!track) return;
    const elapsedSec = Math.max(0, Math.round((Date.now() - track.createdAtMs) / 1000));
    const speaker = isUser ? '用户' : (message.senderName || message.senderId || '成员');
    const tag = isUser ? '用户发言' : hasPrompt ? `确认卡/${speaker}` : isHandoff ? `交接/${speaker}` : `公开发言/${speaker}`;
    const isImportant = isUser || hasPrompt || !isHandoff;
    pushPendingDelta(track, `[+${elapsedSec}s ${tag}] ${body}`, isImportant);
    if (isUser || hasPrompt) {
      this.scheduleFlush(track, { minGapMs: RESPONSIVE_FLUSH_GAP_MS });
    } else if (isImportant) {
      this.scheduleFlush(track, { minGapMs: MIN_FLUSH_GAP_MS });
    } else {
      this.armHeartbeat(track);
    }
  }

  armHeartbeat(track, delayMs = HEARTBEAT_FLUSH_MS) {
    if (track.heartbeatTimer || this.closed || !track.pendingDelta.length) return;
    track.heartbeatTimer = setTimeout(() => {
      track.heartbeatTimer = null;
      if (this.closed || !this.tracks.has(track.roomId)) return;
      if (track.pendingDelta.length > 0 && !track.inFlight) {
        this.scheduleFlush(track, { minGapMs: MIN_FLUSH_GAP_MS });
      }
    }, delayMs);
    track.heartbeatTimer.unref?.();
  }

  scheduleFlush(track, { minGapMs = MIN_FLUSH_GAP_MS, force = false } = {}) {
    if (this.closed || !this.tracks.has(track.roomId)) return;
    clearTimeout(track.heartbeatTimer);
    track.heartbeatTimer = null;
    if (track.inFlight) return;
    if (!track.pendingDelta.length) return;
    const nowMs = Date.now();
    const gap = track.lastFlushMs > 0 ? (nowMs - track.lastFlushMs) : Infinity;
    const effectiveGap = hasCriticalPending(track) ? minGapMs : Math.max(minGapMs, MIN_FLUSH_GAP_MS);
    if (!force && gap < effectiveGap) {
      this.armHeartbeat(track, Math.max(2_000, effectiveGap - gap));
      return;
    }
    void this.evaluateTrack(track);
  }

  buildRoomHeaderSnapshot(roomId, tasks) {
    const goalLines = tasks.map(t => {
      const sid = String(t.id).slice(0, 8);
      const gateTag = t.gate?.locked ? '[门控已锁]' : (t.gate ? '[有门控]' : '');
      const stepsStr = (t.steps || []).map(s => {
        const m = s.status === 'done' ? '✓' : s.status === 'in_progress' ? '●' : '○';
        return `${m}${s.id}:${String(s.title)}`;
      }).join(' | ');
      return `- ${sid}(${t.status}${gateTag}) ${String(t.title)}${stepsStr ? ` :: ${stepsStr}` : ''}`;
    });

    const activeSessions = (this.platform.activeSessionRecords?.() || [])
      .filter(s => !s.authority_revoked && LIVE_SESSION_STATUSES.has(s.status)
        && (s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId)))
      .filter(s => s.engine !== 'exec' || s.access === 'write');

    const sessLines = activeSessions.map(s => {
      const actor = s.bot_id ? this.platform.actorLabel?.(s.bot_id) : '';
      const deepTag = s.internal_deep_discuss === true ? '[深研]' : '';
      const ws = s.work_summary ? `:${String(s.work_summary)}` : '';
      const tid = s.task_id ? `@${String(s.task_id).slice(0, 8)}` : '';
      return `${actor ? `${actor}/` : ''}${s.engine}/${String(s.id).slice(0, 8)}${deepTag}${tid}(${s.status}${ws})`;
    });

    return `[当前正式目标]\n${goalLines.length ? goalLines.join('\n') : '无'}\n[当前重型活会话] ${sessLines.length ? sessLines.join('；') : '无'}`;
  }

  resolveTaskIdInRoom(tasks, rawId) {
    if (!rawId) return tasks.length === 1 ? tasks[0].id : null;
    const needle = String(rawId).trim().toLowerCase();
    if (!needle) return tasks.length === 1 ? tasks[0].id : null;
    const exact = tasks.find(t => t.id.toLowerCase() === needle || t.id.toLowerCase().startsWith(needle));
    return exact?.id || null;
  }

  async evaluateTrack(track) {
    if (track.inFlight || this.closed || this.runtime.draining || this.platform.draining) return;
    const room = this.platform.store.get('rooms', track.roomId);
    if (!room || room.archivedAt) {
      this.destroyRoomTrack(track.roomId);
      return;
    }

    const tasks = (this.platform.tasks?.rawForRoom?.(track.roomId) || [])
      .filter(t => ['active', 'waiting'].includes(t.status));
    const taskRevisionSnapshot = new Map(tasks.map(t => [t.id, t.revision ?? 0]));
    const sessionByTaskSnapshot = new Map(track.lastSignalSessionByTask);
    const batch = track.pendingDelta.splice(0, track.pendingDelta.length);
    const lines = batch.map(item => (typeof item === 'string' ? item : item.text));
    track.errorCountInBatch = 0;
    if (!lines.length) return;

    const resolved = this.platform.models?.resolveTaskObserver?.();
    if (!resolved?.connection_id || !resolved?.id) return;

    let modelSelection, model;
    try {
      modelSelection = bindModel(this.runtime.model, resolved, 'task_observer');
      model = boundModel(this.runtime.model, modelSelection);
    } catch {
      return;
    }

    track.inFlight = true;
    track.lastFlushMs = Date.now();
    const controller = new AbortController();
    track.controller = controller;
    let evaluated = false;

    try {
      if (track.history.length > MAX_HISTORY_PAIRS * 2) {
        const folded = tasks.map(t => ({
          id: t.id.slice(0, 8),
          title: t.title,
          summary: t.live_summary || '',
          milestones: (t.milestones || []).slice(-3).map(m => m.text),
        }));
        track.history = folded.length ? [textMessage({ type: 'folded_room_goals', goals: folded })] : [];
        track.announcedSessions.clear();
        track.lastHeaderSnapshot = '';
      }

      // Header diff dedup: only inject state header when goals or live heavy sessions actually changed!
      const nextHeader = this.buildRoomHeaderSnapshot(track.roomId, tasks);
      const deltaPrefix = nextHeader !== track.lastHeaderSnapshot ? `${nextHeader}\n` : '';
      track.lastHeaderSnapshot = nextHeader;

      // Tail delta notice ONLY when host-profile.md actually changed on disk (keeps Anchor #0 cache 100% intact).
      let hpNotice = '';
      try {
        const curHp = readHostProfile(this.platform.dataRoot);
        if (curHp?.mtime_ms && track.lastHostProfileMtimeMs && curHp.mtime_ms > track.lastHostProfileMtimeMs + 50) {
          track.lastHostProfileMtimeMs = curHp.mtime_ms;
          hpNotice = '[host-profile.md 已更新，如需核对通用红线请按需 read]\n';
        }
      } catch {}

      const deltaMsg = {
        role: 'user',
        timestamp: Date.now(),
        content: [{ type: 'text', text: `${deltaPrefix}${hpNotice}${lines.join('\n')}` }],
      };

      const systemMsg = {
        role: 'system',
        timestamp: track.createdAtMs,
        content: observerSystemPrompt,
      };
      const messages = [systemMsg, track.anchorMessage, ...track.history, deltaMsg];
      const cacheSessionId = ['openai-codex-responses', 'openai-responses'].includes(model.api)
        ? `summon-room-observer:${track.roomId}`
        : undefined;

      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        messages,
        roomId: track.roomId,
        actor: { kind: 'platform', id: 'platform' },
        allowReadOnlyEngine: true,
        streamOptions: {
          signal: controller.signal,
          reasoning: lowestThinkingLevel(model),
          cacheSessionId,
          usageContext: {
            purpose: 'task_observer',
            botId: 'platform-observer',
            roomId: track.roomId,
            sessionId: `room-observer:${track.roomId}`,
            runId: randomUUID(),
            chargeAccount: 'host',
            submittedBy: { kind: 'platform', id: 'platform' },
          },
        },
      });
      const answer = auxRes.message;
      if (controller.signal.aborted || !this.tracks.has(track.roomId)) return;
      if (answer?.stopReason !== 'stop') return;

      const raw = auxRes.text || '';
      const parsed = extractJson(raw);
      if (!parsed) return;

      evaluated = true;
      const fallbackUsage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      };
      track.history.push(deltaMsg, {
        role: 'assistant',
        api: answer.api || model.api,
        provider: answer.provider || model.provider,
        model: answer.model || model.id,
        stopReason: answer.stopReason || 'stop',
        usage: answer.usage && typeof answer.usage === 'object'
          ? { ...fallbackUsage, ...answer.usage, cost: { ...fallbackUsage.cost, ...(answer.usage.cost || {}) } }
          : fallbackUsage,
        timestamp: Date.now(),
        content: [{ type: 'text', text: JSON.stringify(parsed) }],
      });

      // 1. Apply whitelisted minor panel updates directly (0 Summon wakeup!)
      const updates = Array.isArray(parsed.panel_updates)
        ? parsed.panel_updates
        : (parsed.panel_update && typeof parsed.panel_update === 'object' ? [parsed.panel_update] : []);
      for (const upd of updates) {
        if (!upd || typeof upd !== 'object') continue;
        const targetId = this.resolveTaskIdInRoom(tasks, upd.task_id);
        if (!targetId) continue;
        const worth = upd.worth_showing !== false;
        const liveSummary = worth && typeof upd.live_summary === 'string' && upd.live_summary.trim() ? upd.live_summary.trim() : null;
        const milestone = typeof upd.milestone === 'string' && upd.milestone.trim() ? upd.milestone.trim() : null;
        const stepUpdates = Array.isArray(upd.step_updates) ? upd.step_updates : null;
        if (liveSummary || milestone || stepUpdates?.length) {
          this.platform.tasks.recordObserverUpdate(track.roomId, targetId, {
            live_summary: liveSummary,
            milestone,
            step_updates: stepUpdates,
            expected_revision: taskRevisionSnapshot.has(targetId) ? taskRevisionSnapshot.get(targetId) : null,
          });
        }
      }

      // 2. Escalate genuine major goal/stage/wrap-up changes to Room Lead (Summon) with per-goal cooldown
      const esc = parsed.escalate_to_lead;
      if (esc && typeof esc === 'object' && typeof esc.summary === 'string' && esc.summary.trim()) {
        const kind = String(esc.kind || 'scope_change');
        const targetId = esc.task_id ? this.resolveTaskIdInRoom(tasks, esc.task_id) : null;
        const escKey = `${targetId || 'room'}:${kind}`;
        const lastEscAt = track.lastEscalationAtByKind.get(escKey) || 0;
        if (Date.now() - lastEscAt >= ESCALATION_COOLDOWN_MS) {
          track.lastEscalationAtByKind.set(escKey, Date.now());
          this.platform.tasks.escalateToSteward(track.roomId, {
            kind,
            task_id: targetId,
            summary: esc.summary.trim(),
          });
          try {
            this.platform.tensionSupervisor?.onObserverSignal?.(track.roomId, {
              kind,
              taskId: targetId,
              summary: esc.summary.trim(),
            });
          } catch {}
        }
      }

      // 3. Deliver safety alerts directly to responsible Bot (verified per-task session ownership!)
      const alert = parsed.alert;
      if (alert && typeof alert === 'object' && typeof alert.summary === 'string' && alert.summary.trim()) {
        const targetId = this.resolveTaskIdInRoom(tasks, alert.task_id);
        if (targetId) {
          const targetTask = tasks.find(t => t.id === targetId) || null;
          const rawAlertSess = typeof alert.session_id === 'string' ? alert.session_id.trim().toLowerCase() : '';
          let taskSessionId = null;
          if (rawAlertSess) {
            // Restrict session_id matching strictly to sessions belonging to THIS targetTask OR active deep-research sessions in this room!
            const activeRoomDeepIds = (this.platform.activeSessionRecords?.() || [])
              .filter(s => s?.internal_deep_discuss === true && !s.authority_revoked && LIVE_SESSION_STATUSES.has(s.status)
                && (s.origin_room?.id === track.roomId || (s.space?.kind === 'room' && s.space.id === track.roomId))
                && (!s.task_id || s.task_id === targetId))
              .map(s => s.id);
            const taskOwnedIds = [...new Set([
              ...(Array.isArray(targetTask?.session_ids) ? targetTask.session_ids : []),
              ...activeRoomDeepIds,
            ])];
            const matches = taskOwnedIds.filter(sid => String(sid).toLowerCase() === rawAlertSess || String(sid).toLowerCase().startsWith(rawAlertSess));
            if (matches.length === 1) taskSessionId = matches[0];
          }
          if (!taskSessionId) {
            const snapSid = sessionByTaskSnapshot.get(targetId) || null;
            if (snapSid && (!Array.isArray(targetTask?.session_ids) || !targetTask.session_ids.length || targetTask.session_ids.includes(snapSid))) {
              taskSessionId = snapSid;
            }
          }
          const kind = String(alert.kind || 'drift');
          const severity = alert.severity === 'critical' ? 'critical' : 'warn';
          const alertKey = `${targetId}:${taskSessionId || 'task'}:${kind}`;
          const lastAlertAt = track.lastAlertAtByKind.get(alertKey) || 0;
          if (severity === 'critical' || Date.now() - lastAlertAt >= ALERT_COOLDOWN_MS) {
            track.lastAlertAtByKind.set(alertKey, Date.now());
            // Opportunistically record counterexample / open question from TaskObserver alert and link its ID to task.alert for automatic closure.
            let linkedOpenQuestionId = null;
            try {
              const sessTag = taskSessionId ? `（会话 ${String(taskSessionId).slice(0, 8)}）` : '';
              const oq = this.platform.cognitionStore?.upsertOpenQuestion?.({
                decision_impact: `避免任务「${targetTask?.title || targetId.slice(0, 8)}」${sessTag}同类 ${kind} 问题复发`,
                unresolved_reason: alert.summary.trim(),
                related_case_ids: [this.platform.cognitionStore.workCaseIdForGoal(targetId)],
                ...(taskSessionId ? { target_session_id: taskSessionId } : {}),
                room_id: track.roomId,
                capability_tags: [kind, severity],
                rework_count: 1,
                bump_evidence: true,
              });
              linkedOpenQuestionId = oq?.id || null;
            } catch {}
            const alertRec = this.platform.tasks.deliverTaskAlert(
              targetId,
              linkedOpenQuestionId ? { ...alert, open_question_id: linkedOpenQuestionId } : alert,
              { sessionId: taskSessionId },
            );
            try {
              this.platform.tensionSupervisor?.onObserverSignal?.(track.roomId, {
                kind: 'alert',
                taskId: targetId,
                sessionId: taskSessionId,
                alertId: alertRec?.id || null,
                severity,
                summary: alert.summary.trim(),
              });
            } catch {}
          }
        }
      }
    } catch {
      // Observer errors are strictly non-fatal and never disrupt work sessions.
    } finally {
      if (!evaluated && !this.closed && this.tracks.has(track.roomId)) {
        requeueCriticalDelta(track, batch);
      }
      track.inFlight = false;
      if (track.controller === controller) track.controller = null;
      if (!this.closed && this.tracks.has(track.roomId) && track.pendingDelta.length > 0) {
        this.armHeartbeat(track, MIN_FLUSH_GAP_MS);
      }
    }
  }

  destroyRoomTrack(roomId) {
    const track = this.tracks.get(roomId);
    if (!track) return;
    clearTimeout(track.heartbeatTimer);
    try { track.controller?.abort(); } catch {}
    this.tracks.delete(roomId);
  }

  destroyTrack(taskOrRoomId) {
    if (this.tracks.has(taskOrRoomId)) {
      this.destroyRoomTrack(taskOrRoomId);
    }
  }

  async close() {
    this.closed = true;
    for (const roomId of [...this.tracks.keys()]) {
      this.destroyRoomTrack(roomId);
    }
  }
}
