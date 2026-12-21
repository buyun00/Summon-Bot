import { avatar, groupAvatar } from './avatars.js';
import {
  buildHomeEntries, hubCardSpeech, renderContactTime, renderFocusDropdownRow, renderHomeEntryRow,
  renderHomePinnedTile, unreadRoomBadge,
} from './conversation-list.js';
import { $, esc, icon } from './dom.js';
import { ownerIdentity } from './identity.js';
import { renderCollapsedSpeedCount, renderSidebarSpeedBolt } from './inference-speed.js';
import { parseSingleElement, reconcileKeyedChildren } from './reconcile.js';
import { DEFAULT_FOLDER_ID, homeOrg, isFolderCollapsed } from './session.js';
import { state, ui } from './state.js';

let topbarRenderFrame = 0;
function scheduleRenderTopbar() {
  if (topbarRenderFrame) return;
  topbarRenderFrame = requestAnimationFrame(() => { topbarRenderFrame = 0; renderTopbar(); });
}

export function renderTopbar() {
  if (topbarRenderFrame) { cancelAnimationFrame(topbarRenderFrame); topbarRenderFrame = 0; }
  const sidebar = $('#contact-sidebar');
  if (!sidebar) return;
  mountSidebar(sidebar);
  const entries = collectSidebarEntries();
  const creatingActive = ui.view === 'chat' && ui.creatingRoom;
  const claimListActions = createListActions(creatingActive);
  updateNodeStrip(sidebar, entries.hub);
  const sections = buildSidebarSections(entries, creatingActive, claimListActions);
  reconcileSidebar(sidebar._scroll, sections);
  updateSidebarControls(sidebar, creatingActive);

  $('.app-shell').classList.toggle('mobile-room', ui.view === 'chat' && ui.mobileRoom);
  $('.app-shell').classList.toggle('management-open', ui.view !== 'chat');
}

function mountSidebar(sidebar) {
  // Mount persistent sidebar skeleton once so <summon-wordmark> and scroll containers never get destroyed.
  if (!sidebar._persistentMounted) {
    sidebar._persistentMounted = true;
    sidebar.innerHTML = `<div class="sidebar-toolbar"><summon-wordmark></summon-wordmark>
        <button type="button" class="sidebar-toggle-btn sidebar-toolbar-toggle" data-action="toggle-sidebar" title="收起侧栏" aria-label="收起侧栏">${icon('panel', 18)}</button></div>
      <div class="sidebar-node-strip"></div>
      <div class="contacts-scroll"></div>
      <div class="sidebar-controls"></div>`;
    sidebar._nodeStrip = $('.sidebar-node-strip', sidebar);
    sidebar._scroll = $('.contacts-scroll', sidebar);
    sidebar._controls = $('.sidebar-controls', sidebar);
  }
}

function sortFocusEntries(entries) {
  return [...entries].sort((a, b) => {
    const rank = e => (e.room?.pending_prompt || e.hasWaitingInput ? 3 : e.running ? 2 : 1);
    const diff = rank(b) - rank(a);
    if (diff !== 0) return diff;
    const eA = Number(a.room?.attention?.energy ?? 0);
    const eB = Number(b.room?.attention?.energy ?? 0);
    if (eB !== eA) return eB - eA;
    return String(b.sortDate).localeCompare(String(a.sortDate));
  });
}

