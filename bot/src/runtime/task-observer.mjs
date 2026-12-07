import { randomUUID } from 'node:crypto';
import { readHostProfile } from '../../../capabilities/bot-management/folders.mjs';
import { knowledgeIndexPath } from '../../../capabilities/knowledge/service.mjs';
import { auxiliaryOutputBudget, bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';

const OBSERVER_TIMEOUT_MS = 30_000;
const SHORT_RUN_BYPASS_MS = 20_000;
const MIN_FLUSH_GAP_MS = 12_000;
const HEARTBEAT_FLUSH_MS = 30_000;
const FIRST_MUTATION_MIN_MS = 8_000;
const BATCH_EVENT_THRESHOLD = 6;
const ALERT_COOLDOWN_MS = 90_000;
const SILENCE_CHECK_MS = 30_000;
const SILENCE_WARN_MS = 180_000;
const SILENCE_CRITICAL_MS = 360_000;
const MAX_HISTORY_PAIRS = 24;
const MAX_PENDING_DELTA = 24;
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'needs_input', 'awaiting_input']);

// Immutable platform-shared system prompt across all active Task Observers for maximum KV-Cache hit.
const observerSystemPrompt = [
  '你是 Summon Bot 平台托管的「任务级轻观察轨（Task Observer）」。你不隶属任何 Bot，也绝不发群聊消息、不惊动无关成员。',
  '你的唯一职责：基于不可变任务锚点（原始目标、意图、宿主红线）和纯追加的增量执行轨迹，同时产出两项结构化判断：',
  '1. `panel_update`（纯 UI 进展面板，给用户看，彻底告别黑盒）：',
  '   - `worth_showing`: boolean — 本段增量是否代表用户能看懂的实质进展（读文件/切目录等碎片琐事判 false，修改关键模块、定位根因、完成构建、进入新阶段判 true）。',
  '   - `live_summary`: string | null — 一句 8–42 字自然中文人话概括「现在正在干什么/推进到哪了」（无原始命令堆砌、无底层日志噪声）。注意对照增量里的「当前活跃步骤」：当主步骤（如编码/部署/改造）正在推进时，绝不要因为同事顺手跑了一个旁路只读小查证就把 `live_summary` 倒退回早期盘点阶段（旁路小查证若未推动主线请判 `worth_showing: false` 或保持主线表述）。',
  '   - `milestone`: string | null — 仅当本段确有阶段性里程碑（如「已定位根因」「已完成后端接口改造」「构建校验通过」）时输出 8–48 字精简节点，否则必须为 null。',
  '2. `alert`（私有吹哨警报，仅投递给本任务主责 Bot，默认必须为 null）：',
  '   - **极度克制，宁缺毋滥**：正常试错、单次命令报错随即自修、合理重构均不得触发 alert。',
  '   - 仅在发现以下确凿问题时才输出 alert 对象：',
  '     a) `drift`: 明显偏离原始目标、触碰宿主红线（如 `intent:"inquiry"` 阶段动生产配置、擅自修改无关项目）或出现确凿的配置/证书指纹不一致等发布校验错误；',
  '     b) `stall`: 同一错误反复重试 3+ 次原地打转或陷入死循环/无意义等待；',
  '     c) `conflict`: 仅用于**操作时间窗重叠（多个写型会话同时处于运行态）且指向同一工作区、同一文件、同一交付包或独占外部会话**的真实碰撞；前序会话已结束后的串行修复、补改或回滚不得报 `conflict`（配置/证书指纹等发布校验异常请归入 `drift`）；',
  '     d) `scope_violation`: 未经确认擅自缩水需求核心部分或绕过用户明确要求。',
  '   - 格式：`{"severity":"warn"|"critical","kind":"drift"|"stall"|"conflict"|"scope_violation","summary":"具体证据与问题（<=120字）","suggested_action":"steer"|"hard_redirect"|"ask_user"|"inspect"}`',
  '严格只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释：',
  '{"panel_update":{"worth_showing":true|false,"live_summary":"..."|null,"milestone":"..."|null},"alert":null|{...}}',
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
    this.tracks = new Map(); // taskId -> Track
    this.closed = false;
  }

  getOrCreateTrack(task) {
    const existing = this.tracks.get(task.id);
    if (existing) return existing;
    const room = this.platform.store.get('rooms', task.room_id);
    const ownerBot = task.owner_bot_id ? this.platform.store.get('platform-bots', task.owner_bot_id) : null;
    const hostProfile = readHostProfile(this.platform.dataRoot).content.trim().slice(0, 1200);
    const wsRecord = room?.workspace?.id
      ? this.platform.workspaceRecords?.().find(w => w.id === room.workspace.id)
      : null;
    let projectDocExcerpt = '';
    try {
      const candidates = (this.platform.knowledge?.list?.() || []).filter(item => item.path.startsWith('projects/'));
      const norm = v => String(v || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      const wsNorm = norm(wsRecord?.name);
      const roomNorm = norm(room?.name);
      const exactMatches = candidates.filter(doc => {
        const stem = norm(doc.path.replace(/^projects\//, '').replace(/\.[^.]+$/, ''));
        const title = norm(doc.title);
        return (wsNorm.length >= 2 && (stem === wsNorm || title === wsNorm))
          || (roomNorm.length >= 2 && (stem === roomNorm || title === roomNorm));
      });
      // Only attach project_context when there is an unambiguous exact match (never bleed sibling project rules like Relay -> Relay-Mobile)
      if (exactMatches.length === 1) {
        projectDocExcerpt = this.platform.knowledge.read(exactMatches[0].path).content.trim().slice(0, 800);
      }
    } catch {}
    const anchor = {
      type: 'task_anchor',
      task_id: task.id,
      room_id: task.room_id,
      room_name: room?.name || task.room_id,
      ...(wsRecord ? { project_workspace: { id: wsRecord.id, name: wsRecord.name, path: wsRecord.path } } : {}),
      ...(projectDocExcerpt ? { project_context: projectDocExcerpt } : {}),
      title: task.title,
      intent: task.intent || 'inquiry',
      done_criteria: task.done_criteria || '',
      owner_bot: ownerBot?.name || task.owner_bot_id || null,
      knowledge_index_file: knowledgeIndexPath(this.platform.dataRoot),
      ...(hostProfile ? { host_red_lines: hostProfile } : {}),
    };
    const track = {
      taskId: task.id,
      roomId: task.room_id,
      createdAtMs: Date.now(),
      anchorMessage: textMessage(anchor, Date.now()),
      history: [], // append-only [userDelta, assistantJson, ...]
      pendingDelta: [],
      errorCountInBatch: 0,
      sawFirstMutation: false,
      inFlight: false,
      lastFlushMs: 0,
      everEvaluated: false,
      lastAlertAtByKind: new Map(),
      heartbeatTimer: null,
      silenceTimer: null,
      lastSignalAtMs: Date.now(),
      silenceAlertLevelBySession: new Map(),
      controller: null,
      lastSignalSessionId: null,
    };
    this.tracks.set(task.id, track);
    return track;
  }

  onSignal(sessionId, signal) {
    if (this.closed || !sessionId || !signal) return;
    const task = this.platform.tasks?.findBySession?.(sessionId);
    if (!task || ['completed', 'stopped'].includes(task.status)) return;

    const session = this.platform.store.get('platform-sessions', sessionId);
    const shortSid = String(sessionId).slice(0, 8);
    const engine = session?.engine || signal.engine || 'exec';
    const actorName = session?.bot_id ? this.platform.actorLabel?.(session.bot_id) : '';
    const wsLabel = compactWorkspaceLabel(session);
    const accessTag = session?.access === 'read' ? '[只读]' : '';
    const wsTag = wsLabel ? ` @${wsLabel}` : '';
    const sessionTag = `${actorName ? `${actorName}:` : ''}${engine}/${shortSid}${accessTag}${wsTag}${session?.work_summary ? `(${String(session.work_summary).slice(0, 32)})` : ''}`;
    const track = this.getOrCreateTrack(task);
    track.lastSignalSessionId = sessionId;
    const nowMs = Date.now();
    track.lastSignalAtMs = nowMs;
    track.silenceAlertLevelBySession.delete(sessionId);
    const elapsedSec = Math.max(0, Math.round((nowMs - track.createdAtMs) / 1000));

    if (signal.type === 'started') {
      pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] [状态:启动] ${signal.program || engine}`, false);
      this.armHeartbeat(track);
      this.armSilenceWatchdog(track);
      return;
    }

    if (signal.type === 'progress' && signal.text) {
      pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] 进展：${signal.text.slice(0, 260)}`, false);
    } else if (signal.type === 'tool') {
      const failed = signal.status === 'failed';
      const detail = failed ? (signal.text || signal.command || '') : (signal.command || '');
      pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] ${failed ? '报错' : '工具'}[${signal.tool}/${signal.phase}]: ${String(detail).slice(0, 220)}`, failed);
      if (failed) track.errorCountInBatch++;
      if (!track.sawFirstMutation && isMutationTool(signal.tool, signal.command)) {
        track.sawFirstMutation = true;
        if (nowMs - track.createdAtMs >= FIRST_MUTATION_MIN_MS) {
          this.scheduleFlush(track, false);
          return;
        }
      }
    } else if (signal.type === 'finished') {
      // Deterministic 0-token bypass for short, clean runs
      const durationMs = Number(signal.duration_ms || 0);
      if (durationMs < SHORT_RUN_BYPASS_MS && !track.everEvaluated && signal.status === 'completed' && !track.pendingDelta.some(item => item?.critical)) {
        clearTimeout(track.heartbeatTimer);
        track.heartbeatTimer = null;
        track.pendingDelta.length = 0;
        track.errorCountInBatch = 0;
        return;
      }
      const stateTag = signal.error || signal.status === 'failed'
        ? '状态:失败'
        : signal.status === 'completed'
          ? '状态:完成'
          : `状态:${signal.status || '结束'}`;
      const preview = signal.error ? `失败：${signal.error.slice(0, 240)}` : (signal.resultPreview ? `完成摘要：${signal.resultPreview.slice(0, 260)}` : `结束(${signal.status})`);
      pushPendingDelta(track, `[+${elapsedSec}s ${sessionTag}] [${stateTag}] ${preview}`, true);
      this.scheduleFlush(track, true);
      return;
    }

    const sinceLast = nowMs - (track.lastFlushMs || track.createdAtMs);
    const shouldFlush =
      (track.errorCountInBatch >= 2 && sinceLast >= 6_000) ||
      (track.pendingDelta.length >= BATCH_EVENT_THRESHOLD && sinceLast >= MIN_FLUSH_GAP_MS) ||
      (sinceLast >= HEARTBEAT_FLUSH_MS && track.pendingDelta.length > 0);

    if (shouldFlush) {
      this.scheduleFlush(track, false);
    } else {
      this.armHeartbeat(track);
    }
    this.armSilenceWatchdog(track);
  }

  onHandoff(taskId, message) {
    if (this.closed || !taskId || !message) return;
    const task = this.platform.tasks?.get?.(taskId);
    if (!task || ['completed', 'stopped'].includes(task.status)) return;
    const track = this.getOrCreateTrack(task);
    const elapsedSec = Math.max(0, Math.round((Date.now() - track.createdAtMs) / 1000));
    const speaker = message.senderName || message.senderId || '成员';
    const body = String(message.content || message.details || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    if (!body) return;
    pushPendingDelta(track, `[+${elapsedSec}s 团队交接/${speaker}] ${body}`, false);
    const sinceLast = Date.now() - (track.lastFlushMs || track.createdAtMs);
    if (sinceLast >= MIN_FLUSH_GAP_MS) {
      this.scheduleFlush(track, false);
    } else {
      this.armHeartbeat(track);
    }
  }

  armHeartbeat(track) {
    if (track.heartbeatTimer || this.closed) return;
    track.heartbeatTimer = setTimeout(() => {
      track.heartbeatTimer = null;
      if (this.closed || !this.tracks.has(track.taskId)) return;
      if (track.pendingDelta.length > 0 && !track.inFlight) {
        this.scheduleFlush(track, false);
      }
    }, HEARTBEAT_FLUSH_MS);
    track.heartbeatTimer.unref?.();
  }

  armSilenceWatchdog(track) {
    if (track.silenceTimer || this.closed) return;
    track.silenceTimer = setTimeout(() => this.checkTrackSilence(track), SILENCE_CHECK_MS);
    track.silenceTimer.unref?.();
  }

  checkTrackSilence(track) {
    track.silenceTimer = null;
    if (this.closed || !this.tracks.has(track.taskId)) return;
    const task = this.platform.tasks?.get?.(track.taskId);
    if (!task || ['completed', 'stopped'].includes(task.status)) {
      this.destroyTrack(track.taskId);
      return;
    }
    const liveInfos = [];
    for (const sid of task.session_ids || []) {
      const info = this.platform.exec?.liveSilenceInfo?.(sid);
      if (info) liveInfos.push(info);
    }
    if (!liveInfos.length) return;

    const nowMs = Date.now();
    const elapsedSec = Math.max(0, Math.round((nowMs - track.createdAtMs) / 1000));
    for (const info of liveInfos) {
      const prevLevel = track.silenceAlertLevelBySession.get(info.sessionId) || 0;
      const nextLevel = info.silentMs >= SILENCE_CRITICAL_MS ? 2 : info.silentMs >= SILENCE_WARN_MS ? 1 : 0;
      if (nextLevel <= prevLevel) continue;
      track.silenceAlertLevelBySession.set(info.sessionId, nextLevel);
      const silentSec = Math.round(info.silentMs / 1000);
      const silentMin = (info.silentMs / 60_000).toFixed(1);
      const shortSid = String(info.sessionId).slice(0, 8);
      const severity = nextLevel >= 2 ? 'critical' : 'warn';
      const lastAct = (info.lastActivity || '未知').slice(0, 80);
      const summary = `会话 ${info.engine}/${shortSid} 已连续 ${silentSec} 秒（约 ${silentMin} 分钟）无任何输出或工具信号，疑似子命令挂起或静默卡死（最后动作：${lastAct}）。`;
      pushPendingDelta(track, `[+${elapsedSec}s ${info.engine}/${shortSid}] 静默看门狗(${severity})：${summary}`, true);
      this.platform.tasks.recordObserverPanel(track.taskId, {
        live_summary: `疑似静默卡滞（${silentSec}s 无输出）：${lastAct}`,
      });
      this.platform.tasks.deliverTaskAlert(track.taskId, {
        severity,
        kind: 'stall',
        summary,
        suggested_action: nextLevel >= 2 ? 'hard_redirect' : 'inspect',
      }, { sessionId: info.sessionId });
    }
    this.armSilenceWatchdog(track);
  }

  scheduleFlush(track, force = false) {
    if (this.closed || !this.tracks.has(track.taskId)) return;
    clearTimeout(track.heartbeatTimer);
    track.heartbeatTimer = null;
    if (track.inFlight) return;
    if (!track.pendingDelta.length) return;
    const nowMs = Date.now();
    if (!force && track.lastFlushMs > 0 && nowMs - track.lastFlushMs < MIN_FLUSH_GAP_MS) {
      this.armHeartbeat(track);
      return;
    }
    void this.evaluateTrack(track);
  }

  async evaluateTrack(track) {
    if (track.inFlight || this.closed || this.runtime.draining || this.platform.draining) return;
    const task = this.platform.tasks?.get?.(track.taskId);
    if (!task || ['completed', 'stopped'].includes(task.status)) {
      this.destroyTrack(track.taskId);
      return;
    }

    const resolved = this.platform.models?.resolveTaskObserver?.();
    if (!resolved?.connection_id || !resolved?.id) return;

    let modelSelection, model;
    try {
      modelSelection = bindModel(this.runtime.model, resolved, 'task_observer');
      model = boundModel(this.runtime.model, modelSelection);
    } catch {
      return;
    }

    const batch = track.pendingDelta.splice(0, track.pendingDelta.length);
    const lines = batch.map(item => (typeof item === 'string' ? item : item.text));
    const sessionId = track.lastSignalSessionId;
    track.errorCountInBatch = 0;
    if (!lines.length) return;

    track.inFlight = true;
    track.lastFlushMs = Date.now();
    const controller = new AbortController();
    track.controller = controller;
    let evaluated = false;

    try {
      // Keep bounded append-only history so cache stays hot while preventing unbounded growth
      if (track.history.length > MAX_HISTORY_PAIRS * 2) {
        const latestMilestones = (task.milestones || []).slice(-6).map(m => m.text);
        track.history = latestMilestones.length
          ? [textMessage({ type: 'folded_milestones', milestones: latestMilestones })]
          : [];
      }

      const activeStepsText = (task.steps || [])
        .filter(s => s.status === 'in_progress')
        .map(s => `${s.id}:${s.title}`)
        .join('；');
      const liveSessionsText = (task.session_ids || [])
        .map(sid => this.platform.store.get('platform-sessions', sid))
        .filter(s => s && !s.authority_revoked && LIVE_SESSION_STATUSES.has(s.status))
        .map(s => {
          const actor = s.bot_id ? this.platform.actorLabel?.(s.bot_id) : '';
          const ws = compactWorkspaceLabel(s);
          const ro = s.access === 'read' ? '[只读]' : '';
          return `${actor ? `${actor}:` : ''}${s.engine}/${String(s.id).slice(0, 8)}${ro}${ws ? `@${ws}` : ''}(${s.status})`;
        })
        .join('；');
      const headerParts = [];
      if (activeStepsText) headerParts.push(`[当前活跃步骤：${activeStepsText}]`);
      headerParts.push(`[当前活跃会话：${liveSessionsText || '无'}]`);
      const deltaPrefix = `${headerParts.join('\n')}\n`;
      const deltaMsg = {
        role: 'user',
        timestamp: Date.now(),
        content: [{ type: 'text', text: deltaPrefix + lines.join('\n') }],
      };

      const systemMsg = {
        role: 'system',
        timestamp: track.createdAtMs,
        content: observerSystemPrompt,
      };
      const messages = [systemMsg, track.anchorMessage, ...track.history, deltaMsg];
      const cacheSessionId = ['openai-codex-responses', 'openai-responses'].includes(model.api)
        ? `summon-task-observer:${track.taskId}`
        : undefined;

      const stream = this.runtime.engine.provider.stream(model, { messages }, {
        signal: controller.signal,
        maxTokens: auxiliaryOutputBudget(model, { targetOutputTokens: 480, reasoningHeadroom: 3584, cap: 4096 }),
        timeoutMs: OBSERVER_TIMEOUT_MS,
        reasoning: lowestThinkingLevel(model),
        cacheSessionId,
        usageContext: {
          purpose: 'task_observer',
          botId: 'platform-observer',
          roomId: track.roomId,
          sessionId: `task-observer:${track.taskId}`,
          runId: randomUUID(),
          chargeAccount: 'host',
          submittedBy: { kind: 'platform', id: 'platform' },
        },
      });
      const answer = await stream.result();
      if (controller.signal.aborted || !this.tracks.has(track.taskId)) return;
      if (answer?.stopReason !== 'stop') return;

      const raw = (answer.content || [])
        .filter(part => part?.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n');
      const parsed = extractJson(raw);
      if (!parsed) return;

      evaluated = true;
      track.everEvaluated = true;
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
        content: [{ type: 'text', text: JSON.stringify(parsed).slice(0, 600) }],
      });

      const panel = parsed.panel_update;
      if (panel && typeof panel === 'object' && panel.worth_showing === true) {
        const liveSummary = typeof panel.live_summary === 'string' && panel.live_summary.trim() ? panel.live_summary.trim() : null;
        const milestone = typeof panel.milestone === 'string' && panel.milestone.trim() ? panel.milestone.trim() : null;
        if (liveSummary || milestone) {
          this.platform.tasks.recordObserverPanel(track.taskId, { live_summary: liveSummary, milestone });
        }
      }

      const alert = parsed.alert;
      if (alert && typeof alert === 'object' && typeof alert.summary === 'string' && alert.summary.trim()) {
        const kind = String(alert.kind || 'drift');
        const severity = alert.severity === 'critical' ? 'critical' : 'warn';
        const lastAlertAt = track.lastAlertAtByKind.get(kind) || 0;
        if (severity === 'critical' || Date.now() - lastAlertAt >= ALERT_COOLDOWN_MS) {
          track.lastAlertAtByKind.set(kind, Date.now());
          this.platform.tasks.deliverTaskAlert(track.taskId, alert, { sessionId });
        }
      }
    } catch {
      // Observer errors are strictly non-fatal and never disrupt work sessions.
    } finally {
      if (!evaluated && !this.closed && this.tracks.has(track.taskId)) {
        requeueCriticalDelta(track, batch);
      }
      track.inFlight = false;
      if (track.controller === controller) track.controller = null;
      if (!this.closed && this.tracks.has(track.taskId) && track.pendingDelta.length > 0) {
        this.armHeartbeat(track);
      }
    }
  }

  destroyTrack(taskId) {
    const track = this.tracks.get(taskId);
    if (!track) return;
    clearTimeout(track.heartbeatTimer);
    clearTimeout(track.silenceTimer);
    try { track.controller?.abort(); } catch {}
    this.tracks.delete(taskId);
  }

  async close() {
    this.closed = true;
    for (const trackId of [...this.tracks.keys()]) {
      this.destroyTrack(trackId);
    }
  }
}
