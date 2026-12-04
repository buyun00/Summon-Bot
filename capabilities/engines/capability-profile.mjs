import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { detectHostCommand, extraToolDirs } from './service.mjs';
import { probeAcpCapabilities } from './acp-bridge.mjs';

const MAX_HOST_TOOLS = 48;
const HOST_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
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

const ENGINE_BASELINES = Object.freeze({
  agy: {
    capabilities: ['coding', 'multi_file_refactor', 'browser_automation', 'visual_docs', 'pdf_video_audio'],
    input_modalities: ['text', 'image', 'pdf', 'audio', 'video'],
    best_for: '多模态（音视频/PDF/截图）解析、视觉文档/PPT/交互网页制作、跨文件复杂工程',
  },
  codex: {
    capabilities: ['coding', 'multi_file_refactor', 'shell_automation', 'testing', 'long_horizon_engineering'],
    input_modalities: ['text', 'image'],
    best_for: '中大型源码读改、工程重构、构建排障与自动化脚本',
  },
  'claude-code': {
    capabilities: ['coding', 'architecture_review', 'multi_file_refactor', 'doc_synthesis'],
    input_modalities: ['text', 'image', 'pdf'],
    best_for: '复杂架构梳理、精准源码修改与长文档综合',
  },
  'grok-build': {
    capabilities: ['x_search', 'web_search', 'coding', 'realtime_research'],
    input_modalities: ['text', 'image'],
    best_for: 'X (Twitter) 原帖实时检索、实时热点查证与轻量工程开发',
  },
  opencode: {
    capabilities: ['coding', 'multi_model_acp', 'shell_automation'],
    input_modalities: ['text', 'image'],
    best_for: '多模型灵活切换的编码开发与日常脚本排查',
  },
});

const ENGINE_SKILL_DIRS = engineId => {
  const home = homedir();
  switch (engineId) {
    case 'codex':
      return [
        { dir: join(home, '.codex', 'skills'), source: 'codex' },
        { dir: join(home, '.agents', 'skills'), source: 'agents' },
      ];
    case 'claude-code':
      return [
        { dir: join(home, '.claude', 'skills'), source: 'claude' },
        { dir: join(home, '.agents', 'skills'), source: 'agents' },
      ];
    case 'agy':
      return [
        { dir: join(home, '.gemini', 'antigravity', 'skills'), source: 'agy' },
        { dir: join(home, '.agents', 'skills'), source: 'agents' },
      ];
    case 'grok-build':
      return [
        { dir: join(home, '.grok', 'skills'), source: 'grok' },
        { dir: join(home, '.agents', 'skills'), source: 'agents' },
      ];
    default:
      return [{ dir: join(home, '.agents', 'skills'), source: 'agents' }];
  }
};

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

