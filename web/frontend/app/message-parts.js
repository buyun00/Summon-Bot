import { esc, icon } from './dom.js';
import { botAvatar, messagePreview, nameOf } from './identity.js';
import { renderSendStatus } from './outbox.js';
import { activeNodeId, botById, refType, roomById, state, ui } from './state.js';

export function botMention(id, label) {
  const bot = botById(id); if (!bot) return esc(label || nameOf(id));
  return `<button type="button" class="bot-mention" data-action="open-bot-details" data-id="${esc(id)}" style="--member-color:${esc(botAvatar(bot).color)}">@${esc(label || bot.name)}</button>`;
}

export function refLabel(ref) {
  if (ref.kind === 'workspace_file') {
    const ws = (state.workspaces || []).find(item => item.id === ref.workspace_id);
    const name = String(ref.path || '').split('/').pop() || ref.path;
    return ws ? `${ws.name}/${ref.path}` : name;
  }
  if (ref.kind === 'event') return ui.messages.find(item => item.id === ref.id) ? messagePreview(ui.messages.find(item => item.id === ref.id)) : '消息 ' + ref.id;
  if (ref.kind === 'file') return [...state.files, ...(ui.roomFiles || [])].find(item => item.id === ref.id)?.name || '文件 ' + ref.id;
  if (ref.kind === 'room') return roomById(ref.id)?.name || ref.id;
  if (ref.kind === 'bot') return nameOf(ref.id);
  return (refType[ref.kind] || ref.kind) + ' ' + ref.id;
}

export function renderReference(ref, action = 'open-reference') {
  if (ref?.access === 'redacted') {
    return `<span class="reference-chip" style="opacity:.65;cursor:default" title="该来源位于私有或异群空间，当前受限">${icon('link', 14)}<span>受限来源 (${esc(String(ref.id || '').slice(0, 8))})</span></span>`;
  }
  if (ref?.kind === 'workspace_file') {
    return `<button type="button" class="reference-chip" data-action="${action}" data-kind="workspace_file" data-workspace-id="${esc(ref.workspace_id)}" data-path="${esc(ref.path)}">${icon('file', 14)}<span>${esc(refLabel(ref))}</span></button>`;
  }
  return `<button type="button" class="reference-chip" data-action="${action}" data-kind="${esc(ref.kind)}" data-id="${esc(ref.id)}">${icon(ref.kind === 'file' ? 'file' : 'link', 14)}<span>${esc(refLabel(ref))}</span></button>`;
}

export function formatMemoryScope(appliesTo = []) {
  if (!Array.isArray(appliesTo) || !appliesTo.length) return '默认范围';
  return appliesTo.map(scope => {
    if (scope.kind === 'bot') return '全群通用（个人偏好）';
    if (scope.kind === 'room') return `仅限本群（${roomById(scope.id)?.name || scope.id.slice(0, 8)}）`;
    return `${refType[scope.kind] || scope.kind} ${scope.id.slice(0, 8)}`;
  }).join(' · ');
}

export function renderBotMemorySection(bot) {
  const detail = bot?.id ? ui.botDetails?.get(`${activeNodeId()}:${bot.id}`) : null;
  const items = bot?.memory_items || detail?.memory_items || [];
  if (!items.length) return '';
  const rows = items.map(item => `<div class="wakeup-row" style="flex-direction:column;align-items:flex-start;gap:4px">
    <div style="display:flex;justify-content:space-between;width:100%;gap:8px;align-items:center">
      <strong>${esc(item.item_id)}</strong>
      <button type="button" class="text-button" data-action="open-bot-folder-file" data-bot-id="${esc(bot.id)}" data-path="${esc(item.path)}">编辑</button>
    </div>
    ${item.note ? `<div style="font-size:var(--text-caption);white-space:pre-wrap">${esc(item.note.slice(0, 260))}</div>` : ''}
  </div>`).join('');
  return `<div class="profile-section-heading" style="margin-top:12px"><span>私有记忆（.local/memory · ${items.length}）</span></div>${rows}`;
}

export function renderDelivery(message) {
  return message._delivery ? renderSendStatus(message) : '';
}

function suspendedErrorSummary(errCode) {
  switch (errCode) {
    case 'auth_expired': return '模型登录已失效';
    case 'quota_exhausted': return '模型额度已用尽';
    case 'connection_unconfigured':
    case 'connection_forbidden':
    case 'model_binding_changed': return '模型配置不可用';
    case 'context_limit': return '上下文超出上限';
    case 'room_summary_incomplete':
    case 'session_summary_incomplete': return '历史记忆整理失败';
    case 'model_transport_interrupted': return '模型连接中断';
    case 'model_response_incomplete': return '模型响应未完成';
    default: return '暂时无法回复';
  }
}