function collectSidebarEntries() {
  const query = ui.roomQuery.trim().toLowerCase();
  const hub = window.SummonHub;
  const useMixed = Boolean(hub?.state?.initialized && hub.onlineNodes().length);
  const sourceVisible = useMixed ? hub.mixedRooms(state.rooms) : state.rooms;
  const sourceShelved = useMixed
    ? hub.mixedRooms(state.shelvedRooms || [], { includeShelved: true, activeShelved: state.shelvedRooms || [] })
    : (state.shelvedRooms || []);
  const sourceArchived = useMixed
    ? hub.mixedRooms(state.archivedRooms || [], { includeArchived: true, activeArchived: state.archivedRooms || [] })
    : (state.archivedRooms || []);
  const visibleEntries = buildHomeEntries(sourceVisible);
  const shelvedEntries = buildHomeEntries(sourceShelved);
  const archivedEntries = buildHomeEntries(sourceArchived);
  const assistantEntries = [...shelvedEntries, ...archivedEntries].sort(
    (a, b) => String(b.sortDate).localeCompare(String(a.sortDate)) || a.title.localeCompare(b.title, 'zh-Hans-CN'),
  );
  const allSearchEntries = [...visibleEntries, ...shelvedEntries, ...archivedEntries];
  const filteredEntries = query
    ? allSearchEntries.filter(entry => entry.title.toLowerCase().includes(query) || entry.preview.toLowerCase().includes(query))
    : visibleEntries;
  const byKey = new Map(visibleEntries.map(entry => [entry.key, entry]));
  const activeNodeId = hub?.state?.activeNodeId || '';
  const hubEntry = visibleEntries.find(entry => entry.isHub && (!activeNodeId || entry.nodeId === activeNodeId))
    || visibleEntries.find(entry => entry.isHub)
    || null;
  const focusEntries = query
    ? []
    : sortFocusEntries(visibleEntries.filter(entry => entry.isFocus && (!hubEntry?.nodeId || !entry.nodeId || entry.nodeId === hubEntry.nodeId)));
  const nonHubProjectVisible = visibleEntries.filter(entry => !entry.isHub && !entry.isFocus);
  const serverPinnedKeys = new Set(nonHubProjectVisible.filter(entry => !entry.isSystem && entry.shelfPolicy === 'pinned').map(entry => entry.key));
  const pinnedByLocalOrder = query
    ? []
    : homeOrg.pinnedKeys
        .map(key => byKey.get(key))
        .filter(entry => entry && !entry.isHub && !entry.isFocus && (entry.isSystem || serverPinnedKeys.has(entry.key)));
  const pinnedSet = new Set(pinnedByLocalOrder.map(entry => entry.key));
  const serverPinnedExtra = query ? [] : nonHubProjectVisible.filter(entry => !entry.isSystem && entry.shelfPolicy === 'pinned' && !pinnedSet.has(entry.key));
  const pinnedEntries = [...pinnedByLocalOrder, ...serverPinnedExtra];
  for (const extra of serverPinnedExtra) pinnedSet.add(extra.key);
  const unpinnedEntries = query ? filteredEntries : nonHubProjectVisible.filter(entry => !pinnedSet.has(entry.key));
  const assignedKeys = new Set(homeOrg.folders.flatMap(f => f.keys || []));
  const defaultEntries = unpinnedEntries.filter(entry => !assignedKeys.has(entry.key) && !entry.isSystem);
  const systemEntries = unpinnedEntries.filter(entry => !assignedKeys.has(entry.key) && entry.isSystem);
  return {
    query, hub, focusEntries, shelvedEntries, archivedEntries, assistantEntries,
    filteredEntries, hubEntry, pinnedEntries, unpinnedEntries, defaultEntries, systemEntries,
  };
}

// Only the first visible folder gets the search and create actions.
function createListActions(creatingActive) {
  const listActionsHtml = ui.searchOpen ? '' : `<div class="folder-header-actions">
    <button type="button" class="folder-action-btn" data-action="toggle-search" title="搜索群聊" aria-label="搜索群聊">${icon('search', 16)}</button>
    <button type="button" class="folder-action-btn is-create ${creatingActive ? 'selected' : ''}" data-action="new-room" title="新建群聊" aria-label="新建群聊" aria-pressed="${creatingActive}">${icon('plus', 17)}</button>
  </div>`;
  let listActionsRendered = false;
  return () => {
    if (listActionsRendered || !listActionsHtml) return '';
    listActionsRendered = true;
    return listActionsHtml;
  };
}

