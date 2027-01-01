import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { toToolDeclaration } from '@earendil-works/pi-ai';
import { protectedRuntimeDirs } from '../../../capabilities/bot-management/folders.mjs';
import { terminal } from '../../../capabilities/platform/execution-records.mjs';
import { buildSafeEnv, hostCredentialPaths } from '../../../capabilities/services/exec-environment.mjs';
import { buildWindowsPowerShellLaunch, invalidateWindowsPowerShellCache, parseWindowsPowerShellCommand } from '../../../capabilities/services/exec-shell.mjs';
import { createPathAccess, pathWithin } from '../capabilities/file-policy.mjs';
import { contextTokens, toolObservation, toolObservationLimitFor } from '../context/projection.mjs';
import { terminateTree } from './process-tools.mjs';

const AUX_EXEC_TIMEOUT_MS = 90_000;
const AUX_ENGINE_WAIT_TIMEOUT_MS = 5 * 60_000;
// Periodic reflection checkpoint instead of a rigid 12-turn business cutoff;
// physical safety ceiling + real timeout + abort signal still prevent infinite loops.
const AUX_REFLECTION_CHECKPOINT_INTERVAL = 8;
const AUX_SAFETY_MAX_STEPS = 48;

const AUX_EXEC_TOOL_SPEC = {
  name: 'exec',
  description: 'Run a shell command or script directly in the real attached/room workspace to inspect files, query data, run verification scripts, or check system state. Full stdout/stderr is returned intact (or spilled to a readable file if very large).',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command (PowerShell on Windows, sh on POSIX) to execute.' },
      workspace: { type: 'string', description: 'Optional workspace id, name, or absolute directory path within your authorized room/workspace scope (defaults to the current room/attached workspace).' },
      timeout_sec: { type: 'integer', minimum: 5, maximum: 300, description: 'Optional timeout in seconds (default 90).' },
    },
    required: ['command'],
  },
};

function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function normalizeAuxPrincipal(rawActor, runtime) {
  if (rawActor?.kind === 'bot' && typeof rawActor.id === 'string' && rawActor.id.trim()) {
    return { kind: 'bot', id: rawActor.id.trim() };
  }
  if (rawActor?.kind === 'user' && rawActor.id === 'user') {
    return { kind: 'user', id: 'user' };
  }
  // Host/platform-internal auxiliary callers (task_observer, room_dreamer, gate_disambiguator, platform reflection)
  // have no Bot ID; they operate under host principal strictly constrained by conversation_kind:'aux_investigation'.
  if (rawActor?.kind === 'platform') {
    return { kind: 'user', id: 'user' };
  }
  if (runtime?.botId) {
    return { kind: 'bot', id: runtime.botId };
  }
  return { kind: 'user', id: 'user' };
}

function collectAuxWorkspaces(platform, roomId, effectiveActor) {
  const wsContext = {
    actor: effectiveActor,
    ...(roomId ? { project_room: { kind: 'room', id: roomId } } : {}),
  };

  // Collect authorized room/attached workspace roots for this caller & room.
  const authorizedRoots = [];
  let sessionWorkspaces = null;
  if (roomId && platform.roomWorkspaces) {
    try {
      const rws = platform.roomWorkspaces(roomId);
      const validAttached = [];
      for (const att of (rws?.attachedWorkspaces || [])) {
        try {
          const ws = platform.workspace?.({ kind: 'workspace', id: att.id }, wsContext);
          if (ws?.path) {
            validAttached.push({ ...att, path: ws.path });
            authorizedRoots.push(ws.path);
          }
        } catch {}
      }
      let validRoomWs = null;
      if (rws?.roomWorkspace?.path) {
        if (effectiveActor.kind === 'user' || platform.canReadSpace?.(effectiveActor, { kind: 'room', id: roomId })) {
          validRoomWs = rws.roomWorkspace;
          authorizedRoots.push(rws.roomWorkspace.path);
        }
      }
      sessionWorkspaces = {
        roomWorkspace: validRoomWs,
        attachedWorkspaces: validAttached,
        mountedWorkspaces: [
          ...validAttached.map(w => ({ ...w, role: 'attached' })),
          ...(validRoomWs ? [{ ...validRoomWs, role: 'room' }] : []),
        ],
      };
    } catch {}
  }
  return { wsContext, authorizedRoots, sessionWorkspaces };
}

