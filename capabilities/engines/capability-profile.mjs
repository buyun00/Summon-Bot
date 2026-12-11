import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { acpBridgeScriptPath, detectHostCommand, expandHomePath, extraToolDirs } from './service.mjs';
import { probeAcpCapabilities } from './acp-bridge.mjs';
import { supportsSearchSource } from '../services/web-search.mjs';
import { connectionModel } from '../../bot/src/agent/connections.mjs';
import { reject } from '../platform/contract.mjs';
import { readVisionCacheByKey, visionCacheKey } from '../shared/vision-cache.mjs';
import { generateFourQuadPng, parseFourQuadrantAnswer, pickCanaryQuad, quadMatches } from '../shared/vision-probe.mjs';

const MAX_HOST_TOOLS = 48;
const MAX_HOST_TOOL_NOTE_CHARS = 280;
const HOST_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
const WIN_EXEC_EXTS = new Set(['.exe', '.cmd', '.bat', '.com', '.ps1']);
const NON_EXEC_EXTS = new Set(['.rsa', '.pem', '.key', '.pub', '.ppk', '.p12', '.pfx', '.crt', '.cer', '.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.ini', '.env', '.log', '.cfg', '.conf']);

function isExecutableHostToolPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  let info;
  try {
    if (!existsSync(filePath)) return false;
    info = statSync(filePath);
    if (!info.isFile()) return false;
  } catch {
    return false;
  }
  const ext = extname(filePath).toLowerCase();
  if (NON_EXEC_EXTS.has(ext)) return false;
  if (process.platform === 'win32') {
    return WIN_EXEC_EXTS.has(ext);
  }
  return Boolean(info.mode & 0o111);
}
const SHELL_BUILTIN_OR_NOISE = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'foreach', 'in', 'do', 'done', 'while', 'until', 'case', 'esac',
  'function', 'return', 'exit', 'break', 'continue', 'try', 'catch', 'finally', 'switch', 'param', 'begin', 'process', 'end',
  'true', 'false', 'test', 'export', 'unset', 'local', 'declare', 'readonly', 'alias', 'source', 'eval', 'exec', 'nohup', 'time',
  'cd', 'pwd', 'pushd', 'popd', 'ls', 'll', 'la', 'dir', 'cat', 'type', 'echo', 'printf', 'write', 'read',
  'mkdir', 'md', 'rmdir', 'rd', 'rm', 'del', 'erase', 'cp', 'copy', 'xcopy', 'robocopy', 'mv', 'move', 'ren', 'rename', 'touch',
  'head', 'tail', 'grep', 'egrep', 'fgrep', 'find', 'findstr', 'sort', 'uniq', 'wc', 'cut', 'tr', 'sed', 'awk', 'xargs', 'tee',
  'more', 'less', 'diff', 'comm', 'fc', 'comp', 'tree', 'stat', 'file', 'basename', 'dirname', 'readlink', 'realpath', 'ln', 'chmod', 'chown',
  'sleep', 'timeout', 'wait', 'cls', 'clear', 'chcp', 'set', 'env', 'printenv', 'whoami', 'hostname', 'date', 'uname', 'id', 'uptime',
  'ps', 'kill', 'pkill', 'killall', 'tasklist', 'taskkill', 'netstat', 'ping', 'ipconfig', 'ifconfig', 'ss', 'lsof', 'systeminfo',
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe', 'sh', 'bash', 'zsh', 'dash', 'ksh',
  'where', 'where.exe', 'which', 'command', 'hash', 'start', 'open', 'xdg-open', 'explorer', 'explorer.exe',
  'attrib', 'icacls', 'reg', 'sc', 'wmic', 'net', 'choice', 'clip', 'subst', 'ver', 'vol', 'path', 'title', 'color', 'pause',
]);
const LOOKUP_COMMANDS = new Set(['where', 'where.exe', 'which', 'get-command', 'gcm']);
const SCRIPT_EXT_RE = /\.(?:m?js|cjs|ts|tsx|jsx|py|rb|pl|php|ps1|psm1|sh|bash|zsh|gd|lua|json|md|txt|ya?ml|toml|log)$/i;

function normalizeToolKey(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/i, '');
  if (!clean || !HOST_TOOL_NAME_RE.test(clean)) return '';
  return clean;
}

function splitShellSegments(rawShell) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < rawShell.length; i++) {
    const ch = rawShell[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < rawShell.length) {
        cur += ch + rawShell[++i];
      } else {
        if (ch === quote) quote = null;
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      if (ch === '|' && rawShell[i + 1] === '|') i++;
      continue;
    }
    if (ch === '&' && rawShell[i + 1] === '&') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function tokenizeSegmentHead(seg, maxTokens = 3) {
  const tokens = [];
  let i = 0;
  const n = seg.length;
  while (i < n && tokens.length < maxTokens) {
    while (i < n && /\s/.test(seg[i])) i++;
    if (i >= n) break;
    const ch = seg[i];
    if (ch === '#' || ch === '(' || ch === '{' || ch === '}' || ch === ')') break;
    if (ch === '&' && (i + 1 >= n || /\s/.test(seg[i + 1]))) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      let tok = '';
      while (i < n && seg[i] !== q) {
        if (seg[i] === '\\' && q === '"' && i + 1 < n) tok += seg[++i];
        else tok += seg[i];
        i++;
      }
      if (i < n && seg[i] === q) i++;
      tokens.push({ value: tok, quoted: true });
    } else {
      let tok = '';
      while (i < n && !/\s/.test(seg[i])) {
        tok += seg[i++];
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) && tokens.length === 0) continue;
      tokens.push({ value: tok, quoted: false });
    }
  }
  return tokens;
}

const LEGACY_BASELINE_BEST_FOR = new Set([
  '多模态（音视频/PDF/截图）解析、视觉文档/PPT/交互网页制作、跨文件复杂工程',
  '中大型源码读改、工程重构、构建排障与自动化脚本',
  '复杂架构梳理、精准源码修改与长文档综合',
  'X (Twitter) 原帖实时检索、实时热点查证与轻量工程开发',
  '多模型灵活切换的编码开发与日常脚本排查',
]);

