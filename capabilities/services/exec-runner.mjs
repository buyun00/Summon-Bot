import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPathAccess, pathWithin } from '../../bot/src/capabilities/file-policy.mjs';
import { attachWindowsJob, cleanEnvironment, terminateTree } from '../../bot/src/runtime/process-tools.mjs';
import { botRootDir, protectedRuntimeDirs, validateBotRelPath } from '../bot-management/folders.mjs';
import { hostExperiencePath, hostProfilePath, roomMemoryPath } from '../memory/store.mjs';
import { capabilitiesMemoryPath } from '../engines/capability-profile.mjs';
import { acpBridgeScriptPath, detectHostCommand, engineRootDir, extraToolDirs, validateEngineRelPath } from '../engines/service.mjs';
import { capabilitiesDataRoot } from '../skills/service.mjs';
import { knowledgeDataRoot, knowledgeIndexPath } from '../knowledge/service.mjs';
import { keyOf, reject } from '../platform/contract.mjs';
import { pipeNativeText } from './windows-native-text.mjs';

export const operationRecords = 'session-operations';
const executionRecords = 'platform-sessions';
const windows = process.platform === 'win32';
const programRoot = fileURLToPath(new URL('../../', import.meta.url));
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const envNameRe = /^[A-Za-z_][A-Za-z0-9_]*$/;
const validText = (v, max = 32_768) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
const settled = s => ['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'not_submitted'].includes(s);
const MAX_COOLDOWN_CYCLES = 3;
const MIN_COOLDOWN_MS = 15_000;
const DEFAULT_COOLDOWN_MS = 5 * 60_000;
const MAX_COOLDOWN_MS = 2 * 60 * 60_000;
const DEFAULT_EXEC_TIMEOUT_MS = 180_000;
const MIN_EXEC_TIMEOUT_MS = 5_000;
const MAX_EXEC_TIMEOUT_MS = 1_800_000;

function rejectUnsubmitted(code, message) {
  throw Object.assign(new Error(message), { code, status: 409, beforeSubmit: true });
}

async function waitForFirstCodexTurn(turn, signal) {
  if (!signal) return turn;
  signal.throwIfAborted();
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([turn, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function resolveExecTimeoutMs(data) {
  if (data?.timeout_sec == null) return DEFAULT_EXEC_TIMEOUT_MS;
  const num = Number(data.timeout_sec);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_EXEC_TIMEOUT_MS;
  return Math.max(MIN_EXEC_TIMEOUT_MS, Math.min(MAX_EXEC_TIMEOUT_MS, Math.round(num * 1000)));
}

const QUOTA_ERROR_RE = /\b429\b|resource[_\s-]*exhausted|rate[_\s-]*limit|too many requests|quota.*(?:exhaust|exceed|limit|reset)|capacity.*(?:exhaust|limit)|model_capacity_exhausted/i;

const SHELL_INTERPRETER_RE = /^(?:pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?|sh|bash|zsh)$/i;
const BOT_SCRIPT_REL_RE = /^scripts\/[A-Za-z0-9_./-]+\.mjs$/;
const OUTER_POWERSHELL_RE = /^\s*(?:pwsh|powershell)(?:\.exe)?(?:\s+(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+))*\s+(?:-Command|-c)\s+("([\s\S]+)"|'([\s\S]+)')\s*$/i;

function unwrapJsonStringInput(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return raw;
  try {
    const parsed = JSON.parse(trimmed);
    if (plain(parsed) && ['shell', 'command', 'node', 'script', 'engine'].some(k => parsed[k] !== undefined)) {
      return parsed;
    }
  } catch {}
  return raw;
}

function sanitizeWindowsPowerShell(raw) {
  if (!windows || typeof raw !== 'string') return raw;
  let text = raw.trim();
  // Safely unwrap redundant outer `powershell -NoProfile -Command "..."` wrapper
  // (exec-runner already launches powershell.exe -NoProfile -NonInteractive -EncodedCommand)
  const psMatch = text.match(OUTER_POWERSHELL_RE);
  if (psMatch) {
    const doubleQuoted = psMatch[2];
    const singleQuoted = psMatch[3];
    if (doubleQuoted !== undefined && !/[^\\]"/.test(doubleQuoted)) {
      text = doubleQuoted.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (singleQuoted !== undefined && !singleQuoted.includes("'")) {
      text = singleQuoted;
    }
  }
  // Expand common Windows CMD-style %USERPROFILE% / %LOCALAPPDATA% / %APPDATA% tokens in local paths
  const hostVars = {
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
  };
  text = text.replace(/%(USERPROFILE|LOCALAPPDATA|APPDATA)%/gi, (match, key) => {
    const val = hostVars[key.toUpperCase()];
    return val ? val : match;
  });
  return text;
}

function cleanPowerShellCliXml(raw) {
  if (typeof raw !== 'string' || (!raw.includes('#< CLIXML') && !raw.includes('<Objs '))) return raw;
  const beforeXml = raw.split('#< CLIXML')[0]?.trim() || '';
  const decodeXml = s => s
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x000A_/g, '\n')
    .replace(/_x000D_/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  const lines = [];
  for (const m of raw.matchAll(/<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g)) {
    const part = decodeXml(m[1]).trim();
    if (part) lines.push(part);
  }
  if (lines.length) {
    return beforeXml ? `${beforeXml}\n${lines.join('\n')}` : lines.join('\n');
  }
  const stripped = raw.replace(/#< CLIXML[\s\S]*?<\/Objs>/g, '').replace(/<Objs[\s\S]*?<\/Objs>/g, '').trim();
  return stripped || beforeXml;
}

function normalizeExecInput(rawInput) {
  const input = unwrapJsonStringInput(rawInput);
  if (typeof input === 'string') return { shell: input };
  if (!plain(input)) return input;
  const data = { ...input };
  if (data.shell === undefined && data.node === undefined && data.script === undefined && data.engine === undefined && typeof data.command === 'string') {
    data.shell = data.command;
    delete data.command;
  }
  if (data.engine === undefined && data.node === undefined && typeof data.shell === 'string' && typeof data.script === 'string' &&
      SHELL_INTERPRETER_RE.test(data.shell.trim()) && !BOT_SCRIPT_REL_RE.test(data.script.trim())) {
    data.shell = data.script;
    delete data.script;
  }
  return data;
}

export function detectQuotaCooldown(text) {
  const raw = String(text || '').trim();
  if (!raw || !QUOTA_ERROR_RE.test(raw)) return null;
  let retryMs = null;

  // Match "Resets in 1h 17m", "Resets in 17m", "Resets in 45s", "try again in 12 minutes"
  const compound = raw.match(/(?:resets?\s+in|try\s+again\s+in|retry\s+(?:after|in)|wait)\s*(?:(\d+)\s*h(?:ours?|r)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds?)?)?)?/i);
  if (compound && (compound[1] || compound[2] || compound[3])) {
    const h = Number(compound[1] || 0);
    const m = Number(compound[2] || 0);
    const s = Number(compound[3] || 0);
    const total = (h * 3600 + m * 60 + s) * 1000;
    if (total > 0) retryMs = total;
  }
  if (retryMs == null) {
    const simple = raw.match(/\b(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/i);
    if (simple) {
      const n = Number(simple[1]);
      const unit = simple[2].toLowerCase();
      if (unit.startsWith('h')) retryMs = n * 3600_000;
      else if (unit.startsWith('m')) retryMs = n * 60_000;
      else retryMs = n * 1000;
    }
  }
  if (retryMs == null) {
    const isoMatch = raw.match(/\b(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d))\b/);
    if (isoMatch) {
      const targetMs = Date.parse(isoMatch[1]);
      if (Number.isFinite(targetMs) && targetMs > Date.now()) {
        retryMs = targetMs - Date.now();
      }
    }
  }
  const clamped = Math.max(MIN_COOLDOWN_MS, Math.min(MAX_COOLDOWN_MS, (retryMs ?? DEFAULT_COOLDOWN_MS) + 5000));
  return {
    retryAfterMs: clamped,
    reason: raw.replace(/\s+/g, ' ').slice(0, 260),
  };
}

function formatCooldownLabel(untilMs) {
  const remainSec = Math.max(1, Math.ceil((untilMs - Date.now()) / 1000));
  if (remainSec < 60) return `引擎配额冷却中，约 ${remainSec} 秒后自动续跑`;
  const mins = Math.ceil(remainSec / 60);
  if (mins < 60) return `引擎配额冷却中，约 ${mins} 分钟后自动续跑`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `引擎配额冷却中，约 ${h} 小时 ${m} 分钟后自动续跑` : `引擎配额冷却中，约 ${h} 小时后自动续跑`;
}

function buildSafeEnv(rawEnv, optionalEnv = null, dataRoot = null, botId = null, releaseRoot = null, nativeSearch = null, originRoomId = null) {
  const env = cleanEnvironment();
  for (const key of ['CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const secrets = [];
  if (dataRoot) {
    env.SUMMON_CAPABILITIES_DIR = capabilitiesDataRoot(dataRoot);
    env.SUMMON_KNOWLEDGE_DIR = knowledgeDataRoot(dataRoot);
    env.SUMMON_KNOWLEDGE_INDEX_FILE = knowledgeIndexPath(dataRoot);
    env.SUMMON_HOST_PROFILE_FILE = hostProfilePath(dataRoot);
    env.SUMMON_HOST_EXPERIENCE_FILE = hostExperiencePath(dataRoot);
    env.SUMMON_CAPABILITIES_MEMORY_FILE = capabilitiesMemoryPath(dataRoot);
    if (originRoomId) {
      try { env.SUMMON_PROJECT_MEMORY_FILE = roomMemoryPath(dataRoot, originRoomId); } catch {}
    }
    if (botId) env.SUMMON_BOT_DIR = botRootDir(dataRoot, botId);
  }
  if (releaseRoot) {
    const cliPath = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-native-search.mjs');
    if (existsSync(cliPath)) env.SUMMON_NATIVE_SEARCH_CLI = cliPath;
  }
  if (nativeSearch?.url && nativeSearch?.token) {
    env.SUMMON_NATIVE_SEARCH_URL = nativeSearch.url;
    env.SUMMON_NATIVE_SEARCH_TOKEN = nativeSearch.token;
    secrets.push(nativeSearch.token);
  }
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const existing = (env[pathKey] || '').split(delimiter).filter(Boolean);
  env[pathKey] = [...new Set([...existing, ...extraToolDirs()])].join(delimiter);

  if (Array.isArray(optionalEnv)) {
    for (const rawName of optionalEnv) {
      const name = String(rawName || '').trim();
      if (!envNameRe.test(name)) continue;
      const val = process.env[name];
      if (val !== undefined) {
        env[name] = val;
        if (val) secrets.push(val);
      }
    }
  }
  if (rawEnv == null) return { env, secrets };
  const pairs = Array.isArray(rawEnv)
    ? rawEnv.map(name => [String(name || '').trim(), String(name || '').trim()])
    : plain(rawEnv)
      ? Object.entries(rawEnv).map(([k, v]) => [k, typeof v === 'string' ? v : v?.env])
      : reject('invalid_arguments', 'env must be an array of env names or { KEY: "VAR" } map');
  for (const [key, ref] of pairs) {
    if (!envNameRe.test(key) || typeof ref !== 'string' || !envNameRe.test(ref)) {
      reject('invalid_arguments', `Invalid environment variable name: ${key}`);
    }
    const val = process.env[ref];
    if (val === undefined) reject('secret_missing', `Environment variable ${ref} is not configured in host secrets`, 409);
    env[key] = val;
    if (val) secrets.push(val);
  }
  return { env, secrets };
}

async function hostCredentialPaths(dataRoot) {
  const home = homedir();
  const paths = [
    join(dataRoot, 'config'),
    resolve(process.env.CODEX_HOME || join(home, '.codex'), 'auth.json'),
    process.env.GROK_AUTH_PATH || resolve(process.env.GROK_HOME || join(home, '.grok'), 'auth.json'),
    resolve(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), '.credentials.json'),
    join(home, '.claude.json'),
    join(home, '.local', 'share', 'opencode', 'auth.json'),
    ...['.ssh', '.aws', '.azure', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/gcloud'].map(n => join(home, n)),
  ];
  const resolved = await Promise.all(paths.map(p => realpath(p).catch(() => null)));
  return [...paths, ...resolved.filter(Boolean)];
}

async function readLogBytes(file, offset, length) {
  const buffer = Buffer.alloc(length);
  let used = 0;
  while (used < length) {
    const { bytesRead } = await file.read(buffer, used, length - used, offset + used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  return buffer.subarray(0, used);
}

async function readLogPage(filePath, offset = 0, limit = 65_536) {
  const fh = await open(filePath, 'r').catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!fh) return { text: '', next_offset: offset, more: false };
  try {
    const size = (await fh.stat()).size;
    const len = Math.min(limit + 1, Math.max(0, size - offset));
    if (!len) return { text: '', next_offset: offset, more: false };
    const buf = await readLogBytes(fh, offset, len);
    let start = 0;
    while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
    let end = Math.min(limit, buf.length);
    while (end > start && end < buf.length && (buf[end] & 0xc0) === 0x80) end--;
    return { text: buf.toString('utf8', start, end), next_offset: offset + end, more: end < buf.length };
  } finally {
    await fh.close();
  }
}

async function readLogTail(filePath, maxBytes = 12_288, maxLines = null) {
  const fh = await open(filePath, 'r').catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!fh) return { text: '', start_offset: 0, next_offset: 0, total_bytes: 0, has_earlier: false, more: false };
  try {
    const size = (await fh.stat()).size;
    if (!size) return { text: '', start_offset: 0, next_offset: 0, total_bytes: 0, has_earlier: false, more: false };
    const start = Math.max(0, size - maxBytes);
    const buf = await readLogBytes(fh, start, size - start);
    let first = 0;
    if (start > 0) {
      const firstNl = buf.indexOf(0x0a);
      if (firstNl >= 0 && firstNl + 1 < buf.length) first = firstNl + 1;
      else {
        while (first < buf.length && (buf[first] & 0xc0) === 0x80) first++;
      }
    }
    let alignedStart = start + first;
    let text = buf.toString('utf8', first);
    if (Number.isSafeInteger(maxLines) && maxLines > 0) {
      const lines = text.split('\n');
      const trailingEmpty = lines.length > 1 && lines.at(-1) === '';
      const contentLines = trailingEmpty ? lines.slice(0, -1) : lines;
      if (contentLines.length > maxLines) {
        const dropped = contentLines.slice(0, contentLines.length - maxLines).join('\n') + '\n';
        alignedStart += Buffer.byteLength(dropped, 'utf8');
        text = contentLines.slice(-maxLines).join('\n') + (trailingEmpty ? '\n' : '');
      }
    }
    return {
      text,
      start_offset: alignedStart,
      next_offset: start + buf.length,
      total_bytes: size,
      has_earlier: alignedStart > 0,
      more: false,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Direct in-memory local execution runner.
 * Two modes only: Bot `scripts/*.mjs` (via Summon's built-in Node) or native `shell`.
 */
export class ExecRunner {
  constructor({ store, dataRoot, releaseRoot = programRoot, workspace, onEvent, onWorkEvent, onProgressChange, onEngineHealth, onObserverSignal, onSessionStateChange, onShellSuccess, ensureKnowledgeIndex, getNativeSearchConfig = null, redact, secrets = null }) {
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
      secrets,
      redact: typeof redact === 'function' ? redact : (v => v),
    });
    this.starting = new Map(); // sessionId -> callId while preparing a process
    this.running = new Map(); // sessionId -> LiveRun
    this.parked = new Map(); // sessionId -> ParkedEntry (cooling_down)
    this.engineCooldowns = new Map(); // engineId -> { untilMs, untilIso, reason, timer, waiters: [] }
    this.closing = false;
    store.db.exec(`CREATE INDEX IF NOT EXISTS exec_op_session ON records(json_extract(data,'$.session_id'),created_at) WHERE kind='session-operations';
      CREATE INDEX IF NOT EXISTS exec_op_active ON records(created_at)
      WHERE kind='session-operations' AND COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','failed','stopped','cancelled','not_submitted','unsupported')`);
    this.opsBySession = store.db.prepare(`SELECT data FROM records WHERE kind='session-operations'
      AND json_extract(data,'$.session_id')=? ORDER BY created_at,rowid`);
    this.activeOps = store.db.prepare(`SELECT data FROM records INDEXED BY exec_op_active WHERE kind='session-operations'
      AND COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','failed','stopped','cancelled','not_submitted','unsupported')
      ORDER BY created_at,rowid`);
  }

  engineCooldown(engineId) {
    if (!engineId) return null;
    const cd = this.engineCooldowns.get(engineId);
    if (!cd) return null;
    if (Date.now() >= cd.untilMs) {
      this.releaseEngineCooldown(engineId);
      return null;
    }
    const remainingMs = Math.max(0, cd.untilMs - Date.now());
    return {
      engine_id: engineId,
      until: cd.untilIso,
      remaining_ms: Math.ceil(remainingMs / 30_000) * 30_000,
      reason: cd.reason,
      queued_sessions: cd.waiters.length,
    };
  }

  allCooldowns() {
    const out = {};
    for (const engineId of [...this.engineCooldowns.keys()]) {
      const info = this.engineCooldown(engineId);
      if (info) out[engineId] = info;
    }
    return out;
  }

  enterEngineCooldown(engineId, { retryAfterMs, reason }) {
    const nowMs = Date.now();
    const untilMs = nowMs + retryAfterMs;
    const untilIso = new Date(untilMs).toISOString();
    const existing = this.engineCooldowns.get(engineId);
    if (existing) {
      if (untilMs > existing.untilMs) {
        clearTimeout(existing.timer);
        existing.untilMs = untilMs;
        existing.untilIso = untilIso;
        existing.reason = reason;
        existing.timer = setTimeout(() => this.releaseEngineCooldown(engineId), Math.max(1000, untilMs - Date.now()));
        existing.timer.unref?.();
      }
      return existing;
    }
    const cd = {
      engineId,
      untilMs,
      untilIso,
      reason,
      waiters: [],
      timer: setTimeout(() => this.releaseEngineCooldown(engineId), Math.max(1000, retryAfterMs)),
    };
    cd.timer.unref?.();
    this.engineCooldowns.set(engineId, cd);
    this.onEngineHealth?.(engineId, { ok: false, cooldownUntil: untilIso, error: reason });
    return cd;
  }

  releaseEngineCooldown(engineId) {
    const cd = this.engineCooldowns.get(engineId);
    if (!cd) return;
    clearTimeout(cd.timer);
    this.engineCooldowns.delete(engineId);
    this.onEngineHealth?.(engineId, { ok: true, cooldownUntil: null });
    const waiters = cd.waiters.splice(0, cd.waiters.length);
    for (const entry of waiters) {
      if (entry.cancelled || this.closing) continue;
      void this.resumeParkedEntry(entry);
    }
  }

  parkEntry(entry, mode, meta = {}) {
    entry.mode = mode;
    entry.cooldownUntil = meta.cooldownUntil || null;
    entry.waitingReason = meta.waitingReason || null;
    this.parked.set(entry.session.id, entry);
    const liveProgress = formatCooldownLabel(Date.parse(meta.cooldownUntil) || (Date.now() + DEFAULT_COOLDOWN_MS));
    const op = this.store.save(operationRecords, {
      id: entry.call.id,
      session_id: entry.session.id,
      protocol: entry.launch.protocol,
      cwd: entry.launch.cwd,
      program_label: entry.launch.programLabel,
      resumable: entry.launch.resumable === true,
      origin_exec_input: entry.launch.originExecInput ?? entry.prior?.origin_exec_input ?? null,
      native_session_id: entry.nativeSessionId ?? entry.prior?.native_session_id ?? null,
      status: mode,
      cooldown_until: entry.cooldownUntil,
      waiting_reason: entry.waitingReason,
      cooldown_cycles: entry.cooldownCycles || 0,
      pending: [],
      input_revision: entry.inputRevision,
      started_at: entry.startedAt,
      finished_at: null,
      exit_code: null,
      exit_signal: null,
      error: null,
      result: null,
    });
    this.store.save(executionRecords, {
      id: entry.session.id,
      status: mode,
      live_progress: liveProgress,
      cooldown_until: entry.cooldownUntil,
      waiting_reason: entry.waitingReason,
      can_steer: true,
      can_continue: false,
      updated_at: new Date().toISOString(),
    });
    this.onProgressChange?.(entry.session.id);
    this.onSessionStateChange?.(entry.session.id, mode, {
      cooldown_until: entry.cooldownUntil,
      remaining_ms: entry.cooldownUntil ? Math.max(0, (Date.parse(entry.cooldownUntil) || Date.now()) - Date.now()) : null,
      waiting_reason: entry.waitingReason,
      live_progress: liveProgress,
      engine_id: entry.engineId,
    });
    if (mode === 'cooling_down' && entry.engineId) {
      const cd = this.engineCooldowns.get(entry.engineId);
      if (cd && !cd.waiters.includes(entry)) cd.waiters.push(entry);
    }
    return this.factsFor(op);
  }

  async resumeParkedEntry(entry) {
    if (entry.cancelled || this.closing) return;
    const sessionId = entry.session.id;
    const steerOverride = entry.steerOverride;
    this.starting.set(sessionId, entry.call.id);
    try {
      const latestSession = this.store.get(executionRecords, sessionId) || entry.session;
      const mergedResources = [
        ...(Array.isArray(entry.input?.payload?.materialized_resources) ? entry.input.payload.materialized_resources : []),
        ...(Array.isArray(entry.steerResources) ? entry.steerResources : []),
      ];
      const nextInput = entry.nativeSessionId && entry.launch.originExecInput && entry.dispatchedToEngine
        ? {
            ...entry.launch.originExecInput,
            payload: {
              ...(plain(entry.input?.payload) ? entry.input.payload : {}),
              text: entry.steerOverride || '配额冷却已结束，请接着刚才的上下文继续完成剩余工作。',
              ...(mergedResources.length ? { materialized_resources: mergedResources } : {}),
              sessionId: entry.nativeSessionId,
            },
          }
        : (plain(entry.input?.payload)
            ? {
                ...(entry.launch.originExecInput ? { ...entry.launch.originExecInput, ...entry.input } : entry.input),
                payload: {
                  ...entry.input.payload,
                  ...(entry.steerOverride ? { text: `${entry.input.payload.text || ''}\n\n[追加指令] ${entry.steerOverride}`.trim() } : {}),
                  ...(mergedResources.length ? { materialized_resources: mergedResources } : {}),
                  ...(entry.nativeSessionId ? { sessionId: entry.nativeSessionId } : {}),
                },
              }
            : entry.input);
      const nextPrior = entry.nativeSessionId
        ? { ...(entry.prior || {}), cwd: entry.launch.cwd, native_session_id: entry.nativeSessionId, input_revision: entry.inputRevision - 1, origin_exec_input: entry.launch.originExecInput }
        : entry.prior;
      const launch = await this.prepareLaunch(latestSession, entry.call, nextInput, nextPrior);
      if (entry.cancelled || this.closing || this.parked.get(sessionId) !== entry) return;
      const current = this.store.get(executionRecords, sessionId) || latestSession;
      if (current.authority_revoked || current.control?.state === 'paused') {
        await this.stop({ session: current });
        return;
      }
      if (entry.steerOverride !== steerOverride) return await this.resumeParkedEntry(entry);
      const cooldown = this.engineCooldown(entry.engineId);
      if (cooldown) {
        this.parkEntry(entry, 'cooling_down', { cooldownUntil: cooldown.until, waitingReason: cooldown.reason });
        return;
      }
      this.parked.delete(sessionId);
      this.spawnRun(current, entry.call, nextInput, launch, {
        prior: nextPrior,
        opId: entry.call.id,
        inputRevision: entry.inputRevision,
        startedAt: entry.startedAt,
        cooldownCycles: entry.cooldownCycles || 0,
        engineId: entry.engineId,
      });
    } catch (error) {
      if (entry.cancelled || this.closing) return;
      if (this.parked.get(sessionId) === entry) this.parked.delete(sessionId);
      const saved = this.store.save(operationRecords, {
        id: entry.call.id,
        status: 'failed',
        cooldown_until: null,
        waiting_reason: null,
        error: this.clean(error?.message || '自动续跑失败'),
        finished_at: new Date().toISOString(),
      });
      void this.publishReceipt(saved, 'terminal:failed');
    } finally {
      if (this.starting.get(sessionId) === entry.call.id) this.starting.delete(sessionId);
    }
  }

  resolveVaultText(text, secretsAcc, placeholderMap) {
    if (typeof text !== 'string' || !text.includes('{{vault:') || !this.secrets?.resolvePlaceholders) return text;
    const res = this.secrets.resolvePlaceholders(text);
    for (const s of res.secrets) secretsAcc.push(s);
    for (const [val, ph] of res.placeholderMap.entries()) placeholderMap.set(val, ph);
    return res.text;
  }

  clean(value, runSecrets = [], placeholderMap = null) {
    const mapEntries = placeholderMap instanceof Map && placeholderMap.size
      ? [...placeholderMap.entries()].sort((a, b) => b[0].length - a[0].length)
      : [];
    const reverseMask = v => {
      if (!mapEntries.length) return v;
      if (typeof v === 'string') return mapEntries.reduce((acc, [val, ph]) => acc.split(val).join(ph), v);
      if (Array.isArray(v)) return v.map(reverseMask);
      if (plain(v)) return Object.fromEntries(Object.entries(v).map(([k, val]) => [reverseMask(k), reverseMask(val)]));
      return v;
    };
    const preMasked = reverseMask(value);
    const redacted = this.redact(preMasked);
    if (!runSecrets.length) return redacted;
    const sorted = [...new Set(runSecrets.filter(Boolean))].sort((a, b) => b.length - a.length);
    const strip = s => sorted.reduce((acc, secret) => acc.split(secret).join('[redacted]'), s);
    const visit = v => typeof v === 'string' ? strip(v)
      : Array.isArray(v) ? v.map(visit)
      : plain(v) ? Object.fromEntries(Object.entries(v).map(([k, val]) => [strip(k), visit(val)]))
      : v;
    return visit(redacted);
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

  async prepareLaunch(session, call, input, prior) {
    const cwd = await this.resolveCwd(session);
    const data = normalizeExecInput(input);
    if (!plain(data)) reject('invalid_exec_input', 'Exec input must be a shell string or { engine | script | shell | node } object');
    const hasEngine = data.engine !== undefined;
    const hasScript = data.script !== undefined;
    const hasShell = data.shell !== undefined;
    const hasNode = data.node !== undefined;
    if (Number(hasEngine) + Number(hasScript) + Number(hasShell) + Number(hasNode) !== 1) {
      reject('invalid_exec_input', 'Provide exactly one of shell (inline command, or pass input as a string), node (inline UTF-8 JavaScript source), script (relative Bot file scripts/<file>.mjs), or engine');
    }

    if (hasEngine) {
      const engineId = String(data.engine || '').trim();
      const engineDir = engineRootDir(this.dataRoot, engineId);
      let meta = {};
      try { meta = JSON.parse(readFileSync(join(engineDir, 'engine.json'), 'utf8')); } catch {}
      const isAcp = meta.protocol === 'acp';
      const customRelScript = typeof meta.script === 'string' && meta.script.trim() ? validateEngineRelPath(meta.script) : null;
      const customScriptPath = customRelScript ? resolve(engineDir, customRelScript) : null;
      const hasCustomScript = Boolean(customScriptPath && customScriptPath.startsWith(engineDir + sep) && existsSync(customScriptPath));
      let scriptPath;
      if (isAcp && !hasCustomScript) {
        if (!existsSync(acpBridgeScriptPath)) {
          reject('engine_script_not_found', 'Built-in ACP bridge script is unavailable', 404);
        }
        scriptPath = acpBridgeScriptPath;
      } else {
        const relScript = customRelScript || 'bridge.mjs';
        scriptPath = resolve(engineDir, relScript);
        if (!scriptPath.startsWith(engineDir + sep) || !existsSync(scriptPath)) {
          reject('engine_script_not_found', `Engine script not found: ${engineId}/${relScript}`, 404);
        }
      }
      const actorBotId = session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null;
      const originRoomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
      const optionalSlots = Array.isArray(meta.env_slots) ? meta.env_slots : [];
      const nativeSearch = this.getNativeSearchConfig?.() || null;
      const { env, secrets } = buildSafeEnv(data.env, optionalSlots, this.dataRoot, actorBotId, this.releaseRoot, nativeSearch, originRoomId);
      const rejectInlineSecrets = values => {
        if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
          reject('inline_credential_forbidden', 'Pass secret env var names via env instead of inline values');
        }
      };
      const scriptArgs = Array.isArray(data.args) ? data.args.map(String) : [];
      const resumeSessionId = prior?.native_session_id ?? data.payload?.sessionId ?? null;
      const basePayload = plain(data.payload) ? { ...data.payload } : typeof data.payload === 'string' ? { text: data.payload } : {};
      if (typeof basePayload.text === 'string' && basePayload.text.trim()) {
        if (!resumeSessionId) {
          const contextBlocks = [];
          const projectMemoryFile = env.SUMMON_PROJECT_MEMORY_FILE;
          if (projectMemoryFile && existsSync(projectMemoryFile)) {
            try {
              if (readFileSync(projectMemoryFile, 'utf8').trim() && !basePayload.text.includes(projectMemoryFile)) {
                contextBlocks.push(`[本项目活规矩与避坑] 已挂载于环境变量 SUMMON_PROJECT_MEMORY_FILE（${projectMemoryFile}，含当前项目的线上基线、生效口径与实操避坑，开工前优先直读）。`);
              }
            } catch {}
          }
          const indexFile = env.SUMMON_KNOWLEDGE_INDEX_FILE;
          if (indexFile) {
            if (!existsSync(indexFile)) {
              try { this.ensureKnowledgeIndex?.(); } catch {}
            }
            if (existsSync(indexFile) && !basePayload.text.includes(indexFile)) {
              contextBlocks.push(`[共享知识与本机能力索引] 宿主画像、跨项目活经验（偏好与避坑）、长青领域文档及本机托管搜索直调入口均列于 ${indexFile}（按需直读/直调，无需退回 Bot 绕路）。`);
            }
          }
          if (contextBlocks.length) {
            basePayload.text = `${basePayload.text}\n\n${contextBlocks.join('\n')}`;
          }
        }
        if (Array.isArray(basePayload.materialized_resources) && basePayload.materialized_resources.length) {
          const lines = basePayload.materialized_resources.map(r =>
            `- ${r.name} (${r.mimeType || 'binary'}${r.media_kind ? `, ${r.media_kind}` : ''}${r.size != null ? `, ${r.size} bytes` : ''}): ${r.host_path}`
          );
          if (!basePayload.text.includes('[已挂载只读附件路径]')) {
            basePayload.text = `${basePayload.text}\n\n[已挂载只读附件路径]\n${lines.join('\n')}`;
          }
        }
      }
      const originModel = (typeof basePayload.model === 'string' && basePayload.model.trim())
        || (typeof data.model === 'string' && data.model.trim())
        || (typeof prior?.origin_exec_input?.model === 'string' && prior.origin_exec_input.model.trim())
        || null;
      const originEffort = (typeof basePayload.effort === 'string' && basePayload.effort.trim())
        || (typeof data.effort === 'string' && data.effort.trim())
        || (typeof prior?.origin_exec_input?.effort === 'string' && prior.origin_exec_input.effort.trim())
        || null;
      const originTier = (typeof data.tier === 'string' && data.tier.trim())
        || (typeof prior?.origin_exec_input?.tier === 'string' && prior.origin_exec_input.tier.trim())
        || null;
      if (!basePayload.model && originModel) basePayload.model = originModel;
      if (!basePayload.effort && originEffort) basePayload.effort = originEffort;
      const resolvedCmd = typeof meta.command === 'string' && meta.command.trim() ? (detectHostCommand(meta.command) || meta.command.trim()) : null;
      const acpDefaults = isAcp ? {
        engineId,
        engineName: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : engineId,
        ...(resolvedCmd ? { executable: resolvedCmd, command: meta.command } : {}),
        acpArgs: Array.isArray(meta.args) ? meta.args.map(String) : ['acp'],
      } : {};
      const initialInput = JSON.stringify({
        summonStart: {
          ...acpDefaults,
          ...basePayload,
          ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
          callId: call.id, cwd, engineDir,
        },
      }) + '\n';
      rejectInlineSecrets([...scriptArgs, initialInput]);
      const defaultBridge = !isAcp && scriptPath === resolve(engineDir, 'bridge.mjs');
      return {
        file: process.execPath,
        args: [scriptPath, ...scriptArgs],
        cwd, env, secrets,
        protocol: 'summon-jsonl',
        keepInput: true,
        canSteer: !defaultBridge || !['claude-code', 'grok-build'].includes(engineId),
        waitForCodexTurn: defaultBridge && engineId === 'codex',
        initialInput,
        programLabel: `engine/${engineId}`,
        resumable: true,
        originExecInput: {
          engine: engineId,
          args: scriptArgs,
          env: data.env,
          ...(originTier ? { tier: originTier } : {}),
          ...(originModel ? { model: originModel } : {}),
          ...(originEffort ? { effort: originEffort } : {}),
        },
      };
    }

    const actorBotId = session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null;
    const originRoomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
    const { env, secrets } = buildSafeEnv(data.env, null, this.dataRoot, actorBotId, this.releaseRoot, this.getNativeSearchConfig?.() || null, originRoomId);
    const placeholderMap = new Map();
    const resolveVault = value => this.resolveVaultText(value, secrets, placeholderMap);
    const rejectInlineSecrets = values => {
      if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
        reject('inline_credential_forbidden', 'Pass secret env var names via env or {{vault:<id>.<key>}} placeholders instead of inline values');
      }
    };

    if (hasScript) {
      const ownerBotId = data.bot || (session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null);
      if (!ownerBotId) reject('invalid_exec_input', 'Specify bot id when running a Bot script as host user');
      let rel;
      try {
        rel = validateBotRelPath(data.script);
      } catch {
        reject('invalid_script', 'input.script only accepts a relative Bot file path like "scripts/<file>.mjs". To run inline PowerShell/shell commands, pass input: "<command>" or input: { shell: "<command>" } instead.');
      }
      if (!rel.startsWith('scripts/')) {
        reject('invalid_script', 'input.script must live under "scripts/" (e.g. "scripts/<file>.mjs"). For inline commands, use input: "<command>" or input: { shell: "<command>" }.', 403);
      }
      const botDir = botRootDir(this.dataRoot, ownerBotId);
      const scriptPath = resolve(botDir, rel);
      if (!scriptPath.startsWith(join(botDir, 'scripts') + sep) || !existsSync(scriptPath)) {
        reject('script_not_found', `Bot script not found: ${rel}`, 404);
      }
      const rawScriptArgs = Array.isArray(data.args) ? data.args.map(String) : [];
      const useJsonl = data.protocol === 'summon-jsonl' || data.payload !== undefined;
      const resumeSessionId = prior?.native_session_id ?? data.payload?.sessionId ?? null;
      const rawInitialInput = useJsonl
        ? JSON.stringify({
            summonStart: {
              ...(plain(data.payload) ? data.payload : typeof data.payload === 'string' ? { text: data.payload } : {}),
              ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
              callId: call.id, cwd, botDir,
            },
          }) + '\n'
        : data.stdin;
      rejectInlineSecrets([...rawScriptArgs, rawInitialInput]);
      const scriptArgs = rawScriptArgs.map(resolveVault);
      const initialInput = typeof rawInitialInput === 'string' ? resolveVault(rawInitialInput) : rawInitialInput;
      return {
        file: process.execPath,
        args: [scriptPath, ...scriptArgs],
        cwd, env, secrets, placeholderMap,
        protocol: useJsonl ? 'summon-jsonl' : 'stdin',
        keepInput: data.keep_input ?? useJsonl,
        initialInput,
        programLabel: `${ownerBotId}/${rel}`,
        resumable: data.resume ?? useJsonl,
        timeoutMs: (!useJsonl && data.keep_input !== true) ? resolveExecTimeoutMs(data) : 0,
        originExecInput: { script: rel, bot: ownerBotId, args: rawScriptArgs, protocol: useJsonl ? 'summon-jsonl' : 'stdin', env: data.env },
      };
    }

    if (hasNode) {
      const rawNodeSource = data.node;
      if (!validText(rawNodeSource, 131_072)) reject('invalid_exec_input', 'node must be a non-empty JavaScript source string');
      const rawNodeArgs = Array.isArray(data.args) ? data.args.map(String) : [];
      rejectInlineSecrets([rawNodeSource, ...rawNodeArgs, data.stdin]);
      const nodeSource = resolveVault(rawNodeSource);
      const nodeArgs = rawNodeArgs.map(resolveVault);
      const resolvedStdin = typeof data.stdin === 'string' ? resolveVault(data.stdin) : data.stdin;
      const looksEsm = /(?:^|\n)\s*(?:import|export)\b|\bimport\s*\(|\bawait\s+/m.test(nodeSource) && !/\brequire\s*\(/.test(nodeSource);
      const args = looksEsm ? ['--input-type=module', '-e', nodeSource, ...nodeArgs] : ['-e', nodeSource, ...nodeArgs];
      return {
        file: process.execPath,
        args,
        cwd, env, secrets, placeholderMap,
        protocol: 'stdin',
        keepInput: data.keep_input === true,
        initialInput: resolvedStdin,
        programLabel: `node: ${rawNodeSource.replace(/\s+/g, ' ').trim().slice(0, 52)}`,
        resumable: false,
        timeoutMs: data.keep_input === true ? 0 : resolveExecTimeoutMs(data),
      };
    }

    const rawShellText = sanitizeWindowsPowerShell(data.shell);
    if (!validText(rawShellText, 65_536)) reject('invalid_exec_input', 'shell must be a non-empty command string');
    rejectInlineSecrets([rawShellText, data.stdin]);
    const shellText = resolveVault(rawShellText);
    const resolvedStdin = typeof data.stdin === 'string' ? resolveVault(data.stdin) : data.stdin;
    return {
      file: windows
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : '/bin/sh',
      args: windows
        ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(shellText, 'utf16le').toString('base64')]
        : ['-c', shellText],
      cwd, env, secrets, placeholderMap,
      protocol: 'stdin',
      keepInput: data.keep_input === true,
      initialInput: resolvedStdin,
      programLabel: rawShellText.replace(/\s+/g, ' ').trim().slice(0, 60),
      shellCommand: rawShellText,
      resumable: false,
      timeoutMs: data.keep_input === true ? 0 : resolveExecTimeoutMs(data),
    };
  }

  async open({ session, call, input, beforeSubmit, signal }) {
    signal?.throwIfAborted();
    if (this.closing) reject('exec_closing', 'Gateway is shutting down', 503);
    if (this.running.has(session.id) || this.parked.has(session.id)) reject('execution_busy', 'This Session already has a running or queued process', 409);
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

    // Platform-wide 429 cooldown check: queue cleanly without burning another 429
    if (engineId) {
      const cd = this.engineCooldown(engineId);
      if (cd) {
        const entry = {
          session, call, input, launch, prior,
          engineId,
          inputRevision, startedAt,
          nativeSessionId: prior?.native_session_id ?? null,
          dispatchedToEngine: false,
          cooldownCycles: 0,
          cancelled: false,
          steerOverride: null,
        };
        return this.parkEntry(entry, 'cooling_down', { cooldownUntil: cd.until, waitingReason: cd.reason });
      }
    }

    return this.spawnRun(session, call, input, launch, {
      prior, opId, inputRevision, startedAt, cooldownCycles: 0, engineId,
    });
  }

  spawnRun(session, call, input, launch, { prior, opId, inputRevision, startedAt, cooldownCycles = 0, engineId }) {
    const dir = this.logDir(opId);
    const op = this.store.save(operationRecords, {
      id: opId,
      session_id: session.id,
      protocol: launch.protocol,
      cwd: launch.cwd,
      program_label: launch.programLabel,
      resumable: launch.resumable === true,
      origin_exec_input: launch.originExecInput ?? prior?.origin_exec_input ?? null,
      native_session_id: prior?.native_session_id ?? null,
      status: 'running',
      cooldown_until: null,
      waiting_reason: null,
      cooldown_cycles: cooldownCycles,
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
      opId, sessionId: session.id, child, childJob: null,
      secrets: launch.secrets, placeholderMap: launch.placeholderMap || new Map(), protocol: launch.protocol, dir,
      stopping: false, settled: false, timedOut: false, timeoutMs: launch.timeoutMs || 0,
      nativeOutcome: null, finalResult: null,
      firstCodexTurn: launch.waitForCodexTurn ? Promise.withResolvers() : null,
      stdoutTail: '', stderrTail: '', pending: [], drainTimer: null, timeoutTimer: null,
      exitGraceTimer: null, timeoutForceTimer: null, forceFinalize: null,
      hasReadableProgress: false,
      recentProgress: [],
      startedMs: Date.now(),
      lastSignalAtMs: Date.now(),
      lastActivityLabel: launch.programLabel || session.work_summary || '',
      engineId, cooldownCycles,
      launch, call, input, prior, inputRevision, startedAt,
    };
    const destroyPipes = () => {
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      try { child.stdin?.destroy(); } catch {}
    };
    if (live.timeoutMs > 0) {
      live.timeoutTimer = setTimeout(() => {
        if (live.settled || live.stopping) return;
        live.timedOut = true;
        live.childJob?.kill();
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
    this.running.set(session.id, live);
    this.store.save(executionRecords, {
      id: session.id,
      status: 'running',
      can_steer: launch.canSteer !== false && child.stdin.writable,
      cooldown_until: null,
      waiting_reason: null,
      updated_at: new Date().toISOString(),
    });
    this.onSessionStateChange?.(session.id, 'running', { engine_id: engineId });
    this.onObserverSignal?.(session.id, { type: 'started', opId, engine: engineId || session.engine, program: launch.programLabel, cwd: launch.cwd });

    const writeLog = (file, text) => { try { appendFileSync(join(dir, file), text); } catch {} };
    const pushStep = text => {
      const cleaned = this.clean(String(text || ''), live.secrets).replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!cleaned) return;
      live.lastSignalAtMs = Date.now();
      live.lastActivityLabel = cleaned;
      if (live.recentProgress.at(-1) === cleaned) return;
      live.recentProgress.push(cleaned);
      if (live.recentProgress.length > 6) live.recentProgress.splice(0, live.recentProgress.length - 6);
      this.store.save(executionRecords, { id: session.id, recent_progress: live.recentProgress, updated_at: new Date().toISOString() });
    };
    if (launch.protocol === 'stdin' && launch.programLabel) {
      pushStep(`执行: ${launch.programLabel}`);
    }
    const emitProgress = text => {
      const cleaned = this.clean(String(text || ''), live.secrets).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!cleaned) return;
      live.lastSignalAtMs = Date.now();
      live.lastActivityLabel = cleaned;
      this.store.save(executionRecords, { id: session.id, live_progress: cleaned, updated_at: new Date().toISOString() });
      this.onProgressChange?.(session.id);
    };
    const summarizeToolProgress = ev => {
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
    };
    const handleEvent = rawLine => {
      if (live.protocol !== 'summon-jsonl' || !rawLine.trimStart().startsWith('{')) return;
      let ev;
      try { ev = JSON.parse(rawLine)?.summonEvent; } catch { return; }
      if (!plain(ev) || typeof ev.type !== 'string') return;
      writeLog('events.jsonl', JSON.stringify(this.clean({ at: new Date().toISOString(), ...ev }, live.secrets)) + '\n');

      if (ev.type === 'session' && typeof ev.sessionId === 'string' && ev.sessionId) {
        const cleanSid = this.clean(ev.sessionId, live.secrets).slice(0, 512);
        this.store.save(operationRecords, { id: opId, native_session_id: cleanSid });
        this.syncSessionNative(session.id, { session_id: cleanSid });
      } else if (ev.type === 'turn' && ev.turnId) {
        live.firstCodexTurn?.resolve(true);
      } else if (ev.type === 'progress' && typeof ev.text === 'string' && ev.text.trim()) {
        live.hasReadableProgress = true;
        emitProgress(ev.text);
        pushStep(`进展: ${ev.text}`);
        this.onObserverSignal?.(session.id, { type: 'progress', opId, text: this.clean(ev.text, live.secrets).slice(0, 600), phase: ev.phase || null });
      } else if (ev.type === 'tool') {
        const summary = summarizeToolProgress(ev);
        if (summary) emitProgress(summary);
        if (ev.phase !== 'completed' && ev.command) {
          pushStep(`动作[${ev.tool || 'cmd'}]: ${ev.command}`);
        } else if (ev.phase === 'completed' && ev.status === 'failed' && ev.text) {
          pushStep(`报错[${ev.tool || 'cmd'}]: ${ev.text}`);
        }
        this.onObserverSignal?.(session.id, {
          type: 'tool',
          opId,
          tool: ev.tool || 'cmd',
          phase: ev.phase || 'call',
          status: ev.status || 'running',
          command: this.clean(String(ev.command || ''), live.secrets).slice(0, 300),
          text: typeof ev.text === 'string' ? this.clean(ev.text, live.secrets).slice(0, 600) : '',
        });
        this.onWorkEvent?.(session.id, opId, ['item', ev.itemId || randomUUID(), ev.phase || 'call', ev.status || 'running'], {
          program: launch.programLabel, cwd: launch.cwd, phase: ev.phase, status: ev.status, tool: ev.tool, command: ev.command,
          text: typeof ev.text === 'string' ? ev.text.slice(0, 8000) : undefined,
        });
      } else if (ev.type === 'request' && !live.stopping && typeof ev.id === 'string' && ev.id) {
        const choices = Array.isArray(ev.choices) ? ev.choices.filter(c => c?.id && c?.label).map(c => ({ id: String(c.id), label: this.clean(String(c.label), live.secrets) })) : [];
        const req = {
          id: ev.id,
          kind: ['question', 'approval', 'login'].includes(ev.kind) ? ev.kind : 'question',
          text: this.clean(String(ev.text || ''), live.secrets).slice(0, 16_000),
          choices,
          plain_text: !choices.length && ev.plain_text !== false,
        };
        if (!live.pending.some(p => p.id === req.id)) {
          live.pending.push(req);
          const updated = this.store.save(operationRecords, { id: opId, status: 'needs_input', pending: live.pending });
          void this.publishReceipt(updated, `request:${req.id}`);
        }
      } else if ((ev.type === 'resolved' || ev.type === 'withdrawn') && ev.id) {
        live.pending = live.pending.filter(p => p.id !== ev.id);
        this.store.save(operationRecords, { id: opId, status: live.stopping ? 'stopping' : live.pending.length ? 'needs_input' : 'running', pending: live.pending });
      } else if (ev.type === 'result' && typeof ev.text === 'string' && ev.text.trim()) {
        live.finalResult = { text: this.clean(ev.text, live.secrets).slice(0, 32_000), confirmed: ev.confirmed === true };
      } else if (ev.type === 'outcome' && settled(ev.status)) {
        live.nativeOutcome = { status: ev.status, error: ev.error ? this.clean(String(ev.error), live.secrets).slice(0, 4000) : null };
        live.drainTimer = setTimeout(() => {
          if (!live.settled) { live.childJob?.kill(); void terminateTree(child).catch(() => {}); }
        }, 1500);
        live.drainTimer.unref?.();
      }
    };

    let stdoutBuf = '';
    const onStdout = chunk => {
      live.lastSignalAtMs = Date.now();
      const cleaned = this.clean(chunk, live.secrets, live.placeholderMap);
      writeLog('stdout.log', cleaned);
      live.stdoutTail = (live.stdoutTail + cleaned).slice(-32_000);
      if (live.protocol === 'summon-jsonl') {
        stdoutBuf += chunk;
        for (let nl = stdoutBuf.indexOf('\n'); nl >= 0; nl = stdoutBuf.indexOf('\n')) {
          handleEvent(stdoutBuf.slice(0, nl));
          stdoutBuf = stdoutBuf.slice(nl + 1);
        }
      }
    };
    const onStderr = chunk => {
      live.lastSignalAtMs = Date.now();
      const cleaned = this.clean(chunk, live.secrets, live.placeholderMap);
      writeLog('stderr.log', cleaned);
      live.stderrTail = (live.stderrTail + cleaned).slice(-16_000);
    };

    if (live.protocol === 'summon-jsonl') {
      child.stdout.setEncoding('utf8'); child.stdout.on('data', onStdout);
      child.stderr.setEncoding('utf8'); child.stderr.on('data', onStderr);
    } else {
      pipeNativeText(child.stdout, onStdout);
      pipeNativeText(child.stderr, onStderr);
    }

    child.stdin.on('error', () => {});
    child.once('spawn', () => {
      live.childJob = attachWindowsJob(child.pid);
      this.store.save(operationRecords, { id: opId, child_pid: child.pid });
      this.syncSessionNative(session.id, { pid: child.pid });
      if (launch.initialInput) child.stdin.write(launch.initialInput);
      if (!launch.keepInput) child.stdin.end();
    });

    const finalize = (exitCode, exitSignal, spawnError) => {
      if (live.settled) return;
      live.settled = true;
      live.firstCodexTurn?.resolve(false);
      clearTimeout(live.drainTimer);
      clearTimeout(live.timeoutTimer);
      clearTimeout(live.exitGraceTimer);
      clearTimeout(live.timeoutForceTimer);
      if (stdoutBuf.trim()) handleEvent(stdoutBuf);
      if (live.stopping || live.interruptedByRestart || live.timedOut) live.childJob?.kill();
      else live.childJob?.release();
      if (this.running.get(session.id) === live) this.running.delete(session.id);

      const restarted = Boolean(live.interruptedByRestart);
      const timedOut = Boolean(live.timedOut);
      const status = (restarted || timedOut)
        ? 'failed'
        : (live.nativeOutcome?.status
          || (spawnError ? 'failed' : live.stopping ? 'stopped' : exitCode === 0 ? 'completed' : 'failed'));
      const currentOp = this.store.get(operationRecords, opId);
      const nativeSid = currentOp?.native_session_id || null;
      const canContinueAfterRestart = restarted && Boolean(launch.resumable && launch.originExecInput && nativeSid);
      const restartError = canContinueAfterRestart
        ? '后台服务更新或重启中断了本次执行；已保留会话上下文，可直接用 send_input(kind:"next") 接着完成。'
        : '后台服务更新或重启中断了本次执行；如需结果可重新发起。';
      const cleanedStderr = cleanPowerShellCliXml(live.stderrTail).trim();
      const timeoutTail = (cleanedStderr || live.stdoutTail.trim()).slice(-600);
      const timeoutError = `命令执行超过 ${Math.round((live.timeoutMs || DEFAULT_EXEC_TIMEOUT_MS) / 1000)} 秒未结束已自动终止（可在 input.timeout_sec 调整上限，或排查交互等待/网络阻塞）。${timeoutTail ? `\n末尾输出：${timeoutTail}` : ''}`;
      const error = restarted
        ? restartError
        : timedOut
          ? timeoutError
          : (live.nativeOutcome?.error
            || (spawnError ? this.clean(spawnError.message, live.secrets) : null)
            || (status === 'failed' ? (cleanedStderr || `Exited with ${exitSignal || `code ${exitCode}`}`) : null));

      // Global 429 cooldown interception: park & auto-resume instead of failing noisily
      if (!restarted && !live.stopping && !this.closing && status === 'failed' && live.engineId && live.cooldownCycles < MAX_COOLDOWN_CYCLES) {
        const quotaHit = detectQuotaCooldown(`${error || ''}\n${cleanedStderr || ''}\n${live.finalResult?.text || ''}`);
        if (quotaHit) {
          const cd = this.enterEngineCooldown(live.engineId, quotaHit);
          const entry = {
            session: this.store.get(executionRecords, session.id) || session,
            call: live.call,
            input: live.input,
            launch: live.launch,
            prior: live.prior,
            engineId: live.engineId,
            inputRevision: live.inputRevision,
            startedAt: live.startedAt,
            nativeSessionId: nativeSid,
            dispatchedToEngine: true,
            cooldownCycles: live.cooldownCycles + 1,
            cancelled: false,
            steerOverride: null,
          };
          this.parkEntry(entry, 'cooling_down', { cooldownUntil: cd.untilIso, waitingReason: quotaHit.reason });
          return;
        }
      }

      let result = live.finalResult;
      if (!result && live.protocol === 'stdin') {
        const text = live.stdoutTail.trim(), stderr = cleanedStderr;
        if (text || stderr) result = { ...(text ? { text } : {}), ...(stderr ? { stderr } : {}) };
      }

      const saved = this.store.save(operationRecords, {
        id: opId, status, pending: [],
        cooldown_until: null,
        waiting_reason: null,
        exit_code: Number.isInteger(exitCode) ? exitCode : null,
        exit_signal: exitSignal || null,
        ...(restarted ? { interrupted_by_restart: true } : {}),
        ...(timedOut ? { timed_out: true } : {}),
        ...(live.recentProgress.length ? { recent_progress: live.recentProgress } : {}),
        error, result,
        finished_at: new Date().toISOString(),
      });
      if (!live.suppressReceipt) {
        void this.publishReceipt(saved, restarted ? 'terminal:interrupted_by_restart' : timedOut ? 'terminal:timeout' : `terminal:${status}`);
      }
      const finishedEngineId = launch.originExecInput?.engine;
      if (finishedEngineId && !restarted && (status === 'completed' || status === 'failed')) {
        this.onEngineHealth?.(finishedEngineId, { ok: status === 'completed', error });
      }
      if (!finishedEngineId && status === 'completed' && exitCode === 0 && launch.shellCommand) {
        try { this.onShellSuccess?.(launch.shellCommand); } catch {}
      }
      this.onSessionStateChange?.(session.id, status, {
        engine_id: finishedEngineId || session.engine,
        duration_ms: Date.now() - live.startedMs,
        error,
      });
      this.onObserverSignal?.(session.id, {
        type: 'finished',
        opId,
        status,
        duration_ms: Date.now() - live.startedMs,
        error: error ? String(error).slice(0, 600) : null,
        resultPreview: result?.text ? String(result.text).slice(0, 800) : null,
      });
      if (session.group_work) {
        this.onWorkEvent?.(session.id, opId, ['status', status], {
          program: launch.programLabel, cwd: launch.cwd, phase: 'execution', status, text: error?.slice(0, 8000), exit_code: exitCode,
        });
      }
    };

    live.forceFinalize = (code = null, sig = null, err = null) => finalize(code, sig, err);
    child.once('error', err => finalize(null, null, err));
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

    return this.factsFor(this.store.get(operationRecords, opId) || op);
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
    const live = this.running.get(op.session_id);
    const parked = this.parked.get(op.session_id);
    const isLive = Boolean(live && live.opId === op.id && !live.settled);
    const isParked = Boolean(parked && !parked.cancelled && parked.call.id === op.id);
    return this.clean({
      status: op.status,
      ...(op.interrupted_by_restart ? { code: 'interrupted_by_restart' } : {}),
      ...(op.timed_out ? { code: 'exec_timeout' } : {}),
      ...(op.cooldown_until ? { cooldown_until: op.cooldown_until } : {}),
      ...(op.waiting_reason ? { waiting_reason: op.waiting_reason } : {}),
      input_revision: op.input_revision,
      safe_to_disconnect: !isLive,
      can_steer: (isLive && live.launch.canSteer !== false && Boolean(live.child?.stdin?.writable)) || isParked,
      can_continue: !isLive && !isParked && op.resumable && Boolean(op.origin_exec_input && op.native_session_id) && ['completed', 'failed', 'stopped'].includes(op.status),
      native: { protocol: op.protocol, pid: isLive ? (op.child_pid || null) : null, session_id: op.native_session_id || null },
      ...(Number.isInteger(op.exit_code) ? { exit_code: op.exit_code } : {}),
      ...(op.exit_signal ? { exit_signal: op.exit_signal } : {}),
      ...(op.result ? { output: op.result } : {}),
      ...(op.error ? { error: op.error } : {}),
      ...((live?.recentProgress?.length || op.recent_progress?.length) ? { recent_progress: live?.recentProgress?.length ? live.recentProgress : op.recent_progress } : {}),
      ...(op.pending?.length ? { pending_input: op.pending } : {}),
    });
  }

  async inspect(session, { cursor, limit, stream, modelPage = false } = {}) {
    const ops = this.operations(session.id);
    const latest = ops.at(-1);
    if (!latest) return {};
    const explicitStream = typeof stream === 'string' && stream.length > 0;
    const resolvedStream = explicitStream ? stream : (latest.protocol === 'summon-jsonl' && modelPage ? 'events' : 'stdout');
    const latestDone = settled(latest.status);
    if (modelPage && !cursor) {
      const facts = this.factsFor(latest);
      if (!explicitStream && limit === undefined && (facts.output || facts.error || latestDone)) {
        return {
          ...facts,
          in_progress: !latestDone,
          output_call_id: latest.id,
          next_cursor: keyOf(latest.id, 0, resolvedStream),
        };
      }
      const file = join(this.dataRoot, 'capabilities', 'exec-logs', latest.id, resolvedStream === 'events' ? 'events.jsonl' : `${resolvedStream}.log`);
      const tailMaxLines = Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : null;
      const tailBytes = tailMaxLines ? 16_384 : 12_288;
      const out = await readLogTail(file, tailBytes, tailMaxLines);
      const isRunning = !latestDone;
      return {
        ...facts,
        in_progress: isRunning,
        output_truncated: out.has_earlier,
        ...(isRunning
          ? { read_warning: '该后台会话仍在运行中，当前返回最新尾部进展片段；严禁据此抢跑定论或断言某项“不存在”，请等会话完结拿完整回执或用 send_input 纠偏。' }
          : out.has_earlier
            ? { read_warning: '当前返回日志末尾最新片段（更早内容可通过 prev_cursor 向前翻阅）。' }
            : {}),
        output_page: this.clean(out),
        output_call_id: latest.id,
        tail_start_offset: out.start_offset,
        total_bytes: out.total_bytes,
        prev_cursor: out.has_earlier ? keyOf(latest.id, Math.max(0, out.start_offset - 12_288), resolvedStream) : null,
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
    const defaultLimit = modelPage ? 12_288 : 65_536;
    const effectiveLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : defaultLimit;
    const file = join(this.dataRoot, 'capabilities', 'exec-logs', selected.id, targetStream === 'events' ? 'events.jsonl' : `${targetStream}.log`);
    const out = await readLogPage(file, offset, Math.max(1024, Math.min(effectiveLimit, modelPage ? 32_768 : 262_144)));
    const isRunning = !settled(selected.status);
    const truncated = Boolean(out?.more);
    return {
      ...this.factsFor(latest),
      in_progress: isRunning,
      output_truncated: truncated,
      ...(isRunning
        ? { read_warning: '该后台会话仍在运行中，当前仅返回阶段性不完整/截断日志片段；严禁据此抢跑定论或断言某服务、容器或配置“不存在”，请等会话完结后再下结论。' }
        : truncated
          ? { read_warning: '当前仅返回单页截断输出（尚有后续内容），请带 next_cursor 翻页读完，勿凭单页片段断言某项不存在。' }
          : {}),
      output_page: this.clean(out),
      output_call_id: selected.id,
      next_cursor: truncated ? keyOf(selected.id, out.next_offset, targetStream) : null,
    };
  }

  async input({ session, call, kind, input, request_id, interrupt = false, materialized_resources = [], beforeSubmit, signal }) {
    signal?.throwIfAborted();
    if (this.closing) reject('exec_closing', 'Gateway is shutting down', 503);
    const latest = this.operations(session.id).at(-1);
    if (!latest) reject('execution_not_found', 'No process exists for this Session', 404);

    if (kind === 'next') {
      if (this.running.has(session.id) || this.parked.has(session.id)) reject('execution_busy', 'Wait for the current turn to finish or steer it instead', 409);
      if (!latest.resumable || !latest.origin_exec_input || !latest.native_session_id) {
        reject('unsupported', 'This Session cannot be resumed with kind:"next"', 409);
      }
      const nextPayload = plain(input) ? { ...input } : { text: String(input || '') };
      delete nextPayload.materialized_resources;
      delete nextPayload.session_resources_dir;
      delete nextPayload.tier;
      const explicitNextModel = typeof nextPayload.model === 'string' && nextPayload.model.trim() ? nextPayload.model.trim() : '';
      const explicitNextEffort = typeof nextPayload.effort === 'string' && nextPayload.effort.trim() ? nextPayload.effort.trim().toLowerCase() : '';
      if (!explicitNextModel && latest.origin_exec_input.model) nextPayload.model = latest.origin_exec_input.model;
      if (!explicitNextEffort && latest.origin_exec_input.effort) nextPayload.effort = latest.origin_exec_input.effort;
      else if (explicitNextEffort) nextPayload.effort = explicitNextEffort;
      if (explicitNextModel || explicitNextEffort) {
        this.store.save(executionRecords, {
          id: session.id,
          ...(explicitNextModel ? { effective_model: explicitNextModel } : {}),
          ...(explicitNextEffort ? { effective_effort: explicitNextEffort } : {}),
        });
      }
      if (Array.isArray(materialized_resources) && materialized_resources.length) {
        nextPayload.materialized_resources = [...materialized_resources];
      }
      nextPayload.session_resources_dir = join(this.dataRoot, 'capabilities', 'session-resources', session.id);
      return this.startRun(session, call, { ...latest.origin_exec_input, payload: nextPayload }, beforeSubmit, latest);
    }

    const text = typeof input === 'string' ? input : (plain(input) && typeof input.text === 'string' ? input.text : String(input ?? ''));
    if (!validText(text, 32_768)) reject('invalid_input', 'Input must contain 1–32768 characters without NUL');

    const parked = this.parked.get(session.id);
    if (parked && !parked.cancelled && kind === 'steer') {
      const submitting = beforeSubmit();
      if (submitting) await submitting;
      if (this.parked.get(session.id) !== parked || parked.cancelled) rejectUnsubmitted('input_closed', 'The queued execution is no longer accepting input');
      parked.steerOverride = parked.steerOverride ? `${parked.steerOverride}\n${text}` : text;
      if (Array.isArray(materialized_resources) && materialized_resources.length) {
        parked.steerResources = [...(parked.steerResources || []), ...materialized_resources];
      }
      const facts = this.factsFor(this.store.get(operationRecords, parked.call.id) || latest);
      return { ...facts, status: 'completed', session_status: facts.status, input_status: 'queued_for_resume' };
    }

    const live = this.running.get(session.id);
    if (!live || live.settled || !live.child?.stdin?.writable) {
      reject('input_closed', 'The running process is no longer accepting live input', 409);
    }

    if (kind === 'steer' && live.launch.canSteer === false) {
      reject('unsupported', 'This engine accepts new input only between turns', 409);
    }

    if (kind === 'steer' && live.firstCodexTurn) {
      const ready = await waitForFirstCodexTurn(live.firstCodexTurn.promise, signal);
      signal?.throwIfAborted();
      if (!ready || live.settled || live.stopping || this.closing) reject('input_closed', 'The Codex turn is no longer accepting input', 409);
    }

    let targetRequest = null;
    if (kind === 'reply') {
      targetRequest = request_id ? live.pending.find(p => p.id === request_id) : (live.pending.length === 1 ? live.pending[0] : null);
      if (!targetRequest) reject('request_not_found', 'No matching pending request to reply to', 409);
    }

    await beforeSubmit();
    if (live.settled || live.stopping || this.closing) rejectUnsubmitted('input_closed', 'The process stopped before the input was written');
    let resolvedText = this.resolveVaultText(text, live.secrets, live.placeholderMap);
    if (Array.isArray(materialized_resources) && materialized_resources.length) {
      const lines = materialized_resources.map(r =>
        `- ${r.name} (${r.mimeType || 'binary'}${r.media_kind ? `, ${r.media_kind}` : ''}${r.size != null ? `, ${r.size} bytes` : ''}): ${r.host_path}`
      );
      resolvedText = `${resolvedText}\n\n[新增已挂载只读附件路径]\n${lines.join('\n')}`;
    }
    const wire = live.protocol === 'summon-jsonl'
      ? JSON.stringify({
          summonInput: {
            type: kind === 'reply' ? 'answer' : 'message',
            id: call.id,
            requestId: targetRequest?.id || null,
            text: resolvedText,
            ...(Array.isArray(materialized_resources) && materialized_resources.length ? { materialized_resources } : {}),
            ...(kind === 'steer' && interrupt === true ? { interrupt: true } : {}),
          },
        }) + '\n'
      : resolvedText + (resolvedText.endsWith('\n') ? '' : '\n');

    await new Promise((resolveWrite, rejectWrite) => {
      live.child.stdin.write(wire, err => (err ? rejectWrite(err) : resolveWrite()));
    });

    if (targetRequest) {
      live.pending = live.pending.filter(p => p.id !== targetRequest.id);
      this.store.save(operationRecords, { id: live.opId, status: live.pending.length ? 'needs_input' : 'running', pending: live.pending });
    }
    const facts = this.factsFor(this.store.get(operationRecords, live.opId) || latest);
    return { ...facts, status: 'completed', session_status: facts.status, input_status: interrupt === true ? 'hard_redirected' : 'delivered' };
  }

  async stop({ session, suppressReceipt = false }) {
    this.starting.delete(session.id);
    const parked = this.parked.get(session.id);
    if (parked) {
      parked.cancelled = true;
      this.parked.delete(session.id);
      if (parked.engineId) {
        const cd = this.engineCooldowns.get(parked.engineId);
        if (cd) cd.waiters = cd.waiters.filter(w => w !== parked);
      }
      const saved = this.store.save(operationRecords, {
        id: parked.call.id,
        status: 'stopped',
        cooldown_until: null,
        waiting_reason: null,
        pending: [],
        finished_at: new Date().toISOString(),
      });
      if (!suppressReceipt) void this.publishReceipt(saved, 'terminal:stopped');
      this.onSessionStateChange?.(session.id, 'stopped', { engine_id: parked.engineId });
      return { status: 'stopped' };
    }
    const live = this.running.get(session.id);
    if (!live || live.settled) return { status: 'stopped' };
    live.stopping = true;
    if (suppressReceipt) live.suppressReceipt = true;
    live.firstCodexTurn?.resolve(false);
    if (live.protocol === 'summon-jsonl' && live.child.stdin.writable) {
      try { live.child.stdin.write(JSON.stringify({ summonInput: { type: 'stop' } }) + '\n'); } catch {}
    }
    const deadline = Date.now() + 1200;
    while (!live.settled && Date.now() < deadline) await new Promise(r => setTimeout(r, 80));
    if (!live.settled) {
      live.childJob?.kill();
      await terminateTree(live.child).catch(() => {});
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
    const activeStatuses = new Set(['opening', 'running', 'submitted', 'needs_input', 'awaiting_input', 'cooling_down']);
    const nowIso = new Date().toISOString();
    const recoveredSessions = new Set();
    const activeList = [...activeStatuses];
    const activeSessionRows = this.store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
      AND json_extract(data,'$.status') IN (${activeList.map(() => '?').join(',')}) ORDER BY created_at,rowid`).all(...activeList);
    for (const row of activeSessionRows) {
      const session = JSON.parse(row.data);
      if (session.engine === 'pi' || !activeStatuses.has(session.status) || this.running.has(session.id) || this.parked.has(session.id)) continue;
      recoveredSessions.add(session.id);
      const op = this.operations(session.id).at(-1) || (session.latest_call_id ? this.store.get(operationRecords, session.latest_call_id) : null);
      if (op?.status === 'stopped' || session.control?.stop_status === 'stopped') {
        this.store.save(executionRecords, {
          id: session.id,
          status: 'stopped',
          live_progress: null,
          pending_input: [],
          cooldown_until: null,
          waiting_reason: null,
          can_steer: false,
          safe_to_disconnect: true,
          updated_at: nowIso,
        });
        continue;
      }
      const sessionIdNative = op?.native_session_id || session.native?.session_id || null;
      const canContinue = Boolean(op?.resumable && op?.origin_exec_input && sessionIdNative);
      const reason = op?.interrupted_by_restart
        ? '后台服务更新或重启中断了本次执行'
        : '后台执行进程在服务重启或异常退出时已终止';
      const errorText = canContinue
        ? `${reason}；已保留会话上下文，可直接用 send_input(kind:"next") 接着完成。`
        : `${reason}；如需结果可重新发起。`;
      if (op && !settled(op.status)) {
        this.store.save(operationRecords, {
          id: op.id,
          status: 'failed',
          pending: [],
          error: errorText,
          finished_at: nowIso,
        });
      }
      const callId = op?.id || session.latest_call_id;
      const facts = {
        status: 'failed',
        code: 'interrupted_by_restart',
        safe_to_disconnect: true,
        can_steer: false,
        can_continue: canContinue,
        input_revision: op?.input_revision ?? session.input_revision ?? 1,
        native: {
          protocol: op?.protocol || session.native?.protocol || 'stdin',
          pid: null,
          session_id: sessionIdNative,
        },
        error: errorText,
        position: keyOf('exec', callId || session.id, 'recovered:interrupted_by_restart'),
      };
      let delivered = false;
      if (callId && this.onEvent) {
        try {
          this.onEvent(session.id, callId, facts);
          delivered = true;
        } catch {}
      }
      const latestSession = this.store.get(executionRecords, session.id);
      if (!delivered || (latestSession && activeStatuses.has(latestSession.status))) {
        this.store.save(executionRecords, {
          id: session.id,
          status: 'failed',
          pending_input: [],
          live_progress: null,
          can_steer: false,
          can_continue: canContinue,
          safe_to_disconnect: true,
          native: facts.native,
          last_error: { code: 'interrupted_by_restart', message: errorText },
          updated_at: nowIso,
        });
      }
      if (session.group_work && callId) {
        try {
          this.onWorkEvent?.(session.id, callId, ['status', 'failed'], {
            program: op?.program_label || session.engine || 'exec',
            cwd: op?.cwd || session.workspace?.path || this.workspace,
            phase: 'execution',
            status: 'failed',
            text: errorText,
          });
        } catch {}
      }
    }
    for (const row of this.activeOps.all()) {
      const op = JSON.parse(row.data);
      if (settled(op.status) || this.running.has(op.session_id) || recoveredSessions.has(op.session_id)) continue;
      this.store.save(operationRecords, {
        id: op.id,
        status: 'failed',
        pending: [],
        error: op.interrupted_by_restart ? '后台服务更新或重启中断了本次执行' : '后台执行进程在服务重启时已终止',
        finished_at: nowIso,
      });
    }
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

  async close() {
    this.closing = true;
    this.starting.clear();
    for (const cd of this.engineCooldowns.values()) clearTimeout(cd.timer);
    this.engineCooldowns.clear();
    for (const entry of this.parked.values()) {
      entry.cancelled = true;
      try {
        const current = this.store.get(operationRecords, entry.call.id);
        if (current && !settled(current.status)) {
          this.store.save(operationRecords, { id: entry.call.id, interrupted_by_restart: true });
        }
      } catch {}
    }
    this.parked.clear();
    await Promise.allSettled([...this.running.values()].map(async live => {
      live.interruptedByRestart = true;
      live.firstCodexTurn?.resolve(false);
      try {
        const current = this.store.get(operationRecords, live.opId);
        if (current && !settled(current.status)) {
          this.store.save(operationRecords, { id: live.opId, interrupted_by_restart: true });
        }
      } catch {}
      live.childJob?.kill();
      await terminateTree(live.child).catch(() => {});
    }));
    this.running.clear();
  }
}