async function resolveAuxExecCwd(platform, roomId, requestedWorkspace, effectiveActor) {
  const dataRootReal = await realpath(platform.dataRoot).catch(() => resolve(platform.dataRoot));
  const releaseRootReal = await realpath(platform.releaseRoot || process.cwd()).catch(() => resolve(platform.releaseRoot || process.cwd()));
  const protectedDirs = protectedRuntimeDirs(dataRootReal, releaseRootReal);
  const credentialPaths = await hostCredentialPaths(platform.dataRoot);

  const { wsContext, authorizedRoots, sessionWorkspaces } = collectAuxWorkspaces(platform, roomId, effectiveActor);
  let candidate = null;
  if (typeof requestedWorkspace === 'string' && requestedWorkspace.trim()) {
    const trimmed = requestedWorkspace.trim();
    if (platform.workspace) {
      try {
        const ws = platform.workspace(trimmed, wsContext);
        if (ws?.path) {
          candidate = ws.path;
          authorizedRoots.push(ws.path);
        }
      } catch {}
    }
    if (!candidate && existsSync(trimmed)) {
      const targetReal = await realpath(trimmed).catch(() => resolve(trimmed));
      if (effectiveActor.kind === 'user') {
        candidate = targetReal;
      } else {
        // For Bot callers, verify the requested path falls within an authorized room/bot workspace.
        const allowed = [];
        for (const root of authorizedRoots) {
          allowed.push(await realpath(root).catch(() => resolve(root)));
        }
        const access = platform.accessFor?.(effectiveActor) || {};
        for (const wsId of (access.workspace_ids || [])) {
          try {
            const ws = platform.workspace?.({ kind: 'workspace', id: wsId }, wsContext);
            if (ws?.path) allowed.push(await realpath(ws.path).catch(() => resolve(ws.path)));
          } catch {}
        }
        if (allowed.some(root => pathWithin(root, targetReal))) {
          candidate = targetReal;
        } else {
          throw Object.assign(new Error('Requested workspace directory is outside this Bot\'s authorized workspaces'), { code: 'workspace_forbidden', status: 403 });
        }
      }
    }
  }

  if (!candidate) {
    candidate = sessionWorkspaces?.attachedWorkspaces?.[0]?.path
      || sessionWorkspaces?.roomWorkspace?.path
      || null;
  }
  if (!candidate) {
    // Do NOT fall back to an unrelated global workspace from another project; use an isolated aux temp dir.
    candidate = join(dataRootReal, 'workspace', 'aux-tmp');
    try { mkdirSync(candidate, { recursive: true }); } catch {}
  }

  const checked = createPathAccess({
    workspace: candidate,
    project: candidate,
    base: candidate,
    protectedDirectories: protectedDirs,
    protectedPath: p => credentialPaths.some(c => pathWithin(c, p)),
    accessPolicy: {},
  });
  const cwd = await checked(candidate, { directory: true, operations: ['read'], alternative: true });
  if (cwd === dataRootReal || protectedDirs.some(dir => pathWithin(dir, cwd))) {
    throw Object.assign(new Error('Execution directory cannot be inside protected Summon directories'), { code: 'workspace_forbidden', status: 403 });
  }
  return { cwd, sessionWorkspaces };
}

function spillAuxOutput(platform, filename, body) {
  try {
    const dir = join(platform.dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `aux-exec-${randomUUID().slice(0, 12)}-${filename}`);
    writeFileSync(target, body, 'utf8');
    return target;
  } catch {
    return null;
  }
}

function attachAuxOutput(platform, out, stream, body) {
  if (!body) return;
  if (body.length > 24_000) {
    const path = spillAuxOutput(platform, stream + '.txt', body);
    if (path) {
      out[stream + '_file'] = path;
      out[stream + '_total_chars'] = body.length;
      out[stream + '_total_lines'] = countLines(body);
      return;
    }
  }
  out[stream] = body;
}

function auxExecutionResult({ engine, platform, cwd, stdout, stderr, exitCode, exitSignal, timedOut, spawnError }) {
  const cleanStdout = String(engine.clean(stdout)).trim();
  const cleanStderr = String(engine.clean(stderr)).trim();
  const out = {
    cwd,
    exit_code: Number.isInteger(exitCode) ? exitCode : null,
    ...(exitSignal ? { exit_signal: exitSignal } : {}),
    ...(timedOut ? { timed_out: true } : {}),
    ...(spawnError ? { error: String(engine.clean(spawnError.message || spawnError)), _spawnErrorCode: spawnError.code || null } : {}),
  };
  attachAuxOutput(platform, out, 'stdout', cleanStdout);
  attachAuxOutput(platform, out, 'stderr', cleanStderr);
  return out;
}

