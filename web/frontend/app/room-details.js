import { avatar, groupAvatar, renderAvatarPicker } from './avatars.js';
import { executionLabel, formatBotModelSummary, renderBotControls, renderBotFolderSection } from './bot-editor.js';
import { esc, formatTime, icon } from './dom.js';
import { botActivity, botAvatar, face, nameOf } from './identity.js';
import { renderBotMemorySection, renderReference } from './message-parts.js';
import { field, selectField } from './modals.js';
import {
  BOT_MAINTENANCE_ROOM_ID, ROOM_INITIATIVE_LABELS, ROOM_PRESENTATION_LABELS,
  ROOM_SHELF_POLICY_LABELS, botById, directRoom, isArchivedRoom, isFocusRoom,
  isProjectPlaybookRoom, isShelvedRoom, isSummonHubRoom, labels, roomById,
  roomInitiativePolicy, roomPath, roomPresentation, roomRef, roomShelfPolicy, sameRef,
  state, ui,
} from './state.js';
import { renderWakeupRow } from './wakeups.js';
import { roomWorkingBotIds } from './work-state.js';

function renderSummonHubDetailPanel(room) {
  const detail = ui.summonDetail;
  const reminders = Array.isArray(detail?.upcoming_reminders) ? detail.upcoming_reminders : [];
  const prefs = Array.isArray(detail?.surface_preferences) ? detail.surface_preferences : [];
  const ps = detail?.proactive_settings || state.proactiveSettings || {
    implicit_proactive_enabled: true,
    quiet_hours: { enabled: true, start: '23:00', end: '08:00' },
  };
  const quiet = ps.quiet_hours || { enabled: true, start: '23:00', end: '08:00' };
  const workingIds = roomWorkingBotIds(room);

  const remindersHtml = `<section class="hub-detail-section">
    <div class="profile-section-heading">
      <span>待触发提醒${reminders.length ? `（${reminders.length}）` : ''}</span>
      <button type="button" class="icon-button" data-action="add-wakeup" data-room="${esc(room.id)}" aria-label="新增提醒" title="新增提醒">${icon('plus', 18)}</button>
    </div>
    ${reminders.length ? `<div class="hub-detail-list">${reminders.map(item => `<div class="hub-reminder-item">
      <div class="hub-reminder-copy">
        <strong>${esc(item.note || '定时提醒')}</strong>
        <small>${esc(item.at ? formatTime(item.at, true) : '待定')}${item.interval_ms ? ` · 每 ${Math.round(item.interval_ms / 60000)} 分钟` : ''}${item.room_id && item.room_id !== room.id ? ` · ${esc(item.room_name || item.room_id)}` : ''}</small>
      </div>
      <button type="button" class="text-button danger-text" data-action="delete-wakeup" data-id="${esc(item.id)}">删除</button>
    </div>`).join('')}</div>` : '<p class="panel-empty">暂无待触发提醒。平时直接说“周四上午 10 点提醒我…”即可。</p>'}
  </section>`;

  const membersHtml = `<section class="hub-detail-section">
    <div class="profile-section-heading"><span>常驻伙伴</span></div>
    <div class="profile-members">${room.members.filter(id => id !== 'user').map(id => {
      const memberBot = botById(id);
      const badge = room.lead_bot_id === id || memberBot?.role_id === 'group-lead' ? '默认兜底'
        : memberBot?.role_id === 'eggbot' ? '慢孵化' : '专职';
      const isWorking = workingIds.has(id);
      const memberKey = `detail-member:${room.id}:${id}`;
      const liveKey = memberBot && (isWorking || window.SummonAvatars?.has?.(memberKey)) ? memberKey : '';
      return `<button data-action="open-bot-details" data-id="${esc(id)}">${avatar(id, 40, liveKey, isWorking ? 'work' : 'idle')}<span>${esc(nameOf(id))} <em class="member-role-badge">${esc(badge)}</em></span></button>`;
    }).join('')}</div>
  </section>`;

  const prefsHtml = `<section class="hub-detail-section">
    <div class="profile-section-heading"><span>已记住的上浮偏好</span></div>
    ${prefs.length ? `<div class="hub-detail-list">${prefs.map(rule => `<div class="hub-pref-item">
      <span>${esc(rule)}</span>
      <button type="button" class="icon-button hub-pref-remove" data-action="remove-surface-pref" data-rule="${esc(rule)}" title="移除此条偏好" aria-label="移除此条偏好">${icon('close', 14)}</button>
    </div>`).join('')}</div>` : '<p class="panel-empty">暂无记录。对任意通知卡点「少推这类」或在对话里随口交代，系统会自动记住。</p>'}
  </section>`;

  const webhooksBody = ui.hubShowWebhooks ? `<div class="hub-webhooks-drawer">
    <div class="profile-section-heading"><span>直连入站 Webhook</span><button type="button" class="icon-button" data-action="add-webhook" data-room="${esc(room.id)}" aria-label="新建入站 Webhook">${icon('plus', 18)}</button></div>
    ${webhookControls.cards(room.id, ui.roomWebhooks, { hub: true }) || '<p class="panel-empty">尚未绑定直连 Webhook。</p>'}
  </div>` : '';

  const quietSummary = quiet.enabled !== false ? `勿扰 ${quiet.start || '23:00'}–${quiet.end || '08:00'}` : '勿扰已关闭';
  const controlsHtml = `<section class="hub-detail-section hub-detail-links">
    <button type="button" class="hub-detail-link-row" data-action="room-execution-history"><span>执行历史</span></button>
    <button type="button" class="hub-detail-link-row" data-action="open-settings" data-tab="wakeups">
      <span>勿扰与主动设置</span>
      <small>${esc(quietSummary)} →</small>
    </button>
    <button type="button" class="hub-detail-link-row" data-action="toggle-hub-webhooks">
      <span>直连入站 Webhook</span>
      <small>${ui.hubShowWebhooks ? '收起' : '展开'}</small>
    </button>
    ${webhooksBody}
  </section>`;

  return `<aside class="detail-panel is-hub-detail" data-section="hub:${esc(room.id)}"><div class="detail-panel-inner">
    <div class="detail-panel-toolbar"><span class="subtle" style="font-size:var(--text-caption)">Summon · 日常与偏好</span><button class="round-button" data-action="close-details" aria-label="关闭详情">${icon('close', 20)}</button></div>
    <div class="profile-identity">${groupAvatar(room, 84)}<h2>${esc(room.name)}</h2><small class="subtle">日常问答 · 动态卡片 · 定时提醒</small></div>
    <div class="detail-panel-body hub-detail-body">${remindersHtml}${membersHtml}${prefsHtml}${controlsHtml}</div>
  </div></aside>`;
}

