import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { redactText } from '../shared/redaction.mjs';

export const tensionRecords = 'attention-field';
export const ideaRecords = 'platform-ideas';

export const TENSION_DOMAINS = Object.freeze([
  'host.onboarding',
  'capability',
  'external.watch',
  'personal.rhythm',
  'team.reflect',
  'room.work',
]);

export const TENSION_STATUSES = Object.freeze([
  'open',
  'active',
  'resolved',
  'expired',
  'dismissed',
]);

export const TENSION_TYPES = Object.freeze([
  'cognitive',
  'action',
  'interaction',
]);

export const TENSION_VISIBILITIES = Object.freeze([
  'domain_private',
  'shared_signal',
]);

export const EVIDENCE_KINDS = Object.freeze([
  'user_message',
  'user_action',
  'external_event',
  'tool_result',
  'test_result',
  'engine_receipt',
]);

export const ACTIVE_STATUSES = new Set(['open', 'active']);
export const STEP_STATUSES = new Set(['claimed', 'done', 'released']);
const IDEA_STATUSES = new Set(['open', 'adopted', 'dismissed', 'snoozed']);
export const MAX_PULSE_ITEMS = 10;
export const PULSE_TTL_MS = 24 * 60 * 60 * 1000;
const BACKOFF_MINUTES = [20, 45, 90, 180];

export function cleanStr(value, maxLen = null) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return Number.isSafeInteger(maxLen) && maxLen > 0 ? normalized.slice(0, maxLen) : normalized;
}

export function scrubSignalText(raw, maxLen = null) {
  return cleanStr(redactText(String(raw || '')), maxLen);
}

export function clampEnergy(value, fallback = 0.7) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.max(0.05, Math.min(1, num)).toFixed(3));
}

export function normalizeEvidenceRefs(raw, nowIso) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawKind = typeof item.kind === 'string' ? item.kind : (typeof item.source_kind === 'string' ? item.source_kind : '');
    const rawId = typeof item.id === 'string' ? item.id : (typeof item.source_id === 'string' ? item.source_id : '');
    const kind = rawKind.trim();
    const id = rawId.trim();
    // Strictly accept only original evidence kinds; bot messages/paraphrases never count.
    if (!EVIDENCE_KINDS.includes(kind) || !id) continue;
    const k = `${kind}:${id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const rawAt = typeof item.at === 'string' ? item.at : (typeof item.observed_at === 'string' ? item.observed_at : '');
    out.push({
      kind,
      id,
      at: rawAt && Number.isFinite(Date.parse(rawAt)) ? rawAt : nowIso,
    });
  }
  return out;
}

export function mergeEvidenceRefs(existing = [], incoming = []) {
  const map = new Map();
  for (const item of existing) {
    if (item?.kind && item?.id) map.set(`${item.kind}:${item.id}`, item);
  }
  let added = 0;
  for (const item of incoming) {
    const k = `${item.kind}:${item.id}`;
    if (!map.has(k)) {
      map.set(k, item);
      added++;
    }
  }
  return { merged: [...map.values()], added };
}

export function normalizeArtifactRefs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const kind = cleanStr(item.kind, 64);
    const id = cleanStr(item.id);
    if (kind && id) out.push({ kind, id });
  }
  return out;
}

export function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function recentPulsePath(dataRoot) {
  return join(resolve(dataRoot), 'recent-pulse.json');
}

export function effectiveEnergy(tension, nowMs = Date.now()) {
  if (!tension) return 0;
  const base = Number.isFinite(tension.energy) ? tension.energy : 0.5;
  const halfLifeHours = Number.isFinite(tension.decay_half_life_hours) && tension.decay_half_life_hours > 0
    ? tension.decay_half_life_hours
    : 12;
  // Strictly decay from independent evidence timestamp (never updated_at or next_check_at!).
  const evidenceMs = Date.parse(tension.last_evidence_at || tension.created_at || 0) || nowMs;
  const elapsedHours = Math.max(0, (nowMs - evidenceMs) / 3_600_000);
  return Number((base * Math.pow(0.5, elapsedHours / halfLifeHours)).toFixed(4));
}

export function backoffMinutesFor(noProgressCount = 0) {
  const idx = Math.min(Math.max(0, Math.floor(noProgressCount)), BACKOFF_MINUTES.length - 1);
  return BACKOFF_MINUTES[idx];
}
