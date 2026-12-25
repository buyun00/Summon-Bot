import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { isProcessAlive, terminatePidTree, terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { detectHostCommand } from '../engines/service.mjs';
import { buildSafeEnv } from './exec-environment.mjs';

const READY_TIMEOUT_MS = 12_000;
const READY_POLL_MS = 150;
const HEALTH_RECHECK_IDLE_MS = 60_000;
const MAX_HEALTH_FAILURES = 3;
const ORPHAN_TOKEN_RE = /^codex-daemon-(\d+)-(\d+)\.token$/;
const ORPHAN_PID_RE = /^codex-daemon-(\d+)-(\d+)\.pid$/;

function normalizeMatchText(value) {
  const s = String(value || '').replace(/\\/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

function listCodexDaemonProcesses() {
  const parseOutput = stdout => {
    const rows = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const m = /^(\d+)\s+([\s\S]+)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const cmd = m[2].trim();
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) continue;
      const norm = normalizeMatchText(cmd);
      if (!norm.includes('app-server') || !norm.includes('--ws-token-file') || !norm.includes('codex-daemon-')) continue;
      rows.push({ pid, cmdNorm: norm });
    }
    return rows;
  };
  if (process.platform === 'win32') {
    const psExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = "Get-CimInstance Win32_Process -Filter \"CommandLine LIKE '%codex-daemon-%'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }";
    return new Promise(resolveRes => {
      execFile(psExe, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (err) resolveRes({ ok: false, rows: [] });
        else resolveRes({ ok: true, rows: parseOutput(stdout) });
      });
    });
  }
  return new Promise(resolveRes => {
    execFile('ps', ['-eo', 'pid=,args='], { timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) resolveRes({ ok: false, rows: [] });
      else resolveRes({ ok: true, rows: parseOutput(stdout) });
    });
  });
}

