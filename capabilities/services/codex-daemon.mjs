import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { detectHostCommand } from '../engines/service.mjs';
import { buildSafeEnv } from './exec-environment.mjs';

const READY_TIMEOUT_MS = 12_000;
const READY_POLL_MS = 150;
const HEALTH_RECHECK_IDLE_MS = 60_000;
const MAX_HEALTH_FAILURES = 3;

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
    this.executable = null;
    this.lastVerifiedAt = 0;
    this.consecutiveHealthFailures = 0;
    this.opLock = null;
    this.closed = false;
  }

  #cleanupTokenFile(filePath = this.tokenFile) {
    if (!filePath) return;
    try { rmSync(filePath, { force: true }); } catch {}
  }

  #clearState(expectedChild = null) {
    if (expectedChild && this.child && this.child !== expectedChild) return;
    const oldTokenFile = this.tokenFile;
    this.child = null;
    this.url = null;
    this.readyUrl = null;
    this.token = null;
    this.tokenFile = null;
    this.executable = null;
    this.lastVerifiedAt = 0;
    this.consecutiveHealthFailures = 0;
    this.#cleanupTokenFile(oldTokenFile);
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
    const tokenFile = join(runtimeDir, `codex-daemon-${process.pid}-${port}.token`);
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
      this.#cleanupTokenFile(tokenFile);
      await terminateTree(child).catch(() => {});
      return null;
    }

    this.child = child;
    this.url = daemonUrl;
    this.readyUrl = readyUrl;
    this.token = token;
    this.tokenFile = tokenFile;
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
