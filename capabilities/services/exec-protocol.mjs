import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { pipeNativeText } from './windows-native-text.mjs';
import { operationRecords, executionRecords, plain, settled } from './exec-records.mjs';

function progressReporter(runner, session, live, launch, cleanRun) {
  const pushStep = text => {
    const cleaned = String(cleanRun(String(text || ''))).replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!cleaned) return;
    live.lastSignalAtMs = Date.now();
    live.lastActivityLabel = cleaned;
    if (live.recentProgress.at(-1) === cleaned) return;
    live.recentProgress.push(cleaned);
    if (live.recentProgress.length > 6) live.recentProgress.splice(0, live.recentProgress.length - 6);
    runner.store.save(executionRecords, { id: session.id, recent_progress: live.recentProgress, updated_at: new Date().toISOString() });
  };
  if (launch.protocol === 'stdin' && launch.programLabel) {
    pushStep(`执行: ${launch.programLabel}`);
  }
  const emitProgress = (text, { silentHeartbeat = false } = {}) => {
    const cleaned = String(cleanRun(String(text || ''))).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!cleaned) return;
    if (silentHeartbeat) {
      runner.store.save(executionRecords, { id: session.id, live_progress: cleaned });
      runner.onProgressChange?.(session.id);
      return;
    }
    live.lastSignalAtMs = Date.now();
    live.lastActivityLabel = cleaned;
    runner.store.save(executionRecords, { id: session.id, live_progress: cleaned, updated_at: new Date().toISOString() });
    runner.onProgressChange?.(session.id);
  };
  return { emitProgress, pushStep };
}

function summarizeToolProgress(ev, live, session) {
  if (ev.phase === 'completed') return null;
  const toolName = String(ev.tool || '').trim();
  if (toolName === 'fileChange') {
    const files = String(ev.command || '').split(',').map(part => part.trim()).filter(Boolean)
      .map(part => part.split(/[\\/]/).filter(Boolean).at(-1) || part);
    if (files.length === 1) return `正在修改 ${files[0]}`;
    if (files.length > 1) return `正在修改 ${files[0]} 等 ${files.length} 个文件`;
    return '正在修改文件';
  }
  if (toolName && !['commandExecution', 'shell', 'bash', 'powershell', 'exec'].includes(toolName)) {
    return toolName === 'mcpToolCall' ? '正在调用工具' : `正在调用 ${toolName}`;
  }
  if (live.hasReadableProgress || session.work_summary) return null;
  return '正在执行命令';
}

function reportTool(runner, session, live, ev, { opId, launch, emitProgress, pushStep, cleanRun }) {
  const summary = summarizeToolProgress(ev, live, session);
  if (summary) emitProgress(summary);
  if (ev.phase !== 'completed' && ev.command) {
    pushStep(`动作[${ev.tool || 'cmd'}]: ${ev.command}`);
  } else if (ev.phase === 'completed' && ev.status === 'failed' && ev.text) {
    pushStep(`报错[${ev.tool || 'cmd'}]: ${ev.text}`);
  }
  const safeCmd = String(cleanRun(String(ev.command || '')));
  const safeText = typeof ev.text === 'string' ? String(cleanRun(ev.text)) : '';
  runner.onObserverSignal?.(session.id, {
    type: 'tool',
    opId,
    tool: ev.tool || 'cmd',
    phase: ev.phase || 'call',
    status: ev.status || 'running',
    command: safeCmd,
    text: safeText,
  });
  runner.onWorkEvent?.(session.id, opId, ['item', ev.itemId || randomUUID(), ev.phase || 'call', ev.status || 'running'], {
    program: launch.programLabel, cwd: launch.cwd, phase: ev.phase, status: ev.status, tool: ev.tool, command: safeCmd,
    text: typeof ev.text === 'string' ? safeText : undefined,
  });
}

function requestInput(runner, live, ev, opId, cleanRun) {
  const choices = Array.isArray(ev.choices) ? ev.choices.filter(c => c?.id && c?.label).map(c => ({ id: String(c.id), label: String(cleanRun(String(c.label))) })) : [];
  const req = {
    id: ev.id,
    kind: ['question', 'approval', 'login'].includes(ev.kind) ? ev.kind : 'question',
    text: String(cleanRun(String(ev.text || ''))).slice(0, 16_000),
    choices,
    plain_text: !choices.length && ev.plain_text !== false,
  };
  if (!live.pending.some(p => p.id === req.id)) {
    live.pending.push(req);
    const updated = runner.store.save(operationRecords, { id: opId, status: 'needs_input', pending: live.pending });
    void runner.publishReceipt(updated, `request:${req.id}`);
  }
}

