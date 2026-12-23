import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defaultEngineTiers, modelChoices } from '../../bot/src/agent/connections.mjs';
import { reject } from '../platform/contract.mjs';
import { probeAcpModels } from './acp-bridge.mjs';

const execFileAsync = promisify(execFile);
const MODEL_CACHE_TTL_MS = 300_000;

async function probeCodexAppServerModels({ command, cwd = process.cwd(), env = process.env, timeoutMs = 12_000 } = {}) {
  if (!command) return [];
  const child = spawn(command, ['app-server'], {
    cwd,
    env,
    shell: windows && !/\.exe$/i.test(command),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;
  const cleanup = () => {
    for (const req of pending.values()) {
      clearTimeout(req.timer);
      req.reject(new Error('codex probe closed'));
    }
    pending.clear();
    try { rl.close(); } catch {}
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
  };
  const send = msg => {
    if (!child.stdin.writable) throw new Error('codex app-server stdin closed');
    child.stdin.write(JSON.stringify(msg) + '\n');
  };
  const rpc = (method, params, ms) => {
    const id = ++nextId;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => { pending.delete(id); rejectReq(new Error(`${method} timed out`)); }, ms);
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      try { send({ id, method, params }); } catch (err) { clearTimeout(timer); pending.delete(id); rejectReq(err); }
    });
  };
  rl.on('line', line => {
    if (!line.trimStart().startsWith('{')) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const req = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) req.reject(new Error(msg.error.message || 'codex app-server error'));
      else req.resolve(msg.result);
    }
  });
  child.once('error', () => cleanup());
  try {
    await rpc('initialize', {
      clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1' },
      capabilities: { experimentalApi: true },
    }, Math.min(timeoutMs, 8_000));
    send({ method: 'initialized' });
    const list = [];
    let cursor = null;
    for (let page = 0; page < 4; page++) {
      const res = await rpc('model/list', { includeHidden: false, ...(cursor ? { cursor } : {}) }, Math.min(timeoutMs, 8_000));
      const data = Array.isArray(res?.data) ? res.data : [];
      for (const item of data) {
        const modelId = String(item?.model || item?.id || '').trim();
        if (!modelId) continue;
        const efforts = Array.isArray(item.supportedReasoningEfforts)
          ? item.supportedReasoningEfforts.map(e => String(e?.reasoningEffort || e || '').trim().toLowerCase()).filter(Boolean)
          : [];
        const inputModalities = Array.isArray(item.inputModalities) && item.inputModalities.length
          ? [...new Set(item.inputModalities.map(m => String(m || '').trim().toLowerCase()).filter(Boolean))]
          : ['text'];
        const serviceTiers = Array.isArray(item.serviceTiers)
          ? item.serviceTiers
              .filter(t => t && typeof t.id === 'string' && t.id.trim())
              .map(t => ({
                id: t.id.trim().toLowerCase(),
                name: String(t.name || t.id).trim(),
                description: String(t.description || '').trim(),
              }))
          : [];
        const additionalSpeedTiers = Array.isArray(item.additionalSpeedTiers)
          ? item.additionalSpeedTiers.map(s => String(s || '').trim().toLowerCase()).filter(Boolean)
          : [];
        const defaultServiceTier = typeof item.defaultServiceTier === 'string' && item.defaultServiceTier.trim()
          ? item.defaultServiceTier.trim().toLowerCase()
          : null;
        list.push({
          id: modelId,
          name: String(item.displayName || modelId).trim() || modelId,
          ...(efforts.length ? { efforts } : {}),
          inputModalities,
          ...(serviceTiers.length ? { serviceTiers } : {}),
          ...(additionalSpeedTiers.length ? { additionalSpeedTiers } : {}),
          ...(defaultServiceTier ? { defaultServiceTier } : {}),
          ...(item.isDefault ? { isDefault: true } : {}),
        });
      }
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return list;
  } finally {
    cleanup();
  }
}

