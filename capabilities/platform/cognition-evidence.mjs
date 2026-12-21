export const claimRecords = 'cognition-claims';
export const workCaseRecords = 'work-cases';
export const openQuestionRecords = 'open-questions';
export const decisionRecords = 'cognition-decisions';
export const mandateRecords = 'platform-mandates';
export const deliveryResultRecords = 'delivery-results';
export const subscriptionRecords = 'external-subscriptions';
export const gateVerificationCacheRecords = 'gate-release-cache';
export const followUpActionRecords = 'cognition-actions';
export const cursorRecords = 'cognition-cursors';
export const discoverySignalRecords = 'discovery-signals';
export const experimentRecords = 'autonomous-experiments';

export const CLAIM_TYPES = Object.freeze(['instruction', 'fact', 'preference', 'hypothesis', 'counterexample']);
export const CLAIM_STATUSES = Object.freeze(['active', 'superseded', 'revoked', 'expired']);
export const MANDATE_STATUSES = Object.freeze(['draft', 'active', 'paused', 'revoked', 'expired']);
export const INDEPENDENT_EVIDENCE_KINDS = Object.freeze([
  'user_message',
  'user_action',
  'external_event',
  'tool_result',
  'test_result',
  'engine_receipt',
]);

const SECRET_RE = [
  /\b(?:Bearer|Basic)\s+[^\s,"'\\}]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:sk-|xai-|ghp_|gho_|AIza|AKIA|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/gi,
  /(["']?(?:access_token|refresh_token|api_key|apiKey|password|passwd|secret|cookie|private_key|authorization)["']?\s*[:=]\s*["']?)[^\s,"'\\}]{6,}/gi,
];

export function redactText(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n/g, '\n').trim();
  for (const re of SECRET_RE) {
    text = text.replace(re, '$1[redacted]');
  }
  return text;
}

export function cleanShort(raw) {
  return redactText(raw).replace(/\s+/g, ' ').trim();
}

/** Generate space-separated character bigrams for non-space-delimited scripts (Unicode Lo) + whitespace tokens so SQLite FTS5 unicode61 matches all scripts cleanly without language-specific rules. */
export function buildFtsTokens(text) {
  const clean = redactText(String(text || '')).toLowerCase();
  if (!clean) return '';
  const parts = [clean];
  const unspacedRuns = clean.match(/\p{Lo}{2,}/gu) || [];
  const bigrams = new Set();
  for (const run of unspacedRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      bigrams.add(run.slice(i, i + 2));
    }
  }
  if (bigrams.size) parts.push([...bigrams].join(' '));
  return parts.join(' ');
}

export function normalizeIndependentEvidence(rawList, fallbackIso = new Date().toISOString()) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const kind = String(item.source_kind || item.kind || '').trim();
    const id = cleanShort(String(item.source_id || item.id || ''), 200);
    if (!kind || !id) continue;
    const independent = INDEPENDENT_EVIDENCE_KINDS.includes(kind) && item.derived !== true;
    const dedupKey = `${kind}:${id}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const observedAt = typeof item.observed_at === 'string' && Number.isFinite(Date.parse(item.observed_at))
      ? item.observed_at
      : (typeof item.at === 'string' && Number.isFinite(Date.parse(item.at)) ? item.at : fallbackIso);
    const learnedAt = typeof item.learned_at === 'string' && Number.isFinite(Date.parse(item.learned_at))
      ? item.learned_at
      : fallbackIso;
    out.push({
      source_kind: kind,
      source_id: id,
      independent,
      ...(item.room_id ? { room_id: String(item.room_id) } : {}),
      ...(item.weight !== undefined && Number.isFinite(Number(item.weight)) ? { weight: Math.max(0.05, Math.min(5, Number(item.weight))) } : {}),
      ...(item.excerpt ? { excerpt: cleanShort(item.excerpt, 240) } : {}),
      observed_at: observedAt,
      learned_at: learnedAt,
    });
  }
  return out;
}

export function mergeEvidenceLists(existing = [], incoming = []) {
  const byKey = new Map();
  for (const item of existing) {
    if (item?.source_kind && item?.source_id) {
      byKey.set(`${item.source_kind}:${item.source_id}`, item);
    }
  }
  let addedIndependent = 0;
  for (const item of incoming) {
    const k = `${item.source_kind}:${item.source_id}`;
    if (!byKey.has(k)) {
      byKey.set(k, item);
      if (item.independent) addedIndependent++;
    }
  }
  return { merged: [...byKey.values()], addedIndependent };
}

export function decayWeight(evidenceIso, nowMs = Date.now(), halfLifeHours = 168) {
  const ts = Date.parse(evidenceIso || 0);
  if (!Number.isFinite(ts) || ts <= 0) return 1;
  const elapsedHours = Math.max(0, (nowMs - ts) / 3_600_000);
  const hl = Number.isFinite(halfLifeHours) && halfLifeHours > 0 ? halfLifeHours : 168;
  return Math.pow(0.5, elapsedHours / hl);
}

export function computeBayesianPreference(positive = [], negative = [], { p0 = 0.5, kappa = 2, halfLifeHours = 336, nowMs = Date.now() } = {}) {
  const posInd = positive.filter(e => e?.independent !== false);
  const negInd = negative.filter(e => e?.independent !== false);
  let sumW = 0;
  let sumWY = 0;
  for (const e of posInd) {
    const w = (Number.isFinite(e.weight) ? e.weight : 1) * decayWeight(e.observed_at || e.learned_at, nowMs, halfLifeHours);
    sumW += w;
    sumWY += w;
  }
  for (const e of negInd) {
    const w = (Number.isFinite(e.weight) ? e.weight : 1) * decayWeight(e.observed_at || e.learned_at, nowMs, halfLifeHours);
    sumW += w;
  }
  const sampleCount = posInd.length + negInd.length;
  const complaintOnlyBias = posInd.length === 0 && negInd.length > 0;
  if (sampleCount === 0 || complaintOnlyBias) {
    return {
      estimate: null,
      unknown: true,
      sample_count: sampleCount,
      positive_count: posInd.length,
      negative_count: negInd.length,
      effective_weight: Number(sumW.toFixed(4)),
      sample_bias: complaintOnlyBias ? 'complaints_only' : 'insufficient_evidence',
    };
  }
  const pHat = (kappa * p0 + sumWY) / (kappa + sumW);
  return {
    estimate: Number(pHat.toFixed(4)),
    unknown: false,
    sample_count: sampleCount,
    positive_count: posInd.length,
    negative_count: negInd.length,
    effective_weight: Number(sumW.toFixed(4)),
    sample_bias: null,
  };
}
