import { redactText } from '../shared/redaction.mjs';

// The private-use delimiters belong to the search protocol. A bare turn ID in
// prose, a URL, or a code example is not a citation.
const refId = /^turn\d+[A-Za-z_]+\d+$/;
const marker = /\uE200cite((?:\uE202turn\d+[A-Za-z_]+\d+)+)\uE201/g;
const fencedCode = /^ {0,3}(?<fence>\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\k<fence>[ \t]*\r?$/;
const inlineCode = /(?<ticks>\x60+)[^\n]*?\k<ticks>/;
const codeOrMarker = new RegExp([fencedCode, inlineCode, marker].map(re => re.source).join('|'), 'gm');

function addRef(source, key) {
  const refs = key.includes('|') ? (source.ref_groups ??= []) : (source.ref_ids ??= []);
  if (!refs.includes(key)) refs.push(key);
}

// A span can cover one ID or an entire group. Never infer which URL belongs
// to a member of a group by the order of search calls or annotation events.
function spanRef(text, start, end) {
  const matches = new Set();
  // Providers count either Unicode characters or UTF-16 units, and disagree
  // about inclusive ends. Only accept exact, unambiguous protocol boundaries.
  function consider(chars) {
    for (const stop of [end, end + 1]) {
      if (stop > chars.length) continue;
      const value = typeof chars === 'string' ? chars.slice(start, stop) : chars.slice(start, stop).join('');
      if (refId.test(value) && chars[start - 1] === '\uE202' && ['\uE202', '\uE201'].includes(chars[stop])) matches.add(value);
    const [match] = value.matchAll(marker);
    if (match?.[0] === value) matches.add(match[1].split('\uE202').filter(Boolean).join('|'));
    }
  }
  consider(text);
  if (/[\uD800-\uDBFF]/.test(text)) consider([...text]);
  return matches.size === 1 ? [...matches][0] : null;
}

export function collectCitationRefs(source, raw, part) {
  if (!source || !raw) return;
  for (const id of [raw.ref_id, raw.refId, raw.id, ...(Array.isArray(raw.ref_ids) ? raw.ref_ids : [])]) {
    if (typeof id === 'string' && refId.test(id)) addRef(source, id);
  }
  const { start_index: start, end_index: end } = raw;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return;
  const spans = source.spans ??= [];
  if (!spans.some(s => s.part === part && s.start_index === start && s.end_index === end)) {
    spans.push({ start_index: start, end_index: end, ...(part ? { part } : {}) });
  }
}

export function resolveCitationSpans(source, parts, finalText) {
  for (const span of source.spans || []) {
    const texts = span.part ? parts.get(span.part) : [finalText];
    const keys = new Set();
    for (const text of texts || []) {
      if (typeof text !== 'string' || !text.includes('\uE200cite')) continue;
      const key = spanRef(text, span.start_index, span.end_index);
      if (key) keys.add(key);
    }
    if (keys.size === 1) addRef(source, keys.values().next().value);
  }
}

function linkSource(source) {
  if (typeof source?.url !== 'string' || !source.url.trim()) return null;
  let parsed;
  try { parsed = new URL(source.url.trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.hostname) return null;
  const url = parsed.toString();
  if (redactText(url) !== url) return null;
  // Keep link destinations intact in all three Markdown parsers and table cells.
  const href = url.replace(/[()'\\|\x60]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  const host = parsed.hostname;
  const title = typeof source.title === 'string' ? redactText(source.title)
    .replace(/[\s\uE200-\uE202\u202A-\u202E\u2066-\u2069]+/g, ' ').trim()
    .replace(/[\\\[\]*_~\x60|]/g, '\\$&') : '';
  return { href, host, title };
}

function indexSources(citations) {
  const links = new Map();
  const byRef = new Map();
  for (const source of citations) {
    const link = linkSource(source);
    if (!link) continue;
    if (!links.has(link.href)) links.set(link.href, { ...link, number: links.size + 1 });
    else if (link.title) links.get(link.href).title ||= link.title;
    for (const key of [...(source.ref_ids || []), ...(source.ref_groups || [])]) {
      if (!byRef.has(key)) byRef.set(key, new Set());
      byRef.get(key).add(link.href);
    }
  }
  return { links, byRef };
}

export function renderSearchCitations(text, citations = []) {
  if (typeof text !== 'string' || !text.includes('\uE200cite')) return text;
  const { links, byRef } = indexSources(citations);
  const used = new Set();
  let unresolved = false;
  const body = text.replace(codeOrMarker, (token, fence, code, group, offset) => {
    if (!group) return token;
    const ids = group.split('\uE202').filter(Boolean);
    const groupLinks = ids.length > 1 && byRef.get(ids.join('|'));
    const hrefs = new Set(groupLinks || []);
    for (const id of ids) {
      const matches = byRef.get(id);
      if (matches?.size === 1) hrefs.add(matches.values().next().value);
      else if (!groupLinks) unresolved = true;
    }
    if (!hrefs.size) return '';
    const space = offset && !/\s/.test(text[offset - 1]) ? ' ' : '';
    return space + [...hrefs].map(href => {
      used.add(href);
      const { number, host } = links.get(href);
      return '[' + number + ' · ' + host + '](' + href + ')';
    }).join(' ');
  });
  if (!unresolved) return body;
  const remaining = [...links.values()].filter(({ href }) => !used.has(href) && !body.includes(href));
  if (!remaining.length) return body.trim() ? body.trimEnd() : '未提供可用的来源链接。';
  const entries = remaining.map(({ href, host, title }) =>
    '- [' + (title ? title + ' · ' : '') + host + '](' + href + ')');
  return [body.trimEnd(), '**参考来源**\n' + entries.join('\n')].filter(Boolean).join('\n\n');
}