function updateNodeStrip(sidebar, hub) {
  const nodeStripHtml = hub?.renderNodeFilterBar?.() || '';
  if (sidebar._lastNodeStrip !== nodeStripHtml) {
    sidebar._lastNodeStrip = nodeStripHtml;
    sidebar._nodeStrip.innerHTML = nodeStripHtml;
  }
}

function makeRowItems(entries, opts = {}) {
  return entries.map(entry => {
    const html = renderHomeEntryRow(entry, opts);
    return { key: `row:${entry.key}`, sig: html, renderHtml: () => html };
  });
}

function folderSection(key, sectionClass, headerHtml, rowItems, emptyHtml) {
  return { key, sectionClass, headerHtml, rowItems, emptyHtml, kind: 'folder' };
}

function hubSection(hubEntry, focusEntries = []) {
  const speech = hubCardSpeech(hubEntry);
  const pp = hubEntry.room?.pending_prompt;
  const pendingTag = pp
    ? (['confirm', 'permission', 'secret'].includes(pp.kind)
        ? '<span class="contact-pending-tag is-confirm">待确认</span>'
        : '<span class="contact-pending-tag is-reply">等你回复</span>')
    : '';
  const hasFocus = focusEntries.length > 0;
  const anyFocusRunning = focusEntries.some(e => e.running);
  const expanded = ui.focusDropdownOpen !== false;
  const collapsedFocusSpeed = !expanded ? renderCollapsedSpeedCount(focusEntries, true) : '';
  const hubBolt = renderSidebarSpeedBolt(hubEntry.room);
  const toggleBtn = hasFocus
    ? `<button type="button" class="hub-focus-toggle ${anyFocusRunning ? 'is-live' : ''}" data-action="toggle-focus-dropdown" aria-expanded="${expanded}" title="${expanded ? '收起轻量关注主题' : '展开轻量关注主题'}">${anyFocusRunning ? '<i class="hub-focus-toggle-dot" aria-hidden="true"></i>' : ''}<span>${focusEntries.length}</span>${collapsedFocusSpeed}<i class="hub-focus-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</i></button>`
    : '';
  const dropdownHtml = hasFocus && expanded
    ? `<div class="hub-focus-dropdown" role="list" aria-label="当前关注主题">${focusEntries.map(renderFocusDropdownRow).join('')}</div>`
    : '';
  const hubHtml = `<section class="sidebar-section summon-hub-anchor-section ${hasFocus ? 'has-focus-items' : ''}">
        <div class="summon-hub-card-wrap ${hubEntry.selected ? 'selected' : ''} ${hasFocus ? 'has-focus-toggle' : ''}">
          <button class="contact-row summon-hub-row ${hubEntry.selected ? 'selected' : ''} ${hubEntry.running ? 'is-working' : ''} ${pp ? 'has-pending-action' : ''}" data-action="select-room" data-id="${esc(hubEntry.id)}" data-node-id="${esc(hubEntry.nodeId || '')}" data-home-key="${esc(hubEntry.key)}" ${hubEntry.selected ? 'aria-current="page"' : ''} title="${esc(hubEntry.title)}">
            <span class="contact-avatar-wrap summon-hub-avatar-wrap">${groupAvatar(hubEntry.room, 48, `sidebar:hub:${hubEntry.nodeId || ''}:${hubEntry.id}`)}${hubEntry.running ? '<i class="presence-dot running" aria-hidden="true"></i>' : ''}</span>
            <span class="contact-copy summon-hub-copy"><span class="contact-heading"><strong>${esc(hubEntry.title)}</strong>${hubBolt}${pendingTag}${hasFocus ? '' : renderContactTime(hubEntry.room)}</span><span class="contact-preview ${hubEntry.running ? 'is-working' : ''}">${esc(speech.text)}</span></span>
            ${unreadRoomBadge(hubEntry.room)}
          </button>
          ${toggleBtn}
        </div>
        ${dropdownHtml}
      </section>`;
  const sig = hubHtml.replace(/(data-live-timer[^>]*>)[^<]*/g, '$1');
  return { key: 'sec:hub', kind: 'static', sig, renderHtml: () => hubHtml };
}

