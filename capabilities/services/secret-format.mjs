import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { reject } from '../platform/contract.mjs';

export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const VAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const VAULT_FIELD_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const VAULT_PLACEHOLDER_RE = /\{\{vault:([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\.([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?\}\}/g;
export const VAULT_REF_SINGLE_RE = /^(?:\{\{vault:)?([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\.([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?(?:\}\})?$/;
const HOST_PATTERN_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|localhost)$/;

export const RESERVED_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'COMPUTERNAME', 'USERNAME',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'SUMMON_DATA_ROOT', 'SUMMON_RELEASE_NODE', 'SUMMON_RELEASE_RUNNER',
  'CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR',
]);

export const MODEL_PRESETS = Object.freeze({
  'opencode-go': { name: 'OpenCode Go', provider: 'opencode-go', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/v1', model: 'deepseek-v4.1-flash' },
  opencode: { name: 'OpenCode Zen', provider: 'opencode', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/v1', model: 'deepseek-v4.1-flash' },
  deepseek: { name: 'DeepSeek', provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { name: 'OpenAI', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4' },
  anthropic: { name: 'Anthropic', provider: 'anthropic', api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
  openrouter: { name: 'OpenRouter', provider: 'openrouter', api: 'openai-completions', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-5.4' },
});

export function validateEnvName(name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name) || name.length > 128) {
    reject('invalid_env_name', '环境变量名须以字母或下划线开头，仅含字母、数字和下划线');
  }
  if (RESERVED_ENV_NAMES.has(name.toUpperCase())) {
    reject('reserved_env_name', `系统保留变量 ${name} 不允许通过隐私输入修改`, 403);
  }
  return name;
}

export function validateEnvValue(value) {
  if (typeof value !== 'string' || !value.length || value.length > 16384) {
    reject('invalid_secret_value', '凭据内容不能为空且不能超过 16384 个字符');
  }
  if (/[\0\r\n]/.test(value)) {
    reject('invalid_secret_value', '环境变量值不支持包含换行符或空字符');
  }
  return value;
}

export function slugifyVaultToken(raw, fallback = 'item') {
  const ascii = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii;
  return `${fallback}_${Date.now().toString(36).slice(-5)}`;
}

function formatEnvLine(name, value) {
  const needsQuote = /^\s|\s$/.test(value) || value.includes('#');
  if (!needsQuote) return `${name}=${value}`;
  if (!value.includes('"')) return `${name}="${value}"`;
  if (!value.includes("'")) return `${name}='${value}'`;
  return `${name}=${value}`;
}

export function parseEnvEntries(content) {
  const lines = String(content || '').split(/\r?\n/);
  const keys = new Map();
  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    keys.set(match[1], value);
  }
  return { lines, keys };
}

export async function writeProjectEnvFileAtomically(filePath, updates = new Map(), removals = new Set()) {
  await mkdir(dirname(filePath), { recursive: true });
  let existing = '';
  if (existsSync(filePath)) {
    existing = await readFile(filePath, 'utf8');
  }
  const rawLines = existing ? existing.split(/\r?\n/) : [];
  if (rawLines.length && rawLines.at(-1) === '') rawLines.pop();
  const seen = new Set();
  const nextLines = [];
  for (const line of rawLines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) {
      nextLines.push(line);
      continue;
    }
    const key = match[1];
    if (removals.has(key)) continue;
    if (updates.has(key)) {
      if (!seen.has(key)) {
        nextLines.push(formatEnvLine(key, updates.get(key)));
        seen.add(key);
      }
      continue;
    }
    nextLines.push(line);
  }
  for (const [key, value] of updates.entries()) {
    if (!seen.has(key)) nextLines.push(formatEnvLine(key, value));
  }
  const output = nextLines.length ? `${nextLines.join('\n')}\n` : '';
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, output, { encoding: 'utf8', mode: 0o600 });
  await rename(tmpPath, filePath);
}

export function normalizeHttpPolicy(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    reject('invalid_http_policy', 'http_policy 格式无效');
  }
  const out = {};
  if (raw.allowed_hosts !== undefined) {
    const rawList = Array.isArray(raw.allowed_hosts)
      ? raw.allowed_hosts
      : (typeof raw.allowed_hosts === 'string' ? raw.allowed_hosts.split(/[\s,;]+/) : null);
    if (!rawList) reject('invalid_http_policy', 'allowed_hosts 须为域名数组或逗号分隔域名');
    const hosts = [];
    for (const entry of rawList) {
      let host = String(entry || '').trim().toLowerCase();
      if (!host) continue;
      if (/^https?:\/\//i.test(host)) {
        try { host = new URL(host).hostname.toLowerCase(); } catch { reject('invalid_http_policy', `无效的域名白名单项：${entry}`); }
      }
      host = host.replace(/\/.*$/, '').replace(/:\d+$/, '');
      if (!HOST_PATTERN_RE.test(host)) {
        reject('invalid_http_policy', `无效的域名白名单项：${entry}`);
      }
      if (!hosts.includes(host)) hosts.push(host);
    }
    if (hosts.length > 32) reject('invalid_http_policy', 'allowed_hosts 最多 32 个域名');
    if (hosts.length) out.allowed_hosts = hosts;
  }
  if (typeof raw.base_url === 'string' && raw.base_url.trim()) {
    let parsed;
    try { parsed = new URL(raw.base_url.trim()); } catch { reject('invalid_http_policy', 'base_url 不是合法的 URL'); }
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      reject('invalid_http_policy', 'base_url 须使用 https://（或本机回环地址）');
    }
    out.base_url = raw.base_url.trim().replace(/\/+$/, '');
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Single Encrypted Host Vault & Secret Delivery Service (Pillar 1).
 *
 * - Single source of truth: `config/vault.enc` encrypted with AES-256-GCM under an OS-protected master key.
 * - Zero `process.env` pollution: user secrets are NEVER written into Gateway's process.env or plaintext runtime.env.
 * - Least-exposure user API: `GET /api/vault` returns masked metadata only; plaintext is fetched on-demand via `POST /api/vault/:id/reveal`.
 * - AI only sees catalog metadata & `{{vault:<id>.<key>}}` handles; consumption happens via structured `env` or the local HTTP Secret Broker.
 */