async function runAuxExec(platform, engine, { roomId, command, workspace, timeoutSec, signal, effectiveActor }) {
  const cmd = String(command || '').trim();
  if (!cmd) throw Object.assign(new Error('command is required'), { code: 'invalid_arguments', status: 400 });
  if (signal?.aborted) {
    return { exit_code: null, exit_signal: 'ABORTED', aborted: true };
  }

  const { cwd, sessionWorkspaces } = await resolveAuxExecCwd(platform, roomId, workspace, effectiveActor);
  if (signal?.aborted) {
    return { cwd, exit_code: null, exit_signal: 'ABORTED', aborted: true };
  }

  const timeoutMs = Number.isFinite(Number(timeoutSec)) && Number(timeoutSec) > 0
    ? Math.max(5_000, Math.min(300_000, Math.round(Number(timeoutSec) * 1000)))
    : AUX_EXEC_TIMEOUT_MS;
  const isWin = process.platform === 'win32';
  let file = '/bin/sh';
  let args = ['-lc', cmd];
  let parsedCmd = cmd;
  let psLaunch = null;
  if (isWin) {
    const parsed = parseWindowsPowerShellCommand(cmd);
    parsedCmd = parsed.text;
    psLaunch = buildWindowsPowerShellLaunch(parsedCmd, { explicitInterpreter: parsed.explicitInterpreter });
    if (!psLaunch) {
      throw Object.assign(
        new Error(`Requested interpreter "${parsed.explicitInterpreter}" is not available on this host`),
        { code: 'interpreter_unavailable', status: 400 },
      );
    }
    file = psLaunch.file;
    args = psLaunch.args;
  }

  const { env: safeEnv } = buildSafeEnv(
    null,
    null,
    platform.dataRoot,
    effectiveActor.kind === 'bot' ? effectiveActor.id : null,
    platform.releaseRoot || null,
    null,
    roomId || null,
    null,
    { sessionWorkspaces },
  );

  const result = await launchAuxExec({ file, args, cwd, safeEnv, isWin, signal, engine, platform, timeoutMs });
  // Only fall back to Windows PowerShell if auto-selected pwsh failed to spawn at all (no user command ran).
  if (isWin && psLaunch?.kind === 'pwsh' && !psLaunch.explicit && result._spawnErrorCode &&
      (result._spawnErrorCode === 'ENOENT' || result._spawnErrorCode === 'EACCES') && result.exit_code === null) {
    invalidateWindowsPowerShellCache();
    const fallback = buildWindowsPowerShellLaunch(parsedCmd, { explicitInterpreter: 'powershell' });
    if (fallback) {
      const retry = await launchAuxExec({ file: fallback.file, args: fallback.args, cwd, safeEnv, isWin, signal, engine, platform, timeoutMs });
      delete retry._spawnErrorCode;
      return retry;
    }
  }
  delete result._spawnErrorCode;
  return result;
}

function launchAuxExec({ file, args, cwd, safeEnv, isWin, signal, engine, platform, timeoutMs }) {
  return new Promise((resolvePromise) => {
    const child = spawn(file, args, {
      cwd,
      env: safeEnv,
      windowsHide: true,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer = null;

    const finish = (exitCode, exitSignal, spawnError = null) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener?.('abort', onAbort);
      resolvePromise(auxExecutionResult({
        engine, platform, cwd, stdout, stderr, exitCode, exitSignal, timedOut, spawnError,
      }));
    };

    const onAbort = () => {
      void terminateTree(child).catch(() => {});
      finish(null, 'ABORTED');
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      timedOut = true;
      void terminateTree(child).catch(() => {});
      setTimeout(() => finish(null, 'SIGKILL'), 1500).unref?.();
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr?.on('data', chunk => { stderr += chunk; });
    child.once('error', err => finish(null, null, err));
    child.once('close', (code, sig) => finish(code, sig));
  });
}

async function runAuxReadOnlyEngine(platform, { platformArgs, auxExecCtx, signal }) {
  const access = platformArgs.access ?? 'read';
  if (access !== 'read') {
    throw Object.assign(new Error('Auxiliary investigation models may only open external work engines with access:"read"'), { code: 'aux_readonly_engine', status: 403 });
  }
  const { record: call } = platform.calls.begin('open_session', auxExecCtx);
  const originSpace = auxExecCtx.origin?.space || auxExecCtx.conversation?.space || null;
  const originRoomRec = originSpace?.kind === 'room' ? platform.store?.get?.('rooms', originSpace.id) : null;
  const inheritPrivate = Boolean(
    platformArgs.private_work
    || auxExecCtx.session?.private_work
    || originRoomRec?.mode === 'direct'
    || originSpace?.kind === 'user'
    || originSpace?.kind === 'bot',
  );
  let openRes;
  try {
    openRes = await platform.executions.open({
      ...platformArgs,
      access: 'read',
      delivery_mode: 'silent',
      ...(inheritPrivate ? { private_work: true } : { private_work: false }),
      internal_deep_discuss: true,
    }, auxExecCtx, call);
  } catch (err) {
    try { platform.calls.fail(call.id, err); } catch {}
    throw err;
  }

  const target = openRes?.target || (openRes?.id ? { kind: 'session', id: openRes.id } : null);
  if (!target || terminal.has(openRes?.status)) {
    return openRes;
  }

  // Wait cleanly for the read-only engine session to settle, honoring abort & timeout.
  const deadline = Date.now() + AUX_ENGINE_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      const stopCtx = { ...auxExecCtx, call_id: randomUUID(), signal: undefined };
      try {
        const { record: stopCall } = platform.calls.begin('stop_session', stopCtx);
        await platform.executions.stop({ target, scope: 'target' }, stopCtx, stopCall, { suppressReceipt: true, suppressWake: true });
        return { status: 'stopped', target, code: 'cancelled', message: 'Auxiliary engine session aborted' };
      } catch (stopErr) {
        return {
          status: platform.executions.record(target)?.status || 'unknown',
          target,
          code: 'stop_failed',
          error: stopErr?.message || String(stopErr),
          message: 'Auxiliary engine session abort was requested, but stopping the child session failed',
        };
      }
    }
    const rec = platform.executions.record(target);
    if (rec && terminal.has(rec.status)) {
      const finishedCall = platform.calls.get(call.id);
      return finishedCall?.result || {
        target,
        status: rec.status,
        output: rec.output,
        error: rec.error,
        code: rec.code,
      };
    }
    await new Promise(r => {
      const t = setTimeout(r, 400);
      t.unref?.();
    });
  }
  return {
    target,
    status: platform.executions.record(target)?.status || 'running',
    timed_out_waiting: true,
    note: 'Read-only engine session is still running past auxiliary wait timeout; inspect via summon_read({ref:target}) if needed.',
  };
}