export const engineRecords = 'platform-engines';
export const acpBridgeScriptPath = fileURLToPath(new URL('./acp-bridge.mjs', import.meta.url));
const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const reservedEngineIds = new Set(['pi', 'exec']);
const envNameRe = /^[A-Za-z_][A-Za-z0-9_]*$/;
const windows = process.platform === 'win32';
const DETECT_TTL_MS = 10_000;

export function extraToolDirs() {
  const home = homedir();
  const dirs = windows
    ? [
        join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
        join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'agy', 'bin'),
        join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'opencode'),
        join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links'),
        join(home, '.opencode', 'bin'), join(home, 'bin'),
        join(home, '.grok', 'bin'), join(home, '.local', 'bin'),
        join(home, '.cargo', 'bin'), join(home, '.bun', 'bin'), join(home, 'scoop', 'shims'),
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.opencode', 'bin'), join(home, 'bin'),
       join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'),
       join(home, '.cargo', 'bin'), join(home, '.bun', 'bin'), join(home, '.grok', 'bin')];
  return dirs.filter(d => existsSync(d));
}

function searchPathDirs() {
  const pathKey = Object.keys(process.env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const existing = (process.env[pathKey] || '').split(delimiter).filter(Boolean);
  return [...new Set([...existing, ...extraToolDirs()])];
}

export function detectHostCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const clean = command.trim();
  if (clean.includes('/') || clean.includes('\\')) {
    return existsSync(clean) && statSync(clean).isFile() ? clean : null;
  }
  const exts = windows
    ? [...new Set([...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean), '.exe', '.cmd', '.bat'])]
    : [''];
  for (const dir of searchPathDirs()) {
    for (const ext of exts) {
      const candidate = join(dir, windows && /\.[a-z0-9]+$/i.test(clean) ? clean : `${clean}${ext}`);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  if (windows && clean.toLowerCase() === 'codex') {
    const codexBinRoot = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
    try {
      if (existsSync(codexBinRoot)) {
        for (const entry of readdirSync(codexBinRoot, { withFileTypes: true })) {
          const candidate = entry.isDirectory() ? join(codexBinRoot, entry.name, 'codex.exe') : join(codexBinRoot, entry.name);
          if (/codex\.exe$/i.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
        }
      }
    } catch {}
  }
  return null;
}

export function enginesDataRoot(dataRoot) {
  return join(resolve(dataRoot), 'engines');
}

export function bundledEnginesRoot(releaseRoot) {
  return join(resolve(releaseRoot), 'bundled-engines');
}

export function engineRootDir(dataRoot, engineId) {
  if (typeof engineId !== 'string' || !safeId.test(engineId)) reject('invalid_engine', 'Invalid engine ID');
  return join(enginesDataRoot(dataRoot), engineId);
}

export function validateEngineRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.length > 300 || /[\\:\0\p{Cc}]/u.test(relPath)) {
    reject('invalid_path', 'Use a safe relative POSIX path inside the engine folder');
  }
  const clean = relPath.trim().replace(/^\/+/, '');
  const parts = clean.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) {
    reject('invalid_path', 'Path cannot traverse outside the engine folder');
  }
  return clean;
}

function walkRelativeFiles(baseDir, prefix = '', out = []) {
  if (!existsSync(baseDir)) return out;
  for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? posix.join(prefix, entry.name) : entry.name;
    const abs = join(baseDir, entry.name);
    if (entry.isDirectory()) {
      walkRelativeFiles(abs, rel, out);
    } else if (entry.isFile()) {
      const info = statSync(abs);
      out.push({ path: rel, size: info.size, updated_at: info.mtime.toISOString() });
    }
  }
  return out;
}

export function expandHomePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

const BUNDLED_SYNC_META_FIELDS = Object.freeze([
  'short_label',
  'runtime_shape',
  'supports_read_only',
  'protocol',
  'quota_script',
  'quota_mode',
  'model_provider',
  'skill_dirs',
  'mcp_configs',
  'watch_paths',
  'history_adapter',
  'model_discovery',
]);