function archiveRow(assistantEntries) {
  const previewNames = assistantEntries.slice(0, 3).map(e => e.title).join('、')
    + (assistantEntries.length > 3 ? ` 等 ${assistantEntries.length} 个` : '');
  const hasSelected = assistantEntries.some(e => e.selected);
  const hasRunning = assistantEntries.some(e => !e.archived && e.running);
  const speedBadge = renderCollapsedSpeedCount(assistantEntries);
  const archHtml = `<button type="button" class="contact-row archive-assistant-row ${hasSelected ? 'selected' : ''}" data-action="open-archive-assistant" title="群助手（${assistantEntries.length} 个已收纳会话）">
            <span class="contact-avatar-wrap"><span class="archive-assistant-avatar" aria-hidden="true">${icon('archive', 20)}</span>${hasRunning ? '<i class="presence-dot running" aria-hidden="true"></i>' : ''}</span>
            <span class="contact-copy"><span class="contact-heading"><strong>群助手</strong><span class="archive-assistant-count">${assistantEntries.length}</span>${speedBadge}</span><span class="contact-preview">${esc(previewNames)}</span></span>
          </button>`;
  return { key: 'row:__archive_assistant__', sig: archHtml, renderHtml: () => archHtml };
}

function buildSidebarSections(entries, creatingActive, claimListActions) {
  const { query, focusEntries, assistantEntries, hubEntry, filteredEntries, pinnedEntries } = entries;
  if (ui.archiveDrawerOpen && assistantEntries.length) {
    const filteredAssistant = query
      ? assistantEntries.filter(entry => entry.title.toLowerCase().includes(query) || entry.preview.toLowerCase().includes(query))
      : assistantEntries;
    const headerHtml = `<div class="archive-assistant-header">
        <button type="button" class="archive-assistant-back" data-action="close-archive-assistant" aria-label="返回群聊列表">${icon('chevronBack', 16)}<span>返回</span></button>
        <strong>群助手</strong>
        <span class="archive-assistant-count">${assistantEntries.length}</span>
      </div>`;
    return [
      folderSection('sec:archive-head', 'sidebar-section archive-assistant-head', headerHtml, [], ''),
      { key: 'sec:archive-search', kind: 'search', creatingActive, placeholder: '搜索群助手内的会话', hideCreate: true, hideClose: !query },
      folderSection('sec:archive-panel', 'sidebar-section archive-assistant-panel', '', makeRowItems(filteredAssistant, { showArchivedBadge: true }), '<p class="sidebar-empty">没有匹配的已收纳会话</p>'),
    ];
  }

  const sections = [];
  if (hubEntry) sections.push(hubSection(hubEntry, focusEntries));
  if (ui.searchOpen) {
    sections.push({ key: 'sec:search', kind: 'search', creatingActive });
  }
  if (query) {
    sections.push(folderSection('sec:query', 'sidebar-section', '', makeRowItems(filteredEntries, { showArchivedBadge: true, showShelfBadge: true }), '<p class="sidebar-empty">没有匹配的群聊</p>'));
    return sections;
  }

  if (pinnedEntries.length) {
    const pinnedItems = pinnedEntries.map(entry => {
      const html = renderHomePinnedTile(entry);
      return { key: `pin:${entry.key}`, sig: html, renderHtml: () => html };
    });
    sections.push({ key: 'sec:pinned', kind: 'pinned', items: pinnedItems });
  }
  sections.push(...buildFolderSections(entries, claimListActions));
  return sections;
}