function buildAuxToolDefs(runtime, { allowReadOnlyEngine = false, shadowMode = false } = {}) {
  const toolSpecs = Array.isArray(runtime?.engine?.toolSpecs) ? runtime.engine.toolSpecs : [];
  const allowedPlatformNames = new Set(['read', 'find', 'web_search', 'inspect_visual']);
  // Shadow evaluation mode strictly disallows exec & external sessions so zero filesystem/process side effects can occur!
  if (allowReadOnlyEngine && !shadowMode) allowedPlatformNames.add('open_session');

  const specsByName = new Map();
  const declarations = [];

  for (const spec of toolSpecs) {
    if (!allowedPlatformNames.has(spec.name)) continue;
    specsByName.set(spec.name, spec);
    declarations.push(toToolDeclaration({
      name: spec.name,
      description: spec.name === 'open_session'
        ? `${spec.description} (In auxiliary investigation roles, external work engines are read-only: pass access:"read".)`
        : spec.description,
      parameters: spec.inputSchema,
    }));
  }
  if (!shadowMode) {
    declarations.push(toToolDeclaration(AUX_EXEC_TOOL_SPEC));
  }
  return { specsByName, declarations };
}

function extractTextFromMessage(message) {
  return (message?.content || [])
    .filter(p => p?.type === 'text' && typeof p.text === 'string')
    .map(p => p.text)
    .join('')
    .trim();
}
function prepareAuxMessages({ systemPrompt, initialMessages, userText, allowReadOnlyEngine, shadowMode, readOnlyMode = false, canUseTools, declarations, customTools = null }) {
  const toolGuidance = customTools
    ? (typeof customTools.toolGuidance === 'string' ? customTools.toolGuidance : '')
    : (canUseTools
      ? (shadowMode
        ? '\n\n[影子评估只读工具权限] 当前处于影子评估模式，仅开放严格只读的 summon_read、summon_inspect_visual（同主力多模态模型旁路审图）、summon_find、summon_web_search 工具（禁止 summon_exec、文件写入与任何外部副作用）。请按需查阅原件与反例后直接输出评估结果。'
        : readOnlyMode
          ? '\n\n[只读核查工具权限] 你处于严格只读监制/核查角色，可使用 summon_read（读文档/群消息/日志/图片外挂记录）、summon_inspect_visual（同主力多模态模型瞬时旁路审图，支持单图与多图并排对照，严禁未调用 inspect_visual 凭文件名猜画面）、summon_find、summon_web_search、只读排查命令 summon_exec'
            + (allowReadOnlyEngine ? '以及只读 summon_open_session(access:"read")' : '')
            + '。严禁借 exec 修改业务源码、写入工程文件或启动写型施工；如缺少可验证证据，直接如实标明“未核验”及原因。'
          : '\n\n[调查取证工具权限] 你默认拥有 summon_read、summon_inspect_visual（同主力多模态模型旁路审图/多图对照）、summon_find、summon_web_search、summon_exec（直挂真实工作区，可自由写并跑排查/检索/验算脚本）'
            + (allowReadOnlyEngine ? '以及只读 summon_open_session(access:"read")' : '')
            + '。常规清晰情况直接 1 轮输出最终结果即可，无需多余调用；遇到信息不全、需核对完整文件/截图/记忆/代码/日志或需运行脚本查证时，请直接调用工具取证后再下判断，严禁凭残缺线索猜测。')
      : '');

  const messages = [];
  if (Array.isArray(initialMessages) && initialMessages.length) {
    let injectedSystem = false;
    for (const msg of initialMessages) {
      if (msg?.role === 'system' && !injectedSystem) {
        injectedSystem = true;
        const baseText = typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content.filter(p => p?.type === 'text').map(p => p.text).join('\n')
            : '';
        messages.push({
          ...msg,
          role: 'system',
          timestamp: msg.timestamp || Date.now(),
          content: `${baseText}${toolGuidance}`.trim(),
          ...(declarations.length ? { toolsAdded: declarations } : {}),
        });
      } else {
        messages.push(msg);
      }
    }
    if (!injectedSystem && (systemPrompt || declarations.length)) {
      messages.unshift({
        role: 'system',
        timestamp: Date.now(),
        content: `${systemPrompt}${toolGuidance}`.trim(),
        ...(declarations.length ? { toolsAdded: declarations } : {}),
      });
    }
  } else {
    if (systemPrompt || declarations.length) {
      messages.push({
        role: 'system',
        timestamp: Date.now(),
        content: `${systemPrompt}${toolGuidance}`.trim(),
        ...(declarations.length ? { toolsAdded: declarations } : {}),
      });
    }
    if (userText) {
      messages.push({
        role: 'user',
        timestamp: Date.now(),
        content: [{ type: 'text', text: String(userText) }],
      });
    }
  }
  return messages;
}