function readEngineMeta(dir, fallbackId) {
  const metaPath = join(dir, 'engine.json');
  if (!existsSync(metaPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(metaPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = typeof raw.id === 'string' && safeId.test(raw.id.trim()) ? raw.id.trim() : fallbackId;
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
    const shortLabel = typeof raw.short_label === 'string' && raw.short_label.trim() ? raw.short_label.trim() : name;
    const runtimeShape = ['session', 'oneshot', 'discovered'].includes(raw.runtime_shape) ? raw.runtime_shape : 'session';
    const protocol = raw.protocol === 'acp' ? 'acp' : 'bridge';
    const rawScript = typeof raw.script === 'string' && raw.script.trim() ? validateEngineRelPath(raw.script) : null;
    const script = rawScript ?? (protocol === 'acp' ? null : 'bridge.mjs');
    const args = Array.isArray(raw.args)
      ? raw.args.filter(v => typeof v === 'string' && v.length > 0 && !v.includes('\0')).map(v => v.trim()).filter(Boolean)
      : (protocol === 'acp' ? ['acp'] : []);
    const quotaScript = typeof raw.quota_script === 'string' && raw.quota_script.trim() ? validateEngineRelPath(raw.quota_script) : null;
    const quotaMode = typeof raw.quota_mode === 'string' && raw.quota_mode.trim() ? raw.quota_mode.trim() : null;
    const envSlots = Array.isArray(raw.env_slots)
      ? [...new Set(raw.env_slots.filter(v => typeof v === 'string' && envNameRe.test(v)))]
      : [];
    const skillDirs = Array.isArray(raw.skill_dirs)
      ? [...new Set(raw.skill_dirs.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()))]
      : [];
    const mcpConfigs = Array.isArray(raw.mcp_configs)
      ? raw.mcp_configs
          .filter(v => v && typeof v === 'object' && typeof v.path === 'string' && v.path.trim())
          .map(v => ({ path: v.path.trim(), format: typeof v.format === 'string' ? v.format.trim() : '' }))
      : [];
    const watchPaths = Array.isArray(raw.watch_paths)
      ? raw.watch_paths
          .filter(v => v && typeof v === 'object' && typeof v.path === 'string' && v.path.trim())
          .map(v => ({
            path: v.path.trim(),
            recursive: Boolean(v.recursive),
            ...(Array.isArray(v.files) ? { files: v.files.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim()) } : {}),
          }))
      : [];
    const historyAdapter = raw.history_adapter && typeof raw.history_adapter === 'object' && !Array.isArray(raw.history_adapter)
      ? raw.history_adapter
      : null;
    const modelDiscovery = raw.model_discovery && typeof raw.model_discovery === 'object' && !Array.isArray(raw.model_discovery)
      ? raw.model_discovery
      : null;
    return {
      id,
      name,
      short_label: shortLabel,
      runtime_shape: runtimeShape,
      ...(typeof raw.supports_read_only === 'boolean' ? { supports_read_only: raw.supports_read_only } : {}),
      summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
      protocol,
      command: typeof raw.command === 'string' && raw.command.trim() ? raw.command.trim() : null,
      args,
      script,
      quota_script: quotaScript,
      quota_mode: quotaMode,
      model_provider: typeof raw.model_provider === 'string' && raw.model_provider.trim() ? raw.model_provider.trim() : null,
      env_slots: envSlots,
      skill_dirs: skillDirs,
      mcp_configs: mcpConfigs,
      watch_paths: watchPaths,
      history_adapter: historyAdapter,
      model_discovery: modelDiscovery,
    };
  } catch {
    return null;
  }
}

export class EngineManager {
  constructor({ store, dataRoot, releaseRoot }) {
    Object.assign(this, { store, dataRoot: resolve(dataRoot), releaseRoot: resolve(releaseRoot) });
    this.detectCache = new Map();
    this.modelCache = new Map(); // engineId -> { at, source, models }
    this.runtimeFaults = new Map(); // engineId -> { message, at }
  }

