import { Agent } from '@earendil-works/pi-agent-core';
import { toToolDeclaration } from '@earendil-works/pi-ai';
import { randomUUID } from 'node:crypto';
import { collectBotContextBundle, readHostProfile } from '../../../capabilities/bot-management/folders.mjs';
import { builtInInstructions, eggbotRole } from '../../../capabilities/bot-management/roles.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { buildSystemContent } from './system-prompt.mjs';
import { boundModel } from './model.mjs';
import { ModelProvider } from './provider.mjs';
import { contextTokens, eventInput, projectRoomInputs, repairRun, roomChatMessage, textMessage, toolObservation, toolObservationLimitFor } from '../context/projection.mjs';
import { fitRoomHistory, pruneOversizedTranscript, splitOversizedCompressionRecord } from '../context/room-history.mjs';
import { now, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';

function runtimeFactSignature(text) {
  if (typeof text !== 'string' || !text.startsWith('{')) return { group: null, key: text };
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { group: null, key: text }; }
  switch (parsed?.type) {
    case 'room_tasks':
      return {
        group: `room_tasks:${parsed.room?.id ?? ''}`,
        key: JSON.stringify({
          type: 'room_tasks',
          room: parsed.room?.id ?? null,
          tasks: (parsed.tasks || []).map(task => ({
            id: task.id,
            status: task.status,
            status_label: task.status_label ?? null,
            runtime_status: task.runtime_status ?? null,
            intent: task.intent || 'inquiry',
            owner_bot_id: task.owner_bot_id || null,
            alert_id: task.alert?.id ?? null,
            cooldown_until: task.cooldown_until ?? null,
            waiting_reason: task.waiting_reason ?? null,
            stalled: Boolean(task.stalled),
            user_replied_at: task.user_replied_at ?? null,
            sessions: (task.sessions || []).map(s => [s.id, s.status, s.cooldown_until ?? null]),
            steps: (task.steps || []).map(step => [step.id, step.status, step.owner?.id ?? step.owner ?? null]),
          })),
        }),
      };
    case 'origin_work_status':
      return {
        group: `origin_work_status:${parsed.origin_room?.id ?? ''}:${parsed.origin_message_id ?? ''}`,
        key: JSON.stringify({
          type: 'origin_work_status',
          origin_room: parsed.origin_room?.id ?? null,
          origin_message_id: parsed.origin_message_id ?? null,
          sessions: (parsed.sessions || []).map(session => ({
            session_id: session.session_id,
            status: session.status,
            latest_call_id: session.latest_call_id ?? null,
            can_steer: Boolean(session.can_steer),
            can_continue: Boolean(session.can_continue),
            pending_requests: (session.pending_requests || []).map(req => req.id ?? req.request_id ?? req),
            descendants: (session.descendants || []).map(child => [child.session_id, child.status]),
          })),
        }),
      };
    case 'prior_call_facts':
      return {
        group: 'prior_call_facts',
        key: JSON.stringify({
          type: 'prior_call_facts',
          calls: (parsed.calls || []).map(call => [call.id, call.status, call.target?.kind ?? null, call.target?.id ?? null]),
        }),
      };
    case 'context_status':
      return {
        group: 'context_status',
        key: JSON.stringify({
          type: 'context_status',
          bucket: Math.floor((parsed.usage_ratio || 0) * 10),
        }),
      };
    default:
      return { group: null, key: text };
  }
}

const readTools = new Set(['find', 'read']);
const asError = error => ({ code: error.code || 'operation_failed', message: error.message, status: error.status, details: error.details });

const MAIN_EXEC_SOFT_LIMIT = 3;
const MAIN_EXEC_HARD_LIMIT = 6;
const PI_STEP_SOFT_LIMIT = 10;
const PI_STEP_HARD_LIMIT = 16;
const PI_ALERT_COOLDOWN_MS = 90_000;
const PI_MAX_ALERTS_PER_SESSION = 2;

function appendToolNotice(observation, field, message) {
  if (!observation?.content?.[0] || typeof observation.content[0].text !== 'string') return observation;
  try {
    const parsed = JSON.parse(observation.content[0].text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        ...observation,
        content: [{ ...observation.content[0], text: JSON.stringify({ ...parsed, [field]: message }) }, ...observation.content.slice(1)],
      };
    }
  } catch {}
  return {
    ...observation,
    content: [{ ...observation.content[0], text: `${observation.content[0].text}\n[${field}] ${message}` }, ...observation.content.slice(1)],
  };
}

function describePiStep(name, args = {}) {
  if (name === 'open_session') {
    const rawInput = typeof args.input === 'string'
      ? args.input
      : (args.input?.shell || args.input?.node || args.input?.command || args.input?.script || '');
    const label = args.work_summary || String(rawInput).replace(/\s+/g, ' ').trim().slice(0, 72);
    return `子任务[${args.engine || 'exec'}]: ${label}`;
  }
  if (name === 'read') return `读取[${args.ref?.kind || ''}]: ${args.path || args.directory || args.ref?.id || ''}`;
  if (name === 'find') return `检索[${args.kind || ''}]: ${args.query || '列表'}`;
  if (name === 'save_file') return `写入: ${args.path || ''}`;
  return name;
}

function piExecFingerprint(args = {}) {
  const inp = args.input;
  let mode = 'shell';
  let body = '';
  if (typeof inp === 'string') {
    body = inp;
  } else if (inp && typeof inp === 'object') {
    if (typeof inp.node === 'string') { mode = 'node'; body = inp.node; }
    else if (typeof inp.script === 'string') { mode = 'script'; body = inp.script; }
    else { body = inp.shell || inp.command || args.work_summary || ''; }
    if (Array.isArray(inp.args) && inp.args.length) body += `\nargs:${inp.args.join('\u0000')}`;
  }
  const cwd = typeof args.workspace === 'string' ? args.workspace.trim() : '';
  const normalized = String(body).replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalized) return '';
  return `${mode}|${cwd}|${normalized}`;
}

function isExecSessionReceipt(event, platform) {
  if (!event || event.type !== 'call.receipt') return false;
  if (event.target?.kind !== 'session') return false;
  const sess = platform?.executions?.record?.(event.target);
  return sess?.engine === 'exec';
}

function isUserRoomMessage(event) {
  return Boolean(event && event.type === 'message' && event.author?.kind === 'user');
}

function computeMainChainExecCount(sameRun, callByModelId, inbox, platform) {
  let count = 0;
  for (const msg of sameRun) {
    if (msg.room_input_pointer) {
      const pointerText = msg.content?.[0]?.text || '';
      if (pointerText.includes('"author":{"kind":"user"') || pointerText.includes('"sender":"user"')) {
        count = 0;
        continue;
      }
    }
    if (Array.isArray(msg.origin_event_ids) && msg.origin_event_ids.length) {
      const hasUserEvent = msg.origin_event_ids.some(eventId => isUserRoomMessage(inbox.event(eventId)));
      if (hasUserEvent) {
        count = 0;
        continue;
      }
    }
    if (msg.role === 'assistant') {
      for (const part of (msg.content || [])) {
        if (part.type !== 'toolCall' || part.name !== 'open_session') continue;
        const call = callByModelId.get(part.id);
        if (!call || call.state === 'failed' || call.result?.executed === false) continue;
        const eng = String(call.args?.engine ?? part.arguments?.engine ?? '').trim();
        if (eng === 'exec') count++;
        else if (eng) count = 0;
      }
    }
  }
  return count;
}