function createAuxContext(roomId, streamOptions, platform, effectiveActor) {
  const auxRunId = `aux-${randomUUID().slice(0, 12)}`;
  const auxSpace = roomId
    ? { kind: 'room', id: roomId }
    : (effectiveActor.kind === 'bot' ? effectiveActor : { kind: 'platform', id: 'aux' });
  const auxConversation = {
    id: auxRunId,
    kind: 'aux_investigation',
    bot_id: effectiveActor.kind === 'bot' ? effectiveActor.id : null,
    space: auxSpace,
  };
  const botControlVersion = effectiveActor.kind === 'bot'
    ? platform?.store?.get?.('platform-bots', effectiveActor.id)?.control?.control_version
    : undefined;
  const baseControls = effectiveActor.kind === 'bot' && botControlVersion !== undefined
    ? [{ target: effectiveActor, control_version: botControlVersion }]
    : [];

  const makePlatformCtx = (extra = {}) => ({
    actor: effectiveActor,
    execution_actor: effectiveActor,
    submitted_by: effectiveActor,
    ...(baseControls.length ? { controls: baseControls } : {}),
    conversation: auxConversation,
    origin: {
      ...(effectiveActor.kind === 'bot' ? { bot_id: effectiveActor.id } : {}),
      conversation_id: auxConversation.id,
      conversation_kind: 'aux_investigation',
      run_id: auxRunId,
      event_ids: [],
      space: auxSpace,
      ...(streamOptions?.usageContext?.hostUsageId ? { parent_lease_id: streamOptions.usageContext.hostUsageId } : {}),
    },
    call_id: randomUUID(),
    signal: streamOptions.signal,
    ...extra,
  });
  return makePlatformCtx;
}

function buildAuxToolContext(model, makePlatformCtx, part, _platformArgs) {
  const ctx = makePlatformCtx(
    part.name === 'inspect_visual'
      ? {
          isAuxCaller: true,
          auxFallbackModel: model,
        }
      : (part.name === 'web_search' || part.name === 'find')
        ? {
            boundModel: {
              connection_id: model.provider || null,
              model_id: model.id || null,
              api: model.api || null,
              base_url: model.baseUrl || null,
              thinking_level: model.thinkingLevel ?? null,
            },
          }
        : {},
  );
  return ctx;
}

async function executeAuxiliaryTool({ model, roomId, shadowMode, streamOptions, platform, engine, effectiveActor, specsByName, makePlatformCtx,
  obsLimit, spillDir, part, customTools = null }) {
  const callId = `${part.id || 'aux_call'}_${randomUUID().slice(0, 8)}`;
  let obs;
  try {
    if (customTools && typeof customTools.execute === 'function') {
      obs = await customTools.execute(part, { callId, makePlatformCtx, obsLimit, spillDir, engine, platform, model });
    } else if (part.name === 'exec') {
      if (shadowMode) {
        throw Object.assign(new Error('exec is disabled in shadow evaluation mode to prevent workspace side effects'), { code: 'shadow_readonly_forbidden', status: 403 });
      }
      const execRes = await runAuxExec(platform, engine, {
        roomId,
        command: part.arguments?.command,
        workspace: part.arguments?.workspace,
        timeoutSec: part.arguments?.timeout_sec,
        signal: streamOptions.signal,
        effectiveActor,
      });
      obs = toolObservation(callId, execRes, false, obsLimit, { spillDir });
    } else {
      const spec = specsByName.get(part.name);
      if (!spec) {
        throw Object.assign(new Error(`Tool "${part.name}" is not available in auxiliary investigation mode`), { code: 'tool_unavailable', status: 403 });
      }
      const platformArgs = spec.toPlatformArgs ? spec.toPlatformArgs(part.arguments || {}) : (part.arguments || {});
      if (part.name === 'open_session') {
        if (shadowMode) {
          throw Object.assign(new Error('open_session is disabled in shadow evaluation mode'), { code: 'shadow_readonly_forbidden', status: 403 });
        }
        const reqEngine = String(platformArgs?.engine || '').trim();
        if (reqEngine === 'exec') {
          const rawCmd = typeof platformArgs.input === 'string'
            ? platformArgs.input
            : (platformArgs.input?.shell || platformArgs.input?.command || '');
          const execRes = await runAuxExec(platform, engine, {
            roomId,
            command: rawCmd,
            workspace: typeof platformArgs.workspace === 'string' ? platformArgs.workspace : null,
            signal: streamOptions.signal,
            effectiveActor,
          });
          obs = toolObservation(callId, execRes, false, obsLimit, { spillDir });
        } else {
          const auxExecCtx = makePlatformCtx();
          const res = engine.clean(await runAuxReadOnlyEngine(platform, {
            platformArgs,
            auxExecCtx,
            signal: streamOptions.signal,
          }));
          obs = toolObservation(callId, res, false, obsLimit, { spillDir });
        }
      } else {
        const ctx = buildAuxToolContext(model, makePlatformCtx, part, platformArgs);
        const res = engine.clean(await platform.invoke(part.name, platformArgs, ctx));
        obs = toolObservation(callId, res, false, obsLimit, { spillDir });
      }
    }
  } catch (err) {
    const errPayload = engine.clean({
      code: err?.code || 'aux_tool_error',
      message: err?.message || String(err),
    });
    obs = toolObservation(callId, errPayload, true, obsLimit, { spillDir });
  }
  return { callId, obs };
}