  recordRuntimeHealth(id, { ok, error } = {}) {
    if (!id) return;
    if (ok) {
      this.runtimeFaults.delete(id);
      return;
    }
    const text = String(error || '').trim();
    if (/not signed in|failed to authenticate|authentication required|oauth session expired|please log in|authentication failed|unauthorized|invalid api key|missing .*api.?key|login --device-code/i.test(text)) {
      this.runtimeFaults.set(id, { message: text.slice(0, 240), at: Date.now() });
    }
  }

  clearRuntimeFault(id) {
    if (id) this.runtimeFaults.delete(id);
  }

  ensureDefaults() {
    const destRoot = enginesDataRoot(this.dataRoot);
    mkdirSync(destRoot, { recursive: true });
    const srcRoot = bundledEnginesRoot(this.releaseRoot);
    if (!existsSync(srcRoot)) return;
    for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !safeId.test(entry.name)) continue;
      const srcDir = join(srcRoot, entry.name);
      if (!existsSync(join(srcDir, 'engine.json'))) continue;
      const destDir = join(destRoot, entry.name);
      mkdirSync(destDir, { recursive: true });
      for (const file of walkRelativeFiles(srcDir)) {
        const srcFile = join(srcDir, ...file.path.split('/'));
        const destFile = join(destDir, ...file.path.split('/'));
        if (!existsSync(destFile)) {
          mkdirSync(dirname(destFile), { recursive: true });
          cpSync(srcFile, destFile, { force: false });
          continue;
        }
        // Always sync bundled protocol & discovery declarations into existing engine.json
        // while preserving user overrides (command/args/env_slots/name/summary/script).
        if (file.path === 'engine.json') {
          try {
            const bundled = JSON.parse(readFileSync(srcFile, 'utf8'));
            const existing = JSON.parse(readFileSync(destFile, 'utf8'));
            if (bundled && typeof bundled === 'object' && existing && typeof existing === 'object') {
              const merged = { ...bundled, ...existing };
              for (const key of BUNDLED_SYNC_META_FIELDS) {
                if (Object.hasOwn(bundled, key)) merged[key] = bundled[key];
                else delete merged[key];
              }
              const nextText = JSON.stringify(merged, null, 2) + '\n';
              const curText = readFileSync(destFile, 'utf8');
              if (nextText !== curText) writeFileSync(destFile, nextText, 'utf8');
            }
          } catch {}
        } else if (file.path === 'quota.mjs' || file.path === 'bridge.mjs') {
          try {
            const srcText = readFileSync(srcFile, 'utf8');
            const curText = readFileSync(destFile, 'utf8');
            if (srcText !== curText) writeFileSync(destFile, srcText, 'utf8');
          } catch {}
        }
      }
    }
  }

  detectCommand(command, { fresh = false } = {}) {
    if (!command) return null;
    const now = Date.now();
    const cached = !fresh && this.detectCache.get(command);
    if (cached && now - cached.at < DETECT_TTL_MS) return cached.path;
    const found = detectHostCommand(command);
    this.detectCache.set(command, { path: found, at: now });
    return found;
  }

  isBundled(id) {
    if (typeof id !== 'string' || !safeId.test(id)) return false;
    return existsSync(join(bundledEnginesRoot(this.releaseRoot), id, 'engine.json'));
  }

  hasScript(id, relScript) {
    if (!relScript) return false;
    try {
      const clean = validateEngineRelPath(relScript);
      const root = engineRootDir(this.dataRoot, id);
      const abs = resolve(root, clean);
      return abs.startsWith(root + sep) && existsSync(abs) && statSync(abs).isFile();
    } catch {
      return false;
    }
  }

  scriptPath(id, relScript) {
    const clean = validateEngineRelPath(relScript);
    const root = engineRootDir(this.dataRoot, id);
    const abs = resolve(root, clean);
    if (!abs.startsWith(root + sep) || !existsSync(abs) || !statSync(abs).isFile()) {
      reject('engine_script_not_found', `Engine script not found: ${id}/${clean}`, 404);
    }
    return abs;
  }

  saveAcpEngine(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      reject('invalid_engine', '请提供有效的 ACP 引擎配置');
    }
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
    const command = typeof input.command === 'string' ? input.command.trim().slice(0, 300) : '';
    if (!command || /[\0\r\n]/.test(command)) {
      reject('invalid_engine', '请填写可执行命令（例如 opencode、gemini 或可执行文件绝对路径）');
    }
    const rawId = typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : (name || command.split(/[\\/]/).pop().replace(/\.[a-z0-9]+$/i, '')).toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!rawId || !safeId.test(rawId) || reservedEngineIds.has(rawId.toLowerCase())) {
      reject('invalid_engine', '引擎 ID 须以字母或数字开头，仅含字母、数字、点、下划线或连字符，且不能为 pi / exec');
    }
    const rawArgs = input.args;
    const args = Array.isArray(rawArgs)
      ? rawArgs.map(v => String(v || '').trim()).filter(v => v && !v.includes('\0'))
      : typeof rawArgs === 'string'
        ? rawArgs.trim().split(/\s+/).filter(Boolean)
        : ['acp'];
    const summary = typeof input.summary === 'string' && input.summary.trim()
      ? input.summary.trim().slice(0, 240)
      : `自定义 ACP 工作引擎（${command}${args.length ? ` ${args.join(' ')}` : ''}）`;
    const rawEnvSlots = Array.isArray(input.env_slots)
      ? input.env_slots
      : typeof input.env_slots === 'string'
        ? input.env_slots.split(/[\s,]+/).filter(Boolean)
        : [];
    const envSlots = [...new Set(rawEnvSlots.map(v => String(v || '').trim()).filter(v => envNameRe.test(v)))];
    const modelProvider = typeof input.model_provider === 'string' && input.model_provider.trim()
      ? input.model_provider.trim().slice(0, 80)
      : null;

    const dir = engineRootDir(this.dataRoot, rawId);
    mkdirSync(dir, { recursive: true });
    const meta = {
      id: rawId,
      name: name || rawId,
      summary,
      protocol: 'acp',
      command,
      args,
      ...(modelProvider ? { model_provider: modelProvider } : {}),
      env_slots: envSlots,
    };
    writeFileSync(join(dir, 'engine.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
    const guidePath = join(dir, 'guide.md');
    if (!existsSync(guidePath)) {
      writeFileSync(guidePath, [
        `# ${meta.name} 工作引擎维护指南`,
        '',
        `- 接入协议：标准 **ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio）**，由平台内置通用桥接 \`capabilities/engines/acp-bridge.mjs\` 驱动。`,
        `- 启动命令：\`${command}${args.length ? ` ${args.join(' ')}` : ''}\``,
        ...(envSlots.length ? [`- 可选环境变量：${envSlots.map(v => `\`${v}\``).join('、')}`] : []),
        `- 自检方法：先用 \`exec\` 验证 \`${command} --version\`（或帮助输出），再通过 \`summon_open_session({ engine: "${rawId}", workspace: "ws-summon-home", input: { text: "只回复 OK，不修改任何文件。" } })\` 验证端到端连通性。`,
        '',
      ].join('\n'), 'utf8');
    }
    this.detectCache.delete(command);
    this.modelCache.delete(rawId);
    this.runtimeFaults.delete(rawId);
    return this.get(rawId, { fresh: true });
  }

  removeEngine(id) {
    const existing = this.get(id);
    if (this.isBundled(existing.id)) {
      reject('engine_bundled', `内置工作引擎「${existing.name}」不可删除，可选择停用`, 400);
    }
    const dir = engineRootDir(this.dataRoot, existing.id);
    rmSync(dir, { recursive: true, force: true });
    try { this.store.delete(engineRecords, existing.id); } catch {}
    if (existing.command) this.detectCache.delete(existing.command);
    this.modelCache.delete(existing.id);
    this.runtimeFaults.delete(existing.id);
    return { removed: true, id: existing.id };
  }

  list({ fresh = false } = {}) {
    const root = enginesDataRoot(this.dataRoot);
    if (!existsSync(root)) return [];
    const items = [];
    for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !safeId.test(entry.name)) continue;
      const dir = join(root, entry.name);
      const meta = readEngineMeta(dir, entry.name);
      if (!meta) continue;
      const saved = this.store.get(engineRecords, meta.id);
      const detectedPath = this.detectCommand(meta.command, { fresh });
      const scriptReady = meta.protocol === 'acp'
        ? (meta.script ? this.hasScript(meta.id, meta.script) : existsSync(acpBridgeScriptPath))
        : this.hasScript(meta.id, meta.script);
      const override = typeof saved?.enabled === 'boolean' ? saved.enabled : null;
      const enabled = override !== null ? override : Boolean(detectedPath);
      const fault = this.runtimeFaults.get(meta.id) || null;
      const available = Boolean(enabled && scriptReady && !fault);
      const files = walkRelativeFiles(dir);
      items.push({
        kind: 'engine',
        id: meta.id,
        name: meta.name,
        short_label: meta.short_label,
        runtime_shape: meta.runtime_shape,
        summary: meta.summary,
        protocol: meta.protocol,
        command: meta.command,
        args: meta.args,
        script: meta.script,
        quota_script: meta.quota_script && this.hasScript(meta.id, meta.quota_script) ? meta.quota_script : null,
        quota_mode: meta.quota_mode,
        model_provider: meta.model_provider,
        env_slots: meta.env_slots,
        skill_dirs: meta.skill_dirs,
        mcp_configs: meta.mcp_configs,
        watch_paths: meta.watch_paths,
        history_adapter: meta.history_adapter,
        model_discovery: meta.model_discovery,
        custom: !this.isBundled(meta.id),
        installed: Boolean(detectedPath),
        detected_path: detectedPath,
        script_ready: scriptReady,
        enabled,
        enabled_override: override,
        available,
        ...(fault ? { runtime_error: fault.message } : {}),
        files,
      });
    }
    return items.sort((a, b) => a.id.localeCompare(b.id));
  }

  available({ fresh = false } = {}) {
    return this.list({ fresh }).filter(item => item.available);
  }

  get(id, options = {}) {
    if (typeof id !== 'string' || !safeId.test(id)) reject('engine_not_found', 'Work engine not found', 404);
    const found = this.list(options).find(item => item.id === id);
    if (!found) reject('engine_not_found', `Work engine "${id}" not found`, 404);
    return found;
  }

  setEnabled(id, enabled) {
    const current = this.get(id);
    if (enabled !== null && typeof enabled !== 'boolean') {
      reject('invalid_arguments', 'enabled must be true, false, or null');
    }
    this.runtimeFaults.delete(current.id);
    this.store.save(engineRecords, {
      id: current.id,
      enabled,
      updatedAt: new Date().toISOString(),
    });
    return this.get(current.id, { fresh: true });
  }

  cachedModels(id) {
    const cached = this.modelCache.get(id);
    return cached ? { engine_id: id, source: cached.source, models: cached.models } : null;
  }

  async discoverModels(id, { fresh = false } = {}) {
    const engine = this.get(id);
    const now = Date.now();
    const cached = !fresh && this.modelCache.get(engine.id);
    if (cached && now - cached.at < MODEL_CACHE_TTL_MS) {
      return { engine_id: engine.id, source: cached.source, models: cached.models };
    }

    const dedupe = list => {
      const seen = new Set();
      const out = [];
      for (const item of list) {
        const modelId = typeof item === 'string' ? item.trim() : String(item?.id || '').trim();
        if (!modelId || seen.has(modelId)) continue;
        seen.add(modelId);
        out.push({
          id: modelId,
          name: typeof item === 'object' && item?.name ? String(item.name).trim() : modelId,
          ...(typeof item === 'object' && Array.isArray(item.efforts) && item.efforts.length ? { efforts: item.efforts } : {}),
          ...(typeof item === 'object' && Array.isArray(item.inputModalities) && item.inputModalities.length ? { inputModalities: item.inputModalities } : {}),
          ...(typeof item === 'object' && item?.isDefault ? { isDefault: true } : {}),
        });
      }
      return out;
    };

    const presetFallback = () => {
      const tiers = defaultEngineTiers(engine.id);
      return Object.values(tiers).map(t => ({ id: t.model, name: t.model, ...(t.effort ? { efforts: [t.effort] } : {}) }));
    };

    let source = 'catalog';
    let models = [];
    const md = engine.model_discovery || null;
    const buildEnv = () => {
      const env = { ...process.env };
      const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
      const extras = extraToolDirs();
      if (extras.length) env[pathKey] = [...extras, env[pathKey] || ''].filter(Boolean).join(delimiter);
      return env;
    };

    if (md?.kind === 'cli_tab_models' && engine.detected_path) {
      try {
        const cliArgs = Array.isArray(md.args) && md.args.length ? md.args.map(String) : ['models'];
        const { stdout } = await execFileAsync(engine.detected_path, cliArgs, {
          timeout: 12_000,
          maxBuffer: 512_000,
          windowsHide: true,
          env: buildEnv(),
        });
        const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
        const EFFORT_LABEL_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
        const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
        const grouped = new Map();
        for (const rawLine of String(stdout || '').split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || /^fetching\b/i.test(line)) continue;
          const parts = line.split(/\t+/);
          const rawId = (parts[0] || '').trim();
          if (!rawId || !/^[a-z0-9][a-z0-9._:/-]{1,120}$/i.test(rawId)) continue;
          const rawLabel = (parts[1] || rawId).trim();
          const isOrch = /orchestrator/i.test(rawId);
          const suffixMatch = !isOrch ? rawId.match(EFFORT_SUFFIX_RE) : null;
          const baseId = suffixMatch ? rawId.slice(0, -suffixMatch[0].length) : rawId;
          const baseName = suffixMatch ? rawLabel.replace(EFFORT_LABEL_RE, '').trim() : rawLabel;
          const effort = suffixMatch ? suffixMatch[1].toLowerCase() : null;
          if (!grouped.has(baseId)) {
            grouped.set(baseId, { id: baseId, name: baseName || baseId, efforts: new Set() });
          }
          if (effort) grouped.get(baseId).efforts.add(effort);
        }
        const parsed = [...grouped.values()].map(item => ({
          id: item.id,
          name: item.name,
          efforts: [...item.efforts].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)),
        }));
        if (parsed.length) {
          source = 'cli';
          models = dedupe(parsed);
        }
      } catch {}
    } else if (md?.kind === 'codex_app_server' || md?.kind === 'provider_catalog') {
      if (md?.kind === 'codex_app_server' && engine.detected_path) {
        try {
          const liveModels = await probeCodexAppServerModels({
            command: engine.detected_path,
            cwd: this.dataRoot,
            env: buildEnv(),
            timeoutMs: 12_000,
          });
          if (liveModels.length) {
            source = 'codex_app_server';
            models = dedupe(liveModels);
          }
        } catch {}
      }
      if (!models.length) {
        const connKind = md.connection_kind || 'api';
        const provider = md.provider || engine.model_provider || '';
        const fixedEfforts = Array.isArray(md.efforts) && md.efforts.length ? md.efforts : null;
        const defaultEfforts = Array.isArray(md.default_efforts) && md.default_efforts.length ? md.default_efforts : null;
        const fromCatalog = modelChoices(connKind, provider).map(m => ({
          id: m.id,
          name: m.name || m.id,
          efforts: fixedEfforts || (m.thinkingLevels || defaultEfforts || []).filter(l => l !== 'off'),
        }));
        const extras = Array.isArray(md.extra_models)
          ? md.extra_models.map(m => ({
              id: m.id,
              name: m.name || m.id,
              efforts: fixedEfforts || defaultEfforts || [],
            }))
          : [];
        models = dedupe([...fromCatalog, ...extras]);
      }
    } else if (md?.kind === 'cli_slash_models' || engine.protocol === 'acp') {
      const env = buildEnv();
      if (md?.kind === 'cli_slash_models' && engine.detected_path) {
        try {
          const cliArgs = Array.isArray(md.args) && md.args.length ? md.args.map(String) : ['models'];
          const { stdout } = await execFileAsync(engine.detected_path, cliArgs, {
            timeout: 12_000,
            maxBuffer: 1_024_000,
            windowsHide: true,
            env,
          });
          const parsed = [];
          for (const rawLine of String(stdout || '').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || /\s/.test(line) || !line.includes('/')) continue;
            if (!/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(line)) continue;
            parsed.push({ id: line, name: line });
          }
          if (parsed.length) {
            const prefixes = Array.isArray(md.preferred_prefixes) ? md.preferred_prefixes : [];
            if (prefixes.length) {
              const rank = s => {
                const idx = prefixes.findIndex(p => s.startsWith(p));
                return idx >= 0 ? idx : prefixes.length;
              };
              parsed.sort((a, b) => (rank(a.id) - rank(b.id)) || a.id.localeCompare(b.id));
            } else {
              parsed.sort((a, b) => a.id.localeCompare(b.id));
            }
            source = 'cli';
            models = dedupe(parsed);
          }
        } catch {}
      }

      if (!models.length && engine.detected_path && (engine.protocol === 'acp' || md?.acp_fallback)) {
        try {
          const acpModels = await probeAcpModels({
            command: engine.detected_path,
            args: engine.args?.length ? engine.args : ['acp'],
            cwd: this.dataRoot,
            env,
            timeoutMs: 12_000,
          });
          if (acpModels.length) {
            source = 'acp';
            models = dedupe(acpModels);
          }
        } catch {}
      }

      if (Array.isArray(md?.provider_catalogs) && md.provider_catalogs.length) {
        const catalogList = md.provider_catalogs.flatMap(pc => {
          const prefix = pc.prefix || '';
          const labelSuffix = pc.label ? ` (${pc.label})` : '';
          return modelChoices(pc.connection_kind || 'api', pc.provider || '').map(m => ({
            id: `${prefix}${m.id}`,
            name: `${m.name || m.id}${labelSuffix}`,
            efforts: (m.thinkingLevels || ['low', 'high', 'max']).filter(l => l !== 'off'),
          }));
        });
        if (models.length) {
          const effortMap = new Map(catalogList.map(m => [m.id, m.efforts]));
          models = models.map(m => (!m.efforts?.length && effortMap.has(m.id) ? { ...m, efforts: effortMap.get(m.id) } : m));
        } else if (catalogList.length) {
          source = 'catalog';
          models = dedupe(catalogList);
        }
      }
    }

    if (!models.length) {
      source = 'preset';
      models = dedupe(presetFallback());
    }
    this.modelCache.set(engine.id, { at: now, source, models });
    return { engine_id: engine.id, source, models };
  }

  listFiles(id) {
    this.get(id);
    return walkRelativeFiles(engineRootDir(this.dataRoot, id));
  }

  readFile(id, relPath) {
    this.get(id);
    const clean = validateEngineRelPath(relPath);
    const root = engineRootDir(this.dataRoot, id);
    const abs = resolve(root, clean);
    if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes engine folder');
    if (!existsSync(abs) || !statSync(abs).isFile()) reject('file_not_found', `Engine file not found: ${clean}`, 404);
    const content = readFileSync(abs, 'utf8');
    return { path: clean, content, size: Buffer.byteLength(content, 'utf8') };
  }

  writeFile(id, relPath, content) {
    this.get(id);
    const clean = validateEngineRelPath(relPath);
    if (typeof content !== 'string' || content.length > 512_000 || content.includes('\0')) {
      reject('invalid_content', 'Engine file must be UTF-8 text up to 512 KB');
    }
    const root = engineRootDir(this.dataRoot, id);
    const abs = resolve(root, clean);
    if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes engine folder');
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    return { path: clean, size: Buffer.byteLength(content, 'utf8') };
  }
}
