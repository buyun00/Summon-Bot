import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const operationRecords = 'session-operations';
export const executionRecords = 'platform-sessions';
export const windows = process.platform === 'win32';

export const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export const validText = (v, max = 32_768) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
export const settled = s => ['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'not_submitted'].includes(s);
export const DEFAULT_EXEC_TIMEOUT_MS = 180_000;
const MIN_EXEC_TIMEOUT_MS = 5_000;
const MAX_EXEC_TIMEOUT_MS = 1_800_000;

function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++;
  return count;
}

/**
 * Deliver operation outputs intact inline when within maxInlineChars; when larger, persist
 * the complete untouched text to disk and return the exact readable file path + total size/lines.
 * NEVER perform lossy head/tail splicing that discards middle content.
 */
export function prepareOperationResult(result, opId, { logDir = null, maxInlineChars = 24_000 } = {}) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const out = { ...result };
  const spillFile = (filename, content) => {
    if (!logDir) return null;
    try {
      const target = join(logDir, filename);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
      return target;
    } catch {
      return null;
    }
  };
  if (typeof out.text === 'string' && out.text.length > maxInlineChars) {
    const filePath = spillFile('result.txt', out.text);
    const totalChars = out.text.length;
    const totalLines = countLines(out.text);
    if (filePath) {
      delete out.text;
      out.output_file = filePath;
      out.total_chars = totalChars;
      out.total_lines = totalLines;
      out.log_op_id = opId;
      out.note = `完整输出共 ${totalChars} 字符 / ${totalLines} 行，已无损落盘至 ${filePath}；请直接读取该文件或通过 exec 检索查看完整内容。`;
    }
  }
  if (typeof out.stderr === 'string' && out.stderr.length > maxInlineChars) {
    const stderrPath = spillFile('stderr-full.txt', out.stderr);
    const totalChars = out.stderr.length;
    const totalLines = countLines(out.stderr);
    if (stderrPath) {
      delete out.stderr;
      out.stderr_file = stderrPath;
      out.stderr_total_chars = totalChars;
      out.stderr_total_lines = totalLines;
      out.log_op_id = opId;
    }
  }
  return out;
}

export function slimOperationResult(result, opId, maxText = 24_000, logDir = null) {
  return prepareOperationResult(result, opId, { logDir, maxInlineChars: maxText });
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
