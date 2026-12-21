import { esc } from './dom.js';

const ESCAPABLE_PUNCT = new Set('\\`*_{}[]()#+-.!|>~');
const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const SPACE_RE = /\s/;
const BARE_LINK_RE = /^(?:https?:\/\/[^\s<>"']+|\/(?:api\/(?:files|attachments|workspaces|games|releases)\/[^\s<>"']+|view(?:[/?#][^\s<>"']*)?))/i;
const TRAILING_PUNCT_RE = /[.,;:!?。，；：！？）】》]+$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const HR_RE = /^ {0,3}(?:([-*_])(?:[ \t]*\1){2,})[ \t]*$/;
const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
const UL_ITEM_RE = /^( *)([-*+])[ \t]+(.*)$/;
const OL_ITEM_RE = /^( *)(\d{1,9})([.)])[ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+([\s\S]*)$/;
const MAX_BLOCK_DEPTH = 8;

export function safeHref(raw) {
  const value = String(raw || '').trim();
  if (/^https?:\/\/[^\s<>"']+$/i.test(value)) return value;
  if (/^\/(?!\/)[^\s<>"']*$/.test(value)) return value;
  return '';
}

function isWordChar(ch) {
  return Boolean(ch && WORD_CHAR_RE.test(ch));
}

function isSpace(ch) {
  return Boolean(ch && SPACE_RE.test(ch));
}

function findClosingBackticks(text, start, count) {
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

function findMatchingBracket(text, openIdx) {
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

function parseLinkDestination(text, openParenIdx) {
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

function findClosingDelimiter(text, start, delim, { intrawordGuard = false, requireTightClose = false } = {}) {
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

    // Markdown image ![alt](url) -> render as safe clickable link (never inject untrusted external <img>).
    if (!inLink && ch === '!' && text[i + 1] === '[') {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const href = safeHref(dest.url);
          if (href) {
            const alt = text.slice(i + 2, closeBracket).trim();
            out += `<a class="message-link md-image-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(alt || '查看图片')}</a>`;
            i = dest.endIdx + 1;
            continue;
          }
        }
      }
    }

    // Markdown link [label](url).
    if (!inLink && ch === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const href = safeHref(dest.url);
          if (href) {
            const label = text.slice(i + 1, closeBracket);
            const renderedLabel = label ? renderInline(label, { inLink: true }) : esc(href);
            out += `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`;
            i = dest.endIdx + 1;
            continue;
          }
        }
      }
    }

    // Angle-bracket autolink <https://...>.
    if (!inLink && ch === '<') {
      const closeAngle = text.indexOf('>', i + 1);
      if (closeAngle !== -1 && closeAngle - i <= 2050) {
        const candidate = text.slice(i + 1, closeAngle);
        if (/^https?:\/\/[^\s<>"']+$/i.test(candidate)) {
          const href = safeHref(candidate);
          if (href) {
            out += `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(href)}</a>`;
            i = closeAngle + 1;
            continue;
          }
        }
      }
    }

    // Bare URL or Summon relative route (/api/... or /view...).
    if (!inLink && (ch === 'h' || ch === 'H' || (ch === '/' && (i === 0 || !/[A-Za-z0-9._~-]/.test(text[i - 1]))))) {
      const m = BARE_LINK_RE.exec(text.slice(i));
      if (m) {
        const { url, trailing } = trimBalancedUrl(m[0]);
        const href = safeHref(url);
        if (href) {
          out += `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
          i += url.length;
          if (trailing) {
            // Let trailing punctuation be processed normally (or appended directly).
            out += esc(trailing);
            i += trailing.length;
          }
          continue;
        }
      }
    }

    // Strikethrough ~~text~~.
    if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
      const close = findClosingDelimiter(text, i + 2, '~~', { requireTightClose: true });
      if (close !== -1) {
        out += `<del>${renderInline(text.slice(i + 2, close), opts)}</del>`;
        i = close + 2;
        continue;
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
            out += `<strong><em>${renderInline(text.slice(i + 3, close3), opts)}</em></strong>`;
            i = close3 + 3;
            continue;
          }
          // Handle nested forms like ***bold** and italic* or ***italic* and bold**
          const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), { intrawordGuard: isUnderscore });
          const close1 = findClosingDelimiter(text, i + 1, ch, { intrawordGuard: isUnderscore, requireTightClose: true });
          if (close2 !== -1 && (close1 === -1 || close2 > close1)) {
            out += `<strong>${renderInline(text.slice(i + 2, close2), opts)}</strong>`;
            i = close2 + 2;
            continue;
          }
          if (close1 !== -1) {
            out += `<em>${renderInline(text.slice(i + 1, close1), opts)}</em>`;
            i = close1 + 1;
            continue;
          }
        }

        // 2. **...** or __...__
        if (text[i + 1] === ch && text[i + 2] !== ch && !isSpace(text[i + 2])) {
          const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), {
            intrawordGuard: isUnderscore,
            requireTightClose: false,
          });
          if (close2 !== -1) {
            out += `<strong>${renderInline(text.slice(i + 2, close2), opts)}</strong>`;
            i = close2 + 2;
            continue;
          }
        }

        // 3. *...* or _..._
        if (text[i + 1] !== ch && !isSpace(text[i + 1])) {
          const close1 = findClosingDelimiter(text, i + 1, ch, {
            intrawordGuard: isUnderscore,
            requireTightClose: true,
          });
          if (close1 !== -1) {
            out += `<em>${renderInline(text.slice(i + 1, close1), opts)}</em>`;
            i = close1 + 1;
            continue;
          }
        }
      }
    }

    out += esc(ch);
    i++;
  }

  return out;
}

export function splitTableRow(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return [];
  const cells = [];
  let current = '';
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (trimmed[i + run] === '`') run++;
      const close = findClosingBackticks(trimmed, i + run, run);
      if (close !== -1) {
        current += trimmed.slice(i, close + run);
        i = close + run;
        continue;
      }
      current += trimmed.slice(i, i + run);
      i += run;
      continue;
    }
    if (ch === '|') {
      cells.push(current);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current);

  if (trimmed.startsWith('|')) cells.shift();
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop();
  return cells.map(c => c.trim());
}

function parseTableAlignments(separatorLine, headerLine) {
  if (!separatorLine || !headerLine) return null;
  if (!separatorLine.includes('|') || !headerLine.includes('|')) return null;
  const sepCells = splitTableRow(separatorLine);
  const headerCells = splitTableRow(headerLine);
  if (!sepCells.length || !headerCells.length) return null;
  if (sepCells.length !== headerCells.length) return null;
  const alignments = [];
  for (const cell of sepCells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : '');
  }
  return { headers: headerCells, alignments };
}

function isFenceOpen(line) {
  const m = FENCE_OPEN_RE.exec(line);
  if (!m) return null;
  const fenceChar = m[1][0];
  const info = m[2] || '';
  if (fenceChar === '`' && info.includes('`')) return null;
  return { fenceChar, fenceLen: m[1].length, lang: info.trim().split(/\s+/)[0] || '' };
}

function matchListItem(line) {
  if (HR_RE.test(line)) return null;
  let m = UL_ITEM_RE.exec(line);
  if (m) {
    return {
      kind: 'ul',
      indent: m[1].length,
      contentIndent: m[1].length + 2,
      start: 1,
      text: m[3],
    };
  }
  m = OL_ITEM_RE.exec(line);
  if (m) {
    return {
      kind: 'ol',
      indent: m[1].length,
      contentIndent: m[1].length + m[2].length + 2,
      start: Number(m[2]) || 1,
      text: m[4],
    };
  }
  return null;
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  if (!line || /^\s*$/.test(line)) return false;
  if (isFenceOpen(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  if (idx + 1 < lines.length && parseTableAlignments(lines[idx + 1], line)) return true;
  if (matchListItem(line)) return true;
  return false;
}

function countLeadingSpaces(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') count++;
  return count;
}

function parseListBlock(lines, startIdx, depth) {
  const first = matchListItem(lines[startIdx]);
  const kind = first.kind;
  const baseIndent = first.indent;
  const start = first.start;
  const items = [];
  let i = startIdx;

  while (i < lines.length) {
    const itemMatch = matchListItem(lines[i]);
    if (!itemMatch || itemMatch.kind !== kind || itemMatch.indent > baseIndent + 1 || itemMatch.indent < baseIndent) {
      break;
    }

    const contentIndent = itemMatch.contentIndent;
    const itemLines = [itemMatch.text];
    i++;

    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*$/.test(line)) {
        // Peek ahead past consecutive blank lines.
        let next = i + 1;
        while (next < lines.length && /^\s*$/.test(lines[next])) next++;
        if (next >= lines.length) {
          i = next;
          break;
        }
        const nextLine = lines[next];
        const nextIndent = countLeadingSpaces(nextLine);
        const nextSibling = matchListItem(nextLine);
        if (nextSibling && nextSibling.kind === kind && nextSibling.indent >= baseIndent && nextSibling.indent <= baseIndent + 1) {
          // Loose list: next sibling item starts after blank line.
          i = next;
          break;
        }
        if (nextIndent >= baseIndent + 2) {
          itemLines.push('');
          i++;
          continue;
        }
        i = next;
        break;
      }

      const indent = countLeadingSpaces(line);
      if (indent >= baseIndent + 2) {
        const strip = Math.min(indent, contentIndent);
        itemLines.push(line.slice(strip));
        i++;
        continue;
      }

      // Same-level or outdented line: stop if it starts any block or another list item.
      if (isBlockStart(lines, i)) break;

      // Lazy continuation line.
      itemLines.push(line.trimStart());
      i++;
    }

    let task = null;
    if (kind === 'ul' && itemLines.length) {
      const tm = TASK_PREFIX_RE.exec(itemLines[0]);
      if (tm) {
        task = { checked: tm[1].toLowerCase() === 'x' };
        itemLines[0] = tm[2];
      }
    }

    const hasSubStructure = (
      isBlockStart(itemLines, 0) ||
      (itemLines.length > 1 && (
        itemLines.some(l => /^\s*$/.test(l)) ||
        itemLines.slice(1).some((_, offset) => isBlockStart(itemLines, offset + 1))
      ))
    );

    if (hasSubStructure && depth < MAX_BLOCK_DEPTH) {
      items.push({ inline: null, blocks: parseBlocks(itemLines.join('\n'), depth + 1), task });
    } else {
      items.push({ inline: itemLines.join('\n'), blocks: null, task });
    }
  }

  return { block: { type: 'list', kind, start, items }, nextIdx: i };
}

export function parseBlocks(raw, depth = 0) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Blank lines.
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // 2. Fenced code blocks.
    const fence = isFenceOpen(line);
    if (fence) {
      const codeLines = [];
      const closeRe = new RegExp(`^ {0,3}${fence.fenceChar}{${fence.fenceLen},}\\s*$`);
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && closeRe.test(lines[i])) i++;
      blocks.push({ type: 'code', lang: fence.lang, code: codeLines.join('\n') });
      continue;
    }

    // 3. ATX headings.
    const hm = HEADING_RE.exec(line);
    if (hm) {
      blocks.push({ type: 'heading', level: hm[1].length, text: hm[2].trim() });
      i++;
      continue;
    }

    // 4. Horizontal rule.
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 5. Blockquote.
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const qm = BLOCKQUOTE_RE.exec(lines[i]);
        if (qm) {
          quoteLines.push(qm[1]);
          i++;
        } else {
          break;
        }
      }
      const innerBlocks = depth < MAX_BLOCK_DEPTH
        ? parseBlocks(quoteLines.join('\n'), depth + 1)
        : [{ type: 'paragraph', text: quoteLines.join('\n') }];
      blocks.push({ type: 'blockquote', blocks: innerBlocks });
      continue;
    }

    // 6. GFM Pipe Table.
    if (i + 1 < lines.length) {
      const tableHead = parseTableAlignments(lines[i + 1], line);
      if (tableHead) {
        const colCount = tableHead.alignments.length;
        const rows = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i];
          if (/^\s*$/.test(rowLine) || !rowLine.includes('|')) break;
          if (isFenceOpen(rowLine) || HEADING_RE.test(rowLine) || HR_RE.test(rowLine) || BLOCKQUOTE_RE.test(rowLine)) break;
          const cells = splitTableRow(rowLine);
          if (cells.length < colCount) {
            while (cells.length < colCount) cells.push('');
          } else if (cells.length > colCount) {
            const overflow = cells.splice(colCount - 1).join(' | ');
            cells.push(overflow);
          }
          rows.push(cells);
          i++;
        }
        blocks.push({ type: 'table', headers: tableHead.headers, alignments: tableHead.alignments, rows });
        continue;
      }
    }

    // 7. Lists (ordered / unordered / task / nested).
    if (matchListItem(line)) {
      const parsed = parseListBlock(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // 8. Paragraph.
    const paraLines = [line];
    i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderBlocks(blocks) {
  let out = '';
  for (const b of blocks) {
    if (b.type === 'paragraph') {
      out += `<p>${renderInline(b.text)}</p>`;
    } else if (b.type === 'heading') {
      out += `<h${b.level} class="md-h md-h${b.level}">${renderInline(b.text)}</h${b.level}>`;
    } else if (b.type === 'hr') {
      out += '<hr class="md-hr">';
    } else if (b.type === 'code') {
      out += `<div class="code-block"><div class="code-head"><span>${esc(b.lang || 'code')}</span><button type="button" class="code-copy" data-action="copy-code">复制</button></div><pre><code>${esc(b.code)}</code></pre></div>`;
    } else if (b.type === 'blockquote') {
      out += `<blockquote class="md-quote">${renderBlocks(b.blocks)}</blockquote>`;
    } else if (b.type === 'table') {
      const thead = b.headers.map((cell, idx) => {
        const align = b.alignments[idx];
        const attr = align ? ` style="text-align:${align}"` : '';
        return `<th${attr}>${renderInline(cell)}</th>`;
      }).join('');
      const tbody = b.rows.map(row => `<tr>${row.map((cell, idx) => {
        const align = b.alignments[idx];
        const attr = align ? ` style="text-align:${align}"` : '';
        return `<td${attr}>${renderInline(cell)}</td>`;
      }).join('')}</tr>`).join('');
      out += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thead}</tr></thead>${tbody ? `<tbody>${tbody}</tbody>` : ''}</table></div>`;
    } else if (b.type === 'list') {
      const hasTasks = b.kind === 'ul' && b.items.some(it => it.task);
      const tag = b.kind === 'ol' ? 'ol' : 'ul';
      const startAttr = b.kind === 'ol' && b.start !== 1 ? ` start="${b.start}"` : '';
      const cls = hasTasks ? 'md-list md-task-list' : 'md-list';
      const itemsHtml = b.items.map(item => {
        const body = item.blocks ? renderBlocks(item.blocks) : renderInline(item.inline || '');
        if (item.task) {
          return `<li class="md-task-item${item.task.checked ? ' is-checked' : ''}"><span class="md-task-box" aria-hidden="true">${item.task.checked ? '✓' : ''}</span><div class="md-task-body">${body}</div></li>`;
        }
        return `<li>${body}</li>`;
      }).join('');
      out += `<${tag} class="${cls}"${startAttr}>${itemsHtml}</${tag}>`;
    }
  }
  return out;
}

const richTextCache = new Map();

export function richText(value) {
  const raw = String(value || '');
  if (!raw) return '';
  const cached = richTextCache.get(raw);
  if (cached !== undefined) return cached;

  const blocks = parseBlocks(raw);
  const result = blocks.length ? renderBlocks(blocks) : `<p>${esc(raw)}</p>`;

  if (richTextCache.size >= 600) {
    const oldest = richTextCache.keys().next().value;
    if (oldest !== undefined) richTextCache.delete(oldest);
  }
  richTextCache.set(raw, result);
  return result;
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

    if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
      const close = findClosingDelimiter(text, i + 2, '~~', { requireTightClose: true });
      if (close !== -1) {
        out += stripInlineMarkdown(text.slice(i + 2, close));
        i = close + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const prev = i > 0 ? text[i - 1] : '';
      const isUnderscore = ch === '_';
      if (!isUnderscore || !isWordChar(prev)) {
        if (text.startsWith(ch.repeat(3), i) && !isSpace(text[i + 3])) {
          const close3 = findClosingDelimiter(text, i + 3, ch.repeat(3), { intrawordGuard: isUnderscore });
          if (close3 !== -1) {
            out += stripInlineMarkdown(text.slice(i + 3, close3));
            i = close3 + 3;
            continue;
          }
        }
        if (text[i + 1] === ch && text[i + 2] !== ch && !isSpace(text[i + 2])) {
          const close2 = findClosingDelimiter(text, i + 2, ch.repeat(2), { intrawordGuard: isUnderscore });
          if (close2 !== -1) {
            out += stripInlineMarkdown(text.slice(i + 2, close2));
            i = close2 + 2;
            continue;
          }
        }
        if (text[i + 1] !== ch && !isSpace(text[i + 1])) {
          const close1 = findClosingDelimiter(text, i + 1, ch, { intrawordGuard: isUnderscore, requireTightClose: true });
          if (close1 !== -1) {
            out += stripInlineMarkdown(text.slice(i + 1, close1));
            i = close1 + 1;
            continue;
          }
        }
        // Strip unmatched/orphan multi-star markers (e.g. truncated preview starting with ** or ***).
        if (!isUnderscore && text[i + 1] === '*') {
          let run = 2;
          while (i + run < n && text[i + run] === '*') run++;
          i += run;
          continue;
        }
      }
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