function resolveEngineSkillDirs(engine) {
  const home = homedir();
  const seen = new Set();
  const dirs = [];
  const add = (rawDir, source) => {
    const abs = expandHomePath(rawDir);
    if (!abs) return;
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push({ dir: abs, source });
  };
  const declared = Array.isArray(engine?.skill_dirs) ? engine.skill_dirs : [];
  for (const rawDir of declared) {
    const lower = String(rawDir).toLowerCase();
    const source = lower.includes('.agents') ? 'agents' : (engine?.id || 'engine');
    add(rawDir, source);
  }
  add(join(home, '.agents', 'skills'), 'agents');
  return dirs;
}

function parseSkillFrontmatter(raw, fallbackName) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  let name = fallbackName;
  let summary = '';
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    const block = fm[1];
    const nameMatch = block.match(/^\s*name:\s*["']?([^"'\n]+)["']?\s*$/m);
    if (nameMatch?.[1]?.trim()) name = nameMatch[1].trim().slice(0, 64);
    const descMatch = block.match(/^\s*description:\s*["']?([^\n]+?)["']?\s*$/m);
    if (descMatch?.[1]?.trim() && !/^[>|]-?$/.test(descMatch[1].trim())) {
      summary = descMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 120);
    } else {
      const multiline = block.match(/^\s*description:\s*[>|]-?\n((?:[ \t]+.+\n?)+)/m);
      if (multiline?.[1]) {
        summary = multiline[1].replace(/\s+/g, ' ').trim().slice(0, 120);
      }
    }
  }
  if (!summary) {
    const body = fm ? text.slice(fm[0].length) : text;
    const firstLine = body.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && !l.startsWith('```'));
    if (firstLine) summary = firstLine.slice(0, 120);
  }
  return { name, summary };
}

export function scanSkillsDirectory(dirPath, source, maxSkills = 24) {
  const results = [];
  if (!dirPath || !existsSync(dirPath)) return results;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxSkills) break;
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillFile = join(dirPath, entry.name, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      try {
        const raw = readFileSync(skillFile, 'utf8').slice(0, 4096);
        const { name, summary } = parseSkillFrontmatter(raw, entry.name);
        results.push({ name, summary, source });
      } catch {}
    }
  } catch {}
  return results;
}

function scanMcpServersForEngine(engine) {
  const servers = new Set();
  const configs = Array.isArray(engine?.mcp_configs) ? engine.mcp_configs : [];
  for (const cfgEntry of configs) {
    const cfgPath = expandHomePath(cfgEntry?.path || '');
    if (!cfgPath || !existsSync(cfgPath)) continue;
    try {
      const format = String(cfgEntry?.format || '').toLowerCase();
      if (format === 'toml_mcp_servers' || cfgPath.toLowerCase().endsWith('.toml')) {
        const raw = readFileSync(cfgPath, 'utf8');
        for (const m of raw.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)) {
          if (m[1]) servers.add(m[1].trim().replace(/["']/g, ''));
        }
      } else if (format === 'json_mcpservers' || cfgPath.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
        const map = parsed?.mcpServers || parsed?.mcp_servers || {};
        for (const k of Object.keys(map)) servers.add(k);
      }
    } catch {}
  }
  return [...servers].sort((a, b) => a.localeCompare(b)).slice(0, 16);
}

function defaultConnectionProfile(conn, dataRoot = null) {
  const kind = String(conn?.kind || '').toLowerCase();
  const webStatus = supportsSearchSource(conn, 'web') ? 'unknown' : 'unsupported';
  const xStatus = supportsSearchSource(conn, 'x') ? 'unknown' : 'unsupported';
  let resolvedApi = conn?.api || '';
  let resolvedBaseUrl = conn?.baseUrl || '';
  let vision = null;
  try {
    const effective = connectionModel(conn, { visionStatus: null });
    resolvedApi = effective.api || resolvedApi;
    resolvedBaseUrl = effective.baseUrl || resolvedBaseUrl;
    if (dataRoot) {
      vision = readVisionCacheByKey(dataRoot, visionCacheKey(conn, effective.id, resolvedApi, resolvedBaseUrl));
    }
  } catch {}
  const modalities = vision?.status === 'supported' ? ['text', 'image'] : ['text'];
  return {
    provider: conn?.provider || kind || 'unknown',
    api: resolvedApi,
    model: conn?.model || '',
    native_tools: {
      web_search: { status: webStatus, checked_at: null },
      x_search: { status: xStatus, checked_at: null },
    },
    vision: vision ? { status: vision.status, checked_at: vision.checked_at || null } : { status: 'unprobed', checked_at: null },
    input_modalities: modalities,
  };
}

function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function capabilitiesMemoryPath(dataRoot) {
  return join(resolve(dataRoot), 'capabilities-memory.json');
}

function legacyCapabilityProfilePath(dataRoot) {
  return join(resolve(dataRoot), 'capabilities-profile.json');
}

function buildCapabilitySignature(next) {
  const engineSig = Object.entries(next.engines || {})
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}:${v.installed ? 1 : 0}:${v.available ? 1 : 0}:${(v.capabilities || []).join(',')}:${(v.input_modalities || []).join(',')}:${(v.skills || []).map(s => s.name).join(',')}:${(v.mcp_servers || []).join(',')}`)
    .join('|');
  const skillSig = (next.platform_skills || []).map(s => s.name).join(',');
  const hostSig = Object.entries(next.host_tools || {})
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}:${v.status}:${v.path || ''}`)
    .join('|');
  const discSig = (next.discovered_tools || []).map(t => `${t.id}:${t.path || ''}`).join(',');
  return `${engineSig}||${skillSig}||${hostSig}||${discSig}`;
}

export class CapabilityProfile {
  constructor(platform) {
    this.platform = platform;
    this.dataRoot = resolve(platform.dataRoot);
    this.filePath = capabilitiesMemoryPath(this.dataRoot);
    this.legacyFilePath = legacyCapabilityProfilePath(this.dataRoot);
    this.cache = null;
  }

