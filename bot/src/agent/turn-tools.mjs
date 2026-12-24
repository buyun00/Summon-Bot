import { groupLeadRole, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { resolveSearchSurface } from '../../../capabilities/services/web-search.mjs';

const MAIN_EXEC_REFLECT_EVERY = 3;
const PI_STEP_REFLECT_START = 10;
const PI_STEP_REFLECT_EVERY = 6;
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
  } else if (piWatch.stepCount === PI_STEP_REFLECT_START && piWatch.execCount >= 6) {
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
  const piDisallowedTools = new Set(['send', 'configure_session', 'create_bot', 'create_room', 'detach_to_focus', 'promote_focus', 'configure_room', 'configure_bot', 'set_wakeup', 'record_memory', 'manage_settings', 'manage_update', 'manage_hub', 'manage_webhooks']);
  const eggbotAllowedTools = new Set(['find', 'read', 'inspect_visual', 'send', 'create_bot', 'configure_bot', 'create_room', 'configure_room', 'save_file', 'record_memory', 'manage_field', 'manage_settings']);
  // #09: Scope internal work conversations by work_kind so research/progress/team_management cannot bypass main conversation authority!
  const workKind = conversation?.work_kind || null;
  const currentRoomRecord = (isRoomConversation && conversation?.space?.kind === 'room' && conversation.space.id)
    ? engine.platform.store?.get?.('rooms', conversation.space.id)
    : null;
  const canDetachToFocus = Boolean(
    isRoomConversation && !isPiSession && !isEggBot && !workKind
    && conversation?.space?.kind === 'room'
    && conversation.space.id === summonHubRoomId
    && job.binding?.built_in_role?.id === groupLeadRole,
  );
  const canPromoteFocus = Boolean(
    isRoomConversation && !isPiSession && !isEggBot && !workKind
    && currentRoomRecord
    && currentRoomRecord.room_lifecycle === 'focus'
    && (currentRoomRecord.lead_bot_id === conversation.bot_id || job.binding?.built_in_role?.id === groupLeadRole),
  );
  const workKindAllowedTools = {
    team_management: new Set(['find', 'read', 'inspect_visual', 'send', 'web_search', 'open_session', 'create_bot', 'configure_bot', 'create_room', 'configure_room', 'save_file', 'record_memory', 'manage_field', 'manage_settings']),
    progress: new Set(['find', 'read', 'inspect_visual', 'send', 'update_task', 'manage_field', 'set_wakeup', 'web_search', 'open_session']),
    research: new Set(['find', 'read', 'inspect_visual', 'web_search', 'manage_field', 'open_session']),
  };
  const workKindFieldActions = {
    team_management: new Set(['set_temporary_focus', 'clear_temporary_focus', 'register_watch', 'clear_watch', 'signal', 'record_idea']),
    progress: new Set(['post', 'signal', 'claim_step', 'contribute_step', 'resolve', 'dismiss']),
    research: new Set(['register_watch', 'clear_watch', 'record_idea', 'object_decision', 'signal']),
  };
  const baseSpecs = isPiSession
    ? engine.toolSpecs.filter(spec => !piDisallowedTools.has(spec.name))
    : (workKind && workKindAllowedTools[workKind])
      ? engine.toolSpecs.filter(spec => workKindAllowedTools[workKind].has(spec.name))
      : (isRoomConversation && isEggBot)
        ? engine.toolSpecs.filter(spec => eggbotAllowedTools.has(spec.name))
        : engine.toolSpecs;
  const specs = baseSpecs.filter(spec => {
    if (spec.name === 'detach_to_focus' && !canDetachToFocus) return false;
    if (spec.name === 'promote_focus' && !canPromoteFocus) return false;
    return true;
  });
  const tools = specs.map(({ name, description, inputSchema, toPlatformArgs }) => ({ name, label: name, description, parameters: inputSchema,
    execute: async (modelId, args, toolSignal) => {
      const platformArgs = toPlatformArgs ? toPlatformArgs(args) : args;
      if (workKind && ['research', 'progress', 'team_management'].includes(workKind) && name === 'open_session') {
        const reqEngine = String(platformArgs?.engine || '').trim();
        // Full investigation empowerment: exec is ALWAYS allowed in real workspace; external work engines stay read-only so write engineering stays coordinated by main.
        if (reqEngine !== 'exec' && platformArgs?.access !== 'read') {
          return {
            content: [{ type: 'text', text: JSON.stringify({
              code: 'work_channel_engine_readonly',
              message: `内部工作对话（${workKind}）可直接调用 exec 写脚本查证，或调用外部工作引擎做只读调研（access:"read"）；写型工程派单请交回核心主对话统一协调。`,
            }) }],
            details: { code: 'work_channel_engine_readonly' },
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
              message: `工作对话（${workKind}）无权执行 summon_manage_field(action:"${fieldAction}")；提案、异议裁决与用户授权反馈归属核心主对话（main）统一处理。`,
            }) }],
            details: { code: 'work_kind_field_action_forbidden', work_kind: workKind, action: fieldAction },
            isError: true,
          };
        }
      }
      const targetEngine = name === 'open_session' ? String(platformArgs?.engine || '').trim() : '';
      let observation = await engine.invoke(job, name, modelId, platformArgs, toolSignal, model);
      let parsedObs = null;
      try { parsedObs = JSON.parse(observation?.content?.[0]?.text || ''); } catch {}
      if (isRoomConversation && name === 'open_session' && !observation?.isError && parsedObs?.executed !== false) {
        if (targetEngine === 'exec') {
          cycleExecCount++;
          if (cycleExecCount >= MAIN_EXEC_REFLECT_EVERY && cycleExecCount % MAIN_EXEC_REFLECT_EVERY === 0) {
            observation = appendToolNotice(
              observation,
              'exec_reflection_checkpoint',
              `【强反思检查点 · 已连续执行 ${cycleExecCount} 次 exec】停下来严肃评估一下：你已经连续用 exec 跑了 ${cycleExecCount} 轮命令。如果这其实是一个需要多步读改代码、深度排查或反复试错的工作，请立刻改派工作台里最合适的工作引擎（如 codex / agy / claude-code）或 pi 去专注完成，别把主对话当成交互终端一点点磨。平台不会硬断你——如果你认真评估后认为确实没必要启工作引擎、再补几步 exec 就能干净收尾，完全可以继续。`,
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
        if (piWatch.stepCount >= PI_STEP_REFLECT_START && (piWatch.stepCount - PI_STEP_REFLECT_START) % PI_STEP_REFLECT_EVERY === 0) {
          observation = appendToolNotice(
            observation,
            'pi_reflection_checkpoint',
            `【强反思检查点 · Pi 已执行 ${piWatch.stepCount} 步（含 ${piWatch.execCount} 次 exec）】请立刻严肃评估：当前工作是否已经超出轻量 Pi 的最佳效率区间，需要按四段结构带证据交卷回主对话并建议升级交给外部重型工作引擎（codex / agy / claude-code）？平台不会硬断你——如果你判断确实快收尾且无需换引擎，完全可以继续执行。`,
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

  const isPiToolsExhausted = () => false;

  return { tools, refreshToolProgress, isPiToolsExhausted };
}

/**
 * Dynamically adjust turn tools from the live search surface so tool declarations
 * stay synchronized with the bound model, inline native search, work engines, and fallback rules.
 */
export function resolveDynamicRequestTools(engine, job, model, baseTools, { isPiSession = false } = {}) {
  const hasWebSearchTool = baseTools.some(t => t.name === 'web_search');
  if (!hasWebSearchTool) return baseTools;
  let surface;
  try {
    surface = resolveSearchSurface(engine.platform, {
      connectionId: job.binding?.model?.connection_id || null,
      modelId: model?.id || job.binding?.model?.model_id || null,
      thinkingLevel: job.binding?.model?.thinking_level ?? null,
      hasCustomTools: true,
      purpose: isPiSession ? 'pi_session' : 'conversation',
    });
  } catch {
    return baseTools;
  }

  // When native web_search is declared directly in this chat request, omit the duplicate custom function tool.
  if (surface.inline_native.has_web) {
    return baseTools.filter(t => t.name !== 'web_search');
  }

  const cur = surface.current_model;
  const curWeb = cur.web_search;
  const curX = cur.x_search;
  const hasEngines = surface.dispatchable_work_engines.length > 0;
  const hasOtherConns = surface.other_search_connections.length > 0;
  const fallbackEligible = surface.basic_fallback.eligible;

  // No usable isolated native search, no fallback, and no other search connections -> omit so AI dispatches engines directly.
  if (!curWeb.usable && !curX.usable && !fallbackEligible && !hasOtherConns) {
    return baseTools.filter(t => t.name !== 'web_search');
  }

  let dynamicDesc;
  if (curWeb.usable && curWeb.mode === 'isolated') {
    const connLabel = cur.connection_name || cur.connection_id || 'current connection';
    const xNote = curX.usable ? ' Also supports source:"x".' : '';
    dynamicDesc = `Isolated native search bound to current connection "${connLabel}" (${cur.model_id || ''}).${xNote} Never silently spends another account; pass explicit connection only when authorized. For deep investigation or insufficient evidence, dispatch a work engine directly via summon_open_session.`;
  } else if (fallbackEligible) {
    dynamicDesc = 'Basic keyless public web search fallback (Parallel MCP; active only because current model has no native search and no dispatchable work engines are available). Use strictly for public queries, initial Q&A, and finding official work-engine setup docs; supports optional public url for reading. Never pass private context, workspace files, credentials, or internal/signed URLs. Does not support X posts or deep research.';
  } else {
    const engineHint = hasEngines
      ? `Enabled work engines (${surface.dispatchable_work_engines.map(e => e.id).join(', ')}) are default web-capable — prefer dispatching open_session directly instead of spending another account. `
      : '';
    dynamicDesc = `Current model (${cur.model_id || 'bound'}) has no usable native search. ${engineHint}Call web_search only with an explicit authorized connection (from workbench_static.search_capabilities.other_connections); never auto-switches accounts.`;
  }

  return baseTools.map(tool => (tool.name === 'web_search' ? { ...tool, description: dynamicDesc } : tool));
}
