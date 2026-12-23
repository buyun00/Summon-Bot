import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { operationRecords, executionRecords, windows, DEFAULT_EXEC_TIMEOUT_MS, prepareOperationResult, detectQuotaExhausted } from './exec-records.mjs';
import { cleanPowerShellCliXml, invalidateWindowsPowerShellCache } from './exec-shell.mjs';
import { attachStreams } from './exec-protocol.mjs';

function monitorTimeout(live, child, destroyPipes) {
  if (live.timeoutMs > 0) {
    live.timeoutTimer = setTimeout(() => {
      if (live.settled || live.stopping) return;
      live.timedOut = true;
      void terminateTree(child).catch(() => {});
      // BUG-13 root fix: force-finalize after short grace even if an orphan grandchild holds stdio open
      live.timeoutForceTimer = setTimeout(() => {
        if (live.settled) return;
        destroyPipes();
        live.forceFinalize?.(null, 'SIGKILL', null);
      }, 2000);
      live.timeoutForceTimer.unref?.();
    }, live.timeoutMs);
    live.timeoutTimer.unref?.();
  }
}

function markRunning(runner, session, live, { child, launch, engineId, opId }) {
  runner.running.set(session.id, live);
  if (launch.engineSpeed?.settingId) {
    try { runner.onSpeedInFlight?.(launch.engineSpeed.settingId, opId, true); } catch {}
  }
  runner.store.save(executionRecords, {
    id: session.id,
    status: 'running',
    can_steer: launch.keepInput !== false && launch.canSteer !== false && Boolean(child.stdin?.writable),
    steer_mode: launch.steerMode || 'none',
    requested_speed: launch.engineSpeed?.requestedSpeed || null,
    speed_label: launch.engineSpeed?.label || null,
    updated_at: new Date().toISOString(),
  });
  runner.onSessionStateChange?.(session.id, 'running', { engine_id: engineId });
  runner.onObserverSignal?.(session.id, { type: 'started', opId, engine: engineId || session.engine, program: launch.programLabel, cwd: launch.cwd });
}

function terminalResult(runner, live, { opId, launch, cleanRun, exitCode, exitSignal, spawnError }) {
  const restarted = Boolean(live.interruptedByRestart);
  const timedOut = Boolean(live.timedOut);
  const status = (restarted || timedOut)
    ? 'failed'
    : (live.nativeOutcome?.status
      || (spawnError ? 'failed' : live.stopping ? 'stopped' : exitCode === 0 ? 'completed' : 'failed'));
  const currentOp = runner.store.get(operationRecords, opId);
  const nativeSid = currentOp?.native_session_id || null;
  const canContinueAfterRestart = restarted && Boolean(launch.resumable && launch.originExecInput && nativeSid);
  const restartError = canContinueAfterRestart
    ? '后台服务更新或重启中断了本次执行；已保留会话上下文，可直接用 summon_send_input(kind:"next") 接着完成。'
    : '后台服务更新或重启中断了本次执行；如需结果可重新发起。';
  const cleanedStderr = cleanPowerShellCliXml(live.stderrTail).trim();
  const timeoutTail = (cleanedStderr || live.stdoutTail.trim()).slice(-600);
  const timeoutError = `命令执行超过 ${Math.round((live.timeoutMs || DEFAULT_EXEC_TIMEOUT_MS) / 1000)} 秒未结束已自动终止（可在 input.timeout_sec 调整上限，或排查交互等待/网络阻塞）。${timeoutTail ? `\n末尾输出：${timeoutTail}` : ''}`;
  const error = restarted
    ? restartError
    : timedOut
      ? timeoutError
      : (live.nativeOutcome?.error
        || (spawnError ? String(cleanRun(spawnError.message)) : null)
        || (status === 'failed' ? (cleanedStderr || `Exited with ${exitSignal || `code ${exitCode}`}`) : null));

  const quotaHit = !restarted && !live.stopping && !runner.closing && status === 'failed' && live.engineId
    ? detectQuotaExhausted(`${error || ''}\n${cleanedStderr || ''}\n${live.finalResult?.text || ''}`)
    : null;

  let result = live.finalResult;
  if (!result && live.protocol === 'stdin') {
    const stdoutFile = join(live.dir, 'stdout.log');
    const stderrFile = join(live.dir, 'stderr.log');
    let text = live.stdoutTail.trim();
    let stderr = cleanedStderr;
    try {
      if (existsSync(stdoutFile)) {
        const st = statSync(stdoutFile);
        if (st.size <= 2 * 1024 * 1024) {
          text = readFileSync(stdoutFile, 'utf8').trim();
        } else {
          result = {
            output_file: stdoutFile,
            total_bytes: st.size,
            log_op_id: opId,
            note: `标准输出共 ${st.size} 字节，已完整落盘至 ${stdoutFile}，请直接读取或检索。`,
            ...(stderr ? { stderr } : {}),
          };
        }
      }
      if (!result && existsSync(stderrFile)) {
        const est = statSync(stderrFile);
        if (est.size <= 2 * 1024 * 1024) {
          stderr = cleanPowerShellCliXml(readFileSync(stderrFile, 'utf8')).trim();
        }
      }
    } catch {}
    if (!result && (text || stderr)) {
      result = { ...(text ? { text } : {}), ...(stderr ? { stderr } : {}) };
    }
  }
  return { restarted, timedOut, status, error, quotaHit, result };
}

