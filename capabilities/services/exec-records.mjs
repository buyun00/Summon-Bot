export const operationRecords = 'session-operations';
export const executionRecords = 'platform-sessions';
export const windows = process.platform === 'win32';

export const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export const validText = (v, max = 32_768) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
export const settled = s => ['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'not_submitted'].includes(s);
export const DEFAULT_EXEC_TIMEOUT_MS = 180_000;
const MIN_EXEC_TIMEOUT_MS = 5_000;
const MAX_EXEC_TIMEOUT_MS = 1_800_000;

function trimHeadTail(text, headChars, tailChars) {
  if (typeof text !== 'string' || text.length <= headChars + tailChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, headChars)}\n...[truncated ${text.length - headChars - tailChars} chars; read full log via session cursor]...\n${text.slice(-tailChars)}`,
    truncated: true,
    total_chars: text.length,
  };
}

export function slimOperationResult(result, opId, maxText = 4096) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const head = Math.floor(maxText * 0.35);
  const tail = maxText - head;
  const out = { ...result };
  let truncated = false;
  if (typeof out.text === 'string' && out.text.length > maxText) {
    const trimmed = trimHeadTail(out.text, head, tail);
    out.text = trimmed.text;
    out.total_chars = trimmed.total_chars;
    truncated = true;
  }
  if (typeof out.stderr === 'string' && out.stderr.length > 2048) {
    out.stderr = out.stderr.slice(-2048);
    truncated = true;
  }
  const serialized = JSON.stringify(out);
  if (serialized.length > maxText + 2048) {
    return {
      ...(typeof out.text === 'string' ? { text: trimHeadTail(out.text, head, tail).text } : {}),
      ...(typeof out.stderr === 'string' ? { stderr: out.stderr.slice(-2048) } : {}),
      ...(out.status ? { status: out.status } : {}),
      ...(out.code ? { code: out.code } : {}),
      ...(out.error ? { error: String(out.error).slice(0, 1024) } : {}),
      truncated: true,
      log_op_id: opId,
      total_chars: out.total_chars ?? serialized.length,
    };
  }
  if (truncated) {
    out.truncated = true;
    out.log_op_id = opId;
  }
  return out;
}

export function rejectUnsubmitted(code, message) {
  throw Object.assign(new Error(message), { code, status: 409, beforeSubmit: true });
}

export function resolveExecTimeoutMs(data) {
  if (data?.timeout_sec == null) return DEFAULT_EXEC_TIMEOUT_MS;
  const num = Number(data.timeout_sec);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_EXEC_TIMEOUT_MS;
  return Math.max(MIN_EXEC_TIMEOUT_MS, Math.min(MAX_EXEC_TIMEOUT_MS, Math.round(num * 1000)));
}

const QUOTA_ERROR_RE = /\b429\b|resource[_\s-]*exhausted|rate[_\s-]*limit|too many requests|quota.*(?:exhaust|exceed|limit|reset)|capacity.*(?:exhaust|limit)|model_capacity_exhausted/i;

export function detectQuotaExhausted(text) {
  const raw = String(text || '').trim();
  if (!raw || !QUOTA_ERROR_RE.test(raw)) return null;
  let retryMs = null;

  // Match "Resets in 1h 17m", "Resets in 17m", "Resets in 45s", "try again in 12 minutes"
  const compound = raw.match(/(?:resets?\s+in|try\s+again\s+in|retry\s+(?:after|in)|wait)\s*(?:(\d+)\s*h(?:ours?|r)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds?)?)?)?/i);
  if (compound && (compound[1] || compound[2] || compound[3])) {
    const h = Number(compound[1] || 0);
    const m = Number(compound[2] || 0);
    const s = Number(compound[3] || 0);
    const total = (h * 3600 + m * 60 + s) * 1000;
    if (total > 0) retryMs = total;
  }
  if (retryMs == null) {
    const simple = raw.match(/\b(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/i);
    if (simple) {
      const n = Number(simple[1]);
      const unit = simple[2].toLowerCase();
      if (unit.startsWith('h')) retryMs = n * 3600_000;
      else if (unit.startsWith('m')) retryMs = n * 60_000;
      else retryMs = n * 1000;
    }
  }
  if (retryMs == null) {
    const isoMatch = raw.match(/\b(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d))\b/);
    if (isoMatch) {
      const targetMs = Date.parse(isoMatch[1]);
      if (Number.isFinite(targetMs) && targetMs > Date.now()) {
        retryMs = targetMs - Date.now();
      }
    }
  }
  return {
    retryAfterMs: Number.isFinite(retryMs) && retryMs > 0 ? retryMs : null,
    reason: raw.replace(/\s+/g, ' ').slice(0, 260),
  };
}