function renderExecutionHistory(room) {
  const page = ui.roomHistoryPage?.id === room.id ? ui.roomHistoryPage : null;
  let body = (page?.items || []).map(item => `<button class="profile-record record-button" data-action="open-execution" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}">
      <strong>${esc(item.work_summary || executionLabel(item))}</strong><small>${esc(labels[item.status] || item.status)} · ${esc(nameOf(item.bot_id || item.execution_actor?.id))}</small></button>`).join('');
  if (page?.error) body += `<p class="panel-empty">${esc(page.error)}</p><button class="text-button" data-action="room-execution-history">重新读取</button>`;
  if (page?.cursor) body += `<button class="text-button" data-action="more-room-executions" ${page.loading ? 'disabled' : ''}>加载更多执行记录</button>`;
  if (!body) body = `<p class="panel-empty">${page && !page.loading ? '暂无执行记录' : '正在读取执行记录…'}</p>`;
  return body;
}

function renderFocusLifecycleCard(room) {
  if (!isFocusRoom(room) || isArchivedRoom(room)) return '';
  const shelved = isShelvedRoom(room);
  const suggested = Boolean(room.attention?.promote_suggested);
  const noteHtml = suggested
    ? `<div class="focus-detail-note-row">
        <span>该轻量主题已显露长期项目特征，可按需原地升级为正式群聊（保留全部历史、会话与工作区）。</span>
        <button type="button" class="icon-button" data-action="dismiss-promote" data-id="${esc(room.id)}" title="暂不提示" aria-label="暂不提示">${icon('close', 14)}</button>
      </div>`
    : `<div class="focus-detail-note-row"><span>轻量关注主题（从 Summon 主群展开）· 冷却后自动热收纳进群助手，随时可续聊或原地升级。</span></div>`;
  return `<div class="focus-detail-card ${suggested ? 'is-promote-suggested' : ''}">
    ${noteHtml}
    <div class="focus-detail-actions">
      <button type="button" class="primary-button small-button" data-action="promote-room" data-id="${esc(room.id)}">升级为正式群聊</button>
      ${shelved
        ? `<button type="button" class="secondary-button small-button" data-action="unshelve-room" data-id="${esc(room.id)}">拉回主群下拉</button>`
        : `<button type="button" class="secondary-button small-button" data-action="shelve-room" data-id="${esc(room.id)}">收下并归入群助手</button>`}
    </div>
  </div>`;
}

