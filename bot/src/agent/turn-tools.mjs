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

export function getPiWatch(watches, sessionId) {
  let state = watches.get(sessionId);
  if (!state) {
    if (watches.size >= 200) {
      const oldestKey = watches.keys().next().value;
      if (oldestKey) watches.delete(oldestKey);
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
      contextNoticeSent: false,
    };
    watches.set(sessionId, state);
  }
  return state;
}

function emitPiAlert(platform, sessionId, piWatch, kind, severity, summary, suggestedAction = 'upgrade_engine') {
  if (!piWatch || piWatch.alertCount >= PI_MAX_ALERTS_PER_SESSION) return;
  const nowMs = Date.now();
  const lastAt = piWatch.lastAlertAtByKind.get(kind) || 0;
  if (nowMs - lastAt < PI_ALERT_COOLDOWN_MS) return;
  piWatch.lastAlertAtByKind.set(kind, nowMs);
  piWatch.alertCount++;
  try {
    platform.deliverSessionAlert?.(sessionId, {
      severity,
      kind,
      summary,
      suggested_action: suggestedAction,
      step_count: piWatch.stepCount,
      recent_steps: [...piWatch.recentSteps],
    });
  } catch {}
}

function recordPiSignal(platform, sessionId, piWatch, { failed, errCode = null, stepLabel = '', isExec = false, execFp = '', reportObserver = true, toolName = 'exec', errText = '' }) {
  if (!piWatch) return;
  if (stepLabel) {
    piWatch.recentSteps.push(failed && errCode ? `${stepLabel} -> 失败(${errCode})` : `${stepLabel}${failed ? ' -> 失败' : ''}`);
    if (piWatch.recentSteps.length > 4) piWatch.recentSteps.splice(0, piWatch.recentSteps.length - 4);
  }
  if (reportObserver) {
    try {
      platform.runtime?.taskObserver?.onSignal(sessionId, {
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
    emitPiAlert(platform, sessionId, piWatch,
      'failure_streak',
      'warn',
      `轻量 Pi 会话在第 ${piWatch.stepCount} 步出现连续失败（连败 ${piWatch.consecutiveFailures} 次，近 ${piWatch.recentOutcomes.length} 步失败 ${recentFailCount} 次${errCode ? `，最近报错 ${errCode}` : ''}），疑似陷入死胡同或超出轻量能力圈。`,
      'upgrade_engine',
    );
  } else if (failed && piWatch.recentErrorCodes.length === 3 && piWatch.recentErrorCodes.every(code => code === piWatch.recentErrorCodes[0])) {
    emitPiAlert(platform, sessionId, piWatch,
      'loop_stall',
      'warn',
      `轻量 Pi 会话连续 3 次触发同一错误（${piWatch.recentErrorCodes[0]}），疑似原地打转。`,
      'upgrade_engine',
    );
  } else if (failed && isExec && piWatch.recentFailedExecFingerprints.length === 3 &&
      piWatch.recentFailedExecFingerprints.every(fp => fp === piWatch.recentFailedExecFingerprints[0])) {
    const preview = piWatch.recentFailedExecFingerprints[0].split('|').slice(2).join('|').slice(0, 80);
    emitPiAlert(platform, sessionId, piWatch,
      'loop_stall',
      'warn',
      `轻量 Pi 会话连续 3 次执行同一失败命令（${preview}），疑似原地打转。`,
      'steer',
    );
  } else if (piWatch.stepCount === PI_STEP_SOFT_LIMIT && piWatch.execCount >= 6) {
    emitPiAlert(platform, sessionId, piWatch,
      'call_storm',
      'warn',
      `轻量 Pi 会话已执行 ${piWatch.stepCount} 步（含 ${piWatch.execCount} 次 exec）仍未收敛，疑似调用风暴或任务超出轻量范围。`,
      'upgrade_engine',
    );
  }
}

export function createTurnTools(engine, job, model, { isPiSession, isRoomConversation, isEggBot }) {
  const { inbox, conversation, runId } = job;
  const piWatch = isPiSession ? engine.getPiWatch(conversation.session_id) : null;
  let cycleExecCount = 0;
  const piDisallowedTools = new Set(['send', 'configure_session', 'create_bot', 'create_room', 'configure_room', 'configure_bot', 'set_wakeup', 'record_memory', 'manage_settings', 'manage_update', 'manage_hub', 'manage_webhooks']);
  const eggbotAllowedTools = new Set(['find', 'read', 'send', 'create_bot', 'configure_bot', 'create_room', 'configure_room', 'save_file', 'record_memory', 'manage_field', 'manage_settings']);
  // #09: Scope internal work conversations by work_kind so research/progress/team_management cannot bypass main conversation authority!
  const workKind = conversation?.work_kind || null;
  const workKindAllowedTools = {
    team_management: new Set(['find', 'read', 'send', 'create_bot', 'configure_bot', 'create_room', 'configure_room', 'save_file', 'record_memory', 'manage_field', 'manage_settings']),
    progress: new Set(['find', 'read', 'send', 'update_task', 'manage_field', 'set_wakeup', 'web_search']),
    research: new Set(['find', 'read', 'web_search', 'manage_field', 'open_session']),
  };
  const workKindFieldActions = {
    team_management: new Set(['set_temporary_focus', 'clear_temporary_focus', 'register_watch', 'clear_watch', 'signal', 'record_idea']),
    progress: new Set(['post', 'signal', 'claim_step', 'contribute_step', 'resolve', 'dismiss']),
    research: new Set(['register_watch', 'clear_watch', 'record_idea', 'object_decision', 'signal']),
  };
  const specs = isPiSession
    ? engine.toolSpecs.filter(spec => !piDisallowedTools.has(spec.name))
    : (workKind && workKindAllowedTools[workKind])
      ? engine.toolSpecs.filter(spec => workKindAllowedTools[workKind].has(spec.name))
      : (isRoomConversation && isEggBot)
        ? engine.toolSpecs.filter(spec => eggbotAllowedTools.has(spec.name))
        : engine.toolSpecs;
  const tools = specs.map(({ name, description, inputSchema, toPlatformArgs }) => ({ name, label: name, description, parameters: inputSchema,
    execute: async (modelId, args, toolSignal) => {
      const platformArgs = toPlatformArgs ? toPlatformArgs(args) : args;
      if (workKind === 'research' && name === 'open_session') {
        const reqEngine = String(platformArgs?.engine || '').trim();
        if (platformArgs?.access !== 'read' || reqEngine === 'exec') {
          return {
            content: [{ type: 'text', text: JSON.stringify({
              code: 'research_readonly_only',
              message: reqEngine === 'exec'
                ? '研究工作对话禁止直接启动无沙盒隔离的 exec Shell；请直接使用平台只读工具 read / find / web_search 查证原件。'
                : '研究工作对话仅允许只读调研（open_session 须传 access:"read"）；写型工程与对外拍板必须交回核心主对话。',
            }) }],
            details: { code: 'research_readonly_only' },
            isError: true,
          };
        }
      }
      if (workKind && name === 'manage_field' && workKindFieldActions[workKind]) {
        const fieldAction = String(platformArgs?.action || '').trim();
        if (!workKindFieldActions[workKind].has(fieldAction)) {
          return {
            content: [{ type: 'text', text: JSON.stringify({
              code: 'work_kind_field_action_forbidden',
              work_kind: workKind,
              action: fieldAction,
              allowed_actions: [...workKindFieldActions[workKind]],
              message: `工作对话（${workKind}）无权执行 manage_field(action:"${fieldAction}")；提案、异议裁决与用户授权反馈归属核心主对话（main）统一处理。`,
            }) }],
            details: { code: 'work_kind_field_action_forbidden', work_kind: workKind, action: fieldAction },
            isError: true,
          };
        }
      }
      const targetEngine = name === 'open_session' ? String(platformArgs?.engine || '').trim() : '';
      const isMainExec = isRoomConversation && name === 'open_session' && targetEngine === 'exec';
      if (isMainExec && cycleExecCount + 1 >= MAIN_EXEC_HARD_LIMIT) {
        return {
          content: [{ type: 'text', text: JSON.stringify({
            code: 'main_exec_budget_exceeded',
            cycle_exec_count: cycleExecCount,
            hard_limit: MAIN_EXEC_HARD_LIMIT,
            message: `本唤醒周期内主对话已连续执行 ${cycleExecCount} 次 exec（达到第 ${MAIN_EXEC_HARD_LIMIT} 次硬截断阈值），禁止继续把主对话当交互终端。请立即收口并把当前已核实线索整包派给 pi（轻量多步小任务/核查/脚本）或工作台中对口的可用工具（读改源码/复杂排障），派发时带 end_turn:true 等待异步回执。`,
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
      let observation = await engine.invoke(job, name, modelId, platformArgs, toolSignal, model);
      let parsedObs = null;
      try { parsedObs = JSON.parse(observation?.content?.[0]?.text || ''); } catch {}
      if (isRoomConversation && name === 'open_session' && !observation?.isError && parsedObs?.executed !== false) {
        if (targetEngine === 'exec') {
          cycleExecCount++;
          if (cycleExecCount >= MAIN_EXEC_SOFT_LIMIT) {
            observation = appendToolNotice(
              observation,
              'main_exec_notice',
              `软提醒（${cycleExecCount}/${MAIN_EXEC_HARD_LIMIT}）：本唤醒周期内主对话已连续执行 ${cycleExecCount} 次 exec（第 ${MAIN_EXEC_HARD_LIMIT} 次将硬截断）。若仅剩收尾步骤请尽快完成；若已进入多步排查、反复试错或写临时脚本，请把当前线索整包转交 pi（轻量多步小任务）或工作台中对口的可用工具（读改源码/复杂排障）。`,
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
          recordPiSignal(engine.platform, conversation.session_id, piWatch, {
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
        const piConvRec = inbox.conversation(conversation.id);
        const piPeakInput = Math.max(piConvRec?.peak_input_tokens ?? 0, piConvRec?.last_input_tokens ?? 0);
        if (piPeakInput >= 120_000 && !piWatch.contextNoticeSent) {
          piWatch.contextNoticeSent = true;
          emitPiAlert(
            engine.platform,
            conversation.session_id,
            piWatch,
            'context_peak',
            'warn',
            `轻量 Pi 会话单次调用上下文峰值已达 ${Math.round(piPeakInput / 1000)}K tokens（>= 120K），建议当前阶段尽快收口交卷，下一阶段由主对话新开干净会话或升级外部工作引擎。`,
            'restart_or_upgrade',
          );
          observation = appendToolNotice(
            observation,
            'pi_context_notice',
            `上下文峰值提醒：当前轻量 Pi 会话单次调用上下文峰值已达 ${Math.round(piPeakInput / 1000)}K tokens（>= 120K）。请尽快收口交卷返回主对话；如还有下一阶段工作，请建议主对话新开干净 Pi 会话或升级外部工作引擎。`,
          );
        }
      }
      return observation;
    },
    executionMode: 'sequential' }));

  function refreshToolProgress({ current, seen, freshEvents, sameRun, callByModelId }) {
    if (isRoomConversation) {
      const freshPublicUserMsg = current.some(event => !seen.has(event.id) && isUserRoomMessage(event));
      const hasResetFresh = freshPublicUserMsg || freshEvents.some(event => isUserRoomMessage(event));
      cycleExecCount = hasResetFresh ? 0 : computeMainChainExecCount(sameRun, callByModelId, inbox, engine.platform);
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
          const callRec = event.call_id ? engine.platform.store.get('platform-calls', event.call_id) : null;
          const errCode = event.code || event.result?.code || callRec?.result?.code || 'exec_failed';
          const errText = event.result?.error || event.result?.output?.stderr || callRec?.result?.error || '异步子命令执行失败';
          recordPiSignal(engine.platform, conversation.session_id, piWatch, {
            failed: true,
            errCode,
            stepLabel: `异步子命令回执(${String(event.call_id || '').slice(0, 8)})`,
            isExec: true,
            execFp,
            toolName: 'exec',
            errText,
          });
        } else if (event.status === 'completed') {
          recordPiSignal(engine.platform, conversation.session_id, piWatch, {
            failed: false,
            isExec: true,
            execFp,
            reportObserver: false,
          });
        }
      }
    }
  }

  const isPiToolsExhausted = () => Boolean(isPiSession && piWatch && piWatch.stepCount >= PI_STEP_HARD_LIMIT);

  return { tools, refreshToolProgress, isPiToolsExhausted };
}
