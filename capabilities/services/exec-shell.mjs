import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { reject } from '../platform/contract.mjs';
import { windows, plain } from './exec-records.mjs';

const SHELL_INTERPRETER_RE = /^(?:pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?|sh|bash|zsh)$/i;
const BOT_SCRIPT_REL_RE = /^scripts\/[A-Za-z0-9_./-]+\.mjs$/;
const OUTER_POWERSHELL_RE = /^\s*(pwsh|powershell)(?:\.exe)?(?:\s+(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+))*\s+(?:-Command|-c)\s+("([\s\S]+)"|'([\s\S]+)')\s*$/i;
const EXEC_INPUT_KEYS = ['shell', 'command', 'node', 'script', 'engine'];
const EXEC_JSON_OBJECT_PREFIX_RE = /^\{\s*["']?(?:node|shell|script|engine|command)["']?\s*:/;

let cachedWindowsPowerShell = undefined;

export function windowsSystemPowerShellPath() {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function invalidateWindowsPowerShellCache() {
  cachedWindowsPowerShell = undefined;
}

function pathEntryExists(filePath) {
  if (!filePath) return false;
  try {
    // Use lstatSync rather than existsSync/statSync so Windows Store App Execution Aliases
    // (%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe) are recognized instead of failing with ENOENT/EACCES.
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function probePwshBinary(candidate) {
  if (!candidate) return null;
  try {
    const res = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!res.error && res.status === 0) {
      const version = String(res.stdout || '').trim() || null;
      return { file: candidate, kind: 'pwsh', version };
    }
  } catch {}
  return null;
}

function collectPwshCandidates() {
  const seen = new Set();
  const list = [];
  const add = candidate => {
    const cleaned = String(candidate || '').trim().replace(/^"+|"+$/g, '');
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(cleaned);
  };
  for (const rawDir of String(process.env.PATH || '').split(';')) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '');
    if (dir) add(join(dir, 'pwsh.exe'));
  }
  if (process.env.ProgramFiles) add(join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'));
  if (process.env['ProgramFiles(x86)']) add(join(process.env['ProgramFiles(x86)'], 'PowerShell', '7', 'pwsh.exe'));
  if (process.env.LOCALAPPDATA) add(join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe'));
  return list;
}

export function resolveWindowsPowerShell({ preferred = 'auto', refresh = false } = {}) {
  if (!windows) return null;
  if (preferred === 'powershell') {
    return { file: windowsSystemPowerShellPath(), kind: 'powershell', explicit: true };
  }
  if (refresh || cachedWindowsPowerShell === undefined) {
    let found = null;
    for (const candidate of collectPwshCandidates()) {
      if (!pathEntryExists(candidate)) continue;
      found = probePwshBinary(candidate);
      if (found) break;
    }
    if (!found) found = probePwshBinary('pwsh.exe');
    cachedWindowsPowerShell = found || null;
  }
  if (preferred === 'pwsh') {
    return cachedWindowsPowerShell ? { ...cachedWindowsPowerShell, explicit: true } : null;
  }
  if (cachedWindowsPowerShell) {
    return { ...cachedWindowsPowerShell, explicit: false };
  }
  return { file: windowsSystemPowerShellPath(), kind: 'powershell', explicit: false };
}

export function parseWindowsPowerShellCommand(raw) {
  if (!windows || typeof raw !== 'string') return { text: raw, explicitInterpreter: null };
  let text = raw.trim();
  let explicitInterpreter = null;
  // Unwrap redundant outer `pwsh|powershell -NoProfile -Command "..."` wrapper while preserving
  // which interpreter the caller explicitly selected.
  const psMatch = text.match(OUTER_POWERSHELL_RE);
  if (psMatch) {
    const bin = String(psMatch[1] || '').toLowerCase();
    const doubleQuoted = psMatch[3];
    const singleQuoted = psMatch[4];
    if (doubleQuoted !== undefined && !/[^\\]"/.test(doubleQuoted)) {
      text = doubleQuoted.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      explicitInterpreter = bin === 'pwsh' ? 'pwsh' : 'powershell';
    } else if (singleQuoted !== undefined && !singleQuoted.includes("'")) {
      text = singleQuoted;
      explicitInterpreter = bin === 'pwsh' ? 'pwsh' : 'powershell';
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
  return { text, explicitInterpreter };
}

export function buildWindowsPowerShellLaunch(scriptText, { explicitInterpreter = null } = {}) {
  const preferred = explicitInterpreter === 'pwsh' || explicitInterpreter === 'powershell'
    ? explicitInterpreter
    : 'auto';
  const resolved = resolveWindowsPowerShell({ preferred });
  if (!resolved) {
    return null;
  }
  return {
    file: resolved.file,
    kind: resolved.kind,
    explicit: resolved.explicit,
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(wrapWindowsPowerShellUtf8(scriptText), 'utf16le').toString('base64')],
  };
}

function unwrapJsonStringInput(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return raw;
  try {
    const parsed = JSON.parse(trimmed);
    if (plain(parsed) && EXEC_INPUT_KEYS.some(k => parsed[k] !== undefined)) {
      return parsed;
    }
    return raw;
  } catch {
    if (EXEC_JSON_OBJECT_PREFIX_RE.test(trimmed)) {
      reject(
        'invalid_exec_input',
        'This input is a malformed JSON-like exec input object, not a shell command. Pass the exec input object directly instead of hand-writing a JSON text string—put raw JS source in the node field (e.g. input: { node: "console.log(1)" }) or pass the object directly as input (e.g. input: { shell: "<cmd>" }).',
      );
    }
  }
  return raw;
}

export function sanitizeWindowsPowerShell(raw) {
  return parseWindowsPowerShellCommand(raw).text;
}

export function cleanPowerShellCliXml(raw) {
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

export function normalizeExecInput(rawInput) {
  const input = unwrapJsonStringInput(rawInput);
  if (typeof input === 'string') return { shell: input };
  if (!plain(input)) return input;
  let data = { ...input };
  if (data.shell === undefined && data.node === undefined && data.script === undefined && data.engine === undefined && typeof data.command === 'string') {
    data.shell = data.command;
    delete data.command;
  }
  if (data.engine === undefined && data.node === undefined && data.script === undefined && typeof data.shell === 'string') {
    const unwrappedShell = unwrapJsonStringInput(data.shell);
    if (plain(unwrappedShell)) {
      const { shell: _ignored, ...rest } = data;
      data = { ...rest, ...unwrappedShell };
      if (data.shell === undefined && data.node === undefined && data.script === undefined && data.engine === undefined && typeof data.command === 'string') {
        data.shell = data.command;
        delete data.command;
      }
    }
  }
  if (data.engine === undefined && data.node === undefined && typeof data.shell === 'string' && typeof data.script === 'string' &&
      SHELL_INTERPRETER_RE.test(data.shell.trim()) && !BOT_SCRIPT_REL_RE.test(data.script.trim())) {
    const bin = data.shell.trim().toLowerCase().replace(/\.exe$/, '');
    if (bin === 'pwsh' || bin === 'powershell') {
      data.shell_interpreter = bin;
    }
    data.shell = data.script;
    delete data.script;
  }
  return data;
}

const PS_UTF8_PREAMBLE = 'try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; $OutputEncoding = [System.Text.UTF8Encoding]::new($false)';
const PS_PARAM_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*(?:\[CmdletBinding\b|param\s*\()/i;
const PS_USING_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*using\s+(?:namespace|module|assembly)\b/i;

export function wrapWindowsPowerShellUtf8(script) {
  if (!windows || typeof script !== 'string' || !script) return script;
  if (PS_USING_PREFIX_RE.test(script)) return script;
  if (PS_PARAM_PREFIX_RE.test(script)) return `${PS_UTF8_PREAMBLE}\n& {\n${script}\n}`;
  return `${PS_UTF8_PREAMBLE}\n${script}`;
}