function renderShelfPolicyCard(room) {
  if (!room || isArchivedRoom(room) || isSummonHubRoom(room) || room.id === BOT_MAINTENANCE_ROOM_ID || isFocusRoom(room) || directRoom(room)) return '';
  const policy = roomShelfPolicy(room);
  const hints = {
    auto: '长期无新消息、待确认或进行中任务时，自动热收纳进底部「群助手」（发消息或外部事件即自动重浮）。',
    pinned: '永久置顶锚定在侧栏顶部，免疫自动收纳。',
    quiet_background: '适合纯 Webhook 监控群：事件照收、摘要照上浮，但不会因外部推送反复把该群顶回主侧栏。',
  };
  return `<div class="shelf-policy-card">
    <div class="profile-section-heading" style="margin:0"><span>侧栏收纳策略</span><small class="subtle">${esc(ROOM_SHELF_POLICY_LABELS[policy] || '自动收纳')}</small></div>
    <div class="shelf-policy-segment" role="group" aria-label="侧栏收纳策略">
      <button type="button" class="shelf-policy-btn ${policy === 'auto' ? 'is-active' : ''}" data-action="set-shelf-policy" data-id="${esc(room.id)}" data-policy="auto">自动收纳</button>
      <button type="button" class="shelf-policy-btn ${policy === 'pinned' ? 'is-active' : ''}" data-action="set-shelf-policy" data-id="${esc(room.id)}" data-policy="pinned">置顶常驻</button>
      <button type="button" class="shelf-policy-btn ${policy === 'quiet_background' ? 'is-active' : ''}" data-action="set-shelf-policy" data-id="${esc(room.id)}" data-policy="quiet_background">后台静默</button>
    </div>
    <p class="shelf-policy-hint">${esc(hints[policy] || hints.auto)}</p>
  </div>`;
}