function allocateLoopbackPort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(err => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

/**
 * Manages a single lazily-started, loopback-only persistent `codex app-server` daemon
 * authenticated with a per-launch random capability token.
 * Individual Codex turns connect over WebSocket and close only their client socket on
 * turn completion, preserving loaded threads, MCP servers, and upstream KV/WS state.
 */
export class CodexDaemonManager {
  constructor({ dataRoot, releaseRoot, getNativeSearchConfig = null, secrets = null, hasActiveClients = null }) {
    this.dataRoot = resolve(dataRoot);
    this.releaseRoot = resolve(releaseRoot);
    this.getNativeSearchConfig = getNativeSearchConfig;
    this.secrets = secrets;
    this.hasActiveClients = typeof hasActiveClients === 'function' ? hasActiveClients : () => false;
    this.child = null;
    this.url = null;
    this.readyUrl = null;
    this.token = null;
    this.tokenFile = null;
    this.pidFile = null;
    this.executable = null;
    this.lastVerifiedAt = 0;
    this.consecutiveHealthFailures = 0;
    this.opLock = null;
    this.orphansSwept = false;
    this.closed = false;
  }

  #cleanupTokenFile(filePath = this.tokenFile, pidPath = this.pidFile) {
    if (filePath) {
      try { rmSync(filePath, { force: true }); } catch {}
    }
    if (pidPath) {
      try { rmSync(pidPath, { force: true }); } catch {}
    }
  }

  #clearState(expectedChild = null) {
    if (expectedChild && this.child && this.child !== expectedChild) return;
    const oldTokenFile = this.tokenFile;
    const oldPidFile = this.pidFile;
    this.child = null;
    this.url = null;
    this.readyUrl = null;
    this.token = null;
    this.tokenFile = null;
    this.pidFile = null;
    this.executable = null;
    this.lastVerifiedAt = 0;
    this.consecutiveHealthFailures = 0;
    this.#cleanupTokenFile(oldTokenFile, oldPidFile);
  }

  async #sweepOrphanedDaemons(runtimeDir) {
    if (this.orphansSwept) return;
    this.orphansSwept = true;
    let entries;
    try { entries = readdirSync(runtimeDir); } catch { this.orphansSwept = false; return; }

    // Group stale token/pid pairs keyed by "<ownerPid>-<port>" ONLY when ownerPid is confirmed dead.
    const orphanEntries = new Map();
    for (const name of entries) {
      const tm = ORPHAN_TOKEN_RE.exec(name);
      const pm = tm ? null : ORPHAN_PID_RE.exec(name);
      const m = tm || pm;
      if (!m) continue;
      const ownerPid = Number(m[1]);
      const port = m[2];
      if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0) continue;
      if (ownerPid === process.pid || isProcessAlive(ownerPid)) continue;
      const key = `${ownerPid}-${port}`;
      if (!orphanEntries.has(key)) {
        const tokenPath = resolve(join(runtimeDir, `codex-daemon-${ownerPid}-${port}.token`));
        const pidPath = resolve(join(runtimeDir, `codex-daemon-${ownerPid}-${port}.pid`));
        orphanEntries.set(key, {
          ownerPid,
          port,
          tokenPath,
          tokenPathNorm: normalizeMatchText(tokenPath),
          listenNorm: normalizeMatchText(`ws://127.0.0.1:${port}`),
          pidPath,
          hasToken: false,
          hasPid: false,
          candidatePid: null,
        });
      }
      const item = orphanEntries.get(key);
      if (tm) item.hasToken = true;
      if (pm) {
        item.hasPid = true;
        try {
          const parsedPid = Number(readFileSync(item.pidPath, 'utf8').trim());
          if (Number.isSafeInteger(parsedPid) && parsedPid > 0 && parsedPid !== process.pid) {
            item.candidatePid = parsedPid;
          }
        } catch {}
      }
    }
    if (!orphanEntries.size) return;

    // NEVER trust a bare PID file alone (OS PID reuse risk): always verify live CommandLine against exact full tokenPath & listen port!
    const procScan = await listCodexDaemonProcesses();
    if (!procScan.ok) {
      this.orphansSwept = false;
      return;
    }

    let anyCleanupFailed = false;
    for (const item of orphanEntries.values()) {
      const matchedPids = new Set();
      for (const proc of procScan.rows) {
        if (proc.cmdNorm.includes(item.tokenPathNorm) && proc.cmdNorm.includes(item.listenNorm)) {
          matchedPids.add(proc.pid);
        }
      }
      // If a candidatePid from .pid is alive, ONLY include it when already verified in matchedPids above.
      let allTerminated = true;
      for (const pid of matchedPids) {
        const terminated = await terminatePidTree(pid).catch(() => false);
        if (!terminated && isProcessAlive(pid)) {
          allTerminated = false;
          anyCleanupFailed = true;
        }
      }
      // Only remove stale token/pid files once every verified daemon process for that entry is confirmed gone.
      if (allTerminated) {
        if (item.hasToken) {
          try { rmSync(item.tokenPath, { force: true }); } catch { anyCleanupFailed = true; }
        }
        if (item.hasPid) {
          try { rmSync(item.pidPath, { force: true }); } catch { anyCleanupFailed = true; }
        }
      }
    }
    if (anyCleanupFailed) this.orphansSwept = false;
  }

  async #probeReady(readyUrl) {
    try {
      const res = await fetch(readyUrl, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async ensureRunning({ executable = null, extraArgs = [] } = {}) {
    if (this.closed) return null;
    if (Array.isArray(extraArgs) && extraArgs.length > 0) return null;

    const exe = (typeof executable === 'string' && executable.trim())
      ? executable.trim()
      : (detectHostCommand('codex') || 'codex');

    // Serialize start / health-check / recycle behind one lock to prevent concurrent races.
    while (this.opLock) {
      await this.opLock.catch(() => null);
      if (this.closed) return null;
    }

    const runOp = async () => {
      if (this.child && !this.child.killed && this.child.exitCode === null && this.url && this.token) {
        if (this.executable && this.executable !== exe) return null;
        const nowMs = Date.now();
        if (nowMs - this.lastVerifiedAt < HEALTH_RECHECK_IDLE_MS) {
          return { daemonUrl: this.url, daemonToken: this.token };
        }
        const ok = await this.#probeReady(this.readyUrl);
        if (ok) {
          this.consecutiveHealthFailures = 0;
          this.lastVerifiedAt = Date.now();
          return { daemonUrl: this.url, daemonToken: this.token };
        }
        this.consecutiveHealthFailures += 1;
        // NEVER kill a shared daemon while sibling Codex sessions are actively running, or on a single transient hiccup!
        // Fall back to isolated stdio for this caller instead.
        if (this.hasActiveClients() || this.consecutiveHealthFailures < MAX_HEALTH_FAILURES) {
          return null;
        }
        const stale = this.child;
        this.#clearState(stale);
        await terminateTree(stale).catch(() => {});
      }
      return this.#start(exe);
    };

    const promise = runOp();
    this.opLock = promise;
    try {
      return await promise;
    } finally {
      if (this.opLock === promise) this.opLock = null;
    }
  }

  async #start(exe) {
    if (this.closed) return null;
    let port;
    try {
      port = await allocateLoopbackPort();
    } catch {
      return null;
    }
    if (!port) return null;

    const token = randomBytes(32).toString('hex');
    const runtimeDir = join(this.dataRoot, 'capabilities', 'runtime');
    await this.#sweepOrphanedDaemons(runtimeDir).catch(() => {});
    const tokenFile = join(runtimeDir, `codex-daemon-${process.pid}-${port}.token`);
    const pidFile = join(runtimeDir, `codex-daemon-${process.pid}-${port}.pid`);
    try {
      mkdirSync(runtimeDir, { recursive: true });
      writeFileSync(tokenFile, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      return null;
    }

    const nativeSearch = this.getNativeSearchConfig?.() || null;
    const { env } = buildSafeEnv(
      undefined,
      null,
      this.dataRoot,
      null,
      this.releaseRoot,
      nativeSearch,
      null,
      this.secrets,
      {},
    );

    const daemonUrl = `ws://127.0.0.1:${port}`;
    const readyUrl = `http://127.0.0.1:${port}/readyz`;
    const isWin = process.platform === 'win32';
    let child;
    try {
      child = spawn(exe, [
        'app-server',
        '--listen', daemonUrl,
        '--ws-auth', 'capability-token',
        '--ws-token-file', tokenFile,
      ], {
        cwd: this.dataRoot,
        env,
        shell: isWin && !/\.exe$/i.test(exe),
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch {
      this.#cleanupTokenFile(tokenFile);
      return null;
    }

    // Drain stderr continuously so the pipe buffer never blocks the daemon.
    child.stderr?.on('data', () => {});
    let exitedEarly = false;
    child.once('error', () => {
      exitedEarly = true;
      this.#clearState(child);
    });
    child.once('exit', () => {
      exitedEarly = true;
      this.#clearState(child);
    });

    const deadline = Date.now() + READY_TIMEOUT_MS;
    let ready = false;
    while (!this.closed && !exitedEarly && Date.now() < deadline) {
      if (await this.#probeReady(readyUrl)) {
        ready = true;
        break;
      }
      await new Promise(r => setTimeout(r, READY_POLL_MS));
    }

    if (!ready || this.closed || exitedEarly) {
      this.#cleanupTokenFile(tokenFile, pidFile);
      await terminateTree(child).catch(() => {});
      return null;
    }

    if (child.pid) {
      try { writeFileSync(pidFile, `${child.pid}\n`, { encoding: 'utf8', mode: 0o600 }); } catch {}
    }

    this.child = child;
    this.url = daemonUrl;
    this.readyUrl = readyUrl;
    this.token = token;
    this.tokenFile = tokenFile;
    this.pidFile = pidFile;
    this.executable = exe;
    this.lastVerifiedAt = Date.now();
    return { daemonUrl, daemonToken: token };
  }

  async close() {
    this.closed = true;
    if (this.opLock) {
      await this.opLock.catch(() => {});
    }
    const child = this.child;
    this.#clearState();
    if (child) {
      await terminateTree(child).catch(() => {});
    }
  }
}