function computePiTurnStats(sameRun, callByModelId, inbox) {
  let stepCount = 0;
  let execCount = 0;
  let lastPiInputId = null;
  for (const msg of sameRun) {
    if (Array.isArray(msg.origin_event_ids) && msg.origin_event_ids.length) {
      for (const eventId of msg.origin_event_ids) {
        const ev = inbox.event(eventId);
        if (ev?.type === 'pi.input') {
          stepCount = 0;
          execCount = 0;
          lastPiInputId = ev.id;
        }
      }
    }
    if (msg.role === 'assistant') {
      for (const part of (msg.content || [])) {
        if (part.type !== 'toolCall') continue;
        const call = callByModelId.get(part.id);
        if (!call) continue;
        stepCount++;
        if (part.name === 'open_session' && String(call.args?.engine ?? part.arguments?.engine ?? '').trim() === 'exec' &&
            call.state !== 'failed' && call.result?.executed !== false) {
          execCount++;
        }
      }
    }
  }
  return { stepCount, execCount, lastPiInputId };
}

const NON_ROOM_SUMMARY_PROMPT = [
  'Summarize these authorized historical records for a later model request.',
  'Structure the summary into four sections:',
  '1) Active decisions, user constraints, and corrections (note any superseded terms);',
  '2) Open or in-flight work and actual call/session status;',
  '3) Completed outputs, files, and source references;',
  '4) Pending questions or blockers.',
].join(' ');

export class BotEngine {
  constructor({ model, platform, usage, toolSpecs, emit, clean, reportUsageError }) {
    Object.assign(this, { model, platform, toolSpecs, emit, clean });
    this.provider = new ModelProvider({ ...model, redact: clean, recordUsage: record => usage?.save(record),
      reportUsageError });
    this.piSessionWatch = new Map();
  }

  getPiWatch(sessionId) {
    let state = this.piSessionWatch.get(sessionId);
    if (!state) {
      if (this.piSessionWatch.size >= 200) {
        const oldestKey = this.piSessionWatch.keys().next().value;
        if (oldestKey) this.piSessionWatch.delete(oldestKey);
      }
      state = {
        turnKey: null,
        stepCount: 0,
        execCount: 0,
        consecutiveFailures: 0,
        recentOutcomes: [],
        recentErrorCodes: [],
        recentFailedExecFingerprints: [],
        execFingerprintByCallId: new Map(),
        recentSteps: [],
        alertCount: 0,
        lastAlertAtByKind: new Map(),
        seenReceiptIds: new Set(),
        seenReceiptCallIds: new Set(),
        softNoticeTurnKey: null,
      };
      this.piSessionWatch.set(sessionId, state);
    }
    return state;
  }

