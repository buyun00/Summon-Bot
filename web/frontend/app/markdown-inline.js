import {
  findMatchingBracket, parseLinkDestination, isSpace, findClosingDelimiter, isWordChar,
  ESCAPABLE_PUNCT, findClosingBackticks,
} from './markdown-tokens.js';
import { esc } from './dom.js';

const BARE_LINK_RE = /^(?:https?:\/\/[^\s<>"']+|\/(?:api\/(?:files|attachments|workspaces|games|releases)\/[^\s<>"']+|view(?:[/?#][^\s<>"']*)?))/i;
const TRAILING_PUNCT_RE = /[.,;:!?。，；：！？）】》]+$/;

export function safeHref(raw) {
  const value = String(raw || '').trim();
  if (/^https?:\/\/[^\s<>"']+$/i.test(value)) return value;
  if (/^\/(?!\/)[^\s<>"']*$/.test(value)) return value;
  return '';
}

function trimBalancedUrl(rawUrl) {
  let url = rawUrl;
  let trailing = '';
  const punct = url.match(TRAILING_PUNCT_RE);
  if (punct) {
    trailing = punct[0];
    url = url.slice(0, -trailing.length);
  }
  // Balance trailing ')' characters that are not matched inside the URL itself.
  while (url.endsWith(')')) {
    let opens = 0;
    let closes = 0;
    for (const c of url) {
      if (c === '(') opens++;
      else if (c === ')') closes++;
    }
    if (closes > opens) {
      trailing = ')' + trailing;
      url = url.slice(0, -1);
    } else {
      break;
    }
  }
  return { url, trailing };
}

function inlineLink(text, i, ch) {
  // Markdown image ![alt](url) -> render as safe clickable link (never inject untrusted external <img>).
  if (ch === '!' && text[i + 1] === '[') {
    const closeBracket = findMatchingBracket(text, i + 1);
    if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
      const dest = parseLinkDestination(text, closeBracket + 1);
      if (dest) {
        const href = safeHref(dest.url);
        if (href) {
          const alt = text.slice(i + 2, closeBracket).trim();
          return { value: `<a class="message-link md-image-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(alt || '查看图片')}</a>`, next: dest.endIdx + 1 };
        }
      }
    }
  }

  // Markdown link [label](url).
  if (ch === '[') {
    const closeBracket = findMatchingBracket(text, i);
    if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
      const dest = parseLinkDestination(text, closeBracket + 1);
      if (dest) {
        const href = safeHref(dest.url);
        if (href) {
          const label = text.slice(i + 1, closeBracket);
          const renderedLabel = label ? renderInline(label, { inLink: true }) : esc(href);
          return { value: `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`, next: dest.endIdx + 1 };
        }
      }
    }
  }

  // Angle-bracket autolink <https://...>.
  if (ch === '<') {
    const closeAngle = text.indexOf('>', i + 1);
    if (closeAngle !== -1 && closeAngle - i <= 2050) {
      const candidate = text.slice(i + 1, closeAngle);
      if (/^https?:\/\/[^\s<>"']+$/i.test(candidate)) {
        const href = safeHref(candidate);
        if (href) {
          return { value: `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(href)}</a>`, next: closeAngle + 1 };
        }
      }
    }
  }

  // Bare URL or Summon relative route (/api/... or /view...).
  if (ch === 'h' || ch === 'H' || (ch === '/' && (i === 0 || !/[A-Za-z0-9._~-]/.test(text[i - 1])))) {
    const m = BARE_LINK_RE.exec(text.slice(i));
    if (m) {
      const { url, trailing } = trimBalancedUrl(m[0]);
      const href = safeHref(url);
      if (href) {
        return { value: `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` + (trailing ? esc(trailing) : ''), next: i + url.length + (trailing?.length || 0) };
      }
    }
  }
  return null;
}

function inlineEmphasis(text, i, ch, opts) {
  // Strikethrough ~~text~~.
  if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
    const close = findClosingDelimiter(text, i + 2, '~~', { requireTightClose: true });
    if (close !== -1) {
      return { value: `<del>${renderInline(text.slice(i + 2, close), opts)}</del>`, next: close + 2 };
    }
  }

  // Bold / italic with * or _.
  if (ch === '*' || ch === '_') {
    const prev = i > 0 ? text[i - 1] : '';
    const isUnderscore = ch === '_';
    if (!isUnderscore || !isWordChar(prev)) {
      // 1. ***...*** or ___...___
      if (text.startsWith(ch.repeat(3), i) && !isSpace(text[i + 3])) {
        const close3 = findClosingDelimiter(text, i + 3, ch.repeat(3), {
          intrawordGuard: isUnderscore,
          requireTightClose: false,
        });
        if (close3 !== -1) {
          return { value: `<strong><em>${renderInline(text.slice(i + 3, close3), opts)}</em></strong>`, next: close3 + 3 };
        }
        // Handle nested forms like ***bold** and italic* or ***italic* and bold**
        const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), { intrawordGuard: isUnderscore });
        const close1 = findClosingDelimiter(text, i + 1, ch, { intrawordGuard: isUnderscore, requireTightClose: true });
        if (close2 !== -1 && (close1 === -1 || close2 > close1)) {
          return { value: `<strong>${renderInline(text.slice(i + 2, close2), opts)}</strong>`, next: close2 + 2 };
        }
        if (close1 !== -1) {
          return { value: `<em>${renderInline(text.slice(i + 1, close1), opts)}</em>`, next: close1 + 1 };
        }
      }

      // 2. **...** or __...__
      if (text[i + 1] === ch && text[i + 2] !== ch && !isSpace(text[i + 2])) {
        const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), {
          intrawordGuard: isUnderscore,
          requireTightClose: false,
        });
        if (close2 !== -1) {
          return { value: `<strong>${renderInline(text.slice(i + 2, close2), opts)}</strong>`, next: close2 + 2 };
        }
      }

      // 3. *...* or _..._
      if (text[i + 1] !== ch && !isSpace(text[i + 1])) {
        const close1 = findClosingDelimiter(text, i + 1, ch, {
          intrawordGuard: isUnderscore,
          requireTightClose: true,
        });
        if (close1 !== -1) {
          return { value: `<em>${renderInline(text.slice(i + 1, close1), opts)}</em>`, next: close1 + 1 };
        }
      }
    }
  }
  return null;
}

export function renderInline(text, opts = {}) {
  const { inLink = false } = opts;
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    // Soft line break inside paragraph/cell/list item.
    if (ch === '\n') {
      out += '<br>';
      i++;
      continue;
    }

    // Backslash escape.
    if (ch === '\\' && i + 1 < n && ESCAPABLE_PUNCT.has(text[i + 1])) {
      out += esc(text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span.
    if (ch === '`') {
      let run = 1;
      while (i + run < n && text[i + run] === '`') run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        let code = text.slice(i + run, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out += `<code>${esc(code)}</code>`;
        i = close + run;
        continue;
      }
      out += esc('`'.repeat(run));
      i += run;
      continue;
    }

    const token = (!inLink && inlineLink(text, i, ch)) || inlineEmphasis(text, i, ch, opts);
    if (token) {
      out += token.value;
      i = token.next;
      continue;
    }
    out += esc(ch);
    i++;
  }

  return out;
}
