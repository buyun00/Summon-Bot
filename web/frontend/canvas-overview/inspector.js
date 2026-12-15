import { ctx, cv, executionSummary, memoryText } from './state.js';

function renderInspector() {
  if (!cv.inspector) return '';
  const { esc, icon, avatar, labels } = ctx;
  const ins = cv.inspector;

  let title = '', subtitle = '', body = '', footer = '';

  if (ins.kind === 'execution') {
    ({ title, subtitle, body, footer } = renderExecutionInspector(ins));
  } else if (ins.kind === 'memory') {
    const mem = ins.memory;
    title = '沉淀记忆';
    subtitle = [ins.room?.name, ins.bot?.name].filter(Boolean).join(' · ');
    const scope = ctx.formatMemoryScope(mem.applies_to);
    body = `<div class="cv-ins-summary-card">
        <div class="cv-ins-badges"><span class="cv-chip">${esc(scope)}</span></div>
        <p class="cv-ins-mem-full">${esc(memoryText(mem))}</p>
      </div>
      ${mem.sources?.length ? `<div class="cv-ins-sources"><small class="subtle">来源依据</small><div class="reference-list">${mem.sources.map(r => ctx.renderReference(r)).join('')}</div></div>` : ''}`;
    footer = ins.bot ? `<div class="cv-ins-footer"><button type="button" class="secondary-button small-button" data-action="edit-bot" data-id="${esc(ins.bot.id)}">编辑 Bot</button></div>` : '';
  } else if (ins.kind === 'file') {
    const base = ins.file;
    const item = cv.inspectorData || base;
    title = item.name || item.path || '资料';
    const latestRev = item.latest_revision ?? item.revision ?? 1;
    const isHistorical = latestRev && item.revision && item.revision !== latestRev;
    subtitle = `修订 v${item.revision ?? 1}${isHistorical ? `（历史版本 · 最新 v${latestRev}）` : ' · 当前正式版'}`;
    const revHistory = Array.isArray(item.revisions) && item.revisions.length > 1
      ? `<div class="cv-ins-revs">${item.revisions.map(rev => `<button type="button" class="${rev.revision === item.revision ? 'primary-button' : 'secondary-button'} small-button" data-cv-file-rev="${esc(rev.revision)}" data-cv-file-id="${esc(item.id)}">v${esc(rev.revision)}</button>`).join('')}</div>`
      : '';
    const rawDownload = item.id ? `/api/files/${encodeURIComponent(item.id)}/download` : '';
    const rawLink = typeof item.url === 'string' && (item.url === rawDownload || item.url.startsWith(rawDownload + '?revision=')) ? item.url : rawDownload;
    const link = rawLink ? (window.SummonHub?.apiPath?.(rawLink) || rawLink) : '';
    body = `${revHistory}
        ${cv.inspectorLoading ? '<p class="subtle" style="font-size:var(--text-caption)">正在读取资料内容…</p>' : ''}
        ${typeof item.content === 'string' ? `<pre class="cv-ins-doc">${esc(item.content)}</pre>` : item.content_status === 'unavailable' ? '<p class="subtle">文件内容不可用</p>' : ''}
        ${item.sources?.length ? `<div class="cv-ins-sources"><small class="subtle">修订来源</small><div class="reference-list">${item.sources.map(r => ctx.renderReference(r)).join('')}</div></div>` : ''}`;
    footer = `<div class="cv-ins-footer">
        ${link ? `<a class="secondary-button small-button" href="${esc(link)}" download>下载</a>` : ''}
        ${cv.inspectorData && !isHistorical && item.path && typeof item.content === 'string' ? `<button type="button" class="primary-button small-button" data-cv-edit-file>编辑资料</button>` : ''}
      </div>`;
  } else if (ins.kind === 'bot') {
    const bot = ctx.botById(ins.botId) || (ctx.state.archivedBots || []).find(b => b.id === ins.botId);
    if (!bot) return '';
    title = bot.name;
    const roleEntry = bot.role_id && (ctx.state.roles || []).find(r => r.id === bot.role_id);
    subtitle = roleEntry ? `${roleEntry.name} · r${bot.revision ?? 1}` : `r${bot.revision ?? 1}`;
    body = `<div class="cv-ins-bot-hero">${avatar(bot.id, 64, '')}<div><strong>${esc(bot.name)}</strong><small>${esc(ctx.formatBotModelSummary(bot))}</small></div></div>
        ${bot.public_duty ? `<p class="cv-ins-headline">${esc(bot.public_duty)}</p>` : ''}
        ${bot.instructions ? `<details class="cv-ins-debug" open><summary>人设与指令</summary><pre class="cv-ins-doc">${esc(bot.instructions)}</pre></details>` : ''}`;
    footer = `<div class="cv-ins-footer">
        ${!bot.archived_at ? `<button type="button" class="primary-button small-button" data-action="edit-bot" data-id="${esc(bot.id)}">编辑 Bot</button>` : ''}
        ${ctx.renderBotControls(bot)}
      </div>`;
  }

  return `<aside class="cv-inspector" role="complementary" aria-label="详情抽屉">
      <header class="cv-inspector-head">
        <div class="cv-inspector-title"><strong>${esc(title)}</strong>${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</div>
        <button type="button" class="icon-button" data-cv-close-inspector aria-label="关闭详情">${icon('close', 18)}</button>
      </header>
      <div class="cv-inspector-body">${body}</div>
      ${footer}
    </aside>`;
}