function appendAuxiliaryCheckpoint({ budgetHint, messages, toolCallsUsed, totalTokens, hasTokenUsage, maxTurns, reflectEvery, step }) {
  // Periodic strong reflection checkpoint (Empowerment principle: prompt review instead of cutting off at step 12!)
  const completedSteps = step + 1;
  if (completedSteps < maxTurns && completedSteps % reflectEvery === 0) {
    const budgetNote = budgetHint ? `（当前预算参考：${budgetHint}）` : '';
    messages.push({
      role: 'user',
      timestamp: Date.now(),
      content: [{
        type: 'text',
        text: `[多步调查反思检查点 · 已执行 ${completedSteps} 轮 / ${toolCallsUsed} 次工具调用${hasTokenUsage ? ` / 约 ${totalTokens} tokens` : ''}${budgetNote}] 请认真复核：(1) 最近几步是否产出了足以改变判断的新证据；(2) 若需要深度跨文件调查或联网交叉查证，是否应直接改用只读工作引擎或转交主对话承接；(3) 若证据已足够、继续调查无增益或核心资料仍缺，请立刻停止并输出最终 JSON 结论。若确有必要继续补查关键缺口，可以继续。`,
      }],
    });
  }
}

function checkAuxiliaryBudget({ platform, lastMessage, toolCallsUsed, totalTokens, hasTokenUsage, totalCostUsd, hasCostUsage, unknownCostTurns, autonomousPurpose, executedToolCallIds, executedToolCalls,
  step, parentLeaseId }) {
  if (step > 0 && autonomousPurpose && platform?.resources?.checkAutonomousBudget) {
    const settings = platform.nerves?.readProactiveSettings?.() || {};
    const caps = settings.user_configured_limits || {};
    if (caps.daily_autonomous_token_limit != null || caps.daily_autonomous_cost_usd != null) {
      const check = platform.resources.checkAutonomousBudget({
        settings,
        parentLeaseId: parentLeaseId || null,
        reserveTokens: (hasTokenUsage ? totalTokens : 0) + 2000,
        estimatedCostUsd: hasCostUsage ? totalCostUsd : 0,
      });
      if (!check.allowed && ['user_daily_token_cap', 'user_daily_cost_cap'].includes(check.code)) {
        return {
          text: extractTextFromMessage(lastMessage) || '',
          message: lastMessage,
          toolCallsUsed,
          executedToolCallIds,
          executedToolCalls,
          totalTokens: hasTokenUsage ? totalTokens : undefined,
          totalCostUsd: hasCostUsage ? totalCostUsd : undefined,
          costUnknown: unknownCostTurns > 0,
          unknownCostTurns,
          aborted: false,
          budgetStopped: check.code,
        };
      }
    }
  }
}

function appendAuxiliaryObservation({ messages, executedToolCallIds, executedToolCalls, part, callId, obs }) {
  if (!obs?.isError) {
    const executedAt = new Date().toISOString();
    const toolName = String(part?.name || '').trim();
    if (typeof part.id === 'string' && part.id.trim()) {
      const pid = part.id.trim();
      executedToolCallIds.push(pid);
      executedToolCalls.push({ id: pid, canonical_id: callId, tool_name: toolName, executed_at: executedAt });
    }
    executedToolCallIds.push(callId);
    executedToolCalls.push({ id: callId, canonical_id: callId, tool_name: toolName, executed_at: executedAt });
  }
  messages.push({
    role: 'toolResult',
    toolCallId: part.id,
    toolName: part.name,
    content: obs.content,
    isError: Boolean(obs.isError),
    timestamp: Date.now(),
  });
}

// Lossless mid-loop context protection: when an auxiliary tool loop grows past the high-water
// token budget, spill older inline toolResult payloads to readable files and keep exact file handles
// (zero silent truncation; latest tool results remain inline for immediate reasoning).
function foldAuxiliaryToolResultsIfNeeded({ messages, initialCount, model, spillDir }) {
  if (!spillDir || !Array.isArray(messages) || messages.length <= initialCount + 2) return 0;
  const ctxWindow = Number(model?.contextWindow) || 128_000;
  const highWater = Math.min(140_000, Math.max(8_000, Math.floor(ctxWindow * 0.65)));
  let currentTokens = contextTokens(messages);
  if (currentTokens <= highWater) return 0;
  const targetTokens = Math.floor(highWater * 0.8);
  // Preserve the latest 2 complete assistant tool-call turns (all their parallel toolResults) inline.
  let seenAssistantTurns = 0;
  let foldLimit = initialCount;
  for (let i = messages.length - 1; i >= initialCount; i--) {
    if (messages[i]?.role === 'assistant') {
      seenAssistantTurns++;
      if (seenAssistantTurns >= 2) {
        foldLimit = i;
        break;
      }
    }
  }
  let folded = 0;
  for (let i = initialCount; i < foldLimit && currentTokens > targetTokens; i++) {
    const msg = messages[i];
    if (!msg || msg.role !== 'toolResult' || !Array.isArray(msg.content)) continue;
    if (msg.content.some(part => part?.type === 'image')) continue;
    const raw = msg.content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n');
    if (raw.length < 1600 || raw.includes('"folded_to_file"')) continue;
    let filePath = null;
    try {
      mkdirSync(spillDir, { recursive: true });
      filePath = join(spillDir, `aux-fold-${randomUUID().slice(0, 12)}.txt`);
      writeFileSync(filePath, raw, 'utf8');
    } catch {
      filePath = null;
    }
    if (!filePath) continue;
    const pointer = JSON.stringify({
      folded_to_file: filePath,
      tool_name: msg.toolName || 'tool',
      total_chars: raw.length,
      total_lines: countLines(raw),
      note: '较早步骤的工具输出已完整落盘，如需复核原文请用 summon_read 读取该文件。',
    });
    messages[i] = {
      ...msg,
      content: [{ type: 'text', text: pointer }],
    };
    folded++;
    currentTokens = contextTokens(messages);
  }
  return folded;
}