function scanMcpServersForEngine(engineId) {
  const home = homedir();
  const servers = new Set();
  try {
    if (engineId === 'codex') {
      const cfg = join(home, '.codex', 'config.toml');
      if (existsSync(cfg)) {
        const raw = readFileSync(cfg, 'utf8');
        for (const m of raw.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)) {
          if (m[1]) servers.add(m[1].trim().replace(/["']/g, ''));
        }
      }
    } else if (engineId === 'claude-code') {
      const cfg = join(home, '.claude', 'settings.json');
      if (existsSync(cfg)) {
        const parsed = JSON.parse(readFileSync(cfg, 'utf8'));
        for (const k of Object.keys(parsed?.mcpServers || {})) servers.add(k);
      }
    }
  } catch {}
  return [...servers].slice(0, 16);
}

function defaultConnectionProfile(conn) {
  const provider = String(conn?.provider || '').toLowerCase();
  const api = String(conn?.api || '').toLowerCase();
  const kind = String(conn?.kind || '').toLowerCase();
  const isGrok = kind === 'grok' || provider === 'xai' || /grok\.com|api\.x\.ai/i.test(conn?.baseUrl || '');
  const isOpenAI = (kind === 'api' && provider === 'openai' && api === 'openai-responses') || /api\.openai\.com/i.test(conn?.baseUrl || '');
  const isAnthropic = provider === 'anthropic' || api === 'anthropic-messages';
  const isGemini = provider === 'google' || provider === 'gemini' || /generativelanguage\.googleapis\.com/i.test(conn?.baseUrl || '');
  const webStatus = (isGrok || isOpenAI || isAnthropic || isGemini) ? 'unknown' : 'unsupported';
  const xStatus = isGrok ? 'unknown' : 'unsupported';
  const modalities = ['text'];
  if (isOpenAI || isAnthropic || isGrok || isGemini || kind === 'codex') modalities.push('image');
  if (isGemini) modalities.push('pdf', 'audio', 'video');
  if (isAnthropic) modalities.push('pdf');
  return {
    provider: conn?.provider || kind || 'unknown',
    api: conn?.api || '',
    model: conn?.model || '',
    native_tools: {
      web_search: { status: webStatus, checked_at: null },
      x_search: { status: xStatus, checked_at: null },
    },
    input_modalities: modalities,
  };
}

function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function capabilityProfilePath(dataRoot) {
  return join(resolve(dataRoot), 'capabilities-profile.json');
}

export class CapabilityProfile {
  constructor(platform) {
    this.platform = platform;
    this.dataRoot = resolve(platform.dataRoot);
    this.filePath = capabilityProfilePath(this.dataRoot);
    this.cache = null;
  }

  read({ fresh = false } = {}) {
    if (this.cache && !fresh) return this.cache;
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.cache = {
            version: 1,
            updated_at: parsed.updated_at || null,
            fingerprint: parsed.fingerprint || '',
            engines: parsed.engines && typeof parsed.engines === 'object' ? parsed.engines : {},
            connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
            platform_skills: Array.isArray(parsed.platform_skills) ? parsed.platform_skills : [],
            host_tools: parsed.host_tools && typeof parsed.host_tools === 'object' ? parsed.host_tools : {},
          };
          return this.cache;
        }
      } catch {}
    }
    this.cache = { version: 1, updated_at: null, fingerprint: '', engines: {}, connections: {}, platform_skills: [], host_tools: {} };
    return this.cache;
  }

  write(profile) {
    const next = {
      version: 1,
      updated_at: new Date().toISOString(),
      engines: profile.engines || {},
      connections: profile.connections || {},
      platform_skills: profile.platform_skills || [],
      host_tools: profile.host_tools && typeof profile.host_tools === 'object' ? profile.host_tools : {},
    };
    next.fingerprint = createHash('sha1').update(JSON.stringify({
      engines: Object.fromEntries(Object.entries(next.engines).map(([k, v]) => [k, {
        capabilities: v.capabilities,
        input_modalities: v.input_modalities,
        skills: (v.skills || []).map(s => s.name),
        mcp_servers: v.mcp_servers || [],
      }])),
      platform_skills: next.platform_skills.map(s => s.name),
      host_tools: Object.fromEntries(Object.entries(next.host_tools).map(([k, v]) => [k, [v.status, v.path || '', v.version || '']])),
    })).digest('hex').slice(0, 16);
    this.platform.nerves?.suppressSelfWrite?.(this.filePath, 15_000);
    atomicWriteJson(this.filePath, next);
    this.cache = next;
    return next;
  }

  fingerprint() {
    return this.read().fingerprint || '';
  }

  probeEngineSync(engine) {
    const existing = this.read().engines?.[engine.id] || {};
    const baseline = ENGINE_BASELINES[engine.id] || {
      capabilities: engine.protocol === 'acp' ? ['coding', 'acp_agent'] : ['coding'],
      input_modalities: ['text'],
      best_for: engine.summary || `${engine.name} 工作引擎`,
    };
    const skillMap = new Map();
    for (const { dir, source } of ENGINE_SKILL_DIRS(engine.id)) {
      for (const skill of scanSkillsDirectory(dir, source)) {
        if (!skillMap.has(skill.name)) skillMap.set(skill.name, skill);
      }
    }
    const skills = [...skillMap.values()].slice(0, 24);
    const mcpServers = [...new Set([...(existing.mcp_servers || []), ...scanMcpServersForEngine(engine.id)])].slice(0, 16);
    const mergedCaps = [...new Set([...(baseline.capabilities || []), ...(existing.capabilities || [])])];
    const mergedModalities = [...new Set([...(baseline.input_modalities || []), ...(existing.input_modalities || [])])];
    return {
      probed_at: new Date().toISOString(),
      protocol: engine.protocol || 'bridge',
      installed: Boolean(engine.installed),
      available: Boolean(engine.available),
      capabilities: mergedCaps,
      input_modalities: mergedModalities,
      best_for: existing.best_for || baseline.best_for,
      skills,
      mcp_servers: mcpServers,
      verified_checks: Array.isArray(existing.verified_checks) ? existing.verified_checks.slice(-12) : [],
      fingerprint: createHash('sha1').update(JSON.stringify([mergedCaps, mergedModalities, skills.map(s => s.name), mcpServers])).digest('hex').slice(0, 12),
    };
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
      const base = defaultConnectionProfile(conn);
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
    // Fire async ACP handshake probe if applicable without blocking callers
    if (engine.protocol === 'acp' && engine.detected_path) {
      void this.probeAcpEngineCapabilities(engine).then(acpCaps => {
        if (!acpCaps) return;
        const modalities = new Set(entry.input_modalities || ['text']);
        if (acpCaps.promptCapabilities?.image) modalities.add('image');
        if (acpCaps.promptCapabilities?.audio) modalities.add('audio');
        const caps = new Set(entry.capabilities || []);
        if (acpCaps.mcpCapabilities?.http || acpCaps.mcpCapabilities?.sse) caps.add('mcp');
        this.recordVerifiedEngineCheck(engine.id, {
          capabilities: [...caps],
          input_modalities: [...modalities],
          acp_capabilities: acpCaps,
        });
      }).catch(() => {});
    }
    return saved.engines[engine.id];
  }

  probeAll({ write = true } = {}) {
    const current = this.read();
    const engines = { ...current.engines };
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
    };
    return write ? this.write(next) : next;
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
        at: new Date().toISOString(),
      });
    }
    const nextEntry = {
      ...prev,
      ...(Array.isArray(patch.capabilities) ? { capabilities: [...new Set(patch.capabilities.map(String))] } : {}),
      ...(Array.isArray(patch.input_modalities) ? { input_modalities: [...new Set(patch.input_modalities.map(String))] } : {}),
      ...(typeof patch.best_for === 'string' && patch.best_for.trim() ? { best_for: patch.best_for.trim().slice(0, 200) } : {}),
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
      best_for: item.best_for || '',
      skills: (item.skills || []).slice(0, 6).map(s => s.name),
    };
  }

  recordHostTool({ name, path = '', version = '', status = 'available', note = '', source = 'bot_recorded' } = {}) {
    const key = normalizeToolKey(name);
    if (!key) return null;
    const current = this.read();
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
        try {
          if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) return null;
        } catch {
          return null;
        }
      } else {
        resolvedPath = detectHostCommand(name) || detectHostCommand(key) || '';
      }
      if (!resolvedPath) return null;
    } else {
      resolvedPath = '';
    }
    const cleanVersion = typeof version === 'string' ? version.trim().slice(0, 80) : '';
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 160) : '';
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
        ...(eng.primary ? { primary: true } : {}),
        capabilities: (p.capabilities || []).slice(0, 6),
        modalities: (p.input_modalities || ['text']).slice(0, 5),
        ...(p.best_for ? { best_for: p.best_for.slice(0, 90) } : {}),
        ...(p.skills?.length ? { skills: p.skills.slice(0, 5).map(s => s.name) } : {}),
      };
    });
    return {
      host_search: this.hostSearchCapabilities(),
      engines,
    };
  }
}