function renderExecutionInspector(ins) {
  const { esc, labels } = ctx;
  const base = ins.exec;
  const detail = cv.inspectorData || base;
  const ref = detail.execution_ref || base.execution_ref;
  const isLive = ctx.LIVE_EXEC_STATUSES.has(detail.status);
  const needsInput = ['needs_input', 'awaiting_input'].includes(detail.status);
  const error = ctx.executionError(detail);
  const summary = executionSummary(detail);
  const title = ctx.executionLabel(detail);
  const subtitle = [ins.room?.name, ins.bot?.name || (detail.bot_id ? ctx.nameOf(detail.bot_id) : '')].filter(Boolean).join(' · ');

  const rawOutput = [];
  if (detail.output != null && detail.output !== detail.output_page?.text) {
    rawOutput.push(typeof detail.output === 'string' ? detail.output : JSON.stringify(detail.output, null, 2));
  }
  for (const entry of (detail.messages || [])) {
    const msg = entry.message || entry;
    const content = msg.content ?? msg.text ?? msg.output ?? msg;
    const display = Array.isArray(content) ? content.map(p => p.text ?? JSON.stringify(p)).join('\n')
      : typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    rawOutput.push(`[${msg.role || entry.type || '输出'}]\n${display}`);
  }
  for (const page of (detail.output_pages || (detail.output_page ? [detail.output_page] : []))) {
    if (page?.text) rawOutput.push(page.text);
  }

  const body = `<div class="cv-ins-summary-card">
        <div class="cv-ins-badges">
          <span class="cv-status-badge is-${needsInput ? 'warn' : isLive ? 'live' : detail.status === 'failed' ? 'error' : 'done'}">${esc(labels[detail.status] || detail.status || '未知')}</span>
          ${detail.model?.id ? `<span class="cv-chip">${esc(detail.model.id)}${detail.model.thinking_level ? ' · ' + esc(detail.model.thinking_level) : ''}</span>` : ''}
        </div>
        <p class="cv-ins-headline">${esc(summary)}</p>
        ${error ? `<p class="cv-ins-error">${esc(error)}</p>` : ''}
      </div>
      <dl class="cv-ins-facts">
        ${detail.updated_at || detail.created_at ? `<dt>更新时间</dt><dd>${esc(ctx.formatTime(detail.updated_at || detail.created_at, true))}</dd>` : ''}
        ${detail.origin_message_id ? `<dt>来源消息</dt><dd>${ctx.renderReference({ kind: 'event', id: detail.origin_message_id })}</dd>` : ''}
        ${detail.latest_call_id ? `<dt>最近调用</dt><dd>${ctx.renderReference({ kind: 'call', id: detail.latest_call_id })}</dd>` : ''}
      </dl>
      ${cv.inspectorLoading ? '<p class="subtle" style="font-size:var(--text-caption)">正在加载执行详情…</p>' : ''}
      ${rawOutput.length ? `<details class="cv-ins-debug"><summary>查看原始执行日志（排障）</summary><pre class="execution-output">${esc(rawOutput.join('\n\n'))}</pre></details>` : ''}`;

  const footer = `<div class="cv-ins-footer">
        ${ins.room ? `<button type="button" class="secondary-button small-button" data-cv-enter-room="${esc(ins.room.id)}">进入群聊</button>` : ''}
        ${detail.can_stop ? `<button type="button" class="secondary-button small-button" data-cv-stop-exec="${esc(ref.id)}" data-cv-stop-kind="${esc(ref.kind)}">打断运行</button>` : ''}
        ${detail.status === 'suspended' ? `<button type="button" class="primary-button small-button" data-action="retry-suspended" data-conversation="${esc(ref.id)}">重试运行</button>` : ''}
      </div>`;
  return { title, subtitle, body, footer };
}

export { renderInspector };