function buildFolderSections(entries, claimListActions) {
  const { defaultEntries, assistantEntries, unpinnedEntries, systemEntries } = entries;
  const sections = [];
  if (defaultEntries.length || assistantEntries.length || !homeOrg.folders.length) {
    const collapsed = isFolderCollapsed(DEFAULT_FOLDER_ID);
    const rows = makeRowItems(defaultEntries);
    if (assistantEntries.length) rows.push(archiveRow(assistantEntries));
    const speedCount = collapsed ? renderCollapsedSpeedCount([...defaultEntries, ...assistantEntries]) : '';
    const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="${DEFAULT_FOLDER_ID}"><span class="folder-header-label"><span>群聊</span>${icon('chevronDown', 13)}</span><span class="folder-count">${defaultEntries.length + assistantEntries.length}</span>${speedCount}</button>${claimListActions()}</div>`;
    sections.push(folderSection('sec:default', `sidebar-section folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, rows, '<p class="sidebar-empty">点右侧 + 开始建一个新群</p>'));
  }
  for (const folder of homeOrg.folders) {
    const folderKeys = new Set(folder.keys || []);
    const folderEntries = unpinnedEntries.filter(entry => folderKeys.has(entry.key));
    const collapsed = isFolderCollapsed(folder.id);
    const speedCount = collapsed ? renderCollapsedSpeedCount(folderEntries) : '';
    const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="${esc(folder.id)}" data-folder-id="${esc(folder.id)}"><span class="folder-header-label"><span>${esc(folder.name)}</span>${icon('chevronDown', 13)}</span><span class="folder-count">${folderEntries.length}</span>${speedCount}</button>${claimListActions()}</div>`;
    sections.push(folderSection(`sec:folder:${folder.id}`, `sidebar-section folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, makeRowItems(folderEntries), '<p class="sidebar-empty">右键任意群聊可移入此分组</p>'));
  }
  if (systemEntries.length) {
    const collapsed = isFolderCollapsed('__system__');
    const speedCount = collapsed ? renderCollapsedSpeedCount(systemEntries) : '';
    const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="__system__"><span class="folder-header-label"><span>系统</span>${icon('chevronDown', 13)}</span><span class="folder-count">${systemEntries.length}</span>${speedCount}</button>${claimListActions()}</div>`;
    sections.push(folderSection('sec:system', `sidebar-section folder-section system-folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, makeRowItems(systemEntries), ''));
  }
  return sections;
}

function reconcileSearch(secMap, spec) {
  let rec = secMap.get(spec.key);
  const placeholder = spec.placeholder || '搜索群聊';
  if (!rec) {
    const el = parseSingleElement(`<section class="sidebar-section sidebar-search-section">
          <div class="sidebar-search-row">
            <div class="sidebar-search-bar">
              <span class="sidebar-search-icon" aria-hidden="true">${icon('search', 15)}</span>
              <input id="room-search" value="${esc(ui.roomQuery)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}">
              <button type="button" class="sidebar-search-close" data-action="toggle-search" title="关闭搜索" aria-label="关闭搜索" ${spec.hideClose ? 'hidden' : ''}>${icon('close', 14)}</button>
            </div>
            ${spec.hideCreate ? '' : `<button type="button" class="folder-action-btn is-create ${spec.creatingActive ? 'selected' : ''}" data-action="new-room" title="新建群聊" aria-label="新建群聊" aria-pressed="${spec.creatingActive}">${icon('plus', 17)}</button>`}
          </div>
        </section>`);
    rec = { el };
    secMap.set(spec.key, rec);
  } else {
    const input = $('#room-search', rec.el);
    if (input) {
      if (input !== document.activeElement && input.value !== ui.roomQuery) input.value = ui.roomQuery;
      if (input.placeholder !== placeholder) { input.placeholder = placeholder; input.setAttribute('aria-label', placeholder); }
    }
    const closeBtn = $('.sidebar-search-close', rec.el);
    if (closeBtn) closeBtn.hidden = Boolean(spec.hideClose);
    const createBtn = $('.is-create', rec.el);
    if (createBtn) {
      createBtn.classList.toggle('selected', spec.creatingActive);
      createBtn.setAttribute('aria-pressed', String(spec.creatingActive));
    }
  }
}

