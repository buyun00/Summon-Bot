import { windows, plain } from './exec-records.mjs';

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

export function sanitizeWindowsPowerShell(raw) {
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

const PS_UTF8_PREAMBLE = 'try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; $OutputEncoding = [System.Text.UTF8Encoding]::new($false)';
const PS_PARAM_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*(?:\[CmdletBinding\b|param\s*\()/i;
const PS_USING_PREFIX_RE = /^(?:\s*(?:<#[\s\S]*?#>|#[^\r\n]*(?:\r?\n|$)))*\s*using\s+(?:namespace|module|assembly)\b/i;

export function wrapWindowsPowerShellUtf8(script) {
  if (!windows || typeof script !== 'string' || !script) return script;
  if (PS_USING_PREFIX_RE.test(script)) return script;
  if (PS_PARAM_PREFIX_RE.test(script)) return `${PS_UTF8_PREAMBLE}\n& {\n${script}\n}`;
  return `${PS_UTF8_PREAMBLE}\n${script}`;
}