function recordOutcome(runner, live, ev, opId, cleanRun, child) {
  const reportedModel = typeof ev.reported_model === 'string' && ev.reported_model.trim() ? ev.reported_model.trim() : null;
  const reportedEffort = typeof ev.reported_effort === 'string' && ev.reported_effort.trim() ? ev.reported_effort.trim() : null;
  const sentServiceTier = typeof ev.sent_service_tier === 'string' && ev.sent_service_tier.trim() ? ev.sent_service_tier.trim() : null;
  const reportedServiceTier = typeof ev.reported_service_tier === 'string' && ev.reported_service_tier.trim() ? ev.reported_service_tier.trim() : null;
  const inheritedServiceTier = typeof ev.inherited_service_tier === 'string' && ev.inherited_service_tier.trim() ? ev.inherited_service_tier.trim() : null;
  if (reportedModel) live.reportedModel = reportedModel;
  if (sentServiceTier) live.sentServiceTier = sentServiceTier;
  if (reportedServiceTier) live.reportedServiceTier = reportedServiceTier;
  if (inheritedServiceTier) live.inheritedServiceTier = inheritedServiceTier;
  if (reportedModel || reportedEffort || sentServiceTier || reportedServiceTier || inheritedServiceTier) {
    runner.store.save(operationRecords, {
      id: opId,
      ...(reportedModel ? { reported_model: reportedModel } : {}),
      ...(reportedEffort ? { reported_effort: reportedEffort } : {}),
      ...(sentServiceTier ? { sent_service_tier: sentServiceTier } : {}),
      ...(reportedServiceTier ? { reported_service_tier: reportedServiceTier } : {}),
      ...(inheritedServiceTier ? { inherited_service_tier: inheritedServiceTier } : {}),
    });
  }
  live.nativeOutcome = { status: ev.status, error: ev.error ? String(cleanRun(String(ev.error))) : null };
  live.drainTimer = setTimeout(() => {
    if (!live.settled) { void terminateTree(child).catch(() => {}); }
  }, 1500);
  live.drainTimer.unref?.();
}

function eventHandler(runner, session, live, { opId, launch, writeLog, cleanRun, child }) {
  const { pushStep, emitProgress } = progressReporter(runner, session, live, launch, cleanRun);
  return rawLine => {
    if (live.protocol !== 'summon-jsonl' || !rawLine.trimStart().startsWith('{')) return;
    let ev;
    try { ev = JSON.parse(rawLine)?.summonEvent; } catch { return; }
    if (!plain(ev) || typeof ev.type !== 'string') return;
    if (!(ev.type === 'progress' && ev.silent_heartbeat === true)) {
      live.lastSignalAtMs = Date.now();
    }
    writeLog('events.jsonl', JSON.stringify(cleanRun({ at: new Date().toISOString(), ...ev })) + '\n');

    if (ev.type === 'session' && typeof ev.sessionId === 'string' && ev.sessionId) {
      const cleanSid = String(cleanRun(ev.sessionId)).slice(0, 512);
      const reportedModel = typeof ev.reported_model === 'string' && ev.reported_model.trim() ? ev.reported_model.trim() : null;
      const reportedEffort = typeof ev.reported_effort === 'string' && ev.reported_effort.trim() ? ev.reported_effort.trim() : null;
      const sentServiceTier = typeof ev.sent_service_tier === 'string' && ev.sent_service_tier.trim() ? ev.sent_service_tier.trim() : null;
      const inheritedServiceTier = typeof ev.inherited_service_tier === 'string' && ev.inherited_service_tier.trim() ? ev.inherited_service_tier.trim() : null;
      if (reportedModel) live.reportedModel = reportedModel;
      if (sentServiceTier) live.sentServiceTier = sentServiceTier;
      if (inheritedServiceTier) live.inheritedServiceTier = inheritedServiceTier;
      runner.store.save(operationRecords, {
        id: opId,
        native_session_id: cleanSid,
        ...(reportedModel ? { reported_model: reportedModel } : {}),
        ...(reportedEffort ? { reported_effort: reportedEffort } : {}),
        ...(sentServiceTier ? { sent_service_tier: sentServiceTier } : {}),
        ...(inheritedServiceTier ? { inherited_service_tier: inheritedServiceTier } : {}),
      });
      runner.syncSessionNative(session.id, { session_id: cleanSid });
    } else if (ev.type === 'turn' && ev.turnId) {
      if (typeof ev.reported_service_tier === 'string' && ev.reported_service_tier.trim()) {
        live.reportedServiceTier = ev.reported_service_tier.trim();
      }
      live.firstCodexTurn?.resolve(true);
    } else if (ev.type === 'input_ack' && typeof ev.id === 'string' && ev.id) {
      const pendingAck = live.inputAcks?.get(ev.id);
      if (pendingAck) {
        live.inputAcks.delete(ev.id);
        pendingAck.resolve(ev);
      }
    } else if (ev.type === 'progress' && typeof ev.text === 'string' && ev.text.trim()) {
      if (ev.silent_heartbeat === true) {
        emitProgress(ev.text, { silentHeartbeat: true });
      } else {
        live.hasReadableProgress = true;
        emitProgress(ev.text);
        pushStep(`进展: ${ev.text}`);
        runner.onObserverSignal?.(session.id, { type: 'progress', opId, text: String(cleanRun(ev.text)), phase: ev.phase || null });
      }
    } else if (ev.type === 'tool') {
      reportTool(runner, session, live, ev, { opId, launch, emitProgress, pushStep, cleanRun });
    } else if (ev.type === 'request' && !live.stopping && typeof ev.id === 'string' && ev.id) {
      requestInput(runner, live, ev, opId, cleanRun);
    } else if ((ev.type === 'resolved' || ev.type === 'withdrawn') && ev.id) {
      live.pending = live.pending.filter(p => p.id !== ev.id);
      runner.store.save(operationRecords, { id: opId, status: live.stopping ? 'stopping' : live.pending.length ? 'needs_input' : 'running', pending: live.pending });
    } else if (ev.type === 'result' && (typeof ev.text === 'string' && ev.text.trim() || Array.isArray(ev.artifacts) || Array.isArray(ev.files))) {
      // #10: Preserve full intact engine-reported result text and artifacts/files without silent truncation
      const rawArtifacts = Array.isArray(ev.artifacts) && ev.artifacts.length
        ? ev.artifacts
        : (Array.isArray(ev.files) && ev.files.length ? ev.files : null);
      const fullResultText = typeof ev.text === 'string' ? String(cleanRun(ev.text)) : '';
      live.finalResult = {
        text: fullResultText,
        confirmed: ev.confirmed === true,
        ...(rawArtifacts ? { artifacts: rawArtifacts } : {}),
      };
    } else if (ev.type === 'outcome' && settled(ev.status)) {
      recordOutcome(runner, live, ev, opId, cleanRun, child);
    }
  };
}