function reconcilePinned(secMap, spec) {
  let rec = secMap.get(spec.key);
  if (!rec) {
    const el = document.createElement('section');
    el.className = 'sidebar-section pinned-section';
    const shelf = document.createElement('div');
    shelf.className = 'pinned-shelf';
    el.append(shelf);
    rec = { el, shelf };
    secMap.set(spec.key, rec);
  }
  reconcileKeyedChildren(rec.shelf, spec.items);
}

function reconcileFolder(secMap, spec) {
  let rec = secMap.get(spec.key);
  if (!rec) {
    const el = document.createElement('section');
    el.className = spec.sectionClass;
    const headSlot = document.createElement('div');
    headSlot.style.display = 'contents';
    const list = document.createElement('div');
    list.className = 'bot-contacts';
    el.append(headSlot, list);
    rec = { el, headSlot, list, headSig: '' };
    secMap.set(spec.key, rec);
  }
  if (rec.el.className !== spec.sectionClass) rec.el.className = spec.sectionClass;
  if (rec.headSig !== spec.headerHtml) {
    rec.headSig = spec.headerHtml;
    rec.headSlot.innerHTML = spec.headerHtml;
  }
  const listItems = spec.rowItems.length
    ? spec.rowItems
    : (spec.emptyHtml ? [{ key: '__empty__', sig: spec.emptyHtml, renderHtml: () => spec.emptyHtml }] : []);
  reconcileKeyedChildren(rec.list, listItems);
}

function reconcileStatic(secMap, spec) {
  let rec = secMap.get(spec.key);
  if (!rec) {
    const el = parseSingleElement(spec.renderHtml());
    rec = { el, sig: spec.sig };
    secMap.set(spec.key, rec);
    if (el) window.SummonAvatars?.hydrate?.(el);
  } else if (rec.sig !== spec.sig) {
    const nextEl = parseSingleElement(spec.renderHtml());
    if (nextEl) {
      rec.el.replaceWith(nextEl);
      rec.el = nextEl;
      rec.sig = spec.sig;
      window.SummonAvatars?.hydrate?.(nextEl);
    }
  }
}

// Preserve the active search input and unchanged contacts across section reorders.
function reconcileSidebar(scrollHost, sectionItems) {
  if (!scrollHost._secMap) scrollHost._secMap = new Map();
  const secMap = scrollHost._secMap;
  const desiredSecs = new Set();
  for (const spec of sectionItems) {
    desiredSecs.add(spec.key);
    if (spec.kind === 'search') reconcileSearch(secMap, spec);
    else if (spec.kind === 'pinned') reconcilePinned(secMap, spec);
    else if (spec.kind === 'folder') reconcileFolder(secMap, spec);
    else reconcileStatic(secMap, spec);
  }
  for (const [k, rec] of secMap) {
    if (!desiredSecs.has(k)) { rec.el?.remove(); secMap.delete(k); }
  }
  let secCursor = scrollHost.firstElementChild;
  for (const spec of sectionItems) {
    const rec = secMap.get(spec.key);
    if (!rec?.el) continue;
    if (rec.el === secCursor) secCursor = secCursor.nextElementSibling;
    else scrollHost.insertBefore(rec.el, secCursor);
  }
}

