import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const LEGACY_BASELINE_BEST_FOR = new Set([
  '多模态（音视频/PDF/截图）解析、视觉文档/PPT/交互网页制作、跨文件复杂工程',
  '中大型源码读改、工程重构、构建排障与自动化脚本',
  '复杂架构梳理、精准源码修改与长文档综合',
  'X (Twitter) 原帖实时检索、实时热点查证与轻量工程开发',
  '多模型灵活切换的编码开发与日常脚本排查',
]);

export function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function capabilitiesMemoryPath(dataRoot) {
  return join(resolve(dataRoot), 'capabilities-memory.json');
}

export function legacyCapabilityProfilePath(dataRoot) {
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

export function readLegacyProfile(filePath) {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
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
  return {
    version: 2,
    updated_at: null,
    signature: '',
    engines: cleanedEngines,
    connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
    platform_skills: Array.isArray(parsed.platform_skills) ? parsed.platform_skills : [],
    host_tools: parsed.host_tools && typeof parsed.host_tools === 'object' ? parsed.host_tools : {},
    discovered_tools: [],
  };
}

export function readCapabilityMemory(filePath) {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  if (parsed && typeof parsed === 'object') {
    return {
      version: 2,
      updated_at: parsed.updated_at || null,
      signature: parsed.signature || '',
      engines: parsed.engines && typeof parsed.engines === 'object' ? parsed.engines : {},
      connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
      platform_skills: Array.isArray(parsed.platform_skills) ? parsed.platform_skills : [],
      host_tools: parsed.host_tools && typeof parsed.host_tools === 'object' ? parsed.host_tools : {},
      discovered_tools: Array.isArray(parsed.discovered_tools) ? parsed.discovered_tools : [],
    };
  }
  return null;
}

export function capabilityRecord(profile) {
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
  return next;
}
