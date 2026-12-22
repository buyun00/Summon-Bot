import { groupAvatar } from './avatars.js';
import { act, render, renderTopbar, toast } from './commands.js';
import { buildHomeEntries } from './conversation-list.js';
import { $, esc, icon } from './dom.js';
import { navigate } from './navigation.js';
import { folderIdForEntry, homeOrg, isPinnedEntry } from './session.js';
import { isArchivedRoom, mergedRoomMessages, roomById, state, ui } from './state.js';

export function closeFloatingMenus() {
  const hadMenu = Boolean(ui.menu);
  ui.menu = null;
  if (hadMenu) {
    const sidebar = $('#contact-sidebar');
    if (sidebar) sidebar._lastControlsHtml = null;
    const layout = $('#main-content')?.firstElementChild;
    if (layout?._refs) {
      layout._refs._toolsSig = null;
      layout._refs._headerSig = null;
      layout._refs._wsSig = null;
      layout._refs._attachMenuSig = null;
      layout._refs._speedPopoverSig = null;
    }
  }
  for (const menu of document.querySelectorAll('.context-menu,.floating-context-menu,.speed-popover,.speed-sheet-backdrop')) menu.remove();
  for (const button of document.querySelectorAll('[data-action="owner-click"],[data-action="toggle-apps"],[data-action="toggle-chat-menu"],[data-action="toggle-draft-workspace"],[data-action="toggle-attach-menu"],[data-action="hub-filter-toggle"],[data-action="toggle-speed-popover"],[data-action="canvas-menu-toggle"]')) button.setAttribute('aria-expanded', 'false');
}
function openFloatingContextMenu(x, y, html, extraClass = '') {
  closeFloatingMenus();
  const menu = document.createElement('div');
  menu.className = extraClass ? `floating-context-menu ${extraClass}` : 'floating-context-menu';
  menu.innerHTML = html;
  document.body.append(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.max(10, Math.min(x, window.innerWidth - rect.width - 10));
  const top = Math.max(10, Math.min(y, window.innerHeight - rect.height - 10));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}
export function openMessageContextMenu(messageId, x, y) {
  const room = roomById(ui.roomId);
  if (!room || isArchivedRoom(room) || !messageId || messageId.startsWith('local-')) return;
  const message = mergedRoomMessages(room.id, ui.messages).find(item => item.id === messageId);
  if (!message || message._delivery) return;
  const card = message.card;
  const isRelay = card?.kind === 'relay';
  const canJumpSource = Boolean(isRelay && card.source_room_id && card.source_room_id !== room.id && roomById(card.source_room_id));
  const extraItems = [
    canJumpSource ? `<button type="button" class="floating-menu-item" data-action="jump-card-source" data-room="${esc(card.source_room_id)}" data-msg-id="${esc(card.source_message_id || '')}">${icon('link', 15)}<span>去原群</span></button>` : '',
    isRelay && (card.status || 'open') === 'open'
      ? `<button type="button" class="floating-menu-item" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="less_like_this">${icon('close', 15)}<span>少推这类</span></button>`
      : '',
  ].filter(Boolean).join('');
  openFloatingContextMenu(x, y, `
    <button type="button" class="floating-menu-item" data-action="reply-message" data-id="${esc(message.id)}" data-room="${esc(room.id)}">${icon('back', 15)}<span>回复</span></button>
    ${extraItems}
  `, 'is-compact');
}
export function openHomeEntryContextMenu(key, x, y) {
  const hub = window.SummonHub;
  const useMixed = Boolean(hub?.state?.initialized && hub.onlineNodes().length);
  const sourceVisible = useMixed ? hub.mixedRooms(state.rooms) : state.rooms;
  const sourceShelved = useMixed
    ? hub.mixedRooms(state.shelvedRooms || [], { includeShelved: true, activeShelved: state.shelvedRooms || [] })
    : (state.shelvedRooms || []);
  const sourceArchived = useMixed
    ? hub.mixedRooms(state.archivedRooms || [], { includeArchived: true, activeArchived: state.archivedRooms || [] })
    : (state.archivedRooms || []);
  const allEntries = [
    ...buildHomeEntries(sourceVisible),
    ...buildHomeEntries(sourceShelved),
    ...buildHomeEntries(sourceArchived),
  ];
  const entry = allEntries.find(item => item.key === key);
  if (!entry) return;
  const nodeAttr = entry.nodeId ? ` data-node-id="${esc(entry.nodeId)}"` : '';
  const avatarHtml = groupAvatar(entry.room, 28, `ctx:group:${entry.nodeId || ''}:${entry.id}`);
  if (entry.isHub) {
    openFloatingContextMenu(x, y, `
      <div class="floating-menu-preview">
        <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
        <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
      </div>
      <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('info', 16)}<span>提醒与偏好</span></button>
      <button type="button" class="floating-menu-item" data-action="open-settings" data-tab="wakeups">${icon('settings', 16)}<span>勿扰与主动设置</span></button>
    `);
    return;
  }
  if (entry.archived) {
    openFloatingContextMenu(x, y, `
      <div class="floating-menu-preview">
        <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
        <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
      </div>
      <button type="button" class="floating-menu-item" data-action="restore-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('archiveRestore', 16)}<span>移出停用</span></button>
      <button type="button" class="floating-menu-item" data-action="open-room-chat-only" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('chat', 16)}<span>仅用群聊打开</span></button>
    <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('info', 16)}<span>群聊详情</span></button>
    `);
    return;
  }
  if (entry.isFocus) {
    const promoteAccent = entry.room?.attention?.promote_suggested ? 'accent' : '';
    openFloatingContextMenu(x, y, `
      <div class="floating-menu-preview">
        <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
        <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
      </div>
      <button type="button" class="floating-menu-item ${promoteAccent}" data-action="promote-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('spark', 16)}<span>升级为正式群聊</span></button>
      ${entry.shelved
        ? `<button type="button" class="floating-menu-item" data-action="unshelve-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('archiveRestore', 16)}<span>拉回主群下拉</span></button>`
        : `<button type="button" class="floating-menu-item" data-action="shelve-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('archive', 16)}<span>收下并收纳进群助手</span></button>`}
      <button type="button" class="floating-menu-item" data-action="open-room-chat-only" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('chat', 16)}<span>仅用群聊打开</span></button>
      <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('info', 16)}<span>主题详情</span></button>
      ${entry.room.archivable ? `<div class="floating-menu-sep"></div>
      <button type="button" class="floating-menu-item" data-action="archive-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('pause', 16)}<span>停用并封存</span></button>` : ''}
    `);
    return;
  }
  if (entry.shelved) {
    openFloatingContextMenu(x, y, `
      <div class="floating-menu-preview">
        <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
        <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
      </div>
      <button type="button" class="floating-menu-item" data-action="unshelve-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('archiveRestore', 16)}<span>拉回主列表</span></button>
      <button type="button" class="floating-menu-item" data-action="home-pin" data-key="${esc(key)}" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('pin', 16)}<span>置顶常驻</span></button>
      <button type="button" class="floating-menu-item" data-action="open-room-chat-only" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('chat', 16)}<span>仅用群聊打开</span></button>
    <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('info', 16)}<span>群聊详情</span></button>
      ${entry.room.archivable ? `<div class="floating-menu-sep"></div>
      <button type="button" class="floating-menu-item" data-action="archive-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('pause', 16)}<span>停用并封存</span></button>` : ''}
    `);
    return;
  }
  const pinned = entry.isSystem ? isPinnedEntry(key) : entry.shelfPolicy === 'pinned';
  const currentFolder = folderIdForEntry(key);
  const folderOptions = `
    <button type="button" class="floating-menu-sub-item" data-action="home-move" data-key="${esc(key)}" data-folder="">
      ${icon('folder', 15)}<span>${entry.isSystem ? '系统' : '群聊'}</span>${currentFolder === null ? icon('check', 15) : ''}
    </button>
    ${homeOrg.folders.map(f => `<button type="button" class="floating-menu-sub-item" data-action="home-move" data-key="${esc(key)}" data-folder="${esc(f.id)}">
      ${icon('folder', 15)}<span>${esc(f.name)}</span>${currentFolder === f.id ? icon('check', 15) : ''}
    </button>`).join('')}
    <button type="button" class="floating-menu-sub-item accent" data-action="home-new-folder" data-key="${esc(key)}">
      ${icon('folderPlus', 15)}<span>新建分组</span>
    </button>`;
  openFloatingContextMenu(x, y, `
    <div class="floating-menu-preview">
      <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
      <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
    </div>
    <button type="button" class="floating-menu-item" data-action="home-pin" data-key="${esc(key)}" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('pin', 16)}<span>${pinned ? '取消置顶' : '置顶'}</span></button>
    <button type="button" class="floating-menu-item" data-action="home-toggle-move">${icon('folder', 16)}<span>移动到</span>${icon('chevronDown', 15)}</button>
    <div class="floating-menu-sub" hidden>${folderOptions}</div>
    <button type="button" class="floating-menu-item" data-action="open-room-chat-only" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('chat', 16)}<span>仅用群聊打开</span></button>
    <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}"${nodeAttr}>${icon('info', 16)}<span>群聊详情</span></button>
    ${entry.room.archivable ? `<div class="floating-menu-sep"></div>
    ${!pinned ? `<button type="button" class="floating-menu-item" data-action="shelve-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('archive', 16)}<span>收纳进群助手</span></button>` : ''}
    <button type="button" class="floating-menu-item" data-action="archive-room" data-id="${esc(entry.roomId)}"${nodeAttr}>${icon('pause', 16)}<span>停用并封存</span></button>` : ''}
  `);
}
function openHomeFolderContextMenu(folderId, x, y) {
  const folder = homeOrg.folders.find(f => f.id === folderId);
  if (!folder) return;
  openFloatingContextMenu(x, y, `
    <button type="button" class="floating-menu-item" data-action="folder-rename" data-id="${esc(folder.id)}">${icon('edit', 16)}<span>重命名分组</span></button>
    <button type="button" class="floating-menu-item danger" data-action="folder-delete" data-id="${esc(folder.id)}">${icon('close', 16)}<span>删除分组</span></button>
  `);
}