function requestFinalAnswer(model, streamOptions, provider, messages) {
  messages.push({
    role: 'user',
    timestamp: Date.now(),
    content: [{ type: 'text', text: '请基于目前已收集到的全部工具证据，立即输出最终结论。' }],
  });
  return provider.stream(model, { messages }, streamOptions);
}

function completeAuxiliaryAnswer({ streamOptions, lastMessage, toolCallsUsed, totalTokens, hasTokenUsage, totalCostUsd, hasCostUsage, unknownCostTurns, executedToolCallIds, executedToolCalls, turnMessages = null }) {
  return {
    text: extractTextFromMessage(lastMessage),
    message: lastMessage,
    ...(Array.isArray(turnMessages) ? { turnMessages } : {}),
    toolCallsUsed,
    executedToolCallIds,
    executedToolCalls,
    totalTokens: hasTokenUsage ? totalTokens : undefined,
    totalCostUsd: hasCostUsage ? totalCostUsd : undefined,
    costUnknown: unknownCostTurns > 0,
    unknownCostTurns,
    aborted: Boolean(streamOptions?.signal?.aborted),
  };
}

function recordAuxiliaryUsage(usage, msg) {
  const inp = msg?.generationBudget?.input;
  const out = msg?.generationBudget?.output;
  if (typeof inp === 'number' && typeof out === 'number') {
    usage.totalTokens += inp + out;
    usage.hasTokenUsage = true;
  } else if (typeof msg?.usage?.totalTokens === 'number' && Number.isFinite(msg.usage.totalTokens)) {
    usage.totalTokens += msg.usage.totalTokens;
    usage.hasTokenUsage = true;
  }
  const pricingKnown = msg?.generationBudget?.pricingKnown;
  if (pricingKnown === false) {
    usage.unknownCostTurns += 1;
    return;
  }
  const rawCost = msg?.generationBudget?.costUsd !== undefined
    ? msg.generationBudget.costUsd
    : (msg?.usage?.cost?.total ?? msg?.usage?.cost ?? null);
  if (rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0) {
    usage.totalCostUsd += Number(rawCost);
    usage.hasCostUsage = true;
  } else if (msg) {
    usage.unknownCostTurns += 1;
  }
}

function resolveAuxTools({ runtime, model, actor, allowReadOnlyEngine, shadowMode, enableTools, customTools = null }) {
  const provider = runtime?.engine?.provider;
  const platform = runtime?.platform;
  const engine = runtime?.engine;
  if (!provider || !model) {
    throw new Error('runAuxModelWithTools requires runtime.engine.provider and model');
  }

  const effectiveActor = normalizeAuxPrincipal(actor, runtime);
  if (customTools && typeof customTools === 'object') {
    const declarations = Array.isArray(customTools.declarations) ? customTools.declarations : [];
    const canUseTools = Boolean(enableTools && declarations.length > 0 && typeof customTools.execute === 'function');
    return { provider, platform, engine, effectiveActor, canUseTools, specsByName: new Map(), declarations: canUseTools ? declarations : [] };
  }
  const canUseTools = Boolean(enableTools && platform && engine);
  const { specsByName, declarations } = canUseTools
    ? buildAuxToolDefs(runtime, { allowReadOnlyEngine, shadowMode })
    : { specsByName: new Map(), declarations: [] };
  return { provider, platform, engine, effectiveActor, canUseTools, specsByName, declarations };
}

/**
 * Shared tool-empowered execution loop for ALL auxiliary models (fast_read, task_observer,
 * pulse_glance, reflection, room_dreamer, disambiguateGateRelease).
 *
 * - Routine cases complete in 1 turn with direct JSON/text output (0 extra round-trips).
 * - Whenever the model needs to verify a file, read a full reference doc, search the web,
 *   run an investigation script in the real workspace, or invoke a read-only work engine,
 *   it has full native tool access via the trusted `aux_investigation` channel.
 * - Preserves external/physical boundaries: never exposes `send` or state-mutating room tools,
 *   enforces workspace/room authorization & buildSafeEnv, redacts secrets, and honors abort signals.
 */
