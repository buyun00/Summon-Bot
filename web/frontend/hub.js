import { withLanguageContextChange, refreshLanguageMarkup, t as tr, translatedHtml as th } from './app/i18n.js';
(() => {
  'use strict';

  const DEFAULT_HUB_URL = 'https://summon.jiayan.ink';
  const publicHubs = { auto: DEFAULT_HUB_URL, cn: 'https://cn.summon.jiayan.ink', global: 'https://global.summon.jiayan.ink' };
  const PROTOCOL_VERSION = 3;
  const LAST_NODE_KEY = 'summon:hub:active-node:v1';

  const hub = {
    initialized: false,
    mode: 'local', // 'hub' | 'local'
    authenticated: false,
    localOnlyAvailable: false,
    user: null,
    hubUrl: DEFAULT_HUB_URL,
    hubConnected: false,
    hubError: '',
    localNodeId: null,
    localNodeName: '',
    maxUploadMb: 20,
    nodes: [],
    activeNodeId: null,
    filterNodeId: 'all',
    nodeSnapshots: new Map(), // nodeId -> { rooms, archivedRooms, bots, updatedAt }
    invites: [],
    invitesLoaded: false,
    sse: null,
    sseConnected: false,
    callbacks: null,
    remoteTimers: new Map(),
    authScreenOpen: false,
    authMode: 'login',
  };

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function onlineNodes() {
    return hub.nodes.filter(n => n.online);
  }

  function offlineNodes() {
    return hub.nodes.filter(n => !n.online);
  }

  function nodeById(id) {
    return hub.nodes.find(n => n.id === id) || null;
  }

  function nodeLabel(id) {
    const n = nodeById(id);
    if (!n) return '';
    return n.name || n.hostname || 'PC';
  }

  function apiPath(path, nodeId = hub.activeNodeId) {
    if (typeof path !== 'string') return path;
    if (!path.startsWith('/api/')) return path;
    if (path === '/api/releases' || path.startsWith('/api/releases/')) return path;
    if (!nodeId) return path;
    return `/nodes/${encodeURIComponent(nodeId)}${path}`;
  }

  function pickDefaultActiveNode() {
    const online = onlineNodes();
    if (hub.activeNodeId && online.some(n => n.id === hub.activeNodeId)) return hub.activeNodeId;
    const saved = (() => { try { return localStorage.getItem(LAST_NODE_KEY); } catch { return null; } })();
    if (saved && online.some(n => n.id === saved)) return saved;
    if (hub.localNodeId && online.some(n => n.id === hub.localNodeId)) return hub.localNodeId;
    return online[0]?.id || null;
  }

  async function hubRequest(path, method = 'GET', body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = typeof data?.error === 'string' ? data.error : data?.error?.message || '';
      const label = tr('web.hub.request_failed', { value: res.status });
      throw Object.assign(new Error([label, detail].filter(Boolean).join(' · ')), {
        status: res.status, code: data?.code || data?.error?.code, detail,
      });
    }
    return data;
  }

  async function fetchRemoteNodeSnapshot(nodeId) {
    if (!nodeId || nodeId === hub.activeNodeId) return;
    const node = nodeById(nodeId);
    if (!node || !node.online) return;
    try {
      const res = await fetch(`/nodes/${encodeURIComponent(nodeId)}/api/state`, {
        headers: { 'X-Summon-Protocol': String(PROTOCOL_VERSION), Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (nodeId === hub.activeNodeId || !nodeById(nodeId)?.online) return;
      const snap = data.snapshot || data;
      const nextSnap = {
        rooms: Array.isArray(snap.rooms) ? snap.rooms : [],
        shelvedRooms: Array.isArray(snap.shelvedRooms) ? snap.shelvedRooms : [],
        archivedRooms: Array.isArray(snap.archivedRooms) ? snap.archivedRooms : [],
        bots: Array.isArray(snap.bots) ? snap.bots : [],
        historyEpoch: snap.historyEpoch ?? data.historyEpoch ?? null,
        updatedAt: Date.now(),
      };
      hub.nodeSnapshots.set(nodeId, window.SummonReconcileNodeSnapshot?.(nodeId, nextSnap) || nextSnap);
      hub.callbacks?.onNodesUpdated?.();
    } catch {}
  }

  function scheduleRemoteNodeRefresh(nodeId) {
    if (!nodeId || nodeId === hub.activeNodeId) return;
    if (hub.remoteTimers.has(nodeId)) return;
    const timer = setTimeout(() => {
      hub.remoteTimers.delete(nodeId);
      void fetchRemoteNodeSnapshot(nodeId);
    }, 450);
    hub.remoteTimers.set(nodeId, timer);
  }

  function syncActiveSnapshot(state) {
    if (!hub.activeNodeId || !state) return;
    hub.nodeSnapshots.set(hub.activeNodeId, {
      rooms: Array.isArray(state.rooms) ? state.rooms : [],
      shelvedRooms: Array.isArray(state.shelvedRooms) ? state.shelvedRooms : [],
      archivedRooms: Array.isArray(state.archivedRooms) ? state.archivedRooms : [],
      bots: Array.isArray(state.bots) ? state.bots : [],
      updatedAt: Date.now(),
    });
  }

  function applyNodes(list, refreshOnline = false) {
    if (!Array.isArray(list)) return;
    if (window.SummonI18n.languageCommitLocked()) {
      return withLanguageContextChange(() => applyNodes(list, refreshOnline));
    }
    const prevOnline = new Set(onlineNodes().map(n => n.id));
    hub.nodes = list;
    const localNode = list.find(n => n.isLocal);
    if (localNode && typeof localNode.hubConnected === 'boolean') {
      hub.hubConnected = localNode.hubConnected;
      if (localNode.hubConnected) hub.hubError = '';
    }
    const nextOnline = new Set(onlineNodes().map(n => n.id));
    if (hub.filterNodeId !== 'all' && !hub.nodes.some(n => n.id === hub.filterNodeId)) {
      hub.filterNodeId = 'all';
    }
    for (const id of [...hub.nodeSnapshots.keys()]) {
      if (!nextOnline.has(id)) hub.nodeSnapshots.delete(id);
    }
    const prevActive = hub.activeNodeId;
    const nextActive = pickDefaultActiveNode();
    hub.activeNodeId = nextActive;
    const requests = [];
    for (const id of nextOnline) {
      if ((refreshOnline || !prevOnline.has(id)) && id !== hub.activeNodeId) {
        requests.push(fetchRemoteNodeSnapshot(id));
      }
    }
    if (prevActive !== nextActive) {
      hub.callbacks?.onActiveNodeChanged?.(nextActive);
    } else {
      hub.callbacks?.onNodesUpdated?.();
    }
    return Promise.allSettled(requests);
  }

  function upsertNode(node) {
    if (!node?.id) return;
    const idx = hub.nodes.findIndex(n => n.id === node.id);
    const next = [...hub.nodes];
    if (idx >= 0) next[idx] = { ...next[idx], ...node };
    else next.push(node);
    applyNodes(next);
  }

  function connectEvents() {
    if (hub.sse) {
      try { hub.sse.close(); } catch {}
      hub.sse = null;
    }
    if (hub.mode === 'hub' && !hub.authenticated) return;
    const sse = new EventSource('/hub/events');
    hub.sse = sse;
    let receivedInitialList = false;
    sse.onopen = () => {
      hub.sseConnected = true;
      hub.callbacks?.onStreamState?.(true);
    };
    sse.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'connected' || msg.type === 'nodes.sync') {
        if (Array.isArray(msg.nodes)) {
          applyNodes(msg.nodes, receivedInitialList || msg.type === 'nodes.sync');
          receivedInitialList = true;
        }
        return;
      }
      if (msg.type === 'node.status' && msg.node) {
        upsertNode(msg.node);
        return;
      }
      if (msg.type === 'node.removed' && msg.nodeId) {
        applyNodes(hub.nodes.filter(n => n.id !== msg.nodeId));
        return;
      }
      if (msg.type === 'node.event' && msg.nodeId) {
        if (msg.nodeId === hub.activeNodeId) {
          hub.callbacks?.onActiveNodeEvent?.(msg.event);
        } else if (msg.event?.type === 'room_read') {
          hub.callbacks?.onRemoteNodeEvent?.(msg.nodeId, msg.event);
        } else {
          scheduleRemoteNodeRefresh(msg.nodeId);
        }
        return;
      }
      if (msg.type === 'user.profile' && msg.user) {
        hub.user = msg.user;
        hub.callbacks?.onUserProfileUpdated?.(msg.user);
      }
    };
    sse.onerror = () => {
      hub.sseConnected = false;
      hub.callbacks?.onStreamState?.(false);
    };
  }

  async function refreshNodes() {
    try {
      const data = await hubRequest('/hub/nodes');
      await applyNodes(data.nodes || [], true);
    } catch {}
  }

  async function init(callbacks) {
    hub.callbacks = callbacks;
    try {
      const res = await fetch('/hub/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (res.status === 401) {
        hub.mode = 'hub';
        hub.authenticated = false;
        hub.initialized = true;
        openAuthOverlay({ mode: 'login', dismissible: false });
        return { ready: false, requiresAuth: true };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const me = await res.json();
      applyAuthMe(me);
      hub.initialized = true;
      await refreshNodes();
      connectEvents();
      return { ready: true, activeNodeId: hub.activeNodeId };
    } catch {
      // Fallback: legacy single-node mode without /hub/*
      hub.mode = 'local';
      hub.initialized = true;
      return { ready: true, activeNodeId: null };
    }
  }

  function applyAuthMe(me) {
    hub.mode = me.mode || 'hub';
    hub.authenticated = Boolean(me.authenticated ?? me.user);
    hub.localOnlyAvailable = Boolean(me.localOnlyAvailable);
    hub.user = me.user || null;
    hub.hubUrl = me.hubUrl || DEFAULT_HUB_URL;
    hub.hubConnected = Boolean(me.hubConnected);
    hub.hubError = me.hubError || '';
    hub.localNodeId = me.localNodeId || null;
    hub.localNodeName = me.localNodeName || '';
    if (typeof me.maxUploadMb === 'number') hub.maxUploadMb = me.maxUploadMb;
  }

  async function switchNode(nodeId, { refresh = true } = {}) {
    if (!nodeId || nodeId === hub.activeNodeId) return false;
    return withLanguageContextChange(() => activateNode(nodeId, refresh));
  }

  function activateNode(nodeId, refresh) {
    if (!nodeId || nodeId === hub.activeNodeId) return false;
    const node = nodeById(nodeId);
    if (!node || !node.online) return false;
    hub.activeNodeId = nodeId;
    void window.SummonI18n.syncLanguageScope(window.SummonI18n.resolveCurrentAccountScope(), nodeId);
    try { localStorage.setItem(LAST_NODE_KEY, nodeId); } catch {}
    if (refresh) hub.callbacks?.onActiveNodeChanged?.(nodeId);
    return true;
  }

  function setFilterNode(nodeId) {
    hub.filterNodeId = nodeId || 'all';
    hub.callbacks?.onNodesUpdated?.();
  }

  function mixedRooms(activeRooms = [], { includeArchived = false, activeArchived = [], includeShelved = false, activeShelved = [] } = {}) {
    const online = onlineNodes();
    if (!online.length) return [];
    const results = [];
    for (const node of online) {
      if (hub.filterNodeId !== 'all' && hub.filterNodeId !== node.id) continue;
      let list;
      if (node.id === hub.activeNodeId) {
        list = includeArchived ? activeArchived : (includeShelved ? activeShelved : activeRooms);
      } else {
        const snap = hub.nodeSnapshots.get(node.id);
        list = snap ? (includeArchived ? snap.archivedRooms : (includeShelved ? (snap.shelvedRooms || []) : snap.rooms)) : [];
      }
      for (const room of list || []) {
        results.push({
          ...room,
          _nodeId: node.id,
          _nodeName: node.name || node.hostname || 'PC',
          _isLocal: Boolean(node.isLocal),
        });
      }
    }
    return results;
  }

  function botsForNode(nodeId, activeBots = []) {
    if (!nodeId || nodeId === hub.activeNodeId) return activeBots;
    return hub.nodeSnapshots.get(nodeId)?.bots || [];
  }

  // --- Auth Overlay (Paper / Midnight native styling) ---
  function closeAuthOverlay() {
    hub.authScreenOpen = false;
    document.getElementById('summon-hub-auth-overlay')?.remove();
  }

  function openAuthOverlay({ mode = 'login', dismissible = hub.mode === 'local' } = {}) {
    hub.authScreenOpen = true;
    hub.authMode = mode;
    let root = document.getElementById('summon-hub-auth-overlay');
    if (!root) {
      root = document.createElement('div');
      root.id = 'summon-hub-auth-overlay';
      root.className = 'hub-auth-overlay';
      document.body.appendChild(root);
    }
    const isReg = mode === 'register';
    const isLocal = hub.mode === 'local';
    const card = () => `<div class="hub-auth-card" role="dialog" aria-modal="true" aria-label="${isReg ? th('web.hub.create_a_summon_bot_account') : th('web.hub.sign_in_to_summon_bot')}">
      <div class="hub-auth-head">
        ${window.SummonLanguageUI.renderQuickLanguageSelect()}
        <div>
          <h1>Summon Bot</h1>
          <p>${isLocal ? tr('web.hub.sign_in_to_connect_your_phone') : tr('web.hub.connect_your_computers_to_manage_chats')}</p>
        </div>
        ${dismissible ? '<button type="button" class="icon-button hub-auth-close" data-hub-action="close-auth" aria-label="' + th('common.close') + '">✕</button>' : ''}
      </div>
      <div class="hub-auth-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${!isReg}" class="${!isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="login">${th('web.hub.account_sign_in')}</button>
        <button type="button" role="tab" aria-selected="${isReg}" class="${isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="register">${th('web.hub.register_with_an_invite')}</button>
      </div>
      <form class="hub-auth-form" id="hub-auth-form">
        ${isReg ? `<label class="hub-field"><span>${th('web.hub.invite_code')}</span><input name="inviteCode" required autocomplete="off" placeholder="${th('web.hub.e_g_summon_xxxx_xxxx_xxxx')}"></label>` : ''}
        <label class="hub-field"><span>${th('web.hub.username')}</span><input name="username" required autocomplete="username" placeholder="${th('web.hub.2_32_letters_or_digits')}"></label>
        ${isReg ? `<label class="hub-field"><span>${th('web.hub.display_name_optional')}</span><input name="displayName" autocomplete="name" placeholder="${th('web.hub.your_nickname')}"></label>` : ''}
        <label class="hub-field"><span>${th('web.hub.password')}</span><input name="password" type="password" required autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="${isReg ? th('web.hub.at_least_8_characters') : th('web.hub.enter_password')}"></label>
        ${isLocal ? `<label class="hub-field"><span>${th('web.hub.name_of_this_computer')}</span><input name="nodeName" value="${esc(hub.localNodeName || '')}" placeholder="${th('web.hub.e_g_home_desktop_or_office')}"></label>` : ''}
        ${isLocal ? '<label class="hub-field"><span>' + th('web.hub.region') + '</span><select name="region">' +
          ['auto', 'cn', 'global', 'custom'].map(key => '<option value="' + key + '">' + th('web.hub.region_' + key) + '</option>').join('') +
          '</select></label><label class="hub-field" data-custom-hub><span>' + th('web.hub.hub_url') + '</span><input name="hubUrl" type="url" placeholder="https://hub.example.com"></label>' : ''}
        <p class="hub-auth-error" id="hub-auth-error" role="alert" hidden></p>
        <button type="submit" class="primary-button hub-auth-submit">${isReg ? th('web.hub.register_and_connect') : th('protect.auth.secret.open_login')}</button>
      </form>
      ${dismissible ? '<button type="button" class="text-button hub-auth-skip" data-hub-action="choose-local">' + th('web.hub.use_a_local_account_for_now') + '</button>' : ''}
    </div>`;

    root.innerHTML = card();

    const showSignInError = error => {
      const errEl = root.querySelector('#hub-auth-error');
      const raw = error.detail ?? error.message;
      errEl.textContent = [tr('web.hub.sign_in_failed_check_your_details'), raw].filter(Boolean).join(' · ');
    };
    let signInError;
    root.refreshLanguage = () => {
      refreshLanguageMarkup(root, card());
      if (signInError) showSignInError(signInError);
    };

    const form = root.querySelector('#hub-auth-form');
    if (isLocal) {
      const picker = form.elements.region;
      const custom = form.elements.hubUrl;
      const url = hub.hubUrl || DEFAULT_HUB_URL;
      picker.value = Object.keys(publicHubs).find(key => publicHubs[key] === url) || 'custom';
      if (picker.value === 'custom') custom.value = url;
      const update = () => {
        custom.disabled = picker.value !== 'custom';
        custom.required = !custom.disabled;
        form.querySelector('[data-custom-hub]').hidden = custom.disabled;
      };
      picker.onchange = update;
      update();
    }
    form.onsubmit = async event => {
      event.preventDefault();
      const errEl = root.querySelector('#hub-auth-error');
      const submitBtn = root.querySelector('.hub-auth-submit');
      signInError = null;
      errEl.hidden = true;
      submitBtn.disabled = true;
      const fd = new FormData(form);
      const payload = Object.fromEntries(fd.entries());
      if (isLocal) {
        if (payload.region !== 'custom') payload.hubUrl = publicHubs[payload.region];
        delete payload.region;
      }
      try {
        const endpoint = isReg ? '/hub/auth/register' : '/hub/auth/login';
        await withLanguageContextChange(async () => {
          const res = await hubRequest(endpoint, 'POST', payload);
          await applyAuthResult(res);
        });
      } catch (error) {
        signInError = error;
        showSignInError(error);
        errEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    };
  }

  function renderNodeFilterBar() {
    const online = onlineNodes();
    const offline = offlineNodes();
    const total = hub.nodes.length;

    // On local desktop when not signed in to Hub, keep the sidebar top clean (login entry lives on the bottom-left avatar & settings).
    if (hub.mode === 'local' && !hub.authenticated) {
      return '';
    }

    if (total <= 1 && !offline.length) return '';

    const pills = [
      `<button type="button" class="hub-node-pill ${hub.filterNodeId === 'all' ? 'active' : ''}" data-hub-action="filter-node" data-node-id="all">${th('web.hub.all')} <span class="hub-pill-count">${online.length}</span></button>`,
      ...online.map(n => `<button type="button" class="hub-node-pill ${hub.filterNodeId === n.id ? 'active' : ''}" data-hub-action="filter-node" data-node-id="${esc(n.id)}" title="${esc(n.hostname || n.name)}"><i class="hub-dot is-online"></i><span>${esc(n.name)}</span></button>`),
      ...offline.map(n => `<button type="button" class="hub-node-pill is-offline" data-action="open-settings" data-tab="connection" title="${th('web.hub.offline_computer_open_connection_settings_to')}"><i class="hub-dot is-offline"></i><span>${esc(n.name)}</span><em>${th('web.hub.offline')}</em></button>`),
    ];
    return `<div class="hub-node-strip" role="tablist" aria-label="${th('web.hub.filter_by_computer')}">${pills.join('')}</div>`;
  }

  function renderNoOnlineNodesEmpty() {
    const offline = offlineNodes();
    return `<div class="hub-empty-online">
      <div class="hub-empty-card">
        <h2>${th('web.hub.no_computers_online')}</h2>
        <p>${offline.length ? th('web.hub.all_linked_computers_are_offline_open', { value: offline.length }) : th('web.hub.install_summon_bot_on_your_computer')}</p>
        ${offline.length ? `<div class="hub-empty-nodes">${offline.map(n => `<span class="hub-node-pill is-offline"><i class="hub-dot is-offline"></i>${esc(n.name)} ${th('web.hub.offline_suffix')}</span>`).join('')}</div>` : ''}
        <div class="hub-empty-actions">
          <button type="button" class="primary-button" data-action="open-settings">${th('web.hub.open_settings_download_desktop_app')}</button>
          <button type="button" class="secondary-button" data-hub-action="refresh-nodes">${th('web.hub.check_again')}</button>
        </div>
      </div>
    </div>`;
  }

  function renderHubSettingsSection() {
    const online = onlineNodes();
    const isAdmin = hub.user?.role === 'admin';
    const accountCard = hub.authenticated && hub.user
      ? `<div class="settings-section">
          <h3 class="settings-group-label">${th('web.hub.hub_account_and_linked_computers')}</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>${esc(hub.user.displayName || hub.user.username)} <span class="settings-pill">${hub.user.role === 'admin' ? tr('web.hub.administrator') : tr('web.hub.member')}</span></strong>
                <small><i class="settings-status-dot ${(hub.mode === 'hub' ? hub.sseConnected : hub.hubConnected) ? 'is-ok' : 'is-warn'}" aria-hidden="true"></i>@${esc(hub.user.username)} · ${esc(hub.mode === 'local' ? hub.hubUrl : location.origin)}${hub.mode === 'local' ? (hub.hubConnected ? ' ' + th('web.hub.tunnel_connected') + '' : ` · ${esc(hub.hubError || tr('web.hub.reconnecting'))}`) : ''}</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="secondary-button small-button" data-hub-action="refresh-nodes">${th('web.hub.refresh_computers')}</button>
                <button type="button" class="secondary-button small-button" data-hub-action="logout">${th('protect.account.logout.trigger')}</button>
              </div>
            </div>
          </div>
        </div>`
      : `<div class="settings-section">
          <h3 class="settings-group-label">${th('web.hub.link_computers_through_the_hub')}</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>${th('web.hub.signed_out_of_the_hub')}</strong>
                <small>${th('web.hub.sign_in_or_register_with_an')}</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="primary-button small-button" data-hub-action="open-login">${th('web.hub.sign_in_register')}</button>
              </div>
            </div>
          </div>
        </div>`;

    const nodesCard = `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">${tr('web.hub.linked_computers_online', { value: online.length })}</h3>
      </div>
      <div class="settings-card">
        ${hub.nodes.length ? hub.nodes.map(n => `<div class="settings-row">
          <div class="settings-row-copy">
            <strong><i class="hub-dot ${n.online ? 'is-online' : 'is-offline'}"></i> ${esc(n.name)}${n.isLocal ? ' <span class="settings-pill">' + th('web.hub.direct_local_connection') + '</span>' : ''}${n.id === hub.activeNodeId ? ' <span class="settings-pill">' + th('web.hub.current_settings_target') + '</span>' : ''}</strong>
            <small>${n.online ? th('web.hub.online') : th('web.hub.offline')}${n.hostname ? ' · ' + esc(n.hostname) : ''}${n.platform && n.platform !== 'unknown' ? ' · ' + esc(n.platform) : ''}</small>
          </div>
          <div class="settings-row-actions">
            ${n.online && n.id !== hub.activeNodeId ? `<button type="button" class="secondary-button small-button" data-hub-action="switch-node" data-node-id="${esc(n.id)}">${th('web.hub.switch_to_this_computer')}</button>` : ''}
            <button type="button" class="text-button" data-hub-action="rename-node" data-node-id="${esc(n.id)}">${th('web.hub.rename')}</button>
            ${hub.authenticated ? `<button type="button" class="text-button danger-text" data-hub-action="delete-node" data-node-id="${esc(n.id)}">${th('web.hub.unlink')}</button>` : ''}
          </div>
        </div>`).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>' + th('web.hub.no_linked_computers') + '</strong></div></div>'}
      </div>
    </div>`;

    const invitesCard = isAdmin ? `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">${th('web.hub.trial_invites_admin')}</h3>
        <button type="button" class="primary-button small-button" data-hub-action="create-invite">${th('web.hub.create_invite_code')}</button>
      </div>
      <div class="settings-card">
        ${hub.invites.length ? hub.invites.slice(0, 15).map(inv => {
          const exhausted = inv.revoked || inv.used_count >= inv.max_uses;
          return `<div class="settings-row">
            <div class="settings-row-copy">
              <strong><code>${esc(inv.code)}</code> <span class="settings-pill">${inv.used_count}/${inv.max_uses}</span>${exhausted ? ' <span class="settings-pill">' + th('web.hub.expired') + '</span>' : ''}</strong>
              <small>${esc(inv.note || tr('web.hub.standard_trial_invite'))}</small>
            </div>
            <div class="settings-row-actions">
              ${!exhausted ? `<button type="button" class="secondary-button small-button" data-hub-action="copy-invite" data-code="${esc(inv.code)}">${th('web.hub.copy')}</button>` : ''}
              ${!inv.revoked ? `<button type="button" class="text-button danger-text" data-hub-action="revoke-invite" data-code="${esc(inv.code)}">${th('web.hub.revoke')}</button>` : ''}
            </div>
          </div>`;
        }).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>' + th('web.hub.use_create_invite_code_above_to') + '</strong></div></div>'}
      </div>
    </div>` : '';

    return accountCard + nodesCard + invitesCard;
  }

  async function loadInvites() {
    if (!hub.authenticated || hub.user?.role !== 'admin') return;
    try {
      const data = await hubRequest('/hub/admin/invites');
      hub.invites = data.invites || [];
      hub.invitesLoaded = true;
      hub.callbacks?.onNodesUpdated?.();
    } catch {}
  }

  document.addEventListener('click', async event => {
    const btn = event.target.closest('[data-hub-action]');
    if (!btn) return;
    const action = btn.dataset.hubAction;
    if (action === 'close-auth') return closeAuthOverlay();
    if (action === 'choose-local') {
      await withLanguageContextChange(() => {
        closeAuthOverlay();
        hub.callbacks?.onChooseLocal?.();
      });
      return;
    }
    if (action === 'auth-tab') return openAuthOverlay({ mode: btn.dataset.mode, dismissible: hub.mode === 'local' });
    if (action === 'open-login') return openAuthOverlay({ mode: 'login', dismissible: hub.mode === 'local' });
    if (action === 'filter-node') return setFilterNode(btn.dataset.nodeId);
    if (action === 'switch-node') return void switchNode(btn.dataset.nodeId);
    if (action === 'refresh-nodes') {
      await refreshNodes();
      hub.callbacks?.toast?.(tr('web.hub.computer_status_refreshed'));
      return;
    }
    if (action === 'logout') {
      try {
        await withLanguageContextChange(async () => {
          await hubRequest('/hub/auth/logout', 'POST', {});
          hub.authenticated = false;
          hub.user = null;
          await window.SummonI18n.syncLanguageScope(hub.mode === 'local' ? 'local' : '', hub.mode === 'local' ? hub.activeNodeId : '');
          hub.hubConnected = false;
          if (hub.mode === 'hub') {
            hub.nodes = [];
            hub.activeNodeId = null;
            hub.sse?.close();
            openAuthOverlay({ mode: 'login', dismissible: false });
          } else {
            await refreshNodes();
            hub.callbacks?.onNodesUpdated?.();
            hub.callbacks?.toast?.(tr('web.hub.signed_out_of_the_hub_only'));
          }
        });
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'rename-node') {
      const id = btn.dataset.nodeId;
      const current = nodeById(id);
      const nextName = prompt(tr('web.hub.enter_a_new_computer_name'), current?.name || '');
      if (!nextName || !nextName.trim()) return;
      try {
        await hubRequest(`/hub/nodes/${encodeURIComponent(id)}`, 'PATCH', { name: nextName.trim() });
        await refreshNodes();
        hub.callbacks?.toast?.(tr('web.hub.computer_name_updated'));
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'delete-node') {
      const id = btn.dataset.nodeId;
      const current = nodeById(id);
      if (!confirm(tr('web.hub.unlink_from_the_hub_its_local', { value: current?.name || id }))) return;
      try {
        await hubRequest(`/hub/nodes/${encodeURIComponent(id)}`, 'DELETE');
        await refreshNodes();
        hub.callbacks?.toast?.(tr('web.hub.computer_unlinked'));
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'create-invite') {
      const note = prompt(tr('web.hub.invite_note_optional_e_g_a'), '') ?? '';
      try {
        const res = await hubRequest('/hub/admin/invites', 'POST', { maxUses: 1, days: 30, note });
        await loadInvites();
        if (res.invite?.code) {
          try { await navigator.clipboard.writeText(res.invite.code); hub.callbacks?.toast?.(tr('web.hub.invite_code_created_and_copied', { value: res.invite.code })); }
          catch { hub.callbacks?.toast?.(tr('web.hub.invite_code_created', { value: res.invite.code })); }
        }
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
      return;
    }
    if (action === 'copy-invite') {
      const code = btn.dataset.code;
      try { await navigator.clipboard.writeText(code); hub.callbacks?.toast?.(tr('web.hub.copied', { value: code })); }
      catch { hub.callbacks?.toast?.(code); }
      return;
    }
    if (action === 'revoke-invite') {
      const code = btn.dataset.code;
      try {
        await hubRequest(`/hub/admin/invites/${encodeURIComponent(code)}`, 'DELETE');
        await loadInvites();
        hub.callbacks?.toast?.(tr('web.hub.invite_code_revoked'));
      } catch (e) { hub.callbacks?.toast?.(e.message, true); }
    }
  });

  async function applyAuthResult(res) {
    if (hub.mode === 'local') {
      applyAuthMe(res);
    } else {
      hub.authenticated = true;
      hub.user = res?.user || hub.user;
      if (typeof res?.maxUploadMb === 'number') hub.maxUploadMb = res.maxUploadMb;
    }
    await window.SummonI18n.syncLanguageScope(window.SummonI18n.resolveCurrentAccountScope(), hub.activeNodeId || '');
    closeAuthOverlay();
    await refreshNodes();
    connectEvents();
    hub.callbacks?.onAuthSuccess?.();
  }

  async function updateProfile(displayName) {
    const res = await hubRequest('/hub/auth/profile', 'PUT', { displayName });
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  async function uploadAvatar(dataUrl) {
    const res = await hubRequest('/hub/auth/avatar', 'PUT', { dataUrl });
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  async function clearAvatar() {
    const res = await hubRequest('/hub/auth/avatar', 'DELETE');
    if (res?.user) {
      hub.user = res.user;
      hub.callbacks?.onUserProfileUpdated?.(res.user);
    }
    return res?.user || null;
  }

  window.SummonHub = Object.freeze({
    state: hub,
    init,
    apiPath,
    onlineNodes,
    offlineNodes,
    nodeById,
    nodeLabel,
    switchNode,
    setFilterNode,
    refreshNodes,
    syncActiveSnapshot,
    mixedRooms,
    botsForNode,
    refreshLanguage: () => document.getElementById('summon-hub-auth-overlay')?.refreshLanguage?.(),
    openAuthOverlay,
    closeAuthOverlay,
    applyAuthResult,
    updateProfile,
    uploadAvatar,
    clearAvatar,
    renderNodeFilterBar,
    renderNoOnlineNodesEmpty,
    renderHubSettingsSection,
    loadInvites,
  });
})();