  migrateLegacyIfNeeded() {
    if (existsSync(this.filePath) || !existsSync(this.legacyFilePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.legacyFilePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      const cleanedEngines = {};
      for (const [id, entry] of Object.entries(parsed.engines || {})) {
        if (!entry || typeof entry !== 'object') continue;
        const verifiedChecks = Array.isArray(entry.verified_checks) ? entry.verified_checks.slice(-12) : [];
        const hasInterview = verifiedChecks.some(c => c?.ok);
        const bestFor = typeof entry.best_for === 'string' && entry.best_for.trim() && !LEGACY_BASELINE_BEST_FOR.has(entry.best_for.trim())
          ? entry.best_for.trim().slice(0, 200)
          : '';
        cleanedEngines[id] = {
          probed_at: null,
          protocol: entry.protocol || 'bridge',
          runtime_shape: 'session',
          installed: Boolean(entry.installed),
          available: Boolean(entry.available),
          capabilities: [],
          input_modalities: ['text'],
          ...(hasInterview && bestFor ? { verified_best_for: bestFor, best_for: bestFor } : {}),
          ...(entry.acp_capabilities ? { acp_capabilities: entry.acp_capabilities } : {}),
          skills: [],
          mcp_servers: [],
          verified_checks: verifiedChecks,
        };
      }
      const migrated = {
        version: 2,
        updated_at: null,
        signature: '',
        engines: cleanedEngines,
        connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
        platform_skills: Array.isArray(parsed.platform_skills) ? parsed.platform_skills : [],
        host_tools: parsed.host_tools && typeof parsed.host_tools === 'object' ? parsed.host_tools : {},
        discovered_tools: [],
      };
      this.write(migrated);
      try { rmSync(this.legacyFilePath, { force: true }); } catch {}
      return this.cache;
    } catch {
      return null;
    }
  }

  read({ fresh = false } = {}) {
    if (this.cache && !fresh) return this.cache;
    if (!existsSync(this.filePath) && existsSync(this.legacyFilePath)) {
      const migrated = this.migrateLegacyIfNeeded();
      if (migrated) return migrated;
    }
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.cache = {
            version: 2,
            updated_at: parsed.updated_at || null,
            signature: parsed.signature || '',
            engines: parsed.engines && typeof parsed.engines === 'object' ? parsed.engines : {},
            connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
            platform_skills: Array.isArray(parsed.platform_skills) ? parsed.platform_skills : [],
            host_tools: parsed.host_tools && typeof parsed.host_tools === 'object' ? parsed.host_tools : {},
            discovered_tools: Array.isArray(parsed.discovered_tools) ? parsed.discovered_tools : [],
          };
          return this.cache;
        }
      } catch {}
    }
    this.cache = { version: 2, updated_at: null, signature: '', engines: {}, connections: {}, platform_skills: [], host_tools: {}, discovered_tools: [] };
    return this.cache;
  }

  write(profile) {
    const next = {
      version: 2,
      updated_at: new Date().toISOString(),
      engines: profile.engines || {},
      connections: profile.connections || {},
      platform_skills: profile.platform_skills || [],
      host_tools: profile.host_tools && typeof profile.host_tools === 'object' ? profile.host_tools : {},
      discovered_tools: Array.isArray(profile.discovered_tools) ? profile.discovered_tools : [],
    };
    next.signature = buildCapabilitySignature(next);
    this.platform.nerves?.suppressSelfWrite?.(this.filePath, 15_000);
    atomicWriteJson(this.filePath, next);
    this.cache = next;
    return next;
  }

  fingerprint() {
    return this.read().signature || '';
  }

  activeStandardModelForEngine(engineId) {
    try {
      const tiers = this.platform.models?.engineTiers?.(engineId);
      return tiers?.standard?.model || Object.values(tiers || {})[0]?.model || '';
    } catch {
      return '';
    }
  }

  resolveEffectiveModalities({ verifiedMods, verifiedModel, activeModel, protocolMods }) {
    const clean = list => [...new Set((Array.isArray(list) ? list : []).map(v => String(v || '').trim().toLowerCase()).filter(Boolean))];
    const verifiedFresh = Array.isArray(verifiedMods) && verifiedMods.length > 0
      && (!verifiedModel || !activeModel || verifiedModel === activeModel);
    if (verifiedFresh) {
      const out = clean(['text', ...verifiedMods]);
      return out.length ? out : ['text'];
    }
    const proto = clean(protocolMods);
    if (proto.length) return clean(['text', ...proto]);
    // Do NOT promote ACP transport_modalities directly to model input_modalities until model vision is verified!
    return ['text'];
  }

  probeEngineSync(engine) {
    const existing = this.read().engines?.[engine.id] || {};
    const skillMap = new Map();
    for (const { dir, source } of resolveEngineSkillDirs(engine)) {
      for (const skill of scanSkillsDirectory(dir, source)) {
        if (!skillMap.has(skill.name)) skillMap.set(skill.name, skill);
      }
    }
    const skills = [...skillMap.values()].slice(0, 24);
    // Replace objective probed state directly (never dead-union stale MCPs or fake baseline tags).
    const mcpServers = engine.installed ? scanMcpServersForEngine(engine) : [];
    const acpCaps = engine.protocol === 'acp' && engine.installed ? (existing.acp_capabilities || null) : null;
    const verifiedCaps = Array.isArray(existing.verified_capabilities) ? existing.verified_capabilities : [];
    const caps = new Set(verifiedCaps);
    if (acpCaps?.mcpCapabilities?.http || acpCaps?.mcpCapabilities?.sse) caps.add('mcp');

    const activeModel = this.activeStandardModelForEngine(engine.id);
    const verifiedMods = Array.isArray(existing.verified_modalities) ? existing.verified_modalities : [];
    const verifiedModel = typeof existing.verified_model === 'string' ? existing.verified_model : '';
    let protocolMods = Array.isArray(existing.protocol_modalities) ? existing.protocol_modalities : [];
    const cachedDisc = this.platform.engines?.cachedModels?.(engine.id);
    if (cachedDisc?.source === 'codex_app_server' && Array.isArray(cachedDisc.models) && cachedDisc.models.length) {
      const matched = (activeModel && cachedDisc.models.find(m => m.id === activeModel))
        || cachedDisc.models.find(m => m.isDefault)
        || cachedDisc.models[0];
      if (Array.isArray(matched?.inputModalities) && matched.inputModalities.length) {
        protocolMods = [...new Set(['text', ...matched.inputModalities])];
      }
    }
    const transportMods = [];
    if (acpCaps?.promptCapabilities?.image || acpCaps?.promptCapabilities?.audio) {
      transportMods.push('text');
      if (acpCaps.promptCapabilities.image) transportMods.push('image');
      if (acpCaps.promptCapabilities.audio) transportMods.push('audio');
    } else if (Array.isArray(existing.transport_modalities) && existing.transport_modalities.length && engine.protocol === 'acp' && engine.installed) {
      transportMods.push(...existing.transport_modalities);
    }
    const modalities = this.resolveEffectiveModalities({
      verifiedMods,
      verifiedModel,
      activeModel,
      protocolMods,
      transportMods,
    });
    const bestFor = typeof existing.verified_best_for === 'string' && existing.verified_best_for.trim()
      ? existing.verified_best_for.trim()
      : '';
    return {
      probed_at: new Date().toISOString(),
      protocol: engine.protocol || 'bridge',
      runtime_shape: engine.runtime_shape || 'session',
      installed: Boolean(engine.installed),
      available: Boolean(engine.available),
      ...(engine.detected_path ? { detected_path: engine.detected_path } : {}),
      capabilities: [...caps],
      input_modalities: modalities,
      ...(verifiedCaps.length ? { verified_capabilities: verifiedCaps } : {}),
      ...(verifiedMods.length ? { verified_modalities: verifiedMods } : {}),
      ...(verifiedModel ? { verified_model: verifiedModel } : {}),
      ...(protocolMods.length ? { protocol_modalities: protocolMods } : {}),
      ...(transportMods.length ? { transport_modalities: [...new Set(transportMods)] } : {}),
      ...(bestFor ? { verified_best_for: bestFor, best_for: bestFor } : {}),
      ...(acpCaps ? { acp_capabilities: acpCaps } : {}),
      skills,
      mcp_servers: mcpServers,
      verified_checks: Array.isArray(existing.verified_checks) ? existing.verified_checks.slice(-12) : [],
    };
  }

  async probeCodexEngineModalities(engine) {
    if (!engine || engine.model_discovery?.kind !== 'codex_app_server' || !engine.detected_path) return null;
    try {
      const discovered = await this.platform.engines.discoverModels(engine.id, { fresh: true });
      if (discovered?.source !== 'codex_app_server' || !Array.isArray(discovered.models) || !discovered.models.length) return null;
      const activeModel = this.activeStandardModelForEngine(engine.id);
      const matched = (activeModel && discovered.models.find(m => m.id === activeModel))
        || discovered.models.find(m => m.isDefault)
        || discovered.models[0];
      if (!Array.isArray(matched?.inputModalities) || !matched.inputModalities.length) return null;
      return [...new Set(['text', ...matched.inputModalities])];
    } catch {
      return null;
    }
  }

  async probeEngineVisionCanary(engineId, { timeoutMs = 45_000 } = {}) {
    let engine;
    try { engine = this.platform.engines.get(engineId, { fresh: true }); }
    catch { return { status: 'unknown', detail: `未找到工作引擎 ${engineId}` }; }
    if (!engine.installed || !engine.detected_path || !engine.script_ready) {
      return { status: 'unknown', detail: `工作引擎 ${engine.name} 尚未安装或不可用` };
    }
    const bridgeScript = engine.protocol === 'acp'
      ? (engine.script ? this.platform.engines.scriptPath(engine.id, engine.script) : acpBridgeScriptPath)
      : this.platform.engines.scriptPath(engine.id, engine.script);
    const activeModel = this.activeStandardModelForEngine(engine.id);
    const probeDir = join(this.dataRoot, 'capabilities', 'engine-probes');
    mkdirSync(probeDir, { recursive: true });

    const runOnce = async quad => {
      const pngPath = join(probeDir, `${engine.id}-${randomUUID().slice(0, 8)}.png`);
      const pngBuf = generateFourQuadPng(quad, 96);
      writeFileSync(pngPath, pngBuf);
      const env = { ...process.env };
      const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
      const extras = extraToolDirs();
      if (extras.length) env[pathKey] = [...extras, env[pathKey] || ''].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
      return new Promise(resolveProbe => {
        let settled = false;
        let resultText = '';
        let progressText = '';
        let outcomeError = '';
        let outcomeStatus = '';
        const child = spawn(process.execPath, [bridgeScript], {
          cwd: probeDir,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
        const finish = val => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { rl.close(); } catch {}
          try { child.stdin.end(); } catch {}
          try { child.kill(); } catch {}
          try { rmSync(pngPath, { force: true }); } catch {}
          resolveProbe(val);
        };
        const timer = setTimeout(() => finish({ ok: false, error: '引擎视觉金丝雀探测超时' }), timeoutMs);
        rl.on('line', line => {
          let msg;
          try { msg = JSON.parse(line); } catch { return; }
          const ev = msg?.summonEvent;
          if (!ev) return;
          if (ev.type === 'result' && typeof ev.text === 'string') resultText = ev.text;
          else if (ev.type === 'progress' && typeof ev.text === 'string') progressText += `\n${ev.text}`;
          else if (ev.type === 'outcome') {
            outcomeStatus = ev.status || '';
            outcomeError = ev.error || '';
            finish({ ok: outcomeStatus === 'completed', text: (resultText || progressText).trim(), error: outcomeError });
          }
        });
        child.once('error', err => finish({ ok: false, error: err.message }));
        child.once('close', () => finish({ ok: Boolean(resultText), text: (resultText || progressText).trim(), error: outcomeError || '引擎进程提前退出' }));
        const prompt = [
          'This is an automated read-only vision capability probe. Do NOT modify any files.',
          `Inspect the attached/provided image file "canary.png" (${pngPath}).`,
          'It is a 2x2 grid of 4 solid colored squares (top_left, top_right, bottom_left, bottom_right), each using a distinct color from: red, blue, green, yellow, black.',
          'Reply ONLY with: top_left=<color> top_right=<color> bottom_left=<color> bottom_right=<color>',
        ].join('\n');
        const isAcp = engine.protocol === 'acp';
        const startPayload = {
          ...(isAcp ? {
            engineId: engine.id,
            engineName: engine.name || engine.id,
            command: engine.command || engine.detected_path,
            acpArgs: Array.isArray(engine.args) && engine.args.length ? engine.args.map(String) : ['acp'],
          } : {
            extraArgs: Array.isArray(engine.args) ? engine.args.map(String) : [],
          }),
          executable: engine.detected_path,
          cwd: probeDir,
          text: prompt,
          ...(activeModel ? { model: activeModel } : {}),
          effort: 'low',
          sandbox: 'read-only',
          approvalPolicy: 'never',
          session_resources_dir: probeDir,
          materialized_resources: [{
            id: 'vision-canary',
            name: 'canary.png',
            mimeType: 'image/png',
            media_kind: 'image',
            size: pngBuf.length,
            host_path: pngPath,
          }],
        };
        try {
          child.stdin.write(JSON.stringify({ summonStart: startPayload }) + '\n');
        } catch (err) {
          finish({ ok: false, error: err.message });
        }
      });
    };

    const firstPick = pickCanaryQuad('');
    const first = await runOnce(firstPick.quad);
    if (!first.ok && !first.text) {
      return { status: 'unknown', model: activeModel, detail: first.error || '工作引擎探测调用失败' };
    }
    const p1 = parseFourQuadrantAnswer(first.text);
    const persistResult = (supported, detail) => {
      const existing = this.read().engines?.[engine.id] || {};
      const existingNonImage = (Array.isArray(existing.verified_modalities) ? existing.verified_modalities : [])
        .filter(m => m && m !== 'image' && m !== 'text');
      const nextMods = supported ? ['text', 'image', ...existingNonImage] : ['text', ...existingNonImage];
      this.recordVerifiedEngineCheck(engine.id, {
        input_modalities: nextMods,
        verified_model: activeModel || undefined,
        check: { capability: 'vision_canary', ok: supported, ...(activeModel ? { model: activeModel } : {}) },
      });
      return { status: supported ? 'supported' : 'unsupported', model: activeModel, input_modalities: nextMods, detail };
    };
    if (quadMatches(p1, firstPick.quad)) {
      return persistResult(true, '端到端视觉四色格实测通过');
    }
    if (p1.refusal) {
      return persistResult(false, '引擎明确表示不支持看图');
    }
    const secondPick = pickCanaryQuad(firstPick.sig);
    const second = await runOnce(secondPick.quad);
    if (!second.ok && !second.text) {
      return { status: 'unknown', model: activeModel, detail: second.error || '工作引擎视觉复测失败' };
    }
    const p2 = parseFourQuadrantAnswer(second.text);
    if (quadMatches(p2, secondPick.quad)) {
      return persistResult(true, '端到端视觉四色格复测通过');
    }
    return persistResult(false, '连续两次端到端视觉四色格校验均未识别出图像内容');
  }

  async probeAcpEngineCapabilities(engine) {
    if (!engine || engine.protocol !== 'acp' || !engine.detected_path) return null;
    try {
      const env = { ...process.env };
      const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
      const extras = extraToolDirs();
      if (extras.length) env[pathKey] = [...extras, env[pathKey] || ''].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
      const caps = await probeAcpCapabilities({
        command: engine.detected_path,
        args: engine.args?.length ? engine.args : ['acp'],
        cwd: this.dataRoot,
        env,
        timeoutMs: 8_000,
      });
      return caps;
    } catch {
      return null;
    }
  }

  refreshConnections({ write = true } = {}) {
    const current = this.read();
    let catalog;
    try { catalog = this.platform.models.catalog(); } catch { return current; }
    const nextConns = {};
    for (const conn of (catalog.connections || [])) {
      const prev = current.connections?.[conn.id];
      const base = defaultConnectionProfile(conn, this.dataRoot);
      const mergedTools = { ...base.native_tools };
      if (prev?.native_tools && typeof prev.native_tools === 'object') {
        for (const toolName of ['web_search', 'x_search']) {
          const prevTool = prev.native_tools[toolName];
          const sameModel = !prevTool?.model || !base.model || prevTool.model === base.model;
          if (prevTool && sameModel && prev.provider === base.provider && prev.api === base.api && prev.model === base.model) {
            mergedTools[toolName] = prevTool;
          }
        }
      }
      nextConns[conn.id] = {
        ...base,
        native_tools: mergedTools,
        configured: this.platform.models.isConfigured(conn),
      };
    }
    const updated = { ...current, connections: nextConns };
    return write ? this.write(updated) : updated;
  }

  probeEngine(engineId, { write = true } = {}) {
    let engine;
    try { engine = this.platform.engines.get(engineId, { fresh: true }); }
    catch { return null; }
    const current = this.read();
    const entry = this.probeEngineSync(engine);
    const updated = {
      ...current,
      engines: { ...current.engines, [engine.id]: entry },
      platform_skills: scanSkillsDirectory(join(this.dataRoot, 'skills'), 'summon'),
    };
    const saved = write ? this.write(updated) : updated;
    // Fire async Codex app-server protocol discovery if applicable
    if (engine.model_discovery?.kind === 'codex_app_server' && engine.detected_path) {
      void this.probeCodexEngineModalities(engine).then(protoMods => {
        if (!protoMods) return;
        this.recordProtocolModalities(engine.id, { protocol_modalities: protoMods });
      }).catch(() => {});
    }
    // Fire async ACP handshake probe if applicable without blocking callers
    if (engine.protocol === 'acp' && engine.detected_path) {
      void this.probeAcpEngineCapabilities(engine).then(acpCaps => {
        if (!acpCaps) return;
        const latest = this.read().engines?.[engine.id] || entry;
        const transportMods = ['text'];
        if (acpCaps.promptCapabilities?.image) transportMods.push('image');
        if (acpCaps.promptCapabilities?.audio) transportMods.push('audio');
        const baseCaps = (Array.isArray(latest.verified_capabilities) ? latest.verified_capabilities : [])
          .filter(c => c !== 'mcp');
        const caps = new Set(baseCaps);
        if (acpCaps.mcpCapabilities?.http || acpCaps.mcpCapabilities?.sse) caps.add('mcp');
        this.recordProtocolModalities(engine.id, {
          capabilities: [...caps],
          transport_modalities: transportMods,
          acp_capabilities: acpCaps,
        });
      }).catch(() => {});
    }
    return saved.engines[engine.id];
  }

  recordProtocolModalities(engineId, patch = {}) {
    if (!engineId) return null;
    const current = this.read();
    const prev = current.engines?.[engineId] || { capabilities: [], input_modalities: ['text'], skills: [], mcp_servers: [], verified_checks: [] };
    const protocolMods = Array.isArray(patch.protocol_modalities) ? [...new Set(patch.protocol_modalities)] : (prev.protocol_modalities || []);
    const transportMods = Array.isArray(patch.transport_modalities) ? [...new Set(patch.transport_modalities)] : (prev.transport_modalities || []);
    const activeModel = this.activeStandardModelForEngine(engineId);
    const effectiveMods = this.resolveEffectiveModalities({
      verifiedMods: prev.verified_modalities,
      verifiedModel: prev.verified_model || '',
      activeModel,
      protocolMods,
      transportMods,
    });
    const nextEntry = {
      ...prev,
      ...(Array.isArray(patch.capabilities) ? { capabilities: [...new Set(patch.capabilities)] } : {}),
      ...(protocolMods.length ? { protocol_modalities: protocolMods } : {}),
      ...(transportMods.length ? { transport_modalities: transportMods } : {}),
      ...(patch.acp_capabilities ? { acp_capabilities: patch.acp_capabilities } : {}),
      input_modalities: effectiveMods,
      probed_at: new Date().toISOString(),
    };
    current.engines[engineId] = nextEntry;
    this.write(current);
    return nextEntry;
  }

  probeAll({ write = true, discoveredTools = null } = {}) {
    const current = this.read();
    const engines = {};
    const list = this.platform.engines?.list?.({ fresh: false }) || [];
    for (const eng of list) {
      engines[eng.id] = this.probeEngineSync(eng);
    }
    const platformSkills = scanSkillsDirectory(join(this.dataRoot, 'skills'), 'summon');
    const withConns = this.refreshConnections({ write: false });
    const next = {
      ...withConns,
      engines,
      platform_skills: platformSkills,
      discovered_tools: Array.isArray(discoveredTools) ? discoveredTools : (current.discovered_tools || []),
    };
    const saved = write ? this.write(next) : next;
    if (write) {
      for (const eng of list) {
        if (eng.model_discovery?.kind === 'codex_app_server' && eng.detected_path && eng.available) {
          void this.probeCodexEngineModalities(eng).then(protoMods => {
            if (protoMods) this.recordProtocolModalities(eng.id, { protocol_modalities: protoMods });
          }).catch(() => {});
        }
      }
    }
    return saved;
  }

  setDiscoveredTools(tools = []) {
    const current = this.read();
    const clean = Array.isArray(tools)
      ? tools
          .filter(item => item && typeof item === 'object' && item.id)
          .slice(0, 32)
          .map(item => ({
            id: String(item.id).slice(0, 64),
            name: String(item.name || item.id).slice(0, 80),
            runtime_shape: 'discovered',
            ...(item.path ? { path: String(item.path).slice(0, 320) } : {}),
            ...(item.category ? { category: String(item.category).slice(0, 32) } : {}),
            ...(item.note ? { note: String(item.note).slice(0, 160) } : {}),
            ...(Array.isArray(item.watch_paths) && item.watch_paths.length ? { watch_paths: item.watch_paths } : {}),
          }))
      : [];
    return this.write({ ...current, discovered_tools: clean });
  }

  discoveredTools() {
    return this.read().discovered_tools || [];
  }

  markConnectionNativeTool(connectionId, toolName, { status, error_code = null, model = null } = {}) {
    if (!connectionId || !['web_search', 'x_search'].includes(toolName)) return null;
    const current = this.refreshConnections({ write: false });
    const entry = current.connections?.[connectionId] || {
      provider: 'unknown', api: '', model: '', native_tools: {}, input_modalities: ['text'],
    };
    const boundModel = String(model || entry.model || '').slice(0, 120);
    entry.native_tools = {
      ...(entry.native_tools || {}),
      [toolName]: {
        status: ['supported', 'unsupported', 'unknown'].includes(status) ? status : 'unknown',
        checked_at: new Date().toISOString(),
        ...(boundModel ? { model: boundModel } : {}),
        ...(error_code ? { error_code: String(error_code).slice(0, 80) } : {}),
      },
    };
    current.connections[connectionId] = entry;
    this.write(current);
    return entry;
  }

  recordVerifiedEngineCheck(engineId, patch = {}) {
    if (!engineId) return null;
    const current = this.read();
    const prev = current.engines?.[engineId] || { capabilities: [], input_modalities: ['text'], skills: [], mcp_servers: [], verified_checks: [] };
    const verifiedChecks = Array.isArray(prev.verified_checks) ? [...prev.verified_checks] : [];
    if (patch.check && typeof patch.check === 'object' && patch.check.capability) {
      verifiedChecks.push({
        capability: String(patch.check.capability).slice(0, 64),
        ok: Boolean(patch.check.ok),
        ...(patch.check.model ? { model: String(patch.check.model).slice(0, 120) } : {}),
        at: new Date().toISOString(),
      });
    }
    const cleanCaps = Array.isArray(patch.capabilities)
      ? [...new Set(patch.capabilities.map(v => String(v || '').trim()).filter(Boolean))]
      : null;
    const cleanMods = Array.isArray(patch.input_modalities)
      ? [...new Set(patch.input_modalities.map(v => String(v || '').trim()).filter(Boolean))]
      : null;
    const cleanBestFor = typeof patch.best_for === 'string' ? patch.best_for.trim().slice(0, 200) : null;
    const verifiedModel = typeof patch.verified_model === 'string' && patch.verified_model.trim()
      ? patch.verified_model.trim().slice(0, 120)
      : (cleanMods !== null ? this.activeStandardModelForEngine(engineId) : prev.verified_model || '');
    const nextEntry = {
      ...prev,
      ...(cleanCaps !== null ? { capabilities: cleanCaps, verified_capabilities: cleanCaps } : {}),
      ...(cleanMods !== null ? { input_modalities: cleanMods.length ? cleanMods : ['text'], verified_modalities: cleanMods } : {}),
      ...(verifiedModel ? { verified_model: verifiedModel } : {}),
      ...(cleanBestFor !== null ? { best_for: cleanBestFor, verified_best_for: cleanBestFor } : {}),
      ...(Array.isArray(patch.mcp_servers) ? { mcp_servers: [...new Set(patch.mcp_servers.map(String))] } : {}),
      ...(patch.acp_capabilities ? { acp_capabilities: patch.acp_capabilities } : {}),
      verified_checks: verifiedChecks.slice(-12),
      probed_at: new Date().toISOString(),
    };
    current.engines[engineId] = nextEntry;
    this.write(current);
    return nextEntry;
  }

  engineSummary(engineId) {
    let profile = this.read();
    if (!profile.engines?.[engineId]) {
      this.probeEngine(engineId, { write: true });
      profile = this.read();
    }
    const item = profile.engines?.[engineId];
    if (!item) return null;
    return {
      capabilities: (item.capabilities || []).slice(0, 8),
      input_modalities: (item.input_modalities || ['text']).slice(0, 6),
      ...(Array.isArray(item.transport_modalities) && item.transport_modalities.length ? { transport_modalities: item.transport_modalities.slice(0, 6) } : {}),
      best_for: item.best_for || '',
      skills: (item.skills || []).slice(0, 6).map(s => s.name),
      mcp_servers: (item.mcp_servers || []).slice(0, 8),
    };
  }

  recordHostTool({ name, path = '', version = '', status = 'available', note = '', source = 'bot_recorded' } = {}) {
    const strict = source !== 'auto_exec';
    const key = normalizeToolKey(name);
    if (!key) {
      if (strict) reject('invalid_arguments', `无效的本机工具名：${JSON.stringify(name)}`);
      return null;
    }
    const current = this.read();
    const registeredEngineIds = new Set([
      ...Object.keys(current.engines || {}).map(k => k.toLowerCase()),
      ...((this.platform?.engines?.list?.({ fresh: false }) || []).map(e => String(e.id || '').toLowerCase())),
    ]);
    if (registeredEngineIds.has(key)) {
      if (strict) {
        reject('invalid_arguments', `「${key}」已是已注册的工作引擎，请使用 engine_id 更新引擎能力档案，不要重复记入 host_tools`);
      }
      return null;
    }
    const tools = { ...(current.host_tools || {}) };
    const cleanStatus = ['available', 'missing', 'remove'].includes(status) ? status : 'available';
    if (cleanStatus === 'remove') {
      if (!tools[key]) return { name: key, status: 'removed', unchanged: true };
      delete tools[key];
      this.write({ ...current, host_tools: tools });
      return { name: key, status: 'removed' };
    }
    const prev = tools[key] || null;
    let resolvedPath = typeof path === 'string' ? path.trim().slice(0, 320) : '';
    if (cleanStatus === 'available') {
      if (resolvedPath) {
        if (!isExecutableHostToolPath(resolvedPath)) {
          if (strict) {
            reject('invalid_arguments', `路径「${resolvedPath}」不是有效的可执行命令（host_tools 仅记录真实本机 CLI，严禁记入私钥/配置文件/文档；服务器配置或凭据请存知识库或凭据保险箱）`);
          }
          return null;
        }
      } else {
        resolvedPath = detectHostCommand(name) || detectHostCommand(key) || '';
        if (resolvedPath && !isExecutableHostToolPath(resolvedPath)) resolvedPath = '';
      }
      if (!resolvedPath) {
        if (strict) reject('invalid_arguments', `未在本机找到可执行命令「${name}」，请提供真实可执行路径或将 tool_status 设为 "missing"`);
        return null;
      }
    } else {
      resolvedPath = '';
    }
    const cleanVersion = typeof version === 'string' ? version.trim().slice(0, 80) : '';
    const rawNote = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim() : '';
    if (strict && rawNote.length > MAX_HOST_TOOL_NOTE_CHARS) {
      reject(
        'tool_note_too_long',
        `本机工具「${key}」备注长度 ${rawNote.length} 字，超过上限 ${MAX_HOST_TOOL_NOTE_CHARS} 字（禁止静默截断）。请精炼为 1 句用法要点，完整手册请落知识库。`,
      );
    }
    const cleanNote = rawNote.slice(0, MAX_HOST_TOOL_NOTE_CHARS);
    // For passive auto_exec observations, never downgrade or rewrite an already-known valid entry with same path
    if (source === 'auto_exec' && prev && prev.status === 'available' && prev.path === resolvedPath) {
      return prev;
    }
    const nextEntry = {
      name: key,
      status: cleanStatus,
      ...(resolvedPath ? { path: resolvedPath } : {}),
      ...(cleanVersion || (source === 'auto_exec' && prev?.version) ? { version: cleanVersion || prev.version } : {}),
      ...(cleanNote || (source === 'auto_exec' && prev?.note) ? { note: cleanNote || prev.note } : {}),
      source: source === 'auto_exec' && prev?.source === 'bot_recorded' ? 'bot_recorded' : source,
      verified_at: new Date().toISOString(),
    };
    const same = prev
      && prev.status === nextEntry.status
      && (prev.path || '') === (nextEntry.path || '')
      && (prev.version || '') === (nextEntry.version || '')
      && (prev.note || '') === (nextEntry.note || '');
    if (same) return prev;
    tools[key] = nextEntry;
    const entries = Object.entries(tools);
    if (entries.length > MAX_HOST_TOOLS) {
      entries.sort((a, b) => String(b[1]?.verified_at || '').localeCompare(String(a[1]?.verified_at || '')));
      for (const [oldKey] of entries.slice(MAX_HOST_TOOLS)) delete tools[oldKey];
    }
    this.write({ ...current, host_tools: tools });
    return nextEntry;
  }

  observeShellCommand(shellText) {
    if (typeof shellText !== 'string' || !shellText.trim()) return [];
    const profile = this.read();
    const engineIds = new Set(Object.keys(profile.engines || {}).map(k => k.toLowerCase()));
    const recorded = [];
    const seen = new Set();
    const dataRootLower = this.dataRoot.toLowerCase();

    const tryRecordToken = (rawToken, isExplicitPath) => {
      if (!rawToken || seen.has(rawToken)) return;
      seen.add(rawToken);
      if (isExplicitPath) {
        if (SCRIPT_EXT_RE.test(rawToken)) return;
        const resolved = resolve(rawToken);
        const low = resolved.toLowerCase();
        if (low.startsWith(dataRootLower) || /[\\/](?:tmp|temp|_verify)[\\/]/i.test(resolved)) return;
        try {
          if (!existsSync(resolved) || !statSync(resolved).isFile()) return;
        } catch {
          return;
        }
        const stem = basename(resolved, extname(resolved));
        const key = normalizeToolKey(stem);
        if (!key || SHELL_BUILTIN_OR_NOISE.has(key) || engineIds.has(key)) return;
        const entry = this.recordHostTool({ name: key, path: resolved, status: 'available', source: 'auto_exec' });
        if (entry) recorded.push(entry);
        return;
      }
      const lower = rawToken.toLowerCase();
      if (lower.startsWith('$') || lower.startsWith('-') || lower.startsWith('.') || SCRIPT_EXT_RE.test(lower)) return;
      if (/^[a-z]+-[a-z]+$/i.test(rawToken)) return; // PowerShell Verb-Noun cmdlets
      const key = normalizeToolKey(lower);
      if (!key || SHELL_BUILTIN_OR_NOISE.has(key) || SHELL_BUILTIN_OR_NOISE.has(lower) || engineIds.has(key)) return;
      const detected = detectHostCommand(rawToken);
      if (!detected) return;
      if (detected.toLowerCase().startsWith(dataRootLower)) return;
      const entry = this.recordHostTool({ name: key, path: detected, status: 'available', source: 'auto_exec' });
      if (entry) recorded.push(entry);
    };

    for (const seg of splitShellSegments(shellText)) {
      const tokens = tokenizeSegmentHead(seg, 3);
      if (!tokens.length) continue;
      const first = tokens[0].value;
      const firstLower = first.toLowerCase();
      if (LOOKUP_COMMANDS.has(firstLower)) {
        const target = tokens.slice(1).find(t => t.value && !t.value.startsWith('-'))?.value;
        if (target) tryRecordToken(target, target.includes('/') || target.includes('\\'));
        continue;
      }
      const isPath = first.includes('/') || first.includes('\\');
      tryRecordToken(first, isPath);
    }
    return recorded;
  }

  knownHostTools() {
    const current = this.read();
    const tools = current.host_tools || {};
    const out = {};
    let dirty = false;
    const pruned = { ...tools };
    for (const [key, item] of Object.entries(tools)) {
      if (!item || typeof item !== 'object') continue;
      if (item.status === 'available' && item.path) {
        let ok = false;
        try { ok = existsSync(item.path) && statSync(item.path).isFile(); } catch {}
        if (!ok) {
          delete pruned[key];
          dirty = true;
          continue;
        }
        const meta = [item.version, item.note].filter(Boolean).join('; ');
        out[key] = meta ? `${item.path} (${meta})` : item.path;
      } else if (item.status === 'missing') {
        out[key] = item.note ? `missing (${item.note})` : 'missing';
      }
    }
    if (dirty) {
      try { this.write({ ...current, host_tools: pruned }); } catch {}
    }
    return out;
  }

  connectionSupportsSearch(conn, source = 'web') {
    if (!conn || !supportsSearchSource(conn, source)) return false;
    const toolKey = source === 'x' ? 'x_search' : 'web_search';
    const profile = this.refreshConnections({ write: false });
    const cached = profile.connections?.[conn.id]?.native_tools?.[toolKey];
    if (cached?.status === 'unsupported') {
      if (!cached.model || !conn.model || cached.model === conn.model) return false;
    }
    return true;
  }

  hostSearchCapabilities() {
    const profile = this.refreshConnections({ write: false });
    const conns = Object.entries(profile.connections || {}).filter(([, c]) => c.configured !== false);
    const webCapable = conns.some(([, c]) => c.native_tools?.web_search?.status !== 'unsupported');
    const xCapable = conns.some(([, c]) => c.native_tools?.x_search?.status !== 'unsupported');
    return {
      web_search: webCapable,
      x_search: xCapable,
    };
  }

  hostCapabilities() {
    const search = this.hostSearchCapabilities();
    const knownTools = this.knownHostTools();
    return {
      ...search,
      ...(Object.keys(knownTools).length ? { known_tools: knownTools } : {}),
    };
  }

  compactCapabilityMap(platform = this.platform) {
    let profile = this.read();
    if (!profile.updated_at) profile = this.probeAll({ write: true });
    const enabledEngines = platform.workEngines?.() || [];
    const engines = enabledEngines.map(eng => {
      const p = profile.engines?.[eng.id] || this.probeEngineSync(eng);
      return {
        id: eng.id,
        runtime_shape: eng.runtime_shape || 'session',
        ...(p.capabilities?.length ? { capabilities: p.capabilities.slice(0, 6) } : {}),
        modalities: (p.input_modalities || ['text']).slice(0, 5),
        ...(p.best_for ? { best_for: p.best_for.slice(0, 90) } : {}),
        ...(p.skills?.length ? { skills: p.skills.slice(0, 5).map(s => s.name) } : {}),
        ...(p.mcp_servers?.length ? { mcp_servers: p.mcp_servers.slice(0, 5) } : {}),
      };
    });
    return {
      host_search: this.hostSearchCapabilities(),
      engines,
      ...(profile.discovered_tools?.length ? { discovered_tools: profile.discovered_tools.slice(0, 8).map(t => ({ id: t.id, name: t.name, runtime_shape: 'discovered' })) } : {}),
    };
  }
}
