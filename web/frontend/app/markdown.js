import { renderInline } from './markdown-inline.js';
import { esc } from './dom.js';
import { parseBlocks } from './markdown-blocks.js';

export { stripMarkdown } from './markdown-preview.js';
export { parseBlocks, splitTableRow } from './markdown-blocks.js';
export { renderInline, safeHref } from './markdown-inline.js';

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
