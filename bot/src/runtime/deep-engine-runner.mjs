import { randomUUID } from 'node:crypto';
import { readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { resolveScopedBotInstructions } from '../../../capabilities/bot-management/service.mjs';
import { readRoomMemory } from '../../../capabilities/memory/store.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { wakeupRecords } from '../../../capabilities/platform/delivery.mjs';
import { terminal } from '../../../capabilities/platform/execution-records.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { formatRoomMessage } from '../context/projection.mjs';
import { botRef, now, recordKey, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';
import { compactActivityText } from './tool-activity.mjs';

const DETAILS_DELIMITER_RE = /\n?\s*<!--\s*SUMMON_DETAILS\s*-->\s*\n?/i;
const DIRECT_TEXT_MAX_CHARS = 600;
const DIRECT_TEXT_MAX_LINES = 10;
const FALLBACK_LEAD_MAX_CHARS = 420;
const ENGINE_TURN_TIMEOUT_MS = 10 * 60_000;

export function formatDeepReplyForRoom(rawOutput) {
  const cleaned = String(rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return { text: '', details: '' };

  // 1. Explicit delimiter from engine
  const split = cleaned.split(DETAILS_DELIMITER_RE);
  if (split.length >= 2) {
    const lead = split[0].trim();
    const rest = split.slice(1).join('\n\n').trim();
    if (lead && rest) {
      return {
        text: lead.length > 2400 ? `${lead.slice(0, 2399)}…` : lead,
        details: rest.slice(0, 64000),
      };
    }
  }

  // 2. Concise direct follow-up reply -> send directly in text without folding
  const lineCount = cleaned.split('\n').length;
  const hasStructuredHeadings = /(?:^|\n)#{1,3}\s+/.test(cleaned) || /(?:^|\n)\|.+\|\s*\n\|[-:\s|]+\|/.test(cleaned);
  if (cleaned.length <= DIRECT_TEXT_MAX_CHARS && lineCount <= DIRECT_TEXT_MAX_LINES && !hasStructuredHeadings) {
    return { text: cleaned, details: '' };
  }

  // 3. Long structured output without explicit delimiter -> deterministic anti-flood fold (zero LLM rewriting)
  const blocks = cleaned.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  const leadParts = [];
  let leadLen = 0;
  for (const block of blocks) {
    if (/^```|^\|/.test(block)) break;
    const stripped = block.replace(/^#{1,6}\s+/, '').trim();
    if (!stripped) continue;
    if (leadParts.length > 0 && leadLen + stripped.length > FALLBACK_LEAD_MAX_CHARS) break;
    leadParts.push(stripped.length > FALLBACK_LEAD_MAX_CHARS ? `${stripped.slice(0, FALLBACK_LEAD_MAX_CHARS - 1)}…` : stripped);
    leadLen += stripped.length;
    if (leadParts.length >= 2) break;
  }

  // Keep any trailing decision/question lines visible in front text so open questions are never hidden in details.
  const trailingBlock = blocks.length > 2 ? blocks.at(-1) : '';
  const questionLines = trailingBlock
    ? trailingBlock.split('\n').filter(line => /[？?]\s*$/.test(line.trim())).slice(0, 4)
    : [];
  if (questionLines.length) {
    const qText = questionLines.join('\n').trim();
    if (!leadParts.some(p => p.includes(qText))) {
      leadParts.push(qText);
    }
  }

  const lead = (leadParts.join('\n\n').trim() || cleaned.slice(0, 320).trim()) + '\n\n（完整结构化方案已默认折叠在下方明细中，点开可看全文）';
  return {
    text: lead.length > 2400 ? `${lead.slice(0, 2399)}…` : lead,
    details: cleaned.slice(0, 64000),
  };
}

function collectBatchResourceRefs(batch, msgById, room, includePins = false) {
  const refs = [];
  const seen = new Set();
  const addRef = ref => {
    if (!ref || typeof ref !== 'object') return;
    const k = ref.kind === 'workspace_file' ? `wf:${ref.workspace_id}:${ref.path}` : `${ref.kind}:${ref.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    refs.push(ref);
  };
  if (includePins && Array.isArray(room?.pins)) {
    for (const pin of room.pins) {
      if (pin?.kind === 'file' && pin.id) addRef({ kind: 'file', id: pin.id });
      else if (pin?.kind === 'workspace_file' && pin.workspace_id && pin.path) {
        addRef({ kind: 'workspace_file', workspace_id: pin.workspace_id, path: pin.path });
      }
    }
  }
  for (const route of batch) {
    const stored = msgById?.get?.(route.event_id);
    const atts = route.event?.attachments || stored?.attachments || [];
    for (const att of atts) {
      if (att?.id) addRef({ kind: 'file', id: att.id });
    }
    const msgRefs = route.event?.references || stored?.references || [];
    for (const ref of msgRefs) {
      if (ref?.kind === 'file' || ref?.kind === 'workspace_file') addRef(ref);
    }
  }
  return refs;
}

function formatHistoryLine(msg, currentUserName) {
  const ev = {
    id: msg.id,
    sequence: msg.sequence,
    author: msg.author || (msg.senderId === 'user' ? { kind: 'user', id: 'user' } : botRef(msg.senderId)),
    sender_name: msg.senderName,
    text: msg.content,
    details: msg.details,
  };
  return formatRoomMessage(ev, currentUserName, { includeDetails: true });
}

function buildFirstTurnPrompt({ bot, room, snapshot, projectMemory, currentUserName, batchText, hasWorkspace, roomWorkspaces = [] }) {
  const duty = bot.public_duty ? `核心职责：${bot.public_duty}` : '';
  // #13 & #15: Pass exact workspaceNames & workspacePaths expected by resolveScopedBotInstructions so current-project paths are NEVER stripped!
  const wsList = Array.isArray(roomWorkspaces) ? roomWorkspaces : [];
  const scoped = bot.instructions
    ? resolveScopedBotInstructions(bot.instructions, {
        roomName: room?.name || '',
        workspaceNames: wsList.map(w => w?.name || w?.id).filter(Boolean),
        workspacePaths: wsList.map(w => w?.path).filter(Boolean),
      })
    : { instructions: '' };
  const instructions = scoped.instructions ? `个人风格与指令：\n${scoped.instructions.slice(0, 2000)}` : '';
  const summaryText = snapshot.summary?.summary ? `【本群前期对话活体摘要】\n${snapshot.summary.summary}` : '';
  const recentMessages = (snapshot.messages || []).slice(-18).map(m => formatHistoryLine(m, currentUserName)).join('\n');
  const workspaceRule = hasWorkspace
    ? '当前群已挂载项目代码仓库（只读）。涉及源码架构、现状核查或改造方案时，请直接只读翻阅相关源码文件核实事实后再给出深度方案，严禁纸面空谈。'
    : '当前为纯方案讨论会话（只读环境），请基于上下文和工程第一性原理充分推演。';

  return [
    `你是工作群「${room.name || room.id}」里的成员「${bot.name}」，正在和 ${currentUserName || '用户'} 进行深度方案讨论。`,
    duty,
    instructions,
    '【硬边界与只读研究铁律】',
    `1. 当前是**硬只读深度研究与方案讨论模式**：严禁修改任何文件、严禁执行有副作用的写命令、严禁另开工程执行线或对外擅自做出范围承诺；所有工程改动仍归属原主对话与原 ADE 会话。${workspaceRule}`,
    `2. 像懂行的真实同事一样直接交流（称呼用户「${currentUserName && currentUserName !== '用户' ? currentUserName : '你'}」），给出证据、替代方案、分歧与未核实的缺口；把影响取舍的关键理由和分歧直接写进正文，技术明细可折叠。`,
    '3. 【输出防刷屏分层格式（必须遵守）】：',
    '   - 若本轮只是简短回应或追问（约 ≤500 字），直接输出正文即可；',
    '   - 若本轮输出较长的结构化方案、多方案对比表或完整设计稿：先写 3–6 行精炼核心结论、明确工程立场以及需要用户拍板的问题（**待拍板问题必须放在前面，绝不藏在折叠区**），随后独占一行写 `<!-- SUMMON_DETAILS -->`，再在下方展开完整结构化方案、详细推导、表格与源码依据（下方内容将在聊天窗中默认折叠，不刷屏）。',
    projectMemory ? `【本项目活规矩板（project_memory）】\n${projectMemory.slice(0, 4000)}` : '',
    summaryText,
    recentMessages ? `【本群近期公开对话】\n${recentMessages}` : '',
    `【本轮待回应消息】\n${batchText}`,
  ].filter(Boolean).join('\n\n');
}

function buildDeltaTurnPrompt({ deltaLines, batchText }) {
  return [
    '【自上一轮以来的群内新增消息】',
    deltaLines || batchText,
    '请沿用之前的只读方案讨论上下文继续深入回应（严禁修改文件；若为长篇结构化方案，仍用前 3–6 行结论+待拍板点 + 独占一行 `<!-- SUMMON_DETAILS -->` + 下方完整方案，避免刷屏）。',
  ].join('\n\n');
}

export class DeepEngineRunner {
  constructor({ platform, runtime, deepTrack, presence, ledger, emit, clean }) {
    this.platform = platform;
    this.runtime = runtime;
    this.deepTrack = deepTrack;
    this.presence = presence;
    this.ledger = ledger;
    this.emit = emit;
    this.clean = clean;
    this.active = new Map();       // recordKey(botId, roomId) -> entry
    this.bySessionId = new Map();  // sessionId -> entry
  }

  isActive(botId, roomId) {
    return this.active.has(recordKey(botId, roomId));
  }

  isActiveRoom(roomId) {
    for (const entry of this.active.values()) {
      if (entry.roomId === roomId) return true;
    }
    return false;
  }

  enqueue(inbox, bot, roomId, routes) {
    if (!routes?.length || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey(bot.id, roomId);
    if (this.active.has(key)) return;

    const controller = new AbortController();
    const entry = {
      key,
      botId: bot.id,
      roomId,
      controller,
      sessionId: null,
      callId: null,
      hasWorkspace: Boolean(this.platform.store.get('rooms', roomId)?.attached_workspaces?.length),
      settled: false,
      resolveOutcome: null,
      done: null,
    };
    this.active.set(key, entry);
    entry.done = this.runBatch(entry, inbox, bot, roomId, routes)
      .catch(error => {
        this.emit('deep_engine.error', {
          bot_id: bot.id,
          room_id: roomId,
          ...this.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        if (entry.sessionId && this.bySessionId.get(entry.sessionId) === entry) {
          this.bySessionId.delete(entry.sessionId);
        }
        if (this.active.get(key) === entry) this.active.delete(key);
        this.presence.clearLiveActivity(bot.id, roomId, ['thinking', 'tool', 'planned']);
        if (!this.runtime.closed && !this.runtime.draining) this.runtime.wake();
      });
  }

  onProgress(sessionId) {
    const entry = this.bySessionId.get(sessionId);
    if (!entry || entry.settled) return;
    const session = this.platform.executions?.record?.({ kind: 'session', id: sessionId });
    const raw = session?.live_progress;
    if (!raw) {
      this.presence.touchLiveActivity(entry.botId, entry.roomId);
      return;
    }
    const prefix = entry.hasWorkspace ? '正在结合源码推演方案：' : '正在深度推演方案：';
    const compact = compactActivityText(raw, 28);
    const text = compact ? `${prefix}${compact}` : (entry.hasWorkspace ? '正在结合源码深度推演方案' : '正在深度推演方案');
    this.presence.setLiveActivity(entry.botId, entry.roomId, { phase: 'thinking', text });
  }

  onSessionEvent(sessionId, callId, facts) {
    const entry = this.bySessionId.get(sessionId);
    if (!entry || entry.settled) return;
    if (entry.callId && callId && entry.callId !== callId) return;
    if (!facts?.status) return;
    if (terminal.has(facts.status) || (facts.status === 'unknown' && facts.safe_to_disconnect === true)) {
      entry.settled = true;
      entry.resolveOutcome?.(facts);
    }
  }

  async runBatch(entry, inbox, bot, roomId, batch) {
    const liveBot = this.platform.store.get('platform-bots', bot.id) || bot;
    const botWithInstructions = { ...liveBot, instructions: readBotInstructions(this.platform.dataRoot, liveBot) };
    const room = this.platform.room.room(roomId, bot.id);
    const hasWorkspace = Boolean(room?.attached_workspaces?.length);
    entry.hasWorkspace = hasWorkspace;
    // #10: Always pass bot.id to deepTrack.get so concurrent peer researchers never overwrite or read each other's sessions!
    const sticky = this.deepTrack.get(roomId, Date.now(), bot.id);
    const target = sticky?.lead_bot_id === bot.id && sticky?.backend === 'engine'
      ? sticky.target_snapshot
      : this.platform.models?.resolveDeepTrack?.(liveBot, { roomId, needsCodeInspection: hasWorkspace });

    if (!target || target.mode !== 'engine') {
      this.fallbackRoutes(inbox, bot, roomId, batch, target?.mode === 'chat' ? target : null, 'target_changed');
      return;
    }

    const beforePct = target.tank_id ? this.platform.models?.tankPercentFor?.(target.tank_id) : null;
    const currentUserName = userDisplayName(this.platform.dataRoot);
    const batchSeqs = batch.map(r => r.event?.sequence).filter(Number.isSafeInteger);
    const maxBatchSeq = batchSeqs.length ? Math.max(...batchSeqs) : 0;
    const latestEnd = Math.max(this.platform.room.observationEnd(roomId, bot.id), maxBatchSeq);
    const snapshot = this.platform.room.publicHistory(roomId, bot.id, latestEnd);
    const msgById = new Map((snapshot.messages || []).map(m => [m.id, m]));
    const batchLines = batch.map(route => {
      const stored = msgById.get(route.event_id);
      return stored
        ? formatHistoryLine(stored, currentUserName)
        : formatRoomMessage(route.event || {}, currentUserName, { includeDetails: true });
    }).join('\n');

    const baseStatus = hasWorkspace ? '正在结合源码深度推演方案' : '正在深度推演方案';
    this.presence.setLiveActivity(bot.id, roomId, { phase: 'thinking', text: baseStatus });

    let heartbeat = setInterval(() => {
      if (!entry.settled && !entry.controller.signal.aborted) {
        this.presence.touchLiveActivity(bot.id, roomId);
      }
    }, 20_000);
    heartbeat.unref?.();

    const actor = botRef(bot.id);
    const botVersion = liveBot.control?.control_version;
    const roomSpace = { kind: 'room', id: roomId };
    const execContext = {
      actor,
      execution_actor: actor,
      submitted_by: actor,
      controls: [{ target: actor, control_version: botVersion }],
      signal: entry.controller.signal,
      conversation: { id: keyOf('deep_engine', bot.id, roomId), kind: 'deep_engine', bot_id: bot.id, space: roomSpace },
      origin: { bot_id: bot.id, conversation_kind: 'deep_engine', event_ids: batch.map(r => r.event_id), space: roomSpace },
    };

    try {
      const existingSessionId = sticky?.engine_session_id || null;
      const existingSession = existingSessionId ? this.platform.executions.record({ kind: 'session', id: existingSessionId }) : null;
      // #10: Verify existingSession actually belongs to THIS bot before reusing!
      const canReuse = Boolean(
        existingSession &&
        (existingSession.bot_id === bot.id || existingSession.owner?.id === bot.id) &&
        existingSession.internal_deep_discuss === true &&
        existingSession.engine === target.engine_id &&
        existingSession.control?.state === 'active' &&
        !existingSession.authority_revoked &&
        existingSession.can_continue === true,
      );

      let outcomePromise;
      const armOutcomeWaiter = () => new Promise((resolveOutcome, rejectOutcome) => {
        entry.resolveOutcome = resolveOutcome;
        const timer = setTimeout(() => {
          if (!entry.settled) {
            entry.settled = true;
            rejectOutcome(runtimeFailure('deep_engine_timeout', 'Deep discussion engine timed out', 504));
          }
        }, ENGINE_TURN_TIMEOUT_MS);
        timer.unref?.();
        const onAbort = () => {
          clearTimeout(timer);
          if (!entry.settled) {
            entry.settled = true;
            rejectOutcome(entry.controller.signal.reason || runtimeFailure('execution_interrupted', 'Cancelled', 409));
          }
        };
        if (entry.controller.signal.aborted) onAbort();
        else entry.controller.signal.addEventListener('abort', onAbort, { once: true });
        const origResolve = resolveOutcome;
        entry.resolveOutcome = facts => {
          clearTimeout(timer);
          entry.controller.signal.removeEventListener('abort', onAbort);
          origResolve(facts);
        };
      });

      let activeSessionId = null;
      let immediateFacts = null;

      if (canReuse) {
        const syncedSeq = sticky?.synced_seq || 0;
        const deltaMsgs = (snapshot.messages || []).filter(m => Number.isSafeInteger(m.sequence) && m.sequence > syncedSeq);
        const deltaLines = deltaMsgs.map(m => formatHistoryLine(m, currentUserName)).join('\n');
        const prompt = buildDeltaTurnPrompt({ deltaLines, batchText: batchLines });
        const resourceRefs = collectBatchResourceRefs(batch, msgById, room, false);
        const { record: call } = this.platform.calls.begin('send_input', execContext);
        activeSessionId = existingSession.id;
        entry.sessionId = activeSessionId;
        entry.callId = call.id;
        this.bySessionId.set(activeSessionId, entry);
        outcomePromise = armOutcomeWaiter();
        const submitRes = await this.platform.executions.submit({
          target: { kind: 'session', id: activeSessionId },
          kind: 'next',
          input: prompt,
          ...(resourceRefs.length ? { resource_refs: resourceRefs } : {}),
        }, execContext, call);
        if (terminal.has(submitRes?.status)) immediateFacts = submitRes;
      } else {
        let projectMemory = '';
        try { projectMemory = readRoomMemory(this.platform.dataRoot, roomId)?.content || ''; } catch {}
        const roomWs = this.platform.roomWorkspaces?.(roomId)?.all || [];
        const prompt = buildFirstTurnPrompt({
          bot: botWithInstructions,
          room,
          snapshot,
          projectMemory,
          currentUserName,
          batchText: batchLines,
          hasWorkspace,
          roomWorkspaces: roomWs,
        });
        const resourceRefs = collectBatchResourceRefs(batch, msgById, room, true);
        const { record: call } = this.platform.calls.begin('open_session', execContext);
        activeSessionId = call.id;
        entry.sessionId = activeSessionId;
        entry.callId = call.id;
        this.bySessionId.set(activeSessionId, entry);
        outcomePromise = armOutcomeWaiter();
        const openRes = await this.platform.executions.open({
          engine: target.engine_id,
          tier: 'deep',
          access: 'read',
          sandbox: 'read-only',
          private_work: true,
          internal_deep_discuss: true,
          work_summary: hasWorkspace ? '结合源码深度推演方案' : '深度推演方案',
          input: {
            text: prompt,
            ...(target.model_id ? { model: target.model_id } : {}),
            ...(target.effort ? { effort: target.effort } : {}),
            sandbox: 'read-only',
            readOnly: true,
          },
          ...(resourceRefs.length ? { resource_refs: resourceRefs } : {}),
        }, execContext, call);
        const returnedId = openRes?.target?.id || openRes?.id || activeSessionId;
        if (returnedId !== activeSessionId) {
          this.bySessionId.delete(activeSessionId);
          activeSessionId = returnedId;
          entry.sessionId = activeSessionId;
          this.bySessionId.set(activeSessionId, entry);
        }
        this.deepTrack.updateEngineSession(roomId, { sessionId: activeSessionId, botId: bot.id });
        if (terminal.has(openRes?.status)) immediateFacts = openRes;
      }

      const facts = immediateFacts || await outcomePromise;
      if (entry.controller.signal.aborted) return;

      const outputText = typeof facts?.output === 'string'
        ? facts.output
        : (typeof facts?.output?.text === 'string' ? facts.output.text : '');
      const formatted = formatDeepReplyForRoom(outputText);

      if (facts?.status !== 'completed' || (!formatted.text && !formatted.details)) {
        const failCode = facts?.code || (facts?.status === 'stopped' ? 'execution_interrupted' : 'deep_engine_failed');
        if (failCode === 'execution_interrupted' || facts?.status === 'stopped') return;
        this.deepTrack.resetEngineSession(roomId, bot.id);
        if (['quota_exhausted', 'auth_expired', 'exec_timeout', 'deep_engine_failed'].includes(failCode)) {
          this.platform.models?.markDeepCooldown?.(target.candidate_key, failCode);
        }
        this.fallbackRoutes(inbox, bot, roomId, batch, target.fallback || null, failCode);
        return;
      }

      const originMsg = batch.find(r => r.event?.author?.kind === 'user')?.event_id || batch.at(-1)?.event_id || null;
      const isInternalResearchWork = batch.every(r => r.fast_read_work_kind === 'research');
      let sendReceipt = null;
      if (isInternalResearchWork && this.platform.tasks?.enqueueStewardEvent) {
        // #09: Research work-conversation findings return privately to THIS Bot's core main conversation instead of bypassing main with public room.send!
        const roomRec = this.platform.store?.get?.('rooms', roomId);
        if (roomRec) {
          this.platform.tasks.enqueueStewardEvent(roomRec, bot.id, {
            id: `research_findings:${roomId}:${bot.id}:${Date.now()}`,
            type: 'research.findings',
            session_id: activeSessionId,
            origin_message_id: originMsg,
            summary: formatted.text.slice(0, 600),
            ...(formatted.details ? { details: formatted.details.slice(0, 4000) } : {}),
            guidance: '只读深度研究已完成并传回证据、分歧与缺口；请由你的核心主对话结合群状态与用户原话决定公开发言、纠偏或后续行动。',
            revision: 1,
          });
          this.runtime?.wake?.();
        }
      } else {
        sendReceipt = this.platform.room.send(roomId, {
          text: formatted.text,
          ...(formatted.details ? { details: formatted.details } : {}),
          ...(originMsg ? { origin_message_id: originMsg } : {}),
        }, bot.id);
      }
      const sentSeq = sendReceipt?.message?.sequence;
      const newSyncedSeq = Math.max(maxBatchSeq, Number.isSafeInteger(sentSeq) ? sentSeq : 0);

      const processedEventIds = [];
      let maxPos = null;
      inbox.store.transaction(() => {
        for (const route of batch) {
          const live = inbox.store.getRecord(R.route, route.id);
          if (!live || live.state !== 'pending' || live.run_id) continue;
          inbox.store.putRecord(R.route, {
            ...live,
            state: 'processed',
            processed_at: now(),
            ...(sendReceipt?.message?.id ? { public_reply: sendReceipt.message.id } : {}),
          });
          processedEventIds.push(route.event_id);
          const seq = route.event?.sequence ?? 0;
          if (Number.isSafeInteger(seq) && (!maxPos || seq > maxPos.sequence)) {
            maxPos = { id: route.event_id, sequence: seq };
          }
        }
      });

      if (processedEventIds.length) {
        this.ledger.consumeDeliveries(inbox, processedEventIds);
        if (maxPos) {
          this.platform.deliveries.advanceObservationQuiet(bot.id, roomId, maxPos, processedEventIds);
          const base = this.platform.store.get(wakeupRecords, keyOf('room_base', bot.id, roomId));
          if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
            this.platform.deliveries.queueDueObservation(base);
          }
        }
      }

      this.deepTrack.updateEngineSession(roomId, { sessionId: activeSessionId, syncedSeq: newSyncedSeq, botId: bot.id });
      if (target.tank_id && Number.isFinite(beforePct)) {
        const afterPct = this.platform.models?.tankPercentFor?.(target.tank_id);
        if (Number.isFinite(afterPct)) {
          this.platform.models?.recordDeepBurn?.(target.tank_id, beforePct, afterPct);
        }
      }

      this.emit('deep_engine.completed', {
        bot_id: bot.id,
        room_id: roomId,
        session_id: activeSessionId,
        engine: target.engine_id,
        model: facts?.reported_model || target.model_id,
        effort: facts?.reported_effort || target.effort,
        reused: canReuse,
        folded: Boolean(formatted.details),
        message_id: sendReceipt?.message?.id || null,
      });
    } catch (error) {
      if (entry.controller.signal.aborted || ['execution_interrupted', 'bot_paused', 'updating', 'runtime_closed', 'cancelled'].includes(error?.code)) {
        return;
      }
      this.deepTrack.resetEngineSession(roomId, bot.id);
      if (target?.candidate_key) {
        this.platform.models?.markDeepCooldown?.(target.candidate_key, error?.code || 'launch_failed');
      }
      this.fallbackRoutes(inbox, bot, roomId, batch, target?.fallback || null, error?.code || 'deep_engine_error');
    } finally {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  fallbackRoutes(inbox, bot, roomId, batch, chatFallback, reason) {
    const canFallbackToChatDeep = Boolean(
      chatFallback && chatFallback.mode === 'chat' &&
      !this.platform.modelAccessBlocker(botRef(bot.id), chatFallback.connection_id),
    );
    if (canFallbackToChatDeep) {
      this.deepTrack.enter(roomId, bot.id, chatFallback);
    } else {
      this.deepTrack.exit(roomId, `engine_fallback_${reason}`, { onlyIfBotId: bot.id });
    }
    inbox.store.transaction(() => {
      for (const route of batch) {
        const live = inbox.store.getRecord(R.route, route.id);
        if (!live || live.state !== 'pending' || live.run_id) continue;
        inbox.store.putRecord(R.route, {
          ...live,
          fast_read_decision: 'main',
          fast_read_track: canFallbackToChatDeep ? 'deep' : 'normal',
          fast_read_deep_backend: canFallbackToChatDeep ? 'chat' : null,
        });
      }
    });
    this.emit('deep_engine.fallback', {
      bot_id: bot.id,
      room_id: roomId,
      reason,
      next_track: canFallbackToChatDeep ? 'chat_deep' : 'normal',
    });
  }

  async stopEntry(entry, reason = 'execution_interrupted') {
    if (!entry) return;
    entry.controller.abort(runtimeFailure(reason, 'Deep discussion session stopped', 409));
    if (entry.sessionId) {
      try {
        const actor = botRef(entry.botId);
        const { record: call } = this.platform.calls.begin('stop_session', { actor });
        await this.platform.executions.stop(
          { target: { kind: 'session', id: entry.sessionId }, scope: 'target' },
          { actor },
          call,
          { suppressReceipt: true, suppressWake: true },
        );
      } catch {}
    }
    await Promise.allSettled([entry.done]);
  }

  stopBot(botId) {
    this.deepTrack.clearBot(botId);
    const list = [...this.active.values()].filter(e => e.botId === botId);
    return Promise.allSettled(list.map(e => this.stopEntry(e, 'bot_paused')));
  }

  stopRoom(roomId) {
    this.deepTrack.clearRoom(roomId);
    const list = [...this.active.values()].filter(e => e.roomId === roomId);
    return Promise.allSettled(list.map(e => this.stopEntry(e, 'execution_interrupted')));
  }

  close() {
    this.deepTrack.clearAll();
    const list = [...this.active.values()];
    return Promise.allSettled(list.map(e => this.stopEntry(e, 'runtime_closed')));
  }
}
