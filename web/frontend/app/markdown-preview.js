import {
  isSpace, findClosingDelimiter, isWordChar, ESCAPABLE_PUNCT, findClosingBackticks,
  findMatchingBracket, parseLinkDestination,
} from './markdown-tokens.js';
import { parseBlocks } from './markdown-blocks.js';

function previewEmphasis(text, i, ch, n) {
  if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
    const close = findClosingDelimiter(text, i + 2, '~~', { requireTightClose: true });
    if (close !== -1) {
      return { value: stripInlineMarkdown(text.slice(i + 2, close)), next: close + 2 };
    }
  }

  if (ch === '*' || ch === '_') {
    const prev = i > 0 ? text[i - 1] : '';
    const isUnderscore = ch === '_';
    if (!isUnderscore || !isWordChar(prev)) {
      if (text.startsWith(ch.repeat(3), i) && !isSpace(text[i + 3])) {
        const close3 = findClosingDelimiter(text, i + 3, ch.repeat(3), { intrawordGuard: isUnderscore });
        if (close3 !== -1) {
          return { value: stripInlineMarkdown(text.slice(i + 3, close3)), next: close3 + 3 };
        }
      }
      if (text[i + 1] === ch && text[i + 2] !== ch && !isSpace(text[i + 2])) {
        const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), { intrawordGuard: isUnderscore });
        if (close2 !== -1) {
          return { value: stripInlineMarkdown(text.slice(i + 2, close2)), next: close2 + 2 };
        }
      }
      if (text[i + 1] !== ch && !isSpace(text[i + 1])) {
        const close1 = findClosingDelimiter(text, i + 1, ch, { intrawordGuard: isUnderscore, requireTightClose: true });
        if (close1 !== -1) {
          return { value: stripInlineMarkdown(text.slice(i + 1, close1)), next: close1 + 1 };
        }
      }
      // Strip unmatched/orphan multi-star markers (e.g. truncated preview starting with ** or ***).
      if (!isUnderscore && text[i + 1] === '*') {
        let run = 2;
        while (i + run < n && text[i + run] === '*') run++;
        return { value: '', next: i + run };
      }
    }
  }
  return null;
}

function stripInlineMarkdown(text) {
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < n && ESCAPABLE_PUNCT.has(text[i + 1])) {
      out += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === '`') {
      let run = 1;
      while (i + run < n && text[i + run] === '`') run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        let code = text.slice(i + run, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out += code;
        i = close + run;
        continue;
      }
      // Drop stray backticks in previews.
      i += run;
      continue;
    }

    if (ch === '!' && text[i + 1] === '[') {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const alt = text.slice(i + 2, closeBracket).trim();
          out += alt || '[图片]';
          i = dest.endIdx + 1;
          continue;
        }
      }
    }

    if (ch === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const label = text.slice(i + 1, closeBracket);
          out += stripInlineMarkdown(label || dest.url);
          i = dest.endIdx + 1;
          continue;
        }
      }
    }

    const token = previewEmphasis(text, i, ch, n);
    if (token) {
      out += token.value;
      i = token.next;
      continue;
    }
    out += ch;
    i++;
  }

  return out;
}

function blocksToPlainLines(blocks, { singleLine = true } = {}) {
  const lines = [];
  for (const b of blocks) {
    if (b.type === 'paragraph') {
      const parts = b.text.split('\n').map(l => stripInlineMarkdown(l).trim()).filter(Boolean);
      if (parts.length) lines.push(singleLine ? parts.join(' ') : parts.join('\n'));
    } else if (b.type === 'heading') {
      const text = stripInlineMarkdown(b.text).trim();
      if (text) lines.push(text);
    } else if (b.type === 'hr') {
      // Omit horizontal rules in message previews.
    } else if (b.type === 'code') {
      const clean = b.code.trim();
      if (clean) {
        lines.push(singleLine ? clean.replace(/\s+/g, ' ') : clean);
      } else if (b.lang) {
        lines.push(`[${b.lang}]`);
      }
    } else if (b.type === 'blockquote') {
      const inner = blocksToPlainLines(b.blocks, { singleLine });
      if (inner.length) lines.push(singleLine ? inner.join(' ') : inner.join('\n'));
    } else if (b.type === 'table') {
      const head = b.headers.map(c => stripInlineMarkdown(c).trim()).filter(Boolean).join(' · ');
      if (head) lines.push(head);
      for (const row of b.rows) {
        const rowText = row.map(c => stripInlineMarkdown(c).trim()).filter(Boolean).join(' · ');
        if (rowText) lines.push(rowText);
      }
    } else if (b.type === 'list') {
      let num = b.start;
      for (const item of b.items) {
        const body = item.blocks
          ? blocksToPlainLines(item.blocks, { singleLine }).join(singleLine ? ' ' : '\n')
          : stripInlineMarkdown(item.inline || '').replace(/\s+/g, ' ').trim();
        const prefix = item.task
          ? (item.task.checked ? '☑ ' : '☐ ')
          : b.kind === 'ol'
            ? `${num}. `
            : (singleLine ? '' : '• ');
        if (b.kind === 'ol') num++;
        if (body) lines.push(`${prefix}${body}`);
      }
    }
  }
  return lines;
}

const stripCache = new Map();

export function stripMarkdown(value, { singleLine = true } = {}) {
  const raw = String(value || '');
  if (!raw.trim()) return '';
  const key = `${singleLine ? '1' : '0'}:${raw}`;
  const cached = stripCache.get(key);
  if (cached !== undefined) return cached;

  const blocks = parseBlocks(raw);
  const plainLines = blocksToPlainLines(blocks, { singleLine });
  const result = singleLine
    ? plainLines.join(' ').replace(/\s+/g, ' ').trim()
    : plainLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  if (stripCache.size >= 600) {
    const oldest = stripCache.keys().next().value;
    if (oldest !== undefined) stripCache.delete(oldest);
  }
  stripCache.set(key, result);
  return result;
}