function renderRoomMembers(room) {
  const workingIds = roomWorkingBotIds(room);
  const mem = ui.roomMemory?.roomId === room.id ? ui.roomMemory : null;
  const draftValue = ui.roomMemoryDraft?.roomId === room.id ? ui.roomMemoryDraft.content : (mem?.content || '');
  const memMeta = mem?.loaded
    ? (mem.updated_at ? `最近更新：${formatTime(mem.updated_at, true)}` : '尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）')
    : '正在读取…';
  const archived = isArchivedRoom(room);
  const playbookHtml = isProjectPlaybookRoom(room) ? `<details class="room-playbook-details" data-room-memory-details="1" ${ui.roomMemoryOpen ? 'open' : ''}>
      <summary class="room-playbook-summary">
        <span>项目活规矩</span>
        <small>${mem?.loaded ? (mem.entry_count ? `${mem.entry_count} 条` : '未记录') : '读取中…'}</small>
      </summary>
      <p class="room-playbook-hint">${archived ? '该群聊已停用封存，当前仅支持只读查看；移出停用后可继续编辑。' : '仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。'}</p>
      <form id="room-memory-form" class="settings-host-profile-form" data-room-id="${esc(room.id)}">
        <textarea name="content" rows="7" maxlength="8000" placeholder="## 项目基线与现状&#10;- [topic] 线上版本、部署路径或架构锚点&#10;&#10;## 实操避坑与探针口径&#10;- [topic] 节点真名、固定探针号或避坑要点" ${archived || !mem?.loaded || ui.roomMemorySaving ? 'disabled' : ''}>${esc(draftValue)}</textarea>
        <div class="settings-host-profile-foot">
          <span class="settings-host-profile-meta">${esc(memMeta)}</span>
          ${archived ? '' : `<button type="submit" class="primary-button small-button" ${!ui.protocolReady || !mem?.loaded || ui.roomMemorySaving ? 'disabled' : ''}>${ui.roomMemorySaving ? '保存中…' : '保存活规矩'}</button>`}
        </div>
      </form>
    </details>` : '';
  const attachedList = Array.isArray(room.attached_workspaces) ? room.attached_workspaces : [];
  const workspacesHtml = (room.room_workspace?.path || room.mode === 'group') ? `<div class="room-workspaces-card" style="margin:12px 0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;display:flex;flex-direction:column;gap:8px">
      <div class="profile-section-heading" style="margin:0"><span>双工作区</span>${room.mode === 'group' && !isArchivedRoom(room) ? '<button type="button" class="text-button" data-action="edit-room">配置</button>' : ''}</div>
      ${room.room_workspace?.path ? `<div style="display:flex;flex-direction:column;gap:2px"><small class="subtle">群默认工作区（文档/参考/产出）</small><code style="font-size:12px;word-break:break-all">${esc(room.room_workspace.path)}</code></div>` : ''}
      ${room.mode === 'group' ? `<div style="display:flex;flex-direction:column;gap:4px"><small class="subtle">附属项目工作区（代码/工程）</small>${attachedList.length
        ? attachedList.map(ws => `<div style="display:flex;flex-direction:column;gap:1px"><strong style="font-size:12px">${esc(ws.name)}</strong><code style="font-size:11px;word-break:break-all;opacity:.85">${esc(ws.path)}</code></div>`).join('')
        : '<span class="subtle" style="font-size:12px">未挂载（当前仅使用群默认工作区）</span>'}</div>` : ''}
    </div>` : '';
  return `${renderFocusLifecycleCard(room)}<div class="profile-members">${room.members.map(id => {
    const memberBot = botById(id);
    const badge = room.lead_bot_id === id || memberBot?.role_id === 'group-lead' ? '主控'
      : memberBot?.role_id === 'eggbot' ? '孵化' : '';
    const isWorking = workingIds.has(id);
    const memberKey = `detail-member:${room.id}:${id}`;
    const liveKey = memberBot && (isWorking || window.SummonAvatars?.has?.(memberKey)) ? memberKey : '';
    return `<button ${id === 'user' ? 'disabled' : 'data-action="open-bot-details"'} data-id="${esc(id)}">${avatar(id,44,liveKey,isWorking ? 'work' : 'idle')}<span>${esc(nameOf(id))}${badge ? ` <em class="member-role-badge">${esc(badge)}</em>` : ''}</span></button>`;
  }).join('')}
      ${isArchivedRoom(room) ? '' : `<button data-action="edit-room" class="add-member">${icon('edit',22)}<span>编辑成员</span></button>`}</div>${workspacesHtml}${playbookHtml}`;
}

function renderRoomLibrary(room) {
  const space = roomRef(room.id);
  const filesList = (ui.roomFiles && ui.roomFiles.length) ? ui.roomFiles : (room.room_files || []);
  const addBtn = isArchivedRoom(room) ? '' : `<button class="icon-button" data-action="add-file" data-kind="${space.kind}" data-space="${esc(space.id)}" aria-label="新增资料">${icon('plus',20)}</button>`;
  return `<div class="profile-section-heading"><span>本群共享资料与约定</span>${addBtn}</div>
      ${filesList.map(file => {
        const pinned = room.pins.some(ref => sameRef(ref,file.ref));
        return `<div class="pin-row"><button class="profile-record record-button" data-action="open-file" data-id="${esc(file.id)}"><strong>${esc(file.name || file.path)}</strong><small>v${esc(file.revision ?? 1)}</small></button>
          <button class="text-button" data-action="${pinned ? 'unpin' : 'pin'}" data-kind="file" data-id="${esc(file.id)}">${pinned ? '取消置顶' : '置顶'}</button></div>`;
      }).join('') || '<p class="panel-empty">没有资料</p>'}`;
}

