import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function clamp(v) {
  return Math.min(100, Math.max(0, v));
}

function num(v) {
  return v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null;
}

function isoDate(v) {
  if (!v) return null;
  const ms = typeof v === 'number' ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function readJsonSafe(file) {
  if (!file || !existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function resolveOpenCodeApiKey(dataRoot) {
  let key = '';
  let source = '';
  const fromEnv = String(process.env.OPENCODE_API_KEY || '').trim();
  if (fromEnv) {
    key = fromEnv;
    source = 'env';
  }

  if (!key) {
    const home = homedir();
    const xdgData = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
    const localAppData = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    for (const authFile of [
      join(xdgData, 'opencode', 'auth.json'),
      join(localAppData, 'opencode', 'auth.json'),
    ]) {
      const auth = readJsonSafe(authFile);
      const found = auth?.['opencode-go']?.key || auth?.opencode?.key || auth?.['opencode-go']?.apiKey || auth?.opencode?.apiKey;
      if (typeof found === 'string' && found.trim()) {
        key = found.trim();
        source = 'auth_file';
        break;
      }
    }
  }

  let matchedConnectionId = null;
  if (key && dataRoot) {
    const catalog = readJsonSafe(join(dataRoot, 'config', 'model-connections.json'));
    const creds = readJsonSafe(join(dataRoot, 'config', 'model-credentials.json'));
    const conns = Array.isArray(catalog?.connections) ? catalog.connections : [];
    const openCodeConns = conns.filter(c => c.provider === 'opencode-go' || c.provider === 'opencode' || /opencode\.ai/i.test(c.baseUrl || ''));
    const sameKey = openCodeConns.find(c => {
      const stored = creds?.[c.credentialId ?? c.id]?.key;
      return typeof stored === 'string' && stored.trim() === key;
    });
    if (sameKey) matchedConnectionId = sameKey.id;
  }
  return { key, source, matchedConnectionId };
}

async function fetchUsage(url, key, signal) {
  const timeout = AbortSignal.timeout(8000);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function readQuota({ signal, dataRoot } = {}) {
  const { key, matchedConnectionId } = resolveOpenCodeApiKey(dataRoot);
  if (!key) {
    return {
      source: 'OpenCode Go',
      windows: [],
      unsupported: true,
      note: '尚未检测到 OpenCode API Key（可在聊天模型或环境变量中配置）',
    };
  }

  let result;
  try {
    result = await fetchUsage('https://opencode.ai/inference/go/v1/usage', key, signal);
  } catch {
    result = await fetchUsage('https://opencode.ai/zen/go/v1/usage', key, signal);
  }

  const root = result?.usage && typeof result.usage === 'object' ? result.usage : result;
  const parseWindow = (raw, name, limitId, durationMinutes) => {
    if (!raw || typeof raw !== 'object') return null;
    const used = num(raw.percent ?? raw.usagePercent);
    if (used === null) return null;
    const resetsAt = raw.resetsAt
      ? isoDate(raw.resetsAt)
      : (num(raw.resetInSec) !== null ? new Date(Date.now() + num(raw.resetInSec) * 1000).toISOString() : null);
    return { name, limitId, durationMinutes, remainingPercent: clamp(100 - used), resetsAt };
  };

  const windows = [
    parseWindow(root?.rolling ?? root?.rolling5h, '每 5 小时', 'primary', 300),
    parseWindow(root?.weekly, '每周', 'primary', 10080),
    parseWindow(root?.monthly, '每月', 'monthly', 43200),
  ].filter(Boolean);

  return {
    source: 'OpenCode Go 订阅',
    windows,
    ...(matchedConnectionId ? { matchedConnectionId } : {}),
    checkedAt: new Date().toISOString(),
  };
}
