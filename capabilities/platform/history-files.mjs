import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { redactText as kernelRedactText } from '../shared/redaction.mjs';

export const BLACKLIST_DIRS = new Set([
  'node_modules', '.tmp', 'tmp', 'cache', 'Cache', 'GPUCache', 'Code Cache',
  'dist', 'build', 'target', '.git', 'secrets', 'logs', '__pycache__',
]);

export const CREDENTIAL_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|auth\.json|credentials\.json|model-credentials\.json|deployment\.json|vault\.(?:json|enc|key(?:\.dpapi)?)|apns\.json|relay\.json|.*\.(?:key|pem|p8|p12|pfx|jks))$/i;

export const RECENT_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export function redactText(raw) {
  return kernelRedactText(String(raw || '').replace(/\r\n/g, '\n')).trim();
}

export function safeReadText(filePath) {
  if (!filePath || CREDENTIAL_FILE_RE.test(filePath) || !existsSync(filePath)) return '';
  try {
    const info = statSync(filePath);
    if (!info.isFile()) return '';
    return readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

export function detectTechStack(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return [];
  const stack = [];
  const checks = [
    ['package.json', 'Node.js/JS'],
    ['tsconfig.json', 'TypeScript'],
    ['Cargo.toml', 'Rust'],
    ['pyproject.toml', 'Python'],
    ['requirements.txt', 'Python'],
    ['go.mod', 'Go'],
    ['pom.xml', 'Java'],
    ['build.gradle', 'Gradle/Android'],
    ['build.gradle.kts', 'Kotlin/Android'],
    ['Package.swift', 'Swift'],
    ['src-tauri/Cargo.toml', 'Tauri'],
    ['Assets', 'Unity'],
  ];
  for (const [marker, label] of checks) {
    if (existsSync(join(dirPath, marker)) && !stack.includes(label)) stack.push(label);
  }
  return stack.slice(0, 6);
}

export function readGitMeta(dirPath) {
  if (!dirPath || !existsSync(join(dirPath, '.git'))) return null;
  try {
    const branch = execFileSync('git', ['-C', dirPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 700,
      windowsHide: true,
      encoding: 'utf8',
    }).trim();
    const logOut = execFileSync('git', ['-C', dirPath, 'log', '-n', '6', '--pretty=format:%ad | %s', '--date=short'], {
      timeout: 700,
      windowsHide: true,
      encoding: 'utf8',
    }).trim();
    const recentCommits = logOut ? logOut.split(/\r?\n/).map(line => redactText(line, 140)).filter(Boolean) : [];
    return { branch: branch || 'main', recent_commits: recentCommits };
  } catch {
    return { branch: null, recent_commits: [] };
  }
}

export function cleanHostPath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p) return '';
  if (p.startsWith('\\\\?\\UNC\\')) p = `\\\\${p.slice(8)}`;
  else if (p.startsWith('\\\\?\\')) p = p.slice(4);
  return p.replace(/[\\/]+$/, '');
}

export function normalizeCwdKey(cwd) {
  const cleaned = cleanHostPath(cwd);
  if (!cleaned) return '';
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

export function parseTimestampIso(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const str = String(value).trim();
  if (!str || str.startsWith('0001-01-01')) return null;
  if (/^\d{10,13}$/.test(str)) return parseTimestampIso(Number(str));
  const ms = Date.parse(str);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function parseWorkspaceUri(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return '';
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('file://')) return cleanHostPath(trimmed);
  try {
    return cleanHostPath(fileURLToPath(trimmed));
  } catch {
    try {
      const decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, ''));
      return cleanHostPath(decoded);
    } catch {
      return '';
    }
  }
}

export function pickPrimaryWorkspaceFromUris(rawUris) {
  let uris = [];
  if (Array.isArray(rawUris)) uris = rawUris;
  else if (typeof rawUris === 'string' && rawUris.trim()) {
    try {
      const parsed = JSON.parse(rawUris);
      if (Array.isArray(parsed)) uris = parsed;
    } catch {}
  }
  const homeKey = normalizeCwdKey(homedir());
  let fallback = '';
  for (const uri of uris) {
    const path = parseWorkspaceUri(uri);
    if (!path) continue;
    if (!fallback) fallback = path;
    if (normalizeCwdKey(path) !== homeKey) return path;
  }
  return fallback;
}

export function openReadOnlySqlite(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return null;
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}