  async execute(job) {
    const { inbox, conversation, binding, runId, signal, refresh, check } = job;
    const model = boundModel(this.model, binding.model);
    const isPiSession = Boolean(conversation.session_id);
    const isRoomConversation = conversation.kind === 'room' && !conversation.session_id;
    const piWatch = isPiSession ? this.getPiWatch(conversation.session_id) : null;
    let cycleExecCount = 0;

    const emitPiAlert = (kind, severity, summary, suggestedAction = 'upgrade_engine') => {
      if (!piWatch || piWatch.alertCount >= PI_MAX_ALERTS_PER_SESSION) return;
      const nowMs = Date.now();
      const lastAt = piWatch.lastAlertAtByKind.get(kind) || 0;
      if (nowMs - lastAt < PI_ALERT_COOLDOWN_MS) return;
      piWatch.lastAlertAtByKind.set(kind, nowMs);
      piWatch.alertCount++;
      try {
        this.platform.deliverSessionAlert?.(conversation.session_id, {
          severity,
          kind,
          summary,
          suggested_action: suggestedAction,
          step_count: piWatch.stepCount,
          recent_steps: [...piWatch.recentSteps],
        });
      } catch {}
    };

    const recordPiSignal = ({ failed, errCode = null, stepLabel = '', isExec = false, execFp = '', reportObserver = true, toolName = 'exec', errText = '' }) => {
      if (!piWatch) return;
      if (stepLabel) {
        piWatch.recentSteps.push(failed && errCode ? `${stepLabel} -> 失败(${errCode})` : `${stepLabel}${failed ? ' -> 失败' : ''}`);
        if (piWatch.recentSteps.length > 4) piWatch.recentSteps.splice(0, piWatch.recentSteps.length - 4);
      }
      if (reportObserver) {
        try {
          this.platform.runtime?.taskObserver?.onSignal(conversation.session_id, {
            type: 'tool',
            engine: 'pi',
            tool: toolName,
            phase: 'completed',
            status: failed ? 'failed' : 'completed',
            command: stepLabel,
            text: failed ? (errText || stepLabel) : stepLabel,
          });
        } catch {}
      }
      piWatch.recentOutcomes.push(Boolean(failed));
      if (piWatch.recentOutcomes.length > 6) piWatch.recentOutcomes.shift();
      if (failed) {
        piWatch.consecutiveFailures++;
        if (errCode) {
          piWatch.recentErrorCodes.push(String(errCode));
          if (piWatch.recentErrorCodes.length > 3) piWatch.recentErrorCodes.shift();
        }
        if (isExec && execFp) {
          piWatch.recentFailedExecFingerprints.push(execFp);
          if (piWatch.recentFailedExecFingerprints.length > 3) piWatch.recentFailedExecFingerprints.shift();
        }
      } else {
        piWatch.consecutiveFailures = 0;
        piWatch.recentErrorCodes = [];
        piWatch.recentFailedExecFingerprints = [];
      }
      const recentFailCount = piWatch.recentOutcomes.filter(Boolean).length;
      if (piWatch.consecutiveFailures >= 3 || (piWatch.recentOutcomes.length >= 6 && recentFailCount >= 4)) {
        emitPiAlert(
          'failure_streak',
          'warn',
          `轻量 Pi 会话在第 ${piWatch.stepCount} 步出现连续失败（连败 ${piWatch.consecutiveFailures} 次，近 ${piWatch.recentOutcomes.length} 步失败 ${recentFailCount} 次${errCode ? `，最近报错 ${errCode}` : ''}），疑似陷入死胡同或超出轻量能力圈。`,
          'upgrade_engine',
        );
      } else if (failed && piWatch.recentErrorCodes.length === 3 && piWatch.recentErrorCodes.every(code => code === piWatch.recentErrorCodes[0])) {
        emitPiAlert(
          'loop_stall',
          'warn',
          `轻量 Pi 会话连续 3 次触发同一错误（${piWatch.recentErrorCodes[0]}），疑似原地打转。`,
          'upgrade_engine',
        );
      } else if (failed && isExec && piWatch.recentFailedExecFingerprints.length === 3 &&
          piWatch.recentFailedExecFingerprints.every(fp => fp === piWatch.recentFailedExecFingerprints[0])) {
        const preview = piWatch.recentFailedExecFingerprints[0].split('|').slice(2).join('|').slice(0, 80);
        emitPiAlert(
          'loop_stall',
          'warn',
          `轻量 Pi 会话连续 3 次执行同一失败命令（${preview}），疑似原地打转。`,
          'steer',
        );
      } else if (piWatch.stepCount === PI_STEP_SOFT_LIMIT && piWatch.execCount >= 6) {
        emitPiAlert(
          'call_storm',
          'warn',
          `轻量 Pi 会话已执行 ${piWatch.stepCount} 步（含 ${piWatch.execCount} 次 exec）仍未收敛，疑似调用风暴或任务超出轻量范围。`,
          'upgrade_engine',
        );
      }
    };

    const isEggBot = (binding.built_in_role?.id || 'default') === eggbotRole;
    const piDisallowedTools = new Set(['send', 'create_bot', 'create_room', 'configure_room', 'configure_bot', 'set_wakeup', 'manage_settings', 'manage_update', 'manage_hub', 'manage_webhooks']);
    const eggbotAllowedTools = new Set(['find', 'read', 'send', 'create_bot', 'configure_bot', 'create_room', 'configure_room', 'save_file']);
    const specs = isPiSession
      ? this.toolSpecs.filter(spec => !piDisallowedTools.has(spec.name))
      : (isRoomConversation && isEggBot)
        ? this.toolSpecs.filter(spec => eggbotAllowedTools.has(spec.name))
        : this.toolSpecs;
    const tools = specs.map(({ name, description, inputSchema, toPlatformArgs }) => ({ name, label: name, description, parameters: inputSchema,
      execute: async (modelId, args, toolSignal) => {
        const platformArgs = toPlatformArgs ? toPlatformArgs(args) : args;
        const targetEngine = name === 'open_session' ? String(platformArgs?.engine || '').trim() : '';
        const isMainExec = isRoomConversation && name === 'open_session' && targetEngine === 'exec';
        if (isMainExec && cycleExecCount + 1 >= MAIN_EXEC_HARD_LIMIT) {
          return {
            content: [{ type: 'text', text: JSON.stringify({
              code: 'main_exec_budget_exceeded',
              cycle_exec_count: cycleExecCount,
              hard_limit: MAIN_EXEC_HARD_LIMIT,
              message: `本唤醒周期内主对话已连续执行 ${cycleExecCount} 次 exec（达到第 ${MAIN_EXEC_HARD_LIMIT} 次硬截断阈值），禁止继续把主对话当交互终端。请立即收口并把当前已核实线索整包派给 pi（轻量多步小任务/核查/脚本）或首选工作引擎（读改源码/复杂排障），派发时带 end_turn:true 等待异步回执。`,
            }) }],
            details: { code: 'main_exec_budget_exceeded', cycle_exec_count: cycleExecCount },
            isError: true,
          };
        }
        if (isPiSession && piWatch && piWatch.stepCount >= PI_STEP_HARD_LIMIT) {
          return {
            content: [{ type: 'text', text: JSON.stringify({
              code: 'pi_step_limit',
              step_count: piWatch.stepCount,
              hard_limit: PI_STEP_HARD_LIMIT,
              message: `已达到轻量 Pi 会话单轮最大工具步数上限（${PI_STEP_HARD_LIMIT} 步），请立即按四段结构交卷返回主对话：① 已核实事实与证据；② 盲区与已排除死胡同；③ 当前产出与状态；④ 明确说明是否建议主对话升级交给外部工作引擎（codex/agy）。`,
            }) }],
            details: { code: 'pi_step_limit', step_count: piWatch.stepCount },
            isError: true,
          };
        }
        let observation = await this.invoke(job, name, modelId, platformArgs, toolSignal, model);
        let parsedObs = null;
        try { parsedObs = JSON.parse(observation?.content?.[0]?.text || ''); } catch {}
        if (isRoomConversation && name === 'open_session' && !observation?.isError && parsedObs?.executed !== false) {
          if (targetEngine === 'exec') {
            cycleExecCount++;
            if (cycleExecCount >= MAIN_EXEC_SOFT_LIMIT) {
              observation = appendToolNotice(
                observation,
                'main_exec_notice',
                `软提醒（${cycleExecCount}/${MAIN_EXEC_HARD_LIMIT}）：本唤醒周期内主对话已连续执行 ${cycleExecCount} 次 exec（第 ${MAIN_EXEC_HARD_LIMIT} 次将硬截断）。若仅剩收尾步骤请尽快完成；若已进入多步排查、反复试错或写临时脚本，请把当前线索整包转交 pi（轻量多步小任务）或首选工作引擎（读改源码/复杂排障）。`,
              );
            }
          } else if (targetEngine) {
            cycleExecCount = 0;
          }
        }
        if (isPiSession && piWatch) {
          const isExec = name === 'open_session' && targetEngine === 'exec';
          piWatch.stepCount++;
          if (isExec && !observation?.isError && parsedObs?.executed !== false) piWatch.execCount++;
          const execFp = isExec ? piExecFingerprint(platformArgs) : '';
          if (isExec && parsedObs?.call_id && execFp) {
            piWatch.execFingerprintByCallId.set(parsedObs.call_id, execFp);
            if (piWatch.execFingerprintByCallId.size > 40) {
              const firstKey = piWatch.execFingerprintByCallId.keys().next().value;
              if (firstKey) piWatch.execFingerprintByCallId.delete(firstKey);
            }
          }
          const syncFailed = Boolean(observation?.isError) || parsedObs?.status === 'failed';
          const isAsyncSubmitted = isExec && !syncFailed && parsedObs?.status === 'submitted';
          const errCode = parsedObs?.code || parsedObs?.error?.code || parsedObs?.last_error?.code || observation?.details?.code || (syncFailed ? 'tool_error' : null);
          const errText = parsedObs?.message || parsedObs?.error?.message || parsedObs?.last_error?.message || '';
          if (!isAsyncSubmitted) {
            recordPiSignal({
              failed: syncFailed,
              errCode,
              stepLabel: describePiStep(name, platformArgs),
              isExec,
              execFp,
              toolName: isExec ? 'exec' : name,
              errText,
            });
          }
          if (piWatch.stepCount === PI_STEP_SOFT_LIMIT && piWatch.softNoticeTurnKey !== piWatch.turnKey) {
            piWatch.softNoticeTurnKey = piWatch.turnKey;
            observation = appendToolNotice(
              observation,
              'pi_step_notice',
              `软检查点：当前轻量 Pi 会话已执行 ${piWatch.stepCount}/${PI_STEP_HARD_LIMIT} 步。请立刻自评：若剩几步内可干净收尾请继续；若发现需读改多文件源码、陷入试错死胡同或超出轻量任务范围，请立即早退按四段结构带证据交卷，建议主对话升级外部工作引擎。`,
            );
          }
        }
        return observation;
      },
      executionMode: 'sequential' }));
    const folderBundle = collectBotContextBundle(this.platform.dataRoot, conversation.bot_id);
    const systemBase = { role: 'system', timestamp: Date.parse(conversation.created_at),
      content: buildSystemContent({ isRoomConversation, binding, duty: '', botId: conversation.bot_id, folderBundle }), toolsAdded: tools.map(toToolDeclaration) };
    const outputReserve = Math.max(128, Math.min(model.maxTokens, 65536, Math.floor(model.contextWindow * 0.15)));
    const outputTokens = outputReserve;
    const inputBudget = Math.max(1024, Math.min(
      Math.floor(model.contextWindow * 0.85),
      model.contextWindow - outputReserve - 512,
    ));
    let calibrationRatio = inbox.conversation(conversation.id)?.token_calibration_ratio ?? 1;
    let lastRawEstimate = 0;
    let lastReportedInputTokens = inbox.conversation(conversation.id)?.last_input_tokens ?? 0;
    let last, boundary, failure, modelEventIds = [], authorizedView, roomCache, appendAtFetch = [];
    let outcome;
    let terminalOutputCompleted = false;
    let currentCycleKey = null;
    let cycleSentMessage = false;
    let cycleClosedTask = false;
    let nudgedUnsentCycleKey = null;
    let pendingUnsentCheckMessage = null;
    const completedEvents = new Set();
    const inject = () => {
      inbox.store.transaction(() => {
        if (boundary.publicRoom) {
          const patch = {};
          if (!boundary.publicRoom.locked) {
            patch.public_prefix_end = boundary.publicRoom.end;
            patch.public_prefix_summary = boundary.publicRoom.usedSummary ?? null;
          } else if (boundary.publicRoom.usedSummary &&
              boundary.publicRoom.usedSummary.through !== boundary.publicRoom.summary?.through) {
            patch.public_prefix_summary = boundary.publicRoom.usedSummary;
          }
          if (Object.keys(patch).length) inbox.putRun({ id: runId, ...patch });
        }
        for (const message of appendAtFetch) inbox.append(runId, message);
        inbox.recordInjection(runId, modelEventIds);
      });
      appendAtFetch = [];
    };
    const requestPurpose = conversation.kind === 'fast_read' ? 'fast_read'
      : conversation.session_id ? 'pi_session' : 'conversation';
    const onBeforeFetchError = error => { failure = error; };
    const streamFn = (selected, context, options) => this.stream(job, selected, context,
      { ...options, roomCache, inject, neededView: authorizedView, onBeforeFetchError }, outputTokens, requestPurpose)
      .catch(error => { failure = error; throw error; });
    const compressMaxTokens = Math.max(128, Math.min(model.maxTokens, 8192, outputReserve));
    const compress = async messages => {
      const response = await this.stream(job, model, { messages }, { neededView: authorizedView, onBeforeFetchError },
        compressMaxTokens, 'compression');
      const answer = await response.result();
      if (failure) throw failure;
      return answer;
    };
    const agent = new Agent({ initialState: { messages: [systemBase], model, tools, thinkingLevel: binding.model.thinking_level ?? 'off' },
      streamFn, sessionId: conversation.id, toolExecution: 'sequential' });
    const unsub = agent.subscribe(event => {
      if (event.type === 'message_end' && event.message.role !== 'system' && event.message.role !== 'user') {
        const message = this.clean(event.message);
        if (message.role === 'assistant' && message.stopReason === 'aborted' && (job.preemptedForActivity || job.fastReadInterrupted)) {
          last = message;
          return;
        }
        inbox.append(runId, { ...message, view_revision: authorizedView });
        if (message.role === 'assistant') {
          const reportedInput = message.generationBudget?.input;
          const convPatch = {};
          if (Number.isSafeInteger(reportedInput) && reportedInput > 0) {
            lastReportedInputTokens = reportedInput;
            convPatch.last_input_tokens = reportedInput;
            if (lastRawEstimate > 0) {
              const observedRatio = reportedInput / lastRawEstimate;
              if (observedRatio >= 0.6 && observedRatio <= 2.5) {
                calibrationRatio = Number((calibrationRatio * 0.3 + observedRatio * 0.7).toFixed(3));
                convPatch.token_calibration_ratio = calibrationRatio;
              }
            }
          }
          if (message.roomCacheThroughMessageId && isRoomConversation) {
            convPatch.room_cache_through_message_id = message.roomCacheThroughMessageId;
          }
          if (Object.keys(convPatch).length) {
            inbox.putConversation({ id: conversation.id, ...convPatch });
          }
          last = message;
          if (['stop', 'toolUse'].includes(message.stopReason)) for (const id of modelEventIds) completedEvents.add(id);
          if (message.stopReason === 'stop') {
            outcome = responseResult(message, completedEvents);
            if (!job.hasNewInput(boundary.current.map(event => event.id)))
              inbox.putRun({ id: runId, model_outcome: outcome, model_outcome_uses_view: authorizedView });
          }
        }
      }
    });
    agent.prepareRequest = async request => {
      try {
        await job.checkInstallation();
        check();
        boundary = await refresh();
        check();
        const nextCycleKey = (boundary.current || []).map(event => event.id).sort().join('|');
        if (nextCycleKey !== currentCycleKey) {
          currentCycleKey = nextCycleKey;
          cycleSentMessage = false;
          cycleClosedTask = false;
        }
        authorizedView = boundary.view_revision;
        if (inbox.run(runId).view_revision !== authorizedView) inbox.putRun({ id: runId, view_revision: authorizedView });
        const original = inbox.transcript(runId).filter(message =>
          message.view_revision == null || job.canRetainAuthorizationView(message.view_revision, authorizedView));
        const currentIds = new Set(boundary.current.map(event => event.id));
        const priorInputs = original.filter(message => message.origin_event_ids?.length).flatMap(message => message.origin_event_ids);
        const originalIds = new Set([...currentIds, ...priorInputs]);
        const asHistory = boundary.publicRoom ? [] : boundary.history.filter(event => !originalIds.has(event.id));
        const history = asHistory.map(event => ({ ...textMessage(eventInput(event, false), Date.parse(event.time || event.createdAt) || 0),
          public_event_id: event.id }));
        const isPublicEvent = event => boundary.publicRoom && event?.type === 'message' && event.space?.id === conversation.space.id;
        const localMessages = original.filter(message =>
          !(boundary.publicRoom && !message.fork_public_event && !message.room_input_pointer &&
            message.origin_event_ids?.every(id => isPublicEvent(inbox.event(id)))));
        const runCalls = inbox.calls(runId);
        const callByModelId = new Map(runCalls.map(call => [call.model_call_id, call]));
        const sameRun = repairRun(localMessages, runCalls);
        const seen = new Set(sameRun.flatMap(message => message.origin_event_ids || []));
        const sentForkPublicIds = new Set(sameRun.filter(message => message.fork_public_event).map(message => message.public_event_id));
        const sameRunToolCallIds = new Set(sameRun.filter(message => message.role === 'toolResult').map(message => message.toolCallId));
        const sentOwnCallIds = new Set(runCalls
          .filter(call => call.tool === 'send' && sameRunToolCallIds.has(call.model_call_id))
          .map(call => call.id));
        const currentUserName = userDisplayName(this.platform.dataRoot);
        const forkPublicTail = boundary.publicRoom
          ? boundary.publicRoom.tailMessages
              .filter(({ event, callId }) => !sentForkPublicIds.has(event.id) && (!callId || !sentOwnCallIds.has(callId)))
              .map(({ event }) => ({
                ...roomChatMessage(event, currentUserName),
                public_event_id: event.id,
                fork_public_event: true,
                view_revision: authorizedView,
              }))
          : [];
        const unseenActiveRoomEvents = boundary.publicRoom
          ? boundary.current.filter(event => isPublicEvent(event) && !seen.has(event.id))
          : [];
        const roomInputs = unseenActiveRoomEvents.length
          ? projectRoomInputs({
              events: unseenActiveRoomEvents, roomId: conversation.space.id, userName: currentUserName,
              store: this.platform.store, boundary, viewRevision: authorizedView,
            })
          : [];
        const callResultIds = new Set();
        for (const msg of boundary.facts) {
          const text = msg.content?.[0]?.text;
          if (typeof text === 'string' && text.startsWith('{"type":"call_result"')) {
            try { const parsed = JSON.parse(text); if (parsed.call_id) callResultIds.add(parsed.call_id); } catch {}
          }
        }
        const freshEvents = boundary.current.filter(event => !seen.has(event.id) && !isPublicEvent(event));
        if (isRoomConversation) {
          const freshPublicUserMsg = boundary.current.some(event => !seen.has(event.id) && isUserRoomMessage(event));
          const hasResetFresh = freshPublicUserMsg || freshEvents.some(event => isUserRoomMessage(event));
          cycleExecCount = hasResetFresh ? 0 : computeMainChainExecCount(sameRun, callByModelId, inbox, this.platform);
        }
        if (isPiSession && piWatch) {
          const stats = computePiTurnStats(sameRun, callByModelId, inbox);
          const freshPiInput = [...freshEvents].reverse().find(event => event.type === 'pi.input');
          const nextTurnKey = freshPiInput?.id || stats.lastPiInputId || runId;
          if (freshPiInput && nextTurnKey !== piWatch.turnKey) {
            piWatch.turnKey = nextTurnKey;
            piWatch.stepCount = 0;
            piWatch.execCount = 0;
            piWatch.consecutiveFailures = 0;
            piWatch.recentOutcomes = [];
            piWatch.recentErrorCodes = [];
            piWatch.recentFailedExecFingerprints = [];
            piWatch.alertCount = 0;
          } else {
            piWatch.turnKey = nextTurnKey;
            piWatch.stepCount = stats.stepCount;
            piWatch.execCount = stats.execCount;
          }
          for (const event of freshEvents) {
            if (event.type !== 'call.receipt' || piWatch.seenReceiptIds.has(event.id)) continue;
            if (event.call_id && piWatch.seenReceiptCallIds.has(event.call_id)) continue;
            piWatch.seenReceiptIds.add(event.id);
            if (event.call_id) piWatch.seenReceiptCallIds.add(event.call_id);
            const execFp = event.call_id ? (piWatch.execFingerprintByCallId.get(event.call_id) || '') : '';
            if (event.status === 'failed') {
              const callRec = event.call_id ? this.platform.store.get('platform-calls', event.call_id) : null;
              const errCode = event.code || event.result?.code || callRec?.result?.code || 'exec_failed';
              const errText = event.result?.error || event.result?.output?.stderr || callRec?.result?.error || '异步子命令执行失败';
              recordPiSignal({
                failed: true,
                errCode,
                stepLabel: `异步子命令回执(${String(event.call_id || '').slice(0, 8)})`,
                isExec: true,
                execFp,
                toolName: 'exec',
                errText,
              });
            } else if (event.status === 'completed') {
              recordPiSignal({
                failed: false,
                isExec: true,
                execFp,
                reportObserver: false,
              });
            }
          }
        }
        const fresh = freshEvents.map(event => {
          const compactEvent = event.type === 'call.receipt' && event.call_id && callResultIds.has(event.call_id)
            ? {
                id: event.id,
                kind: 'event',
                type: 'call.receipt',
                call_id: event.call_id,
                status: event.status,
                target: event.target,
                result_position: event.result_position,
                see_fact: 'call_result',
              }
            : event;
          return {
            ...textMessage(eventInput(compactEvent), Date.parse(event.time || event.createdAt) || Date.now()),
            origin_event_ids: [event.id],
            view_revision: authorizedView,
          };
        });
        const facts = boundary.facts.map(message => ({ ...message, view_revision: authorizedView }));
        if (isRoomConversation && Array.isArray(job.pendingFastReadNotices) && job.pendingFastReadNotices.length) {
          const notices = job.pendingFastReadNotices.splice(0, job.pendingFastReadNotices.length);
          facts.push({
            ...textMessage({
              type: 'fast_read_notice',
              notices,
              guidance: notices.some(n => n.action === 'interrupt')
                ? '快速对话（fast_read）监测到群内已有同伴接手当前工作或出现关键变化，已中断你刚才的思考流。请核对群内最新动态：若同伴已接手同一项工作，立即收口静默不要重复开会话；若只需调整范围或回应新信息，按最新事实继续。'
                : '快速对话（fast_read）同步了群内最新实时动态，供本轮决策参考。',
            }),
            view_revision: authorizedView,
          });
        }
        if (isRoomConversation && this.platform.currentRoomActivitySeq) {
          const roomId = conversation.space.id;
          const latestActivitySeq = this.platform.currentRoomActivitySeq(roomId);
          job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, latestActivitySeq);
          const peerActivities = this.platform.recentRoomActivities(
            roomId,
            job.roomActivityStartSeq ?? 0,
            conversation.bot_id,
            job.ownRunActivityCallIds,
          );
          if (peerActivities.length) {
            facts.push({
              ...textMessage({
                type: 'room_peer_activities',
                room: roomId,
                note: '以下均为群内其他同伴（非你本人）的近期工具活动，仅供避让协作参考，绝非你本人发起的会话。',
                latest_activity_seq: latestActivitySeq,
                activities: peerActivities.slice(-8).map(item => ({
                  seq: item.seq,
                  actor_id: item.actor_id,
                  actor_name: item.actor_name,
                  tool: item.tool,
                  summary: item.summary,
                  status: item.status,
                  ...(item.engine ? { engine: item.engine } : {}),
                  ...(item.method ? { method: item.method } : {}),
                  ...(item.target ? { target: item.target } : {}),
                  time: item.time,
                })),
              }),
              view_revision: authorizedView,
            });
          }
        }
        const roomId = conversation.space?.kind === 'room' ? conversation.space.id : null;
        const duty = builtInInstructions(binding.built_in_role, conversation.bot_id, roomId);
        const currentFolderBundle = collectBotContextBundle(this.platform.dataRoot, conversation.bot_id);
        const alreadyHasMemoryFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"bot_memory"'));
        if (!alreadyHasMemoryFact && currentFolderBundle?.privateMemory?.length) {
          facts.push({
            ...textMessage({
              type: 'bot_memory',
              files: currentFolderBundle.privateMemory.map(item => (
                item.content.length <= 1600
                  ? { path: item.path, content: item.content }
                  : { path: item.path, summary: `${item.content.slice(0, 260)}…`, size: item.content.length, read_hint: '用 read({ref:{kind:"bot",id},path}) 读取全文' }
              )),
            }),
            view_revision: authorizedView,
          });
        }
        if (this.platform.knowledge) {
          const knowledgeItems = this.platform.knowledge.list();
          const knowledgePayload = knowledgeItems.slice(0, 14).map(({ path, title, summary, size }) => ({ path, title, summary, size }));
          const knowledgeSig = JSON.stringify(knowledgePayload.map(k => [k.path, k.size]));
          const lastKnowledgeSig = job.lastSharedKnowledgeSig ?? null;
          if (knowledgePayload.length && knowledgeSig !== lastKnowledgeSig) {
            job.lastSharedKnowledgeSig = knowledgeSig;
            facts.push({
              ...textMessage({
                type: 'shared_knowledge_index',
                items: knowledgePayload,
              }),
              view_revision: authorizedView,
            });
          }
        }
        if (!isEggBot && isRoomConversation && roomId && this.platform.roomSharedResults) {
          const shared = this.platform.roomSharedResults(roomId, { excludeBotId: conversation.bot_id, limit: 10 });
          if (shared.files.length || shared.sessions.length) {
            const sharedSig = JSON.stringify([
              shared.files.map(f => [f.id, f.revision]),
              shared.sessions.map(s => [s.id, s.updated_at]),
            ]);
            if (sharedSig !== (job.lastRoomSharedResultsSig ?? null)) {
              job.lastRoomSharedResultsSig = sharedSig;
              facts.push({
                ...textMessage({
                  type: 'room_shared_results',
                  room: roomId,
                  usage: '本群共享成果库（同伴已落盘的群文件与已完成查证会话），可直接用 read({ref}) 复用，避免重复盲查；你有复用价值的快照/清单也可 save_file({space:{kind:"room",id},path,content_or_source}) 共享给同伴。',
                  ...(shared.files.length ? { room_files: shared.files } : {}),
                  ...(shared.sessions.length ? { peer_completed_sessions: shared.sessions } : {}),
                }),
                view_revision: authorizedView,
              });
            }
          }
        }
        const alreadyHasVaultFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"vault_index"'));
        if (!isEggBot && (isRoomConversation || isPiSession) && !alreadyHasVaultFact && this.platform.secrets?.listVaultCatalog) {
          const vaultItems = this.platform.secrets.listVaultCatalog().items || [];
          if (vaultItems.length) {
            facts.push({
              ...textMessage({
                type: 'vault_index',
                usage: '在 exec 的 shell/node/args/stdin 中直接使用以下 {{vault:<id>.<key>}} 替代符，执行器运行前自动替换并脱敏，明文永不进上下文。',
                items: vaultItems.slice(0, 24).map(item => ({
                  id: item.id,
                  name: item.name,
                  category: item.category,
                  ...(item.note ? { note: item.note } : {}),
                  fields: (item.fields || []).map(f => ({
                    label: f.label,
                    placeholder: f.placeholder,
                    ...(f.env_name ? { env_name: f.env_name } : {}),
                  })),
                })),
              }),
              view_revision: authorizedView,
            });
          }
        }
        const alreadyHasUserProfileFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"user_profile"'));
        if ((isRoomConversation || isPiSession) && !alreadyHasUserProfileFact) {
          facts.push({
            ...textMessage({
              type: 'user_profile',
              displayName: currentUserName,
            }),
            view_revision: authorizedView,
          });
        }
        const alreadyHasHostProfileFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"host_profile"'));
        if ((isRoomConversation || isPiSession) && !alreadyHasHostProfileFact) {
          const currentHostProfile = readHostProfile(this.platform.dataRoot).content.trim();
          if (currentHostProfile || isRoomConversation) {
            facts.push({
              ...textMessage({
                type: 'host_profile',
                path: 'host-profile.md',
                content: currentHostProfile || null,
                ...(!currentHostProfile && isRoomConversation ? { hint: '暂无记录；若已摸清用户擅长/不熟领域或长期偏好，可顺手用 save_file({ space:{kind:"user",id:"user"}, path:"host-profile.md", content_or_source:"..." }) 精简记下（严禁密钥/隐私）。' } : {}),
              }),
              view_revision: authorizedView,
            });
          }
        }
        const previousExactFacts = new Set();
        const latestGroupedFacts = new Map();
        for (const message of sameRun) {
          if (!message.runtime_fact) continue;
          const sig = runtimeFactSignature(message.content[0]?.text);
          if (sig.group) latestGroupedFacts.set(sig.group, sig.key);
          else previousExactFacts.add(sig.key);
        }
        const newFacts = [];
        for (const message of facts) {
          const sig = runtimeFactSignature(message.content[0]?.text);
          if (sig.group) {
            if (latestGroupedFacts.get(sig.group) === sig.key) continue;
            latestGroupedFacts.set(sig.group, sig.key);
          } else {
            if (previousExactFacts.has(sig.key)) continue;
            previousExactFacts.add(sig.key);
          }
          newFacts.push({ ...message, runtime_fact: true });
        }
        const unsentReminder = pendingUnsentCheckMessage;
        pendingUnsentCheckMessage = null;
        const tail = [
          ...newFacts,
          ...forkPublicTail,
          ...roomInputs,
          ...fresh,
          ...(unsentReminder ? [unsentReminder] : []),
        ];
        const system = { ...systemBase, content: buildSystemContent({ isRoomConversation, binding, duty, botId: conversation.bot_id, folderBundle: currentFolderBundle }) };
        let prompt = boundary.publicRoom
          ? await fitRoomHistory(job, compress, system, sameRun, tail, inputBudget, boundary, calibrationRatio, currentUserName)
          : await this.fit(job, compress, system, history, sameRun, tail, inputBudget, boundary, calibrationRatio);
        lastRawEstimate = contextTokens(prompt, 1);
        check();
        const sharedPrefix = isRoomConversation ? prompt.filter(message => message.public_event_id && !message.fork_public_event) : [];
        const cachePoint = sharedPrefix.at(-1);
        const previousCacheId = inbox.conversation(conversation.id)?.room_cache_through_message_id ??
          original.findLast(message => message.roomCacheThroughMessageId)?.roomCacheThroughMessageId;
        roomCache = cachePoint ? { current: cachePoint.content[0].text, throughMessageId: cachePoint.public_event_id,
          previous: sharedPrefix.find(message => message.public_event_id === previousCacheId)?.content[0].text } : undefined;
        modelEventIds = [...new Set(prompt.flatMap(message => message.origin_event_ids || []).filter(id => currentIds.has(id)))];
        appendAtFetch = tail.filter(message => prompt.includes(message));
        const hasReceipt = boundary.current.some(event => event?.type === 'call.receipt' || event?.type === 'work.tool');
        job.onModelStep?.({
          toolCount: job.toolCallCount || 0,
          lastTool: job.lastToolName || null,
          hasReceipt,
        });
        this.emit('engine.request', { bot_id: conversation.bot_id, conversation_id: conversation.id, run_id: runId, model: model.id,
          thinking_level: binding.model.thinking_level, tool_count: tools.length, event_ids: modelEventIds });
        return { context: { ...request.context, messages: prompt, tools } };
      } catch (error) { failure = error; throw error; }
    };
    agent.beforeToolCall = async () => {
      try {
        await job.checkInstallation();
        check();
        const view = await job.view();
        if (view.view_revision !== authorizedView) throw runtimeFailure('access_changed', 'Execution authorization changed before tool submission', 409);
        check();
      } catch (error) { failure = error; throw error; }
    };
    agent.finishTurn = async ({ message, toolResults }) => {
      if (signal.aborted || failure || ['error', 'aborted', 'length'].includes(message.stopReason)) return { action: 'end' };
      if (message.stopReason === 'stop' && job.hasNewInput(boundary.current.map(event => event.id))) return { action: 'continue' };
      if (message.stopReason === 'stop') {
        if (isRoomConversation && nudgedUnsentCycleKey !== currentCycleKey && !cycleSentMessage && !inbox.hasOpenWaits(runId)) {
          const plainText = (message.content || [])
            .filter(part => part.type === 'text' && typeof part.text === 'string')
            .map(part => part.text)
            .join('')
            .trim();
          const looksIntentionalSilence = !plainText || /^(?:静默|保持静默|无需发言|无需回复|不打扰|已处理|跳过|silent|no reply)[\s。！.!]*$/i.test(plainText);
          const wokenByUserOrReceipt = (boundary?.current || []).some(event =>
            (event?.type === 'message' && event.author?.kind === 'user') ||
            (event?.type === 'call.receipt' && event.status === 'completed'));
          if (!looksIntentionalSilence && (cycleClosedTask || (wokenByUserOrReceipt && plainText.length >= 40))) {
            nudgedUnsentCycleKey = currentCycleKey;
            pendingUnsentCheckMessage = {
              ...textMessage({
                type: 'unsent_text_check',
                note: '你刚才输出了一段总结文本，但未调用 send，群里用户看不到。若这是要给用户的回复或任务交付汇报，请立即调用 send（省略 to 默认发本群，带 end_turn:true）发出；若你本意就是保持静默不打扰，请直接回复“静默”结束。',
              }),
              view_revision: authorizedView,
              unsent_check: true,
            };
            return { action: 'continue' };
          }
        }
        job.finishInput();
      }
      if (isRoomConversation && message.stopReason === 'toolUse') {
        const toolCalls = (message.content || []).filter(part => part.type === 'toolCall');
        const callRecordsByModelId = new Map(inbox.calls(runId).map(call => [call.model_call_id, call]));
        for (const part of toolCalls) {
          const rec = callRecordsByModelId.get(part.id);
          if (part.name === 'send' && rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id)) {
            cycleSentMessage = true;
          }
          if (part.name === 'update_task' && rec?.state === 'completed') {
            const nextStatus = rec.result?.status || part.arguments?.status;
            if (nextStatus === 'completed' || nextStatus === 'waiting' || nextStatus === 'awaiting_user') cycleClosedTask = true;
          }
        }
        if (!job.hasNewInput(boundary.current.map(event => event.id))) {
          const allowedEndTools = new Set(['send', 'open_session', 'send_input', 'update_task']);
          if (toolCalls.length > 0 && toolCalls.every(part => allowedEndTools.has(part.name))) {
            const hasToolError = Array.isArray(toolResults) && toolResults.some(res => res?.isError);
            if (!hasToolError) {
              const sendCalls = toolCalls.filter(part => part.name === 'send');
              const dispatchCalls = toolCalls.filter(part => part.name === 'open_session' || part.name === 'send_input');
              const endTurnCandidates = [...sendCalls, ...dispatchCalls];
              const requestedEndTurn = endTurnCandidates.some(part => part.arguments?.message?.end_turn === true || part.arguments?.end_turn === true);
              const allSendsDelivered = sendCalls.every(part => {
                const rec = callRecordsByModelId.get(part.id);
                return rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id);
              });
              const allDispatchesAccepted = dispatchCalls.every(part => {
                const rec = callRecordsByModelId.get(part.id);
                return ['completed', 'submitted'].includes(rec?.state) && rec.result?.executed !== false && rec.result?.status !== 'room_activity_changed';
              });
              if (endTurnCandidates.length > 0 && requestedEndTurn && allSendsDelivered && allDispatchesAccepted) {
                outcome = responseResult(message, completedEvents);
                inbox.putRun({ id: runId, model_outcome: outcome, model_outcome_uses_view: authorizedView });
                job.finishInput();
                terminalOutputCompleted = true;
                return { action: 'end' };
              }
            }
          }
        }
      }
    };
    const abort = () => agent.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (true) {
        check();
        job.preemptedForActivity = false;
        job.fastReadInterrupted = false;
        failure = null;
        last = null;
        terminalOutputCompleted = false;
        try {
          await agent.prompt(textMessage({ type: 'execution_boundary', run_id: runId }));
        } catch (promptError) {
          if ((job.preemptedForActivity || job.fastReadInterrupted) && !signal.aborted) continue;
          throw promptError;
        }
        if (signal.aborted) signal.throwIfAborted();
        if ((job.preemptedForActivity || job.fastReadInterrupted) &&
            ((last?.stopReason !== 'stop' && !terminalOutputCompleted) || failure?.code === 'room_activity_preempted' || failure?.code === 'fast_read_interrupted')) {
          continue;
        }
        break;
      }
      if (failure) throw failure;
      if (last?.stopReason !== 'stop' && !terminalOutputCompleted) {
        if (last?.providerFault?.code) {
          throw runtimeFailure(last.providerFault.code, last.errorMessage || 'Model authentication or quota error',
            last.providerFault.http_status || (last.providerFault.code === 'quota_exhausted' ? 402 : 401),
            { connection_id: last.providerFault.connection_id, http_status: last.providerFault.http_status });
        }
        if (last?.transportFailure?.retryable)
          throw runtimeFailure('model_transport_interrupted', last.errorMessage || 'Model connection was interrupted before output', 503,
            { phase: last.transportFailure.phase });
        throw runtimeFailure('model_response_incomplete', last?.errorMessage || 'The model did not complete the turn', 409);
      }
      return outcome;
    } finally { signal.removeEventListener('abort', abort); unsub(); }
  }

  async stream(job, model, context, { inject, neededView, onBeforeFetchError, ...options }, maxTokens, purpose) {
    await job.checkInstallation();
    job.check();
    const origin = job.context().origin;
    const view = await job.view();
    if (neededView && neededView !== view.view_revision)
      throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
    const estimate = contextTokens(context.messages || []);
    const images = [];
    if (context.messages?.some(msg => msg.role === 'toolResult' && msg.details?.content_status === 'image')) {
      const calls = new Map(job.inbox.calls(job.runId).filter(call => call.tool === 'read' && call.state === 'completed' &&
        call.args?.ref?.kind === 'file' && call.args.ref.id === call.result?.id && call.result.content_status === 'image')
        .map(call => [call.model_call_id, call.result]));
      const messages = [];
      for (const msg of context.messages) {
        const result = msg.role === 'toolResult' && msg.toolName === 'read' && msg.details?.content_status === 'image' && calls.get(msg.toolCallId);
        if (!result) { messages.push(msg); continue; }
        try {
          const image = await this.platform.files.modelImage(result, this.platform.context(job.context()));
          images.push(result);
          messages.push({ ...msg, content: [...msg.content, image] });
        } catch (error) {
          if (![403, 404, 409].includes(error.status)) throw error;
          messages.push({ ...msg, ...toolObservation(null, { content_status: 'unavailable', message: '原图当前不可读或版本已更改。' }, true) });
        }
      }
      context = { ...context, messages };
    }
    const lease = this.platform.acquireModel(job.context(), { reserve_tokens: estimate + maxTokens });
    const usageRoomId = job.conversation.space?.kind === 'room'
      ? job.conversation.space.id
      : (job.conversation.origin_room?.id
        || (job.conversation.session_id
          ? this.platform.executions.record({ kind: 'session', id: job.conversation.session_id })?.origin_room?.id
          : null)
        || null);
    const streamController = purpose === 'conversation' ? new AbortController() : null;
    const streamSignal = streamController ? AbortSignal.any([job.signal, streamController.signal]) : job.signal;
    if (streamController) job.activeStream = { controller: streamController };
    const clearActiveStream = () => {
      if (streamController && job.activeStream?.controller === streamController) job.activeStream = null;
    };
    try {
      const result = this.provider.stream(model, context, { ...options, signal: streamSignal, maxTokens,
        reasoning: job.binding.model.thinking_level,
        usageContext: { purpose, botId: origin.bot_id, roomId: usageRoomId,
          sessionId: origin.session_id || origin.conversation_id, runId: origin.run_id, parentCallId: job.conversation.open_call_id,
          chargeAccount: 'host', hostUsageId: lease.id, submittedBy: job.context().submitted_by },
        beforeFetch: async () => {
          try {
            streamSignal.throwIfAborted();
            await job.checkInstallation();
            job.check();
            if ((await job.view()).view_revision !== view.view_revision)
              throw runtimeFailure('access_changed', 'Execution authorization changed before model transport', 409);
            job.check();
            streamSignal.throwIfAborted();
            const currentModel = boundModel(this.model, job.binding.model);
            if (images.length) {
              const current = this.platform.context(job.context());
              if (!currentModel.input.includes('image') || images.some(result =>
                this.platform.files.getProjection(result.id, current).projection.revision !== result.revision))
                throw runtimeFailure('access_changed', 'The image input or File revision changed before model transport', 409);
            }
            inject?.();
          } catch (error) {
            onBeforeFetchError?.(error);
            throw error;
          }
        },
      });
      void result.result().then(message => {
        lease.finish({ tokens: message.generationBudget?.input == null || message.generationBudget?.output == null ? undefined :
          message.generationBudget.input + message.generationBudget.output, outcome: message.stopReason });
      },
      () => lease.finish({ outcome: 'unknown' })).finally(() => {
        clearActiveStream();
      }).catch(error => this.emit('engine.storage_error', this.clean.error(asError(error))));
      return result;
    } catch (error) { clearActiveStream(); lease.finish({ outcome: 'failed' }); throw error; }
  }

  async invoke(job, name, modelCallId, args, signal, model) {
    const { inbox, runId } = job;
    job.check();
    signal?.throwIfAborted();
    const context = job.context();
    const id = randomUUID();
    const original = { id, model_call_id: modelCallId, tool: name, run_id: runId, conversation_id: context.origin.conversation_id,
      submitted_by: context.actor, execution_actor: context.execution_actor, source_event_ids: context.origin.event_ids,
      controls: context.controls, state: 'prepared', args: this.clean(args), prepared_at: now() };
    inbox.store.putRecord(R.call, original);
    try {
      job.inToolCall = true;
      job.check();
      const persisted = { ...original, state: 'submitting' };
      inbox.store.putRecord(R.call, persisted);
      job.toolCallCount = (job.toolCallCount || 0) + 1;
      job.lastToolName = name;
      job.onToolActivity?.(name, args);
      if (job.conversation?.session_id && this.platform.executions?.appendProgress) {
        const piStep = name === 'open_session'
          ? `子任务[${args.engine || 'exec'}]: ${args.work_summary || (typeof args.input === 'string' ? args.input : args.input?.shell || args.input?.script || '')}`
          : name === 'read'
            ? `读取[${args.ref?.kind || ''}]: ${args.path || args.ref?.id || ''}`
            : name === 'find'
              ? `检索[${args.kind || ''}]: ${args.query || '列表'}`
              : `${name}`;
        this.platform.executions.appendProgress(job.conversation.session_id, piStep);
      }
      // Intra-Bot direct path: reading any clone/conversation belonging to this same Bot
      // goes straight through this Bot's own local inbox without crossing platform boundaries.
      const selfCloneConv = name === 'read' && args.ref?.kind === 'conversation' && inbox.conversation(args.ref.id);
      if (selfCloneConv && selfCloneConv.bot_id === job.conversation.bot_id && this.platform.runtime?.inspectCloneInternal) {
        const directResult = this.clean(this.platform.runtime.inspectCloneInternal(inbox, selfCloneConv, args));
        inbox.store.putRecord(R.call, { ...persisted, state: 'completed', result: directResult, finished_at: now() });
        return toolObservation(null, directResult, false, toolObservationLimitFor(model?.contextWindow));
      }
      const imageInput = name === 'read' && args.ref?.kind === 'file' && { supported: model.input.includes('image'),
        maxBytes: model.inputLimits?.images?.resize?.maxBytes };
      const result = this.clean(await this.platform.invoke(name, args, { ...context, call_id: id, signal: job.signal, imageInput }));
      if (result?.executed === false && result?.status === 'room_activity_changed' && Number.isSafeInteger(result.latest_activity_seq)) {
        job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, result.latest_activity_seq);
      } else if (job.conversation?.kind === 'room' && job.conversation?.space?.kind === 'room' && !job.conversation?.session_id &&
          (name === 'open_session' || name === 'create_bot' || name === 'create_room' || name === 'configure_room' || name === 'send')) {
        job.ownRunActivityCallIds?.add(id);
        const latestAct = this.platform.currentRoomActivitySeq?.(job.conversation.space.id);
        if (Number.isSafeInteger(latestAct)) job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, latestAct);
      }
      if (name === 'send' && result) {
        if (result.sent === false && result.status === 'room_sequence_changed' && Number.isSafeInteger(result.latest_sequence)) {
          job.seenRoomSequence = Math.max(job.seenRoomSequence ?? 0, result.latest_sequence);
        } else if (result.message?.id) {
          job.ownRunSendCallIds?.add(id);
          if (Number.isSafeInteger(result.message.sequence)) {
            job.seenRoomSequence = Math.max(job.seenRoomSequence ?? 0, result.message.sequence);
          }
        }
      }
      const returnWaits = !readTools.has(name) && result?.call_id === id
        ? (result.wait_refs ?? []).filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)) : [];
      inbox.store.transaction(() => {
        inbox.store.putRecord(R.call, { ...persisted, state: returnWaits.length ? 'submitted' : 'completed', result, finished_at: now() });
        inbox.attachReturnWaits(context.origin.conversation_id, runId, returnWaits);
      });
      let modelResult = result;
      if (name === 'send' && result?.message?.id) {
        modelResult = {
          sent: true,
          message_id: result.message.id,
          sequence: result.message.sequence,
          ...(result.prompt_id ? { prompt_id: result.prompt_id } : {}),
        };
      } else if (name === 'open_session' && result?.kind === 'session' && result?.id) {
        modelResult = {
          kind: 'session',
          id: result.id,
          execution_ref: result.execution_ref,
          engine: result.engine,
          status: result.status,
          ...(result.work_summary ? { work_summary: result.work_summary } : {}),
          input_revision: result.input_revision,
          can_steer: result.can_steer,
          can_continue: result.can_continue,
          ...(result.wait_guidance ? { wait_guidance: result.wait_guidance } : {}),
          ...(result.next_step ? { next_step: result.next_step } : {}),
          ...(result.output !== undefined ? { output: result.output } : {}),
          ...(result.error ? { error: result.error } : {}),
        };
      }
      return toolObservation(readTools.has(name) ? null : id, modelResult, false, toolObservationLimitFor(model?.contextWindow));
    } catch (error) {
      const code = error.status && error.status < 500 ? 'failed' : 'unknown';
      const result = { ...this.clean.error(asError(error)), state: code, result_ref: { kind: 'call', id } };
      inbox.store.putRecord(R.call, { ...original, state: code, result, finished_at: now() });
      return toolObservation(readTools.has(name) ? null : id, result, true, toolObservationLimitFor(model?.contextWindow));
    } finally {
      job.inToolCall = false;
    }
  }

  async fit(job, compress, system, history, transcript, tail, budget, boundary, calibrationRatio = 1) {
    const currentTime = Date.now();
    let currentTranscript = transcript;
    let current = [...currentTranscript, ...tail];
    const baseKey = job.conversation.id;
    const rawStored = job.inbox.store.getRecord(R.checkpoint, baseKey);
    const stored = rawStored && job.canRetainAuthorizationView(rawStored.view_revision, boundary.view_revision)
      ? rawStored
      : null;
    const prefix = value => value ? [textMessage({ type: 'derived_history', covered_through: value.through, text: value.summary }, value.time)] : [];
    const historyIds = history.map(message => message.public_event_id);
    let covered = stored ? historyIds.indexOf(stored.through) + 1 : 0;
    let summary = covered ? stored : null;
    let prior = history.slice(covered);
    let messages = [system, ...prefix(summary), ...prior, ...current];
    if (contextTokens(messages, calibrationRatio) <= budget) return messages;

    // 1) Iterative ~50% chunk compression of prior history (never silently drop messages with prior.slice(1) and never strip long-term rules first).
    while (prior.length && contextTokens(messages, calibrationRatio) > budget) {
      const fixedTokens = contextTokens([system, ...current], calibrationRatio);
      const keepTokens = Math.min(Math.floor(budget * 0.45), Math.max(0, budget - fixedTokens - 4000));
      let keep = prior.length, used = 0;
      while (keep > 0) {
        const cost = contextTokens([prior[keep - 1]], calibrationRatio);
        if (used + cost > keepTokens) break;
        used += cost;
        keep--;
      }
      if (keep === 0) break;
      const summarySystem = { role: 'system', content: NON_ROOM_SUMMARY_PROMPT, timestamp: currentTime };
      const compressBaseTokens = contextTokens([summarySystem, textMessage({ previous: summary?.summary, history: [] })], calibrationRatio) + 128;
      const compressAvailable = Math.max(512, budget - compressBaseTokens);
      const chunkBudget = Math.min(Math.floor(budget * 0.55), compressAvailable);
      const chunk = [];
      let tokens = 0;
      for (const message of prior.slice(0, keep)) {
        const cost = contextTokens([message], calibrationRatio);
        if (cost > compressAvailable && chunk.length === 0) break;
        if (chunk.length && tokens + cost > chunkBudget) break;
        tokens += cost;
        chunk.push(message);
      }
      if (chunk.length) {
        const checkpointPrompt = textMessage({ previous: summary?.summary, history: chunk.map(message => JSON.parse(message.content[0].text)) });
        const answer = await compress([summarySystem, checkpointPrompt]);
        job.check();
        const text = answer?.stopReason === 'stop' && answer.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim();
        if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
        covered += chunk.length;
        summary = { id: baseKey, through: historyIds[covered - 1], summary: text, time: currentTime, view_revision: boundary.view_revision };
        job.inbox.store.putRecord(R.checkpoint, summary);
        prior = prior.slice(chunk.length);
        messages = [system, ...prefix(summary), ...prior, ...current];
        continue;
      }

      // 1b) Single oversized history record exceeds compressAvailable: fold it in bounded sequential segments so compress() stays within the model window.
      let parsedRecord;
      try { parsedRecord = JSON.parse(prior[0].content[0].text); } catch { parsedRecord = { text: prior[0].content[0].text }; }
      const partBudget = Math.max(256, Math.min(Math.floor(budget * 0.45), compressAvailable));
      const parts = splitOversizedCompressionRecord(parsedRecord, partBudget, calibrationRatio);
      let runningSummary = summary?.summary;
      for (const part of parts) {
        const answer = await compress([
          summarySystem,
          textMessage({ previous: runningSummary, history: [part] }),
        ]);
        job.check();
        const text = answer?.stopReason === 'stop' && answer.content.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
        if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
        runningSummary = text;
      }
      covered += 1;
      summary = { id: baseKey, through: historyIds[covered - 1], summary: runningSummary, time: currentTime, view_revision: boundary.view_revision };
      job.inbox.store.putRecord(R.checkpoint, summary);
      prior = prior.slice(1);
      messages = [system, ...prefix(summary), ...prior, ...current];
    }

    if (contextTokens(messages, calibrationRatio) <= budget) return messages;

    // 2) Only if prior history is fully compacted and the active turn's tool transcript still exceeds the physical ceiling,
    // fold older oversized tool outputs while preserving the most recent 4 tool results.
    let foldedOnce = false;
    while (currentTranscript.length && contextTokens(messages, calibrationRatio) > budget) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, tail, foldedOnce ? 0 : 4);
      foldedOnce = true;
      currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
      current = pruned.privateTurn;
      messages = [system, ...prefix(summary), ...prior, ...current];
    }

    if (contextTokens(messages, calibrationRatio) <= budget) return messages;
    throw runtimeFailure('context_limit', 'The active turn exceeds the model context window', 413);
  }

  stop() { this.provider.stop(); }
}

function responseResult(message, events) {
  return { eventIds: [...events], text: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
    model: message.model, response_id: message.responseId };
}
