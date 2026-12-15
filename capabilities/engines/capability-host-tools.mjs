import { existsSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { detectHostCommand } from './service.mjs';
import { reject } from '../platform/contract.mjs';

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

export function hostToolKey(name, strict) {
  const key = normalizeToolKey(name);
  if (!key) {
    if (strict) reject('invalid_arguments', `无效的本机工具名：${JSON.stringify(name)}`);
    return null;
  }
  return key;
}

function resolveHostToolPath({ name, path, strict, key }) {
  let resolvedPath = typeof path === 'string' ? path.trim().slice(0, 320) : '';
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
  return resolvedPath;
}

export function hostToolEntry({ name, key, path, version, status, note, source }, prev) {
  const strict = source !== 'auto_exec';
  const cleanStatus = status === 'missing' ? 'missing' : 'available';
  const resolvedPath = cleanStatus === 'available' ? resolveHostToolPath({ name, path, strict, key }) : '';
  if (resolvedPath === null) return null;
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
  return same ? prev : nextEntry;
}

export function trimHostTools(tools) {
  const entries = Object.entries(tools);
  if (entries.length > MAX_HOST_TOOLS) {
    entries.sort((a, b) => String(b[1]?.verified_at || '').localeCompare(String(a[1]?.verified_at || '')));
    for (const [oldKey] of entries.slice(MAX_HOST_TOOLS)) delete tools[oldKey];
  }
}

function shellTool(rawToken, dataRootLower, engineIds) {
  if (rawToken.includes('/') || rawToken.includes('\\')) {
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
    return { name: key, path: resolved };
  }
  const lower = rawToken.toLowerCase();
  if (lower.startsWith('$') || lower.startsWith('-') || lower.startsWith('.') || SCRIPT_EXT_RE.test(lower)) return;
  if (/^[a-z]+-[a-z]+$/i.test(rawToken)) return; // PowerShell Verb-Noun cmdlets
  const key = normalizeToolKey(lower);
  if (!key || SHELL_BUILTIN_OR_NOISE.has(key) || SHELL_BUILTIN_OR_NOISE.has(lower) || engineIds.has(key)) return;
  const detected = detectHostCommand(rawToken);
  if (!detected) return;
  if (detected.toLowerCase().startsWith(dataRootLower)) return;
  return { name: key, path: detected };
}

export function* observedShellTools(shellText, dataRoot, engineIds) {
  const seen = new Set();
  const dataRootLower = dataRoot.toLowerCase();
  for (const seg of splitShellSegments(shellText)) {
    const tokens = tokenizeSegmentHead(seg, 3);
    if (!tokens.length) continue;
    const first = tokens[0].value;
    const rawToken = LOOKUP_COMMANDS.has(first.toLowerCase())
      ? tokens.slice(1).find(t => t.value && !t.value.startsWith('-'))?.value
      : first;
    if (!rawToken || seen.has(rawToken)) continue;
    seen.add(rawToken);
    const tool = shellTool(rawToken, dataRootLower, engineIds);
    if (tool) yield tool;
  }
}

export function hostToolInventory(tools) {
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
  return { out, pruned: dirty ? pruned : null };
}