export function attachStreams(runner, session, live, { opId, launch, dir, child }) {
  const writeLog = (file, text) => { try { appendFileSync(join(dir, file), text); } catch {} };
  const cleanRun = value => runner.clean(value, live.secrets, live.placeholderMap);
  const handleEvent = eventHandler(runner, session, live, { opId, launch, writeLog, cleanRun, child });
  let stdoutBuf = '';
  const emitCleanStdout = cleaned => {
    writeLog('stdout.log', cleaned);
    live.stdoutTail = (live.stdoutTail + cleaned).slice(-32_000);
  };
  const emitCleanStderr = cleaned => {
    writeLog('stderr.log', cleaned);
    live.stderrTail = (live.stderrTail + cleaned).slice(-16_000);
  };
  const stdoutRedactor = typeof runner.redact?.createStream === 'function'
    ? runner.redact.createStream({ runSecrets: live.secrets, placeholderMap: live.placeholderMap, onEmit: emitCleanStdout })
    : { push: chunk => emitCleanStdout(cleanRun(chunk)), flush() {}, close() {} };
  const stderrRedactor = typeof runner.redact?.createStream === 'function'
    ? runner.redact.createStream({ runSecrets: live.secrets, placeholderMap: live.placeholderMap, onEmit: emitCleanStderr })
    : { push: chunk => emitCleanStderr(cleanRun(chunk)), flush() {}, close() {} };

  const onStdout = chunk => {
    if (live.protocol !== 'summon-jsonl') live.lastSignalAtMs = Date.now();
    stdoutRedactor.push(chunk);
    if (live.protocol === 'summon-jsonl') {
      stdoutBuf += chunk;
      for (let nl = stdoutBuf.indexOf('\n'); nl >= 0; nl = stdoutBuf.indexOf('\n')) {
        handleEvent(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
    }
  };
  const onStderr = chunk => {
    if (live.protocol !== 'summon-jsonl') live.lastSignalAtMs = Date.now();
    stderrRedactor.push(chunk);
  };

  if (live.protocol === 'summon-jsonl') {
    child.stdout.setEncoding('utf8'); child.stdout.on('data', onStdout);
    pipeNativeText(child.stderr, onStderr);
  } else {
    pipeNativeText(child.stdout, onStdout);
    pipeNativeText(child.stderr, onStderr);
  }

  child.stdin.on('error', () => {});
  child.once('spawn', () => {
    runner.store.save(operationRecords, { id: opId, child_pid: child.pid });
    runner.syncSessionNative(session.id, { pid: child.pid });
    if (launch.initialInput) child.stdin.write(launch.initialInput);
    if (!launch.keepInput) child.stdin.end();
  });
  return {
    cleanRun,
    close() {
      if (stdoutBuf.trim()) handleEvent(stdoutBuf);
      stdoutRedactor.close();
      stderrRedactor.close();
    },
  };
}
