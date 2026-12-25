import { existsSync, mkdirSync } from 'node:fs';
import { readdir, realpath, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPathAccess, pathWithin } from '../../bot/src/capabilities/file-policy.mjs';
import { isProcessAlive, terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { keyOf, reject } from '../platform/contract.mjs';
import { operationRecords, executionRecords, settled, rejectUnsubmitted } from './exec-records.mjs';
import { CodexDaemonManager } from './codex-daemon.mjs';
import { hostCredentialPaths, resolveVaultText, attachBrokerGrants } from './exec-environment.mjs';
import * as launches from './exec-launch.mjs';
import { readLogPage, readLogTail } from './exec-logs.mjs';
import { spawnRun } from './exec-process.mjs';
import * as inputs from './exec-input.mjs';
import { recoverInterrupted } from './exec-recovery.mjs';
import { readArchivedRecord } from '../shared/cold-archive.mjs';

export { operationRecords, detectQuotaExhausted } from './exec-records.mjs';

const programRoot = fileURLToPath(new URL('../../', import.meta.url));

const EXEC_LOG_MAX_BYTES = 100 * 1024 * 1024;
const EXEC_LOG_MAX_AGE_MS = 14 * 24 * 3600_000;
const SESSION_RESOURCE_STALE_MS = 24 * 3600_000;
const SESSION_RESOURCE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Direct in-memory local execution runner.
 * Two modes only: Bot `scripts/*.mjs` (via Summon's built-in Node) or native `shell`.
 */
export class ExecRunner {
  constructor({ store, dataRoot, releaseRoot = programRoot, workspace, onEvent, onWorkEvent, onProgressChange, onEngineHealth, onObserverSignal, onSessionStateChange, onOperationSettled = null, onShellSuccess, ensureKnowledgeIndex, getNativeSearchConfig = null, getCognitionQueryUrl = null, getGatewayBaseUrl = null, resolveEngineSpeed = null, onSpeedInFlight = null, onSpeedResult = null, redact, secrets = null, secretBroker = null }) {
    Object.assign(this, {
      store,
      dataRoot: resolve(dataRoot),
      releaseRoot: resolve(releaseRoot),
      workspace: resolve(workspace || join(dataRoot, 'workspace')),
      onEvent,
      onWorkEvent,
      onProgressChange,
      onEngineHealth,
      onObserverSignal,
      onSessionStateChange,
      onShellSuccess,
      ensureKnowledgeIndex,
      getNativeSearchConfig,
      getCognitionQueryUrl,
      getGatewayBaseUrl,
      resolveEngineSpeed,
      onSpeedInFlight,
      onSpeedResult,
      onOperationSettled,
      secrets,
      secretBroker,
      redact: typeof redact === 'function' ? redact : (v => v),
    });
    this.starting = new Map(); // sessionId -> callId while preparing a process
    this.running = new Map(); // sessionId -> LiveRun
    this.closing = false;
    this.codexDaemon = new CodexDaemonManager({
      dataRoot: this.dataRoot,
      releaseRoot: this.releaseRoot,
      getNativeSearchConfig: this.getNativeSearchConfig,
      secrets: this.secrets,
      hasActiveClients: () => [...this.running.values()].some(live => !live.settled && live.engineId === 'codex'),
    });
    store.db.exec(`CREATE INDEX IF NOT EXISTS exec_op_session ON records(json_extract(data,'$.session_id'),created_at) WHERE kind='session-operations';
      CREATE INDEX IF NOT EXISTS exec_op_active ON records(created_at)
      WHERE kind='session-operations' AND COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','failed','stopped','cancelled','not_submitted','unsupported')`);
    this.opsBySession = store.db.prepare(`SELECT data FROM records WHERE kind='session-operations'
      AND json_extract(data,'$.session_id')=? ORDER BY created_at,rowid`);
    this.activeOps = store.db.prepare(`SELECT data FROM records INDEXED BY exec_op_active WHERE kind='session-operations'
      AND COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','failed','stopped','cancelled','not_submitted','unsupported')
      ORDER BY created_at,rowid`);
  }

  resolveVaultText(text, secretsAcc, placeholderMap) {
    return resolveVaultText(this, text, secretsAcc, placeholderMap);
  }

  clean(value, runSecrets = [], placeholderMap = null) {
    if (value === undefined) return undefined;
    return this.redact(value, { runSecrets, placeholderMap });
  }

  attachBrokerGrants(sessionId, apiGrants, env, secrets) {
    return attachBrokerGrants(this, sessionId, apiGrants, env, secrets);
  }

  logDir(opId) {
    const dir = join(this.dataRoot, 'capabilities', 'exec-logs', opId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  operations(sessionId) {
    return this.opsBySession.all(sessionId)
      .map(row => JSON.parse(row.data))
      .sort((a, b) => (a.input_revision ?? 0) - (b.input_revision ?? 0));
  }

  hydrateOp(op) {
    if (!op?.archived_payload) return op;
    const archived = readArchivedRecord(this.store?.path, operationRecords, op.id);
    return archived ? { ...archived, ...op, origin_exec_input: archived.origin_exec_input ?? op.origin_exec_input, cwd: archived.cwd ?? op.cwd, input_revision: op.input_revision ?? archived.input_revision, result: archived.result ?? op.result, artifacts: archived.artifacts ?? op.artifacts, error: archived.error ?? op.error } : op;
  }

  async resolveCwd(session) {
    const target = session.workspace?.path || this.workspace;
    const dataRootReal = await realpath(this.dataRoot).catch(() => this.dataRoot);
    const releaseRootReal = await realpath(this.releaseRoot).catch(() => this.releaseRoot);
    const protectedDirs = protectedRuntimeDirs(dataRootReal, releaseRootReal);
    const credentialPaths = await hostCredentialPaths(this.dataRoot);
    const checked = createPathAccess({
      workspace: target, project: target, base: target,
      protectedDirectories: protectedDirs,
      protectedPath: p => credentialPaths.some(c => pathWithin(c, p)),
      accessPolicy: session.path_policy || {},
    });
    const cwd = await checked(target, { directory: true, operations: ['read'], alternative: true });
    if (cwd === dataRootReal || protectedDirs.some(dir => pathWithin(dir, cwd))) {
      reject('workspace_forbidden', 'Execution directory cannot be inside protected Summon directories', 403);
    }
    return cwd;
  }

  async ensureCodexDaemon(options = {}) {
    if (this.closing || !this.codexDaemon) return null;
    try {
      return await this.codexDaemon.ensureRunning(options);
    } catch {
      return null;
    }
  }

  async prepareLaunch(session, call, input, prior) {
    const cwd = await this.resolveCwd(session);
    return await launches.prepareLaunch(this, session, call, input, prior, cwd);
  }

  async open({ session, call, input, beforeSubmit, signal }) {
    signal?.throwIfAborted();
    if (this.closing) reject('exec_closing', 'Gateway is shutting down', 503);
    if (this.running.has(session.id)) reject('execution_busy', 'This Session already has a running process', 409);
    const existing = this.store.get(operationRecords, call.id);
    if (existing) return this.factsFor(existing);
    return this.startRun(session, call, input, beforeSubmit, null);
  }

  async startRun(session, call, input, beforeSubmit, prior) {
    if (this.starting.has(session.id)) reject('execution_busy', 'This Session is already starting a process', 409);
    this.starting.set(session.id, call.id);
    const checkStarting = () => {
      if (this.starting.get(session.id) !== call.id) rejectUnsubmitted('execution_interrupted', 'Execution stopped during startup');
    };
    try {
      return await this.prepareAndStart(session, call, input, beforeSubmit, prior, checkStarting);
    } finally {
      if (this.starting.get(session.id) === call.id) this.starting.delete(session.id);
    }
  }

  async prepareAndStart(session, call, input, beforeSubmit, prior, checkStarting) {
    try {
      const launch = await this.prepareLaunch(session, call, input, prior);
      if (prior && launch.cwd !== prior.cwd) {
        reject('workspace_binding_changed', 'The original execution working directory changed', 409);
      }
      const opId = call.id;
      const inputRevision = (prior?.input_revision ?? session.input_revision ?? 0) + 1;
      const startedAt = new Date().toISOString();
      const engineId = launch.originExecInput?.engine || null;

      checkStarting();
      await beforeSubmit();
      checkStarting();

      return this.spawnRun(session, call, input, launch, {
        prior, opId, inputRevision, startedAt, engineId,
      });
    } catch (error) {
      this.secretBroker?.revokeSession?.(session.id);
      throw error;
    }
  }

  spawnRun(session, call, input, launch, options) {
    return spawnRun(this, session, call, input, launch, options);
  }

  async publishReceipt(op, positionKey) {
    if (!this.onEvent) return;
    await this.onEvent(op.session_id, op.id, { ...this.factsFor(op), position: keyOf('exec', op.id, positionKey) });
  }

  liveSilenceInfo(sessionId) {
    const live = this.running.get(sessionId);
    if (!live || live.settled) return null;
    if (live.pending?.length) return null;
    const nowMs = Date.now();
    const lastMs = live.lastSignalAtMs || live.startedMs;
    return {
      sessionId,
      engine: live.engineId || 'exec',
      silentMs: Math.max(0, nowMs - lastMs),
      elapsedMs: Math.max(0, nowMs - live.startedMs),
      lastActivity: live.lastActivityLabel || live.recentProgress.at(-1) || live.launch?.programLabel || '',
    };
  }

  factsFor(op) {
    const resolved = (op?.archived_payload && op.resumable) ? this.hydrateOp(op) : op;
    const live = this.running.get(resolved.session_id);
    const isLive = Boolean(live && live.opId === resolved.id && !live.settled);
    return this.clean({
      status: resolved.status,
      ...(resolved.interrupted_by_restart ? { code: 'interrupted_by_restart' } : {}),
      ...(resolved.timed_out ? { code: 'exec_timeout' } : {}),
      ...(resolved.quota_exhausted ? { code: 'quota_exhausted', ...(resolved.retry_after_ms ? { retry_after_ms: resolved.retry_after_ms } : {}) } : {}),
      ...(resolved.reported_model ? { reported_model: resolved.reported_model } : {}),
      ...(resolved.reported_effort ? { reported_effort: resolved.reported_effort } : {}),
      ...(resolved.requested_speed ? { requested_speed: resolved.requested_speed } : {}),
      ...(resolved.sent_service_tier ? { sent_service_tier: resolved.sent_service_tier } : {}),
      ...(resolved.reported_service_tier ? { reported_service_tier: resolved.reported_service_tier } : {}),
      ...(resolved.inherited_service_tier ? { inherited_service_tier: resolved.inherited_service_tier } : {}),
      input_revision: resolved.input_revision,
      safe_to_disconnect: !isLive,
      can_steer: isLive && live.launch.keepInput !== false && live.launch.canSteer !== false && Boolean(live.child?.stdin?.writable),
      steer_mode: live?.launch?.steerMode || resolved.steer_mode || (resolved.protocol === 'stdin' ? 'none' : 'queued_or_interrupt'),
      can_continue: !isLive && resolved.resumable && Boolean(resolved.origin_exec_input && resolved.native_session_id) && ['completed', 'failed', 'stopped'].includes(resolved.status),
      native: { protocol: resolved.protocol, pid: isLive ? (resolved.child_pid || null) : null, session_id: resolved.native_session_id || null },
      ...(Number.isInteger(resolved.exit_code) ? { exit_code: resolved.exit_code } : {}),
      ...(resolved.exit_signal ? { exit_signal: resolved.exit_signal } : {}),
      ...(resolved.result ? { output: resolved.result } : {}),
      ...((Array.isArray(resolved.artifacts) && resolved.artifacts.length)
        ? { artifacts: resolved.artifacts }
        : (Array.isArray(resolved.result?.artifacts) && resolved.result.artifacts.length ? { artifacts: resolved.result.artifacts } : {})),
      ...(resolved.error ? { error: resolved.error } : {}),
      ...((live?.recentProgress?.length || resolved.recent_progress?.length) ? { recent_progress: live?.recentProgress?.length ? live.recentProgress : resolved.recent_progress } : {}),
      ...(resolved.pending?.length ? { pending_input: resolved.pending } : {}),
    });
  }

  async inspect(session, { cursor, limit, lines, stream, modelPage = false } = {}) {
    const ops = this.operations(session.id);
    const latest = ops.at(-1);
    if (!latest) return {};
    const explicitStream = typeof stream === 'string' && stream.length > 0;
    const resolvedStream = explicitStream ? stream : (latest.protocol === 'summon-jsonl' && modelPage ? 'events' : 'stdout');
    const latestDone = settled(latest.status);
    if (modelPage && !cursor) {
      const facts = this.factsFor(latest);
      const logFilePath = join(this.dataRoot, 'capabilities', 'exec-logs', latest.id, resolvedStream === 'events' ? 'events.jsonl' : `${resolvedStream}.log`);
      if (!explicitStream && limit === undefined && lines === undefined && (facts.output || facts.error || latestDone)) {
        return {
          ...facts,
          in_progress: !latestDone,
          output_call_id: latest.id,
          log_file: logFilePath,
          next_cursor: keyOf(latest.id, 0, resolvedStream),
        };
      }
      const tailMaxLines = Number.isSafeInteger(lines) && lines > 0 ? lines : null;
      const tailBytes = Number.isSafeInteger(limit) && limit > 0
        ? Math.max(1024, Math.min(limit, 262_144))
        : (tailMaxLines ? 65_536 : 24_576);
      const out = await readLogTail(logFilePath, tailBytes, tailMaxLines);
      const isRunning = !latestDone;
      return {
        ...facts,
        in_progress: isRunning,
        log_file: logFilePath,
        output_truncated: out.has_earlier,
        ...(isRunning
          ? { read_warning: '该后台会话仍在运行中，当前返回最新尾部进展；严禁据此抢跑定论或断言某项“不存在”，请等会话完结拿完整回执或直接读 log_file。' }
          : out.has_earlier
            ? { read_warning: `当前返回日志末尾片段（共 ${out.total_bytes} 字节），完整文件见 log_file 或通过 prev_cursor 向前翻阅。` }
            : {}),
        output_page: this.clean(out),
        output_call_id: latest.id,
        tail_start_offset: out.start_offset,
        total_bytes: out.total_bytes,
        prev_cursor: out.has_earlier ? keyOf(latest.id, Math.max(0, out.start_offset - tailBytes), resolvedStream) : null,
        next_cursor: null,
      };
    }
    let offset = 0, selected = latest, targetStream = resolvedStream;
    if (cursor) {
      let parsed;
      try { parsed = JSON.parse(cursor); } catch { reject('invalid_cursor', 'Invalid output cursor'); }
      selected = ops.find(item => item.id === parsed?.[0]) || latest;
      offset = Number.isSafeInteger(parsed?.[1]) && parsed[1] >= 0 ? parsed[1] : 0;
      targetStream = ['stdout', 'stderr', 'events'].includes(parsed?.[2]) ? parsed[2] : targetStream;
    }
    const defaultLimit = modelPage ? 24_576 : 65_536;
    const effectiveLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : defaultLimit;
    const file = join(this.dataRoot, 'capabilities', 'exec-logs', selected.id, targetStream === 'events' ? 'events.jsonl' : `${targetStream}.log`);
    const out = await readLogPage(file, offset, Math.max(1024, Math.min(effectiveLimit, 262_144)));
    const isRunning = !settled(selected.status);
    const truncated = Boolean(out?.more);
    return {
      ...this.factsFor(latest),
      in_progress: isRunning,
      log_file: file,
      output_truncated: truncated,
      ...(isRunning
        ? { read_warning: '该后台会话仍在运行中，当前仅返回阶段性日志片段；严禁据此抢跑定论，请等会话完结或直接读 log_file。' }
        : truncated
          ? { read_warning: '当前仅返回单页日志（尚有后续内容），请带 next_cursor 翻页或直接读 log_file。' }
          : {}),
      output_page: this.clean(out),
      output_call_id: selected.id,
      next_cursor: truncated ? keyOf(selected.id, out.next_offset, targetStream) : null,
    };
  }

  async input({ session, call, kind, input, request_id, interrupt = false, materialized_resources = [], beforeSubmit, signal }) {
    signal?.throwIfAborted();
    if (this.closing) reject('exec_closing', 'Gateway is shutting down', 503);
    const rawLatest = this.operations(session.id).at(-1);
    if (!rawLatest) reject('execution_not_found', 'No process exists for this Session', 404);
    const latest = rawLatest.archived_payload ? this.hydrateOp(rawLatest) : rawLatest;

    if (kind === 'next') {
      return inputs.nextTurn(this, session, call, latest, input, materialized_resources, beforeSubmit);
    }

    const { live, text } = inputs.prepareLiveInput(this, session, latest, kind, input);
    if (kind === 'steer' && live.firstCodexTurn) {
      const ready = await inputs.waitForFirstCodexTurn(live.firstCodexTurn.promise, signal);
      signal?.throwIfAborted();
      if (!ready || live.settled || live.stopping || this.closing) {
        reject('input_closed', 'The Codex turn is no longer accepting input', 409, { current_status: latest.status, can_steer: false });
      }
    }
    const targetRequest = inputs.pendingRequest(live, latest, kind, request_id);

    await beforeSubmit();
    if (live.settled || live.stopping || live.nativeOutcome || this.closing) rejectUnsubmitted('input_closed', 'The process stopped before the input was written');
    const wire = inputs.encodeInput(this, live, text, { kind, call, targetRequest, interrupt, materialized_resources });

    let ackDeferred = null;
    if (kind === 'steer' && live.launch.waitForSteerAck) {
      ackDeferred = Promise.withResolvers();
      live.inputAcks.set(call.id, ackDeferred);
    }

    try {
      await new Promise((resolveWrite, rejectWrite) => {
        live.child.stdin.write(wire, err => (err ? rejectWrite(err) : resolveWrite()));
      });
    } catch (writeErr) {
      if (ackDeferred) live.inputAcks.delete(call.id);
      throw writeErr;
    }

    let ackTimedOut = false;
    if (ackDeferred) {
      let ackTimer;
      const ack = await Promise.race([
        ackDeferred.promise,
        new Promise(resolveTimeout => {
          ackTimer = setTimeout(() => resolveTimeout(null), 20_000);
          ackTimer.unref?.();
        }),
      ]);
      clearTimeout(ackTimer);
      live.inputAcks.delete(call.id);
      if (ack && ack.ok === false) {
        throw Object.assign(new Error(ack.error || 'The engine rejected the steer input'), {
          code: 'steer_failed',
          status: 409,
          definiteFailure: true,
          details: {
            current_status: live.settled ? 'completed' : 'running',
            steer_mode: live.launch.steerMode || 'live',
          },
        });
      }
      if (!ack) ackTimedOut = true;
    }

    return inputs.inputReceipt(this, live, latest, { targetRequest, kind, interrupt, ackTimedOut, callId: call.id });
  }

  async stop({ session, suppressReceipt = false }) {
    this.starting.delete(session.id);
    const live = this.running.get(session.id);
    if (!live || live.settled) return { status: 'stopped' };
    live.stopping = true;
    if (suppressReceipt) live.suppressReceipt = true;
    live.firstCodexTurn?.resolve(false);
    if (live.protocol === 'summon-jsonl' && live.child.stdin.writable) {
      try { live.child.stdin.write(JSON.stringify({ summonInput: { type: 'stop' } }) + '\n'); } catch {}
    }
    const stopGraceMs = live.protocol === 'summon-jsonl' && live.engineId === 'codex' ? 3500 : 1200;
    const deadline = Date.now() + stopGraceMs;
    while (!live.settled && Date.now() < deadline) await new Promise(r => setTimeout(r, 80));
    if (!live.settled) {
      const terminated = await terminateTree(live.child).catch(() => !isProcessAlive(live.child?.pid));
      if (!terminated && isProcessAlive(live.child?.pid)) {
        live.stopping = false;
        return { status: 'stop_failed', pid: live.child?.pid || null, error: 'Subprocess tree remained alive after termination attempt' };
      }
      try { live.child.stdout?.destroy(); } catch {}
      try { live.child.stderr?.destroy(); } catch {}
      try { live.child.stdin?.destroy(); } catch {}
      live.forceFinalize?.(null, 'SIGTERM', null);
    }
    return { status: 'stopped' };
  }

  syncSessionNative(sessionId, patch) {
    const current = this.store.get(executionRecords, sessionId);
    if (!current) return;
    this.store.save(executionRecords, {
      id: sessionId,
      native: { ...(current.native || {}), ...patch },
      updated_at: new Date().toISOString(),
    });
  }

  recoverInterrupted() {
    return recoverInterrupted(this);
  }

  drainStatus() {
    const active = [...this.running.values()]
      .filter(live => !live.settled)
      .map(live => ({ kind: 'exec', id: live.opId, session_id: live.sessionId, status: 'running', safe_to_disconnect: false }));
    for (const [session_id, id] of this.starting) {
      if (!this.running.has(session_id)) active.push({ kind: 'exec', id, session_id, status: 'starting', safe_to_disconnect: false });
    }
    return { active, ready: active.length === 0 };
  }

  async pruneExecLogs({ maxBytes = EXEC_LOG_MAX_BYTES, maxAgeMs = EXEC_LOG_MAX_AGE_MS } = {}) {
    if (this.closing || !this.dataRoot) return { removedOps: 0, removedResources: 0 };
    const activeOpIds = new Set([
      ...[...this.running.values()].map(live => live.opId),
      ...this.starting.values(),
    ]);
    const nowMs = Date.now();
    let removedOps = 0;
    const logsRoot = join(this.dataRoot, 'capabilities', 'exec-logs');
    if (existsSync(logsRoot)) {
      const entries = [];
      let totalBytes = 0;
      let dirents = [];
      try { dirents = await readdir(logsRoot, { withFileTypes: true }); } catch {}
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue;
        const opId = dirent.name;
        const dirPath = join(logsRoot, opId);
        let dirBytes = 0;
        let newestMtime = 0;
        try {
          const dirStat = await stat(dirPath);
          newestMtime = dirStat.mtimeMs;
          const files = await readdir(dirPath, { withFileTypes: true });
          for (const f of files) {
            if (!f.isFile()) continue;
            try {
              const st = await stat(join(dirPath, f.name));
              dirBytes += st.size;
              if (st.mtimeMs > newestMtime) newestMtime = st.mtimeMs;
            } catch {}
          }
        } catch { continue; }
        totalBytes += dirBytes;
        if (!activeOpIds.has(opId)) {
          entries.push({ opId, dirPath, bytes: dirBytes, mtimeMs: newestMtime });
        }
      }
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of entries) {
        const expired = (nowMs - item.mtimeMs) > maxAgeMs;
        if (!expired && totalBytes <= maxBytes) break;
        try {
          await rm(item.dirPath, { recursive: true, force: true });
          totalBytes = Math.max(0, totalBytes - item.bytes);
          removedOps++;
        } catch {}
      }
    }

    // Prune spilled tool/message/report files individually by file age & total size (never wiping active files via parent dir deletion).
    const spillsRoot = join(this.dataRoot, 'capabilities', 'tool-spills');
    if (existsSync(spillsRoot)) {
      const spillFiles = [];
      let spillBytes = 0;
      let dirents = [];
      try { dirents = await readdir(spillsRoot, { withFileTypes: true }); } catch {}
      for (const dirent of dirents) {
        if (!dirent.isFile()) continue;
        const filePath = join(spillsRoot, dirent.name);
        try {
          const st = await stat(filePath);
          spillBytes += st.size;
          spillFiles.push({ filePath, bytes: st.size, mtimeMs: st.mtimeMs });
        } catch {}
      }
      const minProtectMs = 10 * 60_000;
      spillFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of spillFiles) {
        if ((nowMs - item.mtimeMs) < minProtectMs) continue;
        const expired = (nowMs - item.mtimeMs) > maxAgeMs;
        if (!expired && spillBytes <= maxBytes) break;
        try {
          await rm(item.filePath, { force: true });
          spillBytes = Math.max(0, spillBytes - item.bytes);
          removedOps++;
        } catch {}
      }
    }

    let removedResources = 0;
    const isStillSafeToEvict = sid => {
      if (this.running.has(sid) || this.starting.has(sid)) return false;
      const latest = this.store.get(executionRecords, sid);
      return !latest || settled(latest.status) || latest.status === 'idle';
    };
    const dirSizeBytes = async dirPath => {
      let bytes = 0;
      let latestMtime = 0;
      try {
        const st = await stat(dirPath);
        latestMtime = st.mtimeMs;
        const entries = await readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const child = join(dirPath, entry.name);
          if (entry.isFile()) {
            try {
              const cst = await stat(child);
              bytes += cst.size;
              if (cst.mtimeMs > latestMtime) latestMtime = cst.mtimeMs;
            } catch {}
          } else if (entry.isDirectory()) {
            const sub = await dirSizeBytes(child);
            bytes += sub.bytes;
            if (sub.mtimeMs > latestMtime) latestMtime = sub.mtimeMs;
          }
        }
      } catch {}
      return { bytes, mtimeMs: latestMtime };
    };

    // Enforce 256 MiB pressure cap ONLY on rebuildable capabilities/session-resources (never workspace/research-scratch).
    const sessionResRoot = join(this.dataRoot, 'capabilities', 'session-resources');
    if (existsSync(sessionResRoot)) {
      let dirents = [];
      try { dirents = await readdir(sessionResRoot, { withFileTypes: true }); } catch {}
      const keptEvictable = [];
      let keptTotalBytes = 0;
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue;
        const sid = dirent.name;
        if (!isStillSafeToEvict(sid)) continue;
        const sess = this.store.get(executionRecords, sid);
        const dirPath = join(sessionResRoot, sid);
        const info = await dirSizeBytes(dirPath);
        let stale = !sess || !sess.can_continue;
        if (!stale && info.mtimeMs > 0 && nowMs - info.mtimeMs > SESSION_RESOURCE_STALE_MS) {
          stale = true;
        }
        if (stale) {
          if (!isStillSafeToEvict(sid)) continue;
          try {
            await rm(dirPath, { recursive: true, force: true });
            removedResources++;
          } catch {}
        } else {
          keptTotalBytes += info.bytes;
          // Only pressure-evict directories whose manifest is explicitly populated AND contains solely
          // rebuildable immutable file refs (never evict workspace_file snapshots or unmanifested dirs while resumable <24h!).
          const manifest = Array.isArray(sess?.materialized_manifest) ? sess.materialized_manifest : [];
          const allRebuildableFiles = manifest.length > 0 && manifest.every(item =>
            item?.kind === 'file' && typeof item.id === 'string' && item.id && !item.id.startsWith('ws:') && !item.workspace_id,
          );
          if (allRebuildableFiles) {
            keptEvictable.push({ sid, dirPath, bytes: info.bytes, mtimeMs: info.mtimeMs });
          }
        }
      }
      if (keptTotalBytes > SESSION_RESOURCE_MAX_BYTES) {
        keptEvictable.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const item of keptEvictable) {
          if (keptTotalBytes <= SESSION_RESOURCE_MAX_BYTES) break;
          if (!isStillSafeToEvict(item.sid)) continue;
          try {
            await rm(item.dirPath, { recursive: true, force: true });
            keptTotalBytes = Math.max(0, keptTotalBytes - item.bytes);
            removedResources++;
          } catch {}
        }
      }
    }

    // Legacy research-scratch retains TTL-only cleanup (never subject to session-resources byte cap).
    const scratchRoot = join(this.dataRoot, 'workspace', 'research-scratch');
    if (existsSync(scratchRoot)) {
      let dirents = [];
      try { dirents = await readdir(scratchRoot, { withFileTypes: true }); } catch {}
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue;
        const sid = dirent.name;
        if (!isStillSafeToEvict(sid)) continue;
        const sess = this.store.get(executionRecords, sid);
        const dirPath = join(scratchRoot, sid);
        let stale = !sess || !sess.can_continue;
        if (!stale) {
          try {
            const st = await stat(dirPath);
            if (nowMs - st.mtimeMs > SESSION_RESOURCE_STALE_MS) stale = true;
          } catch {}
        }
        if (stale && isStillSafeToEvict(sid)) {
          try {
            await rm(dirPath, { recursive: true, force: true });
            removedResources++;
          } catch {}
        }
      }
    }
    return { removedOps, removedResources };
  }

  async close() {
    this.closing = true;
    this.starting.clear();
    this.secretBroker?.revokeAll?.();
    await Promise.allSettled([...this.running.values()].map(async live => {
      live.interruptedByRestart = true;
      live.firstCodexTurn?.resolve(false);
      try {
        const current = this.store.get(operationRecords, live.opId);
        if (current && !settled(current.status)) {
          this.store.save(operationRecords, { id: live.opId, interrupted_by_restart: true });
        }
      } catch {}
      await terminateTree(live.child).catch(() => {});
    }));
    this.running.clear();
    await this.codexDaemon?.close?.().catch(() => {});
  }
}
