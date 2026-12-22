import { findClosingBackticks } from './markdown-tokens.js';

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const HR_RE = /^ {0,3}(?:([-*_])(?:[ \t]*\1){2,})[ \t]*$/;
const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
const UL_ITEM_RE = /^( *)([-*+])[ \t]+(.*)$/;
const OL_ITEM_RE = /^( *)(\d{1,9})([.)])[ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+([\s\S]*)$/;
const MAX_BLOCK_DEPTH = 8;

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

function listItemLines(lines, i, itemMatch, kind, baseIndent) {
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
  return { itemLines, nextIdx: i };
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

    const { itemLines, nextIdx } = listItemLines(lines, i, itemMatch, kind, baseIndent);
    i = nextIdx;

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

function parseQuoteBlock(lines, i, depth) {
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
  return { block: { type: 'blockquote', blocks: innerBlocks }, nextIdx: i };
}

function parseTableBlock(lines, i, tableHead) {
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
  return { block: { type: 'table', headers: tableHead.headers, alignments: tableHead.alignments, rows }, nextIdx: i };
}

function parseFencedBlock(lines, i, fence) {
  const codeLines = [];
  const closeRe = new RegExp(`^ {0,3}${fence.fenceChar}{${fence.fenceLen},}\\s*$`);
  i++;
  while (i < lines.length && !closeRe.test(lines[i])) {
    codeLines.push(lines[i]);
    i++;
  }
  if (i < lines.length && closeRe.test(lines[i])) i++;
  return { block: { type: 'code', lang: fence.lang, code: codeLines.join('\n') }, nextIdx: i };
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
      const parsed = parseFencedBlock(lines, i, fence);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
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
      const parsed = parseQuoteBlock(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // 6. GFM Pipe Table.
    if (i + 1 < lines.length) {
      const tableHead = parseTableAlignments(lines[i + 1], line);
      if (tableHead) {
        const parsed = parseTableBlock(lines, i, tableHead);
        blocks.push(parsed.block);
        i = parsed.nextIdx;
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