function renderRoomSubscriptions(room) {
  const wakeups = ui.roomWakeups || [];
  const base = wakeups.filter(item => item.rule.kind === 'room_base');
  const extra = wakeups.filter(item => item.rule.kind !== 'room_base');
  const runnable = wakeups.filter(item => item.enabled && botById(item.bot_id)?.enabled &&
    (item.rule.kind === 'room_base' || item.rule.kind === 'event' && item.rule.type === 'message'));
  const allMessages = runnable.some(({ rule }) => rule.mode === 'all' || rule.kind === 'event' && !rule.author && !rule.ref);
  const webhookRows = webhookControls.cards(room.id, ui.roomWebhooks);
  return `${renderShelfPolicyCard(room)}<div class="profile-section-heading"><span>入站 Webhook（外部推送）</span><button class="icon-button" data-action="add-webhook" data-room="${esc(room.id)}" aria-label="新建入站 Webhook">${icon('plus',20)}</button></div>
      ${webhookRows || '<p class="panel-empty">暂无外部入站 Webhook</p>'}
      <div class="profile-section-heading"><span>基础关注</span><button class="text-button" data-action="edit-room">编辑会话</button></div>
      ${base.map(renderWakeupRow).join('') || '<p class="panel-empty">没有成员关注</p>'}
      <div class="profile-section-heading"><span>自定义订阅</span><button class="icon-button" data-action="add-wakeup" data-room="${esc(room.id)}" aria-label="添加订阅">${icon('plus',20)}</button></div>
      ${extra.map(renderWakeupRow).join('') || '<p class="panel-empty">没有自定义订阅</p>'}
      ${wakeups.length && !runnable.length ? '<p class="panel-empty">当前没有启用的消息关注可唤醒 Bot。</p>'
        : runnable.length && !allMessages && !runnable.some(item => item.rule.message_count) ? '<p class="panel-empty">本群消息仅按上方定向关注和筛选条件唤醒。</p>' : ''}`;
}

function detailPanelBody(room, bot, tab) {
  if (bot && ui.avatarEditing) return renderAvatarPicker('edit');
  if (tab === 'members') return renderRoomMembers(room);
  if (tab === 'library') return renderRoomLibrary(room);
  if (tab === 'executions') return renderExecutionHistory(room);
  if (tab === 'pins') {
    return room.pins.map(ref => `<div class="pin-row">${renderReference(ref)}<button class="text-button" data-action="unpin" data-kind="${esc(ref.kind)}" data-id="${esc(ref.id)}">取消置顶</button></div>`).join('') || '<p class="panel-empty">没有置顶</p>';
  }
  if (bot) {
    return `<p class="subtle" style="margin:0 0 10px;font-size:var(--text-caption)">${esc(formatBotModelSummary(bot))}</p><div class="profile-prompt">${esc(bot.instructions || '')}</div>${renderBotFolderSection(bot)}${renderBotMemorySection(bot)}<div class="profile-more-actions">
      <button data-action="edit-bot" data-id="${esc(bot.id)}">编辑 Bot</button>${renderBotControls(bot)}</div>`;
  }
  return renderRoomSubscriptions(room);
}