export function renderRoomSuspendedBanner() {
  const runs = ui.roomSuspendedRuns || [];
  if (!runs.length) return '';
  const latestByBot = new Map();
  for (const run of runs) latestByBot.set(run.bot_id, run);
  return `<div class="suspended-runs-banner">${[...latestByBot.values()].map(run => {
    const errCode = run.error?.code;
    const isAuth = errCode === 'auth_expired';
    const isQuota = errCode === 'quota_exhausted';
    const isModelConfig = errCode === 'connection_unconfigured' || errCode === 'connection_forbidden' || errCode === 'model_binding_changed';
    const summary = suspendedErrorSummary(errCode);
    const detail = run.error?.message || '';
    const actionBtn = isAuth
      ? '<button type="button" class="text-button" data-action="navigate" data-view="models">重新登录</button>'
      : (isQuota || isModelConfig)
        ? '<button type="button" class="text-button" data-action="navigate" data-view="models">更换模型</button>'
        : `<button type="button" class="text-button" data-action="retry-suspended" data-conversation="${esc(run.conversation_id)}" data-run="${esc(run.run_id)}">重试</button>`;
    const dismissBtn = `<button type="button" class="text-button" data-action="dismiss-suspended" data-bot="${esc(run.bot_id)}" data-run="${esc(run.run_id)}">忽略</button>`;
    return `<div class="suspended-run-row" role="status"${detail ? ` title="${esc(detail)}"` : ''}><span>${esc(nameOf(run.bot_id))} · ${esc(summary)}</span><span class="suspended-run-actions">${actionBtn}${dismissBtn}</span></div>`;
  }).join('')}</div>`;
}

export function safeHref(raw) {
  const value = String(raw || '').trim();
  if (/^https?:\/\/[^\s<>"']+$/i.test(value)) return value;
  if (/^\/(?!\/)[^\s<>"']*$/.test(value)) return value;
  return '';
}
function linkifyPlain(text) {
  const pattern = /\[([^\]\n]{1,200})\]\(([^)\s]{1,2048})\)|(https?:\/\/[^\s<>"'()]+|\/(?:api\/(?:files|attachments|workspaces|games|releases)\/[^\s<>"'()]+|view(?:[/?#][^\s<>"'()]*)?))/g;
  let out = '', last = 0, m;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) out += esc(text.slice(last, m.index));
    const label = m[1] || m[3];
    let rawUrl = m[2] || m[3];
    let trailing = '';
    if (!m[1]) {
      const punct = rawUrl.match(/[.,;:!?。，；：！？）】》]+$/);
      if (punct) { trailing = punct[0]; rawUrl = rawUrl.slice(0, -trailing.length); }
    }
    const href = safeHref(rawUrl);
    if (href) {
      out += `<a class="message-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(m[1] ? label : rawUrl)}</a>${esc(trailing)}`;
    } else {
      out += esc(m[0]);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out += esc(text.slice(last));
  return out;
}
const richTextCache = new Map();
export function richText(value) {
  const raw = String(value || '');
  if (!raw) return '';
  const cached = richTextCache.get(raw);
  if (cached !== undefined) return cached;
  let result = '';
  if (!/[`*\[\n]|https?:\/\/|\/(?:api|view)/.test(raw) && !/^[-*] /.test(raw)) {
    result = esc(raw);
  } else {
    const regex = /```([\w+-]*)\n?([\s\S]*?)```/g;
    let last = 0, match;
    const formatInline = text => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((segment, index) => {
      if (index % 2 && segment.startsWith('`')) return `<code>${esc(segment.slice(1, -1))}</code>`;
      if (index % 2) return `<strong>${linkifyPlain(segment.slice(2, -2))}</strong>`;
      return linkifyPlain(segment);
    }).join('').replace(/^[-*] (.+)$/gm, '<span class="markdown-li">$1</span>');
    while ((match = regex.exec(raw)) !== null) {
      if (match.index > last) result += formatInline(raw.slice(last, match.index));
      const lang = match[1] || 'code', code = match[2].replace(/\n$/, '');
      result += `<div class="code-block"><div class="code-head"><span>${esc(lang)}</span><button type="button" class="code-copy" data-action="copy-code">复制</button></div><pre><code>${esc(code)}</code></pre></div>`;
      last = regex.lastIndex;
    }
    if (last < raw.length) result += formatInline(raw.slice(last));
  }
  if (richTextCache.size >= 600) {
    const oldest = richTextCache.keys().next().value;
    if (oldest !== undefined) richTextCache.delete(oldest);
  }
  richTextCache.set(raw, result);
  return result;
}
