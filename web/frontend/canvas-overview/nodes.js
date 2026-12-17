import { cleanSummary, ctx, executionSummary, memoryText, relativeTime } from './state.js';

function renderNodeInner(node) {
  const { esc, icon, avatar, groupAvatar } = ctx;
  const hasKids = node.children.length > 0;
  const toggleDot = hasKids
    ? `<span class="cv-expand-pill ${node.expanded ? 'is-open' : ''}" aria-hidden="true">${node.expanded ? '‹' : `${node.children.length} ›`}</span>`
    : '';

  if (node.kind === 'room') {
    const { room, memberCount, execCount, liveCount, fileCount } = node.data;
    const archived = Boolean(room.archived_at);
    const stats = [
      `${memberCount} 位伙伴`,
      liveCount ? `<em class="cv-stat-live">${liveCount} 进行中</em>` : execCount ? `${execCount} 条执行` : '',
      fileCount ? `${fileCount} 份资料` : '',
    ].filter(Boolean).join(' · ');
    const attachedLabel = (room.attached_workspaces || []).map(w => w?.name).filter(Boolean).join(' · ');
    return `<div class="cv-node-body cv-room-node">
        <div class="cv-node-avatar">${groupAvatar(room, 44, '')}</div>
        <div class="cv-node-copy">
          <div class="cv-node-title-row">
            <strong>${esc(room.name)}</strong>
            ${archived ? '<span class="cv-chip">已归档</span>' : ''}
            ${liveCount ? '<i class="cv-live-dot" title="有任务正在进行"></i>' : ''}
          </div>
          ${attachedLabel ? `<div class="cv-node-sub">${icon('folder', 12)}<span>${esc(attachedLabel)}</span></div>` : ''}
          <div class="cv-node-meta">${stats}</div>
        </div>
        <button type="button" class="cv-quick-btn" data-cv-enter-room="${esc(room.id)}" title="进入群聊" aria-label="进入 ${esc(room.name)}">${icon('arrow', 14)}</button>
      </div>${toggleDot}`;
  }

  if (node.kind === 'archive-bucket') {
    const parts = [];
    if (node.data.archivedRooms) parts.push(`${node.data.archivedRooms} 个归档群`);
    if (node.data.otherBots) parts.push(`${node.data.otherBots} 位其他 Bot`);
    if (node.data.deletedFiles) parts.push(`${node.data.deletedFiles} 份归档资料`);
    return `<div class="cv-node-body cv-bucket-node">
        <span class="cv-bucket-icon">${icon('archive', 18)}</span>
        <div class="cv-node-copy">
          <strong>归档与未分组</strong>
          <div class="cv-node-meta">${esc(parts.join(' · '))}</div>
        </div>
      </div>${toggleDot}`;
  }

  if (node.kind === 'bot') {
    const { bot, room, badge, execCount, liveCount, needsInput, memCount, fileCount } = node.data;
    const duty = cleanSummary(bot.public_duty || (bot.instructions || '').split('\n')[0], '团队成员');
    const bits = [];
    if (execCount) bits.push(liveCount ? `<em class="cv-stat-live">${liveCount} 运行中</em>` : `${execCount} 执行`);
    if (memCount) bits.push(`${memCount} 记忆`);
    if (fileCount) bits.push(`${fileCount} 资料`);
    return `<div class="cv-node-body cv-bot-node">
        <div class="cv-node-avatar">${avatar(bot.id, 42, '')}</div>
        <div class="cv-node-copy">
          <div class="cv-node-title-row">
            <strong>${esc(bot.name)}</strong>
            ${badge ? `<span class="cv-chip">${esc(badge)}</span>` : ''}
            ${bot.archived_at ? '<span class="cv-chip">归档</span>' : !bot.enabled ? '<span class="cv-chip is-warn">已暂停</span>' : ''}
            ${needsInput ? '<i class="cv-live-dot is-warn" title="等待审批或输入"></i>' : liveCount ? '<i class="cv-live-dot" title="正在执行"></i>' : ''}
          </div>
          <div class="cv-node-duty">${esc(duty)}</div>
          <div class="cv-node-meta">${bits.length ? bits.join(' · ') : '暂无执行或沉淀'}</div>
        </div>
        <button type="button" class="cv-quick-btn" data-cv-inspect-bot="${esc(bot.id)}" data-cv-room-id="${esc(room?.id || '')}" title="查看与编辑 Bot" aria-label="查看 ${esc(bot.name)}">${icon('info', 14)}</button>
      </div>${toggleDot}`;
  }

  return renderDetailNode(node, toggleDot);
}

function renderDetailNode(node, toggleDot) {
  const { esc, icon, labels } = ctx;
  if (node.kind === 'category') {
    const { title, count, liveCount, needsInput } = node.data;
    return `<div class="cv-node-body cv-cat-node">
        <span class="cv-cat-icon">${icon(node.data.icon, 16)}</span>
        <strong class="cv-cat-title">${esc(title)}</strong>
        ${needsInput ? '<i class="cv-live-dot is-warn"></i>' : liveCount ? '<i class="cv-live-dot"></i>' : ''}
        <span class="cv-cat-count">${count}</span>
      </div>${toggleDot}`;
  }

  if (node.kind === 'execution') {
    const { exec } = node.data;
    const isLive = ctx.LIVE_EXEC_STATUSES.has(exec.status);
    const needsInput = ['needs_input', 'awaiting_input'].includes(exec.status);
    const isFailed = exec.status === 'failed';
    const tone = needsInput ? 'warn' : isLive ? 'live' : isFailed ? 'error' : 'done';
    const statusText = needsInput ? '待输入' : isLive ? '进行中' : (labels[exec.status] || exec.status || '已结束');
    const summary = executionSummary(exec);
    const timeLabel = relativeTime(exec.updated_at || exec.created_at);
    return `<div class="cv-node-body cv-exec-node">
        <div class="cv-exec-top">
          <span class="cv-status-badge is-${tone}">${esc(statusText)}</span>
          <span class="cv-engine-tag">${esc(ctx.executionLabel(exec))}</span>
          ${timeLabel ? `<time class="cv-node-time">${esc(timeLabel)}</time>` : ''}
        </div>
        <p class="cv-exec-summary">${esc(summary)}</p>
      </div>`;
  }

  if (node.kind === 'memory') {
    const { memory } = node.data;
    const text = cleanSummary(memoryText(memory), '长期记忆条目');
    const scope = ctx.formatMemoryScope(memory.applies_to);
    return `<div class="cv-node-body cv-mem-node">
        <div class="cv-exec-top">
          <span class="cv-chip">${esc(scope)}</span>
        </div>
        <p class="cv-mem-summary">${esc(text)}</p>
      </div>`;
  }

  if (node.kind === 'file') {
    const { file } = node.data;
    return `<div class="cv-node-body cv-file-node">
        <span class="cv-cat-icon">${icon('knowledge', 16)}</span>
        <div class="cv-node-copy">
          <strong>${esc(file.name || file.path || '未命名资料')}</strong>
          <div class="cv-node-meta">修订 v${esc(file.revision ?? 1)}</div>
        </div>
      </div>`;
  }

  if (node.kind === 'more') {
    return `<div class="cv-node-body cv-more-node">
        <span>展开其余 ${node.data.remaining} 条…</span>
      </div>`;
  }

  return '';
}

export { renderNodeInner };
