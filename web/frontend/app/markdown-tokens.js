export const ESCAPABLE_PUNCT = new Set('\\`*_{}[]()#+-.!|>~');
const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const SPACE_RE = /\s/;

export function isWordChar(ch) {
  return Boolean(ch && WORD_CHAR_RE.test(ch));
}

export function isSpace(ch) {
  return Boolean(ch && SPACE_RE.test(ch));
}

export function findClosingBackticks(text, start, count) {
  let i = start;
  while (i < text.length) {
    if (text[i] === '`') {
      let end = i;
      while (end < text.length && text[end] === '`') end++;
      if (end - i === count) return i;
      i = end;
    } else {
      i++;
    }
  }
  return -1;
}

export function findMatchingBracket(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        i = close + run;
        continue;
      }
      i += run;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

export function parseLinkDestination(text, openParenIdx) {
  let i = openParenIdx + 1;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  if (i >= text.length) return null;

  if (text[i] === '<') {
    const endAngle = text.indexOf('>', i + 1);
    if (endAngle === -1) return null;
    const url = text.slice(i + 1, endAngle).trim();
    let close = endAngle + 1;
    while (close < text.length && text[close] !== ')') {
      if (text[close] === '\n') return null;
      close++;
    }
    if (close >= text.length || text[close] !== ')') return null;
    return { url, endIdx: close };
  }

  let depth = 0;
  const urlStart = i;
  let urlEnd = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '\n') return null;
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth === 0) {
        urlEnd = i;
        break;
      }
      depth--;
    } else if ((ch === ' ' || ch === '\t') && depth === 0) {
      urlEnd = i;
      // Skip optional quoted title until closing ')'
      while (i < text.length && text[i] !== ')') {
        if (text[i] === '\\' && i + 1 < text.length) { i += 2; continue; }
        if (text[i] === '\n') return null;
        i++;
      }
      if (i >= text.length || text[i] !== ')') return null;
      return { url: text.slice(urlStart, urlEnd).trim(), endIdx: i };
    }
    i++;
  }
  if (urlEnd === -1 || i >= text.length || text[i] !== ')') return null;
  return { url: text.slice(urlStart, urlEnd).trim(), endIdx: i };
}

export function findClosingDelimiter(text, start, delim, { intrawordGuard = false, requireTightClose = false } = {}) {
  const len = delim.length;
  const firstChar = delim[0];
  let i = start;
  while (i <= text.length - len) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        i = close + run;
        continue;
      }
      i += run;
      continue;
    }
    if (text.startsWith(delim, i)) {
      const prev = i > 0 ? text[i - 1] : '';
      const next = i + len < text.length ? text[i + len] : '';
      // Avoid matching inside a longer run of the same char unless it is a valid closing run.
      const insideLonger = (len === 1 && (prev === firstChar || next === firstChar));
      if (!insideLonger) {
        const inner = text.slice(start, i);
        const hasContent = inner.trim().length > 0;
        const tightOk = !requireTightClose || !isSpace(prev);
        const wordOk = !intrawordGuard || !isWordChar(next);
        if (hasContent && tightOk && wordOk) return i;
      }
    }
    i++;
  }
  return -1;
}