export function renderDetailPanel(room, bot) {
  if (!bot && isSummonHubRoom(room)) {
    if (ui.detailTab !== 'executions') return renderSummonHubDetailPanel(room);
    const body = renderExecutionHistory(room);
    return `<aside class="detail-panel is-hub-detail" data-section="hub:${esc(room.id)}:executions"><div class="detail-panel-inner">
      <div class="detail-panel-toolbar"><button class="text-button" data-action="detail-tab" data-tab="details">← 返回</button><button class="round-button" data-action="close-details" aria-label="关闭详情">${icon('close', 20)}</button></div>
      <div class="detail-panel-body">${body}</div>
    </div></aside>`;
  }
  const tab = ui.detailTab;
  const tabs = bot ? [{ id:'details', label:'详情' }] :
    [{ id:'members', label:'成员' }, { id:'library', label:'资料' }, { id:'pins', label:'置顶' }, { id:'executions', label:'执行' }, { id:'details', label:'订阅' }];
  const body = detailPanelBody(room, bot, tab);
  const showBackToRoom = Boolean(bot && !directRoom(room));
  const toolbarLeft = showBackToRoom
    ? `<button type="button" class="text-button" data-action="back-to-room-details">${icon('back', 15)} 返回群聊</button>`
    : `<span class="subtle" style="font-size:var(--text-caption)">${bot ? (ui.avatarEditing ? '编辑头像' : '伙伴详情') : '会话详情'}</span>`;
  const archived = isArchivedRoom(room);
  const shelved = isShelvedRoom(room);
  const footer = bot
    ? `<div class="detail-panel-footer"><button type="button" class="secondary-button" data-action="edit-bot" data-id="${esc(bot.id)}">编辑 Bot</button>${renderBotControls(bot)}</div>`
    : archived
      ? `<div class="detail-panel-footer"><button type="button" class="primary-button" data-action="restore-room" data-id="${esc(room.id)}">移出停用</button><button type="button" class="secondary-button" data-action="copy-conversation">复制文字</button>${room.deletable ? '<button type="button" class="text-button" data-action="delete-group">删除群聊</button>' : ''}</div>`
      : `<div class="detail-panel-footer">${shelved ? `<button type="button" class="primary-button" data-action="unshelve-room" data-id="${esc(room.id)}">拉回主列表</button>` : ''}<button type="button" class="secondary-button" data-action="edit-room">编辑会话</button><button type="button" class="secondary-button" data-action="copy-conversation">复制文字</button>${room.deletable ? '<button type="button" class="text-button" data-action="delete-group">删除群聊</button>' : ''}</div>`;
  const roomPolicy = roomInitiativePolicy(room);
  const roomPres = roomPresentation(room);
  const tierBadge = !bot
    ? `<button type="button" class="proactivity-tier-pill is-${esc(roomPolicy)}" data-action="edit-room" title="点击编辑会话并切换探索策略与展示方式">${esc(ROOM_INITIATIVE_LABELS[roomPolicy] || '重要变化')} · ${esc(ROOM_PRESENTATION_LABELS[roomPres] || '工作模式')}</button>`
    : '';
  return `<aside class="detail-panel" data-section="${esc(tab + ':' + (bot?.id || room.id))}"><div class="detail-panel-inner">
    <div class="detail-panel-toolbar">${toolbarLeft}<button class="round-button" data-action="close-details" aria-label="关闭详情">${icon('close',20)}</button></div>
    <div class="profile-identity">${bot ? `<button class="profile-avatar" data-action="edit-avatar" aria-label="编辑头像" title="点击实时编辑头像">${face(ui.avatarEditing ? ui.avatarDraft : botAvatar(bot),104,{ key:`slot:profile:${bot.id}`, identity:`bot:${bot.id}`, state:botActivity(bot).motion || 'idle', preview:true, followPointer:true })}</button>` : groupAvatar(room,92,`slot:detail-group:${room.id}`)}
      <h2>${esc(bot?.name || room.name)}</h2>${tierBadge}</div><nav class="profile-tabs" aria-label="详情分类">${tabs.map(item => `<button class="${tab === item.id ? 'active' : ''}" data-action="detail-tab" data-tab="${item.id}">${item.label}</button>`).join('')}</nav>
    <div class="detail-panel-body">${body}</div>${footer}</div></aside>`;
}

export const webhookControls = globalThis.SummonWebhooks({
  roomPath, roomById, isArchivedRoom, botById, nameOf, field, selectField, esc, formatTime,
});