function onMenusContextmenu(event) {
  const entryEl = event.target.closest('[data-home-key]');
  if (entryEl) {
    event.preventDefault();
    openHomeEntryContextMenu(entryEl.dataset.homeKey, event.clientX, event.clientY);
    return;
  }
  const folderEl = event.target.closest('.folder-header[data-folder-id]');
  if (folderEl) {
    event.preventDefault();
    openHomeFolderContextMenu(folderEl.dataset.folderId, event.clientX, event.clientY);
    return;
  }
  const bubbleEl = event.target.closest('.chat-message[data-message-id]:not([data-virtual="1"]) .message-bubble');
  if (bubbleEl) {
    const msgEl = bubbleEl.closest('.chat-message[data-message-id]');
    const room = roomById(ui.roomId);
    const msgId = msgEl?.dataset.messageId;
    if (room && !isArchivedRoom(room) && msgId && !msgId.startsWith('local-')) {
      event.preventDefault();
      openMessageContextMenu(msgId, event.clientX, event.clientY);
    }
  }
}

function onMenusClick(event) {
  if (event.target.id === 'lightbox') { event.target.hidden = true; event.target.innerHTML = ''; return; }
  if (event.target.closest('summon-wordmark') && ui.view !== 'chat') { void navigate('chat'); return; }
  const button = event.target.closest('[data-action]');
  if (button?.dataset.action === 'home-toggle-move') {
    const sub = button.nextElementSibling;
    if (sub?.classList.contains('floating-menu-sub')) sub.hidden = !sub.hidden;
    button.classList.toggle('expanded', !sub?.hidden);
    return;
  }
  if (ui.workMenuOpen && !event.target.closest('.work-menu-wrap')) {
    ui.workMenuOpen = false;
    render();
  }
  if (!event.target.closest('.menu-anchor,.context-menu,.floating-context-menu') || button?.closest('.context-menu,.floating-context-menu')) closeFloatingMenus();
  if (button && !button.disabled) act(button.dataset.action, button).catch(error => toast(error.message, true));
}

