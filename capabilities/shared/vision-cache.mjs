import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

let defaultCachePath = null;
const fileCache = new Map(); // absPath -> { mtimeMs, data }

export function visionCachePath(dataRoot) {
  return join(resolve(dataRoot), 'config', 'model-vision-cache.json');
}

export function setDefaultVisionCachePath(cacheFilePath) {
  defaultCachePath = cacheFilePath ? resolve(cacheFilePath) : null;
}

export function resolveVisionCachePath(connectionOrDataRoot) {
  if (!connectionOrDataRoot) return defaultCachePath;
  if (typeof connectionOrDataRoot === 'string') {
    const abs = resolve(connectionOrDataRoot);
    if (abs.toLowerCase().endsWith('.json')) {
      return abs.toLowerCase().endsWith('model-vision-cache.json')
        ? abs
        : join(dirname(abs), 'model-vision-cache.json');
    }
    return visionCachePath(abs);
  }
  if (typeof connectionOrDataRoot === 'object') {
    if (connectionOrDataRoot.visionCachePath) return resolve(connectionOrDataRoot.visionCachePath);
    if (connectionOrDataRoot.connectionStore) return join(dirname(resolve(connectionOrDataRoot.connectionStore)), 'model-vision-cache.json');
    if (connectionOrDataRoot.dataRoot) return visionCachePath(connectionOrDataRoot.dataRoot);
  }
  return defaultCachePath;
}

export function visionCacheKey(connection, modelId = connection?.model, api = connection?.api, baseUrl = connection?.baseUrl) {
  const connId = String(connection?.id || connection?.provider || '').trim();
  const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  const cleanApi = String(api || '').trim().toLowerCase();
  const cleanModel = String(modelId || '').trim();
  return `${connId}|${cleanUrl}|${cleanApi}|${cleanModel}`;
}

function loadStore(absPath) {
  if (!absPath || !existsSync(absPath)) return { version: 1, entries: {} };
  try {
    const stat = statSync(absPath);
    const cached = fileCache.get(absPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.data;
    const raw = JSON.parse(readFileSync(absPath, 'utf8'));
    const data = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object'
      ? { version: 1, entries: raw.entries }
      : { version: 1, entries: {} };
    fileCache.set(absPath, { mtimeMs: stat.mtimeMs, data });
    return data;
  } catch {
    return { version: 1, entries: {} };
  }
}

function saveStore(absPath, data) {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, entries: data.entries || {} }, null, 2) + '\n', 'utf8');
  renameSync(tmp, absPath);
  try {
    const stat = statSync(absPath);
    fileCache.set(absPath, { mtimeMs: stat.mtimeMs, data: { version: 1, entries: { ...(data.entries || {}) } } });
  } catch {
    fileCache.delete(absPath);
  }
}

export function readVisionCacheEntry(target, modelId, api, baseUrl) {
  const absPath = resolveVisionCachePath(target);
  if (!absPath) return null;
  const key = typeof target === 'object' && target !== null
    ? visionCacheKey(target, modelId ?? target.model, api ?? target.api, baseUrl ?? target.baseUrl)
    : String(modelId || '');
  if (!key) return null;
  const store = loadStore(absPath);
  const entry = store.entries[key];
  if (!entry || typeof entry !== 'object') return null;
  if (!['supported', 'unsupported', 'unknown'].includes(entry.status)) return null;
  return entry;
}

export function readVisionCacheByKey(target, key) {
  const absPath = resolveVisionCachePath(target);
  if (!absPath || !key) return null;
  const store = loadStore(absPath);
  const entry = store.entries[key];
  if (!entry || typeof entry !== 'object') return null;
  if (!['supported', 'unsupported', 'unknown'].includes(entry.status)) return null;
  return entry;
}

export function writeVisionCacheEntry(target, key, value) {
  const absPath = resolveVisionCachePath(target);
  if (!absPath || !key) return null;
  const store = loadStore(absPath);
  const entry = {
    status: value.status,
    detail: String(value.detail || '').slice(0, 240),
    checked_at: value.checked_at || new Date().toISOString(),
    ...(value.connectionId ? { connectionId: value.connectionId } : {}),
    ...(value.model ? { model: value.model } : {}),
    ...(value.api ? { api: value.api } : {}),
    ...(value.baseUrl ? { baseUrl: value.baseUrl } : {}),
  };
  const next = { version: 1, entries: { ...store.entries, [key]: entry } };
  saveStore(absPath, next);
  return entry;
}

export function invalidateVisionCacheEntry(target, key) {
  const absPath = resolveVisionCachePath(target);
  if (!absPath || !key) return false;
  const store = loadStore(absPath);
  if (!Object.hasOwn(store.entries, key)) return false;
  const entries = { ...store.entries };
  delete entries[key];
  saveStore(absPath, { version: 1, entries });
  return true;
}

export function pruneVisionCacheForConnection(target, connectionId) {
  const absPath = resolveVisionCachePath(target);
  if (!absPath || !connectionId) return 0;
  const store = loadStore(absPath);
  const prefix = `${connectionId}|`;
  let removed = 0;
  const entries = {};
  for (const [k, v] of Object.entries(store.entries)) {
    if (k.startsWith(prefix) || v?.connectionId === connectionId) removed++;
    else entries[k] = v;
  }
  if (removed > 0) saveStore(absPath, { version: 1, entries });
  return removed;
}
