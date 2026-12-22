export const X_POST_URL_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;
const X_POST_URL_INLINE_RE = /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;
const GENERIC_URL_RE = /https?:\/\/[^\s)\]"'<>]+/gi;

export function hostOf(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try { return new URL(rawUrl).hostname.toLowerCase(); }
  catch { return ''; }
}

export function isXPostUrl(url) {
  return typeof url === 'string' && X_POST_URL_RE.test(url.trim());
}

export function containsXPostUrl(text) {
  return typeof text === 'string' && X_POST_URL_INLINE_RE.test(text);
}

export function extractPlainTextUrls(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(GENERIC_URL_RE)) {
    const clean = m[0].replace(/[.,;:!?。，；！？]+$/, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function cleanStr(val, maxLen = 0) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  return maxLen > 0 && trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

/**
 * Protocol-aware evidence collector shared by provider.mjs (inline turns)
 * and web-search.mjs (isolated native search calls).
 *
 * Strictly separates:
 * 1. Verifiable server-side search execution events (`tool_executed`, `tool_calls`)
 * 2. Protocol-structured citations (`structured_citations`)
 * 3. Unverified plain-text URLs (`text_urls`)
 */
export const WEB_SEARCH_TOOL_NAMES = new Set([
  'web_search',
  'web_search_with_snippets',
  'browse_page',
  'deepseek_web_search',
  'deepseek_read_url',
  'openrouter:web_search',
]);
export const X_SEARCH_TOOL_NAMES = new Set([
  'x_search',
  'x_keyword_search',
  'x_semantic_search',
  'x_user_search',
  'x_thread_fetch',
]);
