import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { open, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPathAccess, pathWithin } from '../../bot/src/capabilities/file-policy.mjs';
import { cleanEnvironment, terminateTree } from '../../bot/src/runtime/process-tools.mjs';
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
const DEFAULT_EXEC_TIMEOUT_MS = 180_000;
const MIN_EXEC_TIMEOUT_MS = 5_000;
const MAX_EXEC_TIMEOUT_MS = 1_800_000;
const EXEC_LOG_MAX_BYTES = 100 * 1024 * 1024;
const EXEC_LOG_MAX_AGE_MS = 14 * 24 * 3600_000;
const SESSION_RESOURCE_STALE_MS = 24 * 3600_000;

function trimHeadTail(text, headChars, tailChars) {
  if (typeof text !== 'string' || text.length <= headChars + tailChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, headChars)}\n...[truncated ${text.length - headChars - tailChars} chars; read full log via session cursor]...\n${text.slice(-tailChars)}`,
    truncated: true,
    total_chars: text.length,
  };
}

function slimOperationResult(result, opId, maxText = 4096) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const head = Math.floor(maxText * 0.35);
  const tail = maxText - head;
  const out = { ...result };
  let truncated = false;
  if (typeof out.text === 'string' && out.text.length > maxText) {
    const trimmed = trimHeadTail(out.text, head, tail);
    out.text = trimmed.text;
    out.total_chars = trimmed.total_chars;
    truncated = true;
  }
  if (typeof out.stderr === 'string' && out.stderr.length > 2048) {
    out.stderr = out.stderr.slice(-2048);
    truncated = true;
  }
  const serialized = JSON.stringify(out);
  if (serialized.length > maxText + 2048) {
    return {
      ...(typeof out.text === 'string' ? { text: trimHeadTail(out.text, head, tail).text } : {}),
      ...(typeof out.stderr === 'string' ? { stderr: out.stderr.slice(-2048) } : {}),
      ...(out.status ? { status: out.status } : {}),
      ...(out.code ? { code: out.code } : {}),
      ...(out.error ? { error: String(out.error).slice(0, 1024) } : {}),
      truncated: true,
      log_op_id: opId,
      total_chars: out.total_chars ?? serialized.length,
    };
  }
  if (truncated) {
    out.truncated = true;
    out.log_op_id = opId;
  }
  return out;
}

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

export function detectQuotaExhausted(text) {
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
  return {
    retryAfterMs: Number.isFinite(retryMs) && retryMs > 0 ? retryMs : null,
    reason: raw.replace(/\s+/g, ' ').slice(0, 260),
  };
}

const PS_UTF8_PREAMBLE = 'try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; $OutputEncoding = [System.Text.UTF8Encoding]::new($false)';
const PS_PARAM_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*(?:\[CmdletBinding\b|param\s*\()/i;
const PS_USING_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*using\s+(?:namespace|module|assembly)\b/i;

function wrapWindowsPowerShellUtf8(script) {
  if (!windows || typeof script !== 'string' || !script) return script;
  if (PS_USING_PREFIX_RE.test(script)) return script;
  if (PS_PARAM_PREFIX_RE.test(script)) return `${PS_UTF8_PREAMBLE}\n& {\n${script}\n}`;
  return `${PS_UTF8_PREAMBLE}\n${script}`;
}

function buildSafeEnv(rawEnv, optionalEnv = null, dataRoot = null, botId = null, releaseRoot = null, nativeSearch = null, originRoomId = null, secretsService = null, { cognitionQuery = null, autonomousIsolation = false } = {}) {
  const env = cleanEnvironment();
  if (env.PYTHONUTF8 === undefined) env.PYTHONUTF8 = '1';
  if (env.PYTHONIOENCODING === undefined) env.PYTHONIOENCODING = 'utf-8';
  for (const key of ['CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const secrets = [];
  const placeholderMap = new Map();
  const trackResolved = (val, placeholder = null, isSecret = true) => {
    if (typeof val !== 'string' || !val) return;
    if (isSecret && val.length >= 4) secrets.push(val);
    if (placeholder && ((isSecret && val.length >= 4) || val.length >= 6)) {
      placeholderMap.set(val, placeholder);
    }
  };
  const resolveEnvSlot = (name, required) => {
    const vaultHit = secretsService?.resolveEnvValue?.(name) || null;
    if (vaultHit) {
      trackResolved(vaultHit.value, vaultHit.placeholder, vaultHit.secret);
      return vaultHit.value;
    }
    const hostVal = process.env[name];
    if (hostVal !== undefined) {
      if (hostVal) secrets.push(hostVal);
      return hostVal;
    }
    if (required) {
      reject('secret_missing', `环境变量 ${name} 尚未在凭据保险箱中配置（可通过 env: { ${name}: "{{vault:<id>.<key>}}" } 直接绑定保险箱字段）`, 409);
    }
    return undefined;
  };
  if (dataRoot && !autonomousIsolation) {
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
    if (!autonomousIsolation) {
      const cliPath = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-native-search.mjs');
      if (existsSync(cliPath)) env.SUMMON_NATIVE_SEARCH_CLI = cliPath;
    }
    const cogCliPath = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-cognition-query.mjs');
    if (existsSync(cogCliPath)) env.SUMMON_COGNITION_QUERY_CLI = cogCliPath;
  }
  if (!autonomousIsolation && nativeSearch?.url && nativeSearch?.token) {
    env.SUMMON_NATIVE_SEARCH_URL = nativeSearch.url;
    env.SUMMON_NATIVE_SEARCH_TOKEN = nativeSearch.token;
    secrets.push(nativeSearch.token);
  }
  if (cognitionQuery?.url && cognitionQuery?.token) {
    env.SUMMON_COGNITION_QUERY_URL = cognitionQuery.url;
    env.SUMMON_COGNITION_QUERY_TOKEN = cognitionQuery.token;
    secrets.push(cognitionQuery.token);
  }
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const existing = (env[pathKey] || '').split(delimiter).filter(Boolean);
  env[pathKey] = [...new Set([...existing, ...extraToolDirs()])].join(delimiter);

  // Autonomous experiments NEVER receive host optionalEnv/deploy/prod credentials!
  if (!autonomousIsolation && Array.isArray(optionalEnv)) {
    for (const rawName of optionalEnv) {
      const name = String(rawName || '').trim();
      if (!envNameRe.test(name)) continue;
      const val = resolveEnvSlot(name, false);
      if (val !== undefined) env[name] = val;
    }
  }
  if (rawEnv == null || autonomousIsolation) return { env, secrets, placeholderMap };
  const entries = Array.isArray(rawEnv)
    ? rawEnv.map(name => [String(name || '').trim(), { env: String(name || '').trim() }])
    : plain(rawEnv)
      ? Object.entries(rawEnv)
      : reject('invalid_arguments', 'env must be an array of env names or { KEY: "{{vault:<id>.<key>}}" | "VAR" } map');
  for (const [rawKey, spec] of entries) {
    const key = String(rawKey || '').trim();
    if (!envNameRe.test(key)) {
      reject('invalid_arguments', `Invalid environment variable name: ${key}`);
    }
    if (typeof spec === 'string' && spec.trim().startsWith('{{vault:')) {
      if (!secretsService?.resolveRef) reject('secrets_unavailable', 'Vault service is unavailable', 503);
      const hit = secretsService.resolveRef(spec.trim());
      env[key] = hit.value;
      trackResolved(hit.value, hit.placeholder, hit.secret);
      continue;
    }
    if (plain(spec) && typeof spec.vault === 'string' && spec.vault.trim()) {
      if (!secretsService?.resolveRef) reject('secrets_unavailable', 'Vault service is unavailable', 503);
      const hit = secretsService.resolveRef(spec.vault.trim());
      env[key] = hit.value;
      trackResolved(hit.value, hit.placeholder, hit.secret);
      continue;
    }
    const envRef = typeof spec === 'string'
      ? spec.trim()
      : (plain(spec) && typeof spec.env === 'string' ? spec.env.trim() : '');
    if (!envRef || !envNameRe.test(envRef)) {
      reject('invalid_arguments', `Invalid env binding for ${key}: pass a {{vault:<id>.<key>}} handle or configured env name`);
    }
    const val = resolveEnvSlot(envRef, true);
    env[key] = val;
  }
  return { env, secrets, placeholderMap };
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
  constructor({ store, dataRoot, releaseRoot = programRoot, workspace, onEvent, onWorkEvent, onProgressChange, onEngineHealth, onObserverSignal, onSessionStateChange, onShellSuccess, ensureKnowledgeIndex, getNativeSearchConfig = null, getCognitionQueryUrl = null, getGatewayBaseUrl = null, redact, secrets = null, secretBroker = null }) {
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
      secrets,
      secretBroker,
      redact: typeof redact === 'function' ? redact : (v => v),
    });
    this.starting = new Map(); // sessionId -> callId while preparing a process
    this.running = new Map(); // sessionId -> LiveRun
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

  resolveVaultText(text, secretsAcc, placeholderMap) {
    if (typeof text !== 'string' || !text.includes('{{vault:') || !this.secrets?.resolvePlaceholders) return text;
    const res = this.secrets.resolvePlaceholders(text);
    for (const s of res.secrets) secretsAcc.push(s);
    for (const [val, ph] of res.placeholderMap.entries()) placeholderMap.set(val, ph);
    return res.text;
  }

  clean(value, runSecrets = [], placeholderMap = null) {
    if (value === undefined) return undefined;
    return this.redact(value, { runSecrets, placeholderMap });
  }

  attachBrokerGrants(sessionId, apiGrants, env, secrets) {
    if (apiGrants === undefined || apiGrants === null) return [];
    if (!this.secretBroker) {
      reject('broker_unavailable', 'Local HTTP secret broker is unavailable', 503);
    }
    const issued = this.secretBroker.issueGrants({
      sessionId,
      apiGrants,
      baseUrl: this.getGatewayBaseUrl?.() || null,
    });
    // Drop any colliding plaintext env_slots vars for credentials now routed via Broker.
    for (const envName of (issued.supersededEnvNames || [])) {
      if (envName && !(envName in issued.env)) delete env[envName];
    }
    Object.assign(env, issued.env);
    for (const s of issued.ephemeralSecrets) secrets.push(s);
    return issued.summaries;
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
      const autonomousIsolation = Boolean(session.source_kind === 'autonomous' || session.source_kind === 'mandate' || session.experiment_id);
      const basePayload = plain(data.payload) ? { ...data.payload } : typeof data.payload === 'string' ? { text: data.payload } : {};
      const cognitionToken = (typeof basePayload.cognition_query_token === 'string' && basePayload.cognition_query_token)
        || (typeof data.cognitionQueryToken === 'string' && data.cognitionQueryToken)
        || null;
      delete basePayload.cognition_query_token;
      const cognitionQueryUrl = this.getCognitionQueryUrl?.() || null;
      const cognitionQuery = cognitionToken && cognitionQueryUrl ? { url: cognitionQueryUrl, token: cognitionToken } : null;
      const { env, secrets, placeholderMap } = buildSafeEnv(
        data.env,
        optionalSlots,
        this.dataRoot,
        actorBotId,
        this.releaseRoot,
        nativeSearch,
        originRoomId,
        this.secrets,
        { cognitionQuery, autonomousIsolation },
      );
      const brokerSummaries = autonomousIsolation ? [] : this.attachBrokerGrants(session.id, data.api_grants, env, secrets);
      const rejectInlineSecrets = values => {
        if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
          reject('inline_credential_forbidden', 'Pass secret handles via env or api_grants instead of inline plaintext values');
        }
      };
      const scriptArgs = Array.isArray(data.args) ? data.args.map(String) : [];
      const resumeSessionId = prior?.native_session_id ?? data.payload?.sessionId ?? null;
      if (typeof basePayload.text === 'string' && basePayload.text.trim()) {
        if (!resumeSessionId) {
          const contextBlocks = [];
          if (basePayload.cognition_snapshot_path && existsSync(basePayload.cognition_snapshot_path)) {
            contextBlocks.push(`[一手需求与约束快照] 已物化于只读文件 ${basePayload.cognition_snapshot_path}（包含用户原话、生效约束、反例与上游建议区分；上游建议非硬约束，如与用户原话冲突以一手资料为准）。`);
          }
          if (cognitionQuery && env.SUMMON_COGNITION_QUERY_CLI) {
            contextBlocks.push(`[只读认知回查通道] 可通过 node "${env.SUMMON_COGNITION_QUERY_CLI}" --op packet|messages|attachments|constraints|search [--offset N --limit 12] 按当前会话授权范围回查原话、分页附件或反例。`);
          }
          if (basePayload.resource_batch_meta?.has_more) {
            contextBlocks.push(`[附件分批提示] 共有 ${basePayload.resource_batch_meta.total} 项关联附件，当前首批已挂载 ${basePayload.materialized_resources?.length || 0} 项；如需检查后续批次请用认知回查 --op attachments --offset ${basePayload.resource_batch_meta.next_offset}，严禁跳过未读附件宣称已核对。`);
          }
          if (Array.isArray(basePayload.unavailable_resources) && basePayload.unavailable_resources.length) {
            contextBlocks.push(`[不可读材料说明] ${basePayload.unavailable_resources.map(u => `${u.kind}:${u.id || u.path}(${u.reason})`).join('、')}。`);
          }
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
        if (brokerSummaries.length && !basePayload.text.includes('[本机安全 API 代理已挂载]')) {
          const brokerLines = brokerSummaries.map(g =>
            `- ${g.alias} → ${g.upstream}（基地址环境变量 \`${g.url_env}\`，临时令牌环境变量 \`${g.token_env}\`，鉴权方式 ${g.auth}；请求发往该本机代理地址并携带该临时令牌，宿主机自动注入真实密钥转发，无需明文 Key）`,
          );
          basePayload.text = `${basePayload.text}\n\n[本机安全 API 代理已挂载]\n${brokerLines.join('\n')}`;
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
      const canSteer = !defaultBridge || !['claude-code', 'grok-build'].includes(engineId);
      const steerMode = !canSteer ? 'none' : (defaultBridge && engineId === 'codex') ? 'live' : 'queued_or_interrupt';
      return {
        file: process.execPath,
        args: [scriptPath, ...scriptArgs],
        cwd, env, secrets, placeholderMap,
        protocol: 'summon-jsonl',
        keepInput: true,
        canSteer,
        steerMode,
        waitForCodexTurn: defaultBridge && engineId === 'codex',
        waitForSteerAck: defaultBridge && engineId === 'codex',
        initialInput,
        programLabel: `engine/${engineId}`,
        resumable: true,
        originExecInput: {
          engine: engineId,
          args: scriptArgs,
          ...(data.env !== undefined ? { env: data.env } : {}),
          ...(data.api_grants !== undefined ? { api_grants: data.api_grants } : {}),
          ...(originTier ? { tier: originTier } : {}),
          ...(originModel ? { model: originModel } : {}),
          ...(originEffort ? { effort: originEffort } : {}),
        },
      };
    }

    const actorBotId = session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null;
    const originRoomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
    const { env, secrets, placeholderMap } = buildSafeEnv(data.env, null, this.dataRoot, actorBotId, this.releaseRoot, this.getNativeSearchConfig?.() || null, originRoomId, this.secrets);
    this.attachBrokerGrants(session.id, data.api_grants, env, secrets);
    const resolveVault = value => this.resolveVaultText(value, secrets, placeholderMap);
    const rejectInlineSecrets = values => {
      if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
        reject('inline_credential_forbidden', 'Pass secret handles via env, api_grants, or {{vault:<id>.<key>}} placeholders instead of inline values');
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
      const scriptKeepInput = Boolean(data.keep_input ?? useJsonl);
      return {
        file: process.execPath,
        args: [scriptPath, ...scriptArgs],
        cwd, env, secrets, placeholderMap,
        protocol: useJsonl ? 'summon-jsonl' : 'stdin',
        keepInput: scriptKeepInput,
        canSteer: scriptKeepInput,
        steerMode: scriptKeepInput ? 'live' : 'none',
        initialInput,
        programLabel: `${ownerBotId}/${rel}`,
        resumable: data.resume ?? useJsonl,
        timeoutMs: (!useJsonl && data.keep_input !== true) ? resolveExecTimeoutMs(data) : 0,
        originExecInput: {
          script: rel,
          bot: ownerBotId,
          args: rawScriptArgs,
          protocol: useJsonl ? 'summon-jsonl' : 'stdin',
          ...(data.env !== undefined ? { env: data.env } : {}),
          ...(data.api_grants !== undefined ? { api_grants: data.api_grants } : {}),
        },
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
      const nodeKeepInput = data.keep_input === true;
      return {
        file: process.execPath,
        args,
        cwd, env, secrets, placeholderMap,
        protocol: 'stdin',
        keepInput: nodeKeepInput,
        canSteer: nodeKeepInput,
        steerMode: nodeKeepInput ? 'live' : 'none',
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
    const shellKeepInput = data.keep_input === true;
    return {
      file: windows
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : '/bin/sh',
      args: windows
        ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(wrapWindowsPowerShellUtf8(shellText), 'utf16le').toString('base64')]
        : ['-c', shellText],
      cwd, env, secrets, placeholderMap,
      protocol: 'stdin',
      keepInput: shellKeepInput,
      canSteer: shellKeepInput,
      steerMode: shellKeepInput ? 'live' : 'none',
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

  spawnRun(session, call, input, launch, { prior, opId, inputRevision, startedAt, engineId }) {
    const dir = this.logDir(opId);
    const op = this.store.save(operationRecords, {
      id: opId,
      session_id: session.id,
      protocol: launch.protocol,
      cwd: launch.cwd,
      program_label: launch.programLabel,
      resumable: launch.resumable === true,
      steer_mode: launch.steerMode || 'none',
      origin_exec_input: launch.originExecInput ?? prior?.origin_exec_input ?? null,
      native_session_id: prior?.native_session_id ?? null,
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
    this.running.set(session.id, live);
    this.store.save(executionRecords, {
      id: session.id,
      status: 'running',
      can_steer: launch.keepInput !== false && launch.canSteer !== false && Boolean(child.stdin?.writable),
      steer_mode: launch.steerMode || 'none',
      updated_at: new Date().toISOString(),
    });
    this.onSessionStateChange?.(session.id, 'running', { engine_id: engineId });
    this.onObserverSignal?.(session.id, { type: 'started', opId, engine: engineId || session.engine, program: launch.programLabel, cwd: launch.cwd });

    const writeLog = (file, text) => { try { appendFileSync(join(dir, file), text); } catch {} };
    const cleanRun = value => this.clean(value, live.secrets, live.placeholderMap);
    const pushStep = text => {
      const cleaned = String(cleanRun(String(text || ''))).replace(/\s+/g, ' ').trim().slice(0, 160);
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
      const cleaned = String(cleanRun(String(text || ''))).replace(/\s+/g, ' ').trim().slice(0, 60);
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
      writeLog('events.jsonl', JSON.stringify(cleanRun({ at: new Date().toISOString(), ...ev })) + '\n');

      if (ev.type === 'session' && typeof ev.sessionId === 'string' && ev.sessionId) {
        const cleanSid = String(cleanRun(ev.sessionId)).slice(0, 512);
        const reportedModel = typeof ev.reported_model === 'string' && ev.reported_model.trim() ? ev.reported_model.trim() : null;
        const reportedEffort = typeof ev.reported_effort === 'string' && ev.reported_effort.trim() ? ev.reported_effort.trim() : null;
        this.store.save(operationRecords, {
          id: opId,
          native_session_id: cleanSid,
          ...(reportedModel ? { reported_model: reportedModel } : {}),
          ...(reportedEffort ? { reported_effort: reportedEffort } : {}),
        });
        this.syncSessionNative(session.id, { session_id: cleanSid });
      } else if (ev.type === 'turn' && ev.turnId) {
        live.firstCodexTurn?.resolve(true);
      } else if (ev.type === 'input_ack' && typeof ev.id === 'string' && ev.id) {
        const pendingAck = live.inputAcks?.get(ev.id);
        if (pendingAck) {
          live.inputAcks.delete(ev.id);
          pendingAck.resolve(ev);
        }
      } else if (ev.type === 'progress' && typeof ev.text === 'string' && ev.text.trim()) {
        live.hasReadableProgress = true;
        emitProgress(ev.text);
        pushStep(`进展: ${ev.text}`);
        this.onObserverSignal?.(session.id, { type: 'progress', opId, text: String(cleanRun(ev.text)).slice(0, 600), phase: ev.phase || null });
      } else if (ev.type === 'tool') {
        const summary = summarizeToolProgress(ev);
        if (summary) emitProgress(summary);
        if (ev.phase !== 'completed' && ev.command) {
          pushStep(`动作[${ev.tool || 'cmd'}]: ${ev.command}`);
        } else if (ev.phase === 'completed' && ev.status === 'failed' && ev.text) {
          pushStep(`报错[${ev.tool || 'cmd'}]: ${ev.text}`);
        }
        const safeCmd = String(cleanRun(String(ev.command || '')));
        const safeText = typeof ev.text === 'string' ? String(cleanRun(ev.text)) : '';
        this.onObserverSignal?.(session.id, {
          type: 'tool',
          opId,
          tool: ev.tool || 'cmd',
          phase: ev.phase || 'call',
          status: ev.status || 'running',
          command: safeCmd.slice(0, 300),
          text: safeText.slice(0, 600),
        });
        this.onWorkEvent?.(session.id, opId, ['item', ev.itemId || randomUUID(), ev.phase || 'call', ev.status || 'running'], {
          program: launch.programLabel, cwd: launch.cwd, phase: ev.phase, status: ev.status, tool: ev.tool, command: safeCmd,
          text: typeof ev.text === 'string' ? safeText.slice(0, 8000) : undefined,
        });
      } else if (ev.type === 'request' && !live.stopping && typeof ev.id === 'string' && ev.id) {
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
          const updated = this.store.save(operationRecords, { id: opId, status: 'needs_input', pending: live.pending });
          void this.publishReceipt(updated, `request:${req.id}`);
        }
      } else if ((ev.type === 'resolved' || ev.type === 'withdrawn') && ev.id) {
        live.pending = live.pending.filter(p => p.id !== ev.id);
        this.store.save(operationRecords, { id: opId, status: live.stopping ? 'stopping' : live.pending.length ? 'needs_input' : 'running', pending: live.pending });
      } else if (ev.type === 'result' && typeof ev.text === 'string' && ev.text.trim()) {
        live.finalResult = { text: String(cleanRun(ev.text)).slice(0, 32_000), confirmed: ev.confirmed === true };
      } else if (ev.type === 'outcome' && settled(ev.status)) {
        const reportedModel = typeof ev.reported_model === 'string' && ev.reported_model.trim() ? ev.reported_model.trim() : null;
        const reportedEffort = typeof ev.reported_effort === 'string' && ev.reported_effort.trim() ? ev.reported_effort.trim() : null;
        if (reportedModel || reportedEffort) {
          this.store.save(operationRecords, {
            id: opId,
            ...(reportedModel ? { reported_model: reportedModel } : {}),
            ...(reportedEffort ? { reported_effort: reportedEffort } : {}),
          });
        }
        live.nativeOutcome = { status: ev.status, error: ev.error ? String(cleanRun(String(ev.error))).slice(0, 4000) : null };
        live.drainTimer = setTimeout(() => {
          if (!live.settled) { void terminateTree(child).catch(() => {}); }
        }, 1500);
        live.drainTimer.unref?.();
      }
    };

    let stdoutBuf = '';
    const emitCleanStdout = cleaned => {
      writeLog('stdout.log', cleaned);
      live.stdoutTail = (live.stdoutTail + cleaned).slice(-32_000);
    };
    const emitCleanStderr = cleaned => {
      writeLog('stderr.log', cleaned);
      live.stderrTail = (live.stderrTail + cleaned).slice(-16_000);
    };
    const stdoutRedactor = typeof this.redact?.createStream === 'function'
      ? this.redact.createStream({ runSecrets: live.secrets, placeholderMap: live.placeholderMap, onEmit: emitCleanStdout })
      : { push: chunk => emitCleanStdout(cleanRun(chunk)), flush() {}, close() {} };
    const stderrRedactor = typeof this.redact?.createStream === 'function'
      ? this.redact.createStream({ runSecrets: live.secrets, placeholderMap: live.placeholderMap, onEmit: emitCleanStderr })
      : { push: chunk => emitCleanStderr(cleanRun(chunk)), flush() {}, close() {} };

    const onStdout = chunk => {
      live.lastSignalAtMs = Date.now();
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
      live.lastSignalAtMs = Date.now();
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
      this.store.save(operationRecords, { id: opId, child_pid: child.pid });
      this.syncSessionNative(session.id, { pid: child.pid });
      if (launch.initialInput) child.stdin.write(launch.initialInput);
      if (!launch.keepInput) child.stdin.end();
    });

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
      if (stdoutBuf.trim()) handleEvent(stdoutBuf);
      stdoutRedactor.close();
      stderrRedactor.close();
      this.secretBroker?.revokeSession?.(session.id);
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
            || (spawnError ? String(cleanRun(spawnError.message)) : null)
            || (status === 'failed' ? (cleanedStderr || `Exited with ${exitSignal || `code ${exitCode}`}`) : null));

      const quotaHit = !restarted && !live.stopping && !this.closing && status === 'failed' && live.engineId
        ? detectQuotaExhausted(`${error || ''}\n${cleanedStderr || ''}\n${live.finalResult?.text || ''}`)
        : null;

      let result = live.finalResult;
      if (!result && live.protocol === 'stdin') {
        const text = live.stdoutTail.trim(), stderr = cleanedStderr;
        if (text || stderr) result = { ...(text ? { text } : {}), ...(stderr ? { stderr } : {}) };
      }
      const storedError = typeof error === 'string' && error.length > 2048 ? error.slice(0, 2048) : error;
      const storedResult = slimOperationResult(result, opId, 4096);
      const liveReceiptResult = slimOperationResult(result, opId, 12_288);

      const saved = this.store.save(operationRecords, {
        id: opId, status, pending: [],
        exit_code: Number.isInteger(exitCode) ? exitCode : null,
        exit_signal: exitSignal || null,
        ...(restarted ? { interrupted_by_restart: true } : {}),
        ...(timedOut ? { timed_out: true } : {}),
        ...(quotaHit ? { quota_exhausted: true, ...(quotaHit.retryAfterMs ? { retry_after_ms: quotaHit.retryAfterMs } : {}) } : {}),
        ...(live.recentProgress.length ? { recent_progress: live.recentProgress } : {}),
        error: storedError, result: storedResult,
        finished_at: new Date().toISOString(),
      });
      if (!live.suppressReceipt) {
        const receiptOp = liveReceiptResult && liveReceiptResult !== storedResult ? { ...saved, result: liveReceiptResult } : saved;
        void this.publishReceipt(receiptOp, restarted ? 'terminal:interrupted_by_restart' : timedOut ? 'terminal:timeout' : quotaHit ? 'terminal:quota_exhausted' : `terminal:${status}`);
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
    const isLive = Boolean(live && live.opId === op.id && !live.settled);
    return this.clean({
      status: op.status,
      ...(op.interrupted_by_restart ? { code: 'interrupted_by_restart' } : {}),
      ...(op.timed_out ? { code: 'exec_timeout' } : {}),
      ...(op.quota_exhausted ? { code: 'quota_exhausted', ...(op.retry_after_ms ? { retry_after_ms: op.retry_after_ms } : {}) } : {}),
      ...(op.reported_model ? { reported_model: op.reported_model } : {}),
      ...(op.reported_effort ? { reported_effort: op.reported_effort } : {}),
      input_revision: op.input_revision,
      safe_to_disconnect: !isLive,
      can_steer: isLive && live.launch.keepInput !== false && live.launch.canSteer !== false && Boolean(live.child?.stdin?.writable),
      steer_mode: live?.launch?.steerMode || op.steer_mode || (op.protocol === 'stdin' ? 'none' : 'queued_or_interrupt'),
      can_continue: !isLive && op.resumable && Boolean(op.origin_exec_input && op.native_session_id) && ['completed', 'failed', 'stopped'].includes(op.status),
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
      const runningLive = this.running.get(session.id);
      if (runningLive) {
        const canSteerNow = Boolean(runningLive.launch.keepInput !== false && runningLive.launch.canSteer !== false && runningLive.child?.stdin?.writable);
        reject('execution_busy', 'Wait for the current turn to finish or send kind:"steer" instead', 409, {
          current_status: 'running',
          can_steer: canSteerNow,
          steer_mode: runningLive.launch?.steerMode || latest.steer_mode || 'none',
          can_continue: false,
        });
      }
      if (!latest.resumable || !latest.origin_exec_input || !latest.native_session_id) {
        reject('unsupported', 'This Session cannot be resumed with kind:"next" (one-shot exec or no native session_id)', 409, {
          current_status: latest.status,
          can_steer: false,
          can_continue: false,
        });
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
      const inheritedSandbox = latest.origin_exec_input.payload?.sandbox || session.sandbox || null;
      if (inheritedSandbox) nextPayload.sandbox = inheritedSandbox;
      const nextToken = (typeof nextPayload.cognition_query_token === 'string' && nextPayload.cognition_query_token)
        ? nextPayload.cognition_query_token
        : null;
      delete nextPayload.cognition_query_token;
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
      return this.startRun(session, call, {
        ...latest.origin_exec_input,
        ...(nextToken ? { cognitionQueryToken: nextToken } : {}),
        payload: nextPayload,
      }, beforeSubmit, latest);
    }

    const text = typeof input === 'string' ? input : (plain(input) && typeof input.text === 'string' ? input.text : String(input ?? ''));
    if (!validText(text, 32_768)) reject('invalid_input', 'Input must contain 1–32768 characters without NUL');

    const live = this.running.get(session.id);
    if (!live || live.settled || live.nativeOutcome || !live.child?.stdin?.writable) {
      const canContinue = Boolean(latest.resumable && latest.origin_exec_input && latest.native_session_id && ['completed', 'failed', 'stopped'].includes(latest.status));
      const msg = kind === 'reply'
        ? `No active process waiting for a reply (status: ${latest.status}); kind:"reply" is only for answering pending_requests.${canContinue ? ' Use kind:"next" to resume this session.' : ''}`
        : `The process is no longer accepting live ${kind} input (status: ${latest.status}).${canContinue ? ' Use kind:"next" to continue this resumable session.' : ''}`;
      reject('input_closed', msg, 409, {
        current_status: latest.status,
        can_steer: false,
        can_continue: canContinue,
        pending_requests_count: 0,
      });
    }

    if (kind === 'steer' && (live.launch.keepInput === false || live.launch.canSteer === false)) {
      reject('unsupported', 'This execution does not accept live steer input', 409, {
        current_status: latest.status,
        can_steer: false,
        steer_mode: live.launch.steerMode || 'none',
      });
    }

    if (kind === 'steer' && live.firstCodexTurn) {
      const ready = await waitForFirstCodexTurn(live.firstCodexTurn.promise, signal);
      signal?.throwIfAborted();
      if (!ready || live.settled || live.stopping || this.closing) {
        reject('input_closed', 'The Codex turn is no longer accepting input', 409, { current_status: latest.status, can_steer: false });
      }
    }

    let targetRequest = null;
    if (kind === 'reply') {
      targetRequest = request_id ? live.pending.find(p => p.id === request_id) : (live.pending.length === 1 ? live.pending[0] : null);
      if (!targetRequest) {
        reject('request_not_found', 'No matching pending_requests prompt to reply to; use kind:"steer" to guide an active session instead.', 409, {
          current_status: latest.status,
          can_steer: live.launch.keepInput !== false && live.launch.canSteer !== false && Boolean(live.child?.stdin?.writable),
          steer_mode: live.launch.steerMode || 'none',
          pending_requests_count: live.pending.length,
        });
      }
    }

    await beforeSubmit();
    if (live.settled || live.stopping || live.nativeOutcome || this.closing) rejectUnsubmitted('input_closed', 'The process stopped before the input was written');
    // Never expand {{vault:...}} handles into plaintext for external LLM work engines (summon-jsonl).
    let resolvedText = live.protocol === 'summon-jsonl'
      ? text
      : this.resolveVaultText(text, live.secrets, live.placeholderMap);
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

    if (targetRequest) {
      live.pending = live.pending.filter(p => p.id !== targetRequest.id);
      this.store.save(operationRecords, { id: live.opId, status: live.pending.length ? 'needs_input' : 'running', pending: live.pending });
    }
    const facts = this.factsFor(this.store.get(operationRecords, live.opId) || latest);
    const isQueuedOnlySteer = kind === 'steer' && interrupt !== true && live.launch.steerMode === 'queued_or_interrupt';
    const inputStatus = ackTimedOut
      ? 'unconfirmed'
      : interrupt === true
        ? 'hard_redirected'
        : isQueuedOnlySteer
          ? 'queued_for_next_turn'
          : 'delivered';
    const steerNote = ackTimedOut
      ? '指令已写入引擎通道，但等待引擎确认超时，当前投递状态未确认，请通过 read(session) 核实最新进展。'
      : isQueuedOnlySteer
        ? '该引擎当前轮次执行中，此纠偏已排队将在本轮结束后生效；若当前方向跑偏需立刻中断改道，请带 interrupt:true 再次调用 send_input。'
        : null;
    return {
      ...facts,
      status: 'completed',
      session_status: facts.status,
      input_status: inputStatus,
      ...(steerNote ? { steer_note: steerNote } : {}),
    };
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
    const deadline = Date.now() + 1200;
    while (!live.settled && Date.now() < deadline) await new Promise(r => setTimeout(r, 80));
    if (!live.settled) {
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
      if (session.engine === 'pi' || !activeStatuses.has(session.status) || this.running.has(session.id)) continue;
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
          cooldown_until: null,
          waiting_reason: null,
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
          cooldown_until: null,
          waiting_reason: null,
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

    let removedResources = 0;
    const resourcesRoot = join(this.dataRoot, 'capabilities', 'session-resources');
    if (existsSync(resourcesRoot)) {
      let dirents = [];
      try { dirents = await readdir(resourcesRoot, { withFileTypes: true }); } catch {}
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue;
        const sid = dirent.name;
        if (this.running.has(sid) || this.starting.has(sid)) continue;
        const sess = this.store.get(executionRecords, sid);
        const isTerminal = !sess || settled(sess.status) || sess.status === 'idle';
        if (!isTerminal) continue;
        const dirPath = join(resourcesRoot, sid);
        let stale = !sess || !sess.can_continue;
        if (!stale) {
          try {
            const st = await stat(dirPath);
            if (nowMs - st.mtimeMs > SESSION_RESOURCE_STALE_MS) stale = true;
          } catch {}
        }
        if (stale) {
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
  }
}