export async function runAuxModelWithTools({
  runtime,
  model,
  systemPrompt = '',
  messages: initialMessages = null,
  userText = '',
  roomId = null,
  actor = null,
  allowReadOnlyEngine = false,
  shadowMode = false,
  readOnlyMode = false,
  maxSteps = AUX_SAFETY_MAX_STEPS,
  checkpointInterval = AUX_REFLECTION_CHECKPOINT_INTERVAL,
  budgetHint = null,
  streamOptions = {},
  enableTools = true,
  customTools = null,
} = {}) {
  const { provider, platform, engine, effectiveActor, canUseTools, specsByName, declarations } = resolveAuxTools({ runtime, model, actor, allowReadOnlyEngine, shadowMode, enableTools, customTools });

  const messages = prepareAuxMessages({ systemPrompt, initialMessages, userText, allowReadOnlyEngine, shadowMode, readOnlyMode, canUseTools, declarations, customTools });
  const initialCount = messages.length;

  const makePlatformCtx = createAuxContext(roomId, streamOptions, platform, effectiveActor);

  const obsLimit = toolObservationLimitFor(model?.contextWindow);
  const spillDir = platform?.dataRoot ? join(platform.dataRoot, 'capabilities', 'tool-spills') : null;
  let lastMessage = null;
  let toolCallsUsed = 0;
  const usage = { totalTokens: 0, hasTokenUsage: false, totalCostUsd: 0, hasCostUsage: false, unknownCostTurns: 0 };
  const maxTurns = Math.max(1, Number(maxSteps) || AUX_SAFETY_MAX_STEPS);
  const reflectEvery = Math.max(4, Number(checkpointInterval) || AUX_REFLECTION_CHECKPOINT_INTERVAL);

  const autonomousPurpose = ['reflection', 'discovery', 'investigation', 'pulse_glance', 'reflection_shadow', 'discovery_shadow', 'tension_supervisor', 'quota_advisor', 'hub_digest']
    .includes(streamOptions?.usageContext?.purpose);
  const executedToolCallIds = [];
  const executedToolCalls = [];

  try {
    for (let step = 0; step < maxTurns; step++) {
      if (streamOptions.signal?.aborted) {
        return {
          text: '', message: lastMessage, toolCallsUsed, executedToolCallIds, executedToolCalls,
          totalTokens: usage.hasTokenUsage ? usage.totalTokens : undefined,
          totalCostUsd: usage.hasCostUsage ? usage.totalCostUsd : undefined,
          costUnknown: usage.unknownCostTurns > 0,
          unknownCostTurns: usage.unknownCostTurns,
          aborted: true,
        };
      }
      const stop = checkAuxiliaryBudget({ platform, lastMessage, toolCallsUsed, ...usage, autonomousPurpose, executedToolCallIds, executedToolCalls,
        step, parentLeaseId: streamOptions?.usageContext?.hostUsageId || null });
      if (stop) return stop;
      const stream = provider.stream(model, { messages }, streamOptions);
      const result = await stream.result();
      lastMessage = result;
      recordAuxiliaryUsage(usage, result);
      if (!result || result.stopReason === 'aborted') {
        return {
          text: '', message: result, toolCallsUsed, executedToolCallIds, executedToolCalls,
          totalTokens: usage.hasTokenUsage ? usage.totalTokens : undefined,
          totalCostUsd: usage.hasCostUsage ? usage.totalCostUsd : undefined,
          costUnknown: usage.unknownCostTurns > 0,
          unknownCostTurns: usage.unknownCostTurns,
          aborted: true,
        };
      }
      const toolCalls = (result.content || []).filter(p => p?.type === 'toolCall');
      if (!toolCalls.length || !canUseTools) {
        const turnMessages = [...messages.slice(initialCount), result];
        return completeAuxiliaryAnswer({ streamOptions, toolCallsUsed, ...usage, executedToolCallIds, executedToolCalls, lastMessage: result, turnMessages });
      }

      messages.push(result);
      for (const part of toolCalls) {
        toolCallsUsed++;
        const { callId, obs } = await executeAuxiliaryTool({ model, roomId, shadowMode, streamOptions, platform, engine, effectiveActor, specsByName, makePlatformCtx,
          obsLimit, spillDir, part, customTools });
        appendAuxiliaryObservation({ messages, executedToolCallIds, executedToolCalls, part, callId, obs });
      }
      foldAuxiliaryToolResultsIfNeeded({ messages, initialCount, model, spillDir });

      appendAuxiliaryCheckpoint({ budgetHint, messages, toolCallsUsed, ...usage, maxTurns, reflectEvery, step });
    }

    // If maxSteps reached while still calling tools, ask once more cleanly for final output without forcing another tool loop.
    if (lastMessage?.content?.some(p => p?.type === 'toolCall') && !streamOptions.signal?.aborted) {
      const finalStream = requestFinalAnswer(model, streamOptions, provider, messages);
      const finalMsg = await finalStream.result();
      recordAuxiliaryUsage(usage, finalMsg);
      if (finalMsg) {
        lastMessage = finalMsg;
        messages.push(finalMsg);
      }
    }

    const turnMessages = messages.slice(initialCount);
    return completeAuxiliaryAnswer({ streamOptions, lastMessage, toolCallsUsed, ...usage, executedToolCallIds, executedToolCalls, turnMessages });
  } catch (err) {
    if (err && typeof err === 'object') {
      err.partialUsage = {
        totalTokens: usage.hasTokenUsage ? usage.totalTokens : undefined,
        totalCostUsd: usage.hasCostUsage ? usage.totalCostUsd : undefined,
        costUnknown: usage.unknownCostTurns > 0,
        unknownCostTurns: usage.unknownCostTurns,
      };
    }
    throw err;
  }
}