function saveTerminalReceipt(runner, live, opId, exitCode, exitSignal, outcome) {
  const { restarted, timedOut, status, error, quotaHit, result } = outcome;
  const storedResult = prepareOperationResult(result, opId, { logDir: live.dir, maxInlineChars: 24_000 });
  const liveReceiptResult = prepareOperationResult(result, opId, { logDir: live.dir, maxInlineChars: 24_000 });

  const artifacts = Array.isArray(result?.artifacts) && result.artifacts.length ? result.artifacts : null;
  const saved = runner.store.save(operationRecords, {
    id: opId, status, pending: [],
    exit_code: Number.isInteger(exitCode) ? exitCode : null,
    exit_signal: exitSignal || null,
    ...(restarted ? { interrupted_by_restart: true } : {}),
    ...(timedOut ? { timed_out: true } : {}),
    ...(quotaHit ? { quota_exhausted: true, ...(quotaHit.retryAfterMs ? { retry_after_ms: quotaHit.retryAfterMs } : {}) } : {}),
    ...(live.recentProgress.length ? { recent_progress: live.recentProgress } : {}),
    ...(artifacts ? { artifacts } : {}),
    error, result: storedResult,
    finished_at: new Date().toISOString(),
  });
  if (!live.suppressReceipt) {
    const receiptOp = liveReceiptResult && liveReceiptResult !== storedResult ? { ...saved, result: liveReceiptResult } : saved;
    void runner.publishReceipt(receiptOp, restarted ? 'terminal:interrupted_by_restart' : timedOut ? 'terminal:timeout' : quotaHit ? 'terminal:quota_exhausted' : `terminal:${status}`);
  }
  try { runner.onOperationSettled?.(saved); } catch {}
}

function notifyFinished(runner, session, live, { launch, opId, exitCode }, outcome) {
  const { restarted, status, error, result } = outcome;
  const finishedEngineId = launch.originExecInput?.engine;
  if (launch.engineSpeed?.settingId) {
    try { runner.onSpeedInFlight?.(launch.engineSpeed.settingId, opId, false); } catch {}
  }
  if (finishedEngineId === 'codex' && !restarted && typeof runner.onSpeedResult === 'function') {
    try {
      const originRoomId = launch.engineSpeed?.roomId || session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
      runner.onSpeedResult({
        roomId: originRoomId,
        taskId: launch.engineSpeed?.taskId || session.task_id || null,
        sessionId: session.id,
        engineId: 'codex',
        settingId: launch.engineSpeed?.settingId || null,
        settingsRevision: launch.engineSpeed?.revision ?? null,
        modelId: live.reportedModel || launch.engineSpeed?.modelId || launch.originExecInput?.model || null,
        requestedSpeed: launch.engineSpeed?.requestedSpeed || null,
        sentWireValue: live.sentServiceTier || launch.engineSpeed?.serviceTierForTurn || null,
        reportedWireValue: live.reportedServiceTier || null,
        inheritedWireValue: live.inheritedServiceTier || launch.engineSpeed?.inheritedRaw || null,
        errorText: status === 'failed' ? (error || '') : '',
      });
    } catch {}
  }
  if (finishedEngineId && !restarted && (status === 'completed' || status === 'failed')) {
    runner.onEngineHealth?.(finishedEngineId, { ok: status === 'completed', error });
  }
  if (!finishedEngineId && status === 'completed' && exitCode === 0 && launch.shellCommand) {
    try { runner.onShellSuccess?.(launch.shellCommand); } catch {}
  }
  runner.onSessionStateChange?.(session.id, status, {
    engine_id: finishedEngineId || session.engine,
    duration_ms: Date.now() - live.startedMs,
    error,
  });
  const finishedArtifacts = Array.isArray(result?.artifacts) && result.artifacts.length ? result.artifacts : null;
  runner.onObserverSignal?.(session.id, {
    type: 'finished',
    opId,
    status,
    duration_ms: Date.now() - live.startedMs,
    error: error ? String(error) : null,
    resultPreview: result?.text ? String(result.text) : (result?.output_file ? `output_file:${result.output_file}` : null),
    ...(result?.output_file ? { output_file: result.output_file } : {}),
    ...(finishedArtifacts ? { artifacts: finishedArtifacts } : {}),
  });
  if (session.group_work) {
    runner.onWorkEvent?.(session.id, opId, ['status', status], {
      program: launch.programLabel, cwd: launch.cwd, phase: 'execution', status, text: error || undefined, exit_code: exitCode,
    });
  }
}