function onMenusKeydown(event) {
  if (event.key === 'Escape') {
    if (window.SummonSecretInput?.isOpen?.()) return;
    if (ui.searchOpen && event.target?.id === 'room-search') { ui.searchOpen = false; ui.roomQuery = ''; renderTopbar(); return; }
    if (ui.workMenuOpen) { ui.workMenuOpen = false; render(); return; }
    closeFloatingMenus();
    const lb = $('#lightbox'); if (lb && !lb.hidden) { lb.hidden = true; lb.innerHTML = ''; }
    if (ui.view === 'overview' && !$('#modal')?.open && globalThis.SummonCanvasOverview?.closeInspectorIfOpen()) return;
    if (ui.detailOpen && !$('#modal')?.open) { ui.detailOpen = false; ui.profileBotId = null; render(); }
  }
}

export function installMenus() {
  document.addEventListener('contextmenu', onMenusContextmenu);
  document.addEventListener('wheel', event => {
    if (document.querySelector('.floating-context-menu') && !event.target.closest?.('.floating-context-menu')) closeFloatingMenus();
  }, { passive: true });
  document.addEventListener('click', onMenusClick);
  document.addEventListener('keydown', onMenusKeydown);
  document.addEventListener('summon-selection-warning', event => toast(event.detail, true));
}