function updateSidebarControls(sidebar, creatingActive) {
  const identity = ownerIdentity();
  const desktopUpdate = ui.desktopUpdate || window.SummonClients?.getDesktopUpdate?.() || null;
  const updateReady = Boolean(window.SummonDesktop && ['downloaded', 'manual'].includes(desktopUpdate?.status));
  const updateDownloading = Boolean(window.SummonDesktop && desktopUpdate?.status === 'downloading');
  const updateMenuItem = updateReady
    ? `<button class="apps-menu-update" data-action="install-desktop-update">${icon('install', 17)}<span>安装更新${desktopUpdate?.version ? ` v${esc(desktopUpdate.version)}` : ''}</span></button><div class="apps-menu-divider"></div>`
    : updateDownloading
      ? `<div class="apps-menu-update-progress">${icon('install', 15)}<span>正在下载更新 ${Number(desktopUpdate?.percent) || 0}%</span></div><div class="apps-menu-divider"></div>`
      : '';
  const settings = ui.menu === 'apps' ? `<div class="context-menu apps-menu">
    ${updateMenuItem}
    ${identity.signedIn
      ? `<div class="apps-menu-account"><strong>${esc(identity.name)}</strong><small>@${esc(identity.username || '')} · 云端账号</small></div>`
      : `<button class="apps-menu-login" data-action="open-account-login">${icon('link', 17)}<span>登录云端账号</span></button>`}
    <div class="apps-menu-divider"></div>
    <button data-action="edit-user-profile">${icon('edit', 17)}<span>编辑资料</span></button>
    <button data-action="open-panel">${icon('layers', 18)}<span>面板</span></button>
    <button data-action="open-settings">${icon('settings', 18)}<span>设置</span></button>
    ${identity.signedIn ? `<div class="apps-menu-divider"></div><button data-hub-action="logout">${icon('close', 16)}<span>退出账号</span></button>` : ''}
  </div>` : '';
  const connected = ui.streamConnected && ui.protocolReady;
  const modelsSidebarHtml = globalThis.SummonModels.sidebar({ esc, icon, invalidate: scheduleRenderTopbar });
  const controlsHtml = `<div class="rail-quick-actions">
        <button type="button" class="rail-action-btn ${creatingActive ? 'selected' : ''}" data-action="new-room" title="新建群聊" aria-label="新建群聊" aria-pressed="${creatingActive}">${icon('plus', 20)}</button>
        <button type="button" class="rail-action-btn ${ui.view !== 'chat' ? 'selected' : ''}" data-action="open-panel" title="面板" aria-label="面板">${icon('layers', 18)}</button>
        <button type="button" class="rail-action-btn" data-action="open-settings" title="设置" aria-label="设置">${icon('settings', 18)}</button>
      </div>
    <div class="sidebar-footer"><div class="menu-anchor sidebar-owner-anchor">
      <button class="sidebar-owner ${identity.signedIn ? '' : 'is-guest'} ${updateReady ? 'has-update' : ''}" data-action="owner-click" title="${updateReady ? `有新版本 v${esc(desktopUpdate?.version || '')} 可安装` : (identity.signedIn ? esc(identity.name) : '点击登录云端账号或管理设置')}" aria-label="${updateReady ? '有新版本可安装' : (identity.signedIn ? esc(identity.name) : '登录或设置')}" aria-expanded="${ui.menu === 'apps'}">
      <span class="sidebar-owner-visual"><span class="contact-avatar-wrap"><img class="sidebar-owner-frame" src="/icons/owner-paper-frame.png" width="100" height="100" alt="">
        ${avatar('user', 48)}<i class="presence-dot ${connected ? (identity.signedIn ? 'idle' : 'local') : 'unknown'}" aria-hidden="true"></i>${updateReady ? '<i class="update-ready-dot" aria-hidden="true"></i>' : ''}</span></span>
      <span class="sidebar-owner-name">${esc(identity.sidebarLabel)}</span></button>${settings}</div>
      ${modelsSidebarHtml}</div>`;
  if (sidebar._lastControlsHtml !== controlsHtml) {
    const hadAppsMenu = Boolean($('.apps-menu', sidebar._controls));
    sidebar._lastControlsHtml = controlsHtml;
    sidebar._controls.innerHTML = controlsHtml;
    window.SummonAvatars?.hydrate?.(sidebar._controls);
    if (!hadAppsMenu && ui.menu === 'apps') {
      const m = $('.apps-menu', sidebar._controls);
      if (m) window.SummonMotion?.animateMenuIn?.(m);
    }
  }
}
