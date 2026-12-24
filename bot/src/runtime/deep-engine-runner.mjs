import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { resolveScopedBotInstructions } from '../../../capabilities/bot-management/service.mjs';
import { summarizeMemoryCatalog } from '../../../capabilities/memory/store.mjs';
import { knowledgeIndexPath } from '../../../capabilities/knowledge/service.mjs';
import { roomHasInspectableAttachedWorkspace } from '../../../capabilities/models/service.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { wakeupRecords } from '../../../capabilities/platform/delivery.mjs';
import { terminal } from '../../../capabilities/platform/execution-records.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { formatRoomMessage } from '../context/projection.mjs';
import { botRef, now, recordKey, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';
import { compactActivityText } from './tool-activity.mjs';

const DETAILS_DELIMITER_RE = /\n?\s*<!--\s*SUMMON_DETAILS\s*-->\s*\n?/i;
// D6: Zero total wall-clock cap! Only abort on prolonged zero real work-activity stall (exec.liveSilenceInfo).
const ENGINE_IDLE_STALL_MS = 10 * 60_000;
const ENGINE_STARTUP_TIMEOUT_MS = 3 * 60_000;
const ENGINE_STALL_POLL_MS = 15_000;

export function formatDeepReplyForRoom(rawOutput) {
  const cleaned = String(rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return { text: '', details: '' };
  const split = cleaned.split(DETAILS_DELIMITER_RE);
  if (split.length >= 2) {
    const lead = split[0].trim();
    const rest = split.slice(1).join('\n\n').trim();
    if (lead && rest) {
      return { text: lead, details: rest };
    }
  }
  return {
    text: cleaned,
    details: '',
  };
}

function isSelfDevWorkspaceList(roomWorkspaces = []) {
  return (Array.isArray(roomWorkspaces) ? roomWorkspaces : []).some(ws => {
    const p = String(ws?.path || '').replace(/\\/g, '/').toLowerCase();
    return p.endsWith('/relay-bot') || p.endsWith('/summon-bot') || p.includes('/summon-runtime');
  });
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

function formatCatalogBlock(title, catalog) {
  if (!catalog?.exists) return '';
  const sections = (catalog.sections || [])
    .map(sec => `- ${sec.title}（${sec.entry_count}条）：${sec.topics?.length ? sec.topics.map(t => `[${t}]`).join(', ') : '(无主题槽位)'}`)
    .join('\n');
  return [
    `【${title}（目录索引，需查原文请直接读取完整文件）】`,
    `文件路径：${catalog.file_path}（共 ${catalog.entry_count} 条，${catalog.size} 字节）`,
    sections,
  ].filter(Boolean).join('\n');
}

function buildFirstTurnPrompt({ bot, room, snapshot, projectMemoryCatalog, hostExperienceCatalog, knowledgeIndexFile, currentUserName, batchText, hasWorkspace, roomWorkspaces = [] }) {
  const duty = bot.public_duty ? `核心职责：${bot.public_duty}` : '';
  const wsList = Array.isArray(roomWorkspaces) ? roomWorkspaces : [];
  const selfDevRoom = isSelfDevWorkspaceList(wsList);
  const scoped = bot.instructions
    ? resolveScopedBotInstructions(bot.instructions, {
        roomName: room?.name || '',
        workspaceNames: wsList.map(w => w?.name || w?.id).filter(Boolean),
        workspacePaths: wsList.map(w => w?.path).filter(Boolean),
      })
    : { instructions: '' };
  const instructions = scoped.instructions ? `个人专业指令：\n${scoped.instructions}` : '';
  const summaryMeta = Number.isSafeInteger(snapshot.summary?.sequence)
    ? `（覆盖至消息序号 #${snapshot.summary.sequence}；完整原始记录可查群历史）`
    : '';
  const summaryText = snapshot.summary?.summary ? `【本群前期对话活体摘要${summaryMeta}】\n${snapshot.summary.summary}` : '';
  const recentMessages = (snapshot.messages || []).slice(-18).map(m => formatHistoryLine(m, currentUserName)).join('\n');
  const workspaceRule = hasWorkspace
    ? '当前群已挂载非空项目代码/资料目录（直接位于真实工作区，只读参考）。若当前问题涉及本项目源码或本地资料，可直接翻阅相关文件核实事实并给出源码路径/符号依据；若当前问题主要属于外部互联网资料查询或外部生态调研，请优先联网取证并保留可靠来源链接，勿把外部查询硬转成本地仓库考古；严禁修改、删除或污染正式项目仓；如需写临时脚本算数值、拆依赖或跑探针，请自行使用临时目录并在需要时清理，勿在正式仓库残留改动。'
    : '当前无待查代码文件（独立研究环境），请基于上下文、已挂载原件、必要的联网取证与第一性原理深入推演；需要临时脚本验算时可自行编写运行。';
  const runtimeIsolationRule = selfDevRoom
    ? ''
    : '严禁读取、搜索或引用 Summon 宿主机自身安装目录（如 `summon-runtime`、`deployment.json`、`vault.enc`）内的任何源码或路径，也严禁把宿主内部运行报错当作当前业务项目故障。';

  return [
    `你是工作群「${room.name || room.id}」里成员「${bot.name}」的**内部专项研究助手**。你的结论将私下回传给「${bot.name}」的核心主对话，由核心主对话统一结合群状态与平台工具决定公开发言、提案或派工（你不会直接对群公开广播，无需写寒暄或称呼开场）。`,
    duty,
    instructions,
    '【硬边界与研究纪律】',
    `1. 当前是**项目仓只读研究会话**：严禁修改、删除或污染任何正式项目仓或群共享资料中的文件，也严禁另开工程执行线；可自由编写并运行只读排查/验算脚本。${workspaceRule}`,
    runtimeIsolationRule ? `2. **边界隔离**：${runtimeIsolationRule}` : '',
    `${runtimeIsolationRule ? '3' : '2'}. **交卷结构（面向核心主对话）**：简洁直给四部分——① 已核实事实与原件/代码依据（写明路径或原话）；② 关键权衡与替代方案对比；③ 隐蔽风险、盲区或未核实缺口；④ 给主对话的明确立场与建议下一步。`,
    formatCatalogBlock('本项目活规矩板（project_memory）', projectMemoryCatalog),
    formatCatalogBlock('本机跨项目活经验（host_experience）', hostExperienceCatalog),
    knowledgeIndexFile ? `【共享知识库索引文件】${knowledgeIndexFile}（按需直接读取全文）` : '',
    summaryText,
    recentMessages ? `【本群近期公开对话】\n${recentMessages}` : '',
    `【本轮研究议题与触发消息】\n${batchText}`,
  ].filter(Boolean).join('\n\n');
}

function buildDeltaTurnPrompt({ deltaLines, batchText }) {
  return [
    '【自上一轮研究以来的群内新增消息】',
    deltaLines || batchText,
    '请沿用此前的研究上下文继续补充核查与判断（严禁修改正式项目仓；直接按“已核实事实 / 权衡替代 / 风险盲区 / 给主对话建议”交卷回传核心主对话）。',
  ].join('\n\n');
}

function resolveEngineBatch(runner, entry, bot, roomId) {
  const liveBot = runner.platform.store.get('platform-bots', bot.id) || bot;
  const botWithInstructions = { ...liveBot, instructions: readBotInstructions(runner.platform.dataRoot, liveBot) };
  const room = runner.platform.room.room(roomId, bot.id);
  const hasWorkspace = roomHasInspectableAttachedWorkspace(runner.platform, roomId);
  entry.hasWorkspace = hasWorkspace;
  // #10: Always pass bot.id to deepTrack.get so concurrent peer researchers never overwrite or read each other's sessions!
  const sticky = runner.deepTrack.get(roomId, Date.now(), bot.id);
  const stickySnap = sticky?.lead_bot_id === bot.id && sticky?.backend === 'engine' ? sticky.target_snapshot : null;
  const stickyUsable = Boolean(
    stickySnap && runner.platform.models?.canReuseStickyDeepTarget?.(stickySnap, { roomId }),
  );
  const target = stickyUsable
    ? stickySnap
    : runner.platform.models?.resolveDeepTrack?.(liveBot, { roomId, hasWorkspace, needsCodeInspection: false, allowEngine: true });
  return { liveBot, botWithInstructions, room, hasWorkspace, sticky, target };
}

function readEngineBatch({ runner, bot, roomId, batch, target }) {
  const beforePct = target.tank_id ? runner.platform.models?.tankPercentFor?.(target.tank_id) : null;
  const currentUserName = userDisplayName(runner.platform.dataRoot);
  const batchSeqs = batch.map(r => r.event?.sequence).filter(Number.isSafeInteger);
  const maxBatchSeq = batchSeqs.length ? Math.max(...batchSeqs) : 0;
  const latestEnd = Math.max(runner.platform.room.observationEnd(roomId, bot.id), maxBatchSeq);
  const snapshot = runner.platform.room.publicHistory(roomId, bot.id, latestEnd);
  const msgById = new Map((snapshot.messages || []).map(m => [m.id, m]));
  const batchLines = batch.map(route => {
    const stored = msgById.get(route.event_id);
    return stored
      ? formatHistoryLine(stored, currentUserName)
      : formatRoomMessage(route.event || {}, currentUserName, { includeDetails: true });
  }).join('\n');
  return { beforePct, currentUserName, maxBatchSeq, snapshot, msgById, batchLines };
}

function startEngineHeartbeat({ runner, entry, bot, roomId, hasWorkspace }) {
  const baseStatus = hasWorkspace ? '正在只读研判源码与方案' : '正在深度研究方案';
  runner.presence.setLiveActivity(bot.id, roomId, { phase: 'thinking', text: baseStatus, internal_deep_discuss: true });

  const heartbeat = setInterval(() => {
    if (!entry.settled && !entry.controller.signal.aborted) {
      runner.presence.touchLiveActivity(bot.id, roomId);
    }
  }, 20_000);
  heartbeat.unref?.();
  return heartbeat;
}

function createEngineExecutionContext({ entry, bot, roomId, batch, liveBot }) {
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
  return execContext;
}

function selectReusableSession({ runner, bot, roomId, batch, sticky, target, msgById }) {
  const liveTasks = (runner.platform.tasks?.rawForRoom?.(roomId) || []).filter(t => ['active', 'waiting'].includes(t.status));
  const batchTaskId = batch.map(r => r.event?.task_id || msgById.get(r.event_id)?.taskId).find(Boolean) || null;
  const linkedTask = (batchTaskId ? liveTasks.find(t => t.id === batchTaskId) : null)
    || (liveTasks.length === 1 ? liveTasks[0] : null);
  const linkedTaskId = linkedTask?.id || null;
  const linkedGoalRev = linkedTask?.goal_revision || 1;

  const existingSessionId = sticky?.engine_session_id || null;
  const existingSession = existingSessionId ? runner.platform.executions.record({ kind: 'session', id: existingSessionId }) : null;
  const prevModelId = existingSession?.effective_model || sticky?.target_snapshot?.model_id || null;
  const sameModel = !target.model_id || !prevModelId || prevModelId === target.model_id;
  // #10 & #04: Verify existingSession belongs to THIS bot, matches task_id + goal_revision, AND same model (effort downgrades pass explicitly on send_input)!
  const canReuse = Boolean(
    existingSession &&
    (existingSession.bot_id === bot.id || existingSession.owner?.id === bot.id) &&
    existingSession.internal_deep_discuss === true &&
    existingSession.engine === target.engine_id &&
    sameModel &&
    existingSession.control?.state === 'active' &&
    !existingSession.authority_revoked &&
    existingSession.can_continue === true &&
    (existingSession.task_id || null) === linkedTaskId &&
    (existingSession.goal_revision || 1) === linkedGoalRev,
  );
  return { linkedTask, linkedTaskId, linkedGoalRev, existingSession, canReuse };
}

function armOutcomeWaiter(runner, entry) {
  let cleanup = () => {};
  const waitStartedMs = Date.now();
  let missingExecSinceMs = 0;
  const promise = new Promise((resolveOutcome, rejectOutcome) => {
    const poll = setInterval(() => {
      if (entry.settled || entry.controller.signal.aborted) {
        cleanup();
        return;
      }
      const nowMs = Date.now();
      const exec = runner.platform.exec;
      const sid = entry.sessionId;
      if (!sid) {
        if (nowMs - waitStartedMs >= ENGINE_STARTUP_TIMEOUT_MS) {
          cleanup();
          entry.settled = true;
          rejectOutcome(runtimeFailure('deep_engine_startup_timeout', 'Deep discussion engine failed to launch in time', 504));
        }
        return;
      }
      // Reuses exec-runner's real work-activity clock (live.lastSignalAtMs):
      // immune to 20s UI heartbeat and silent_heartbeat pings; pauses automatically when waiting for user input (live.pending).
      const silence = exec?.liveSilenceInfo?.(sid) || null;
      if (silence) {
        missingExecSinceMs = 0;
        if (silence.silentMs >= ENGINE_IDLE_STALL_MS) {
          cleanup();
          entry.settled = true;
          rejectOutcome(runtimeFailure(
            'deep_engine_idle_stall',
            `Deep discussion engine produced no real work activity for ${Math.round(silence.silentMs / 60_000)}m`,
            504,
          ));
        }
        return;
      }
      // If running with pending input, wait patiently (do not count user-wait time as stall).
      const liveProc = exec?.running?.get?.(sid);
      if (liveProc && !liveProc.settled) {
        missingExecSinceMs = 0;
        return;
      }
      if (exec?.starting?.has?.(sid)) {
        if (nowMs - waitStartedMs >= ENGINE_STARTUP_TIMEOUT_MS) {
          cleanup();
          entry.settled = true;
          rejectOutcome(runtimeFailure('deep_engine_startup_timeout', 'Deep discussion engine stalled during startup', 504));
        }
        return;
      }
      // Not in running/starting: check ONLY the operation belonging to THIS turn's callId (never read a prior turn's op on reused sessions!).
      const ops = typeof exec?.operations === 'function' ? (exec.operations(sid) || []) : [];
      const matchingOp = entry.callId
        ? ops.find(o => o?.call_id === entry.callId)
        : ops.at(-1);
      if (matchingOp && terminal.has(matchingOp.status)) {
        cleanup();
        entry.settled = true;
        resolveOutcome(exec.factsFor(matchingOp));
        return;
      }
      if (!missingExecSinceMs) missingExecSinceMs = nowMs;
      if (nowMs - missingExecSinceMs >= ENGINE_STARTUP_TIMEOUT_MS) {
        cleanup();
        entry.settled = true;
        rejectOutcome(runtimeFailure('deep_engine_idle_stall', 'Deep discussion engine process disappeared without settling', 504));
      }
    }, ENGINE_STALL_POLL_MS);
    poll.unref?.();
    const onAbort = () => {
      cleanup();
      if (!entry.settled) {
        entry.settled = true;
        rejectOutcome(entry.controller.signal.reason || runtimeFailure('execution_interrupted', 'Cancelled', 409));
      }
    };
    cleanup = () => {
      clearInterval(poll);
      entry.controller.signal.removeEventListener('abort', onAbort);
    };
    if (entry.controller.signal.aborted) onAbort();
    else entry.controller.signal.addEventListener('abort', onAbort, { once: true });
    entry.resolveOutcome = facts => {
      cleanup();
      resolveOutcome(facts);
    };
  });
  // Guard against unhandledRejection if open()/submit() throws or returns immediateFacts while aborted concurrently.
  promise.catch(() => {});
  entry.cleanupWaiter = () => {
    cleanup();
    entry.settled = true;
  };
  return promise;
}

function prepareFollowUp({ runner, batch, room, sticky, currentUserName, snapshot, msgById, batchLines, execContext }) {
  const syncedSeq = sticky?.synced_seq || 0;
  const deltaMsgs = (snapshot.messages || []).filter(m => Number.isSafeInteger(m.sequence) && m.sequence > syncedSeq);
  const deltaLines = deltaMsgs.map(m => formatHistoryLine(m, currentUserName)).join('\n');
  const prompt = buildDeltaTurnPrompt({ deltaLines, batchText: batchLines });
  const resourceRefs = collectBatchResourceRefs(batch, msgById, room, false);
  const { record: call } = runner.platform.calls.begin('send_input', execContext);
  return { prompt, resourceRefs, call };
}

function prepareFirstTurn({ runner, roomId, batch, botWithInstructions, room, hasWorkspace, currentUserName, snapshot, msgById,
  batchLines, execContext }) {
  const projectMemoryCatalog = summarizeMemoryCatalog(runner.platform.dataRoot, 'room', { roomId });
  const hostExperienceCatalog = summarizeMemoryCatalog(runner.platform.dataRoot, 'host_experience');
  const knowledgeIndexFile = knowledgeIndexPath(runner.platform.dataRoot);
  const roomWs = runner.platform.roomWorkspaces?.(roomId)?.all || [];
  const prompt = buildFirstTurnPrompt({
    bot: botWithInstructions,
    room,
    snapshot,
    projectMemoryCatalog,
    hostExperienceCatalog,
    knowledgeIndexFile,
    currentUserName,
    batchText: batchLines,
    hasWorkspace,
    roomWorkspaces: roomWs,
  });
  const resourceRefs = collectBatchResourceRefs(batch, msgById, room, true);
  const { record: call } = runner.platform.calls.begin('open_session', execContext);
  return { prompt, resourceRefs, call };
}

function openResearchSession({ runner, hasWorkspace, target, execContext, linkedTask, linkedGoalRev, prompt, resourceRefs, call }) {
  const originSpace = execContext?.origin?.space || execContext?.conversation?.space || null;
  const originRoomRec = originSpace?.kind === 'room' ? runner.platform.store?.get?.('rooms', originSpace.id) : null;
  const isPrivateSpace = Boolean(execContext?.session?.private_work || originRoomRec?.mode === 'direct');
  return runner.platform.executions.open({
    engine: target.engine_id,
    tier: 'deep',
    access: 'read',
    delivery_mode: 'silent',
    ...(isPrivateSpace ? { private_work: true } : {}),
    internal_deep_discuss: true,
    ...(linkedTask ? { task_id: linkedTask.id, goal_revision: linkedGoalRev } : {}),
    work_summary: hasWorkspace ? '只读源码深度研究' : '专项深度研究',
    input: {
      text: prompt,
      ...(target.model_id ? { model: target.model_id } : {}),
      ...(target.effort ? { effort: target.effort } : {}),
    },
    ...(resourceRefs.length ? { resource_refs: resourceRefs } : {}),
  }, execContext, call);
}

function trackOpenedSession({ runner, entry, bot, roomId, activeSessionId, openRes }) {
  const returnedId = openRes?.target?.id || openRes?.id || activeSessionId;
  if (returnedId !== activeSessionId) {
    runner.bySessionId.delete(activeSessionId);
    activeSessionId = returnedId;
    entry.sessionId = activeSessionId;
    runner.bySessionId.set(activeSessionId, entry);
  }
  runner.deepTrack.updateEngineSession(roomId, { sessionId: activeSessionId, botId: bot.id });
  return activeSessionId;
}

function handleFailedTurn({ runner, inbox, bot, roomId, batch, target, facts }) {
  const explicitCode = typeof facts?.code === 'string' && facts.code.trim() ? facts.code.trim() : null;
  const failCode = explicitCode || (facts?.status === 'stopped' ? 'execution_interrupted' : 'deep_engine_failed');
  if (failCode === 'execution_interrupted' || facts?.status === 'stopped') {
    // Explicitly settle/discard stopped routes so a user-stopped deep-research batch NEVER stays pending and re-dispatches!
    runner.deepTrack.resetEngineSession(roomId, bot.id);
    try { runner.ledger?.discard?.(inbox, batch, 'stopped'); } catch {}
    return;
  }
  runner.deepTrack.resetEngineSession(roomId, bot.id);
  // Only cooldown engine on EXPLICIT engine-level faults — never blacklist the whole engine on empty output or generic single-turn failure!
  if (explicitCode && ['quota_exhausted', 'auth_expired', 'engine_unavailable', 'spawn_failed'].includes(explicitCode)) {
    runner.platform.models?.markDeepCooldown?.(target.candidate_key, explicitCode);
  }
  runner.fallbackRoutes(inbox, bot, roomId, batch, target.fallback || null, failCode);
  return;
}

const ENGINE_COOLDOWN_ERROR_CODES = new Set([
  'quota_exhausted',
  'auth_expired',
  'engine_unavailable',
  'engine_uninstalled',
  'spawn_failed',
  'bridge_crashed',
  'deep_engine_failed',
  'deep_engine_startup_timeout',
]);

async function handleLaunchError({ runner, entry, inbox, bot, roomId, batch, target, error }) {
  const abortCode = error?.code || entry.controller.signal.reason?.code || null;
  if (entry.controller.signal.aborted || ['execution_interrupted', 'bot_paused', 'updating', 'runtime_closed', 'cancelled'].includes(abortCode)) {
    if (['execution_interrupted', 'bot_paused', 'cancelled'].includes(abortCode)) {
      try { runner.ledger?.discard?.(inbox, batch, 'stopped'); } catch {}
    }
    return;
  }
  // Always kill the entire subprocess tree BEFORE releasing routes or falling back.
  if (entry.sessionId) {
    const liveSess = runner.platform.executions?.record?.({ kind: 'session', id: entry.sessionId });
    const execRunning = Boolean(runner.platform.exec?.running?.has?.(entry.sessionId) || runner.platform.exec?.starting?.has?.(entry.sessionId));
    if (execRunning || (liveSess && !terminal.has(liveSess.status))) {
      try {
        const actor = botRef(entry.botId);
        const { record: stopCall } = runner.platform.calls.begin('stop_session', { actor });
        await runner.platform.executions.stop(
          { target: { kind: 'session', id: entry.sessionId }, scope: 'target_and_owned_calls' },
          { actor },
          stopCall,
          { suppressReceipt: true, suppressWake: true },
        );
      } catch {}
    }
  }
  if (entry.controller.signal.aborted) return;
  runner.deepTrack.resetEngineSession(roomId, bot.id);
  // Only cooldown the entire engine on genuine engine-level failures (auth/quota/unavailable/crash),
  // NEVER on local argument, permission, workspace, or single-turn idle-stall errors!
  if (target?.candidate_key && abortCode && ENGINE_COOLDOWN_ERROR_CODES.has(abortCode)) {
    runner.platform.models?.markDeepCooldown?.(target.candidate_key, abortCode, 15 * 60_000);
  }
  runner.fallbackRoutes(inbox, bot, roomId, batch, target?.fallback || null, abortCode || 'deep_engine_error');
}

function parseEngineOutcome(facts) {
  const outputObj = facts?.output && typeof facts.output === 'object' && !Array.isArray(facts.output) ? facts.output : null;
  const spilledOutputFile = typeof outputObj?.output_file === 'string' && outputObj.output_file.trim()
    ? outputObj.output_file.trim()
    : null;
  const outputText = typeof facts?.output === 'string'
    ? facts.output
    : (typeof outputObj?.text === 'string' ? outputObj.text : '');
  const formatted = formatDeepReplyForRoom(outputText);
  const hasValidOutput = Boolean(spilledOutputFile || formatted.text || formatted.details);
  return { outputObj, spilledOutputFile, formatted, hasValidOutput };
}

function publishResearch({ runner, bot, roomId, batch, linkedTaskId, linkedGoalRev, activeSessionId, outputObj, spilledOutputFile,
  formatted }) {
  const originMsg = batch.find(r => r.event?.author?.kind === 'user')?.event_id || batch.at(-1)?.event_id || null;
  // All deep_engine research findings return privately to THIS Bot's core main conversation (never bypass main with direct room.send).
  const roomRec = runner.platform.store?.get?.('rooms', roomId);
  if (roomRec && runner.platform.tasks?.enqueueStewardEvent) {
    const matterKey = batch.find(r => r.fast_read_matter_key)?.fast_read_matter_key || 'default';
    const fullFindings = formatted.details
      ? `${formatted.text}\n\n${formatted.details}`
      : formatted.text;
    let findingsFile = spilledOutputFile;
    let findingsTotalChars = outputObj?.total_chars ?? fullFindings.length;
    let findingsTotalLines = outputObj?.total_lines ?? null;
    if (!findingsFile && fullFindings.length > 24_000 && runner.platform?.dataRoot) {
      try {
        const dir = join(runner.platform.dataRoot, 'capabilities', 'tool-spills');
        mkdirSync(dir, { recursive: true });
        const targetFile = join(dir, `research-findings-${String(activeSessionId || Date.now()).replace(/[^A-Za-z0-9._-]/g, '_')}-${Date.now()}.md`);
        writeFileSync(targetFile, fullFindings, 'utf8');
        findingsFile = targetFile;
      } catch {}
    }
    runner.platform.tasks.enqueueStewardEvent(roomRec, bot.id, {
      id: `research_findings:${roomId}:${bot.id}:${Date.now()}`,
      type: 'research.findings',
      matter_key: matterKey,
      session_id: activeSessionId,
      origin_message_id: originMsg,
      ...(linkedTaskId ? { task_id: linkedTaskId, goal_revision: linkedGoalRev } : {}),
      ...(findingsFile ? {
        findings_file: findingsFile,
        findings_total_chars: findingsTotalChars,
        ...(findingsTotalLines != null ? { findings_total_lines: findingsTotalLines } : {}),
        ...(Array.isArray(outputObj?.artifacts) && outputObj.artifacts.length ? { artifacts: outputObj.artifacts } : {}),
        summary: outputObj?.note || `完整研究报告（共 ${findingsTotalChars} 字符）已无损写入文件：${findingsFile}，请使用 read 或 exec 读取全文。`,
      } : {
        summary: formatted.text,
        ...(formatted.details ? { details: formatted.details } : {}),
        ...(Array.isArray(outputObj?.artifacts) && outputObj.artifacts.length ? { artifacts: outputObj.artifacts } : {}),
      }),
      guidance: '只读深度研究已完成并传回证据、权衡与缺口；请由你的核心主对话结合群状态、用户原话与平台工具决定公开发言、提案、纠偏或派工。',
      revision: 1,
    });
    runner.runtime?.wake?.();
  }
  return roomRec;
}

function settleEngineBatch({ runner, inbox, bot, roomId, batch, target, beforePct, maxBatchSeq, canReuse, activeSessionId, facts,
  formatted, roomRec }) {
  const newSyncedSeq = maxBatchSeq;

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
      });
      processedEventIds.push(route.event_id);
      const seq = route.event?.sequence ?? 0;
      if (Number.isSafeInteger(seq) && (!maxPos || seq > maxPos.sequence)) {
        maxPos = { id: route.event_id, sequence: seq };
      }
    }
  });

  if (processedEventIds.length) {
    runner.ledger.consumeDeliveries(inbox, processedEventIds);
    if (maxPos) {
      runner.platform.deliveries.advanceObservationQuiet(bot.id, roomId, maxPos, processedEventIds);
      const base = runner.platform.store.get(wakeupRecords, keyOf('room_base', bot.id, roomId));
      if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
        runner.platform.deliveries.queueDueObservation(base);
      }
    }
  }

  runner.deepTrack.updateEngineSession(roomId, { sessionId: activeSessionId, syncedSeq: newSyncedSeq, botId: bot.id });
  if (target.tank_id && Number.isFinite(beforePct)) {
    const afterPct = runner.platform.models?.tankPercentFor?.(target.tank_id);
    if (Number.isFinite(afterPct)) {
      runner.platform.models?.recordDeepBurn?.(target.tank_id, beforePct, afterPct);
    }
  }

  runner.emit('deep_engine.completed', {
    bot_id: bot.id,
    room_id: roomId,
    session_id: activeSessionId,
    engine: target.engine_id,
    model: facts?.reported_model || target.model_id,
    effort: facts?.reported_effort || target.effort,
    reused: canReuse,
    folded: Boolean(formatted.details),
    delivered_to_main: Boolean(roomRec && runner.platform.tasks?.enqueueStewardEvent),
  });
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

  ownsEvent(roomId, eventId) {
    if (!roomId || !eventId) return false;
    for (const entry of this.active.values()) {
      if (entry.roomId === roomId && entry.eventIds?.has(eventId)) return true;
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
      eventIds: new Set(routes.map(r => r?.event_id).filter(Boolean)),
      controller,
      sessionId: null,
      callId: null,
      hasWorkspace: roomHasInspectableAttachedWorkspace(this.platform, roomId),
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
    const prefix = entry.hasWorkspace ? '正在只读研判源码与方案：' : '正在深度研究方案：';
    const compact = compactActivityText(raw, 28);
    const text = compact ? `${prefix}${compact}` : (entry.hasWorkspace ? '正在只读研判源码与方案' : '正在深度研究方案');
    this.presence.setLiveActivity(entry.botId, entry.roomId, { phase: 'thinking', text, internal_deep_discuss: true });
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
    const { liveBot, botWithInstructions, room, hasWorkspace, sticky, target } = resolveEngineBatch(this, entry, bot, roomId);

    if (!target || target.mode !== 'engine') {
      this.fallbackRoutes(inbox, bot, roomId, batch, target?.mode === 'chat' ? target : null, 'target_changed');
      return;
    }

    const { beforePct, currentUserName, maxBatchSeq, snapshot, msgById, batchLines } = readEngineBatch({ runner: this, bot, roomId, batch, target });

    let heartbeat = startEngineHeartbeat({ runner: this, entry, bot, roomId, hasWorkspace });

    const execContext = createEngineExecutionContext({ entry, bot, roomId, batch, liveBot });

    try {
      const { linkedTask, linkedTaskId, linkedGoalRev, existingSession, canReuse } = selectReusableSession({ runner: this, bot, roomId, batch, sticky, target, msgById });

      const turn = { runner: this, batch, room, currentUserName, snapshot, msgById, batchLines, execContext };
      const { prompt, resourceRefs, call } = canReuse
        ? prepareFollowUp({ ...turn, sticky })
        : prepareFirstTurn({ ...turn, roomId, botWithInstructions, hasWorkspace });
      let activeSessionId = canReuse ? existingSession.id : call.id;
      entry.sessionId = activeSessionId;
      entry.callId = call.id;
      this.bySessionId.set(activeSessionId, entry);
      const outcomePromise = armOutcomeWaiter(this, entry);
      // Race open/submit against outcomePromise so a hung startup call CANNOT bypass ENGINE_STARTUP_TIMEOUT_MS!
      const launchPromise = (async () => {
        if (canReuse) {
          const submitRes = await this.platform.executions.submit({
            target: { kind: 'session', id: activeSessionId },
            kind: 'next',
            input: {
              text: prompt,
              ...(target.model_id ? { model: target.model_id } : {}),
              ...(target.effort ? { effort: target.effort } : {}),
            },
            ...(resourceRefs.length ? { resource_refs: resourceRefs } : {}),
          }, execContext, call);
          return terminal.has(submitRes?.status) ? submitRes : null;
        }
        const openRes = await openResearchSession({ runner: this, hasWorkspace, target, execContext, linkedTask, linkedGoalRev, prompt, resourceRefs, call });
        activeSessionId = trackOpenedSession({ runner: this, entry, bot, roomId, activeSessionId, openRes });
        return terminal.has(openRes?.status) ? openRes : null;
      })();

      const firstDone = await Promise.race([
        launchPromise.then(immediate => ({ kind: 'launch', immediate })),
        outcomePromise.then(outcome => ({ kind: 'outcome', outcome })),
      ]);
      const facts = firstDone.kind === 'outcome'
        ? firstDone.outcome
        : (firstDone.immediate || await outcomePromise);
      // Ensure any late launch rejection after outcomePromise wins is observed cleanly.
      launchPromise.catch(() => {});
      if (entry.controller.signal.aborted) return;

      const { outputObj, spilledOutputFile, formatted, hasValidOutput } = parseEngineOutcome(facts);

      if (facts?.status !== 'completed' || !hasValidOutput) {
        return handleFailedTurn({ runner: this, inbox, bot, roomId, batch, target, facts });
      }

      const roomRec = publishResearch({ runner: this, bot, roomId, batch, linkedTaskId, linkedGoalRev, activeSessionId, outputObj, spilledOutputFile,
        formatted });
      settleEngineBatch({ runner: this, inbox, bot, roomId, batch, target, beforePct, maxBatchSeq, canReuse, activeSessionId, facts,
        formatted, roomRec });
    } catch (error) {
      return await handleLaunchError({ runner: this, entry, inbox, bot, roomId, batch, target, error });
    } finally {
      entry.cleanupWaiter?.();
      entry.cleanupWaiter = null;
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
        const hasMainSibling = Array.isArray(live.sibling_work_targets) && live.sibling_work_targets.includes('main');
        const nextWorkKind = hasMainSibling && live.fast_read_work_kind === 'research' ? 'research' : null;
        inbox.store.putRecord(R.route, {
          ...live,
          fast_read_decision: 'main',
          fast_read_work_kind: nextWorkKind,
          fast_read_track: canFallbackToChatDeep ? 'deep' : 'normal',
          fast_read_deep_backend: canFallbackToChatDeep ? 'chat' : null,
          ...(Array.isArray(live.fast_read_targets) ? {
            fast_read_targets: live.fast_read_targets.map(t => (
              t?.to === 'research' && !nextWorkKind ? { ...t, to: 'main' } : t
            )),
          } : {}),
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