function monitorExit(runner, session, live, { launch, opId, child, streams, destroyPipes }) {
  const finalize = (exitCode, exitSignal, spawnError) => {
    if (live.settled) return;
    live.settled = true;
    live.firstCodexTurn?.resolve(false);
    for (const pendingAck of live.inputAcks.values()) {
      pendingAck.resolve({ ok: false, error: 'Process exited before acknowledging input' });
    }
    live.inputAcks.clear();
    clearTimeout(live.drainTimer);
    clearTimeout(live.timeoutTimer);
    clearTimeout(live.exitGraceTimer);
    clearTimeout(live.timeoutForceTimer);
    streams.close();
    runner.secretBroker?.revokeSession?.(session.id);
    if (runner.running.get(session.id) === live) runner.running.delete(session.id);
    const outcome = terminalResult(runner, live, {
      opId, launch, cleanRun: streams.cleanRun, exitCode, exitSignal, spawnError,
    });
    saveTerminalReceipt(runner, live, opId, exitCode, exitSignal, outcome);
    notifyFinished(runner, session, live, { launch, opId, exitCode }, outcome);
  };

  live.forceFinalize = (code = null, sig = null, err = null) => finalize(code, sig, err);
  child.once('error', err => {
    if (launch.shellInterpreterFallback && (err?.code === 'ENOENT' || err?.code === 'EACCES')) {
      invalidateWindowsPowerShellCache();
    }
    finalize(null, null, err);
  });
  // BUG-13 root fix: if child exits yet an orphan grandchild holds stdout/stderr open,
  // destroy stdio pipes after 1500ms grace and finalize instead of hanging indefinitely.
  child.once('exit', (code, sig) => {
    if (live.settled || live.exitGraceTimer) return;
    live.exitGraceTimer = setTimeout(() => {
      if (live.settled) return;
      destroyPipes();
      finalize(code, sig, null);
    }, 1500);
    live.exitGraceTimer.unref?.();
  });
  child.once('close', (code, sig) => finalize(code, sig, null));
}

export function spawnRun(runner, session, call, input, launch, { prior, opId, inputRevision, startedAt, engineId }) {
  const dir = runner.logDir(opId);
  const op = runner.store.save(operationRecords, {
    id: opId,
    session_id: session.id,
    protocol: launch.protocol,
    cwd: launch.cwd,
    program_label: launch.programLabel,
    resumable: launch.resumable === true,
    steer_mode: launch.steerMode || 'none',
    origin_exec_input: launch.originExecInput ?? prior?.origin_exec_input ?? null,
    native_session_id: prior?.native_session_id ?? null,
    ...(launch.engineSpeed?.requestedSpeed ? { requested_speed: launch.engineSpeed.requestedSpeed } : {}),
    ...(launch.engineSpeed?.serviceTierForTurn ? { sent_service_tier: launch.engineSpeed.serviceTierForTurn } : {}),
    ...(launch.engineSpeed?.settingId ? { speed_setting_id: launch.engineSpeed.settingId, speed_revision: launch.engineSpeed.revision } : {}),
    status: 'running',
    pending: [],
    input_revision: inputRevision,
    started_at: startedAt,
    finished_at: null,
    exit_code: null,
    exit_signal: null,
    error: null,
    result: null,
  });

  const child = spawn(launch.file, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    windowsHide: true,
    detached: !windows,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const live = {
    opId, sessionId: session.id, child,
    secrets: launch.secrets, placeholderMap: launch.placeholderMap || new Map(), protocol: launch.protocol, dir,
    stopping: false, settled: false, timedOut: false, timeoutMs: launch.timeoutMs || 0,
    nativeOutcome: null, finalResult: null,
    firstCodexTurn: launch.waitForCodexTurn ? Promise.withResolvers() : null,
    inputAcks: new Map(),
    stdoutTail: '', stderrTail: '', pending: [], drainTimer: null, timeoutTimer: null,
    exitGraceTimer: null, timeoutForceTimer: null, forceFinalize: null,
    hasReadableProgress: false,
    recentProgress: [],
    startedMs: Date.now(),
    lastSignalAtMs: Date.now(),
    lastActivityLabel: launch.programLabel || session.work_summary || '',
    engineId,
    launch, call, input, prior, inputRevision, startedAt,
  };
  const destroyPipes = () => {
    try { child.stdout?.destroy(); } catch {}
    try { child.stderr?.destroy(); } catch {}
    try { child.stdin?.destroy(); } catch {}
  };
  monitorTimeout(live, child, destroyPipes);
  markRunning(runner, session, live, { child, launch, engineId, opId });
  const streams = attachStreams(runner, session, live, { opId, launch, dir, child });
  monitorExit(runner, session, live, { launch, opId, child, streams, destroyPipes });
  return runner.factsFor(runner.store.get(operationRecords, opId) || op);
}
