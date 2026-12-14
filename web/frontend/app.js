'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
// Display preferences sync between localStorage (instant paint) and host /api/ui-preferences (cross-client & Bot control).
const UI_BUILD = '2026.11.30';
const themePreferenceKey = 'summon:theme:v1';
const uiPrefStampKey = 'summon:ui-prefs-stamp:v1';
let uiPrefSyncTimer = null;
let lastAppliedUiPrefStamp = (() => {
  try { return localStorage.getItem(uiPrefStampKey) || ''; } catch { return ''; }
})();
function scheduleUiPreferencesSync() {
  if (!ui?.protocolReady || typeof api !== 'function') return;
  clearTimeout(uiPrefSyncTimer);
  uiPrefSyncTimer = setTimeout(() => {
    uiPrefSyncTimer = null;
    void api('/api/ui-preferences', 'PUT', {
      theme: themePreference,
      desktop: displayPreferences.desktop,
      mobile: displayPreferences.mobile,
    }).then(saved => {
      if (saved?.updatedAt) {
        lastAppliedUiPrefStamp = saved.updatedAt;
        try { localStorage.setItem(uiPrefStampKey, saved.updatedAt); } catch {}
      }
    }).catch(() => {});
  }, 240);
}
function applyServerUiPreferences(serverPrefs) {
  if (!serverPrefs || typeof serverPrefs !== 'object' || !serverPrefs.updatedAt) return;
  if (serverPrefs.updatedAt === lastAppliedUiPrefStamp) return;
  if (lastAppliedUiPrefStamp && Date.parse(serverPrefs.updatedAt) <= Date.parse(lastAppliedUiPrefStamp)) return;
  lastAppliedUiPrefStamp = serverPrefs.updatedAt;
  try { localStorage.setItem(uiPrefStampKey, serverPrefs.updatedAt); } catch {}
  let changed = false;
  if (['system', 'light', 'dark'].includes(serverPrefs.theme) && serverPrefs.theme !== themePreference) {
    themePreference = serverPrefs.theme;
    try { localStorage.setItem(themePreferenceKey, themePreference); } catch {}
    applyTheme();
    changed = true;
  }
  const normalized = normalizeDisplayPreferences({
    desktop: serverPrefs.desktop || displayPreferences.desktop,
    mobile: serverPrefs.mobile || displayPreferences.mobile,
  });
  if (JSON.stringify(normalized) !== JSON.stringify(displayPreferences)) {
    displayPreferences = normalized;
    try { localStorage.setItem(displayPreferenceKey, JSON.stringify(displayPreferences)); displaySaved = true; }
    catch { displaySaved = false; }
    applyDisplayPreferences();
    changed = true;
  }
  if (changed) refreshOpenSettingsBody();
}
const systemDarkMedia = matchMedia('(prefers-color-scheme: dark)');
let themePreference = (() => {
  try { const value = localStorage.getItem(themePreferenceKey); return ['system', 'light', 'dark'].includes(value) ? value : 'system'; }
  catch { return 'system'; }
})();
const isDarkTheme = () => themePreference === 'dark' || (themePreference === 'system' && systemDarkMedia.matches);
function applyTheme() {
  const dark = isDarkTheme();
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0c10' : '#f8f6f1');
  window.SummonDesktop?.setTheme?.(dark);
  for (const button of $$('[data-action="set-theme"]')) {
    const active = button.dataset.theme === themePreference;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}
function setThemePreference(mode) {
  if (!['system', 'light', 'dark'].includes(mode)) return;
  themePreference = mode;
  try { localStorage.setItem(themePreferenceKey, mode); } catch {}
  applyTheme();
  scheduleUiPreferencesSync();
}
systemDarkMedia.addEventListener('change', () => { if (themePreference === 'system') applyTheme(); });
applyTheme();
let displayDiagnosticSnapshot = null;
function readViewportUnits() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;top:0;width:0;height:100vh;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const units = { vh: style.height, safeTop: style.paddingTop, safeBottom: style.paddingBottom };
  probe.style.height = '100dvh'; units.dvh = getComputedStyle(probe).height; probe.remove();
  return units;
}
function captureDisplayDiagnostics() {
  const root = document.documentElement, viewport = window.visualViewport;
  const measure = selector => {
    const element = $(selector); if (!element || !element.getClientRects().length) return null;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return { top: rect.top, bottom: rect.bottom, height: rect.height, position: style.position, paddingBottom: style.paddingBottom };
  };
  const units = readViewportUnits(), rootStyle = getComputedStyle(root);
  return { build: UI_BUILD, userAgent: navigator.userAgent,
    heightStrategy: root.classList.contains('keyboard-open') ? 'visual-viewport' : 'dynamic-viewport',
    layoutHeight: rootStyle.getPropertyValue('--ui-vh').trim(),
    screen: { width: screen.width, height: screen.height },
    window: { width: innerWidth, height: innerHeight, scrollY }, rootHeight: root.clientHeight,
    viewport: viewport ? { height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale } : null,
    zoom: getComputedStyle(root).zoom, keyboard: root.classList.contains('keyboard-open'), units,
    shell: measure('.app-shell'), composer: measure('.composer'), composerWrap: measure('.composer-wrap') };
}
const displayPreferenceKey = 'summon:display-preferences:v4';
const displayDefaults = { desktop: { zoom: 100, font: 100 }, mobile: { zoom: 100, font: 100 } };
const displayBaseZoom = { desktop: 1, mobile: 1 };
function normalizeDisplayPreferences(value) {
  const limit = (number, fallback, min, max) => typeof number === 'number' && Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
  return Object.fromEntries(Object.entries(displayDefaults).map(([mode, fallback]) => [mode, {
    zoom: limit(value?.[mode]?.zoom, fallback.zoom, 50, 160),
    font: limit(value?.[mode]?.font, fallback.font, 90, 160),
  }]));
}
function readDisplayPreferences() {
  try {
    const saved = localStorage.getItem(displayPreferenceKey);
    if (saved) return normalizeDisplayPreferences(JSON.parse(saved));
    const previous = JSON.parse(localStorage.getItem('summon:display-preferences:v3'));
    // Rebase saved preferences once: the former 115% is now the desktop default.
    // Keep custom sizes, font choices and mobile settings; the former default adopts the new size.
    if (previous?.desktop && typeof previous.desktop.zoom === 'number') previous.desktop.zoom = previous.desktop.zoom === 100 ? 100 : Math.round(previous.desktop.zoom / 1.15);
    const migrated = normalizeDisplayPreferences(previous);
    localStorage.setItem(displayPreferenceKey, JSON.stringify(migrated));
    localStorage.removeItem('summon:display-preferences:v1');
    localStorage.removeItem('summon:display-preferences:v2');
    localStorage.removeItem('summon:display-preferences:v3');
    return migrated;
  }
  catch { return normalizeDisplayPreferences(null); }
}
const displayMedia = matchMedia('(max-width:640px) and (pointer:coarse)');
let displayPreferences = readDisplayPreferences();
let displaySaved = true;
const displayMode = () => window.SummonDesktop || !displayMedia.matches ? 'desktop' : 'mobile';
function applyDisplayPreferences() {
  const mode = displayMode(), root = document.documentElement, settings = displayPreferences[mode];
  const zoom = displayBaseZoom[mode] * settings.zoom / 100;
  const messages = $('.messages'), reading = captureChatScroll(messages);
  root.style.setProperty('--ui-zoom', zoom);
  root.style.setProperty('--ui-font-scale', settings.font / 100);
  root.style.setProperty('--ui-vh', zoom === 1 ? '100dvh' : `${100 / zoom}dvh`);
  root.style.setProperty('--ui-vw', zoom === 1 ? '100vw' : `${100 / zoom}vw`);
  const input = $('#message-input');
  if (input) input._cachedMaxHeight = 0;
  syncMobileViewport();
  resizeComposer(input);
  restoreChatScroll(messages, reading);
  syncDisplaySettingsControls();
}
function changeDisplayPreference(key, value) {
  const mode = displayMode();
  displayPreferences = normalizeDisplayPreferences({ ...displayPreferences, [mode]: { ...displayPreferences[mode], [key]: value } });
  try { localStorage.setItem(displayPreferenceKey, JSON.stringify(displayPreferences)); displaySaved = true; }
  catch { displaySaved = false; }
  applyDisplayPreferences();
  scheduleUiPreferencesSync();
}
function syncDisplaySettingsControls() {
  if (!$('.display-settings')) return;
  const settings = displayPreferences[displayMode()];
  for (const key of ['zoom', 'font']) {
    const input = $(`#display-${key}`), output = $(`#display-${key}-value`);
    if (input) input.value = settings[key];
    if (output) output.textContent = `${settings[key]}%`;
  }
  const deviceEl = $('#display-device');
  if (deviceEl) deviceEl.textContent = displayMode() === 'desktop' ? '电脑显示' : '手机显示';
  const statusEl = $('#display-save-status');
  if (statusEl) statusEl.textContent = displaySaved ? '即时生效并自动保存到本机（电脑和手机分别保存）' : '当前页面已生效；浏览器暂不允许保存，刷新后会恢复默认';
  for (const button of $$('[data-action="display-preset"]')) {
    const active = Number(button.dataset.zoom) === settings.zoom;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}
const SETTINGS_TABS = [
  { id: 'general', title: '通用', icon: 'settings' },
  { id: 'models', title: '模型与引擎', icon: 'spark' },
  { id: 'wakeups', title: '订阅', icon: 'clock' },
  { id: 'connection', title: '连接', icon: 'link' },
  { id: 'updates', title: '更新', icon: 'install' },
];
function renderSettingsNodeSelector() {
  const hub = window.SummonHub;
  const online = hub?.onlineNodes?.() || [];
  if (online.length <= 1) return '';
  return `<div class="hub-node-selector-bar"><span>当前配置的电脑：</span><select data-hub-select="active-node" aria-label="切换配置的电脑">${online.map(n => `<option value="${esc(n.id)}" ${n.id === hub.state.activeNodeId ? 'selected' : ''}>${esc(n.name)}${n.isLocal ? '（本机）' : ''}</option>`).join('')}</select></div>`;
}
function renderSettingsPanelBody(tab) {
  const connected = ui.streamConnected && ui.protocolReady;
  if (tab === 'general') {
    const hostLabel = location.host || location.origin;
    const identity = ownerIdentity();
    return `<div class="settings-section">
      <h3 class="settings-group-label">账户</h3>
      <div class="settings-card">
        <div class="settings-row settings-account-row">
          <div class="settings-account-main">
            <button type="button" class="settings-avatar-trigger" data-action="edit-user-profile" title="编辑资料与头像" aria-label="编辑资料与头像">${avatar('user', 46)}<span class="settings-avatar-edit-badge" aria-hidden="true">${icon('edit', 11)}</span></button>
            <div class="settings-row-copy">
              <strong>${esc(identity.name)}</strong>
              <small><i class="settings-status-dot ${connected ? 'is-ok' : 'is-warn'}" aria-hidden="true"></i>${identity.signedIn ? `@${esc(identity.username || '')} · 云端账号（资料与头像自动多端同步）` : '未登录云端账号 · 仅本机使用'} · ${esc(hostLabel)}</small>
            </div>
          </div>
          <div class="settings-row-actions">
            <button type="button" class="secondary-button small-button" data-action="edit-user-profile" ${!ui.protocolReady ? 'disabled' : ''}>编辑资料</button>
            ${!connected ? '<button type="button" class="secondary-button small-button" data-action="refresh">重新连接</button>' : ''}
            ${identity.signedIn
              ? '<button type="button" class="secondary-button small-button" data-hub-action="logout">退出账号</button>'
              : '<button type="button" class="primary-button small-button" data-action="open-account-login">登录云端账号</button>'}
          </div>
        </div>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">我的画像</h3>
        <span class="settings-group-badge">全平台 Bot 共享</span>
      </div>
      <div class="settings-card">
        <div class="settings-row settings-row-stack">
          <div class="settings-row-copy">
            <strong>让 Bot 更懂你的边界与偏好</strong>
            <small>记录你擅长什么、不想折腾什么、喜欢什么沟通方式。Bot 也会在日常聊天中逐步完善，你随时可以直接编辑或清空。</small>
          </div>
          <form class="settings-host-profile-form" id="host-profile-form">
            <textarea name="content" rows="6" maxlength="8000" placeholder="例如：&#10;## 擅长与习惯自己拍板的领域&#10;- 产品逻辑、交互体验、AI 协作架构&#10;&#10;## 不熟或不想折腾的领域&#10;- SSH 隧道、Tailscale、复杂 Linux 运维配置（用大白话讲清后果，低风险处直接替我拿主意）&#10;&#10;## 沟通偏好与雷区&#10;- 讨厌没讲清方案就弹二元授权卡；看重精简治本，有不同意见直接劝退" ${!state.hostProfile?.loaded || ui.hostProfileSaving ? 'disabled' : ''}>${esc(state.hostProfile?.content || '')}</textarea>
            <div class="settings-host-profile-foot">
              <span class="settings-host-profile-meta">${state.hostProfile?.loaded ? (state.hostProfile.updated_at ? `最近更新：${esc(formatTime(state.hostProfile.updated_at))}` : '尚未填写') : '正在读取…'}</span>
              <button type="submit" class="primary-button small-button" ${!ui.protocolReady || !state.hostProfile?.loaded || ui.hostProfileSaving ? 'disabled' : ''}>${ui.hostProfileSaving ? '保存中…' : '保存画像'}</button>
            </div>
          </form>
        </div>
      </div>
    </div>
    <div class="settings-section display-settings">
      <div class="settings-group-head">
        <h3 class="settings-group-label">外观与显示</h3>
        <span id="display-device" class="settings-group-badge"></span>
      </div>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>主题</strong>
            <small>浅色采用暖棉纸片风，暗色切换磨砂类玻璃</small>
          </div>
          <div class="display-theme-bar" role="group" aria-label="外观材质">
            <button type="button" data-action="set-theme" data-theme="system">跟随系统</button>
            <button type="button" data-action="set-theme" data-theme="light">浅色</button>
            <button type="button" data-action="set-theme" data-theme="dark">暗色</button>
          </div>
        </div>
        <div class="settings-row settings-row-stack">
          <div class="settings-row-head">
            <div class="settings-row-copy">
              <label for="display-zoom"><strong>页面缩放</strong></label>
              <small>一起调整头像、控件、间距与文字的大小</small>
            </div>
            <div class="settings-zoom-meta">
              <output id="display-zoom-value" for="display-zoom"></output>
              <div class="display-presets">
                <button type="button" data-action="display-preset" data-zoom="85">85%</button>
                <button type="button" data-action="display-preset" data-zoom="100">100%</button>
                <button type="button" data-action="display-preset" data-zoom="115">115%</button>
              </div>
            </div>
          </div>
          <input id="display-zoom" class="settings-range" type="range" min="50" max="160" step="1" aria-label="页面缩放">
        </div>
        <div class="settings-row settings-row-stack">
          <div class="settings-row-head">
            <div class="settings-row-copy">
              <label for="display-font"><strong>文字大小</strong></label>
              <small>统一调整聊天与界面的文字尺寸</small>
            </div>
            <output id="display-font-value" for="display-font"></output>
          </div>
          <input id="display-font" class="settings-range" type="range" min="90" max="160" step="5" aria-label="文字大小">
        </div>
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>显示偏好</strong>
            <small id="display-save-status"></small>
          </div>
          <button type="button" class="secondary-button small-button" data-action="display-reset">恢复默认</button>
        </div>
      </div>
    </div>
    <div class="settings-section">
      <h3 class="settings-group-label">初始化与新手引导</h3>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>首启开场动效与 AI 接入引导</strong>
            <small>随时预览首次安装后的全屏开场动效、模型连通性检测与 Summon 群专注初始化流程</small>
          </div>
          <button type="button" class="secondary-button small-button" data-action="preview-onboarding">预览引导</button>
        </div>
      </div>
    </div>`;
  }
  if (tab === 'models') {
    return renderSettingsNodeSelector() + globalThis.SummonModels.render({ esc, icon, embedded: true });
  }
  if (tab === 'wakeups') {
    const custom = (state.wakeups || []).filter(item => item.rule.kind !== 'room_base');
    const ps = state.proactiveSettings || {
      implicit_proactive_enabled: true,
      quiet_hours: { enabled: true, start: '23:00', end: '08:00' },
    };
    const quiet = ps.quiet_hours || { enabled: true, start: '23:00', end: '08:00' };
    return renderSettingsNodeSelector() + `<div class="settings-section">
      <h3 class="settings-group-label">勿扰与主动意识</h3>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>允许后台隐式主动提醒</strong>
            <small>关闭后停止后台自动观察与主动建议，不影响下方显式创建的定时提醒</small>
          </div>
          <label class="field-toggle-label">
            <input type="checkbox" data-field-setting="implicit_proactive_enabled" ${ps.implicit_proactive_enabled !== false ? 'checked' : ''}>
          </label>
        </div>
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>全局勿扰时段</strong>
            <small>勿扰期间不主动弹出提醒或自动汇总低优通知</small>
          </div>
          <div class="field-quiet-inline">
            <label class="field-toggle-label">
              <input type="checkbox" data-field-setting="quiet_enabled" ${quiet.enabled !== false ? 'checked' : ''}>
            </label>
            <input type="time" data-field-setting="quiet_start" value="${esc(quiet.start || '23:00')}" aria-label="勿扰开始时间" ${quiet.enabled === false ? 'disabled' : ''}>
            <span>–</span>
            <input type="time" data-field-setting="quiet_end" value="${esc(quiet.end || '08:00')}" aria-label="勿扰结束时间" ${quiet.enabled === false ? 'disabled' : ''}>
          </div>
        </div>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">定时提醒与自定义订阅</h3>
        <button type="button" class="primary-button small-button" data-action="add-wakeup">${icon('plus', 14)}新增订阅</button>
      </div>
      <div class="settings-card">
        ${custom.length ? custom.map(item => `<div class="settings-row settings-wakeup-item">${renderWakeupRow(item)}</div>`).join('')
          : '<div class="settings-row"><div class="settings-row-copy"><strong>暂无定时或自定义订阅</strong><small>平时在 Summon 主群随口说“几天后提醒我…”即可自动创建</small></div></div>'}
        ${ui.listPages?.wakeups?.next_cursor ? '<div class="settings-row"><button type="button" class="text-button" data-action="more-list" data-kind="wakeups" data-endpoint="/api/wakeups">加载更多</button></div>' : ''}
      </div>
      <p class="settings-footnote">各群聊的基础消息关注规则及主动提醒档位请在对应群聊详情中调整。</p>
    </div>
    <div class="settings-section">
      <h3 class="settings-group-label">运行诊断</h3>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>后台注意场与唤醒统计</strong>
            <small>查看内部轻瞄次数、熔断保护与 Bot 正在留心的后台线索（面向排障）</small>
          </div>
          <button type="button" class="secondary-button small-button" data-action="open-field-panel">查看诊断</button>
        </div>
      </div>
    </div>`;
  }
  if (tab === 'connection') {
    if (window.SummonHub?.state?.user?.role === 'admin' && !window.SummonHub.state.invitesLoaded) {
      void window.SummonHub.loadInvites();
    }
    const isDesktop = Boolean(window.SummonDesktop?.openConnectionSettings);
    const localInstance = document.documentElement.dataset.localInstance === 'true' || location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    const workspaces = state.workspaces || [];
    const hubSection = window.SummonHub?.renderHubSettingsSection?.() || '';
    return `${renderSettingsNodeSelector()}${hubSection}<div class="settings-section">
      <h3 class="settings-group-label">实例</h3>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>${isDesktop ? (localInstance ? '本机正式实例' : '远程实例') : '当前服务入口'}</strong>
            <small><i class="settings-status-dot ${connected ? 'is-ok' : 'is-warn'}" aria-hidden="true"></i>${esc(location.origin)} · ${connected ? '实时连接正常' : '连接中断'}</small>
          </div>
          <div class="settings-row-actions">
            <button type="button" class="secondary-button small-button" data-action="refresh">重新连接</button>
          </div>
        </div>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">凭据保险箱</h3>
      </div>
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-row-copy">
            <strong>凭据保险箱与隐私输入</strong>
            <small>集中保存账号、密码、链接、Token 与环境变量（本机可看，AI 仅见替代符）</small>
          </div>
          <div class="settings-row-actions">
            <button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="vault">${icon('shield', 14)} 打开</button>
          </div>
        </div>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">执行目录（Workspace）</h3>
        <button type="button" class="secondary-button small-button" data-action="edit-workspace">${icon('plus', 14)}登记目录</button>
      </div>
      <div class="settings-card">
        ${workspaces.length ? workspaces.map(item => `<div class="settings-row">
          <div class="settings-row-copy">
            <strong>${esc(item.name)} <span class="settings-pill">${item.write ? '可写' : '只读'}</span></strong>
            <small>${esc(item.path)}</small>
          </div>
          ${item.revision != null ? `<button type="button" class="secondary-button small-button" data-action="edit-workspace" data-id="${esc(item.id)}">编辑</button>` : ''}
        </div>`).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>未登记执行目录</strong><small>登记本机项目目录后，群聊和执行引擎才能读写对应代码库</small></div></div>'}
      </div>
    </div>`;
  }
  return `<div class="settings-section">
    <h3 class="settings-group-label">客户端下载与更新</h3>
    <div class="settings-card settings-card-clients">
      <div class="client-release-content" id="client-release-content"></div>
    </div>
  </div>
  <div class="settings-section">
    <h3 class="settings-group-label">网页界面与诊断</h3>
    <div class="settings-card">
      <div class="settings-row">
        <div class="settings-row-copy">
          <strong>网页界面</strong>
          <small>版本 ${esc(UI_BUILD)} · 服务端更新后重新加载生效</small>
        </div>
        <button type="button" class="secondary-button small-button" data-action="update-app">重新加载</button>
      </div>
      <div class="settings-row">
        <div class="settings-row-copy">
          <strong>显示诊断信息</strong>
          <small>复制视口、缩放与布局参数用于排查界面问题</small>
        </div>
        <button type="button" class="secondary-button small-button" data-action="copy-display-diagnostics">复制诊断</button>
      </div>
    </div>
  </div>`;
}
function renderSettingsModalShell(tab = ui.settingsTab || 'general') {
  const current = SETTINGS_TABS.find(item => item.id === tab) || SETTINGS_TABS[0];
  ui.settingsTab = current.id;
  return `<div class="settings-shell">
    <nav class="settings-nav" aria-label="设置分类">
      ${SETTINGS_TABS.map(item => `<button type="button" class="settings-nav-item ${item.id === current.id ? 'active' : ''}" data-action="settings-tab" data-tab="${item.id}" aria-current="${item.id === current.id ? 'page' : 'false'}">${icon(item.icon, 17)}<span>${item.title}</span></button>`).join('')}
    </nav>
    <div class="settings-main">
      <header class="settings-main-header">
        <h2>${current.title}</h2>
        <button type="button" class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 19)}</button>
      </header>
      <div class="settings-main-body">${renderSettingsPanelBody(current.id)}</div>
    </div>
  </div>`;
}
function renderModelsView(forceSettings = false) {
  render();
  if (forceSettings) refreshOpenSettingsBody(true);
}
function refreshOpenSettingsBody(force = false) {
  const modal = $('#modal');
  if (!modal?.open || !modal.classList.contains('settings-modal')) return;
  if (ui.settingsTab === 'updates') return; // SummonClients manages #client-release-content itself
  const body = $('.settings-main-body', modal);
  if (!body) return;
  // Avoid clobbering active text input inside model/settings forms on background refreshes
  const active = document.activeElement;
  if (!force && active && body.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && active.type !== 'range') return;
  const oldTop = body.scrollTop;
  body.innerHTML = renderSettingsPanelBody(ui.settingsTab);
  body.scrollTop = oldTop;
  if (ui.settingsTab === 'general') { syncDisplaySettingsControls(); applyTheme(); }
}
async function loadSettingsTabData(tab) {
  if (!ui.protocolReady) return;
  if (tab === 'general') {
    try {
      const [hostRes, userRes, prefRes] = await Promise.allSettled([api('/api/host-profile'), api('/api/user-profile'), api('/api/ui-preferences')]);
      if (hostRes.status === 'fulfilled') {
        const data = hostRes.value;
        state.hostProfile = { content: String(data?.content || ''), updated_at: data?.updated_at || null, mtime_ms: Number(data?.mtime_ms) || 0, loaded: true };
      }
      if (userRes.status === 'fulfilled' && userRes.value) {
        state.userProfile = userRes.value;
        ui.lastSidebarHtml = null;
      }
      if (prefRes.status === 'fulfilled' && prefRes.value) {
        applyServerUiPreferences(prefRes.value);
      }
      refreshOpenSettingsBody();
    } catch {}
  } else if (tab === 'models') {
    await globalThis.SummonModels.load(api, renderModelsView, toast, refresh);
    refreshOpenSettingsBody(true);
  } else if (tab === 'wakeups') {
    try {
      const page = await api('/api/wakeups');
      setListPage('wakeups', page);
      refreshOpenSettingsBody();
    } catch {}
  } else if (tab === 'connection') {
    try {
      const workspaces = await readList('/api/workspaces');
      if (Array.isArray(workspaces)) state.workspaces = workspaces;
      refreshOpenSettingsBody();
    } catch {}
  }
}
function openSettingsModal(tab = 'general', releasesUrl = ui.releasesUrl) {
  const modal = $('#modal');
  const alreadySettings = modal.open && modal.classList.contains('settings-modal');
  if (!alreadySettings) {
    displayDiagnosticSnapshot = captureDisplayDiagnostics();
    captureMotion($('#modal-content'));
  }
  ui.returnToSettingsTab = null;
  ui.menu = null;
  renderTopbar();
  modal.classList.remove('create-bot-modal', 'field-modal');
  modal.classList.add('settings-modal');
  $('#modal-content').innerHTML = renderSettingsModalShell(tab);
  if (ui.settingsTab === 'general') { syncDisplaySettingsControls(); applyTheme(); }
  if (ui.settingsTab === 'updates') window.SummonClients?.mount?.(releasesUrl || ui.releasesUrl);
  if (!modal.open) showModal(modal);
  if (['general', 'models', 'wakeups', 'connection'].includes(ui.settingsTab)) {
    void loadSettingsTabData(ui.settingsTab);
  }
}
window.SummonOpenSettings = openSettingsModal;
function openDisplaySettings() { return openSettingsModal('general'); }

const ROOM_INITIATIVE_LABELS = {
  important_only: '重要变化',
  ambient: '自然间隙',
  off: '关闭探索',
};
const ROOM_PRESENTATION_LABELS = {
  work: '工作模式',
  companion: '随身陪伴',
};
function roomInitiativePolicy(room) {
  const p = room?.initiative_policy;
  if (['important_only', 'ambient', 'off'].includes(p)) return p;
  return isSummonHubRoom(room) ? 'ambient' : 'important_only';
}
function roomPresentation(room) {
  const p = room?.room_presentation;
  if (['work', 'companion'].includes(p)) return p;
  return isSummonHubRoom(room) ? 'companion' : 'work';
}
const FIELD_DOMAIN_META = {
  'external.watch': { label: '外部追踪', cls: 'is-external' },
  capability: { label: '能力与引擎', cls: 'is-capability' },
  'team.reflect': { label: '团队复盘', cls: 'is-reflect' },
  'personal.rhythm': { label: '个人节奏', cls: 'is-personal' },
  'host.onboarding': { label: '初始配置', cls: 'is-onboarding' },
  'room.work': { label: '群内协作', cls: '' },
};
function formatRemainingExpiry(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '即将到期';
  const hrs = Math.round(ms / 3_600_000);
  if (hrs >= 24) return `约 ${Math.round(hrs / 24)} 天后消散`;
  if (hrs >= 1) return `约 ${hrs} 小时后消散`;
  return `约 ${Math.max(1, Math.round(ms / 60_000))} 分钟后消散`;
}
function renderFieldPanelBody() {
  const ov = state.fieldOverview;
  if (!ov && ui.fieldModalLoading) {
    return '<div class="field-empty">正在读取后台运行诊断…</div>';
  }
  const tensions = Array.isArray(ov?.tensions) ? ov.tensions : [];
  const ideas = Array.isArray(ov?.ideas) ? ov.ideas : [];
  const mandates = Array.isArray(ov?.mandates) ? ov.mandates : (Array.isArray(state.mandates) ? state.mandates : []);
  const pulse = Array.isArray(ov?.recent_pulse) ? ov.recent_pulse : [];
  const stats = ov?.wake_stats || { glances_last_hour: 0, private_mains_last_hour: 0, tripped: false };
  const cogSummary = ov?.cognition_summary || {};
  const proactive = ov?.proactive_settings || state.proactiveSettings || {};
  const l4Shadow = Boolean(proactive.l4_shadow_enabled);
  const tensionTypeLabel = type => ({ cognitive: '认知', action: '动作', interaction: '交互' }[type] || '');
  const mandateStatusLabel = status => ({ draft: '待确认', active: '生效中', paused: '已暂停', revoked: '已撤销', expired: '已过期' }[status] || status || '未知');

  const controlsHtml = `<section class="field-stats-card" aria-label="后台运行统计">
    <div class="field-stats-row">
      <span class="field-stat-chip">近 1 小时轻瞄：<strong>${Number(stats.glances_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip">后台私有处理：<strong>${Number(stats.private_mains_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip ${stats.tripped ? 'is-tripped' : ''}">熔断保护：<strong>${stats.tripped ? '冷却中' : '正常'}</strong></span>
      <span class="field-stat-chip">经验案例：<strong>${Number(cogSummary.work_cases) || 0}</strong></span>
      <span class="field-stat-chip">待澄清：<strong>${Number(cogSummary.open_questions) || 0}</strong></span>
      <span class="field-stat-chip">影子决策：<strong>${Number(cogSummary.shadow_decisions) || 0}</strong></span>
    </div>
    <div class="field-stats-row" style="margin-top:8px;justify-content:space-between;align-items:center">
      <span class="subtle" style="font-size:12px">L4 影子评估模式：${l4Shadow ? '已开启（仅记录预判，不触发自主反思）' : '已关闭（正常按效用触发）'}</span>
      <button type="button" class="secondary-button small-button" data-action="toggle-l4-shadow" data-enabled="${l4Shadow ? '0' : '1'}">${l4Shadow ? '切回正式触发' : '开启影子评估'}</button>
    </div>
  </section>`;

  const tensionsHtml = `<section class="field-section">
    <div class="field-section-head">
      <h3>后台注意场 · Tensions（${tensions.length}）</h3>
      <span class="subtle" style="font-size:12px">Bot 内部协作线索，到期自动消散</span>
    </div>
    <div class="field-list">
      ${tensions.length ? tensions.map(item => {
        const meta = FIELD_DOMAIN_META[item.domain] || { label: item.domain || '事项', cls: '' };
        const typeTag = tensionTypeLabel(item.tension_type);
        const room = item.room_id ? roomById(item.room_id) : null;
        const ownerName = item.delivery_owner ? nameOf(item.delivery_owner) : (item.owner_hint ? `待认领 · 建议 ${nameOf(item.owner_hint)}` : '待对口伙伴认领');
        const stepCount = Array.isArray(item.contributions) ? item.contributions.length : 0;
        const expiryText = formatRemainingExpiry(item.expires_at);
        const checkNote = item.needs_external_check && item.check_state?.next_check_at
          ? `下次外部核查 ${formatTime(item.check_state.next_check_at, true)}`
          : '';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-badges">
              <span class="field-domain-pill ${meta.cls}">${esc(meta.label)}</span>
              ${typeTag ? `<span class="field-subject-tag">${esc(typeTag)}</span>` : ''}
              ${item.subject ? `<span class="field-subject-tag">${esc(item.subject)}</span>` : ''}
            </div>
            <button type="button" class="secondary-button small-button" data-action="dismiss-field-tension" data-id="${esc(item.id)}" data-revision="${esc(item.revision ?? 1)}">不再盯</button>
          </div>
          <div class="field-card-summary">${esc(item.summary || '')}</div>
          <div class="field-card-meta">
            <span>主责：${esc(ownerName)}</span>
            ${stepCount ? `<span>已协同 ${stepCount} 步</span>` : ''}
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">群：${esc(room.name)}</button>` : ''}
            ${checkNote ? `<span>${esc(checkNote)}</span>` : ''}
            ${expiryText ? `<span>${esc(expiryText)}</span>` : ''}
          </div>
        </article>`;
      }).join('') : '<div class="field-empty">当前没有活跃的后台注意场线索。</div>'}
    </div>
  </section>`;

  const mandatesHtml = `<section class="field-section">
    <div class="field-section-head">
      <h3>常驻自主授权 · Mandates（${mandates.length}）</h3>
      <span class="subtle" style="font-size:12px">带边界、预算与隔离约束的自主执行授权</span>
    </div>
    <div class="field-list">
      ${mandates.length ? mandates.map(item => {
        const room = item.room_id ? roomById(item.room_id) : null;
        const ledger = item.usage_ledger || {};
        const statusText = mandateStatusLabel(item.status);
        const canConfirm = item.status === 'draft';
        const canPause = item.status === 'active';
        const canResume = item.status === 'paused';
        const canRevoke = item.status === 'draft' || item.status === 'active' || item.status === 'paused';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-title">${esc(item.title || item.id)}</div>
            <span class="field-domain-pill">${esc(statusText)} · v${esc(item.version ?? 1)}</span>
          </div>
          ${item.goal_summary || item.scope_summary ? `<div class="field-card-summary">${esc(item.goal_summary || item.scope_summary)}</div>` : ''}
          <div class="field-card-meta">
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">群：${esc(room.name)}</button>` : '<span>跨群委托</span>'}
            <span>已执行 ${Number(ledger.total_runs) || 0} 次 · ${Number(ledger.total_minutes) || 0} 分钟</span>
            ${item.expires_at ? `<span>到期 ${esc(formatTime(item.expires_at, true))}</span>` : ''}
          </div>
          <div class="field-card-actions">
            ${canConfirm ? `<button type="button" class="primary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="confirm">确认授权</button>` : ''}
            ${canPause ? `<button type="button" class="secondary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="pause">暂停</button>` : ''}
            ${canResume ? `<button type="button" class="primary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="resume">恢复</button>` : ''}
            ${canRevoke ? `<button type="button" class="text-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="revoke">撤销</button>` : ''}
          </div>
        </article>`;
      }).join('') : '<div class="field-empty">暂无常驻自主授权，所有自主执行均需明确授权并受边界约束。</div>'}
    </div>
  </section>`;

  const ideasHtml = ideas.length ? `<section class="field-section">
    <div class="field-section-head">
      <h3>未决建议记录（${ideas.length}）</h3>
      <span class="subtle" style="font-size:12px">新建议会直接以卡片形式进入 Summon 主群</span>
    </div>
    <div class="field-list">
      ${ideas.map(item => {
        const room = item.room_id ? roomById(item.room_id) : null;
        const srcBot = item.source_bot_id ? nameOf(item.source_bot_id) : '平台';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-title">${esc(item.title || '协作建议')}</div>
            <span class="field-domain-pill is-reflect">${esc(srcBot)}</span>
          </div>
          <div class="field-card-summary">${esc(item.summary || '')}</div>
          <div class="field-card-meta">
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">关联群：${esc(room.name)}</button>` : '<span>跨群建议</span>'}
            ${item.updated_at ? `<span>${esc(formatTime(item.updated_at, true))}</span>` : ''}
          </div>
          <div class="field-card-actions">
            <button type="button" class="text-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="dismiss">忽略</button>
            <button type="button" class="secondary-button small-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="snooze">稍后 (24h)</button>
            <button type="button" class="primary-button small-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="adopt">采纳</button>
          </div>
        </article>`;
      }).join('')}
    </div>
  </section>` : '';

  const pulseHtml = pulse.length ? `<section class="field-section">
    <div class="field-section-head">
      <h3>脱敏跨群状态信号</h3>
      <span class="subtle" style="font-size:12px">24h 自动清除</span>
    </div>
    <div class="field-pulse-tags">${pulse.map(p => `<span class="field-pulse-chip" title="${esc(p.tag)}">${esc(p.summary || p.tag)}</span>`).join('')}</div>
  </section>` : '';

  return controlsHtml + tensionsHtml + mandatesHtml + ideasHtml + pulseHtml;
}
function renderFieldPanelShell() {
  return `<div class="field-modal-header">
    <div class="field-modal-title">
      <h2><span>后台运行诊断</span></h2>
      <small>内部注意场、自主轻瞄统计与未决建议记录（日常建议已并入 Summon 主群）</small>
    </div>
    <div class="field-modal-head-actions">
      <button type="button" class="icon-button" data-action="refresh-field-panel" title="刷新" aria-label="刷新">${icon('refresh', 17)}</button>
      <button type="button" class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 19)}</button>
    </div>
  </div>
  <div class="field-modal-body">${renderFieldPanelBody()}</div>`;
}
function refreshOpenFieldPanel() {
  const modal = $('#modal');
  if (!modal?.open || !modal.classList.contains('field-modal')) return;
  const body = $('.field-modal-body', modal);
  if (!body) return;
  const oldTop = body.scrollTop;
  body.innerHTML = renderFieldPanelBody();
  body.scrollTop = oldTop;
}
async function loadFieldOverview({ silent = false } = {}) {
  if (!ui.protocolReady) return;
  ui.fieldModalLoading = true;
  if (!silent) refreshOpenFieldPanel();
  try {
    const overview = await api('/api/field/overview');
    state.fieldOverview = overview;
    if (overview?.proactive_settings) state.proactiveSettings = overview.proactive_settings;
    state.fieldSummary = {
      active_tensions: Array.isArray(overview?.tensions) ? overview.tensions.length : 0,
      open_ideas: Array.isArray(overview?.ideas) ? overview.ideas.length : 0,
    };
  } catch (error) {
    if (!silent) toast(error.message || '读取运行诊断失败', true);
  } finally {
    ui.fieldModalLoading = false;
    refreshOpenFieldPanel();
  }
}
async function loadSummonDetail({ silent = false } = {}) {
  if (!ui.protocolReady) return;
  ui.summonDetailLoading = true;
  if (!silent) render();
  try {
    const detail = await api('/api/summon/detail');
    ui.summonDetail = detail;
    if (detail?.proactive_settings) state.proactiveSettings = detail.proactive_settings;
  } catch (error) {
    if (!silent) toast(error.message || '读取 Summon 详情失败', true);
  } finally {
    ui.summonDetailLoading = false;
    render();
  }
}
function openFieldPanel() {
  const modal = $('#modal');
  ui.menu = null;
  ui.returnToSettingsTab = modal?.open && modal.classList.contains('settings-modal') ? ui.settingsTab : null;
  renderTopbar();
  modal.classList.remove('create-bot-modal', 'settings-modal');
  modal.classList.add('field-modal');
  $('#modal-content').innerHTML = renderFieldPanelShell();
  if (!modal.open) showModal(modal);
  void loadFieldOverview();
}
async function saveProactiveSettingsPatch(patch) {
  try {
    const saved = await api('/api/proactive-settings', 'PUT', patch);
    state.proactiveSettings = saved;
    if (state.fieldOverview) state.fieldOverview.proactive_settings = saved;
    if (ui.summonDetail) ui.summonDetail.proactive_settings = saved;
    refreshOpenFieldPanel();
    refreshOpenSettingsBody();
    if (ui.detailOpen && isSummonHubRoom(ui.roomId)) render();
    toast('勿扰与主动设置已更新');
  } catch (error) {
    toast(error.message || '更新设置失败', true);
    refreshOpenFieldPanel();
    refreshOpenSettingsBody();
  }
}

// --- Client Presence Transition Reporter (Nerve B & Active-Room APNs Suppression) ---
const PRESENCE_DEVICE_KEY = 'summon:presence-device-id:v1';
const PRESENCE_HIDDEN_KEY = 'summon:presence-last-hidden:v1';
const PRESENCE_ROOM_OPENED_KEY = 'summon:presence-room-opened:v1';
const PRESENCE_AWAY_RETURN_MS = 15 * 60 * 1000;
const PRESENCE_IDLE_GAP_MS = 150 * 1000;
const PRESENCE_USER_IDLE_MS = 5 * 60 * 1000;
const PRESENCE_ROOM_REENTRY_MS = 12 * 3600 * 1000;
let presenceIdleTimer = null;
let presenceLastFocusReturnAt = 0;
let desktopWindowActive = true;
let presenceLastInteractionAt = Date.now();
let presenceReportedIdle = false;
function isPresenceWindowFocused() {
  return desktopWindowActive && !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
}
function isPresenceActivelyViewing() {
  return isPresenceWindowFocused() && (Date.now() - presenceLastInteractionAt < PRESENCE_USER_IDLE_MS);
}
function notePresenceInteraction() {
  const now = Date.now();
  if (now - presenceLastInteractionAt < 5000 && !presenceReportedIdle) return;
  presenceLastInteractionAt = now;
  if (presenceReportedIdle && isPresenceWindowFocused()) {
    presenceReportedIdle = false;
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  }
}
function presenceDeviceId() {
  try {
    let id = localStorage.getItem(PRESENCE_DEVICE_KEY);
    if (!id) {
      id = `web-${crypto?.randomUUID?.() || Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(PRESENCE_DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'web-ephemeral';
  }
}
function readRoomOpenedMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESENCE_ROOM_OPENED_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}
function saveRoomOpenedAt(roomId, ts = Date.now()) {
  if (!roomId) return;
  try {
    const map = readRoomOpenedMap();
    map[roomId] = ts;
    localStorage.setItem(PRESENCE_ROOM_OPENED_KEY, JSON.stringify(map));
  } catch {}
}
let composingActiveRoomId = null;
let composingLastSentAt = 0;
let composingStopTimer = null;
const COMPOSING_RENEW_MS = 5_000;
const VISIBILITY_QUEUE_KEY = 'summon:pending-visibility:v1';
let visibilityFlushTimer = null;
const sentVisibilityKeys = new Set();

function reportPresenceTransition(type, { roomId = null, composing = undefined } = {}) {
  if (!ui.protocolReady || navigator.onLine === false) return;
  const activeRoomId = type !== 'hidden' && isPresenceActivelyViewing() && ui.view === 'chat' && !ui.creatingRoom
    ? (roomId || ui.roomId || null)
    : null;
  const payload = {
    type,
    device_id: presenceDeviceId(),
    active_room_id: activeRoomId,
    ...(roomId ? { room_id: roomId } : (activeRoomId ? { room_id: activeRoomId } : {})),
    ...(composing !== undefined ? { composing: Boolean(composing) } : {}),
  };
  void api('/api/presence/transition', 'POST', payload).catch(() => {});
}
function reportComposingSignal(roomId, active) {
  if (!roomId || !ui.protocolReady || navigator.onLine === false) return;
  const now = Date.now();
  if (active) {
    if (composingStopTimer) { clearTimeout(composingStopTimer); composingStopTimer = null; }
    if (composingActiveRoomId !== roomId || now - composingLastSentAt >= COMPOSING_RENEW_MS) {
      composingActiveRoomId = roomId;
      composingLastSentAt = now;
      reportPresenceTransition('heartbeat', { roomId, composing: true });
    }
    composingStopTimer = setTimeout(() => {
      composingStopTimer = null;
      if (composingActiveRoomId === roomId) {
        composingActiveRoomId = null;
        reportPresenceTransition('heartbeat', { roomId, composing: false });
      }
    }, 8_000);
  } else if (composingActiveRoomId === roomId || !roomId) {
    if (composingStopTimer) { clearTimeout(composingStopTimer); composingStopTimer = null; }
    const targetRoom = composingActiveRoomId || roomId;
    composingActiveRoomId = null;
    if (targetRoom) reportPresenceTransition('heartbeat', { roomId: targetRoom, composing: false });
  }
}
function readPendingVisibilityMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(VISIBILITY_QUEUE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function savePendingVisibilityMap(map) {
  try { localStorage.setItem(VISIBILITY_QUEUE_KEY, JSON.stringify(map)); } catch {}
}
function collectVisibleDeliveryResults(roomId) {
  const results = [];
  const scroller = $('.messages');
  if (!scroller || !roomId || document.hidden || ui.messagesRoomId !== roomId) return results;
  const viewRect = scroller.getBoundingClientRect();
  if (viewRect.height <= 0) return results;
  const isNodeVisible = node => {
    const rect = node.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > viewRect.top + 8 && rect.top < viewRect.bottom - 8;
  };
  for (const node of $$('[data-result-id]', scroller)) {
    const foldParent = node.closest('details.bubble-fold');
    if (foldParent && !foldParent.open) continue; // Unexpanded fold items never count as displayed!
    if (!isNodeVisible(node)) continue;
    const result_id = node.dataset.resultId;
    const result_revision = Number(node.dataset.resultRevision || 1);
    if (result_id) results.push({ result_id, result_revision, room_id: roomId });
  }
  return results;
}
function scheduleVisibilitySnapshot(roomId = ui.roomId) {
  if (!roomId || ui.view !== 'chat' || document.hidden) return;
  if (visibilityFlushTimer) clearTimeout(visibilityFlushTimer);
  visibilityFlushTimer = setTimeout(() => {
    visibilityFlushTimer = null;
    void flushVisibilitySnapshot(roomId);
  }, 800);
}
async function flushVisibilitySnapshot(roomId = ui.roomId) {
  if (!roomId || !ui.protocolReady) return;
  const visibleResults = collectVisibleDeliveryResults(roomId);
  const lastSeq = ui.messages.at(-1)?.sequence ?? null;
  const pending = readPendingVisibilityMap();
  const bucket = pending[roomId] || { last_read_seq: 0, results: {} };
  if (Number.isSafeInteger(lastSeq) && lastSeq > (bucket.last_read_seq || 0)) bucket.last_read_seq = lastSeq;
  for (const item of visibleResults) {
    const k = `${item.result_id}:v${item.result_revision}`;
    if (!sentVisibilityKeys.has(`${roomId}:${k}`)) {
      bucket.results[k] = item;
    }
  }
  const unsentItems = Object.values(bucket.results || {});
  if (!unsentItems.length && !bucket.last_read_seq) return;
  if (navigator.onLine === false) {
    pending[roomId] = bucket;
    savePendingVisibilityMap(pending);
    return;
  }
  const chunk = unsentItems.slice(0, 64);
  try {
    await api('/api/delivery/visibility', 'POST', {
      device_id: presenceDeviceId(),
      room_id: roomId,
      ...(bucket.last_read_seq ? { last_read_seq: bucket.last_read_seq } : {}),
      visible_results: chunk,
    });
    const sentKeys = new Set();
    for (const item of chunk) {
      const k = `${item.result_id}:v${item.result_revision}`;
      sentKeys.add(k);
      sentVisibilityKeys.add(`${roomId}:${k}`);
    }
    const latestPending = readPendingVisibilityMap();
    const latestBucket = latestPending[roomId] || bucket;
    const remainingResults = {};
    for (const [k, v] of Object.entries(latestBucket.results || {})) {
      if (!sentKeys.has(k)) remainingResults[k] = v;
    }
    if (Object.keys(remainingResults).length) {
      latestPending[roomId] = { last_read_seq: 0, results: remainingResults };
      savePendingVisibilityMap(latestPending);
      scheduleVisibilitySnapshot(roomId);
    } else {
      delete latestPending[roomId];
      savePendingVisibilityMap(latestPending);
    }
  } catch {
    pending[roomId] = bucket;
    savePendingVisibilityMap(pending);
  }
}
function cancelIdleGapPresence() {
  if (presenceIdleTimer) { clearTimeout(presenceIdleTimer); presenceIdleTimer = null; }
}
function scheduleIdleGapPresence(roomId) {
  cancelIdleGapPresence();
  if (document.hidden || !ui.protocolReady) return;
  presenceIdleTimer = setTimeout(() => {
    presenceIdleTimer = null;
    if (document.hidden || !ui.protocolReady) return;
    reportPresenceTransition('idle_gap', { roomId: roomId || ui.roomId });
  }, PRESENCE_IDLE_GAP_MS);
}
function recordRoomOpenedPresence(roomId) {
  if (!roomId) return;
  if (composingActiveRoomId && composingActiveRoomId !== roomId) {
    reportComposingSignal(composingActiveRoomId, false);
  }
  const now = Date.now();
  const prev = Number(readRoomOpenedMap()[roomId] || 0);
  saveRoomOpenedAt(roomId, now);
  if (prev > 0 && now - prev >= PRESENCE_ROOM_REENTRY_MS) {
    reportPresenceTransition('room_entered', { roomId });
  } else {
    reportPresenceTransition('heartbeat', { roomId });
  }
  scheduleVisibilitySnapshot(roomId);
}
function handleWindowPresenceChange(visible) {
  const now = Date.now();
  if (!visible) {
    cancelIdleGapPresence();
    reportComposingSignal(composingActiveRoomId, false);
    try { localStorage.setItem(PRESENCE_HIDDEN_KEY, String(now)); } catch {}
    reportPresenceTransition('hidden', { composing: false });
    return;
  }
  let hiddenAt = 0;
  try { hiddenAt = Number(localStorage.getItem(PRESENCE_HIDDEN_KEY) || 0); } catch {}
  if (hiddenAt > 0 && now - hiddenAt >= PRESENCE_AWAY_RETURN_MS && now - presenceLastFocusReturnAt >= 30_000) {
    presenceLastFocusReturnAt = now;
    reportPresenceTransition('focus_return', { roomId: ui.roomId });
  } else {
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  }
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icons = {
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/>',
  people: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
  knowledge: '<path d="M12 7v15m0-15C8 3 4 3 2 4v15c3-1 6 0 10 3 4-3 7-4 10-3V4c-2-1-6-1-10 3Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 6a8 8 0 0 1 13.2 2.5L20 12M4 12l.7 3.5A8 8 0 0 0 17.9 18"/>',
  send: '<path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H4m6-6-6 6 6 6"/>',
  chevronBack: '<path d="m15 5-7 7 7 7"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  install: '<path d="M12 3v12m-5-5 5 5 5-5M5 15v5h14v-5"/>',
  edit: '<path d="m16 3 5 5-13 13H3v-5L16 3Zm-3 3 5 5"/>',
  pin: '<path d="m16 3 5 5-4 2-3 6-2-2-6 6m1-13 3-4 6 6-3 4-6-6Z"/>',
  layers: '<path d="m12 3 10 6-10 6L2 9l10-6Zm-9 12 9 5 9-5M3 12l9 5 9-5"/>',
  spark: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z"/>',
  link: '<path d="m10 13 4-4m-6 8-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 6a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2" transform="translate(2 0) scale(.9)"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  event: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m7 4 14 8-14 8V4Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.01"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M12 10v6M9 13h6"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  archiveRestore: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 17v-5m-2.5 2.5L12 12l2.5 2.5"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 16-5-5-6 6-2-2-5 5"/>',
  upload: '<path d="M12 19V7m-5 5 5-5 5 5M5 5h14"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/>',
};
const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.chat}</svg>`;
const labels = {
  queued:'待投递', pending:'待确认', sending:'传输中', submitted:'已提交', accepted:'已受理', received:'Bot 已接收',
  processed:'本轮已处理', running:'正在运行', waiting:'等待结果',
  needs_input:'待输入', completed:'执行已结束', failed:'失败',
  cancelled:'已取消', interrupted:'已中断', active:'启用', idle:'空闲', paused:'已暂停', stopping:'停止中',
  stopped:'已停止', unknown:'状态未知', reception_unknown:'接收情况未知', unsupported:'连接不支持', limited:'达到资源限额',
  revoked:'访问已撤销', access_revoked:'访问已撤销', retry:'等待重试', suspended:'运行已挂起', not_submitted:'未提交',
};
const tabs = [
  { id:'chat', title:'消息', icon:'chat' },
  { id:'overview', title:'工作总览', icon:'layers' },
  { id:'usage', title:'Token 用量', icon:'layers' },
];
const protocolVersion = 3;
const DRAFT_ROOM_ID = '__new_group__';
const BOT_MAINTENANCE_ROOM_ID = 'room-default-bot-maintenance';
const SUMMON_HUB_ROOM_ID = 'room-default-summon';
const isSummonHubRoom = room => (typeof room === 'string' ? room : room?.id) === SUMMON_HUB_ROOM_ID;
const NEW_GROUP_SUGGESTIONS = [
  {
    id: 'dev',
    title: '软件与网页开发',
    desc: '写代码、做网页或应用，按需配前端与测试专员',
    prompt: '我想建一个软件与网页开发群，用来推进架构、代码和界面实现，先帮我配好团队并确认要绑定的项目目录。',
  },
  {
    id: 'schedule',
    title: '个人日程与事务',
    desc: '排差旅、管待办，个人习惯说一遍永久记住',
    prompt: '我想建一个个人日程与日常事务群，帮我整理待办、规划行程并长期记住我的习惯偏好。',
  },
  {
    id: 'ops',
    title: '服务器运维排障',
    desc: '查日志、盯告警，高风险操作主动拦住',
    prompt: '我想建一个线上服务运维与排障群，负责查日志、处理故障并长期维护运维手册。',
  },
  {
    id: 'research',
    title: '专题研究与写作',
    desc: '查资料、磨方案，把讨论沉淀成活文档',
    prompt: '我想建一个专题研究与方案写作群，用来收集资料、推演方案并长期维护专业文档。',
  },
];
const state = { bots: [], archivedBots: [], engines: [], roles: [], rooms: [], archivedRooms: [], executions: [], files: [], wakeups: [], workspaces: [], hostProfile: { content: '', updated_at: null, loaded: false }, userProfile: null, proactiveSettings: null, openIdeas: [], fieldSummary: { active_tensions: 0, open_ideas: 0 }, fieldOverview: null };
const ui = {
  view:'chat', lastPanelView:'overview', settingsTab:'general', returnToSettingsTab:null, hostProfileSaving:false, userProfileSaving:false, fieldModalLoading:false, fieldOverviewTab:'all', roomId:null, creatingRoom:false, creatingRoomBusy:false, draftWorkspaceId:'',
  hubFilter:'all', summonDetail:null, summonDetailLoading:false, hubShowWebhooks:false,
  exitingHubItems:new Map(), hubIdeaBusy:new Set(), hubCrossReply:null, draftIdeaTweak:null,
  messages:[], roomActivities:[], roomTasks:[], roomWorkState:null, roomStopEpochByRoom:{}, workMenuOpen:false, expandedDoneStagesByTask:{}, selectedTaskIdByRoom:{}, draftTaskByRoom:{}, roomDrawerMode:'plan', optimisticRoomWork:{}, roomWorkEpoch:{}, roomSuspendedRuns:[], activityTickerIndex:0, mobileRoom:false, draftReplies:{}, drafts:{}, draftTargets:{}, draftAttachments:{},
  draftReferences:{}, localMessages:{}, loading:true, refreshing:false, streamConnected:false, connectionNotice:'',
  detailOpen:false, detailTab:'details', profileBotId:null, avatarEditing:false, avatarDraft:null, avatarTab:'bot',
  roomMemory:null, roomMemoryDraft:null, roomMemoryOpen:false, roomMemorySaving:false,
  avatarSelectionRevision:0, searchOpen:false, roomQuery:'', archiveDrawerOpen:false, menu:null, sendingRooms:new Set(), navigationSeq:0,
  messageCache:new Map(), roomReads:new Map(),
  dismissingRooms:new Set(), promptDrafts:new Map(), promptSubmitting:new Set(), execPromptDrafts:new Map(), execPromptBusy:new Set(), execPromptMasked:new Map(),
  collapsedPromptDocks:new Set(), expandedPromptDocks:new Set(),
  nodeGeneration:0, historyEpoch:null, historyGeneration:0, retiredHistoryEpochs:new Set(), desktopUpdate:null,
};
document.addEventListener('summon-desktop-update', event => {
  ui.desktopUpdate = event.detail || null;
  ui.lastSidebarHtml = null;
  renderTopbar();
});
const activeNodeId = () => window.SummonHub?.state?.activeNodeId ?? null;
const composerKey = (roomId, nodeId = activeNodeId()) => JSON.stringify([nodeId, roomId]);
const attachmentLimit = 8, attachmentMaxBytes = 100 * 1024 * 1024, attachmentStreamThreshold = 5 * 1024 * 1024;
const attachmentDrafts = (roomId = ui.roomId) => ui.draftAttachments[composerKey(roomId)] || [];
const attachmentBusy = (roomId = ui.roomId) => attachmentDrafts(roomId).some(item => item.status !== 'ready');
const sendBusy = (roomId = ui.roomId) => !ui.protocolReady || ui.sendingRooms.has(composerKey(roomId)) || attachmentBusy(roomId);
function attachmentSize(bytes) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i;
function isImageFileName(name) { return typeof name === 'string' && IMAGE_FILE_EXT_RE.test(name.trim()); }
function isImageAttachment(item) {
  if (!item || item.unavailable) return false;
  if (typeof item.previewUrl === 'string' && item.previewUrl) return true;
  if (typeof item.mimeType === 'string' && item.mimeType.startsWith('image/')) return true;
  return isImageFileName(item.name);
}
function withQueryParam(url, key, val) {
  if (!url) return '';
  if (new RegExp(`[?&]${key}=`).test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + `${key}=${val}`;
}
function attachmentUrl(item, preview = false) {
  let path = preview ? item?.previewUrl : item?.url;
  if (preview && !path && isImageAttachment(item) && typeof item?.url === 'string') {
    if (/^\/api\/attachments\/[a-z0-9-]+$/i.test(item.url)) path = `${item.url}/preview`;
    else if (/^\/api\/files\/[^/?#]+\/download(?:\?revision=\d+)?$/i.test(item.url)) path = withQueryParam(item.url, 'preview', '1');
  }
  if (typeof path === 'string' && /^\/api\/(?:attachments\/[a-z0-9-]+(?:\/preview)?|files\/[^/?#]+\/download(?:\?(?:revision=\d+&?|preview=1&?|thumb=1&?)+)?|workspaces\/[^/?#]+\/file\?[^\s]+)$/i.test(path)) {
    return window.SummonHub?.apiPath?.(path) || path;
  }
  return '';
}
function collectMessageMedia(message) {
  const images = [];
  const fileAttachments = [];
  const nonImageRefs = [];
  for (const item of (message?.attachments || [])) {
    if (isImageAttachment(item)) {
      const url = attachmentUrl(item, false);
      const fullSrc = attachmentUrl(item, true) || url;
      if (fullSrc) {
        const thumbSrc = withQueryParam(fullSrc, 'thumb', '1');
        images.push({ thumbSrc, fullSrc, downloadUrl: url || fullSrc, name: item.name || item.id });
        continue;
      }
    }
    fileAttachments.push(item);
  }
  for (const ref of (message?.references || [])) {
    if (ref?.kind === 'workspace_file' && ref.workspace_id && ref.path && isImageFileName(ref.path)) {
      const basePath = `/api/workspaces/${encodeURIComponent(ref.workspace_id)}/file?path=${encodeURIComponent(ref.path)}`;
      const apiBase = window.SummonHub?.apiPath?.(basePath) || basePath;
      const fullSrc = withQueryParam(apiBase, 'preview', '1');
      const thumbSrc = withQueryParam(fullSrc, 'thumb', '1');
      const name = String(ref.path).split('/').pop() || ref.path;
      images.push({ thumbSrc, fullSrc, downloadUrl: apiBase, name });
    } else {
      nonImageRefs.push(ref);
    }
  }
  return { images, fileAttachments, nonImageRefs };
}
function renderMessageImageGallery(images) {
  if (!images.length) return '';
  const galleryPayload = esc(JSON.stringify(images.map(img => ({ src: img.fullSrc, download: img.downloadUrl, name: img.name }))));
  if (images.length === 1) {
    const img = images[0];
    return `<div class="msg-media-single"><button type="button" class="msg-media-btn" data-action="preview-image" data-gallery="${galleryPayload}" data-index="0" data-src="${esc(img.fullSrc)}" data-download="${esc(img.downloadUrl)}" data-name="${esc(img.name)}" aria-label="查看图片 ${esc(img.name)}"><img src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async"></button></div>`;
  }
  const slides = images.map((img, i) => {
    const eager = i <= 1;
    const imgTag = eager
      ? `<img src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async">`
      : `<img data-lazy-src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async">`;
    return `<div class="msg-media-slide" data-slide-index="${i}"><button type="button" class="msg-media-btn" data-action="preview-image" data-gallery="${galleryPayload}" data-index="${i}" data-src="${esc(img.fullSrc)}" data-download="${esc(img.downloadUrl)}" data-name="${esc(img.name)}" aria-label="查看第 ${i + 1} 张图片 ${esc(img.name)}">${imgTag}</button></div>`;
  }).join('');
  const dots = images.length <= 8
    ? `<div class="msg-media-dots" aria-hidden="true">${images.map((_, i) => `<span class="msg-media-dot${i === 0 ? ' is-active' : ''}"></span>`).join('')}</div>`
    : '';
  return `<div class="msg-media-carousel" data-media-carousel data-total="${images.length}" data-index="0">
    <div class="msg-media-track" data-carousel-track>${slides}</div>
    <span class="msg-media-counter" data-carousel-counter>1 / ${images.length}</span>
    <button type="button" class="msg-media-nav is-prev" data-action="carousel-prev" aria-label="上一张" disabled>${icon('chevronBack', 16)}</button>
    <button type="button" class="msg-media-nav is-next" data-action="carousel-next" aria-label="下一张">${icon('chevronRight', 16)}</button>
    ${dots}
  </div>`;
}
function syncCarouselState(carousel, targetIndex = null) {
  if (!carousel) return;
  const track = carousel.querySelector('[data-carousel-track]');
  if (!track) return;
  const total = Number(carousel.dataset.total) || 1;
  const width = track.clientWidth || 1;
  const idx = targetIndex != null
    ? Math.max(0, Math.min(total - 1, targetIndex))
    : Math.max(0, Math.min(total - 1, Math.round(track.scrollLeft / width)));
  if (targetIndex != null) {
    track.scrollTo({ left: idx * width, behavior: 'smooth' });
  }
  carousel.dataset.index = String(idx);
  const counter = carousel.querySelector('[data-carousel-counter]');
  if (counter) counter.textContent = `${idx + 1} / ${total}`;
  const prevBtn = carousel.querySelector('.msg-media-nav.is-prev');
  const nextBtn = carousel.querySelector('.msg-media-nav.is-next');
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= total - 1;
  const dots = carousel.querySelectorAll('.msg-media-dot');
  dots.forEach((dot, i) => dot.classList.toggle('is-active', i === idx));
  // Hydrate nearby slides (idx - 1 .. idx + 1) lazily to keep list scrolling butter-smooth.
  for (let i = Math.max(0, idx - 1); i <= Math.min(total - 1, idx + 1); i++) {
    const img = track.querySelector(`.msg-media-slide[data-slide-index="${i}"] img[data-lazy-src]`);
    if (img) {
      img.src = img.dataset.lazySrc;
      img.removeAttribute('data-lazy-src');
    }
  }
}
const lightboxState = { items: [], index: 0 };
function renderImageLightbox() {
  const lb = $('#lightbox');
  if (!lb || !lightboxState.items.length) return;
  const total = lightboxState.items.length;
  const idx = Math.max(0, Math.min(total - 1, lightboxState.index));
  lightboxState.index = idx;
  const item = lightboxState.items[idx];
  const counter = total > 1 ? `<span class="lightbox-counter">${idx + 1} / ${total}</span>` : '';
  const nav = total > 1
    ? `<button type="button" class="lightbox-nav is-prev" data-action="lightbox-prev" aria-label="上一张" ${idx <= 0 ? 'disabled' : ''}>${icon('chevronBack', 20)}</button>
       <button type="button" class="lightbox-nav is-next" data-action="lightbox-next" aria-label="下一张" ${idx >= total - 1 ? 'disabled' : ''}>${icon('chevronRight', 20)}</button>`
    : '';
  lb.innerHTML = `<div class="lightbox-card">
    <div class="lightbox-header">
      <div class="lightbox-title"><strong>${esc(item.name || '图片预览')}</strong>${counter}</div>
      <div class="lightbox-actions">
        <a class="secondary-button" href="${esc(item.download || item.src)}" download="${esc(item.name || '')}">下载原图</a>
        <button type="button" class="icon-button" data-action="close-lightbox" aria-label="关闭">${icon('close', 18)}</button>
      </div>
    </div>
    <div class="lightbox-stage">${nav}<img src="${esc(item.src)}" alt="${esc(item.name || '')}" decoding="async"></div>
  </div>`;
  lb.hidden = false;
}
function openImageLightbox(items, index = 0) {
  lightboxState.items = items;
  lightboxState.index = index;
  renderImageLightbox();
}
function stepImageLightbox(delta) {
  if (!lightboxState.items.length) return;
  const next = Math.max(0, Math.min(lightboxState.items.length - 1, lightboxState.index + delta));
  if (next === lightboxState.index) return;
  lightboxState.index = next;
  renderImageLightbox();
}
function closeImageLightbox() {
  lightboxState.items = [];
  lightboxState.index = 0;
  const lb = $('#lightbox');
  if (lb) { lb.hidden = true; lb.innerHTML = ''; }
}
const carouselScrollFrames = new WeakMap();
document.addEventListener('scroll', event => {
  const track = event.target;
  if (!track || typeof track.matches !== 'function' || !track.matches('[data-carousel-track]')) return;
  if (carouselScrollFrames.has(track)) return;
  const frameId = requestAnimationFrame(() => {
    carouselScrollFrames.delete(track);
    const carousel = track.closest('[data-media-carousel]');
    if (carousel) syncCarouselState(carousel);
  });
  carouselScrollFrames.set(track, frameId);
}, true);
document.addEventListener('keydown', event => {
  const lb = $('#lightbox');
  if (!lb || lb.hidden) return;
  if (event.key === 'Escape') { event.preventDefault(); closeImageLightbox(); }
  else if (event.key === 'ArrowLeft') { event.preventDefault(); stepImageLightbox(-1); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); stepImageLightbox(1); }
});
function renderMessageAttachments(items = []) {
  if (!items.length) return '';
  const cards = items.map(item => {
    const url = attachmentUrl(item), name = item.name || item.id;
    const title = '<span><strong>' + esc(name) + '</strong><small>' + (item.size == null ? '' : attachmentSize(item.size)) + '</small></span>';
    if (item.unavailable) return '<span class="message-attachment">' + icon('file', 24) + '<span>' + esc(name) + ' · 文件不可用</span></span>';
    if (!url) return '<button type="button" class="message-attachment" data-action="open-file" data-id="' + esc(item.id) + '">' + icon('file', 24) + title + '</button>';
    const rawView = typeof item.openUrl === 'string' && /^\/api\/attachments\/[a-z0-9-]+\/view$/i.test(item.openUrl) ? item.openUrl : '';
    const view = rawView ? (window.SummonHub?.apiPath?.(rawView) || rawView) : '';
    const fileIdMatch = typeof item.url === 'string' ? item.url.match(/^\/api\/files\/([^/?#]+)\/download/i) : null;
    const fileId = fileIdMatch ? decodeURIComponent(fileIdMatch[1]) : '';
    return '<div class="message-attachment-row">' +
      '<button type="button" class="message-attachment message-attachment-open" data-action="open-attachment"' +
        ' data-url="' + esc(url) + '"' +
        (view ? ' data-view="' + esc(view) + '"' : '') +
        (fileId ? ' data-file-id="' + esc(fileId) + '"' : '') +
        ' data-name="' + esc(name) + '"' +
        ' title="使用默认程序打开">' +
        icon('file', 24) + title +
      '</button>' +
      '<a class="message-attachment-download" href="' + esc(url) + '" download="' + esc(name) + '" title="下载文件" aria-label="下载 ' + esc(name) + '">' +
        icon('install', 16) +
      '</a>' +
    '</div>';
  });
  return '<div class="message-attachments">' + cards.join('') + '</div>';
}
function renderAttachmentDrafts() {
  const items = attachmentDrafts();
  if (!items.length) return '';
  const sending = ui.sendingRooms.has(composerKey(ui.roomId));
  return `<div class="attachment-drafts" aria-label="待发送附件">${items.map(item => {
    const preview = item.preview || attachmentUrl(item.attachment, true);
    const status = { uploading:'上传中…', staged:'已暂存', error:item.error || '上传失败' }[item.status] ?? attachmentSize(item.size);
    const canUpload = item.file && ['error','staged'].includes(item.status);
    if (preview) {
      return `<div class="attachment-draft is-image ${item.status === 'error' ? 'attachment-error' : ''}" title="${esc(item.name)}">
        <img src="${esc(preview)}" alt="${esc(item.name)}" decoding="async">
        ${item.status === 'uploading' ? '<span class="attachment-draft-overlay" aria-label="正在上传">…</span>' : ''}
        ${canUpload ? `<button type="button" class="attachment-draft-retry" data-action="retry-attachment" data-id="${esc(item.key)}" aria-label="重新上传 ${esc(item.name)}" ${ui.protocolReady ? '' : 'disabled'}>${icon('upload', 14)}</button>` : ''}
        <button type="button" class="attachment-draft-remove" data-action="remove-attachment" data-id="${esc(item.key)}" aria-label="移除 ${esc(item.name)}" ${sending ? 'disabled' : ''}>${icon('close', 12)}</button>
      </div>`;
    }
    return `<div class="attachment-draft is-file ${item.status === 'error' ? 'attachment-error' : ''}">
      <span class="attachment-draft-icon">${icon('file', 20)}</span>
      <span class="attachment-draft-copy"><strong>${esc(item.name)}</strong><small role="status">${esc(status)}</small></span>
      ${canUpload ? `<button type="button" class="icon-button" data-action="retry-attachment" data-id="${esc(item.key)}"
        aria-label="上传 ${esc(item.name)}" ${ui.protocolReady ? '' : 'disabled'}>${icon('upload', 16)}</button>` : ''}
      <button type="button" class="attachment-draft-remove" data-action="remove-attachment" data-id="${esc(item.key)}"
        aria-label="移除附件 ${esc(item.name)}" ${sending ? 'disabled' : ''}>${icon('close', 12)}</button></div>`;
  }).join('')}</div>`;
}
function chooseAttachments(accept = '') {
  const roomId = ui.roomId, nodeId = activeNodeId();
  if (!roomById(roomId) || ui.sendingRooms.has(composerKey(roomId))) return;
  const input = document.createElement('input');
  input.type = 'file'; input.hidden = true; input.multiple = true;
  if (accept) input.accept = accept;
  document.body.append(input);
  input.addEventListener('change', () => { const files = [...(input.files || [])]; input.remove(); if (nodeId === activeNodeId()) void addAttachments(roomId, files); }, { once: true });
  input.addEventListener('cancel', () => input.remove(), { once: true });
  input.click();
  ui.menu = null; render();
}
function matchAuthorizedWorkspaceFile(localPath) {
  if (!localPath || !Array.isArray(state.workspaces) || !state.workspaces.length) return null;
  const norm = value => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const target = norm(localPath);
  const lowerTarget = target.toLowerCase();
  let best = null;
  for (const ws of state.workspaces) {
    const root = norm(ws.path);
    if (!root) continue;
    const prefix = root.toLowerCase() + '/';
    if (lowerTarget.startsWith(prefix)) {
      const rel = target.slice(root.length + 1);
      if (rel && !rel.split('/').some(p => !p || p === '.' || p === '..')) {
        if (!best || root.length > best.rootLen) best = { workspace_id: ws.id, path: rel, rootLen: root.length };
      }
    }
  }
  return best ? { kind: 'workspace_file', workspace_id: best.workspace_id, path: best.path } : null;
}
async function addAttachments(roomId, files) {
  if (!roomById(roomId)) return;
  const nodeId = activeNodeId();
  const items = ui.draftAttachments[composerKey(roomId)] ||= [], added = [];
  const localPaths = files.map(file => window.SummonDesktop?.getPathForFile?.(file) || '');
  if (localPaths.some(Boolean) && (!Array.isArray(state.workspaces) || !state.workspaces.length)) {
    try { const workspaces = await readList('/api/workspaces'); if (nodeId === activeNodeId()) state.workspaces = workspaces; } catch {}
    if (nodeId !== activeNodeId()) return;
  }
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const localPath = localPaths[i];
    const wsRef = localPath ? matchAuthorizedWorkspaceFile(localPath) : null;
    if (wsRef) {
      addDraftReference(roomId, wsRef);
      toast(`已关联工作区活文件：${wsRef.path}`);
      continue;
    }
    if (items.length >= attachmentLimit) { toast('每条消息最多添加 8 个附件。', true); break; }
    if (file.size > attachmentMaxBytes) { toast(`${file.name} 超过 100 MB，请选择小一些的文件。`, true); continue; }
    const item = { key: newClientId(), file, name: file.name || 'clipboard-file', size: file.size, status: 'staged',
      preview: /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : '' };
    items.push(item); added.push(item);
  }
  render();
  void persistClientSession();
  for (const item of added) if (ui.protocolReady && attachmentDrafts(roomId).includes(item)) await uploadAttachment(roomId, item);
}
async function uploadAttachment(roomId, item) {
  const nodeId = activeNodeId();
  item.status = 'uploading'; item.error = ''; render();
  try {
    const mimeType = item.file.type || 'application/octet-stream';
    const useStream = item.file.size > attachmentStreamThreshold || /^(?:video|audio)\//i.test(mimeType);
    let attachment;
    if (useStream) {
      const baseUrl = window.SummonHub?.apiPath?.('/api/attachments', nodeId) || '/api/attachments';
      const sep = baseUrl.includes('?') ? '&' : '?';
      const targetUrl = `${baseUrl}${sep}name=${encodeURIComponent(item.name || 'attachment')}`;
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'X-Summon-Protocol': String(protocolVersion),
          'X-Summon-Client-Id': item.key,
          'Content-Type': mimeType,
          'X-Attachment-Name': encodeURIComponent(item.name || 'attachment'),
        },
        body: item.file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error?.message || data?.error || `附件上传失败（${response.status}）`);
      attachment = data;
    } else {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('文件读取失败，请重新选择。')); reader.readAsDataURL(item.file);
      });
      attachment = await api('/api/attachments', 'POST', { name: item.name, mimeType, data }, { clientId:item.key, nodeId });
    }
    if (!attachmentUrl(attachment)) throw new Error('附件上传未完成，请重试。');
    item.attachment = attachment; item.status = 'ready'; delete item.file;
  } catch (error) { item.status = 'error'; item.error = error.message; }
  persistClientSession();
  if (ui.roomId === roomId) render();
}
function removeAttachment(key) {
  if (ui.sendingRooms.has(composerKey(ui.roomId))) return;
  const items = attachmentDrafts(), item = items.find(item => item.key === key);
  if (item?.preview) URL.revokeObjectURL(item.preview);
  ui.draftAttachments[composerKey(ui.roomId)] = items.filter(item => item.key !== key); render();
}
const updateDraftKey = 'summon:update-drafts';

function localRoomMessages(roomId) { return Object.values(ui.localMessages[composerKey(roomId)] || {}); }
function reconcileRoomMessages(roomId, remote) {
  const confirmed = new Set(remote.filter(item => item.senderId === 'user' && item.clientId).map(item => item.clientId));
  for (const entry of localRoomMessages(roomId)) if (confirmed.has(entry.clientId)) delete ui.localMessages[composerKey(roomId)][entry.clientId];
}
function mergedRoomMessages(roomId, remote = []) {
  const known = new Set(remote.map(item => item.id));
  return remote.concat(localRoomMessages(roomId).filter(entry => !known.has(entry.message.id)).map(entry => ({
    ...entry.message, _delivery: entry.status === 'saved' ? null : entry.status, _retryId: entry.clientId, _sendError: entry.error,
  })));
}
function renderSendStatus(message) {
  if (!message._delivery) return '';
  if (message._delivery === 'sending' || message._delivery === 'queued') {
    return '<div class="message-delivery is-sending" role="status" aria-label="正在发送"><span class="sending-progress-track"><span class="sending-progress-bar"></span></span></div>';
  }
  const rejected = message._delivery === 'rejected';
  return `<div class="message-delivery failed" role="status"><span>${esc(message._sendError || '尚未确认消息是否保存')}</span>
    <button class="text-button" data-action="${rejected ? 'restore-message-draft' : 'retry-message'}" data-id="${esc(message._retryId)}"
      ${!rejected && (!ui.protocolReady || ui.sendingRooms.has(composerKey(message.roomId))) ? 'disabled' : ''}>${rejected ? '转回草稿' : '查询并重试'}</button></div>`;
}
function isBotPaused(bot) {
  return !bot || bot.enabled === false || bot.control?.state === 'paused' || bot.activity === 'paused';
}
function preferredWorkingBotId(roomId, deliveries = [], mentions = []) {
  for (const d of deliveries || []) {
    const bot = botById(d?.bot_id);
    if (bot && !isBotPaused(bot)) return bot.id;
  }
  const room = roomById(roomId);
  if (!room) return null;
  for (const id of mentions || []) {
    if (!room.members?.includes(id)) continue;
    const bot = botById(id);
    if (bot && !isBotPaused(bot)) return bot.id;
  }
  if (room.lead_bot_id) {
    const lead = botById(room.lead_bot_id);
    if (lead && !isBotPaused(lead)) return lead.id;
  }
  const memberBots = (room.members || []).map(botById).filter(b => b && !isBotPaused(b));
  const primary = memberBots.find(b => !isBuiltinGroupBot(b));
  return (primary || memberBots[0])?.id || null;
}
function reconcileOptimisticRoomWork(roomId, messages = [], activities = [], suspendedRuns = []) {
  const work = ui.optimisticRoomWork?.[roomId];
  if (!work) return;
  const hasLiveExec = (ui.roomExecutions || []).some(e => LIVE_EXEC_STATUSES.has(e.status));
  if ((activities || []).length || hasLiveExec || (suspendedRuns || []).length) {
    delete ui.optimisticRoomWork[roomId];
    return;
  }
  const sentIdx = (messages || []).findIndex(m => m.id === work.sentMessageId);
  if (sentIdx >= 0) {
    const hasReplyAfter = messages.slice(sentIdx + 1).some(m => m.senderId !== 'user' && m.senderId !== 'system' && m.senderId !== 'platform');
    if (hasReplyAfter) {
      delete ui.optimisticRoomWork[roomId];
      return;
    }
  }
  if (Date.now() - work.startedAt >= 3000) delete ui.optimisticRoomWork[roomId];
}
function queueLocalMessage(roomId, payload, attachments, nodeId = activeNodeId()) {
  const clientId = newClientId(), entries = ui.localMessages[composerKey(roomId, nodeId)] ||= {};
  const message = { content: payload.text, references: payload.references, mentions: payload.mentions, replyTo: payload.reply_to?.id,
    ...(payload.prompt_response ? { promptResponse: payload.prompt_response } : {}),
    attachments: attachments.map(item => item.attachment), id: 'local-' + clientId, clientId, roomId, senderId: 'user', createdAt: new Date().toISOString() };
  return entries[clientId] = { roomId, nodeId, clientId, payload, message, status: 'queued' };
}
async function sendLocalMessage(entry, scrollToEnd = false) {
  if (!entry || entry.status === 'saved') return;
  const key = composerKey(entry.roomId, entry.nodeId);
  if ((entry.nodeId === activeNodeId() && !ui.protocolReady) || ui.sendingRooms.has(key)) {
    if (entry.status === 'queued') {
      entry.status = 'unconfirmed';
      await persistClientSession();
      render();
    }
    return;
  }
  const retry = entry.status !== 'queued';
  ui.sendingRooms.add(key); entry.status = 'sending'; entry.error = '';
  render();
  if (scrollToEnd && activeNodeId() === entry.nodeId && ui.roomId === entry.roomId) $('.messages')?._summonChatScroll?.toBottom(true);
  try {
    await persistClientSession();
    const path = roomPath(entry.roomId) + '/messages';
    let receipt;
    if (retry) {
      try { receipt = await api(path + '/receipt?clientId=' + encodeURIComponent(entry.clientId), 'GET', undefined, { nodeId:entry.nodeId }); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    if (!receipt) {
      try { receipt = await api(path, 'POST', { ...entry.payload, clientId: entry.clientId }, { nodeId:entry.nodeId }); }
      catch (error) {
        error.messageRejected = [400,413,415,422].includes(error.status);
        throw error;
      }
    }
    const message = receipt.message;
    if (!message?.id || message.clientId !== entry.clientId || message.roomId !== entry.roomId || message.senderId !== 'user') throw new Error('服务器回执不完整');
    entry.message = message; entry.status = 'saved';
    if (activeNodeId() !== entry.nodeId) return;
    const currentRoom = roomById(entry.roomId);
    const anchoredTaskId = entry.payload?.task_id || null;
    const rawTasks = (ui.roomId === entry.roomId && Array.isArray(ui.roomTasks) ? ui.roomTasks : (currentRoom?.tasks || []));
    if (rawTasks.length) {
      const repliedAt = new Date().toISOString();
      const promptWaitingOnlyOne = rawTasks.filter(t => t.status === 'waiting' && t.has_prompt && !t.user_replied_at).length === 1;
      const nextTasks = rawTasks.map(task => {
        if (anchoredTaskId && task.id === anchoredTaskId) {
          return {
            ...task,
            ...(task.alert ? { alert: { ...task.alert, resolved: true } } : {}),
            ...(task.status === 'waiting' && task.has_prompt ? { user_replied_at: repliedAt } : {}),
          };
        }
        if (!anchoredTaskId && promptWaitingOnlyOne && task.status === 'waiting' && task.has_prompt) {
          return { ...task, user_replied_at: repliedAt };
        }
        return task;
      });
      if (ui.roomId === entry.roomId) ui.roomTasks = nextTasks;
      if (currentRoom) currentRoom.tasks = nextTasks;
    }
    const targetBotId = preferredWorkingBotId(entry.roomId, receipt.deliveries, message.mentions);
    if (targetBotId) {
      ui.optimisticRoomWork[entry.roomId] = { botId: targetBotId, sentMessageId: message.id, startedAt: Date.now() };
      for (const delay of [1600, 3400]) {
        setTimeout(() => {
          if (ui.optimisticRoomWork[entry.roomId]?.sentMessageId === message.id && ui.roomId === entry.roomId) {
            void loadCurrent().then(() => render());
          }
        }, delay);
      }
    }
  } catch (error) {
    if (error.code === 'plaintext_secret_blocked') {
      const bucket = ui.localMessages[composerKey(entry.roomId, entry.nodeId)];
      if (bucket?.[entry.clientId] === entry) delete bucket[entry.clientId];
      toast(error.message || '检测到明文凭据，已拦截，请使用凭据保险箱安全提交', true);
    } else if (ui.localMessages[composerKey(entry.roomId, entry.nodeId)]?.[entry.clientId] === entry) {
      entry.status = error.messageRejected ? 'rejected' : 'unconfirmed';
      entry.error = entry.status === 'rejected' ? '服务器未受理。' + error.message : error.message;
    }
  } finally {
    ui.sendingRooms.delete(key);
    void persistClientSession();
    render(); scheduleRefresh();
  }
}

let roomTimer, refreshTimer, syncRetryAt = 0, syncRetryDelay = 0;
const avatarSaves = new Map();
ui.avatarSelectionRevision = 0;
function captureMotion(root) { return window.SummonMotion?.capture(root) || (window.SummonAvatars?.capture?.(root), null); }
function hydrateMotion(root, before) { if (window.SummonMotion) window.SummonMotion.hydrate(root, before || undefined); else window.SummonAvatars?.hydrate?.(root); }
function showModal(modal) { if (window.SummonMotion) window.SummonMotion.openDialog(modal); else { if (!modal.open) modal.showModal(); window.SummonAvatars?.hydrate?.(modal); } }
async function closeModal(modal = $('#modal'), { suppressReturn = false } = {}) {
  const returnTab = !suppressReturn && !modal.classList.contains('settings-modal') ? ui.returnToSettingsTab : null;
  if (returnTab) ui.returnToSettingsTab = null;
  if (window.SummonMotion) await window.SummonMotion.closeDialog(modal); else modal.close();
  if (returnTab) openSettingsModal(returnTab);
}
const fmtTimeShort = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtTimeDate = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const fmtWeekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' });
const fmtMonthDay = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const fmtDayLong = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });

function formatTime(value, date = false) {
  if (!value) return '—';
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return String(value);
  return (date ? fmtTimeDate : fmtTimeShort).format(time);
}
function contactTime(value) {
  const time = new Date(value); if (!value || Number.isNaN(time.getTime())) return '';
  const today = new Date(), day = new Date(time); today.setHours(0, 0, 0, 0); day.setHours(0, 0, 0, 0);
  const elapsed = Math.round((today - day) / 86400000);
  return elapsed === 0 ? fmtTimeShort.format(time) : elapsed === 1 ? '昨天' : elapsed > 1 && elapsed < 7 ? fmtWeekday.format(time) : fmtMonthDay.format(time);
}
function formatDay(value) { const time = new Date(value); return Number.isNaN(time.getTime()) ? '' : fmtDayLong.format(time); }
function botById(id) {
  const local = state.bots.find(bot => bot.id === id);
  if (local || !window.SummonHub?.state?.nodeSnapshots) return local;
  for (const snap of window.SummonHub.state.nodeSnapshots.values()) {
    const found = (snap.bots || []).find(bot => bot.id === id);
    if (found) return found;
  }
  return undefined;
}
function isArchivedRoom(room) { return Boolean(room?.archived_at); }
function roomById(id) { return state.rooms.find(room => room.id === id) || (state.archivedRooms || []).find(room => room.id === id); }
function nameOf(id) { return id === 'user' ? ownerName() : botById(id)?.name || (['system', 'platform'].includes(id) ? 'Summon 平台' : id || 'Summon 平台'); }
function statusPill(value) { return `<span class="status ${esc(value)}">${esc(labels[value] || value || '未知')}</span>`; }
function renderPageNavBar(activeView = ui.view) {
  const shortTitles = { overview:'工作总览', usage:'Token 用量' };
  return `<nav class="page-nav-bar" aria-label="页面导航"><div class="page-nav-left"><button type="button" class="float-pill-btn" data-action="navigate" data-view="chat">${icon('back', 15)}<span>聊天</span></button><div class="page-nav-tabs">${tabs.filter(tab => tab.id !== 'chat').map(tab => `<button type="button" class="${activeView === tab.id ? 'active' : ''}" data-action="navigate" data-view="${tab.id}">${shortTitles[tab.id] || tab.title}</button>`).join('')}</div></div></nav>`;
}
window.SummonPageNav = renderPageNavBar;
function toast(message, error = false) {
  if ($$('.toast').some(node => node.textContent === message)) return;
  const node = document.createElement('div'); node.className = `toast${error ? ' error' : ''}`; node.textContent = message; $('#toasts').append(node);
  while ($('#toasts').children.length > 3) $('#toasts').firstElementChild.remove();
  setTimeout(() => node.remove(), error ? 10000 : 4000);
}
async function readSyncBody(response, progress) {
  if (!response.body) return response.json();
  const reader = response.body.getReader(), decoder = new TextDecoder(), chunks = [];
  const paged = response.headers.get('content-type')?.includes('application/x-ndjson');
  let line = '', data, payload, ended = false;
  const frame = value => {
    const part = JSON.parse(value);
    if (ended) throw new SyntaxError('Unexpected page after sync cursor');
    if (!data) {
      if (!part.header?.sync?.cursor || !['snapshot', 'patch'].includes(part.field)) throw new SyntaxError('Missing sync header');
      payload = {}; data = { ...part.header, [part.field]: payload }; return;
    }
    if (part.end) {
      if (part.end !== data.sync.cursor) throw new SyntaxError('Sync cursor changed during read');
      ended = true; return;
    }
    if (!Array.isArray(part.path) || !part.path.length || part.path.some(key =>
      typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key))) throw new SyntaxError('Invalid sync page');
    const key = part.path.at(-1);
    const parent = part.path.slice(0, -1).reduce((item, child) => item[child] ||= {}, payload);
    if (Array.isArray(part.append)) (parent[key] ||= []).push(...part.append);
    else parent[key] = part.value;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      progress();
      const text = decoder.decode(value, { stream: true });
      if (!paged) { chunks.push(text); continue; }
      const lines = (line + text).split('\n');
      line = lines.pop();
      for (const value of lines) if (value) frame(value);
    }
    const tail = decoder.decode();
    if (!paged) { chunks.push(tail); return JSON.parse(chunks.join('')); }
    if ((line + tail).trim() || !ended) throw new SyntaxError('Incomplete sync snapshot');
    return data;
  } finally { reader.releaseLock(); }
}
async function api(path, method = 'GET', body, { sync = false, clientId, nodeId = activeNodeId() } = {}) {
  const bootstrap = path === '/api/bootstrap';
  const nodeGeneration = ui.nodeGeneration;
  const currentNode = () => nodeGeneration === ui.nodeGeneration && nodeId === activeNodeId();
  if (!bootstrap && currentNode() && !ui.protocolReady) throw new Error(ui.protocolNotice || '正在连接 Summon');
  for (let attempt = 0; ; attempt++) {
    let response, data;
    const controller = new AbortController();
    let timer;
    const deadline = ms => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new DOMException('Read timed out', 'TimeoutError')), ms);
    };
    try {
      deadline(sync ? 90000 : method === 'GET' ? 60000 : 120000);
      const headers = bootstrap ? {} : { 'X-Summon-Protocol': String(protocolVersion) };
      if (clientId) headers['X-Summon-Client-Id'] = clientId;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const targetUrl = window.SummonHub?.apiPath?.(path, nodeId) || path;
      response = await fetch(targetUrl, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
      if (response.status === 401 && currentNode()) {
        if (window.SummonHub?.state?.mode === 'hub') {
          window.SummonHub.openAuthOverlay({ mode: 'login', dismissible: false });
          throw new Error('请重新登录 Summon Bot 账号');
        }
        location.reload();
        throw new Error('请重新输入访问 Token');
      }
      if (sync) { deadline(90000); data = await readSyncBody(response, () => deadline(90000)); }
      else data = await response.json();
    } catch (error) {
      const timedOut = controller.signal.reason?.name === 'TimeoutError' || /Timeout|Abort/.test(error.name);
      controller.abort();
      const transportFailure = ['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(error.name);
      console.warn('Summon response could not be read', {path:path.split('?')[0],status:response?.status,errorType:error.name,attempt});
      // Snapshot retries are scheduled separately using the last applied cursor.
      if (!sync && method === 'GET' && attempt === 0 && transportFailure && (!response || response.ok)) continue;
      if (!transportFailure) throw error;
      throw new Error(`${timedOut ? '同步超时' : error.name === 'TypeError' ? '响应传输未完成' : '响应内容无法读取'}${response ? `（${response.status}）` : ''}，请重新连接`);
    } finally { clearTimeout(timer); }
    if (!response.ok) {
      const code = data.code ?? data.error?.code;
      if (currentNode() && response.status === 426) setProtocol(false, protocolMessage(code, data));
      if (currentNode() && code === 'updating') showConnection(ui.protocolNotice = protocolMessage(code, data));
      throw Object.assign(new Error(data.error?.message || data.error || `请求失败（${response.status}）`), { code, status: response.status, details: data.details });
    }
    return data;
  }
}
function showConnection(message = '', { skipRender = false } = {}) {
  const banner = $('#connection-banner');
  const prev = ui.connectionNotice;
  banner.hidden = !message;
  $('#connection-message', banner).textContent = message;
  $('[data-protocol-download]', banner).hidden = !ui.protocolNotice || navigator.onLine === false;
  ui.connectionNotice = message;
  if (!skipRender && prev !== message) renderTopbar();
}
function captureChatScroll(messages) {
  if (!messages) return null;
  const top = messages.getBoundingClientRect().top;
  const item = [...messages.querySelectorAll('[data-message-id],[data-agent-run-id]')].find(node => node.getBoundingClientRect().bottom > top);
  const visible = messages.clientHeight > 0, tracking = messages._summonChatScroll;
  const nearBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  return {
    top: messages.scrollTop,
    visible,
    atBottom: visible && (nearBottom || !!tracking?.followBottom),
    anchor: item && { attribute: item.hasAttribute('data-message-id') ? 'data-message-id' : 'data-agent-run-id', id: item.dataset.messageId || item.dataset.agentRunId, offset: item.getBoundingClientRect().top - top },
    outputs: [...messages.querySelectorAll('.agent-tool-body[id]')].map(body => ({ id: body.id, positions: [...body.querySelectorAll('pre')].map(pre => ({ top: pre.scrollTop, left: pre.scrollLeft })) })),
  };
}
function restoreChatScroll(messages, saved) {
  if (!messages || !saved) return;
  messages.scrollTop = saved.atBottom ? messages.scrollHeight : saved.top;
  if (!saved.atBottom && saved.anchor) {
    const item = [...messages.querySelectorAll(`[${saved.anchor.attribute}]`)].find(node => node.getAttribute(saved.anchor.attribute) === saved.anchor.id);
    if (item) {
      const rawZoom = parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom'));
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      messages.scrollTop += (item.getBoundingClientRect().top - messages.getBoundingClientRect().top - saved.anchor.offset) / zoom;
    }
  }
  for (const output of saved.outputs) {
    const body = document.getElementById(output.id);
    if (body) [...body.querySelectorAll('pre')].forEach((pre, index) => {
      const position = output.positions[index];
      if (position) { pre.scrollTop = position.top; pre.scrollLeft = position.left; }
    });
  }
}
function installChatScrollTracking(messages, followBottom) {
  if (messages._summonChatScroll) {
    messages._summonChatScroll.followBottom = followBottom;
    messages._summonChatScroll.lastTop = messages.scrollTop;
    messages._summonChatScroll.schedule();
    return;
  }
  let frame = 0, scrollFrom = 0, scrollStarted = 0, pointerY = null, draggingScrollbar = false, resizing = false;
  const tracking = { followBottom, lastTop: messages.scrollTop, stopped: false };
  const pinToBottomSync = () => {
    if (tracking.stopped || !messages.isConnected || !messages.clientHeight || !tracking.followBottom || scrollStarted) return;
    const end = Math.max(0, messages.scrollHeight - messages.clientHeight);
    if (Math.abs(end - messages.scrollTop) <= 1) return;
    resizing = true;
    messages.scrollTop = end;
    tracking.lastTop = end;
    resizing = false;
  };
  const schedule = () => {
    if (tracking.stopped || !tracking.followBottom) return;
    if (!scrollStarted) {
      pinToBottomSync();
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (tracking.stopped || !messages.isConnected || !messages.clientHeight || !tracking.followBottom) return;
      const end = Math.max(0, messages.scrollHeight - messages.clientHeight);
      const progress = scrollStarted ? Math.min(1, (performance.now() - scrollStarted) / 300) : 1;
      messages.scrollTop = scrollFrom + (end - scrollFrom) * (1 - (1 - progress) ** 3);
      tracking.lastTop = messages.scrollTop;
      if (progress < 1) schedule(); else scrollStarted = 0;
    });
  };
  const onScroll = () => {
    if (resizing) return;
    const top = messages.scrollTop;
    const distance = messages.scrollHeight - top - messages.clientHeight;
    if (distance < 36) tracking.followBottom = true;
    else if (!scrollStarted && (draggingScrollbar || top < tracking.lastTop - 2)) tracking.followBottom = false;
    tracking.lastTop = top;
  };
  messages.addEventListener('scroll', onScroll, { passive: true });
  const pause = () => { tracking.followBottom = false; scrollStarted = 0; cancelAnimationFrame(frame); frame = 0; };
  const onWheel = event => { if (event.deltaY < 0) pause(); };
  const onPointerDown = event => { pointerY = event.clientY; draggingScrollbar = event.pointerType === 'mouse' && event.clientX >= messages.getBoundingClientRect().right - 18; if (draggingScrollbar) pause(); };
  const onPointerMove = event => { if (pointerY !== null && event.clientY - pointerY > 5) pause(); };
  const onPointerEnd = () => { pointerY = null; draggingScrollbar = false; };
  const onKey = event => { if (['ArrowUp','PageUp','Home'].includes(event.key)) pause(); };
  messages.addEventListener('wheel', onWheel, { passive: true });
  messages.addEventListener('pointerdown', onPointerDown, { passive: true });
  messages.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerEnd, { passive: true });
  window.addEventListener('pointercancel', onPointerEnd, { passive: true });
  messages.addEventListener('keydown', onKey);
  messages.addEventListener('load', schedule, true);
  messages.addEventListener('error', schedule, true);
  // Adjust scrollTop synchronously inside ResizeObserver (before Paint) to prevent 1-frame vertical bounce during window resize.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(pinToBottomSync) : null;
  observer?.observe(messages);
  const composer = messages.parentElement.querySelector('.composer-wrap');
  if (composer) observer?.observe(composer);
  tracking.schedule = schedule;
  tracking.toBottom = (smooth = false) => {
    tracking.followBottom = true;
    scrollFrom = messages.scrollTop;
    scrollStarted = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? performance.now() : 0;
    schedule();
  };
  tracking.stop = () => {
    tracking.stopped = true; cancelAnimationFrame(frame); observer?.disconnect();
    messages.removeEventListener('scroll', onScroll);
    messages.removeEventListener('wheel', onWheel);
    messages.removeEventListener('pointerdown', onPointerDown);
    messages.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    messages.removeEventListener('keydown', onKey);
    messages.removeEventListener('load', schedule, true);
    messages.removeEventListener('error', schedule, true);
    delete messages._summonChatScroll;
  };
  messages._summonChatScroll = tracking;
  schedule();
}
function canvasOverviewContext() {
  return {
    state, esc, icon, avatar, groupAvatar, labels, LIVE_EXEC_STATUSES,
    executionLabel, executionError, executionPath, refKey, sameRef,
    moreExecutions: Boolean(ui.listPages?.executions?.next_cursor),
    roomById, botById, nameOf, formatTime, formatMemoryScope, formatBotModelSummary,
    renderReference, renderBotControls, openFileEdit, api, toast, refresh, selectRoom,
  };
}
const supportsFieldSizing = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
let pendingRenderFrame = 0;
function scheduleRender() {
  if (pendingRenderFrame) return;
  pendingRenderFrame = requestAnimationFrame(() => {
    pendingRenderFrame = 0;
    render();
  });
}
function render() {
  if (pendingRenderFrame) { cancelAnimationFrame(pendingRenderFrame); pendingRenderFrame = 0; }
  schedulePersistClientSession();
  const activeChatKey = ui.creatingRoom ? DRAFT_ROOM_ID : ui.roomId;
  const navigation = window.SummonMotion?.captureNavigation(ui.view === 'chat' ? (ui.mobileRoom ? 'chat:' + activeChatKey : 'list') : ui.view);
  renderTopbar();
  globalThis.SummonCanvasOverview?.setContext(canvasOverviewContext());
  const main = $('#main-content');
  if (ui.view === 'overview') {
    const key = 'overview:canvas';
    if (main.dataset.viewKey !== key || !main.querySelector('[data-cv-host]')) {
      $('.messages', main)?._summonChatScroll?.stop();
      main.innerHTML = globalThis.SummonCanvasOverview.renderShell();
      main._usageSig = null;
      main.dataset.viewKey = key;
      main.scrollTop = 0;
    }
    globalThis.SummonCanvasOverview.mount(main);
    refreshOpenSettingsBody();
    window.SummonMotion?.finishNavigation(navigation);
    return;
  }
  if (ui.view === 'usage') {
    const key = 'usage:';
    const html = globalThis.SummonUsage.render({ esc, icon });
    if (main.dataset.viewKey !== key || main._usageSig !== html) {
      $('.messages', main)?._summonChatScroll?.stop();
      const prevTop = main.dataset.viewKey === key ? main.scrollTop : 0;
      main.innerHTML = html;
      main._usageSig = html;
      main.dataset.viewKey = key;
      main.scrollTop = prevTop;
      window.SummonAvatars?.hydrate?.(main);
    }
    refreshOpenSettingsBody();
    syncDocumentTitle();
    window.SummonMotion?.finishNavigation(navigation);
    return;
  }
  mountOrPatchChat(main, activeChatKey);
  markCurrentRoomRead();
  syncBotActivityDock();
  refreshOpenSettingsBody();
  syncDocumentTitle();
  window.SummonMotion?.finishNavigation(navigation);
}
function isRichComposer(el) {
  return Boolean(el && el.isContentEditable);
}
function composerFormOf(el) {
  return el?.form || el?.closest?.('form') || null;
}
function isMentionBoundaryAfter(name, nextChar) {
  if (!nextChar) return true;
  if (/[\s\p{P}]/u.test(nextChar)) return true;
  if (/[A-Za-z0-9_]/.test(name.slice(-1)) && /[A-Za-z0-9_]/.test(nextChar)) return false;
  return true;
}
function roomMentionBots(room) {
  if (!room) return [];
  return (room.members || []).map(id => botById(id)).filter(Boolean);
}
function extractMentionsFromText(room, text, explicitIds = []) {
  const valid = new Set(room?.members || []);
  const result = [];
  for (const id of explicitIds || []) {
    if (valid.has(id) && !result.includes(id)) result.push(id);
  }
  const bots = roomMentionBots(room).sort((a, b) => b.name.length - a.name.length);
  const src = String(text || '');
  if (!src || !bots.length) return result;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch !== '@' && ch !== '＠') continue;
    if (i > 0 && /[A-Za-z0-9._-]/.test(src[i - 1])) continue;
    for (const bot of bots) {
      if (!bot.name) continue;
      if (src.slice(i + 1, i + 1 + bot.name.length) === bot.name) {
        const nextChar = src[i + 1 + bot.name.length] || '';
        if (isMentionBoundaryAfter(bot.name, nextChar)) {
          if (!result.includes(bot.id)) result.push(bot.id);
          i += bot.name.length;
          break;
        }
      }
    }
  }
  return result;
}
function readComposerEditor(el) {
  if (!el) return { text: '', mentionIds: [] };
  if (!isRichComposer(el)) return { text: el.value || '', mentionIds: [] };
  const mentionIds = [];
  let text = '';
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.nodeValue || '').replace(/\u00A0/g, ' ');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.classList.contains('inline-mention-chip')) {
      const id = node.dataset.mentionId || '';
      const name = node.dataset.mentionName || '';
      if (id) mentionIds.push(id);
      if (name) text += '@' + name;
      return;
    }
    if (node.nodeName === 'BR') {
      text += '\n';
      return;
    }
    const isBlock = node.nodeName === 'DIV' || node.nodeName === 'P';
    if (isBlock && text.length && !text.endsWith('\n')) text += '\n';
    for (const child of node.childNodes) walk(child);
  };
  for (const child of el.childNodes) walk(child);
  if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR' && !mentionIds.length) {
    return { text: '', mentionIds: [] };
  }
  if (text.endsWith('\n') && el.lastChild?.nodeName === 'BR' && el.lastChild.previousSibling?.nodeName !== 'BR') {
    text = text.slice(0, -1);
  }
  return { text, mentionIds };
}
function getComposerText(el) {
  return readComposerEditor(el).text;
}
function buildMentionChipElement(bot) {
  const chip = document.createElement('span');
  chip.className = 'inline-mention-chip';
  chip.contentEditable = 'false';
  chip.dataset.mentionId = bot.id;
  chip.dataset.mentionName = bot.name;
  chip.style.setProperty('--member-color', botAvatar(bot).color || 'var(--accent)');
  chip.innerHTML = `${avatar(bot.id, 18, '')}<span class="inline-mention-name">${esc(bot.name)}</span>`;
  return chip;
}
function setComposerEditorValue(el, text, room) {
  if (!el) return;
  const raw = String(text || '');
  if (!isRichComposer(el)) {
    el.value = raw;
    return;
  }
  el.innerHTML = '';
  if (!raw) return;
  const bots = roomMentionBots(room).sort((a, b) => b.name.length - a.name.length);
  const frag = document.createDocumentFragment();
  let buf = '';
  const flushBuf = () => {
    if (!buf) return;
    const lines = buf.split('\n');
    lines.forEach((line, idx) => {
      if (idx > 0) frag.appendChild(document.createElement('br'));
      if (line) frag.appendChild(document.createTextNode(line));
    });
    buf = '';
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    let matched = null;
    if ((ch === '@' || ch === '＠') && (i === 0 || !/[A-Za-z0-9._-]/.test(raw[i - 1]))) {
      for (const bot of bots) {
        if (!bot.name) continue;
        if (raw.slice(i + 1, i + 1 + bot.name.length) === bot.name) {
          const nextChar = raw[i + 1 + bot.name.length] || '';
          if (isMentionBoundaryAfter(bot.name, nextChar)) {
            matched = bot;
            break;
          }
        }
      }
    }
    if (matched) {
      flushBuf();
      frag.appendChild(buildMentionChipElement(matched));
      i += matched.name.length;
    } else {
      buf += ch;
    }
  }
  flushBuf();
  el.appendChild(frag);
  window.SummonAvatars?.hydrate?.(el);
}
const composerMentionState = {
  open: false,
  roomId: null,
  query: '',
  node: null,
  start: 0,
  end: 0,
  candidates: [],
  activeIndex: 0,
};
function closeComposerMentionPopover() {
  composerMentionState.open = false;
  composerMentionState.node = null;
  composerMentionState.candidates = [];
  composerMentionState.activeIndex = 0;
  for (const host of $$('.composer-mention-popover-host')) {
    if (host.innerHTML) host.innerHTML = '';
  }
}
function detectComposerMentionRange(el) {
  if (!isRichComposer(el)) return null;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const node = sel.anchorNode;
  if (!node || !el.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
  const offset = sel.anchorOffset;
  const before = (node.nodeValue || '').slice(0, offset);
  const match = before.match(/(?:^|[^A-Za-z0-9._-])([@＠]([^\s@＠]{0,24}))$/);
  if (!match) return null;
  return {
    node,
    start: offset - match[1].length,
    end: offset,
    query: match[2] || '',
  };
}
function renderComposerMentionPopover(el) {
  const host = el?.closest('.composer-shell-wrap')?.querySelector('.composer-mention-popover-host');
  if (!host) return;
  if (!composerMentionState.open || !composerMentionState.candidates.length) {
    if (host.innerHTML) host.innerHTML = '';
    return;
  }
  const html = `<div class="composer-mention-popover" role="listbox" aria-label="选择要 @ 的 Bot">${composerMentionState.candidates.map((bot, idx) => {
    const color = botAvatar(bot).color || 'var(--accent)';
    const roleLabel = bot.role_id && bot.role_id !== 'custom' ? (bot.role_id === 'eggbot' ? '群助手' : bot.role_id) : '';
    return `<button type="button" class="composer-mention-item ${idx === composerMentionState.activeIndex ? 'is-active' : ''}" role="option" aria-selected="${idx === composerMentionState.activeIndex}" data-action="pick-inline-mention" data-id="${esc(bot.id)}" style="--member-color:${esc(color)}">
      ${avatar(bot.id, 28, '')}
      <span class="composer-mention-item-copy"><strong>${esc(bot.name)}</strong>${roleLabel ? `<small>${esc(roleLabel)}</small>` : ''}</span>
    </button>`;
  }).join('')}</div>`;
  host.innerHTML = html;
  window.SummonAvatars?.hydrate?.(host);
  const active = $('.composer-mention-item.is-active', host);
  active?.scrollIntoView?.({ block: 'nearest' });
}
function syncComposerMentionPopover(el) {
  if (!el || !isRichComposer(el) || el._composing) return;
  const form = composerFormOf(el);
  const roomId = form?.dataset.roomId;
  const room = roomId && roomId !== DRAFT_ROOM_ID ? roomById(roomId) : null;
  if (!room) { closeComposerMentionPopover(); return; }
  const found = detectComposerMentionRange(el);
  if (!found) { closeComposerMentionPopover(); return; }
  const q = found.query.trim().toLowerCase();
  const candidates = roomMentionBots(room).filter(bot => {
    if (!q) return true;
    return String(bot.name || '').toLowerCase().includes(q)
      || String(bot.role_id || '').toLowerCase().includes(q)
      || String(bot.id || '').toLowerCase().includes(q);
  });
  if (!candidates.length) { closeComposerMentionPopover(); return; }
  const prevId = composerMentionState.open ? composerMentionState.candidates[composerMentionState.activeIndex]?.id : null;
  const nextIndex = prevId ? Math.max(0, candidates.findIndex(b => b.id === prevId)) : 0;
  composerMentionState.open = true;
  composerMentionState.roomId = room.id;
  composerMentionState.query = found.query;
  composerMentionState.node = found.node;
  composerMentionState.start = found.start;
  composerMentionState.end = found.end;
  composerMentionState.candidates = candidates;
  composerMentionState.activeIndex = nextIndex;
  renderComposerMentionPopover(el);
}
function insertInlineMention(el, bot) {
  if (!el || !bot || !isRichComposer(el)) return;
  const form = composerFormOf(el);
  const roomId = form?.dataset.roomId;
  const node = composerMentionState.node;
  const chip = buildMentionChipElement(bot);
  const space = document.createTextNode(' ');
  const sel = window.getSelection();
  if (node && el.contains(node) && node.nodeType === Node.TEXT_NODE) {
    const val = node.nodeValue || '';
    const before = val.slice(0, composerMentionState.start);
    const after = val.slice(composerMentionState.end);
    const parent = node.parentNode;
    if (before) parent.insertBefore(document.createTextNode(before), node);
    parent.insertBefore(chip, node);
    const trailing = document.createTextNode(' ' + after.replace(/^\s/, ''));
    parent.insertBefore(trailing, node);
    parent.removeChild(node);
    if (sel) {
      const range = document.createRange();
      range.setStart(trailing, 1);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } else {
    el.appendChild(chip);
    el.appendChild(space);
    if (sel) {
      const range = document.createRange();
      range.setStart(space, 1);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  window.SummonAvatars?.hydrate?.(chip);
  closeComposerMentionPopover();
  if (roomId) {
    ui.drafts[composerKey(roomId)] = getComposerText(el);
    schedulePersistClientSession(500);
  }
  resizeComposer(el);
  el.focus();
}
function updateComposerButton(input) {
  const form = composerFormOf(input);
  const button = form?.querySelector('.composer-send');
  if (!button) return;
  const targetRoomId = form.dataset.roomId;
  const isDraft = targetRoomId === DRAFT_ROOM_ID;
  const textValue = getComposerText(input);
  const hasContent = Boolean(textValue.trim() || (!isDraft && (attachmentDrafts(targetRoomId).length || ui.draftReferences[composerKey(targetRoomId)]?.length)));
  const label = isDraft ? '创建并发送' : '发送消息';
  if (!button.firstElementChild) button.innerHTML = icon('send', 22);
  if (button.title !== label) {
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  const shouldDisable = (isDraft ? (!ui.protocolReady || ui.creatingRoomBusy) : sendBusy(targetRoomId)) || !hasContent;
  if (button.disabled !== shouldDisable) button.disabled = shouldDisable;
}
let composerResizeFrame = 0;
function resizeComposer(input) {
  if (!input) return;
  updateComposerButton(input);
  if (isRichComposer(input) || supportsFieldSizing) return;
  if (composerResizeFrame) cancelAnimationFrame(composerResizeFrame);
  composerResizeFrame = requestAnimationFrame(() => {
    composerResizeFrame = 0;
    if (!input.isConnected) return;
    if (!input._cachedMaxHeight) input._cachedMaxHeight = parseFloat(getComputedStyle(input).maxHeight) || 180;
    input.style.height = 'auto';
    const height = input.scrollHeight, limit = input._cachedMaxHeight;
    input.style.height = `${Math.min(limit, height)}px`;
    input.style.overflowY = height > limit ? 'auto' : 'hidden';
  });
}

const newClientId = () => globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const roomPath = id => '/api/rooms/' + encodeURIComponent(id);
const refKey = ref => ref && JSON.stringify([ref.kind, ref.id]);
const sameRef = (left, right) => !!left && !!right && left.kind === right.kind &&
  (left.kind === 'workspace_file' ? left.workspace_id === right.workspace_id && left.path === right.path : left.id === right.id);
const executionPath = ref => '/api/executions/' + encodeURIComponent(ref.kind) + '/' + encodeURIComponent(ref.id);
const filePath = id => '/api/files/' + encodeURIComponent(id);
let stream = null;

function protocolMessage(code, data) {
  if (code === 'updating' || data.updating) return 'Summon 正在更新。草稿和待确认的发送已保留。';
  const expected = Number(data.protocolVersion ?? data.details?.protocolVersion);
  if (expected > protocolVersion) return '此页面需要更新。刷新页面后可继续操作，草稿会保留。';
  return '等待服务器升级到此客户端所需的协议。草稿和待确认的发送已保留。';
}

function setProtocol(ready, notice = '') {
  ui.protocolReady = ready;
  ui.protocolNotice = notice;
  if (!ready) { stream?.close(); stream = null; ui.streamConnected = false; }
  showConnection(notice);
  if (!ui.loading) render();
}

let loadedWebStamp = null;

async function handshake() {
  const generation = ui.nodeGeneration;
  const hub = window.SummonHub;
  if (hub?.state?.initialized) {
    if (hub.state.mode === 'hub' && !hub.state.authenticated) return false;
    if (!hub.onlineNodes().length || !hub.state.activeNodeId) {
      ui.protocolReady = false;
      ui.protocolNotice = '';
      ui.streamConnected = hub.state.sseConnected;
      return false;
    }
  }
  let startup;
  try { startup = await api('/api/bootstrap'); }
  catch (error) {
    if (generation !== ui.nodeGeneration) return false;
    if (error.status !== 404) throw error;
    setProtocol(false, protocolMessage('protocol_mismatch', {}));
    return false;
  }
  if (generation !== ui.nodeGeneration) return false;
  ui.releasesUrl = startup.releasesUrl;
  if (startup.protocolVersion !== protocolVersion) {
    setProtocol(false, protocolMessage('protocol_mismatch', startup));
    return false;
  }
  const serverStamp = startup.buildId || startup.version || null;
  if (hub?.state?.mode !== 'hub' && serverStamp && !startup.updating) {
    if (!loadedWebStamp) {
      loadedWebStamp = serverStamp;
    } else if (loadedWebStamp !== serverStamp) {
      let alreadyReloaded = false;
      try { alreadyReloaded = sessionStorage.getItem('summon:webReloadStamp') === serverStamp; } catch {}
      if (!alreadyReloaded) {
        try { sessionStorage.setItem('summon:webReloadStamp', serverStamp); } catch {}
        await persistClientSession();
        location.reload();
        return false;
      }
      loadedWebStamp = serverStamp;
    }
  }
  ui.protocolReady = true;
  ui.protocolNotice = startup.updating ? protocolMessage('updating', startup) : '';
  if (hub?.state?.initialized && hub.state.activeNodeId) {
    ui.streamConnected = hub.state.sseConnected;
  } else if (!stream) {
    stream = new EventSource('/api/stream?protocol=' + protocolVersion);
    stream.onopen = () => { ui.streamConnected = true; syncActiveView(); };
    const onStream = event => {
      let change;
      try { change = JSON.parse(event.data); } catch {}
      syncActiveView(change);
      window.SummonOnboarding?.notifyUpdate?.();
      if (event?.type === 'field' || event?.type === 'proactive_settings') {
        const modal = $('#modal');
        if (modal?.open && modal.classList.contains('field-modal')) {
          void loadFieldOverview({ silent: true });
        }
      }
      if (['host_profile', 'proactive_settings', 'change', 'state'].includes(event?.type) && ui.detailOpen && !ui.profileBotId && isSummonHubRoom(ui.roomId)) {
        void loadSummonDetail({ silent: true });
      }
      if ((event?.type === 'room_memory' || change?.type === 'room_memory') && ui.detailOpen && !ui.profileBotId && ui.roomId && (!change?.roomId || change.roomId === ui.roomId)) {
        void loadRoomMemory(ui.roomId, { silent: true });
      }
    };
    stream.onmessage = onStream;
    for (const type of ['change', 'state', 'message', 'room', 'room_memory', 'delivery', 'execution', 'onboarding', 'workspace', 'engine', 'user_profile', 'host_profile', 'host_experience', 'ui_preferences', 'field', 'proactive_settings']) stream.addEventListener(type, onStream);
    stream.onerror = () => { ui.streamConnected = false; scheduleRefresh(); };
  }
  return true;
}

function scheduleRoomRead(delay = 60) {
  if (ui.view !== 'chat' || !ui.roomId || !ui.protocolReady || !navigator.onLine) return;
  if (delay === 0) {
    clearTimeout(roomTimer?.timer); roomTimer = null;
    void loadRoomMessages(ui.roomId);
    return;
  }
  if (roomTimer && roomTimer.delay <= delay && roomTimer.id === ui.roomId) return;
  clearTimeout(roomTimer?.timer);
  const id = ui.roomId;
  roomTimer = { id, delay, timer: setTimeout(() => {
    roomTimer = null;
    if (ui.view === 'chat' && ui.roomId === id) void loadRoomMessages(id);
  }, delay) };
}

function syncActiveView(change) {
  if (!change?.roomId || change.roomId === ui.roomId) scheduleRoomRead();
  scheduleRefresh(change?.roomId ? 1500 : 350);
}

function scheduleRefresh(delay = 350) {
  if (refreshTimer || !navigator.onLine) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(false, false); }, Math.max(delay, syncRetryAt - Date.now()));
}

async function refresh(force = false, syncRoom = true) {
  const wasReady = ui.protocolReady;
  if (syncRoom && wasReady) scheduleRoomRead(0);
  if (ui.refreshing) { ui.refreshAgain = true; return; }
  ui.refreshing = true;
  const generation = ui.nodeGeneration;
  try {
    if (!await handshake()) {
      if (generation !== ui.nodeGeneration) return;
      ui.loading = false;
      syncRetryAt = Date.now() + 3000;
      render();
      return;
    }
    if (!wasReady) scheduleRoomRead(0);
    const activeID = ui.roomId, roomBeforeState = ui.messageCache.get(activeID);
    if (force) ui.stateCursor = null;
    const prevStateSnap = ui.stateSnapshot, prevStateCursor = ui.stateCursor;
    const synced = await requestSyncedSnapshot('/api/state', { snapshot:ui.stateSnapshot, cursor:ui.stateCursor });
    if (!synced || generation !== ui.nodeGeneration) return;
    const prevFieldSig = JSON.stringify({ fieldSummary: state.fieldSummary, openIdeas: state.openIdeas, proactiveSettings: state.proactiveSettings });
    const prevModelSig = JSON.stringify({ modelSettings: state.modelSettings, engines: state.engines, hostExperience: state.hostExperience?.updated_at });
    ui.stateSnapshot = synced.snapshot; ui.stateCursor = synced.cursor;
    Object.assign(state, synced.snapshot, {
      rooms:[...synced.snapshot.rooms],
      archivedRooms:[...(synced.snapshot.archivedRooms || [])],
      openIdeas:[...(synced.snapshot.openIdeas || [])],
    });
    const latestRoom = ui.messageCache.get(activeID);
    if (activeID === ui.roomId && latestRoom) projectRoomSnapshot(latestRoom.snapshot);
    const nextFieldSig = JSON.stringify({ fieldSummary: state.fieldSummary, openIdeas: state.openIdeas, proactiveSettings: state.proactiveSettings });
    if (prevFieldSig !== nextFieldSig) {
      const modal = $('#modal');
      if (modal?.open && modal.classList.contains('field-modal')) {
        void loadFieldOverview({ silent: true });
      }
    }
    if (state.uiPreferences) applyServerUiPreferences(state.uiPreferences);
    window.SummonHub?.syncActiveSnapshot?.(state);
    if (!Array.isArray(state.workspaces) || !state.workspaces.length) {
      void readList('/api/workspaces').then(list => { if (generation === ui.nodeGeneration && Array.isArray(list)) state.workspaces = list; }).catch(() => {});
    }
    globalThis.SummonModels.sync(state.modelSettings);
    globalThis.SummonModels.syncEngines?.(state.engines);
    if (state.hostExperience) globalThis.SummonModels.syncHostExperience?.(state.hostExperience);
    globalThis.SummonModels.start({ api, render: renderModelsView, toast, refresh });
    const nextModelSig = JSON.stringify({ modelSettings: state.modelSettings, engines: state.engines, hostExperience: state.hostExperience?.updated_at });
    if (prevModelSig !== nextModelSig) {
      globalThis.SummonModels.invalidate?.();
      const settingsModal = $('#modal');
      if (settingsModal?.open && settingsModal.classList.contains('settings-modal') && ui.settingsTab === 'models') {
        void globalThis.SummonModels.reload(api, renderModelsView, toast, refresh).then(() => refreshOpenSettingsBody());
      }
    }
    window.SummonOnboarding?.syncState?.(state.onboarding);
    if (synced.snapshot !== prevStateSnap || synced.cursor !== prevStateCursor) {
      void globalThis.SummonCache?.writeState(synced);
    }
    if (!ui.creatingRoom && (!roomById(ui.roomId) || directRoom(roomById(ui.roomId)))) {
      const nextGroup = defaultGroupRoom();
      ui.roomId = nextGroup?.id ?? null;
      if (!ui.roomId) ui.creatingRoom = true;
      scheduleRoomRead(0);
      await restoreRoomMessages(ui.roomId);
      if (generation !== ui.nodeGeneration) return;
    }
    if (ui.archiveDrawerOpen && !(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
    const visibleRooms = new Set([...state.rooms, ...(state.archivedRooms || [])].map(room => room.id));
    for (const id of ui.messageCache.keys()) if (!visibleRooms.has(id)) {
      ui.messageCache.delete(id);
      void globalThis.SummonCache?.removeRoom(id);
    }
    ui.loading = false;
    syncRetryAt = syncRetryDelay = 0;
    showConnection(ui.protocolNotice || (ui.streamConnected ? '' : '正在同步会话'), { skipRender: true });
    render();
    if (ui.view !== 'chat') {
      await loadCurrent();
      if (generation === ui.nodeGeneration) scheduleRender();
    } else if (ui.detailOpen && ui.roomId) {
      await loadRoomDetails(ui.roomId);
    }
  } catch (error) {
    if (generation !== ui.nodeGeneration) return;
    syncRetryDelay = Math.min(30000, syncRetryDelay ? syncRetryDelay * 2 : 2000);
    syncRetryAt = Date.now() + syncRetryDelay;
    ui.loading = false;
    showConnection(ui.protocolNotice || '暂时无法同步。' + error.message, { skipRender: true });
    render();
  } finally {
    ui.refreshing = false;
    if (ui.refreshAgain || !ui.streamConnected) { ui.refreshAgain = false; scheduleRefresh(); }
  }
}

async function loadCurrent() {
  const nav = ui.navigationSeq;
  const current = () => nav === ui.navigationSeq;
  if (!ui.protocolReady) return;
  if (ui.view === 'usage') return globalThis.SummonUsage.load(api);
  if (ui.view === 'overview') {
    const [execPage, filesPage, workspaces] = await Promise.allSettled([
      api('/api/executions?order=recent'),
      api('/api/files'),
      state.workspaces?.length ? Promise.resolve(state.workspaces) : readList('/api/workspaces'),
    ]);
    if (!current()) return;
    if (execPage.status === 'fulfilled') setListPage('executions', execPage.value);
    if (filesPage.status === 'fulfilled') setListPage('files', filesPage.value);
    if (workspaces.status === 'fulfilled' && Array.isArray(workspaces.value)) state.workspaces = workspaces.value;
    return;
  }
  if (ui.view !== 'chat' || !ui.roomId) return;
  const id = ui.roomId;
  await Promise.all([loadRoomMessages(id), loadRoomDetails(id)]);
}

function loadRoomMessages(id) {
  const reads = ui.roomReads, existing = reads.get(id);
  if (existing) { existing.again = true; return existing.promise; }
  const entry = { again:false };
  reads.set(id, entry);
  entry.promise = readRoomMessages(id).catch(error => {
    if (ui.roomReads === reads && ui.roomId === id) {
      showConnection('暂时无法同步此会话。' + error.message);
      scheduleRoomRead(1500);
    }
  }).finally(() => {
    reads.delete(id);
    if (entry.again && ui.roomReads === reads && ui.roomId === id) scheduleRoomRead(0);
  });
  return entry.promise;
}

async function readRoomMessages(id) {
  const generation = ui.nodeGeneration, nav = ui.navigationSeq;
  const baseline = ui.messageCache.get(id);
  const synced = await requestSyncedSnapshot(roomPath(id) + '/messages', baseline);
  if (generation !== ui.nodeGeneration || !synced || (!roomById(id) && ui.roomId !== id)) return;
  const unchanged = Boolean(baseline && synced.snapshot === baseline.snapshot && synced.cursor === baseline.cursor);
  if (unchanged && ui.messagesRoomId === id && ui.roomId === id && ui.view === 'chat') return;
  const { messages, activities = [], suspendedRuns = [], tasks = [], work_state = null, cursor } = synced.snapshot;
  const previous = ui.messageCache.get(id) || baseline;
  const boundary = messages.length ? previous?.messages?.findIndex(item => item.id === messages[0].id) : -1;
  const earlier = boundary > 0 ? previous.messages.slice(0, boundary) : [];
  const historyCursor = earlier.length ? previous.historyCursor : cursor;
  const cached = { ...synced, earlier, historyCursor, messages: [...earlier, ...messages] };
  ui.messageCache.set(id, cached);
  if (!unchanged) void globalThis.SummonCache?.writeRoom(id, synced);
  reconcileRoomMessages(id, messages);
  if (ui.roomId !== id || nav !== ui.navigationSeq || ui.view !== 'chat') return;
  const knownEpoch = ui.roomStopEpochByRoom[id] ?? 0;
  const incomingEpoch = Number.isSafeInteger(work_state?.stop_epoch) ? work_state.stop_epoch : null;
  const staleWorkState = incomingEpoch !== null && incomingEpoch < knownEpoch;
  if (incomingEpoch !== null && incomingEpoch > knownEpoch) {
    ui.roomStopEpochByRoom[id] = incomingEpoch;
  }
  ui.messagesRoomId = id; ui.messages = cached.messages; ui.historyCursor = cached.historyCursor;
  ui.roomSuspendedRuns = Array.isArray(suspendedRuns) ? suspendedRuns : [];
  if (!staleWorkState) {
    const nextTasks = Array.isArray(work_state?.tasks) ? work_state.tasks : (Array.isArray(tasks) ? tasks : []);
    const nextExecs = Array.isArray(work_state?.live_executions) ? work_state.live_executions : (synced.activeExecutions || []);
    ui.roomExecutions = nextExecs;
    ui.roomActivities = Array.isArray(activities) ? activities : [];
    ui.roomTasks = nextTasks;
    ui.roomWorkState = work_state ? { ...work_state, _roomId: id } : null;
    if (ui.openRoomExecution === id && work_state && !work_state.summary?.visible) {
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
    }
    projectRoomSnapshot(synced.snapshot);
  }
  reconcileOptimisticRoomWork(id, cached.messages, ui.roomActivities, ui.roomSuspendedRuns);
  render();
}

function applyRoomWorkState(roomId, workState) {
  if (!roomId || !workState) return;
  if (Number.isSafeInteger(workState.stop_epoch)) {
    const prevEpoch = ui.roomStopEpochByRoom[roomId] ?? 0;
    if (workState.stop_epoch < prevEpoch) return;
    ui.roomStopEpochByRoom[roomId] = workState.stop_epoch;
  }
  const tagged = { ...workState, _roomId: roomId };
  if (ui.roomId === roomId) {
    ui.roomWorkState = tagged;
    ui.roomTasks = Array.isArray(workState.tasks) ? workState.tasks : [];
    ui.roomExecutions = Array.isArray(workState.live_executions) ? workState.live_executions : [];
    if (!workState.summary?.visible) {
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
      ui.roomActivities = [];
    }
  }
  const activeIdx = state.rooms.findIndex(item => item.id === roomId);
  if (activeIdx >= 0) {
    state.rooms[activeIdx] = {
      ...state.rooms[activeIdx],
      tasks: Array.isArray(workState.tasks) ? workState.tasks : [],
      work_state: workState,
      ...(!workState.summary?.visible ? { activities: [] } : {}),
    };
  }
  const cached = ui.messageCache.get(roomId);
  if (cached?.snapshot) {
    cached.snapshot = { ...cached.snapshot, tasks: Array.isArray(workState.tasks) ? workState.tasks : [], work_state: workState };
    cached.activeExecutions = Array.isArray(workState.live_executions) ? workState.live_executions : [];
  }
}

function projectRoomSnapshot({ room, activities, tasks, work_state }) {
  if (!room) return;
  const id = room.id;
  const nextTasks = Array.isArray(work_state?.tasks) ? work_state.tasks : tasks;
  const activeIndex = state.rooms.findIndex(item => item.id === id);
  if (room && activeIndex >= 0 && room.revision >= state.rooms[activeIndex].revision) {
    state.rooms[activeIndex] = { ...state.rooms[activeIndex], ...room, activities, tasks: nextTasks, ...(work_state ? { work_state } : {}) };
  }
  const archivedIndex = (state.archivedRooms || []).findIndex(item => item.id === id);
  if (room && archivedIndex >= 0 && room.revision >= state.archivedRooms[archivedIndex].revision) {
    state.archivedRooms[archivedIndex] = { ...state.archivedRooms[archivedIndex], ...room, activities, tasks: nextTasks, ...(work_state ? { work_state } : {}) };
  }
}

const isProjectPlaybookRoom = room => Boolean(room && !directRoom(room) && !isSummonHubRoom(room) && room.id !== BOT_MAINTENANCE_ROOM_ID);

async function loadRoomMemory(id, { silent = false, force = false } = {}) {
  const room = roomById(id);
  if (!isProjectPlaybookRoom(room)) return;
  try {
    const res = await api(roomPath(id) + '/memory');
    if (ui.roomId !== id) return;
    const prev = ui.roomMemory?.roomId === id && ui.roomMemory.loaded ? ui.roomMemory : null;
    const hasUnsavedDraft = Boolean(prev && ui.roomMemoryDraft?.roomId === id && ui.roomMemoryDraft.content !== prev.content);
    if (!force && hasUnsavedDraft) {
      return;
    }
    ui.roomMemory = {
      roomId: id,
      content: String(res?.content || ''),
      updated_at: res?.updated_at || null,
      mtime_ms: Number(res?.mtime_ms) || 0,
      entry_count: Number(res?.entry_count) || 0,
      loaded: true,
    };
    const editingForm = $('#room-memory-form');
    const editingActive = editingForm && document.activeElement && editingForm.contains(document.activeElement);
    if (!editingActive && ui.roomMemoryDraft?.roomId === id && ui.roomMemoryDraft.content === ui.roomMemory.content) {
      ui.roomMemoryDraft = null;
    }
    if (!editingActive) scheduleRender();
  } catch (error) {
    if (!silent) toast(error?.message || '读取项目活规矩失败', true);
  }
}

async function loadRoomDetails(id) {
  if (!ui.detailOpen) return;
  const nav = ui.navigationSeq, tab = ui.detailTab, profile = ui.profileBotId;
  const current = () => nav === ui.navigationSeq && ui.detailOpen && tab === ui.detailTab && profile === ui.profileBotId;
  const room = roomById(id);
  if (!room) return;
  const roomRef = encodeURIComponent(id);
  const roomDetails = [];
  if (ui.detailOpen && !ui.profileBotId && isProjectPlaybookRoom(room)) {
    roomDetails.push(loadRoomMemory(id, { silent: true }));
  }
  if (ui.detailOpen && !ui.profileBotId && isSummonHubRoom(id)) {
    roomDetails.push(api('/api/summon/detail').then(detail => {
      if (ui.roomId !== id || !current()) return;
      ui.summonDetail = detail;
      if (detail?.proactive_settings) state.proactiveSettings = detail.proactive_settings;
    }).catch(() => {}));
    if (ui.hubShowWebhooks) {
      roomDetails.push(api(roomPath(id) + '/webhooks').then(res => {
        if (ui.roomId !== id || !current()) return;
        ui.roomWebhooks = Array.isArray(res?.items) ? res.items : [];
      }).catch(() => { if (ui.roomId === id && current()) ui.roomWebhooks = []; }));
    }
  } else if (ui.detailOpen && !ui.profileBotId && ui.detailTab === 'details') {
    roomDetails.push(readList('/api/wakeups').then(items => {
      if (ui.roomId !== id || !current()) return;
      ui.roomWakeups = items.filter(item => room.members.includes(item.bot_id) && (item.rule.room === id ||
        item.rule.scope?.kind === 'room' && item.rule.scope.id === id || item.rule.kind === 'event' && !item.rule.room &&
        (!item.rule.ref || item.rule.ref.kind !== 'room' || item.rule.ref.id === id)));
    }));
    roomDetails.push(api(roomPath(id) + '/webhooks').then(res => {
      if (ui.roomId !== id || !current()) return;
      ui.roomWebhooks = Array.isArray(res?.items) ? res.items : [];
    }).catch(() => { if (ui.roomId === id && current()) ui.roomWebhooks = []; }));
  }
  const detailBot = profileBot();
  if (ui.detailOpen && detailBot?.id) {
    const targetBotId = detailBot.id;
    const cacheKey = `${activeNodeId()}:${targetBotId}`;
    roomDetails.push(api('/api/bots/' + encodeURIComponent(targetBotId)).then(detail => {
      if (!ui.botDetails) ui.botDetails = new Map();
      if (detail?.id) ui.botDetails.set(cacheKey, detail);
    }).catch(() => {}));
  }
  if (ui.detailOpen && ui.detailTab === 'library') {
    const bot = profileBot();
    const scope = bot ? 'bot=' + encodeURIComponent(bot.id) : 'room=' + roomRef;
    roomDetails.push(readList('/api/files?' + scope).then(items => { if (ui.roomId === id && current()) ui.roomFiles = items; }));
  }
  if (ui.detailOpen && !ui.profileBotId && ui.detailTab === 'executions' && ui.roomHistoryPage?.id !== id) {
    roomDetails.push(loadRoomExecutionPage(id));
  }
  await Promise.all(roomDetails);
  if (ui.roomId === id && current()) scheduleRender();
}

async function loadOlderMessages() {
  const id = ui.roomId, baseline = ui.messageCache.get(id), generation = ui.historyGeneration;
  const before = baseline?.historyCursor;
  if (!before) return;
  const response = await api(roomPath(id) + '/messages?taskSync=1&cursor=' + encodeURIComponent(before));
  if (generation !== ui.historyGeneration) return;
  if (response.historyEpoch !== ui.historyEpoch || response.historyEpoch !== baseline.snapshot.historyEpoch) {
    scheduleRefresh();
    return;
  }
  const current = ui.messageCache.get(id);
  if (!current || !roomById(id) || current.historyCursor !== before) return;
  const seen = new Set(current.messages.map(message => message.id));
  const older = response.messages.filter(message => !seen.has(message.id));
  current.earlier = [...older, ...(current.earlier || [])]; current.messages = [...older, ...current.messages];
  current.historyCursor = response.cursor;
  if (ui.roomId === id) {
    ui.messages = current.messages; ui.historyCursor = current.historyCursor;
    render();
  }
}

async function restoreRoomMessages(id) {
  const generation = ui.historyGeneration;
  let cached = ui.messageCache.get(id);
  const nav = ui.navigationSeq;
  if (!cached && id) {
    const stored = await globalThis.SummonCache?.readRoom(id);
    if (stored && (stored.snapshot.historyEpoch ?? null) === ui.historyEpoch && generation === ui.historyGeneration)
      cached = ui.messageCache.get(id) || { ...stored, messages:stored.snapshot.messages, historyCursor:stored.snapshot.cursor };
  }
  if (ui.roomId !== id || generation !== ui.historyGeneration || nav !== ui.navigationSeq) return;
  cached = ui.messageCache.get(id) || cached;
  if (cached) ui.messageCache.set(id, cached);
  ui.messages = cached?.messages || []; ui.historyCursor = cached?.historyCursor; ui.messagesRoomId = cached ? id : null;
  ui.roomActivities = Array.isArray(cached?.snapshot.activities) ? cached.snapshot.activities : [];
  const cachedWs = cached?.snapshot?.work_state || roomById(id)?.work_state || null;
  ui.roomWorkState = cachedWs ? { ...cachedWs, _roomId: id } : null;
  ui.roomTasks = Array.isArray(cachedWs?.tasks) ? cachedWs.tasks : (Array.isArray(cached?.snapshot.tasks) ? cached.snapshot.tasks : (Array.isArray(roomById(id)?.tasks) ? roomById(id).tasks : []));
  ui.roomSuspendedRuns = cached?.snapshot.suspendedRuns || [];
  ui.roomDrawerMode = 'plan'; ui.roomHistoryPage = null; ui.workMenuOpen = false;
  ui.roomExecutions = Array.isArray(cachedWs?.live_executions) ? cachedWs.live_executions : (cached?.activeExecutions || []); ui.roomWakeups = []; ui.roomWebhooks = []; ui.roomFiles = [];
}

async function acceptHistoryEpoch(response, generation) {
  if (!Object.hasOwn(response || {}, 'historyEpoch') && !Object.hasOwn(response?.snapshot || {}, 'historyEpoch')) return true;
  const epoch = response.historyEpoch ?? response.snapshot?.historyEpoch ?? null;
  if (generation !== ui.historyGeneration) return false;
  if (ui.historyEpoch === undefined) { ui.historyEpoch = epoch; return true; }
  if (epoch === ui.historyEpoch) return true;
  if (ui.retiredHistoryEpochs.has(epoch)) { scheduleRefresh(); return false; }
  ui.retiredHistoryEpochs.add(ui.historyEpoch); ui.historyEpoch = epoch; ui.historyGeneration++;
  ui.messages = []; ui.roomActivities = []; ui.roomTasks = []; ui.roomWorkState = null; ui.workMenuOpen = false; ui.roomSuspendedRuns = []; ui.messagesRoomId = null;
  ui.roomHistoryPage = null; ui.roomExecutions = [];
  ui.messageCache.clear(); ui.stateSnapshot = null; ui.stateCursor = null;
  await globalThis.SummonCache?.resetHistory(epoch, clientSessionSnapshot());
  scheduleRoomRead();
  return true;
}

async function requestSyncedSnapshot(path, previous) {
  const cache = globalThis.SummonCache, cursor = previous?.cursor;
  const generation = ui.historyGeneration, nodeGeneration = ui.nodeGeneration;
  const room = path.endsWith('/messages');
  const query = new URLSearchParams();
  if (room) query.set('active', '1');
  if (cache) {
    query.set('sync', '1'); query.set('pages', '1');
    if (room) query.set('taskDeltas', '1');
    if (cursor) query.set('since', cursor);
  }
  const response = await api(path + (query.size ? '?' + query : ''), 'GET', undefined, { sync:true });
  if (nodeGeneration !== ui.nodeGeneration || !await acceptHistoryEpoch(response, generation) || nodeGeneration !== ui.nodeGeneration) return null;
  if (!response.sync) return { snapshot:response, cursor:null, activeExecutions:response.activeExecutions };
  try { return { snapshot:cache.applySync(previous?.snapshot, response), cursor:response.sync.cursor, activeExecutions:response.activeExecutions }; }
  catch (error) { if (!cursor) throw error; return requestSyncedSnapshot(path, null); }
}

function clientSessionSnapshot() {
  const attachments = Object.fromEntries(Object.entries(ui.draftAttachments).map(([id, items]) => [id, items.map(({ preview, ...item }) => item)]));
  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));
  return { nodeId:activeNodeId(), tasks:ui.draftTaskByRoom, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts:ui.drafts, targets:ui.draftTargets,
    references:ui.draftReferences, attachments, localMessages, replies:ui.draftReplies };
}

let sessionPersistTimer = 0;
function schedulePersistClientSession(delay = 500) {
  if (!ui.cacheReady || !globalThis.SummonCache) return;
  if (sessionPersistTimer) clearTimeout(sessionPersistTimer);
  sessionPersistTimer = setTimeout(() => {
    sessionPersistTimer = 0;
    persistClientSession();
  }, delay);
}
function persistClientSession() {
  if (sessionPersistTimer) { clearTimeout(sessionPersistTimer); sessionPersistTimer = 0; }
  if (!ui.cacheReady || !globalThis.SummonCache) return;
  const session = clientSessionSnapshot();
  const signature = JSON.stringify(session);
  if (signature !== ui.lastSessionSignature) {
    ui.lastSessionSignature = signature;
    ui.lastSessionWrite = globalThis.SummonCache.writeSession(session).then(written => {
      if (globalThis.SummonCache.status.persistent && written) return true;
      try {
        const attachments = Object.fromEntries(Object.entries(session.attachments).map(([id,items]) => [id,items.filter(item => item.status === 'ready')]));
        sessionStorage.setItem(updateDraftKey,JSON.stringify({ ...session,attachments,savedAt:Date.now() }));
        return true;
      } catch { return false; }
    });
  }
  return ui.lastSessionWrite;
}

function restoreClientSession(saved) {
  if (!saved) return;
  let owner = saved.nodeId;
  if (owner === undefined) {
    owner = activeNodeId();
    try { owner = localStorage.getItem('summon:hub:active-node:v1') ?? owner; } catch {}
  }
  if (owner === activeNodeId()) { ui.roomId = saved.roomId ?? ui.roomId; ui.mobileRoom = !!saved.mobileRoom; }
  const scoped = values => Object.fromEntries(Object.entries(values || {}).map(([key, value]) =>
    [key.startsWith('[') ? key : composerKey(key, owner), value]));
  ui.drafts = scoped(saved.drafts); ui.draftTargets = scoped(saved.targets); ui.draftReferences = scoped(saved.references);
  ui.draftReplies = scoped(saved.replies); ui.draftTaskByRoom = scoped(saved.tasks);
  for (const [key, entries] of Object.entries(scoped(saved.attachments))) {
    ui.draftAttachments[key] = entries.filter(entry => entry.status === 'ready' && attachmentUrl(entry.attachment) || entry.file instanceof File)
      .map(entry => ['ready','staged'].includes(entry.status) ? entry : { ...entry, status:'error', error:'上传尚未确认，可重试' });
  }
  for (const [key, entries] of Object.entries(scoped(saved.localMessages))) for (const entry of entries) {
    const [nodeId, roomId] = JSON.parse(key);
    if (typeof entry?.clientId !== 'string' || !entry.payload || !entry.message) continue;
    let payload = entry.payload;
    if (typeof payload.content === 'string') {
      const { content, toBotId, replyTo, attachments = [] } = payload;
      payload = { text:content, mentions:toBotId ? [toBotId] : [], reply_to:replyTo ? { kind:'event', id:replyTo } : undefined,
        attachments:attachments.map(item => ({ kind:'file', id:item.id })) };
    }
    (ui.localMessages[key] ||= {})[entry.clientId] = { ...entry, nodeId,roomId,payload,
      status:['rejected','saved'].includes(entry.status) ? entry.status : 'unconfirmed',
      error:entry.status === 'saved' ? '' : entry.error || '尚未确认消息是否保存' };
  }
  for (const [roomId,previous] of Object.entries(saved.outbound || {})) {
    if (typeof previous?.id !== 'string' || ui.localMessages[composerKey(roomId, owner)]?.[previous.id]) continue;
    let original;
    try { original = JSON.parse(previous.signature); } catch { continue; }
    if (typeof original?.content !== 'string') continue;
    const drafts = (ui.draftAttachments[composerKey(roomId, owner)] || []).map(item => item.attachment).filter(Boolean);
    const attachments = (original.attachments || []).map(item => drafts.find(file => file.id === item.id) || item);
    const payload = { text:original.content, mentions:original.toBotId ? [original.toBotId] : [],
      attachments:attachments.map(item => ({ kind:'file',id:item.id })), ...(original.replyTo ? { reply_to:messageRef(original.replyTo) } : {}) };
    const message = { id:'local-' + previous.id, clientId:previous.id, roomId, content:payload.text, mentions:payload.mentions, attachments,
      replyTo:payload.reply_to?.id, senderId:'user', createdAt:new Date(saved.savedAt || Date.now()).toISOString() };
    (ui.localMessages[composerKey(roomId, owner)] ||= {})[previous.id] = { roomId,nodeId:owner,clientId:previous.id,payload,message,status:'unconfirmed',error:'尚未确认消息是否保存' };
  }
}

async function restoreCachedState() {
  const cache = globalThis.SummonCache, generation = ui.nodeGeneration;
  try {
    await cache?.ready();
    const [cached, session] = await Promise.all([cache?.readState(), cache?.readSession()]);
    let savedUpdateSession;
    try { savedUpdateSession = JSON.parse(sessionStorage.getItem(updateDraftKey) || localStorage.getItem(updateDraftKey) || 'null'); } catch {}
    if (generation === ui.nodeGeneration && cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;
    restoreClientSession(session);
    if (savedUpdateSession) restoreClientSession({ ...session, ...savedUpdateSession, attachments: { ...session?.attachments, ...savedUpdateSession.attachments } });
    if (generation === ui.nodeGeneration && cached) {
      ui.stateSnapshot = cached.snapshot; ui.stateCursor = cached.cursor;
      Object.assign(state, cached.snapshot, { rooms:[...cached.snapshot.rooms], archivedRooms:[...(cached.snapshot.archivedRooms || [])] });
      if (state.uiPreferences) applyServerUiPreferences(state.uiPreferences);
      globalThis.SummonModels.sync(state.modelSettings);
      globalThis.SummonModels.syncEngines?.(state.engines);
      if (state.hostExperience) globalThis.SummonModels.syncHostExperience?.(state.hostExperience);
      if (!ui.creatingRoom && (!roomById(ui.roomId) || directRoom(roomById(ui.roomId)))) {
        ui.roomId = defaultGroupRoom()?.id ?? null;
        if (!ui.roomId) ui.creatingRoom = true;
      }
      await restoreRoomMessages(ui.roomId);
      ui.loading = false;
    }
  } catch { /* Initial network synchronization can recover. */ }
  finally {
    ui.cacheReady = true;
    const saved = await persistClientSession();
    if (saved && cache?.status.persistent) {
      try { sessionStorage.removeItem(updateDraftKey); localStorage.removeItem(updateDraftKey); } catch {}
    }
    if (!ui.loading) render();
  }
}

async function navigate(view) {
  if (view === 'models') return openSettingsModal('models');
  if (view === 'wakeups') return openSettingsModal('wakeups');
  if (view === 'connections') return openSettingsModal('connection');
  if (!['chat', 'overview', 'usage'].includes(view)) view = 'chat';
  ui.navigationSeq++; ui.menu = null; ui.view = view; location.hash = view;
  if (view !== 'chat') { ui.creatingRoom = false; ui.lastPanelView = view; }
  if (view === 'chat' && !ui.creatingRoom) await restoreRoomMessages(ui.roomId);
  render();
  await loadCurrent();
  render();
}

function setListPage(kind, page, append = false) {
  const pages = ui.listPages ||= {};
  const current = pages[kind];
  const key = item => item.execution_ref ? refKey(item.execution_ref) : item.id;
  if (append) {
    const unique = new Map([...state[kind], ...page.items].map(item => [key(item), item]));
    state[kind] = [...unique.values()];
    pages[kind] = { ...current, ...page, extended:true,
      next_cursor:page.next_cursor === current.next_cursor ? null : page.next_cursor };
    return;
  }
  const firstItems = new Set(page.items.map(key));
  if (current?.extended && current.firstCursor === page.next_cursor) {
    const retained = state[kind].filter(item => !current.firstItems.has(key(item)) && !firstItems.has(key(item)));
    state[kind] = [...page.items, ...retained];
    pages[kind] = { ...current, firstItems };
  } else {
    state[kind] = page.items;
    pages[kind] = { ...page, firstItems, firstCursor:page.next_cursor };
  }
}

async function readList(endpoint, firstPage) {
  const nodeId = activeNodeId(), generation = ui.nodeGeneration;
  let cursor;
  const items = [], visited = new Set();
  do {
    if (visited.has(cursor)) { console.warn('服务返回了重复的分页游标', endpoint.split('?')[0]); break; }
    visited.add(cursor);
    const query = cursor ? (endpoint.includes('?') ? '&cursor=' : '?cursor=') + encodeURIComponent(cursor) : '';
    const page = firstPage ?? await api(endpoint + query, 'GET', undefined, { nodeId });
    if (generation !== ui.nodeGeneration) throw new DOMException('已切换电脑', 'AbortError');
    firstPage = undefined;
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

function groupRooms() {
  return state.rooms.filter(room => !directRoom(room) && room.members.includes('user'));
}

function defaultGroupRoom() {
  const groups = groupRooms().sort(recentConversations);
  return groups.find(room => room.id === SUMMON_HUB_ROOM_ID)
    || groups.find(room => room.id !== BOT_MAINTENANCE_ROOM_ID)
    || groups[0]
    || null;
}

function eggBotMember() {
  return state.bots.find(bot => bot.role_id === 'eggbot' && bot.enabled)
    || state.bots.find(bot => bot.role_id === 'eggbot')
    || null;
}

async function openNewGroupDraft() {
  ui.navigationSeq++;
  ui.creatingRoom = true;
  ui.view = 'chat';
  ui.mobileRoom = true;
  ui.menu = null;
  ui.detailOpen = false;
  ui.profileBotId = null;
  ui.avatarEditing = false;
  ui.openRoomExecution = null;
  location.hash = 'chat';
  if ((!Array.isArray(state.workspaces) || !state.workspaces.length) && ui.protocolReady) {
    void readList('/api/workspaces').then(list => {
      if (Array.isArray(list)) {
        state.workspaces = list;
        if (ui.creatingRoom) render();
      }
    }).catch(() => {});
  }
  render();
  if (!matchMedia('(pointer: coarse)').matches) $('#message-input')?.focus();
}

async function submitDraftGroupMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || !ui.protocolReady || ui.creatingRoomBusy) return;
  ui.creatingRoomBusy = true;
  render();
  const generation = ui.nodeGeneration;
  const workspace = ui.draftWorkspaceId || '';
  try {
    const room = await api('/api/rooms', 'POST', {
      members: [],
      mode: 'group',
      auto_title: true,
      skip_welcome: true,
      ...(workspace ? { workspace } : {}),
    });
    if (generation !== ui.nodeGeneration) return;
    const latestBots = await readList('/api/bots').catch(() => null);
    if (generation !== ui.nodeGeneration) return;
    if (latestBots) state.bots = latestBots;
    if (!state.rooms.some(item => item.id === room.id)) state.rooms.push(room);
    ui.creatingRoom = false;
    ui.creatingRoomBusy = false;
    ui.draftWorkspaceId = '';
    ui.drafts[composerKey(DRAFT_ROOM_ID)] = '';
    ui.navigationSeq++;
    ui.roomId = room.id;
    ui.view = 'chat';
    ui.mobileRoom = true;
    ui.menu = null;
    ui.detailOpen = false;
    ui.profileBotId = null;
    ui.avatarEditing = false;
    ui.messagesRoomId = room.id;
    ui.messages = [];
    ui.historyCursor = null;
    ui.roomSuspendedRuns = [];
    ui.roomActivities = [];
    ui.roomTasks = [];
    ui.roomDrawerMode = 'plan';
    ui.openRoomExecution = null;
    ui.activityTickerIndex = 0;
    location.hash = 'chat';
    const leadId = (room.lead_bot_id && room.members.includes(room.lead_bot_id))
      ? room.lead_bot_id
      : (room.members || []).map(botById).find(b => b?.role_id === 'group-lead' && b.enabled)?.id || null;
    const lead = leadId ? botById(leadId) : null;
    const mentions = leadId && (!lead || lead.enabled) ? [leadId] : [];
    const entry = queueLocalMessage(room.id, { text, mentions, references: [], attachments: [] }, []);
    await sendLocalMessage(entry, true);
    await loadCurrent();
    render();
  } catch (error) {
    if (generation !== ui.nodeGeneration) return;
    ui.creatingRoomBusy = false;
    ui.drafts[composerKey(DRAFT_ROOM_ID)] = text;
    render();
    throw error;
  }
}

function resetNodeView(nodeId) {
  ui.nodeGeneration++; ui.historyGeneration++; ui.navigationSeq++;
  ui.historyEpoch = undefined; ui.retiredHistoryEpochs.clear();
  ui.stateSnapshot = null; ui.stateCursor = null; ui.messageCache.clear(); ui.roomReads = new Map(); ui.roomHistoryPage = null;
  ui.messagesRoomId = null; ui.messages = []; ui.historyCursor = null; ui.listPages = {};
  ui.roomTasks = []; ui.roomWorkState = null; ui.roomStopEpochByRoom = {}; ui.workMenuOpen = false; ui.roomActivities = []; ui.roomSuspendedRuns = []; ui.roomExecutions = [];
  ui.roomWakeups = []; ui.roomWebhooks = []; ui.roomFiles = [];
  ui.optimisticRoomWork = {}; ui.roomWorkEpoch = {}; ui.protocolReady = false; ui.draftWorkspaceId = '';
  ui.creatingRoomBusy = false;
  window.SummonSecretInput?.close();
  const snap = window.SummonHub?.state.nodeSnapshots.get(nodeId);
  state.rooms = snap?.rooms || []; state.archivedRooms = snap?.archivedRooms || []; state.bots = snap?.bots || [];
  state.workspaces = []; state.executions = []; state.files = []; state.wakeups = []; state.archivedBots = [];
  state.engines = []; state.roles = []; state.connections = []; state.userProfile = null; state.modelSettings = null;
  state.hostProfile = { content: '', updated_at: null, loaded: false };
  state.proactiveSettings = null; state.fieldSummary = { active_tensions: 0, open_ideas: 0 }; state.fieldOverview = null;
  globalThis.SummonUsage?.changeNode();
}

async function selectRoom(id, nodeId = null, { highlightMessageId = null } = {}) {
  if (!id) return;
  const hub = window.SummonHub;
  const focusHighlightedMessage = () => {
    if (!highlightMessageId) return;
    requestAnimationFrame(() => {
      const anchor = $('.messages [data-message-id="' + CSS.escape(highlightMessageId) + '"]');
      if (anchor) {
        anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
        anchor.classList.add('is-flash-highlight');
        setTimeout(() => anchor.classList.remove('is-flash-highlight'), 1600);
      }
    });
  };
  if (nodeId && hub && nodeId !== hub.state.activeNodeId) {
    const switched = await hub.switchNode(nodeId, { refresh: false });
    if (!switched || nodeId !== hub.state.activeNodeId) return;
    resetNodeView(nodeId);
    ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;
    ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;
    ui.roomSuspendedRuns = []; ui.roomActivities = []; ui.roomTasks = []; ui.roomWorkState = null; ui.workMenuOpen = false; ui.roomDrawerMode = 'plan'; ui.openRoomExecution = null; ui.activityTickerIndex = 0;
    location.hash = 'chat';
    render();
    await refresh(true);
    recordRoomOpenedPresence(id);
    focusHighlightedMessage();
    return;
  }
  ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;
  ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;
  const targetWs = roomById(id)?.work_state || null;
  ui.roomSuspendedRuns = []; ui.roomActivities = []; ui.roomWorkState = targetWs ? { ...targetWs, _roomId: id } : null; ui.roomTasks = Array.isArray(targetWs?.tasks) ? targetWs.tasks : (Array.isArray(roomById(id)?.tasks) ? roomById(id).tasks : []); ui.roomDrawerMode = 'plan';
  ui.openRoomExecution = null; ui.workMenuOpen = false; ui.activityTickerIndex = 0;
  location.hash = 'chat';
  recordRoomOpenedPresence(id);
  const fresh = ui.protocolReady ? loadRoomMessages(id) : null;
  await restoreRoomMessages(id);
  render();
  await fresh;
  render();
  focusHighlightedMessage();
}

function isBuiltinGroupBot(bot) {
  return bot?.role_id === 'eggbot';
}

function memberChoices(selected = [], { excludeBuiltin = false, legend = 'Bot 成员' } = {}) {
  const list = excludeBuiltin ? state.bots.filter(bot => !isBuiltinGroupBot(bot)) : state.bots;
  if (!list.length) return '';
  return `<fieldset class="form-field member-options"><legend>${esc(legend)}</legend>${list.map(bot => {
    const roleTag = bot.role_id === 'group-lead' ? '主控' : bot.role_id === 'eggbot' ? '团队孵化' : '';
    return `<label class="member-choice">${avatar(bot.id,32)}
    <span>${esc(bot.name)}${roleTag ? ` <em class="member-role-badge">${esc(roleTag)}</em>` : ''}</span><input type="checkbox" name="members" value="${esc(bot.id)}" ${selected.includes(bot.id) ? 'checked' : ''}></label>`;
  }).join('')}</fieldset>`;
}

async function roomWorkspaceField(current) {
  const choices = (await readList('/api/workspaces')).filter(item => item.write !== false || item.id === current);
  return selectField('群项目目录', 'workspace', [{ value:'', label:'未绑定' },
    ...choices.map(item => ({ value:item.id, label:item.name + ' · ' + item.path }))],current || '');
}

async function openRoomEdit() {
  const room = roomById(ui.roomId);
  if (!room || isArchivedRoom(room)) return;
  const old = room.members.filter(id => id !== 'user');
  const workspaceField = room.mode === 'group' ? await roomWorkspaceField(room.workspace?.id) : '';
  const currentPolicy = roomInitiativePolicy(room);
  const currentPres = roomPresentation(room);
  const policyField = selectField('主动探索与提醒策略', 'initiative_policy', [
    { value: 'important_only', label: '重要变化（默认 · 按需探索，仅提示重要变化）' },
    { value: 'ambient', label: '自然间隙（按需探索，在自然间隙提示）' },
    { value: 'off', label: '关闭探索（关闭隐式探索与提醒，保留显式任务与定时职责）' },
  ], currentPolicy, '控制是否探索及何时主动提醒；不会自动授予执行权限。');
  const presField = selectField('界面展示方式', 'room_presentation', [
    { value: 'work', label: '工作模式（保留任务栏，只引入当前问题需要的材料）' },
    { value: 'companion', label: '随身陪伴（可带入获准近况，折叠任务栏，保留确认与撤销入口）' },
  ], currentPres, '仅控制界面展示与近况带入，切换展示方式不会打开已关闭的探索。');
  openModal('编辑会话', '', field('会话名称', 'title', room.name, { placeholder:'留空保留原名称' }) + workspaceField + policyField + presField + memberChoices(old), async data => {
    const selected = data.getAll('members'), previous = old.filter(id => botById(id)), title = data.get('title').trim();
    const nextPolicy = String(data.get('initiative_policy') || currentPolicy);
    const nextPres = String(data.get('room_presentation') || currentPres);
    await api(roomPath(room.id), 'PATCH', { revision:room.revision, ...(title && title !== room.name ? { title } : {}),
      ...(workspaceField && data.get('workspace') !== (room.workspace?.id || '') ? {workspace:data.get('workspace') || null} : {}),
      ...(nextPolicy !== currentPolicy ? { initiative_policy: nextPolicy } : {}),
      ...(nextPres !== currentPres ? { room_presentation: nextPres } : {}),
      add_members:selected.filter(id => !old.includes(id)), remove_members:previous.filter(id => !selected.includes(id)) });
  });
}

function archiveRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room?.archivable || isArchivedRoom(room)) return;
  const activeTasks = (room.tasks || []).filter(t => ['active', 'waiting'].includes(t.status)).length;
  const liveSessions = room.id === ui.roomId
    ? (ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).length
    : 0;
  const warnHtml = (activeTasks || liveSessions)
    ? `<p class="modal-danger-note">注意：当前群内仍有${activeTasks ? ` ${activeTasks} 个未结束任务` : ''}${activeTasks && liveSessions ? '、' : ''}${liveSessions ? ` ${liveSessions} 个运行中会话` : ''}，归档将立即中止这些执行并暂停所有 Bot 自动唤醒。</p>`
    : '';
  openModal(
    '确认归档群聊',
    room.name,
    `${warnHtml}<p>归档后群聊会收进「归档群助手」，Bot 自动唤醒立即暂停；历史消息与资料全部保留，随时可移出归档继续聊天。</p>`,
    async () => {
      await api(roomPath(room.id) + '/archive', 'POST', { revision: room.revision });
      const key = `room:${room.id}`;
      if (homeOrg.pinnedKeys.includes(key)) {
        homeOrg.pinnedKeys = homeOrg.pinnedKeys.filter(k => k !== key);
        saveHomeOrg();
      }
      const wasSelected = ui.roomId === room.id;
      await refresh();
      if (wasSelected && !ui.archiveDrawerOpen) {
        const next = defaultGroupRoom();
        ui.detailOpen = false;
        ui.profileBotId = null;
        if (next) await selectRoom(next.id);
        else { ui.roomId = null; ui.creatingRoom = true; render(); }
      }
      toast(`已将「${room.name}」收进归档群助手`);
    },
    '确认归档',
  );
}

async function restoreRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room || !isArchivedRoom(room)) return;
  await api(roomPath(room.id) + '/restore', 'POST', { revision: room.revision });
  await refresh();
  if (!(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
  toast(`已将「${room.name}」移出归档`);
  render();
}

function stopCurrentRoom() {
  const room = roomById(ui.roomId);
  if (!room) return;
  const ws = currentRoomWorkState(room);
  const wakeupsCount = ws?.active_wakeups?.length || 0;
  const wakeupOption = wakeupsCount
    ? `<label class="modal-check-row"><input type="checkbox" id="stop-room-pause-wakeups" checked /><span>同时关闭 ${wakeupsCount} 条定时提醒</span></label>`
    : '';
  openModal(
    '停止本群全部工作？',
    room.name,
    `<p>将立刻中止运行中的对话和进程，已保存文件不受影响。</p>${wakeupOption}`,
    async () => {
      const pauseWakeups = $('#stop-room-pause-wakeups') ? Boolean($('#stop-room-pause-wakeups').checked) : true;
      delete ui.optimisticRoomWork[room.id];
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
      const result = await api(roomPath(room.id) + '/stop', 'POST', { pause_wakeups: pauseWakeups });
      if (result?.work_state) {
        applyRoomWorkState(room.id, result.work_state);
      }
      render();
      const pausedCount = result?.paused_wakeups?.length || 0;
      toast(pausedCount ? `已全部停止，并关闭 ${pausedCount} 条定时提醒` : '已全部停止');
    },
    '停止',
  );
}

function archiveBotConfirm(bot) {
  if (!bot) return;
  openModal('归档 Bot', bot.name, '<p>归档后将自动移出所有群聊、打断其非共享在途执行，并从常用列表中隐藏。历史消息与私有文件仍对你只读保留，可随时恢复。</p>', async () => {
    await api('/api/bots/' + encodeURIComponent(bot.id) + '/archive', 'POST', { revision: bot.revision });
    if (ui.profileBotId === bot.id) ui.profileBotId = null;
  }, '确认归档');
}

function deleteBotConfirm(bot) {
  if (!bot) return;
  openModal('彻底删除 Bot', bot.name, '<p>将永久删除该自定义 Bot 的配置与订阅，并清理其未完成任务。历史群消息仍保留发送者名称快照。</p>', async () => {
    await api('/api/bots/' + encodeURIComponent(bot.id), 'DELETE', { revision: bot.revision });
    if (ui.profileBotId === bot.id) ui.profileBotId = null;
  }, '彻底删除');
}

function deleteGroup() {
  const room = roomById(ui.roomId);
  if (!room?.deletable) return;
  openModal('删除群聊', room.name, '<p>删除后，所有成员都无法再打开这个群聊；群内已保存的平台文件仍可在“资料”页中只读下载。</p>', async () => {
    await api(roomPath(room.id), 'DELETE', { revision:room.revision });
    ui.detailOpen = false;
  }, '删除群聊');
}

function formatBotModelSummary(bot) {
  const m = bot?.model;
  const eff = bot?.effective_models;
  const modeText = !m ? '未绑定模型' : m.mode === 'follow_default' ? '跟随默认用途表' : m.mode === 'follow_connection' ? '固定连接 · 用途跟表' : '显式固定';
  if (!eff?.conversation) return modeText;
  const fmt = item => item ? `${item.id}${item.thinking_level ? ` (${item.thinking_level})` : ''}` : '—';
  return `${modeText} · ① ${fmt(eff.fast_read)} · ② ${fmt(eff.conversation)} · ③ ${fmt(eff.pi_session)}`;
}

async function openBotEdit(bot) {
  if (!bot) return;
  const model = bot.model && typeof bot.model === 'object' ? bot.model : null;
  const initialMode = !model ? 'none' : model.mode === 'follow_default' ? 'follow_default' : model.mode === 'follow_connection' ? 'follow_connection' : 'custom';
  const path = '/api/bots/' + encodeURIComponent(bot.id);
  const settings = await api('/api/model-settings').catch(() => ({ connections:[] }));
  const currentId = model?.connection_id || settings.activeId || settings.connections[0]?.id || '';
  const connOptions = settings.connections.map(item => ({ value:item.id, label:`${item.name || item.id}${item.active ? '（默认）' : ''}` }));
  if (currentId && !connOptions.some(item => item.value === currentId)) connOptions.push({ value:currentId, label:currentId + ' · 当前绑定' });
  const optionalConnOptions = [{ value:'', label:'沿用主连接' }, ...connOptions];
  const role = bot.role_id || '';
  const catalogRoles = (state.roles || []).map(item => ({ value: item.id, label: `${item.name} (${item.id})` }));
  const roles = [{ value:'', label:'未指定内置角色' }, ...(catalogRoles.length ? catalogRoles : [
    { value:'default', label:'默认成员 (default)' },
    { value:'group-lead', label:'群主控 (group-lead)' },
    { value:'eggbot', label:'EggBot (eggbot)' },
  ])];
  if (role && !roles.some(item => item.value === role)) roles.push({ value:role, label:role });
  const modes = [
    { value:'follow_default', label:'跟随全局默认用途表（推荐）' },
    { value:'follow_connection', label:'固定连接，用途跟表' },
    { value:'custom', label:'显式固定 / 按用途覆盖' },
    { value:'none', label:'未绑定模型' },
  ];
  const fastOv = model?.purposes?.fast_read || {};
  const piOv = model?.purposes?.pi_session || {};
  const purposeOverridesHtml = `<details class="models-advanced" data-model-custom><summary>按用途单独覆盖（可选，如 ① 快读指定其他连接）</summary>
    <p class="form-help">① 快读（留空沿用主配置）</p>
    ${selectField('快读连接','fast_connection_id',optionalConnOptions,fastOv.connection_id || '')}
    ${field('快读模型','fast_model_id',fastOv.id || '',{ placeholder:'留空沿用连接/主模型' })}
    ${field('快读思考档','fast_thinking_level',fastOv.thinking_level ?? '',{ placeholder:'例如 off',list:'bot-all-thinking-levels' })}
    <p class="form-help">③ 独立 Pi（留空沿用主配置）</p>
    ${selectField('Pi 连接','pi_connection_id',optionalConnOptions,piOv.connection_id || '')}
    ${field('Pi 模型','pi_model_id',piOv.id || '',{ placeholder:'留空沿用连接/主模型' })}
    ${field('Pi 思考档','pi_thinking_level',piOv.thinking_level ?? '',{ placeholder:'例如 high / max',list:'bot-all-thinking-levels' })}
  </details>`;
  openModal('编辑 Bot', '', field('名称','name',bot.name,{ required:true }) + field('行为指令','instructions',bot.instructions || '',{ type:'textarea',rows:5 }) +
    field('团队公开职责','public_duty',bot.public_duty || '') +
    selectField('内置职责','role_id',roles,role) +
    selectField('模型策略','model_mode',modes,initialMode) +
    `<p class="form-help" data-bot-model-effective>${esc(formatBotModelSummary(bot))}</p>` +
    `<div data-model-conn>${selectField('模型连接','connection_id',connOptions.length ? connOptions : [{ value:'',label:'暂无可用连接' }],currentId)}</div>` +
    `<div data-model-custom>${field('模型名称','model_id',model?.id || '',{ placeholder:'留空使用连接配置' })}${field('推理强度','thinking_level',model?.thinking_level || '',{ placeholder:'留空继承连接',list:'bot-thinking-levels' })}</div>` +
    purposeOverridesHtml +
    '<datalist id="bot-thinking-levels"></datalist><datalist id="bot-all-thinking-levels">' +
    ['off','minimal','low','medium','high','xhigh','max'].map(v => `<option value="${v}"></option>`).join('') +
    '</datalist>', async data => {
    const mode = data.get('model_mode');
    const connection_id = data.get('connection_id');
    const id = data.get('model_id').trim(), thinking_level = data.get('thinking_level').trim();
    let binding = null;
    if (mode === 'follow_default') binding = { mode:'follow_default' };
    else if (mode === 'follow_connection') {
      if (!connection_id) throw new Error('请选择一个模型连接');
      binding = { mode:'follow_connection', connection_id };
    } else if (mode === 'custom') {
      if (!connection_id) throw new Error('请选择一个模型连接');
      const purposes = {};
      const readOv = prefix => {
        const cid = data.get(prefix + '_connection_id').trim();
        const mid = data.get(prefix + '_model_id').trim();
        const tl = data.get(prefix + '_thinking_level').trim();
        if (!cid && !mid && !tl) return null;
        return { ...(cid ? { connection_id:cid } : {}), ...(mid ? { id:mid } : {}), ...(tl ? { thinking_level:tl } : {}) };
      };
      const f = readOv('fast'), p = readOv('pi');
      if (f) purposes.fast_read = f;
      if (p) purposes.pi_session = p;
      binding = { mode:'custom', connection_id, ...(id ? { id } : {}), thinking_level:thinking_level || null,
        ...(Object.keys(purposes).length ? { purposes } : {}) };
    }
    const sameBinding = JSON.stringify(bot.model ?? null) === JSON.stringify(binding ?? null);
    await api(path, 'PATCH', {
      revision:bot.revision, name:data.get('name').trim(), instructions:data.get('instructions'), ...(sameBinding ? {} : { model:binding }),
      ...(data.get('public_duty').trim() !== (bot.public_duty || '') ? {public_duty:data.get('public_duty').trim()} : {}),
      ...(data.get('role_id') !== role ? { role_id:data.get('role_id') || null } : {}),
    });
  });
  const form = $('#modal-form'), levels = $('#bot-thinking-levels', form);
  const updateVisibility = () => {
    const mode = form.elements.model_mode.value;
    for (const el of $$('[data-model-conn]', form)) el.hidden = !['follow_connection','custom'].includes(mode);
    for (const el of $$('[data-model-custom]', form)) el.hidden = mode !== 'custom';
  };
  const updateLevels = () => {
    const entry = settings.connections.find(item => item.id === form.elements.connection_id.value);
    const known = !form.elements.model_id.value.trim() || form.elements.model_id.value.trim() === entry?.model;
    const values = globalThis.SummonModels.thinkingChoices(known ? entry?.thinkingLevels : undefined, form.elements.thinking_level.value);
    levels.replaceChildren(...values.map(value => new Option(value === 'off' ? '关闭思考' : value, value)));
  };
  form.elements.model_mode.addEventListener('change', updateVisibility);
  form.elements.connection_id.addEventListener('change', updateLevels);
  form.elements.model_id.addEventListener('input', updateLevels);
  updateVisibility();
  updateLevels();
}

function editWorkspace(item) {
  const canPick = Boolean(window.SummonDesktop?.pickDirectory);
  const body = field('目录名称','name',item?.name || '',{ required:true }) + field('绝对路径','path',item?.path || '',{ required:true,placeholder:'D:/projects/example' }) +
    (canPick ? '<div style="margin:-4px 0 8px"><button type="button" class="secondary-button small-button" data-action="pick-workspace-dir">选择本地文件夹…</button></div>' : '') +
    `<label class="checkbox-line"><input type="checkbox" name="write" ${item ? (item.write === true ? 'checked' : '') : 'checked'}>允许执行器写入</label>`;
  openModal(item ? '编辑执行目录' : '登记执行目录','',body,async data => {
    await api('/api/workspaces' + (item ? '/' + encodeURIComponent(item.id) : ''),item ? 'PATCH' : 'POST',{
      name:data.get('name').trim(),path:data.get('path').trim(),write:data.has('write'),...(item ? { revision:item.revision } : {}),
    });
  });
}

async function checkWorkEngine(engineId) {
  if (!engineId) return;
  const result = await api(`/api/engines/${encodeURIComponent(engineId)}/check`, 'POST', { wake: true });
  ui.returnToSettingsTab = null;
  const modal = $('#modal');
  if (modal?.open) await closeModal(modal);
  toast(`已通知 Summon 主控自检「${result?.engine?.name || engineId}」`);
  if (result?.room_id) {
    ui.view = 'chat';
    ui.roomId = result.room_id;
    await loadCurrent();
    render();
  }
}

async function openEngineFileModal(engineId, relPath) {
  const engine = (state.engines || []).find(item => item.id === engineId);
  const file = await api(`/api/engines/${encodeURIComponent(engineId)}/file?path=${encodeURIComponent(relPath)}`);
  const title = `${engine?.name || engineId} · ${relPath}`;
  openModal(title, '', `<p class="subtle" style="margin:0 0 8px">${esc(relPath)}</p>` +
    field('文件内容', 'content', file.content || '', { type: 'textarea', rows: 14 }), async data => {
    await api(`/api/engines/${encodeURIComponent(engineId)}/file`, 'PUT', { path: relPath, content: data.get('content') });
    toast(`已保存 ${relPath}`);
  });
}

async function openEngineFilesModal(engineId) {
  const engine = await api(`/api/engines/${encodeURIComponent(engineId)}`);
  const files = Array.isArray(engine.files) ? engine.files : [];
  const metaHtml = `<p class="subtle" style="margin:0 0 10px;font-size:12.5px">CLI：<code>${esc(engine.command || '—')}</code>${engine.detected_path ? `（${esc(engine.detected_path)}）` : '（未检测到）'}</p>`;
  const rows = files.map(file => `<div class="pin-row">
    <button type="button" class="profile-record record-button" data-action="open-engine-file" data-engine-id="${esc(engine.id)}" data-path="${esc(file.path)}">
      <strong>${esc(file.path)}</strong><small>${Math.max(1, Math.round((file.size || 0) / 1024 * 10) / 10)} KB</small>
    </button></div>`).join('');
  openModal(`工作引擎文件 · ${engine.name || engine.id}`, engine.summary || '', metaHtml + (rows || '<p class="panel-empty">暂无文件</p>'));
}

async function openBotFolderFileModal(botId, relPath = null) {
  const bot = botById(botId) || (state.archivedBots || []).find(item => item.id === botId);
  if (!bot) return;
  let initialContent = '';
  if (relPath) {
    const file = await api(`/api/bots/${encodeURIComponent(botId)}/file?path=${encodeURIComponent(relPath)}`);
    initialContent = file.content || '';
  }
  const title = relPath ? `${bot.name} · ${relPath}` : `新增 Bot 文件 · ${bot.name}`;
  const pathField = relPath
    ? `<p class="subtle" style="margin:0 0 8px">${esc(relPath)}</p>`
    : field('文件路径（相对 Bot 目录）', 'path', 'skills/', { required: true, placeholder: '例如 skills/guide.md 或 scripts/run.mjs' });
  openModal(title, '', pathField + field('文件内容', 'content', initialContent, { type: 'textarea', rows: 14 }), async data => {
    const targetPath = relPath || data.get('path').trim();
    await api(`/api/bots/${encodeURIComponent(botId)}/file`, 'PUT', { path: targetPath, content: data.get('content') });
    ui.botDetails?.delete(`${activeNodeId()}:${botId}`);
    toast(`已保存 ${targetPath}`);
  });
}

function renderBotFolderSection(bot) {
  if (!bot) return '';
  const detail = ui.botDetails?.get(`${activeNodeId()}:${bot.id}`);
  const files = Array.isArray(bot.folder_files) ? bot.folder_files : (Array.isArray(detail?.folder_files) ? detail.folder_files : []);
  const rows = files.map(file => `<div class="pin-row">
    <button type="button" class="profile-record record-button" data-action="open-bot-folder-file" data-bot-id="${esc(bot.id)}" data-path="${esc(file.path)}">
      <strong>${esc(file.path)}</strong><small>${Math.max(1, Math.round((file.size || 0) / 1024 * 10) / 10)} KB</small>
    </button></div>`).join('');
  return `<div class="profile-section-heading" style="margin-top:14px"><span>Bot 目录文件（skills / scripts / memory）</span>
    ${!bot.archived_at ? `<button type="button" class="icon-button" data-action="new-bot-folder-file" data-bot-id="${esc(bot.id)}" aria-label="新增 Bot 文件">${icon('plus', 18)}</button>` : ''}</div>
    ${rows || '<p class="panel-empty">暂无目录文件</p>'}`;
}

async function openFileEdit(before, space) {
  let content = before?.content ?? '';
  for (let cursor = before?.next_cursor; cursor;) {
    const query = new URLSearchParams({ cursor, revision: String(before.revision) });
    const page = await api(filePath(before.id) + '?' + query);
    if (page.revision !== before.revision || typeof page.content !== 'string') throw new Error('未能读取完整资料，请重新打开后编辑。');
    content += page.content;
    cursor = page.next_cursor;
  }
  const spaces = [...state.rooms.map(room => ({ value:refKey(room.ref), label:room.name })),
    ...state.bots.map(bot => ({ value:refKey({ kind:'bot', id:bot.id }), label:bot.name + ' 的私有资料' }))];
  const scope = before?.space ?? space ?? (ui.roomId ? roomRef(ui.roomId) : null);
  if (!before && !spaces.length) { toast('先创建会话或 Bot。'); return; }
  openModal(before ? '编辑资料' : '新增资料', '', (before ? '' : selectField('资料空间','space',spaces,refKey(scope))) +
    (before ? `<p>${esc(before.path)}</p>` : field('文件路径','path','',{ required:true, placeholder:'例如 notes.md' })) +
    field('正文','content',content,{ type:'textarea',rows:8 }), async data => {
    const [kind,id] = before ? [before.space.kind,before.space.id] : JSON.parse(data.get('space'));
    const path = before?.path ?? data.get('path').trim();
    const saved = await api('/api/files','POST',{ space:{ kind,id }, path, content_or_source:data.get('content'),
      ...(before ? { revision:before.revision, sources:before.sources } : {}) });
    if (before && ui.view === 'overview') globalThis.SummonCanvasOverview.focusFile(saved.id);
  });
}

function wakeupById(id) {
  return (state.wakeups || []).find(item => item.id === id)
    || (ui.roomWakeups || []).find(item => item.id === id);
}
function wakeupRequest(item, data) { return api('/api/wakeups','POST',{ bot:{ kind:'bot', id:item.bot_id }, id:item.id, revision:item.revision, ...data }); }

function openWakeupEdit(item, roomId) {
  const rule = item?.rule;
  if (rule?.kind === 'room_base') {
    const count = rule.message_count;
    openModal('基础关注', '', selectField('关注范围','mode',[{value:'all',label:'所有消息'},{value:'mentions',label:count ? '@ 或回复' : '仅 @ 或回复'}],rule.mode) +
      (count ? field('累计多少条新消息后回看','message_count',count,{ type:'number', min:1, step:1, required:true }) : ''), data =>
      wakeupRequest(item,{ event_or_time:{ ...rule, mode:data.get('mode'), ...(count && { message_count:Number(data.get('message_count')) }) } }));
    return;
  }
  const selectedRoomId = item ? rule?.room?.id || rule?.room || (rule?.scope?.kind === 'room' ? rule.scope.id : '') : roomId;
  const room = roomById(selectedRoomId);
  const botsIn = scopedRoom => scopedRoom ? botOptions().filter(bot => scopedRoom.members.includes(bot.value)) : botOptions();
  const bots = botsIn(room);
  const rooms = [{ value:'',label:'全部可访问空间' }, ...state.rooms
    .filter(room => !item || room.members.includes(item.bot_id) || room.id === selectedRoomId)
    .map(value => ({ value:value.id,label:value.name }))];
  if (selectedRoomId && !rooms.some(option => option.value === selectedRoomId)) rooms.push({ value:selectedRoomId,label:'当前会话范围' });
  const next = rule?.at ? new Date(rule.at) : null;
  const refId = rule?.ref?.id || '';
  const localTime = next && Number.isFinite(next.valueOf()) ? new Date(next.valueOf() - next.getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
  const kind = rule?.kind || 'event';
  const author = rule?.author?.id;
  const eventTypes = ['message','file.revised','call.receipt'];
  const intervalMinutes = rule?.interval_ms ? String(rule.interval_ms / 60000) : '';
  openModal(item ? '编辑订阅' : '新增订阅或提醒', '', (item ? '' : selectField('订阅类型','kind',[
    { value:'event',label:'事件订阅' },{ value:'time',label:'定时提醒' },
  ],kind)) + (item ? '' : selectField('接收 Bot','bot',[{value:'',label:'选择 Bot'},...bots],bots[0]?.value ?? '')) +
    selectField('会话范围','room',rooms,selectedRoomId || '') + `<div class="form-row" data-wakeup-kind="event">
    ${field('事件类型','event_type',rule?.type || 'message',{ list:'wakeup-event-types' })}
    <datalist id="wakeup-event-types">${eventTypes.map(value => `<option value="${value}"></option>`).join('')}</datalist>
    ${selectField('作者','author',[],author || '')}</div>
    <div class="form-row" data-wakeup-kind="event">
    ${field('对象类型','ref_kind',rule?.ref?.kind || '',{ placeholder:'选填' })}
    ${field('对象 ID','ref_id',refId,{ placeholder:'选填' })}</div>
    <div class="form-row" data-wakeup-kind="time">${field('提醒时间','at',localTime,{ type:'datetime-local' })}
    ${field('重复间隔（分钟）','interval',intervalMinutes,{ type:'number',step:'any' })}</div>`, async data => {
    const chosen = data.get('kind') || kind, roomId = data.get('room');
    let event_or_time;
    if (chosen === 'time') {
      const at = new Date(data.get('at')), minutes = data.get('interval');
      const interval = minutes === intervalMinutes && rule?.interval_ms ? rule.interval_ms : Math.round(Number(minutes) * 60000);
      if (!Number.isFinite(at.valueOf())) throw new Error('请选择提醒时间。');
      if (minutes && (!Number.isSafeInteger(interval) || interval < 1000)) throw new Error('重复间隔至少为 1 秒。');
      const scope = roomId ? roomRef(roomId) : rule?.scope?.kind !== 'room' ? rule?.scope : null;
      event_or_time = { kind:'time', at:at.toISOString(), ...(minutes ? { interval_ms:interval } : {}), ...(scope ? { scope } : {}) };
    } else {
      const author = data.get('author'), refKind = data.get('ref_kind').trim(), refId = data.get('ref_id').trim();
      if (Boolean(refKind) !== Boolean(refId)) throw new Error('请选择对象类型并填写对应的 ID。');
      const identity = author === rule?.author?.id ? rule.author : { kind:author === 'user' ? 'user' : 'bot',id:author };
      event_or_time = { kind:'event', type:data.get('event_type').trim(), ...(roomId ? { room:roomId } : {}),
        ...(author ? { author:identity } : {}), ...(refKind ? { ref:{ kind:refKind,id:refId } } : {}) };
    }
    if (item) await wakeupRequest(item,{ event_or_time });
    else {
      if (!data.get('bot')) throw new Error('请选择接收 Bot。');
      await api('/api/wakeups','POST',{ bot:{ kind:'bot',id:data.get('bot') }, event_or_time });
    }
  });
  const form = $('#modal-form');
  const showKind = () => { for (const row of $$('[data-wakeup-kind]',form)) row.hidden = row.dataset.wakeupKind !== (form.elements.kind?.value || kind); };
  form.elements.kind?.addEventListener('change', showKind); showKind();
  const updatePeople = (initial = false) => {
    const options = botsIn(roomById(form.elements.room.value));
    const populate = (name, choices, value) => {
      const element = form.elements[name];
      if (!element) return;
      element.replaceChildren(...choices.map(item => new Option(item.label,item.value)));
      element.value = choices.some(item => item.value === value) ? value : '';
    };
    const authors = [{value:'',label:'任意'},{value:'user',label:ownerName()},...options];
    if (author && !authors.some(item => item.value === author)) authors.push({ value:author,label:author + ' · 当前作者' });
    populate('bot',[{value:'',label:'选择 Bot'},...options],form.elements.bot?.value);
    populate('author',authors,initial ? author || '' : form.elements.author.value);
  };
  form.elements.room.addEventListener('change', () => updatePeople());
  updatePeople(true);
}

async function addReference() {
  const room = roomById(ui.roomId);
  if (!room) return;
  const [items, workspaces] = await Promise.all([
    readList('/api/files?room=' + encodeURIComponent(room.id)).catch(() => []),
    state.workspaces?.length ? Promise.resolve(state.workspaces) : readList('/api/workspaces').catch(() => []),
  ]);
  if (workspaces.length) state.workspaces = workspaces;
  if (ui.roomId !== room.id) return;
  const options = [{ value:'',label:'选择平台资料' }, ...items.map(item => ({ value:item.id, label:item.name || item.path }))];
  const wsOptions = [{ value:'', label:'选择授权工作区（活文件引用）' }, ...workspaces.map(ws => ({ value: ws.id, label: `${ws.name} (${ws.path})` }))];
  const defaultWs = room.workspace?.id || workspaces[0]?.id || '';
  openModal('添加资料或工作区文件引用','',
    selectField('平台资料','file',options,'') +
    field('或填写平台文件 ID','file_id','',{ placeholder:'可引用的平台文件 ID' }) +
    '<hr style="border:none;border-top:1px solid var(--line);margin:12px 0">' +
    selectField('工作区活文件 · 目录','workspace_id',wsOptions,defaultWs) +
    '<div class="ws-browser" data-ws-browser>' +
      '<div class="ws-browser-bar">' +
        '<span class="ws-browser-crumb" data-ws-crumb>目录：/</span>' +
        '<button type="button" class="secondary-button ws-browser-up" data-ws-up disabled>上级目录</button>' +
      '</div>' +
      '<div class="ws-browser-list" data-ws-list role="listbox" aria-label="工作区文件列表"><div class="ws-browser-empty">选择工作区后浏览文件</div></div>' +
    '</div>' +
    field('工作区相对路径','workspace_path','',{ placeholder:'例如 docs/readme.md 或 dist/output.html' }),
    data => {
      const wsId = data.get('workspace_id')?.trim();
      const wsPath = data.get('workspace_path')?.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (wsId && wsPath) {
        addDraftReference(room.id, { kind: 'workspace_file', workspace_id: wsId, path: wsPath });
        return;
      }
      const id = data.get('file_id').trim() || data.get('file');
      if (id) addDraftReference(room.id,{ kind:'file',id });
      else throw new Error('请选择平台资料、填写文件 ID，或选择工作区与相对路径。');
    },'加入消息');

  const form = $('#modal-form');
  if (!form) return;
  const wsSelect = form.elements.workspace_id;
  const pathInput = form.elements.workspace_path;
  const crumbEl = $('[data-ws-crumb]', form);
  const upBtn = $('[data-ws-up]', form);
  const listEl = $('[data-ws-list]', form);
  let currentDir = '.';
  let browseSeq = 0;
  let loadedEntries = [];
  let nextCursor = null;

  function renderEntries() {
    if (!loadedEntries.length) {
      listEl.innerHTML = '<div class="ws-browser-empty">此目录暂无可读文件</div>';
      return;
    }
    const sorted = [...loadedEntries].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1));
    const itemsHtml = sorted.map(entry => {
      const isDir = entry.kind === 'directory';
      const selected = !isDir && pathInput.value.trim() === entry.path;
      return `<button type="button" class="ws-browser-item${selected ? ' selected' : ''}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-ws-entry-kind="${isDir ? 'directory' : 'file'}" data-ws-entry-path="${esc(entry.path)}">${isDir ? '📁' : '📄'} <span>${esc(entry.name)}${isDir ? '/' : ''}</span></button>`;
    }).join('');
    const moreHtml = nextCursor
      ? '<button type="button" class="secondary-button ws-browser-more" data-ws-more>加载更多</button>'
      : '';
    listEl.innerHTML = itemsHtml + moreHtml;
  }

  async function loadDir(wsId, dir = '.', cursor = null) {
    const seq = ++browseSeq;
    const append = Boolean(cursor);
    if (!append) {
      currentDir = dir || '.';
      loadedEntries = [];
      nextCursor = null;
    }
    if (!wsId) {
      crumbEl.textContent = '目录：/';
      upBtn.disabled = true;
      listEl.innerHTML = '<div class="ws-browser-empty">选择工作区后浏览文件</div>';
      return;
    }
    crumbEl.textContent = currentDir === '.' ? '目录：/' : `目录：/${currentDir}`;
    upBtn.disabled = currentDir === '.';
    if (!append) {
      listEl.innerHTML = '<div class="ws-browser-empty">加载中…</div>';
    } else {
      const moreBtn = $('[data-ws-more]', listEl);
      if (moreBtn) { moreBtn.disabled = true; moreBtn.textContent = '加载中…'; }
    }
    try {
      const query = '?directory=' + encodeURIComponent(currentDir) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const res = await api('/api/workspaces/' + encodeURIComponent(wsId) + query);
      if (seq !== browseSeq || !form.isConnected) return;
      const incoming = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(loadedEntries.map(item => item.path));
      for (const item of incoming) {
        if (!seen.has(item.path)) {
          seen.add(item.path);
          loadedEntries.push(item);
        }
      }
      nextCursor = res?.next_cursor && res.next_cursor !== cursor ? res.next_cursor : null;
      renderEntries();
    } catch (error) {
      if (seq !== browseSeq || !form.isConnected) return;
      if (append) renderEntries();
      else listEl.innerHTML = `<div class="ws-browser-empty">${esc(error.message || '无法读取工作区目录')}</div>`;
    }
  }

  wsSelect?.addEventListener('change', () => {
    pathInput.value = '';
    void loadDir(wsSelect.value, '.');
  });
  upBtn?.addEventListener('click', () => {
    if (currentDir === '.') return;
    const parts = currentDir.split('/').filter(Boolean);
    parts.pop();
    void loadDir(wsSelect.value, parts.length ? parts.join('/') : '.');
  });
  listEl?.addEventListener('click', event => {
    const moreBtn = event.target.closest('[data-ws-more]');
    if (moreBtn && nextCursor) {
      void loadDir(wsSelect.value, currentDir, nextCursor);
      return;
    }
    const btn = event.target.closest('[data-ws-entry-path]');
    if (!btn) return;
    const kind = btn.dataset.wsEntryKind;
    const entryPath = btn.dataset.wsEntryPath;
    if (kind === 'directory') {
      void loadDir(wsSelect.value, entryPath);
    } else {
      pathInput.value = entryPath;
      for (const el of listEl.querySelectorAll('.ws-browser-item')) {
        const isSelf = el === btn;
        el.classList.toggle('selected', isSelf);
        el.setAttribute('aria-selected', isSelf ? 'true' : 'false');
      }
    }
  });
  if (defaultWs) void loadDir(defaultWs, '.');
}

function addDraftReference(roomId, ref) {
  const selected = ui.draftReferences[composerKey(roomId)] ||= [];
  if (!selected.some(item => sameRef(item,ref))) selected.push(ref);
  render();
}

async function openReference(ref) {
  if (ref.kind === 'workspace_file') {
    const rawDownloadUrl = `/api/workspaces/${encodeURIComponent(ref.workspace_id)}/file?path=${encodeURIComponent(ref.path)}`;
    const downloadUrl = window.SummonHub?.apiPath?.(rawDownloadUrl) || rawDownloadUrl;
    const previewUrl = `${downloadUrl}&preview=1`;
    const ws = (state.workspaces || []).find(item => item.id === ref.workspace_id);
    const fileName = ref.path.split('/').pop() || ref.path;
    let contentLength = 0;
    try {
      const check = await fetch(downloadUrl, { method: 'HEAD' });
      if (!check.ok) {
        const msg = check.status === 404 ? '工作区文件已移动、重命名或被删除（404）。' : check.status === 403 ? '该工作区目录权限已撤销或无权读取（403）。' : `无法读取工作区文件（HTTP ${check.status}）。`;
        return openModal('工作区文件不可用', ws?.name || ref.workspace_id, `<p>${esc(msg)}</p><p><small>${esc(ref.path)}</small></p>`);
      }
      contentLength = Number(check.headers.get('content-length') || 0);
    } catch { /* fall through to modal with links */ }
    const ext = (fileName.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);
    let previewHtml = '';
    if (imageExts.has(ext)) {
      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;
    } else if (textExts.has(ext) && contentLength <= 131072) {
      try {
        const res = await fetch(previewUrl);
        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;
      } catch {}
    }
    return openModal('工作区活文件', ws?.name || ref.workspace_id,
      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +
      previewHtml +
      `<div style="display:flex;gap:10px;margin-top:14px">
         <a class="primary-button" href="${esc(previewUrl)}" target="_blank" rel="noopener noreferrer">新标签页预览</a>
         <a class="secondary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">流式下载</a>
       </div>`);
  }
  if (ref.kind === 'file') {
    await navigate('overview');
    globalThis.SummonCanvasOverview?.focusFile(ref.id);
    return;
  }
  if (ref.kind === 'session' || ref.kind === 'conversation') {
    await navigate('overview');
    globalThis.SummonCanvasOverview?.focusExecution(ref);
    return;
  }
  if (ref.kind === 'bot') return act('open-bot-details',{ dataset:{ id:ref.id } });
  if (ref.kind === 'room') return selectRoom(ref.id);
  if (ref.kind === 'event') {
    const anchor = $('.messages [data-message-id="' + CSS.escape(ref.id) + '"]');
    if (anchor) {
      anchor.scrollIntoView({ block:'center' });
      $('.message-bubble',anchor)?.focus({ preventScroll:true });
      return;
    }
  }
  let value;
  if (ref.kind === 'event') value = await api('/api/events/' + encodeURIComponent(ref.id));
  else if (ref.kind === 'call') {
    value = await api('/api/calls/' + encodeURIComponent(ref.id));
    const status = typeof value.result?.status === 'string' ? value.result.status : (value.status || 'unknown');
    const httpStatus = typeof value.result?.status === 'number' ? value.result.status : null;
    const exitCode = Number.isInteger(value.result?.exit_code) ? value.result.exit_code
      : (Number.isInteger(value.result?.native?.exit_code) ? value.result.native.exit_code
        : (Number.isInteger(value.result?.output?.exit_code) ? value.result.output.exit_code : null));
    const errText = value.result?.error || value.result?.output?.error || '';
    const errCode = value.result?.code || value.result?.output?.code || '';
    const outText = typeof value.result?.output === 'string'
      ? value.result.output
      : (value.result?.output?.text || value.result?.output?.message || '');
    const summaryRows = [
      `<dt>工具</dt><dd>${esc(value.tool || '—')}</dd>`,
      `<dt>状态</dt><dd>${statusPill(status)}</dd>`,
      httpStatus !== null ? `<dt>HTTP 状态</dt><dd>${esc(String(httpStatus))}</dd>` : '',
      exitCode !== null ? `<dt>退出码</dt><dd>${esc(String(exitCode))}</dd>` : '',
      value.submitted_by?.id ? `<dt>发起者</dt><dd>${esc(nameOf(value.submitted_by.id))}</dd>` : '',
      value.target?.kind && value.target?.id ? `<dt>目标</dt><dd>${renderReference(value.target)}</dd>` : '',
      errText || errCode ? `<dt>错误信息</dt><dd class="execution-error">${esc([errCode, errText].filter(Boolean).join(' · '))}</dd>` : '',
      outText ? `<dt>结果摘要</dt><dd><pre class="execution-output">${esc(outText.slice(0, 2000))}</pre></dd>` : '',
    ].filter(Boolean).join('');
    return openModal('调用详情', value.tool || '', `<div class="execution-facts"><dl>${summaryRows}</dl></div><details style="margin-top:12px"><summary>查看原始数据</summary><pre class="execution-output">${esc(JSON.stringify(value, null, 2))}</pre></details>`);
  }
  else value = (await api('/api/platform/read','POST',{ arguments:{ ref } })).result;
  openModal(refType[ref.kind] || '引用','',`<pre class="execution-output">${esc(value.content ?? JSON.stringify(value,null,2))}</pre>`);
}

function configurePin(ref, remove) {
  const room = roomById(ui.roomId);
  return api(roomPath(room.id),'PATCH',{ revision:room.revision, [remove ? 'pin_remove' : 'pin_add']:[ref] });
}

function restoreMessageDraft(entry) {
  if (entry?.status !== 'rejected') return;
  const { roomId,clientId,payload,message } = entry;
  if (ui.drafts[composerKey(roomId)] || attachmentDrafts(roomId).length || ui.draftReferences[composerKey(roomId)]?.length
    || ui.draftTargets[composerKey(roomId)]?.length || ui.draftReplies[composerKey(roomId)])
    throw new Error('请先保存或清空输入框里的草稿，再恢复这条消息。');
  ui.drafts[composerKey(roomId)] = payload.text;
  ui.draftTargets[composerKey(roomId)] = payload.mentions || [];
  ui.draftReferences[composerKey(roomId)] = payload.references || [];
  ui.draftAttachments[composerKey(roomId)] = (message.attachments || []).map(attachment => ({
    key:newClientId(),status:'ready',name:attachment.name,size:attachment.size,attachment,
  }));
  if (payload.reply_to?.id) ui.draftReplies[composerKey(roomId)] = ui.messages.find(item => item.id === payload.reply_to.id) ??
    { id:payload.reply_to.id,roomId,content:'原消息' };
  delete ui.localMessages[composerKey(roomId)][clientId];
  render();
  $('#message-input')?.focus();
}

async function act(action, element) {
  const { id, kind, workspaceId, path: refPath } = element.dataset;
  const ref = kind === 'workspace_file' ? { kind, workspace_id: workspaceId, path: refPath } : { kind, id };
  if (action.startsWith('usage-')) return globalThis.SummonUsage.act(action,element,api,render);
  if (action.startsWith('models-')) return globalThis.SummonModels.act(action, element, { api, render: renderModelsView, toast, refresh });
  if (action === 'set-theme') return setThemePreference(element.dataset.theme);
  if (action === 'toggle-folder') return toggleFolderCollapsed(id);
  if (action === 'home-pin') return togglePinEntry(element.dataset.key);
  if (action === 'home-move') return moveEntryToFolder(element.dataset.key, element.dataset.folder || null);
  if (action === 'open-archive-assistant') {
    $('.app-shell')?.classList.remove('sidebar-collapsed');
    ui.archiveDrawerOpen = true;
    return renderTopbar();
  }
  if (action === 'close-archive-assistant') {
    ui.archiveDrawerOpen = false;
    return renderTopbar();
  }
  if (action === 'archive-room') return archiveRoom(id || element.dataset.room);
  if (action === 'restore-room') return restoreRoom(id || element.dataset.room);
  if (action === 'home-new-folder') {
    const targetKey = element.dataset.key;
    return openModal('新建分组', '', field('分组名称', 'name', '', { placeholder: '如 Tech、工作', required: true }), data => {
      createHomeFolder(data.get('name'), targetKey);
    }, '创建');
  }
  if (action === 'folder-rename') {
    const folder = homeOrg.folders.find(f => f.id === id);
    if (!folder) return;
    return openModal('重命名分组', '', field('分组名称', 'name', folder.name, { required: true }), data => {
      renameHomeFolder(id, data.get('name'));
    }, '保存');
  }
  if (action === 'folder-delete') return deleteHomeFolder(id);
  if (action === 'home-details') {
    const roomId = element.dataset.room, botId = element.dataset.bot;
    if (roomId) {
      await selectRoom(roomId);
      ui.detailOpen = true; ui.profileBotId = null;
      return render();
    }
    if (botId) return act('open-bot-details', { dataset: { id: botId } });
    return;
  }
  if (action === 'toggle-sidebar') { $('.app-shell')?.classList.toggle('sidebar-collapsed'); return; }
  if (action === 'back-to-room-details') { ui.profileBotId = null; ui.detailTab = 'members'; ui.avatarEditing = false; render(); await loadCurrent(); return render(); }
  if (action === 'copy-code') {
    const code = element.closest('.code-block')?.querySelector('pre code')?.textContent || '';
    await navigator.clipboard?.writeText(code);
    const before = element.textContent; element.textContent = '✓ 已复制';
    setTimeout(() => { if (element.isConnected) element.textContent = before; }, 1400);
    return;
  }
  if (action === 'copy-message') {
    const text = element.closest('.bubble-column')?.querySelector('.message-content')?.textContent || '';
    await navigator.clipboard?.writeText(text);
    return toast('已复制消息文字');
  }
  if (action === 'preview-image') {
    let items = [];
    if (element.dataset.gallery) {
      try { items = JSON.parse(element.dataset.gallery); } catch {}
    }
    if (!Array.isArray(items) || !items.length) {
      items = [{ src: element.dataset.src, download: element.dataset.download || element.dataset.src, name: element.dataset.name || '图片预览' }];
    }
    const idx = Math.max(0, Math.min(items.length - 1, Number(element.dataset.index) || 0));
    openImageLightbox(items, idx);
    return;
  }
  if (action === 'lightbox-prev') { stepImageLightbox(-1); return; }
  if (action === 'lightbox-next') { stepImageLightbox(1); return; }
  if (action === 'close-lightbox') { closeImageLightbox(); return; }
  if (action === 'carousel-prev' || action === 'carousel-next') {
    const carousel = element.closest('[data-media-carousel]');
    if (carousel) {
      const cur = Number(carousel.dataset.index) || 0;
      syncCarouselState(carousel, cur + (action === 'carousel-next' ? 1 : -1));
    }
    return;
  }
  if (action === 'preview-onboarding') {
    await closeModal($('#modal'), { suppressReturn: true });
    if (window.SummonDesktop?.previewDesktopIntro) {
      await window.SummonDesktop.previewDesktopIntro();
    } else {
      window.SummonOnboarding?.startPreview();
    }
    return;
  }
  if (action === 'pick-workspace-dir') {
    const picked = await window.SummonDesktop?.pickDirectory?.();
    if (picked) {
      const form = $('#modal-content form');
      if (form?.elements?.path) form.elements.path.value = picked;
      if (form?.elements?.name && !form.elements.name.value.trim()) {
        const base = picked.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || picked;
        form.elements.name.value = base;
      }
    }
    return;
  }
  if (action === 'navigate') return navigate(element.dataset.view);
  if (action === 'refresh') return refresh(true);
  if (action === 'close-modal') return closeModal();
  if (action === 'open-settings') return openSettingsModal(element.dataset.tab || 'general');
  if (action === 'open-field-panel') return openFieldPanel();
  if (action === 'refresh-field-panel') return loadFieldOverview();
  if (action === 'dismiss-field-tension') {
    const id = element.dataset.id;
    const rev = element.dataset.revision ? Number(element.dataset.revision) : undefined;
    if (!id) return;
    element.disabled = true;
    try {
      await api(`/api/field/tensions/${encodeURIComponent(id)}/dismiss`, 'POST', {
        ...(Number.isSafeInteger(rev) ? { revision: rev } : {}),
        reason: '用户已取消关注',
      });
      toast('已取消关注该事项');
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '取消失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'field-idea-action') {
    const id = element.dataset.id;
    const ideaAction = element.dataset.ideaAction;
    if (!id || !ideaAction) return;
    element.disabled = true;
    try {
      const res = await api(`/api/field/ideas/${encodeURIComponent(id)}/action`, 'POST', { action: ideaAction });
      if (ideaAction === 'adopt') {
        toast('已采纳建议并派发到群聊执行');
        if (res?.dispatched_room_id) {
          await closeModal($('#modal'), { suppressReturn: true });
          await selectRoom(res.dispatched_room_id);
          return;
        }
      } else if (ideaAction === 'snooze') {
        toast('已延后 24 小时再提醒');
      } else {
        toast('已忽略该建议');
      }
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'toggle-l4-shadow') {
    const nextEnabled = element.dataset.enabled === '1';
    element.disabled = true;
    try {
      const saved = await api('/api/proactive-settings', 'PATCH', { l4_shadow_enabled: nextEnabled });
      state.proactiveSettings = saved;
      toast(nextEnabled ? '已开启 L4 影子评估模式' : '已切回正式主动触发模式');
      await loadFieldOverview({ silent: true });
    } catch (error) {
      toast(error.message || '切换失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'mandate-action') {
    const id = element.dataset.id;
    const mandateAction = element.dataset.mandateAction;
    const ver = element.dataset.version ? Number(element.dataset.version) : undefined;
    if (!id || !mandateAction) return;
    element.disabled = true;
    try {
      await api(`/api/mandates/${encodeURIComponent(id)}/${encodeURIComponent(mandateAction)}`, 'POST', {
        ...(Number.isSafeInteger(ver) ? { version: ver } : {}),
      });
      const label = { confirm: '已确认常驻授权', pause: '已暂停授权并停止关联实验', resume: '已恢复授权', revoke: '已撤销授权并停止关联实验' }[mandateAction] || '已更新授权';
      toast(label);
      await loadFieldOverview({ silent: true });
      scheduleRefresh(120);
    } catch (error) {
      toast(error.message || '授权操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'jump-field-room') {
    const targetRoomId = element.dataset.room;
    if (!targetRoomId) return;
    await closeModal($('#modal'), { suppressReturn: true });
    return selectRoom(targetRoomId);
  }
  if (action === 'hub-filter-toggle') {
    ui.menu = ui.menu === 'hub-filter' ? null : 'hub-filter';
    return render();
  }
  if (action === 'hub-filter-set') {
    ui.hubFilter = element.dataset.filter || 'all';
    ui.menu = null;
    return render();
  }
  if (action === 'open-bubble-menu') {
    const msgId = element.dataset.id;
    if (!msgId) return;
    const rect = element.getBoundingClientRect();
    openMessageContextMenu(msgId, rect.right - 140, rect.bottom + 6);
    return;
  }
  if (action === 'jump-card-source') {
    const targetRoomId = element.dataset.room;
    const targetMsgId = element.dataset.msgId || null;
    if (!targetRoomId) return;
    return selectRoom(targetRoomId, null, { highlightMessageId: targetMsgId });
  }
  if (action === 'hub-card-action') {
    const msgId = element.dataset.id;
    const cardAction = element.dataset.cardAction;
    if (!msgId || !cardAction) return;
    element.disabled = true;
    try {
      await api(`/api/messages/${encodeURIComponent(msgId)}/card-action`, 'POST', { action: cardAction });
      if (cardAction === 'ack') toast('已标记知道了');
      else if (cardAction === 'snooze_reminder') toast('已顺延 1 小时后再提醒');
      else if (cardAction === 'less_like_this') toast('已记住：以后减少这类通知上浮');
      await loadCurrent();
      if (ui.detailOpen && isSummonHubRoom(ui.roomId)) void loadSummonDetail({ silent: true });
      render();
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'hub-idea-action') {
    const ideaId = element.dataset.ideaId;
    const ideaAction = element.dataset.ideaAction;
    if (!ideaId || !ideaAction || ui.hubIdeaBusy.has(ideaId)) return;
    const idea = (state.openIdeas || []).find(item => item.id === ideaId);
    if (!idea) return;
    ui.hubIdeaBusy.add(ideaId);
    render();
    try {
      const res = await api(`/api/field/ideas/${encodeURIComponent(ideaId)}/action`, 'POST', { action: ideaAction });
      state.openIdeas = (state.openIdeas || []).filter(item => item.id !== ideaId);
      if (state.fieldSummary) state.fieldSummary.open_ideas = state.openIdeas.length;
      if (ui.draftIdeaTweak?.id === ideaId) ui.draftIdeaTweak = null;
      const roomLabel = res?.dispatched_room_name || idea.source_room_name || (idea.room_id ? roomById(idea.room_id)?.name : '') || '团队';
      const statusText = ideaAction === 'adopt'
        ? `已采纳，交由「${roomLabel}」推进`
        : ideaAction === 'snooze'
          ? '已延后 24 小时再提醒'
          : '已忽略这条建议';
      scheduleHubItemExit(`idea:${ideaId}`, {
        kind: 'idea',
        item: buildHubIdeaVirtual(idea),
        statusText,
        tone: ideaAction === 'adopt' ? 'ok' : 'muted',
        holdMs: ideaAction === 'adopt' ? 1250 : 900,
      });
      scheduleRefresh(200);
    } catch (error) {
      toast(error.message || '操作失败', true);
    } finally {
      ui.hubIdeaBusy.delete(ideaId);
      render();
    }
    return;
  }
  if (action === 'hub-idea-tweak') {
    const ideaId = element.dataset.ideaId;
    const idea = (state.openIdeas || []).find(item => item.id === ideaId);
    if (!idea || !isSummonHubRoom(ui.roomId)) return;
    ui.draftIdeaTweak = idea;
    ui.hubCrossReply = null;
    delete ui.draftReplies[composerKey(ui.roomId)];
    render();
    $('#message-input')?.focus();
    return;
  }
  if (action === 'cancel-idea-tweak') {
    ui.draftIdeaTweak = null;
    return render();
  }
  if (action === 'hub-cross-reply') {
    const targetRoomId = element.dataset.targetRoom;
    const msgId = element.dataset.msgId || null;
    const taskId = element.dataset.taskId || null;
    const hubKey = element.dataset.hubKey || null;
    if (!targetRoomId || !isSummonHubRoom(ui.roomId)) return;
    const targetRoom = roomById(targetRoomId);
    const list = Array.isArray(targetRoom?.pending_prompts)
      ? targetRoom.pending_prompts
      : (targetRoom?.pending_prompt ? [targetRoom.pending_prompt] : []);
    const hit = list.find(p => (msgId && p.message_id === msgId) || (taskId && p.task_id === taskId)) || list[0] || null;
    ui.hubCrossReply = {
      roomId: targetRoomId,
      roomName: targetRoom?.name || '群聊',
      messageId: hit?.message_id || msgId,
      taskId: hit?.task_id || taskId,
      senderId: hit?.sender_id || targetRoom?.lead_bot_id || null,
      senderName: hit?.sender_name || nameOf(hit?.sender_id || targetRoom?.lead_bot_id) || targetRoom?.name || '伙伴',
      preview: hit?.preview || hit?.title || '提问',
      hubKey: hubKey || `q:${targetRoomId}:${hit?.message_id || msgId || taskId || 'pending'}`,
      hubItem: hit ? buildHubQuestionVirtual(targetRoom, hit) : null,
    };
    ui.draftIdeaTweak = null;
    delete ui.draftReplies[composerKey(ui.roomId)];
    render();
    $('#message-input')?.focus();
    return;
  }
  if (action === 'cancel-hub-cross-reply') {
    ui.hubCrossReply = null;
    return render();
  }
  if (action === 'remove-surface-pref') {
    const rule = element.dataset.rule;
    if (!rule) return;
    element.disabled = true;
    try {
      await api('/api/summon/preferences/remove', 'POST', { rule });
      toast('已移除该上浮偏好');
      await loadSummonDetail({ silent: true });
    } catch (error) {
      toast(error.message || '移除失败', true);
    } finally {
      element.disabled = false;
    }
    return;
  }
  if (action === 'toggle-hub-webhooks') {
    ui.hubShowWebhooks = !ui.hubShowWebhooks;
    render();
    if (ui.hubShowWebhooks) {
      await loadCurrent();
      render();
    }
    return;
  }
  if (action === 'settings-tab') return openSettingsModal(element.dataset.tab || 'general');
  if (action === 'settings-navigate') { await closeModal($('#modal'), { suppressReturn: true }); return navigate(element.dataset.view); }
  if (action === 'open-panel') return navigate(ui.lastPanelView || 'overview');
  if (action === 'open-panel-room') {
    await navigate('overview');
    if (element.dataset.room) globalThis.SummonCanvasOverview?.focusRoom(element.dataset.room);
    return;
  }
  if (action === 'client-downloads') return openSettingsModal('updates', ui.releasesUrl);
  if (action === 'install-desktop-update') {
    closeFloatingMenus();
    return window.SummonClients?.install?.();
  }
  if (action === 'desktop-connection') return window.SummonDesktop?.openConnectionSettings();
  if (action === 'update-app') { await persistClientSession(); location.reload(); return; }
  if (action === 'display-settings') return openSettingsModal('general');
  if (action === 'copy-display-diagnostics') {
    await navigator.clipboard.writeText(JSON.stringify({ beforeSettings:displayDiagnosticSnapshot,current:captureDisplayDiagnostics() },null,2));
    return toast('显示诊断已复制');
  }
  if (action === 'display-preset') return changeDisplayPreference('zoom',Number(element.dataset.zoom));
  if (action === 'display-reset') { displayPreferences[displayMode()] = { ...displayDefaults[displayMode()] }; return changeDisplayPreference('zoom',displayDefaults[displayMode()].zoom); }
  if (action === 'toggle-search') { ui.searchOpen = !ui.searchOpen; if (!ui.searchOpen) ui.roomQuery = ''; renderTopbar(); $('#room-search')?.focus(); return; }
  if (action === 'open-account-login') {
    closeFloatingMenus();
    await closeModal($('#modal'), { suppressReturn: true });
    window.SummonHub?.openAuthOverlay?.({ mode: 'login', dismissible: window.SummonHub?.state?.mode === 'local' });
    return;
  }
  if (action === 'edit-user-profile') {
    ui.menu = null;
    openUserProfileModal();
    return;
  }
  if (action === 'add-webhook') {
    return openWebhookCreateModal(element.dataset.room || ui.roomId);
  }
  if (action === 'edit-webhook') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    return openWebhookEditModal(roomId, item);
  }
  if (action === 'rotate-webhook-token') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    openModal('轮换 Webhook Token', item.name, '<p>轮换后旧 Token 将立即失效（中枢路由同步更新），新 Token 仅显示一次。</p>', async () => {
      const res = await api(`${roomPath(roomId)}/webhooks/${encodeURIComponent(webhookId)}`, 'PATCH', { rotate: true });
      await loadCurrent();
      render();
      if (res?.token) setTimeout(() => openWebhookTokenModal(res, 'Token 已轮换（仅显示一次）'), 60);
    }, '确认轮换');
    return;
  }
  if (action === 'test-webhook') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    const res = await api(`${roomPath(roomId)}/webhooks/${encodeURIComponent(webhookId)}/test`, 'POST', {});
    toast(res?.mode === 'event' ? '已发送测试事件，等待 Bot 处理' : '已发送测试通知到本群');
    await loadCurrent();
    return render();
  }
  if (action === 'webhook-logs') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    return openWebhookLogsModal(roomId, item);
  }
  if (action === 'toggle-webhook') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    await api(`${roomPath(roomId)}/webhooks/${encodeURIComponent(webhookId)}`, 'PATCH', { enabled: !item.enabled });
    toast(item.enabled ? 'Webhook 已停用' : 'Webhook 已启用');
    await loadCurrent();
    return render();
  }
  if (action === 'copy-webhook-url') {
    const fullUrl = element.dataset.url || (element.dataset.path ? `${location.origin}${element.dataset.path}` : '');
    if (!fullUrl) return;
    try { await navigator.clipboard.writeText(fullUrl); toast('已复制钩子地址'); }
    catch { toast(fullUrl); }
    return;
  }
  if (action === 'delete-webhook') {
    const roomId = element.dataset.room || ui.roomId;
    const webhookId = element.dataset.id;
    const item = (ui.roomWebhooks || []).find(w => w.id === webhookId);
    if (!roomId || !item) return;
    openModal('删除入站 Webhook', item.name, '<p>删除后该外部推送地址和独立 Token 将立即失效，中枢未补推的离线队列也将一并清理。</p>', async () => {
      await api(`${roomPath(roomId)}/webhooks/${encodeURIComponent(webhookId)}`, 'DELETE', {});
      toast('已删除 Webhook');
      await loadCurrent();
    }, '确认删除');
    return;
  }
  if (action === 'clear-owner-avatar') {
    if (ui.userProfileSaving || !ui.protocolReady) return;
    ui.userProfileSaving = true;
    refreshOpenSettingsBody();
    try {
      if (window.SummonHub?.state?.authenticated) {
        await window.SummonHub.clearAvatar();
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      } else {
        const saved = await api('/api/user-profile/avatar', 'DELETE', {});
        state.userProfile = saved;
      }
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      render();
      toast('已恢复默认头像');
    } catch (error) {
      toast(userProfileErrorMessage(error, '恢复默认头像失败，请稍后重试'), true);
    } finally {
      ui.userProfileSaving = false;
      refreshOpenSettingsBody();
    }
    return;
  }
  if (action === 'owner-click') {
    const identity = ownerIdentity();
    const hasProfile = Boolean(identity.hasServerAvatar || (identity.name && identity.name !== '用户'));
    if (!identity.signedIn && !identity.localAccepted && !hasProfile && window.SummonHub?.openAuthOverlay) {
      window.SummonHub.openAuthOverlay({ mode: 'login', dismissible: true });
      return;
    }
    ui.menu = ui.menu === 'apps' ? null : 'apps';
    return render();
  }
  if (['toggle-apps','toggle-chat-menu','toggle-draft-workspace','toggle-attach-menu'].includes(action)) {
    const menu = action === 'toggle-draft-workspace' ? 'draft-workspace' : action === 'toggle-attach-menu' ? 'attach' : action.slice(7);
    ui.menu = ui.menu === menu ? null : menu; return render();
  }
  if (action === 'select-room') return selectRoom(id, element.dataset.nodeId || null);
  if (action === 'room-back') { ui.mobileRoom = false; ui.detailOpen = false; return render(); }
  if (action === 'new-room') return openNewGroupDraft();
  if (action === 'draft-suggestion') {
    const item = NEW_GROUP_SUGGESTIONS.find(s => s.id === id);
    if (!item) return;
    return submitDraftGroupMessage(item.prompt);
  }
  if (action === 'select-draft-workspace') {
    ui.draftWorkspaceId = id || '';
    ui.menu = null;
    return render();
  }
  if (action === 'clear-draft-workspace') {
    ui.draftWorkspaceId = '';
    return render();
  }
  if (action === 'edit-room') return openRoomEdit();
  if (action === 'stop-room') return stopCurrentRoom();
  if (action === 'delete-group') return deleteGroup();
  if (action === 'older-messages') return loadOlderMessages();
  if (action === 'toggle-details' || action === 'open-bot-details') {
    if (!ui.roomId && action === 'open-bot-details') {
      await navigate('overview');
      return globalThis.SummonCanvasOverview.focusBot(id);
    }
    ui.detailOpen = action === 'open-bot-details' || !ui.detailOpen;
    ui.profileBotId = action === 'open-bot-details' ? id : null;
    ui.detailTab = ui.profileBotId ? 'details' : 'members'; ui.avatarEditing = false; ui.roomFiles = [];
    render(); await loadCurrent(); return render();
  }
  if (action === 'close-details') { ui.detailOpen = false; ui.profileBotId = null; return render(); }
  if (action === 'room-execution-history' || action === 'detail-tab' && element.dataset.tab === 'executions') {
    ui.detailOpen = true; ui.detailTab = 'executions'; ui.profileBotId = null; ui.openRoomExecution = null;
    return loadRoomExecutionPage(ui.roomId);
  }
  if (action === 'more-room-executions') return loadRoomExecutionPage(ui.roomId, true);
  if (action === 'detail-tab') { ui.detailTab = element.dataset.tab; ui.avatarEditing = false; render(); await loadCurrent(); return render(); }
  if (action === 'pick-inline-mention') {
    const bot = botById(id);
    const input = $('#message-input');
    if (bot && input) insertInlineMention(input, bot);
    return;
  }
  if (action === 'add-reference') return addReference();
  if (action === 'open-secret-input') {
    const rawEnvNames = element.dataset.envNames || '';
    const envNames = rawEnvNames ? rawEnvNames.split(',').map(v => v.trim()).filter(Boolean) : null;
    return window.SummonSecretInput?.openStandalone?.({
      tab: element.dataset.secretTab || (envNames?.length ? 'env' : 'vault'),
      envNames,
    });
  }
  if (action === 'remove-reference') { ui.draftReferences[composerKey(ui.roomId)] = ui.draftReferences[composerKey(ui.roomId)].filter(item => !sameRef(item,ref)); return render(); }
  if (action === 'open-reference') return openReference(ref);
  if (action === 'reply-message') {
    const roomId = element.dataset.room || element.closest('.chat-layout')?.dataset.roomId || ui.roomId;
    if (!roomId || roomId !== ui.roomId || !id || id.startsWith('local-')) return;
    const message = mergedRoomMessages(roomId,ui.messages).find(item => item.id === id && !item._delivery);
    ui.draftReplies[composerKey(roomId)] = message ?? { id,roomId,content:'原消息' };
    persistClientSession();
    render(); $('#message-input')?.focus(); return;
  }
  if (action === 'cancel-reply') { delete ui.draftReplies[composerKey(ui.roomId)]; persistClientSession(); return render(); }
  if (action === 'cancel-task-anchor') { delete ui.draftTaskByRoom[composerKey(ui.roomId)]; return render(); }
  if (action === 'anchor-task-reply') {
    if (!ui.roomId) return;
    const taskId = element.dataset.taskId;
    const task = currentRoomTasks(roomById(ui.roomId)).find(t => t.id === taskId);
    if (!task) return;
    ui.draftTaskByRoom[composerKey(ui.roomId)] = { id: task.id, title: task.title };
    ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = task.id;
    ui.openRoomExecution = null;
    render();
    setTimeout(() => { $('#message-input')?.focus(); }, 30);
    return;
  }
  if (action === 'select-room-task') {
    if (!ui.roomId) return;
    const taskId = element.dataset.taskId;
    if (taskId) ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = taskId;
    return render();
  }
  if (action === 'prev-room-task' || action === 'next-room-task') {
    if (!ui.roomId) return;
    const tasks = currentRoomTasks(roomById(ui.roomId));
    if (tasks.length < 2) return;
    const cur = selectedRoomTask(roomById(ui.roomId));
    const curIdx = Math.max(0, tasks.findIndex(t => t.id === cur?.id));
    const nextIdx = action === 'next-room-task'
      ? (curIdx + 1) % tasks.length
      : (curIdx - 1 + tasks.length) % tasks.length;
    ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = tasks[nextIdx].id;
    return render();
  }
  if (action === 'retry-message') return sendLocalMessage(ui.localMessages[composerKey(ui.roomId)]?.[id]);
  if (action === 'restore-message-draft') return restoreMessageDraft(ui.localMessages[composerKey(ui.roomId)]?.[id]);
  if (action === 'attach-image') return chooseAttachments('image/*');
  if (action === 'attach-file') return chooseAttachments('');
  if (action === 'remove-attachment') return removeAttachment(id);
  if (action === 'retry-attachment') {
    const item = attachmentDrafts().find(item => item.key === id);
    if (ui.protocolReady && item?.file && ['error','staged'].includes(item.status)) return uploadAttachment(ui.roomId,item);
    return;
  }
  if (action === 'pin' || action === 'unpin') { await configurePin(ref,action === 'unpin'); return refresh(); }
  if (action === 'copy-conversation') {
    const text = ui.messages.map(message => nameOf(message.senderId) + ' · ' + formatTime(message.createdAt,true) + '\n' + message.content).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      return toast('已复制当前加载的会话文字');
    } catch {
      return openModal('复制已加载的会话文字', '', `<textarea class="execution-output" rows="10" aria-label="已加载的会话文字" readonly>${esc(text)}</textarea>`);
    }
  }
  if (action === 'new-bot') return openCreateBot();
  if (action === 'edit-bot') return openBotEdit(botById(id));
  if (action === 'toggle-bot') {
    const bot = botById(id);
    await api('/api/bots/' + encodeURIComponent(id),'PATCH',{ revision:bot.revision,enabled:!bot.enabled });
    return refresh();
  }
  if (action === 'archive-bot') return archiveBotConfirm(botById(id));
  if (action === 'restore-bot') {
    const bot = (state.archivedBots || []).find(item => item.id === id) || botById(id);
    if (!bot) return;
    await api('/api/bots/' + encodeURIComponent(id) + '/restore', 'POST', { revision: bot.revision });
    toast(`已恢复 ${bot.name}`);
    return refresh();
  }
  if (action === 'delete-bot') {
    const bot = botById(id) || (state.archivedBots || []).find(item => item.id === id);
    return deleteBotConfirm(bot);
  }
  if (action === 'retry-suspended') {
    const conversationId = element.dataset.conversation, runId = element.dataset.run;
    await api('/api/executions/retry', 'POST', { target: { kind: 'conversation', id: conversationId }, run_id: runId });
    toast('已重新排队重试');
    return refresh();
  }
  if (action === 'dismiss-suspended') {
    if (!ui.roomId) return;
    const runId = element.dataset.run || undefined, botId = element.dataset.bot || undefined;
    await api(roomPath(ui.roomId) + '/suspended/dismiss', 'POST', { ...(runId ? { run_id: runId } : {}), ...(botId ? { bot_id: botId } : {}) });
    toast('已忽略挂起提示');
    return refresh();
  }
  if (action === 'edit-avatar' || action.startsWith('avatar-')) return handleAvatarAction(action, element);
  if (action === 'open-execution') return openReference(ref);
  if (action === 'toggle-room-executions') {
    if (!ui.roomId) return;
    ui.openRoomExecution = ui.openRoomExecution === ui.roomId ? null : ui.roomId;
    ui.workMenuOpen = false;
    return render();
  }
  if (action === 'close-room-executions') {
    ui.openRoomExecution = null;
    ui.workMenuOpen = false;
    return render();
  }
  if (action === 'toggle-work-menu') {
    ui.workMenuOpen = !ui.workMenuOpen;
    return render();
  }
  if (action === 'toggle-done-stages') {
    const taskId = element.dataset.taskId;
    if (!taskId) return;
    ui.expandedDoneStagesByTask[taskId] = !ui.expandedDoneStagesByTask[taskId];
    return render();
  }
  if (action === 'jump-open-prompt') {
    const msgId = element.dataset.msgId;
    if (msgId) {
      const anchor = $('.messages [data-message-id="' + CSS.escape(msgId) + '"]');
      if (anchor) anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return;
  }
  if (action === 'approve-room-gate') {
    if (!ui.roomId) return;
    const taskId = element.dataset.taskId || null;
    const gateId = element.dataset.gateId || null;
    const goalRev = element.dataset.goalRevision ? Number(element.dataset.goalRevision) : null;
    const taskRev = element.dataset.taskRevision ? Number(element.dataset.taskRevision) : null;
    const targetRoomId = ui.roomId;
    const result = await api(roomPath(targetRoomId) + '/tasks' + (taskId ? '/' + encodeURIComponent(taskId) : ''), 'POST', {
      action: 'approve_gate',
      ...(gateId ? { gate_id: gateId } : {}),
      ...(goalRev != null ? { goal_revision: goalRev } : {}),
      ...(taskRev != null ? { revision: taskRev } : {}),
    });
    if (result?.work_state) applyRoomWorkState(targetRoomId, result.work_state);
    ui.workMenuOpen = false;
    toast('已继续下一阶段');
    return render();
  }
  if (action === 'pause-room-wakeup') {
    const wakeupId = element.dataset.wakeupId;
    const botId = element.dataset.botId;
    const revision = Number(element.dataset.revision || 1);
    const targetRoomId = ui.roomId;
    if (!wakeupId || !botId || !targetRoomId) return;
    await api('/api/wakeups', 'POST', { bot: botId, id: wakeupId, revision, enabled: false });
    if (ui.roomWorkState && ui.roomWorkState._roomId === targetRoomId) {
      ui.roomWorkState = {
        ...ui.roomWorkState,
        active_wakeups: (ui.roomWorkState.active_wakeups || []).filter(w => w.id !== wakeupId),
      };
    }
    toast('已关闭定时提醒');
    render();
    return refresh();
  }
  if (action === 'resume-room-task') {
    if (!ui.roomId) return;
    const targetRoomId = ui.roomId;
    const taskObj = element.dataset.taskId
      ? (roomById(targetRoomId)?.tasks || []).find(t => t.id === element.dataset.taskId)
      : selectedRoomTask(roomById(targetRoomId));
    const taskId = element.dataset.taskId || taskObj?.id;
    if (!taskId) return;
    const result = await api(roomPath(targetRoomId) + '/tasks/' + encodeURIComponent(taskId), 'POST', {
      action: 'resume',
      ...(taskObj?.goal_revision ? { goal_revision: taskObj.goal_revision } : {}),
      ...(taskObj?.revision != null ? { revision: taskObj.revision } : {}),
    });
    if (result?.work_state) applyRoomWorkState(targetRoomId, result.work_state);
    ui.workMenuOpen = false;
    toast('已继续推进');
    return render();
  }
  if (action === 'stop-room-task' || action === 'cancel-room-task') {
    if (!ui.roomId) return;
    const room = roomById(ui.roomId);
    const taskId = element.dataset.taskId || selectedRoomTask(room)?.id;
    if (!taskId) return;
    const targetTask = currentRoomTasks(room).find(t => t.id === taskId);
    const isIdleWaiting = Boolean(targetTask && targetTask.status === 'waiting' && !targetTask.gate?.locked && !(targetTask.liveness?.live_session_count > 0));
    const targetRoomId = ui.roomId;
    ui.workMenuOpen = false;
    return openModal(
      `${isIdleWaiting ? '关闭' : '取消'}「${targetTask?.title || '此任务'}」？`,
      '',
      isIdleWaiting
        ? '<p>将从任务面板移除此搁置任务，不影响群内其他对话。</p>'
        : '<p>将立刻停止关联进程并移除此任务。</p>',
      async () => {
        const result = await api(roomPath(targetRoomId) + '/tasks/' + encodeURIComponent(taskId), 'POST', { action: 'cancel' });
        const key = composerKey(targetRoomId);
        if (ui.selectedTaskIdByRoom[key] === taskId) delete ui.selectedTaskIdByRoom[key];
        if (ui.draftTaskByRoom[key]?.id === taskId) delete ui.draftTaskByRoom[key];
        if (result?.work_state) applyRoomWorkState(targetRoomId, result.work_state);
        render();
        toast(`已${isIdleWaiting ? '关闭' : '取消'}「${targetTask?.title || '任务'}」`);
      },
      isIdleWaiting ? '关闭' : '停止',
    );
  }
  if (action === 'dismiss-task-alert') {
    if (!ui.roomId) return;
    const taskId = element.dataset.taskId || selectedRoomTask(roomById(ui.roomId))?.id;
    if (!taskId) return;
    await api(roomPath(ui.roomId) + '/tasks/' + encodeURIComponent(taskId), 'POST', { action: 'dismiss_alert' });
    return refresh();
  }
  if (action === 'dismiss-awaiting-reply') {
    const targetRoomId = element.dataset.targetRoom || ui.roomId;
    if (!targetRoomId) return;
    const isCrossRoom = targetRoomId !== ui.roomId;
    const key = composerKey(targetRoomId);
    if (ui.dismissingRooms.has(key)) return;
    ui.dismissingRooms.add(key);
    const taskId = element.dataset.taskId || null;
    const msgId = element.dataset.msgId || null;
    const hubKey = element.dataset.hubKey || (isCrossRoom ? `q:${targetRoomId}:${msgId || taskId || 'pending'}` : null);
    const targetRoom = roomById(targetRoomId);
    const prevHit = isCrossRoom && targetRoom
      ? (Array.isArray(targetRoom.pending_prompts) ? targetRoom.pending_prompts : (targetRoom.pending_prompt ? [targetRoom.pending_prompt] : []))
          .find(p => (msgId && p.message_id === msgId) || (taskId && p.task_id === taskId))
      : null;
    render();
    try {
      await api(roomPath(targetRoomId) + '/dismiss-awaiting-reply', 'POST', {
        ...(taskId ? { task_id: taskId } : {}), ...(msgId ? { message_id: msgId } : {}),
      });
      if (isCrossRoom) {
        clearRoomPendingPromptOptimistic(targetRoomId, msgId, taskId);
        if (ui.hubCrossReply?.roomId === targetRoomId && (!msgId || ui.hubCrossReply.messageId === msgId)) {
          ui.hubCrossReply = null;
        }
        if (hubKey && targetRoom && prevHit) {
          scheduleHubItemExit(hubKey, {
            kind: 'question',
            item: buildHubQuestionVirtual(targetRoom, prevHit),
            statusText: `已关闭等待 · 「${targetRoom.name || '群聊'}」`,
            tone: 'muted',
            holdMs: 900,
          });
        }
        scheduleRefresh(180);
      }
    } finally {
      if (!isCrossRoom && key === composerKey(ui.roomId)) await refresh();
      ui.dismissingRooms.delete(key);
      render();
    }
    return;
  }
  if (action === 'clear-room-task') {
    const roomId = ui.roomId;
    if (!roomId) return;
    const key = composerKey(roomId);
    const taskId = element.dataset.taskId || selectedRoomTask(roomById(roomId))?.id;
    const url = taskId ? roomPath(roomId) + '/tasks/' + encodeURIComponent(taskId) : roomPath(roomId) + '/tasks';
    await api(url, 'POST', { action: 'clear' });
    if (taskId && ui.selectedTaskIdByRoom[key] === taskId) delete ui.selectedTaskIdByRoom[key];
    if (taskId && ui.draftTaskByRoom[key]?.id === taskId) delete ui.draftTaskByRoom[key];
    return refresh();
  }
  if (action === 'scroll-to-work') {
    const messages = $('.messages');
    if (messages?._summonChatScroll?.toBottom) messages._summonChatScroll.toBottom(true);
    else if (messages) messages.scrollTo({ top: messages.scrollHeight, behavior: 'smooth' });
    return;
  }
  if (action === 'open-file') return openReference({ kind:'file',id });
  if (action === 'open-attachment') {
    const url = element?.dataset?.url || '';
    const view = element?.dataset?.view || '';
    const fileId = element?.dataset?.fileId || '';
    const name = element?.dataset?.name || 'file';
    if (window.SummonDesktop?.openAttachment && url) {
      try {
        await window.SummonDesktop.openAttachment({ url, name });
      } catch (error) {
        const message = String(error?.message || '').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim();
        toast(message || '无法使用默认程序打开文件', true);
      }
      return;
    }
    if (fileId) return openReference({ kind: 'file', id: fileId });
    if (view) { window.open(view, '_blank', 'noopener,noreferrer'); return; }
    if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
    return;
  }
  if (action === 'add-file') return openFileEdit(null, { kind, id:element.dataset.space });
  if (action === 'add-wakeup' || action === 'edit-wakeup') return openWakeupEdit(wakeupById(id),element.dataset.room);
  if (action === 'toggle-wakeup') {
    const item = wakeupById(id);
    if (!item) return;
    await wakeupRequest(item,{ enabled:!item.enabled });
    await refresh();
    if ($('#modal')?.open && $('#modal')?.classList.contains('settings-modal') && ui.settingsTab === 'wakeups') void loadSettingsTabData('wakeups');
    return;
  }
  if (action === 'delete-wakeup') {
    const item = wakeupById(id) || (ui.summonDetail?.upcoming_reminders || []).find(w => w.id === id);
    if (!item || !confirm('确认删除这条订阅/提醒规则？')) return;
    await api('/api/wakeups/' + encodeURIComponent(item.id), 'DELETE', { revision: item.revision });
    toast('订阅规则已删除');
    await refresh();
    if ($('#modal')?.open && $('#modal')?.classList.contains('settings-modal') && ui.settingsTab === 'wakeups') void loadSettingsTabData('wakeups');
    if (ui.detailOpen && isSummonHubRoom(ui.roomId)) void loadSummonDetail({ silent: true });
    return;
  }
  if (action === 'prompt-select-all') {
    const msgId = element.dataset.msgId, qid = element.dataset.qid;
    const targetRoomId = element.dataset.targetRoom || null;
    if (!msgId || !qid) return;
    const resolved = resolvePromptTarget(msgId, targetRoomId);
    const q = resolved?.message?.prompt?.questions?.find(item => item.id === qid);
    if (!q?.options?.length) return;
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    const allIds = q.options.map(opt => opt.id);
    const allSelected = allIds.every(id => qDraft.selected.includes(id));
    qDraft.selected = allSelected ? [] : allIds;
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    render();
    return;
  }
  if (action === 'prompt-toggle') {
    const msgId = element.dataset.msgId, qid = element.dataset.qid, optId = element.dataset.optId, mode = element.dataset.mode;
    if (!msgId || !qid || !optId) return;
    const instant = element.dataset.instant === '1' && mode !== 'multi';
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    if (mode === 'multi') {
      const idx = qDraft.selected.indexOf(optId);
      if (idx >= 0) qDraft.selected.splice(idx, 1);
      else qDraft.selected.push(optId);
    } else if (instant) {
      qDraft.selected = [optId];
      qDraft.custom = '';
    } else {
      qDraft.selected = qDraft.selected[0] === optId ? [] : [optId];
      if (qDraft.selected.length) qDraft.custom = '';
    }
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    if (instant) {
      return submitPromptCard(msgId, element.dataset.targetRoom || null);
    }
    render();
    return;
  }
  if (action === 'prompt-dock-collapse') {
    const key = element.dataset.dockKey;
    if (key) {
      ui.collapsedPromptDocks.add(key);
      ui.expandedPromptDocks.delete(key);
    }
    return render();
  }
  if (action === 'prompt-dock-expand') {
    const key = element.dataset.dockKey;
    if (key) ui.collapsedPromptDocks.delete(key);
    return render();
  }
  if (action === 'prompt-dock-toggle-form') {
    const key = element.dataset.dockKey;
    if (key) {
      ui.collapsedPromptDocks.delete(key);
      if (ui.expandedPromptDocks.has(key)) ui.expandedPromptDocks.delete(key);
      else ui.expandedPromptDocks.add(key);
    }
    return render();
  }
  if (action === 'jump-to-prompt-msg') {
    const msgId = element.dataset.msgId;
    if (!msgId) return;
    const anchor = $('.messages [data-message-id="' + CSS.escape(msgId) + '"]');
    if (anchor) {
      anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
      anchor.classList.add('is-flash-highlight');
      setTimeout(() => anchor.classList.remove('is-flash-highlight'), 1400);
    }
    return;
  }
  if (action === 'prompt-secret-open') {
    return openSecretPromptModal(element.dataset.msgId, element.dataset.targetRoom || null);
  }
  if (action === 'prompt-submit') {
    return submitPromptCard(element.dataset.msgId, element.dataset.targetRoom || null);
  }
  if (action === 'prompt-skip') {
    return skipPromptCard(element.dataset.msgId, element.dataset.targetRoom || null);
  }
  if (action === 'exec-prompt-toggle-secret') {
    const key = element.dataset.execKey;
    if (!key) return;
    const next = !isExecPromptSecret(key, element.dataset.question || '');
    ui.execPromptMasked.set(key, next);
    return render();
  }
  if (action === 'exec-prompt-select') {
    const key = element.dataset.execKey, choiceId = element.dataset.choiceId;
    if (!key || !choiceId) return;
    ui.execPromptDrafts.set(key, choiceId);
    return submitExecPromptCard(key, choiceId);
  }
  if (action === 'exec-prompt-submit') {
    return submitExecPromptCard(element.dataset.execKey);
  }
  if (action === 'exec-prompt-skip') {
    return skipExecPromptCard(element.dataset.execKey);
  }
  if (action === 'more-list') {
    const page = ui.listPages[kind], endpoint = element.dataset.endpoint, navigation = ui.navigationSeq;
    if (!page?.next_cursor) return;
    const next = await api(endpoint + (endpoint.includes('?') ? '&cursor=' : '?cursor=') + encodeURIComponent(page.next_cursor));
    if (navigation === ui.navigationSeq && ui.listPages[kind]?.next_cursor === page.next_cursor) { setListPage(kind,next,true); render(); }
    return;
  }
  if (action === 'check-work-engine') return checkWorkEngine(id);
  if (action === 'open-engine-files') return openEngineFilesModal(id);
  if (action === 'open-engine-file') return openEngineFileModal(element.dataset.engineId, element.dataset.path);
  if (action === 'open-bot-folder-file') return openBotFolderFileModal(element.dataset.botId, element.dataset.path);
  if (action === 'new-bot-folder-file') return openBotFolderFileModal(element.dataset.botId, null);
  if (action === 'edit-workspace') return editWorkspace(state.workspaces.find(item => item.id === id));
}
function field(label, name, value = '', options = {}) {
  const { type = 'text', placeholder = '', help = '', required = false, rows, min, list, step } = options;
  const control = type === 'textarea' ? `<textarea id="field-${name}" name="${name}" ${required ? 'required' : ''} ${rows ? `rows="${rows}"` : ''} placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input id="field-${name}" name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''} ${min != null ? `min="${min}"` : ''} ${list ? `list="${esc(list)}"` : ''} ${step ? `step="${step}"` : ''} placeholder="${esc(placeholder)}">`;
  return `<div class="form-field"><label for="field-${name}">${esc(label)}</label>${control}${help ? `<small>${esc(help)}</small>` : ''}</div>`;
}
function selectField(label, name, options, value, help = '') { return `<div class="form-field"><label for="field-${name}">${label}</label><select id="field-${name}" name="${name}">${options.map(option => `<option value="${esc(option.value)}" ${option.value === value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>${help ? `<small>${esc(help)}</small>` : ''}</div>`; }
function botOptions() { return state.bots.map(bot => ({ value: bot.id, label: bot.name })); }
function openModal(title, description, content, save, submitLabel = '保存') {
  const modal = $('#modal');
  if (modal.open && modal.classList.contains('settings-modal')) ui.returnToSettingsTab = ui.settingsTab;
  captureMotion($('#modal-content'));
  modal.classList.remove('create-bot-modal', 'settings-modal', 'field-modal'); ui.menu = null; renderTopbar();
  const header = `<div class="modal-header"><div><h2>${esc(title)}</h2>${description ? `<p>${esc(description)}</p>` : ''}</div><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close',17)}</button></div>`;
  $('#modal-content').innerHTML = header + (save ? `<form id="modal-form" class="modal-form">${content}<div class="form-error" role="alert"></div><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">取消</button><button class="primary-button" type="submit">${esc(submitLabel)}</button></div></form>`
    : `<div class="modal-form read-modal">${content}</div>`);
  if (save) $('#modal-form').onsubmit = async event => {
    event.preventDefault(); const form = event.target; const button = $('button[type=submit]', form); const error = $('.form-error', form); error.textContent = ''; button.disabled = true;
    try { await save(new FormData(form), form); if (modal.open && $('#modal-form') === form) await closeModal(modal); await refresh(); } catch (cause) { if (form.isConnected) error.textContent = cause.message; else toast(cause.message, true); } finally { button.disabled = false; }
  };
  showModal(modal);
}
function closeFloatingMenus() {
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
    }
  }
  for (const menu of document.querySelectorAll('.context-menu,.floating-context-menu')) menu.remove();
  for (const button of document.querySelectorAll('[data-action="owner-click"],[data-action="toggle-apps"],[data-action="toggle-chat-menu"],[data-action="toggle-draft-workspace"],[data-action="toggle-attach-menu"],[data-action="hub-filter-toggle"]')) button.setAttribute('aria-expanded', 'false');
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
function openMessageContextMenu(messageId, x, y) {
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
function openHomeEntryContextMenu(key, x, y) {
  const entry = [...buildHomeEntries(state.rooms), ...buildHomeEntries(state.archivedRooms || [])].find(item => item.key === key);
  if (!entry) return;
  const avatarHtml = groupAvatar(entry.room, 28, `ctx:group:${entry.id}`);
  if (entry.isHub) {
    openFloatingContextMenu(x, y, `
      <div class="floating-menu-preview">
        <div class="floating-menu-preview-head">${avatarHtml}<strong>${esc(entry.title)}</strong></div>
        <div class="floating-menu-preview-bubble">${esc(entry.fullPreview)}</div>
      </div>
      <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}">${icon('info', 16)}<span>提醒与偏好</span></button>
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
      <button type="button" class="floating-menu-item" data-action="restore-room" data-id="${esc(entry.roomId)}">${icon('archiveRestore', 16)}<span>移出归档</span></button>
      <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}">${icon('info', 16)}<span>群聊详情</span></button>
    `);
    return;
  }
  const pinned = isPinnedEntry(key);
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
    <button type="button" class="floating-menu-item" data-action="home-pin" data-key="${esc(key)}">${icon('pin', 16)}<span>${pinned ? '取消置顶' : '置顶'}</span></button>
    <button type="button" class="floating-menu-item" data-action="home-toggle-move">${icon('folder', 16)}<span>移动到</span>${icon('chevronDown', 15)}</button>
    <div class="floating-menu-sub" hidden>${folderOptions}</div>
    <button type="button" class="floating-menu-item" data-action="home-details" data-room="${esc(entry.roomId)}">${icon('info', 16)}<span>群聊详情</span></button>
    ${entry.room.archivable ? `<div class="floating-menu-sep"></div>
    <button type="button" class="floating-menu-item" data-action="archive-room" data-id="${esc(entry.roomId)}">${icon('archive', 16)}<span>归档到群助手</span></button>` : ''}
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
document.addEventListener('contextmenu', event => {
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
});
document.addEventListener('wheel', event => {
  if (document.querySelector('.floating-context-menu') && !event.target.closest?.('.floating-context-menu')) closeFloatingMenus();
}, { passive: true });
document.addEventListener('click', event => {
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
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (window.SummonSecretInput?.isOpen?.()) return;
    if (ui.searchOpen && event.target?.id === 'room-search') { ui.searchOpen = false; ui.roomQuery = ''; renderTopbar(); return; }
    if (ui.workMenuOpen) { ui.workMenuOpen = false; render(); return; }
    closeFloatingMenus();
    const lb = $('#lightbox'); if (lb && !lb.hidden) { lb.hidden = true; lb.innerHTML = ''; }
    if (ui.view === 'overview' && !$('#modal')?.open && globalThis.SummonCanvasOverview?.closeInspectorIfOpen()) return;
    if (ui.detailOpen && !$('#modal')?.open) { ui.detailOpen = false; ui.profileBotId = null; render(); }
  }
});
document.addEventListener('summon-selection-warning', event => toast(event.detail, true));
document.addEventListener('input', event => {
  if (event.target.id === 'display-zoom') return changeDisplayPreference('zoom', Number(event.target.value));
  if (event.target.id === 'display-font') return changeDisplayPreference('font', Number(event.target.value));
  if (event.target.id === 'create-bot-name') $('#create-bot-submit').disabled = !event.target.value.trim();
  if (event.target.id === 'message-input') {
    const el = event.target;
    const form = composerFormOf(el);
    if (isRichComposer(el)) {
      const read = readComposerEditor(el);
      if (!read.text && !read.mentionIds.length && el.innerHTML) el.innerHTML = '';
      if (form?.dataset.roomId) {
        ui.drafts[composerKey(form.dataset.roomId)] = read.text;
        reportComposingSignal(form.dataset.roomId, Boolean(read.text.trim()));
      }
      syncComposerMentionPopover(el);
    } else if (form?.dataset.roomId) {
      ui.drafts[composerKey(form.dataset.roomId)] = el.value;
      reportComposingSignal(form.dataset.roomId, Boolean(el.value.trim()));
    }
    resizeComposer(el);
    schedulePersistClientSession(500);
  }
  if (event.target.id === 'room-search') { ui.roomQuery = event.target.value; renderTopbar(); }
  if (event.target.matches('.prompt-custom-input')) {
    const msgId = event.target.dataset.msgId, qid = event.target.dataset.qid, mode = event.target.dataset.mode;
    const draft = getPromptDraft(msgId);
    const qDraft = draft[qid] || { selected: [], custom: '' };
    qDraft.custom = event.target.value;
    if (mode === 'single' && qDraft.custom.trim()) {
      qDraft.selected = [];
      const card = event.target.closest('.prompt-card');
      for (const btn of $$('.prompt-option.selected', event.target.closest('.prompt-question') || card)) {
        btn.classList.remove('selected');
        btn.setAttribute('aria-pressed', 'false');
      }
    }
    draft[qid] = qDraft;
    ui.activePromptMsgId = msgId;
    syncPromptSubmitButton(msgId, event.target.closest('.prompt-card'), event.target.dataset.targetRoom || null);
  }
  if (event.target.matches('.exec-prompt-input')) {
    const key = event.target.dataset.execKey;
    ui.execPromptDrafts.set(key, event.target.value);
    const card = event.target.closest('.exec-pending-card');
    const submitBtn = card?.querySelector('[data-action="exec-prompt-submit"]');
    if (submitBtn) submitBtn.disabled = !ui.protocolReady || ui.execPromptBusy.has(key) || !event.target.value.trim();
  }
});
document.addEventListener('mousedown', event => {
  const mentionBtn = event.target?.closest?.('[data-action="pick-inline-mention"]');
  if (mentionBtn) {
    event.preventDefault();
    return;
  }
  if (composerMentionState.open && !event.target?.closest?.('.composer-mention-popover') && event.target?.id !== 'message-input' && !event.target?.closest?.('#message-input')) {
    closeComposerMentionPopover();
  }
});
document.addEventListener('keyup', event => {
  if (event.target?.id === 'message-input' && isRichComposer(event.target)) {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      syncComposerMentionPopover(event.target);
    }
  }
});
document.addEventListener('mouseup', event => {
  const editor = event.target?.id === 'message-input' ? event.target : event.target?.closest?.('#message-input');
  if (editor && isRichComposer(editor)) {
    requestAnimationFrame(() => syncComposerMentionPopover(editor));
  }
});
document.addEventListener('keydown', event => {
  if (window.SummonSecretInput?.isOpen?.()) return;
  const target = event.target?.id === 'message-input' ? event.target : event.target?.closest?.('#message-input') || event.target;
  if (target?.id === 'message-input' && isRichComposer(target)) {
    if (composerMentionState.open && composerMentionState.candidates.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        composerMentionState.activeIndex = (composerMentionState.activeIndex + 1) % composerMentionState.candidates.length;
        renderComposerMentionPopover(target);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        composerMentionState.activeIndex = (composerMentionState.activeIndex - 1 + composerMentionState.candidates.length) % composerMentionState.candidates.length;
        renderComposerMentionPopover(target);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.isComposing) {
        event.preventDefault();
        const chosen = composerMentionState.candidates[composerMentionState.activeIndex];
        if (chosen) insertInlineMention(target, chosen);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeComposerMentionPopover();
        return;
      }
    }
    if (event.key === 'Backspace' && !event.isComposing) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && sel.isCollapsed) {
        let chipToRemove = null;
        if (sel.anchorNode === target && sel.anchorOffset > 0) {
          const prev = target.childNodes[sel.anchorOffset - 1];
          if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('inline-mention-chip')) chipToRemove = prev;
        } else if (sel.anchorNode?.nodeType === Node.TEXT_NODE && sel.anchorOffset === 0) {
          const prev = sel.anchorNode.previousSibling;
          if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('inline-mention-chip')) chipToRemove = prev;
        }
        if (chipToRemove) {
          event.preventDefault();
          chipToRemove.remove();
          const form = composerFormOf(target);
          const read = readComposerEditor(target);
          if (!read.text && !read.mentionIds.length) target.innerHTML = '';
          if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = read.text;
          resizeComposer(target);
          syncComposerMentionPopover(target);
          schedulePersistClientSession(500);
          return;
        }
      }
    }
  }
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  if (target?.id === 'message-input') {
    event.preventDefault();
    const button = $('#message-form button[type=submit]');
    if (!button?.disabled) $('#message-form')?.requestSubmit();
    return;
  }
  if (target.matches?.('.exec-prompt-input')) {
    event.preventDefault();
    void submitExecPromptCard(target.dataset.execKey).catch(error => toast(error.message, true));
    return;
  }
  if (target.matches?.('.prompt-custom-input')) {
    event.preventDefault();
    void submitPromptCard(target.dataset.msgId, target.dataset.targetRoom || null).catch(error => toast(error.message, true));
    return;
  }
  const execCard = target.closest?.('.exec-pending-card');
  if (execCard && !target.matches?.('[data-action="exec-prompt-skip"]')) {
    const key = execCard.dataset.execKey;
    if (key && String(ui.execPromptDrafts.get(key) ?? '').trim()) {
      event.preventDefault();
      void submitExecPromptCard(key).catch(error => toast(error.message, true));
      return;
    }
  }
  const promptCard = target.closest?.('.prompt-card[data-prompt-msg]:not(.is-answered)');
  if (promptCard && !target.matches?.('[data-action="prompt-skip"]')) {
    const msgId = promptCard.dataset.promptMsg;
    const targetRoomId = promptCard.dataset.targetRoom || null;
    const resolved = resolvePromptTarget(msgId, targetRoomId);
    if (resolved?.message?.prompt && isPromptReady(resolved.message.prompt, ui.promptDrafts.get(msgId))) {
      event.preventDefault();
      void submitPromptCard(msgId, targetRoomId).catch(error => toast(error.message, true));
      return;
    }
  }
  if (ui.activePromptMsgId && ui.view === 'chat' && !$('#modal')?.open &&
      (!target || target === document.body || target.matches?.('.messages, .message-bubble'))) {
    const msgId = ui.activePromptMsgId;
    const resolved = resolvePromptTarget(msgId, null);
    const timeline = resolved && !resolved.crossRoom ? mergedRoomMessages(ui.roomId, ui.messages) : [];
    if (resolved?.message?.prompt && (resolved.crossRoom || !findPromptAnswer(resolved.message, timeline)) && isPromptReady(resolved.message.prompt, ui.promptDrafts.get(msgId))) {
      event.preventDefault();
      void submitPromptCard(msgId, resolved.crossRoom ? resolved.room.id : null).catch(error => toast(error.message, true));
    }
  }
});
document.addEventListener('compositionstart', event => { if (event.target.id === 'message-input') event.target._composing = true; });
document.addEventListener('compositionend', event => {
  if (event.target.id === 'message-input') {
    event.target._composing = false;
    const form = composerFormOf(event.target);
    if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = getComposerText(event.target);
    syncComposerMentionPopover(event.target);
    resizeComposer(event.target);
    schedulePersistClientSession(500);
  }
});
window.addEventListener('pagehide', () => { persistClientSession(); });
window.addEventListener('blur', () => { if (sessionPersistTimer) persistClientSession(); });
document.addEventListener('paste', event => {
  if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
  const target = event.target;
  if (target && !target.closest?.('.conversation') && target.id !== 'message-input') return;
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    void addAttachments(ui.roomId, files);
    return;
  }
  const editor = target?.id === 'message-input' ? target : target?.closest?.('#message-input');
  if (editor && isRichComposer(editor)) {
    const plain = event.clipboardData?.getData('text/plain');
    if (typeof plain === 'string') {
      event.preventDefault();
      if (!document.execCommand?.('insertText', false, plain)) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const textNode = document.createTextNode(plain);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      const form = composerFormOf(editor);
      if (form?.dataset.roomId) ui.drafts[composerKey(form.dataset.roomId)] = getComposerText(editor);
      syncComposerMentionPopover(editor);
      resizeComposer(editor);
      schedulePersistClientSession(500);
    }
  }
});
document.addEventListener('dragover', event => {
  if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
  if (event.dataTransfer?.types?.includes('Files') && event.target?.closest?.('.conversation')) {
    event.preventDefault();
  }
});
document.addEventListener('drop', event => {
  if (!ui.roomId || ui.creatingRoom || ui.view !== 'chat') return;
  if (!event.target?.closest?.('.conversation')) return;
  const files = [...(event.dataTransfer?.files || [])];
  if (!files.length) return;
  event.preventDefault();
  void addAttachments(ui.roomId, files);
});
window.SummonDesktop?.onNativeFileDrop?.(async payload => {
  const roomId = ui.roomId, generation = ui.nodeGeneration;
  if (!roomId || ui.creatingRoom || ui.view !== 'chat') return;
  const items = Array.isArray(payload?.files) ? payload.files : [];
  if (!items.length) return;
  const target = typeof payload?.x === 'number' && typeof payload?.y === 'number'
    ? document.elementFromPoint(payload.x, payload.y)
    : null;
  if (target && !target.closest?.('.conversation') && document.querySelector('.conversation')) return;
  if (!Array.isArray(state.workspaces) || !state.workspaces.length) {
    try { state.workspaces = await readList('/api/workspaces'); } catch {}
    if (generation !== ui.nodeGeneration) return;
  }
  const filesToUpload = [];
  let linkedAny = false;
  for (const meta of items) {
    const wsRef = meta?.path ? matchAuthorizedWorkspaceFile(meta.path) : null;
    if (wsRef) {
      addDraftReference(roomId, wsRef);
      toast(`已关联工作区活文件：${wsRef.path}`);
      linkedAny = true;
      continue;
    }
    if (Number(meta?.size) > attachmentMaxBytes) {
      toast(`${meta?.name || '文件'} 超过 100 MB，请选择小一些的文件。`, true);
      continue;
    }
    try {
      const bytes = await window.SummonDesktop.readDroppedFile(meta.dropId);
      if (generation !== ui.nodeGeneration) return;
      const file = new File([new Uint8Array(bytes)], meta.name || 'file', { type: meta.mime || 'application/octet-stream' });
      window.SummonDesktop.registerFilePath?.(file, meta.path || '');
      filesToUpload.push(file);
    } catch (error) {
      toast(error?.message || `读取 ${meta?.name || '文件'} 失败`, true);
    }
  }
  if (linkedAny && !filesToUpload.length) {
    render();
    void persistClientSession();
  }
  if (filesToUpload.length) {
    void addAttachments(roomId, filesToUpload);
  }
});
document.addEventListener('submit', event => {
  const form = event.target;
  if (form.id === 'local-profile-form') {
    event.preventDefault();
    if (ui.userProfileSaving) return;
    const displayName = String(form.elements.name?.value || '').trim();
    if (displayName.length < 1 || displayName.length > 24) {
      toast('名字需要 1–24 个字', true);
      return;
    }
    if (!ui.protocolReady) {
      toast('服务尚未连接，请稍后再试', true);
      return;
    }
    ui.userProfileSaving = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    void api('/api/user-profile', 'PUT', { displayName })
      .then(saved => {
        state.userProfile = saved;
        saveLocalProfile({ localAccepted: true });
        ui.lastSidebarHtml = null;
        ui.lastMainHtml = null;
        render();
        toast('名字已保存');
      })
      .catch(error => toast(userProfileErrorMessage(error, '保存名字失败，请稍后重试'), true))
      .finally(() => {
        ui.userProfileSaving = false;
        if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
        refreshOpenSettingsBody();
      });
    return;
  }
  if (form.id === 'host-profile-form') {
    event.preventDefault();
    if (ui.hostProfileSaving || !ui.protocolReady || !state.hostProfile?.loaded) return;
    const content = String(form.elements.content?.value || '');
    ui.hostProfileSaving = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    const payload = { content, ...(typeof state.hostProfile?.mtime_ms === 'number' ? { expected_mtime_ms: state.hostProfile.mtime_ms } : {}) };
    void api('/api/host-profile', 'PUT', payload)
      .then(saved => {
        state.hostProfile = { content: String(saved?.content || ''), updated_at: saved?.updated_at || null, mtime_ms: Number(saved?.mtime_ms) || 0, loaded: true };
        toast(state.hostProfile.content ? '我的画像已保存' : '我的画像已清空');
      })
      .catch(error => {
        toast(error.message || '保存失败', true);
        if (error?.status === 409) void loadSettingsTabData('general');
      })
      .finally(() => {
        ui.hostProfileSaving = false;
        if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
        refreshOpenSettingsBody();
      });
    return;
  }
  if (form.id === 'room-memory-form') {
    event.preventDefault();
    const targetRoomId = form.dataset.roomId || ui.roomId;
    const loadedMem = ui.roomMemory?.roomId === targetRoomId && ui.roomMemory.loaded ? ui.roomMemory : null;
    if (!targetRoomId || !loadedMem || ui.roomMemorySaving || !ui.protocolReady) return;
    const content = String(form.elements.content?.value || '');
    ui.roomMemorySaving = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    const payload = { content, ...(typeof loadedMem.mtime_ms === 'number' ? { expected_mtime_ms: loadedMem.mtime_ms } : {}) };
    void api(roomPath(targetRoomId) + '/memory', 'PUT', payload)
      .then(saved => {
        ui.roomMemory = {
          roomId: targetRoomId,
          content: String(saved?.content || ''),
          updated_at: saved?.updated_at || null,
          mtime_ms: Number(saved?.mtime_ms) || 0,
          entry_count: Number(saved?.entry_count) || 0,
          loaded: true,
        };
        ui.roomMemoryDraft = null;
        toast(ui.roomMemory.content ? '项目活规矩已保存' : '项目活规矩已清空');
      })
      .catch(error => {
        toast(error.message || '保存项目活规矩失败', true);
        if (error?.status === 409) {
          ui.roomMemoryDraft = null;
          void loadRoomMemory(targetRoomId, { silent: true });
        }
      })
      .finally(() => {
        ui.roomMemorySaving = false;
        if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
        scheduleRender();
      });
    return;
  }
  if (form.id !== 'message-form') return;
  event.preventDefault();
  void submitRoomMessage(form).catch(error => toast(error.message,true));
});

async function submitRoomMessage(form) {
  if (form.dataset.roomId === DRAFT_ROOM_ID) {
    return submitDraftGroupMessage(form.elements.content.value);
  }
  const room = roomById(form.dataset.roomId);
  if (!room || sendBusy(room.id)) return;
  const editor = $('#message-input', form);
  const { text, mentionIds } = readComposerEditor(editor);
  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id)] || [];
  if (!text.trim() && !attachments.length && !references.length) return;
  reportComposingSignal(room.id, false);
  closeComposerMentionPopover();
  if (isSummonHubRoom(room) && ui.hubCrossReply) {
    const target = ui.hubCrossReply;
    const targetRoom = roomById(target.roomId);
    const targetMembers = targetRoom?.members || [];
    const mentions = target.senderId && target.senderId !== 'user' && target.senderId !== 'system' && targetMembers.includes(target.senderId)
      ? [target.senderId]
      : [];
    const crossPayload = {
      text,
      mentions,
      references,
      attachments: attachments.map(item => ({ kind: 'file', id: item.attachment.id })),
      ...(target.messageId ? { reply_to: messageRef(target.messageId) } : {}),
      ...(target.taskId ? { task_id: target.taskId } : {}),
      clientId: newClientId(),
    };
    const sendKey = composerKey(room.id);
    ui.sendingRooms.add(sendKey);
    render();
    try {
      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload);
      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);
      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];
      ui.hubCrossReply = null;
      clearRoomPendingPromptOptimistic(target.roomId, target.messageId, target.taskId);
      if (target.hubKey && target.hubItem) {
        scheduleHubItemExit(target.hubKey, {
          kind: 'question',
          item: target.hubItem,
          statusText: `已回复至「${target.roomName}」`,
          tone: 'ok',
          holdMs: 1200,
        });
      } else {
        toast(`已回复至「${target.roomName}」`);
      }
      scheduleRefresh(180);
    } finally {
      ui.sendingRooms.delete(sendKey);
      render();
    }
    return;
  }
  const tweakingIdea = isSummonHubRoom(room) ? ui.draftIdeaTweak : null;
  let finalText = text;
  let mentions = extractMentionsFromText(room, text, [...mentionIds, ...selectedMentions(room)]);
  if (tweakingIdea) {
    const eggId = tweakingIdea.source_bot_id || eggBotMember()?.id || null;
    if (eggId && (room.members || []).includes(eggId) && !mentions.includes(eggId)) {
      mentions = [...mentions, eggId];
    }
    const cleanBody = text.trim();
    const prefix = `关于建议「${tweakingIdea.title || '协作建议'}」`;
    finalText = cleanBody ? `${prefix}：${cleanBody}` : prefix;
  }
  const payload = { text: finalText, mentions, references, attachments:attachments.map(item => ({ kind:'file',id:item.attachment.id })),
    ...(ui.draftReplies[composerKey(room.id)] ? { reply_to:messageRef(ui.draftReplies[composerKey(room.id)].id) } : {}),
    ...(ui.draftTaskByRoom[composerKey(room.id)]?.id ? { task_id:ui.draftTaskByRoom[composerKey(room.id)].id } : {}) };
  const entry = queueLocalMessage(room.id,payload,attachments);
  for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);
  ui.drafts[composerKey(room.id)] = ''; ui.draftTargets[composerKey(room.id)] = []; ui.draftAttachments[composerKey(room.id)] = []; ui.draftReferences[composerKey(room.id)] = [];
  delete ui.draftReplies[composerKey(room.id)];
  delete ui.draftTaskByRoom[composerKey(room.id)];
  if (tweakingIdea) {
    ui.draftIdeaTweak = null;
    state.openIdeas = (state.openIdeas || []).filter(item => item.id !== tweakingIdea.id);
    if (state.fieldSummary) state.fieldSummary.open_ideas = state.openIdeas.length;
    scheduleHubItemExit(`idea:${tweakingIdea.id}`, {
      kind: 'idea',
      item: buildHubIdeaVirtual(tweakingIdea),
      statusText: '已交由 EggBot 微调',
      tone: 'ok',
      holdMs: 950,
    });
    void api(`/api/field/ideas/${encodeURIComponent(tweakingIdea.id)}/action`, 'POST', { action: 'dismiss', dispatch: false }).catch(() => {});
  }
  await sendLocalMessage(entry,true);
  scheduleIdleGapPresence(room.id);
}

document.addEventListener('change', event => {
  const el = event.target?.closest?.('[data-field-setting]');
  if (!el) return;
  const key = el.dataset.fieldSetting;
  const current = state.fieldOverview?.proactive_settings || state.proactiveSettings || {
    implicit_proactive_enabled: true,
    quiet_hours: { enabled: true, start: '23:00', end: '08:00' },
  };
  const quiet = { ...(current.quiet_hours || { enabled: true, start: '23:00', end: '08:00' }) };
  if (key === 'implicit_proactive_enabled') {
    void saveProactiveSettingsPatch({ implicit_proactive_enabled: Boolean(el.checked) });
  } else if (key === 'quiet_enabled') {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, enabled: Boolean(el.checked) } });
  } else if (key === 'quiet_start' && el.value) {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, start: el.value } });
  } else if (key === 'quiet_end' && el.value) {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, end: el.value } });
  }
});

$('#modal').addEventListener('click', event => { if (event.target === $('#modal')) { const box = $('#modal').getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeModal(); } });
$('#modal').addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
window.addEventListener('hashchange', () => { const view = location.hash.slice(1); if (tabs.some(tab => tab.id === view) && ui.view !== view) navigate(view); });
// Conversation-first layout, matched to the supplied reference screens.
Object.assign(icons, {
  send: '<path d="M12 21V3m-7 7 7-7 7 7"/>',
  microphone: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>',
  attachment: '<path d="m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L12 3a2.5 2.5 0 0 1 4 3L6 16a1 1 0 0 1-2-2l8-8" transform="translate(1 0)"/>',
  settings: '<path d="m9 3-.5 2.2-2 .8-1.9-1.1-2 3.5L4.2 10v2l-1.6 1.6 2 3.5 2.2-.5 1.7 1.1L9 21h4l.5-2.3 1.7-1.1 2.2.5 2-3.5L17.8 13v-2l1.6-1.6-2-3.5L15.5 7l-2-.8L13 3Z"/><circle cx="11" cy="12" r="3"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  computer: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  file: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M3 9h18"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 14v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6"/>',
});

function botAvatar(botOrId) {
  const bot = typeof botOrId === 'string' ? botById(botOrId) : botOrId;
  const index = Math.max(0, state.bots.findIndex(item => item.id === bot?.id));
  return window.SummonAvatars.normalize({ ...window.SummonAvatars.defaults(bot?.id || '', index), ...(bot?.avatar || {}) });
}
function face(config, size = 60, options = {}) { return window.SummonAvatars ? window.SummonAvatars.render(config, size, options) : `<span class="face-fallback" style="width:${size}px;height:${size}px;background:${esc(config?.color || '#959595')}"></span>`; }
const localProfileKey = 'summon:local-profile:v1';
function readLocalProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(localProfileKey) || '{}');
    return {
      name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 32) : '',
      avatar: typeof raw.avatar === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(raw.avatar) ? raw.avatar : '',
      localAccepted: Boolean(raw.localAccepted),
    };
  } catch {
    return { name: '', avatar: '', localAccepted: false };
  }
}
function saveLocalProfile(patch) {
  const next = { ...readLocalProfile(), ...patch };
  try { localStorage.setItem(localProfileKey, JSON.stringify(next)); } catch {}
  return next;
}
function serverUserProfile() {
  const raw = state.userProfile;
  if (!raw || typeof raw !== 'object') return null;
  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
  const avatarVersion = Number.isSafeInteger(raw.avatarVersion) && raw.avatarVersion > 0 ? raw.avatarVersion : 0;
  const rawPath = typeof raw.avatarPath === 'string' && raw.avatarPath.startsWith('/api/user-profile/avatar') ? raw.avatarPath : '';
  const avatarPath = rawPath
    ? (rawPath.includes('v=') ? rawPath : `${rawPath}${rawPath.includes('?') ? '&' : '?'}v=${avatarVersion}`)
    : null;
  return { displayName, avatarPath, avatarVersion };
}
function userProfileAvatarUrl(profile = serverUserProfile()) {
  if (!profile?.avatarPath) return '';
  return window.SummonHub?.apiPath?.(profile.avatarPath) || profile.avatarPath;
}
function userProfileErrorMessage(error, fallback = '操作失败，请稍后重试') {
  const msg = typeof error?.message === 'string' ? error.message.trim() : '';
  if (msg && /[\u4e00-\u9fff]/.test(msg)) return msg;
  return fallback;
}
function ownerIdentity() {
  const hubState = window.SummonHub?.state;
  const signedIn = Boolean(hubState?.authenticated && hubState?.user);
  const hubUser = signedIn ? hubState.user : null;
  const profile = readLocalProfile();
  const serverProfile = serverUserProfile();
  const cloudName = String(hubUser?.displayName || hubUser?.username || '').trim();
  const serverName = serverProfile?.displayName || '';
  const name = (signedIn ? (cloudName || serverName) : serverName) || cloudName || state.user?.name || state.owner?.name || '用户';
  const hasCustomName = Boolean(name && name !== '用户');
  const sidebarLabel = hasCustomName
    ? name
    : (signedIn ? (cloudName || serverName || '用户') : (profile.localAccepted ? (serverName || '用户') : '登录'));
  const cloudAvatar = hubUser?.avatarUrl || '';
  const localAvatar = userProfileAvatarUrl(serverProfile);
  const customAvatar = signedIn ? (cloudAvatar || localAvatar) : localAvatar;
  return {
    signedIn,
    username: hubUser?.username || '',
    name,
    sidebarLabel,
    customAvatar,
    hasServerAvatar: Boolean(customAvatar),
    localAccepted: profile.localAccepted,
  };
}

function webhookPreferredUrl(item) {
  if (item?.hub_url) return item.hub_url;
  if (item?.short_path) return `${location.origin}${item.short_path}`;
  if (item?.ingest_path) return `${location.origin}${item.ingest_path}`;
  return '';
}

function openWebhookTokenModal(res, title = 'Webhook 已创建（Token 仅显示一次）') {
  const hook = res?.webhook || {};
  const primaryUrl = res?.hub_url || webhookPreferredUrl(hook) || `${location.origin}${res?.ingest_path || ''}`;
  const localUrl = res?.ingest_path ? `${location.origin}${res.ingest_path}` : '';
  const curlExample = res?.curl_example || `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d '{"title":"测试通知","body":"已接入 Summon Bot"}'`;
  const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '入站短链地址（绑定云端中枢后自动获得公网短链）';
  openModal(title, hook.name || '', `
    <div class="webhook-created-box">
      <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" onclick="this.select()"></label>
      <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" onclick="this.select()"></label>
      <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly onclick="this.select()">${esc(curlExample)}</textarea></label>
      ${res?.hub_url && localUrl ? `<label class="form-field"><span>本机直连地址（可选）</span><input type="text" readonly value="${esc(localUrl)}" onclick="this.select()"></label>` : ''}
    </div>`, async () => {}, '我已保存');
}

function webhookFormHtml(room, initial = {}) {
  const botOptions = (room.members || []).filter(m => m !== 'user' && botById(m)).map(id => ({ value: id, label: nameOf(id) }));
  const modeVal = initial.mode || 'notify';
  const botVal = Object.hasOwn(initial, 'bot_id') ? (initial.bot_id || '') : (room.lead_bot_id || '');
  const pushChecked = initial.push_apns !== false ? ' checked' : '';
  const modeField = selectField('入站模式', 'mode', [
    { value: 'notify', label: '静默通知（notify · 直入群并推送手机，不唤醒 Bot）' },
    { value: 'event', label: 'AI 事件（event · 私密投递给指定 Bot 提炼后发群）' },
  ], modeVal);
  const botField = selectField('归属 / 处理 Bot', 'bot_id', [
    { value: '', label: '默认（notify 用系统名义，event 用群主控）' },
    ...botOptions,
  ], botVal);
  const pushField = `<label class="form-field member-choice"><input type="checkbox" name="push_apns"${pushChecked}><span>静默通知同时触发手机 APNs 推送</span></label>`;
  const hintField = `<label class="form-field"><span>AI 处理说明（仅 event 模式生效，可选）</span><textarea name="instructions" rows="3" maxlength="1000" placeholder="例如：把 TeslaMate 行程 JSON 总结成自然口语发到群里，重点提起终点、耗时和续航达成率">${esc(initial.instructions || '')}</textarea></label>`;
  return field('名称', 'name', initial.name || '', { required: true, placeholder: '例如：TeslaMate 行程入站 / CI 构建通知' }) + modeField + botField + pushField + hintField;
}

function openWebhookCreateModal(roomId) {
  const room = roomById(roomId);
  if (!room || isArchivedRoom(room)) return;
  openModal('新建入站 Webhook', room.name, webhookFormHtml(room), async data => {
    const payload = {
      name: String(data.get('name') || '').trim(),
      mode: String(data.get('mode') || 'notify'),
      bot_id: String(data.get('bot_id') || '') || null,
      push_apns: data.get('push_apns') === 'on',
      instructions: String(data.get('instructions') || '').trim(),
    };
    const res = await api(`${roomPath(room.id)}/webhooks`, 'POST', payload);
    await loadCurrent();
    render();
    if (res?.token) {
      setTimeout(() => openWebhookTokenModal(res, 'Webhook 已创建（Token 仅显示一次）'), 60);
    }
  }, '创建 Webhook');
}

function openWebhookEditModal(roomId, item) {
  const room = roomById(roomId);
  if (!room || isArchivedRoom(room) || !item) return;
  const preferredUrl = webhookPreferredUrl(item);
  const metaHtml = `<div class="webhook-edit-meta">
    <div class="webhook-url-line"><span>短链地址</span><code>${esc(preferredUrl)}</code></div>
    <div class="webhook-url-line"><span>Token 预览</span><code>${esc(item.token_preview || 'whk_****')}</code></div>
  </div>`;
  openModal('编辑入站 Webhook', item.name, metaHtml + webhookFormHtml(room, item), async data => {
    const payload = {
      name: String(data.get('name') || '').trim(),
      mode: String(data.get('mode') || item.mode || 'notify'),
      bot_id: String(data.get('bot_id') || '') || null,
      push_apns: data.get('push_apns') === 'on',
      instructions: String(data.get('instructions') || '').trim(),
    };
    await api(`${roomPath(room.id)}/webhooks/${encodeURIComponent(item.id)}`, 'PATCH', payload);
    toast('已保存 Webhook 配置');
    await loadCurrent();
    render();
  }, '保存修改');
}

async function openWebhookLogsModal(roomId, item) {
  const res = await api(`${roomPath(roomId)}/webhooks/${encodeURIComponent(item.id)}/logs?limit=20`);
  const logs = Array.isArray(res?.items) ? res.items : [];
  const sourceLabel = src => ({ hub: '中枢直达', hub_replay: '中枢补推', local: '本机直连', test: '测试' }[src] || src || '本机');
  const statusLabel = row => row.status === 'ok' ? '成功' : row.status === 'deduplicated' ? '已去重' : `失败（${row.error_code || row.http_status || 'error'}）`;
  const rowsHtml = logs.length
    ? `<div class="webhook-logs-list">${logs.map(row => `<div class="webhook-log-item is-${esc(row.status || 'ok')}">
        <div class="webhook-log-head">
          <span class="settings-pill">${esc(sourceLabel(row.source))}</span>
          <strong class="webhook-log-status">${esc(statusLabel(row))}</strong>
          <span class="webhook-log-time">${esc(formatTime(row.at, true))}</span>
        </div>
        ${row.queued_at ? `<div class="webhook-log-sub">离线暂存于 ${esc(formatTime(row.queued_at, true))}，上线后自动补推</div>` : ''}
        ${row.error_message ? `<div class="webhook-log-err">${esc(row.error_message)}</div>` : ''}
        ${row.preview ? `<code class="webhook-log-preview">${esc(row.preview)}</code>` : ''}
      </div>`).join('')}</div>`
    : '<p class="panel-empty">暂无触发记录</p>';
  openModal('最近触发记录', `${item.name} · ${item.short_id || ''}`, rowsHtml, async () => {}, '关闭');
}

function openUserProfileModal() {
  const modal = $('#modal'), content = $('#modal-content');
  if (!modal || !content) return;
  const identity = ownerIdentity();
  const cropState = {
    img: null,
    src: identity.customAvatar || '',
    zoom: 1,
    ox: 0,
    oy: 0,
    dirtyImage: false,
    cleared: false,
    dragging: false,
    startX: 0,
    startY: 0,
    startOx: 0,
    startOy: 0,
  };
  modal.classList.remove('settings-modal', 'create-bot-modal');
  content.innerHTML = `<div class="modal-header"><div><h2>个人资料与头像</h2><p>${identity.signedIn ? '保存后将自动同步至云端账号与全部在线设备' : '保存至本机，用于对话展示与 Bot 称呼'}</p></div>
    <button type="button" class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 20)}</button></div>
    <form class="modal-form profile-editor-form" id="profile-editor-form">
      <div class="profile-avatar-editor">
        <div class="profile-crop-stage" id="profile-crop-stage" title="拖动调整头像位置">
          <canvas id="profile-crop-canvas" width="200" height="200"></canvas>
          <div class="profile-crop-ring" aria-hidden="true"></div>
        </div>
        <div class="profile-crop-controls">
          <label class="profile-zoom-row" id="profile-zoom-row" hidden>
            <span>缩放</span>
            <input type="range" id="profile-zoom-range" min="1" max="3" step="0.02" value="1">
          </label>
          <div class="profile-avatar-btns">
            <label class="secondary-button small-button settings-upload-btn">选择图片<input type="file" id="profile-avatar-file" accept="image/png,image/jpeg,image/webp" hidden></label>
            <button type="button" class="text-button" id="profile-avatar-clear" ${identity.hasServerAvatar ? '' : 'hidden'}>恢复默认</button>
          </div>
          <small class="subtle">支持 JPG / PNG / WebP，拖动裁切圆框并导出高清 512×512 头像</small>
        </div>
      </div>
      <label class="form-field"><span>显示名称</span><input name="displayName" type="text" maxlength="24" required value="${esc(identity.name === '用户' ? '' : identity.name)}" placeholder="输入你的名字（1–24 字）" autocomplete="off"></label>
      <div class="modal-footer"><button type="button" class="secondary-button" data-action="close-modal">取消</button><button type="submit" class="primary-button" id="profile-editor-save">保存资料</button></div>
    </form>`;

  const canvas = $('#profile-crop-canvas', content);
  const ctx = canvas?.getContext('2d');
  const stage = $('#profile-crop-stage', content);
  const zoomRow = $('#profile-zoom-row', content);
  const zoomRange = $('#profile-zoom-range', content);
  const fileInput = $('#profile-avatar-file', content);
  const clearBtn = $('#profile-avatar-clear', content);
  const form = $('#profile-editor-form', content);

  const clampOffsets = size => {
    if (!cropState.img) return;
    const baseScale = Math.max(size / cropState.img.width, size / cropState.img.height);
    const drawW = cropState.img.width * baseScale * cropState.zoom;
    const drawH = cropState.img.height * baseScale * cropState.zoom;
    const maxOx = Math.max(0, (drawW - size) / 2);
    const maxOy = Math.max(0, (drawH - size) / 2);
    cropState.ox = Math.max(-maxOx, Math.min(maxOx, cropState.ox));
    cropState.oy = Math.max(-maxOy, Math.min(maxOy, cropState.oy));
  };

  const drawPreview = (targetCtx = ctx, size = 200) => {
    if (!targetCtx) return;
    targetCtx.clearRect(0, 0, size, size);
    targetCtx.fillStyle = '#eceee8';
    targetCtx.fillRect(0, 0, size, size);
    if (cropState.img && !cropState.cleared) {
      clampOffsets(200);
      const scaleFactor = size / 200;
      const baseScale = Math.max(size / cropState.img.width, size / cropState.img.height);
      const drawW = cropState.img.width * baseScale * cropState.zoom;
      const drawH = cropState.img.height * baseScale * cropState.zoom;
      const x = (size - drawW) / 2 + cropState.ox * scaleFactor;
      const y = (size - drawH) / 2 + cropState.oy * scaleFactor;
      targetCtx.imageSmoothingEnabled = true;
      targetCtx.imageSmoothingQuality = 'high';
      targetCtx.drawImage(cropState.img, x, y, drawW, drawH);
    } else {
      const ch = ([...(form?.elements?.displayName?.value?.trim() || identity.name || 'U')][0] || 'U').toUpperCase();
      targetCtx.fillStyle = '#dfe3d6';
      targetCtx.fillRect(0, 0, size, size);
      targetCtx.fillStyle = '#475443';
      targetCtx.font = `700 ${Math.round(size * 0.4)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      targetCtx.textAlign = 'center';
      targetCtx.textBaseline = 'middle';
      targetCtx.fillText(ch, size / 2, size / 2 + 2);
    }
  };

  const loadImageUrl = (src, isNewUpload = false) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      cropState.img = img;
      cropState.zoom = 1;
      cropState.ox = 0;
      cropState.oy = 0;
      cropState.cleared = false;
      if (isNewUpload) cropState.dirtyImage = true;
      if (zoomRange) zoomRange.value = '1';
      if (zoomRow) zoomRow.hidden = !isNewUpload;
      if (clearBtn) clearBtn.hidden = false;
      drawPreview();
    };
    img.onerror = () => {
      if (isNewUpload) toast('无法读取这张图片，请换一张重试', true);
      else drawPreview();
    };
    img.src = src;
  };

  if (cropState.src) loadImageUrl(cropState.src, false);
  else drawPreview();

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadImageUrl(String(reader.result || ''), true);
    reader.onerror = () => toast('无法读取图片，请换一张重试', true);
    reader.readAsDataURL(file);
  });

  clearBtn?.addEventListener('click', () => {
    cropState.img = null;
    cropState.cleared = true;
    cropState.dirtyImage = false;
    if (zoomRow) zoomRow.hidden = true;
    clearBtn.hidden = true;
    drawPreview();
  });

  zoomRange?.addEventListener('input', () => {
    cropState.zoom = Number(zoomRange.value) || 1;
    cropState.dirtyImage = true;
    drawPreview();
  });

  form?.elements?.displayName?.addEventListener('input', () => {
    if (!cropState.img || cropState.cleared) drawPreview();
  });

  stage?.addEventListener('pointerdown', e => {
    if (!cropState.img || cropState.cleared || !cropState.dirtyImage) return;
    cropState.dragging = true;
    cropState.startX = e.clientX;
    cropState.startY = e.clientY;
    cropState.startOx = cropState.ox;
    cropState.startOy = cropState.oy;
    stage.setPointerCapture(e.pointerId);
  });
  stage?.addEventListener('pointermove', e => {
    if (!cropState.dragging) return;
    cropState.ox = cropState.startOx + (e.clientX - cropState.startX);
    cropState.oy = cropState.startOy + (e.clientY - cropState.startY);
    drawPreview();
  });
  const endDrag = () => { cropState.dragging = false; };
  stage?.addEventListener('pointerup', endDrag);
  stage?.addEventListener('pointercancel', endDrag);

  form.onsubmit = async event => {
    event.preventDefault();
    if (ui.userProfileSaving) return;
    const displayName = String(form.elements.displayName?.value || '').trim();
    if (displayName.length < 1 || displayName.length > 24) {
      toast('名字需要 1–24 个字', true);
      return;
    }
    const saveBtn = $('#profile-editor-save', content);
    ui.userProfileSaving = true;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
    try {
      const signedIn = Boolean(window.SummonHub?.state?.authenticated);
      if (displayName !== identity.name) {
        if (signedIn) await window.SummonHub.updateProfile(displayName);
        else state.userProfile = await api('/api/user-profile', 'PUT', { displayName });
      }
      if (cropState.cleared && identity.hasServerAvatar) {
        if (signedIn) await window.SummonHub.clearAvatar();
        else state.userProfile = await api('/api/user-profile/avatar', 'DELETE', {});
      } else if (cropState.dirtyImage && cropState.img) {
        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = 512;
        exportCanvas.height = 512;
        const exportCtx = exportCanvas.getContext('2d');
        drawPreview(exportCtx, 512);
        const dataUrl = exportCanvas.toDataURL('image/jpeg', 0.92);
        if (signedIn) await window.SummonHub.uploadAvatar(dataUrl);
        else state.userProfile = await api('/api/user-profile/avatar', 'PUT', { dataUrl });
      }
      if (signedIn) {
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      }
      saveLocalProfile({ localAccepted: true });
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      await closeModal(modal);
      render();
      refreshOpenSettingsBody();
      toast(signedIn ? '资料已保存并同步到云端' : '资料已保存');
    } catch (error) {
      toast(userProfileErrorMessage(error, '保存资料失败，请稍后重试'), true);
    } finally {
      ui.userProfileSaving = false;
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存资料'; }
    }
  };
  showModal(modal);
}
function renderUserAvatar(size) {
  const identity = ownerIdentity();
  if (identity.customAvatar) {
    return `<img class="user-avatar" src="${esc(identity.customAvatar)}" width="${size}" height="${size}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover" alt="" aria-hidden="true">`;
  }
  if (identity.signedIn || (identity.name && identity.name !== '用户' && identity.name !== '本地账户')) {
    const ch = [...(identity.name || identity.username || 'U')][0]?.toUpperCase() || 'U';
    const fontSize = Math.max(11, Math.round(size * 0.44));
    return `<span class="user-avatar is-initial" style="width:${size}px;height:${size}px;font-size:${fontSize}px" aria-hidden="true">${esc(ch)}</span>`;
  }
  const iconSize = Math.max(14, Math.round(size * 0.56));
  return `<span class="user-avatar is-guest" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24" width="${iconSize}" height="${iconSize}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.6"/><path d="M5.2 19.2c.9-3.2 3.5-5 6.8-5s5.9 1.8 6.8 5"/></svg></span>`;
}
function avatar(id, large = false, key = '', motionOverride = null) {
  const size = typeof large === 'number' ? large : large ? 104 : 60;
  if (id === 'user') return renderUserAvatar(size);
  if (!botById(id)) return `<span class="system-avatar" style="width:${size}px;height:${size}px">${icon(String(id).startsWith('executor:') ? 'computer' : 'event', Math.round(size * .5))}</span>`;
  const motion = motionOverride ?? (key ? (botActivity(botById(id)).motion || 'idle') : 'idle');
  return `<span class="bot-avatar" style="width:${size}px;height:${size}px" aria-hidden="true">${face(botAvatar(id), size, { key, static: !key, identity: `bot:${id}`, state: motion })}</span>`;
}
function isOpenChatRoom(room) {
  if (!room?.id || ui.view !== 'chat' || ui.creatingRoom) return false;
  const activeNodeId = window.SummonHub?.state?.activeNodeId || '';
  const sameNode = !room._nodeId || room._nodeId === activeNodeId;
  return sameNode && room.id === ui.roomId;
}
function groupAvatar(room, size = 96, key = '') {
  const bots = (room?.members || []).filter(id => botById(id));
  const workingIds = key ? roomWorkingBotIds(room) : new Set();
  const allowMotion = Boolean(key && !isArchivedRoom(room));
  if (isSummonHubRoom(room)) {
    const specialists = bots.filter(id => botById(id)?.role_id !== 'eggbot');
    if (specialists.length === 1) {
      const leadId = specialists[0];
      const isWorking = workingIds.has(leadId);
      const faceKey = allowMotion ? `${key}:${leadId}` : '';
      const liveKey = faceKey && (isWorking || window.SummonAvatars?.has?.(faceKey)) ? faceKey : '';
      return `<span class="group-avatar is-hub-avatar" data-count="1" style="width:${size}px;height:${size}px"><span class="group-face pos-0${isWorking ? ' is-working' : ''}">${avatar(leadId, size, liveKey, allowMotion && isWorking ? 'work' : 'idle')}</span></span>`;
    }
  }
  let members = (bots.length ? bots : (room?.members || []).filter(id => id === 'user')).slice(0, 4);
  if (bots.length > 4 && workingIds.size) {
    const missingWorking = bots.slice(4).filter(id => workingIds.has(id));
    if (missingWorking.length) {
      const next = [...members];
      let slot = next.length - 1;
      for (const wid of missingWorking) {
        while (slot >= 0 && workingIds.has(next[slot])) slot--;
        if (slot < 0) break;
        next[slot--] = wid;
      }
      members = next;
    }
  }
  if (!members.length) return `<span class="group-avatar group-avatar-empty" style="width:${size}px;height:${size}px">${icon('chat', Math.round(size * .6))}</span>`;
  return `<span class="group-avatar" data-count="${members.length}" style="width:${size}px;height:${size}px">${members.map((id, index) => {
    const isWorking = workingIds.has(id);
    const faceKey = allowMotion && botById(id) ? `${key}:${id}` : '';
    const liveKey = faceKey && (isWorking || window.SummonAvatars?.has?.(faceKey)) ? faceKey : '';
    return `<span class="group-face pos-${index}${isWorking ? ' is-working' : ''}">${avatar(id, members.length === 1 ? size : Math.round(size * .64), liveKey, allowMotion && isWorking ? 'work' : 'idle')}</span>`;
  }).join('')}</span>`;
}
function currentBot() {
  const room = roomById(ui.roomId);
  return directRoom(room) ? botById(room.members.find(id => id !== 'user')) : null;
}
function profileBot() { return ui.profileBotId ? botById(ui.profileBotId) : currentBot(); }
function currentAccent() { const bot = currentBot() || (roomById(ui.roomId)?.members || []).map(id => botById(id)).find(Boolean); return bot ? botAvatar(bot).color : '#222222'; }
function ownerName() { return ownerIdentity().name; }
function directRoom(room) { return room?.mode ? room.mode === 'direct' : room?.members?.length === 2 && room.members.includes('user'); }
function botActivity(bot) {
  if (!bot) return { kind:'idle', text:'在线', motion:'idle' };
  if (bot.enabled === false || bot.activity === 'paused') return { kind:'paused', text:'已暂停', motion:'sleep' };
  const execution = [...state.executions, ...(ui.roomExecutions || [])].find(item =>
    (item.bot_id === bot.id || item.execution_actor?.id === bot.id) && ['running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input'].includes(item.status));
  if (execution || bot.activity === 'working') {
    const needsInput = execution && ['needs_input', 'awaiting_input'].includes(execution.status);
    return { kind:'running', text: needsInput ? '等待输入' : '工作中', motion:'work' };
  }
  if (bot.activity === 'error') return { kind:'error', text:'运行异常', motion:'failed' };
  return { kind:'idle', text:'在线', motion:'idle' };
}
function messagePreview(message) {
  if (message?.card) {
    const c = message.card;
    return String(c.summary || c.title || message.content || '动态').replace(/\s+/g, ' ').trim();
  }
  return message?.content?.replace(/\s+/g, ' ').trim()
    || message?.prompt?.title
    || message?.prompt?.questions?.[0]?.label
    || message?.attachments?.map(file => file.name).join('、')
    || (message?.references?.length ? '共享了引用' : '消息');
}
function roomPreview(room) {
  const message = room.lastMessage;
  if (!message) return isSummonHubRoom(room) ? '随手问 · 通知与提醒' : '还没有消息';
  if (message.card) {
    const label = message.card.source_room_name || message.card.title || (message.card.kind === 'reminder' ? '提醒' : message.card.kind === 'idea' ? '建议' : '动态');
    return `${label} · ${messagePreview(message)}`;
  }
  return nameOf(message.senderId) + ' · ' + messagePreview(message);
}
function roomReadMarkers() {
  if (ui.readMarkersEpoch !== ui.historyEpoch || !ui.readMarkers) {
    ui.readMarkersEpoch = ui.historyEpoch;
    try { const saved = JSON.parse(localStorage.getItem('summon:room-read-markers:v1')); ui.readMarkers = saved?.historyEpoch === (ui.historyEpoch ?? null) ? saved.rooms || {} : {}; }
    catch { ui.readMarkers = {}; }
  }
  return ui.readMarkers;
}
function saveRoomReadMarkers() { try { localStorage.setItem('summon:room-read-markers:v1', JSON.stringify({ historyEpoch: ui.historyEpoch ?? null, rooms: ui.readMarkers })); } catch {} }
function markCurrentRoomRead() {
  if (ui.view !== 'chat' || ui.creatingRoom || document.hidden || displayMedia.matches && !ui.mobileRoom || ui.messagesRoomId !== ui.roomId) return;
  const last = ui.messages.at(-1);
  if (!last?.createdAt) return;
  const markers = roomReadMarkers();
  if (compareMessagePosition(last, markers[ui.roomId]) > 0) {
    markers[ui.roomId] = { createdAt:last.createdAt, sequence:last.sequence }; saveRoomReadMarkers();
    renderTopbar();
  }
  scheduleVisibilitySnapshot(ui.roomId);
}
function compareMessagePosition(message, marker) {
  if (!marker) return 1;
  return String(message.createdAt).localeCompare(marker.createdAt ?? marker) || (message.sequence ?? 0) - (marker.sequence ?? 0);
}
function unreadRoomBadge(room) {
  const count = Number(room.unreadCount);
  if (Number.isFinite(count) && count > 0) return `<span class="unread-count" aria-label="${count} 条未读">${count > 99 ? '99+' : count}</span>`;
  const markers = roomReadMarkers(), last = room.lastMessage;
  if (!last?.createdAt) return '';
  if (last.senderId === 'user' || compareMessagePosition(last, markers[room.id]) <= 0) return '';
  const known = ui.messageCache.get(room.id)?.messages?.filter(message => message.senderId !== 'user' && compareMessagePosition(message, markers[room.id]) > 0).length;
  return known ? `<span class="unread-count" aria-label="${known} 条未读">${known > 99 ? '99+' : known}</span>` : '<i class="unread-dot" aria-label="有新消息"></i>';
}
function conversationUpdatedAt(room) { return room?.lastMessage?.createdAt || room?.updatedAt || room?.createdAt || ''; }
function recentConversations(a, b) { return String(conversationUpdatedAt(b)).localeCompare(String(conversationUpdatedAt(a))); }
function renderContactTime(room) {
  const time = room?.lastMessage?.createdAt;
  return time ? `<time class="contact-time" datetime="${esc(time)}" title="${esc(formatTime(time, true))}">${esc(contactTime(time))}</time>` : '';
}
const homeOrgStorageKey = 'summon:homeOrg:v1';
const DEFAULT_FOLDER_ID = '__default__';
function loadHomeOrg() {
  try {
    const raw = JSON.parse(localStorage.getItem(homeOrgStorageKey) || '{}');
    return {
      pinnedKeys: Array.isArray(raw.pinnedKeys) ? raw.pinnedKeys : [],
      folders: Array.isArray(raw.folders) ? raw.folders.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string') : [],
      collapsedIds: Array.isArray(raw.collapsedIds) ? raw.collapsedIds.filter(id => id !== DEFAULT_FOLDER_ID) : [],
    };
  } catch {
    return { pinnedKeys: [], folders: [], collapsedIds: [] };
  }
}
let homeOrg = loadHomeOrg();
function saveHomeOrg() {
  try {
    localStorage.setItem(homeOrgStorageKey, JSON.stringify({
      ...homeOrg,
      collapsedIds: homeOrg.collapsedIds.filter(id => id !== DEFAULT_FOLDER_ID),
    }));
  } catch {}
}
const isPinnedEntry = key => homeOrg.pinnedKeys.includes(key);
const isFolderCollapsed = id => homeOrg.collapsedIds.includes(id);
const folderIdForEntry = key => homeOrg.folders.find(f => Array.isArray(f.keys) && f.keys.includes(key))?.id || null;
function togglePinEntry(key) {
  if (isPinnedEntry(key)) homeOrg.pinnedKeys = homeOrg.pinnedKeys.filter(k => k !== key);
  else homeOrg.pinnedKeys = [...homeOrg.pinnedKeys, key];
  saveHomeOrg(); renderTopbar();
}
function moveEntryToFolder(key, folderId) {
  homeOrg.folders = homeOrg.folders.map(f => {
    const stripped = (f.keys || []).filter(k => k !== key);
    return f.id === folderId ? { ...f, keys: [...stripped, key] } : { ...f, keys: stripped };
  });
  saveHomeOrg(); renderTopbar();
}
function toggleFolderCollapsed(id) {
  if (isFolderCollapsed(id)) homeOrg.collapsedIds = homeOrg.collapsedIds.filter(x => x !== id);
  else homeOrg.collapsedIds = [...homeOrg.collapsedIds, id];
  saveHomeOrg(); renderTopbar();
}
function createHomeFolder(rawName, moveKey = null) {
  const name = String(rawName || '').trim();
  if (!name) return null;
  const folder = { id: newClientId(), name, keys: moveKey ? [moveKey] : [] };
  if (moveKey) homeOrg.folders = homeOrg.folders.map(f => ({ ...f, keys: (f.keys || []).filter(k => k !== moveKey) }));
  homeOrg.folders = [...homeOrg.folders, folder];
  saveHomeOrg(); renderTopbar();
  return folder;
}
function renameHomeFolder(id, rawName) {
  const name = String(rawName || '').trim();
  if (!name) return;
  homeOrg.folders = homeOrg.folders.map(f => f.id === id ? { ...f, name } : f);
  saveHomeOrg(); renderTopbar();
}
function deleteHomeFolder(id) {
  homeOrg.folders = homeOrg.folders.filter(f => f.id !== id);
  homeOrg.collapsedIds = homeOrg.collapsedIds.filter(x => x !== id);
  saveHomeOrg(); renderTopbar();
}
function roomLiveActivities(room) {
  if (!room?.id || isArchivedRoom(room)) return [];
  const hub = window.SummonHub;
  const activeNodeId = hub?.state?.activeNodeId || '';
  const sameNode = !room._nodeId || room._nodeId === activeNodeId;
  if (sameNode && room.id === ui.roomId && ui.view === 'chat' && !ui.creatingRoom) {
    const members = (room.members || []).filter(id => id !== 'user').map(botById).filter(Boolean);
    return collectRoomActivityItems(room, members);
  }
  const seen = new Set(), items = [];
  for (const act of room.activities || []) {
    const botId = act.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    items.push({
      botId,
      name: nameOf(botId),
      text: act.text || '正在处理中',
      workSummary: act.work_summary || null,
      phase: act.phase || 'thinking',
      ref: act.execution_ref || null,
      startedAt: parseTimestampMs(act.started_at),
      updatedAt: parseTimestampMs(act.updated_at || act.started_at),
    });
  }
  if (!items.length && sameNode) {
    const opt = ui.optimisticRoomWork?.[room.id];
    if (opt && Date.now() - opt.startedAt <= 12000 && botById(opt.botId)) {
      items.push({
        botId: opt.botId,
        name: nameOf(opt.botId),
        text: room.auto_title_pending ? '正在理解需求并命名群聊' : '正在工作',
        workSummary: null,
        phase: 'thinking',
        ref: null,
        startedAt: opt.startedAt,
        updatedAt: opt.startedAt,
      });
    }
  }
  return items;
}

function roomWorkingBotIds(room) {
  const live = ui.streamConnected && !ui.connectionNotice;
  if (!live || !room?.id || isArchivedRoom(room)) return new Set();
  return new Set(roomLiveActivities(room).map(item => item.botId));
}

function roomLivePreview(room) {
  const items = roomLiveActivities(room);
  if (!items.length) return null;
  const ranked = [...items].sort((a, b) => (WORK_PHASE_RANK[b.phase] ?? 1) - (WORK_PHASE_RANK[a.phase] ?? 1));
  const substantive = ranked.filter(it => it.phase !== 'fast_read');
  const displayItems = substantive.length ? substantive : ranked;
  const primary = displayItems[0];
  const hasWaitingInput = displayItems.some(it => it.phase === 'waiting_input');
  const preview = hasWaitingInput
    ? `${primary.name} · 等待输入`
    : displayItems.length > 1
      ? `${displayItems.length} 位伙伴工作中`
      : `${primary.name} · 工作中`;
  return { primary, items: displayItems, hasWaitingInput, preview };
}

function buildHomeEntries(sourceRooms = state.rooms) {
  const hub = window.SummonHub;
  const activeNodeId = hub?.state?.activeNodeId || '';
  const live = ui.streamConnected && !ui.connectionNotice;
  const entries = [];
  for (const room of sourceRooms || []) {
    if (directRoom(room)) continue;
    const nodeId = room._nodeId || activeNodeId;
    const nodeName = room._nodeName || (nodeId ? hub?.nodeLabel?.(nodeId) : '');
    const sameNode = !nodeId || nodeId === activeNodeId;
    const archived = isArchivedRoom(room);
    const last = room.lastMessage;
    const active = !archived && live ? roomLivePreview(room) : null;
    const running = Boolean(active);
    const preview = active
      ? active.preview
      : last ? roomPreview(room) : (archived ? '已归档' : '开始聊天');
    const fullPreview = last?.content?.trim() || preview;
    entries.push({
      key: nodeId && hub?.onlineNodes?.().length > 1 ? `room:${nodeId}:${room.id}` : `room:${room.id}`,
      kind: 'room',
      id: room.id,
      nodeId,
      nodeName,
      room,
      roomId: room.id,
      botId: null,
      archived,
      isHub: room.id === SUMMON_HUB_ROOM_ID,
      isSystem: room.id === BOT_MAINTENANCE_ROOM_ID,
      title: room.name,
      preview,
      fullPreview,
      sortDate: archived ? (room.archived_at || conversationUpdatedAt(room)) : conversationUpdatedAt(room),
      running,
      paused: false,
      live,
      selected: sameNode && room.id === ui.roomId && ui.view === 'chat' && !ui.creatingRoom,
    });
  }
  return entries.sort((a, b) => String(b.sortDate).localeCompare(String(a.sortDate)) || a.title.localeCompare(b.title, 'zh-Hans-CN'));
}
function renderHomePinnedTile(entry) {
  const avatarHtml = groupAvatar(entry.room, 60, `pinned:group:${entry.nodeId || ''}:${entry.id}`);
  const badge = entry.room ? unreadRoomBadge(entry.room) : '';
  return `<button type="button" class="pinned-tile ${entry.selected ? 'selected' : ''}" data-action="select-room" data-id="${esc(entry.id)}" data-node-id="${esc(entry.nodeId || '')}" data-home-key="${esc(entry.key)}" title="${esc(entry.title)}${entry.nodeName ? ' · ' + esc(entry.nodeName) : ''}">
    <span class="pinned-tile-avatar">${avatarHtml}${badge}</span>
    <span class="pinned-tile-title">${esc(entry.title)}</span>
  </button>`;
}
function renderHomeEntryRow(entry, { showArchivedBadge = false } = {}) {
  const showNodeTag = Boolean(entry.nodeName && window.SummonHub?.onlineNodes?.().length > 1);
  const pp = !entry.archived ? entry.room?.pending_prompt : null;
  const pendingTag = pp
    ? (['confirm', 'permission', 'secret'].includes(pp.kind)
        ? '<span class="contact-pending-tag is-confirm">待确认</span>'
        : '<span class="contact-pending-tag is-reply">等你回复</span>')
    : '';
  return `<button class="contact-row ${entry.selected ? 'selected' : ''} ${entry.archived ? 'is-archived' : ''} ${pp ? 'has-pending-action' : ''}" data-action="select-room" data-id="${esc(entry.id)}" data-node-id="${esc(entry.nodeId || '')}" data-home-key="${esc(entry.key)}" ${entry.selected ? 'aria-current="page"' : ''} title="${esc(entry.title)}${entry.nodeName ? ' · ' + esc(entry.nodeName) : ''}">
    <span class="contact-avatar-wrap">${groupAvatar(entry.room, 44, `sidebar:group:${entry.nodeId || ''}:${entry.id}`)}${entry.running ? '<i class="presence-dot running" aria-hidden="true"></i>' : ''}</span>
    <span class="contact-copy"><span class="contact-heading"><strong>${esc(entry.title)}</strong>${showNodeTag ? `<span class="contact-node-tag">${esc(entry.nodeName)}</span>` : ''}${pendingTag}${showArchivedBadge ? '<span class="contact-archive-tag">已归档</span>' : renderContactTime(entry.room)}</span><span class="contact-preview ${entry.running ? 'is-working' : ''}">${esc(entry.preview)}</span></span>
    ${entry.archived ? '' : unreadRoomBadge(entry.room)}
  </button>`;
}
function cleanHubSpeech(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function hubCardSpeech(entry) {
  const room = entry?.room;
  if (!room) return { text: '随手问点什么、搜动态，或说“几天后提醒我…”', empty: true };
  if (entry.running) {
    const live = roomLivePreview(room);
    if (live) {
      const isLead = live.primary?.botId === room.lead_bot_id || live.primary?.name === 'Summon';
      const text = live.hasWaitingInput
        ? (isLead ? '正在等你回复…' : `${live.primary.name} · 等待输入`)
        : live.items.length > 1
          ? `${live.items.length} 位伙伴正在处理…`
          : (isLead ? '正在思考与处理…' : `${live.primary.name} · 工作中`);
      return { text, empty: false };
    }
  }
  const last = room.lastMessage;
  if (!last || isLegacySupersededHubCard(last)) {
    const liveItems = collectHubLiveItems().filter(it => !it._exiting);
    if (liveItems.length) {
      const latest = liveItems.at(-1);
      if (latest._hubVirtual === 'question') {
        return { text: cleanHubSpeech(`${latest.roomName} · ${latest.preview || latest.title}`), empty: false };
      }
      if (latest._hubVirtual === 'idea') {
        return { text: cleanHubSpeech(`建议 · ${latest.idea?.title || latest.idea?.summary || ''}`), empty: false };
      }
    }
    return { text: '随手问点什么、搜动态，或说“几天后提醒我…”', empty: true };
  }
  if (last.card) {
    const label = last.card.source_room_name || last.card.title || (last.card.kind === 'reminder' ? '提醒' : '动态');
    return { text: cleanHubSpeech(`${label} · ${messagePreview(last)}`), empty: false };
  }
  const body = cleanHubSpeech(messagePreview(last));
  if (last.senderId === 'user') return { text: `我：${body}`, empty: false };
  if (last.senderId === room.lead_bot_id || nameOf(last.senderId) === 'Summon') return { text: body, empty: false };
  return { text: `${nameOf(last.senderId)}：${body}`, empty: false };
}
let topbarRenderFrame = 0;
function scheduleRenderTopbar() {
  if (topbarRenderFrame) return;
  topbarRenderFrame = requestAnimationFrame(() => { topbarRenderFrame = 0; renderTopbar(); });
}

function parseSingleElement(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '').trim();
  return tpl.content.firstElementChild;
}

function reconcileKeyedChildren(container, items, { animateNew = false, preserveDetails = false } = {}) {
  if (!container._keyedMap) container._keyedMap = new Map();
  const map = container._keyedMap;
  const desired = new Set();
  const toHydrate = [];
  const toAnimate = [];

  for (const item of items) {
    desired.add(item.key);
    let rec = map.get(item.key);
    if (!rec || !rec.el?.isConnected) {
      const el = parseSingleElement(item.renderHtml());
      if (!el) continue;
      rec = { el, sig: item.sig, avatarSig: item.avatarSig || '' };
      map.set(item.key, rec);
      toHydrate.push(el);
      if (animateNew && item.animatable) toAnimate.push(el);
    } else if (rec.sig !== item.sig) {
      const activeEl = document.activeElement;
      const editingPromptInside = Boolean(
        activeEl &&
        activeEl.matches?.('.prompt-custom-input, .exec-prompt-input') &&
        rec.el.contains(activeEl)
      );
      const htmlStr = item.renderHtml();
      if (editingPromptInside && (htmlStr.includes('prompt-custom-input') || htmlStr.includes('exec-prompt-input'))) {
        // Keep active prompt input node intact while user is typing/composing IME.
        rec.sig = item.sig;
        continue;
      }
      let openDetails = null;
      if (preserveDetails) {
        const dets = rec.el.querySelectorAll('details');
        if (dets.length) openDetails = [...dets].map(d => d.open);
      }
      const nextEl = parseSingleElement(htmlStr);
      if (nextEl) {
        if (openDetails) {
          const nextDets = nextEl.querySelectorAll('details');
          openDetails.forEach((wasOpen, idx) => { if (wasOpen && nextDets[idx]) nextDets[idx].open = true; });
        }
        rec.el.replaceWith(nextEl);
        rec.el = nextEl;
        rec.sig = item.sig;
        rec.avatarSig = item.avatarSig || '';
        toHydrate.push(nextEl);
      }
    } else if (item.onAvatarSync && rec.avatarSig !== (item.avatarSig || '')) {
      rec.avatarSig = item.avatarSig || '';
      item.onAvatarSync(rec.el);
    }
  }

  for (const [key, rec] of map) {
    if (!desired.has(key)) {
      rec.el?.remove();
      map.delete(key);
    }
  }

  let cursor = container.firstElementChild;
  for (const item of items) {
    const rec = map.get(item.key);
    if (!rec?.el) continue;
    if (rec.el === cursor) {
      cursor = cursor.nextElementSibling;
    } else {
      container.insertBefore(rec.el, cursor);
    }
  }

  for (const el of toHydrate) window.SummonAvatars?.hydrate?.(el);
  for (const el of toAnimate) window.SummonMotion?.animateEnter?.(el, 12, 260);
}

function renderTopbar() {
  if (topbarRenderFrame) { cancelAnimationFrame(topbarRenderFrame); topbarRenderFrame = 0; }
  const sidebar = $('#contact-sidebar');
  if (!sidebar) return;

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

  const query = ui.roomQuery.trim().toLowerCase();
  const hub = window.SummonHub;
  const useMixed = Boolean(hub?.state?.initialized && hub.onlineNodes().length);
  const sourceVisible = useMixed ? hub.mixedRooms(state.rooms) : state.rooms;
  const sourceArchived = useMixed ? hub.mixedRooms(state.archivedRooms || [], { includeArchived: true, activeArchived: state.archivedRooms || [] }) : (state.archivedRooms || []);
  const visibleEntries = buildHomeEntries(sourceVisible);
  const archivedEntries = buildHomeEntries(sourceArchived);
  const allSearchEntries = [...visibleEntries, ...archivedEntries];
  const filteredEntries = query
    ? allSearchEntries.filter(entry => entry.title.toLowerCase().includes(query) || entry.preview.toLowerCase().includes(query))
    : visibleEntries;
  const byKey = new Map(visibleEntries.map(entry => [entry.key, entry]));
  const hubEntry = visibleEntries.find(entry => entry.isHub) || null;
  const nonHubVisible = hubEntry ? visibleEntries.filter(entry => entry.key !== hubEntry.key) : visibleEntries;
  const pinnedEntries = query ? [] : homeOrg.pinnedKeys.map(key => byKey.get(key)).filter(entry => entry && !entry.isHub);
  const pinnedSet = new Set(pinnedEntries.map(entry => entry.key));
  const unpinnedEntries = query ? filteredEntries : nonHubVisible.filter(entry => !pinnedSet.has(entry.key));
  const assignedKeys = new Set(homeOrg.folders.flatMap(f => f.keys || []));
  const defaultEntries = unpinnedEntries.filter(entry => !assignedKeys.has(entry.key) && !entry.isSystem);
  const systemEntries = unpinnedEntries.filter(entry => !assignedKeys.has(entry.key) && entry.isSystem);
  const creatingActive = ui.view === 'chat' && ui.creatingRoom;
  const listActionsHtml = ui.searchOpen ? '' : `<div class="folder-header-actions">
    <button type="button" class="folder-action-btn" data-action="toggle-search" title="搜索群聊" aria-label="搜索群聊">${icon('search', 16)}</button>
    <button type="button" class="folder-action-btn is-create ${creatingActive ? 'selected' : ''}" data-action="new-room" title="新建群聊" aria-label="新建群聊" aria-pressed="${creatingActive}">${icon('plus', 17)}</button>
  </div>`;
  let listActionsRendered = false;
  const claimListActions = () => {
    if (listActionsRendered || !listActionsHtml) return '';
    listActionsRendered = true;
    return listActionsHtml;
  };

  // 1. Node filter bar
  const nodeStripHtml = hub?.renderNodeFilterBar?.() || '';
  if (sidebar._lastNodeStrip !== nodeStripHtml) {
    sidebar._lastNodeStrip = nodeStripHtml;
    sidebar._nodeStrip.innerHTML = nodeStripHtml;
  }

  // 2. Keyed sidebar sections (preserving #room-search input and unchanged contact rows!)
  const scrollHost = sidebar._scroll;
  const sectionItems = [];
  const makeRowItems = (entries, opts = {}) => entries.map(entry => {
    const html = renderHomeEntryRow(entry, opts);
    return { key: `row:${entry.key}`, sig: html, renderHtml: () => html };
  });
  const reconcileFolderSection = (secKey, sectionClass, headerHtml, rowItems, emptyHtml) => {
    sectionItems.push({
      key: secKey,
      sectionClass,
      headerHtml,
      rowItems,
      emptyHtml,
      kind: 'folder',
    });
  };

  if (ui.archiveDrawerOpen && archivedEntries.length && !query) {
    const headerHtml = `<div class="archive-assistant-header">
        <button type="button" class="archive-assistant-back" data-action="close-archive-assistant" aria-label="返回群聊列表">${icon('chevronBack', 16)}<span>返回</span></button>
        <strong>归档群助手</strong>
        <span class="archive-assistant-count">${archivedEntries.length}</span>
      </div>`;
    reconcileFolderSection('sec:archive-panel', 'sidebar-section archive-assistant-panel', headerHtml, makeRowItems(archivedEntries), '');
  } else {
    if (hubEntry) {
      const speech = hubCardSpeech(hubEntry);
      const pp = hubEntry.room?.pending_prompt;
      const pendingTag = pp
        ? (['confirm', 'permission', 'secret'].includes(pp.kind)
            ? '<span class="contact-pending-tag is-confirm">待确认</span>'
            : '<span class="contact-pending-tag is-reply">等你回复</span>')
        : '';
      const hubHtml = `<section class="sidebar-section summon-hub-anchor-section">
        <div class="summon-hub-card-wrap ${hubEntry.selected ? 'selected' : ''}">
          <button class="contact-row summon-hub-row ${hubEntry.selected ? 'selected' : ''} ${hubEntry.running ? 'is-working' : ''} ${pp ? 'has-pending-action' : ''}" data-action="select-room" data-id="${esc(hubEntry.id)}" data-node-id="${esc(hubEntry.nodeId || '')}" data-home-key="${esc(hubEntry.key)}" ${hubEntry.selected ? 'aria-current="page"' : ''} title="${esc(hubEntry.title)}">
            <span class="contact-avatar-wrap summon-hub-avatar-wrap">${groupAvatar(hubEntry.room, 48, `sidebar:hub:${hubEntry.nodeId || ''}:${hubEntry.id}`)}${hubEntry.running ? '<i class="presence-dot running" aria-hidden="true"></i>' : ''}</span>
            <span class="contact-copy summon-hub-copy"><span class="contact-heading"><strong>${esc(hubEntry.title)}</strong>${pendingTag}${renderContactTime(hubEntry.room)}</span><span class="contact-preview ${hubEntry.running ? 'is-working' : ''}">${esc(speech.text)}</span></span>
            ${unreadRoomBadge(hubEntry.room)}
          </button>
        </div>
      </section>`;
      sectionItems.push({ key: 'sec:hub', kind: 'static', sig: hubHtml, renderHtml: () => hubHtml });
    }
    if (ui.searchOpen) {
      sectionItems.push({ key: 'sec:search', kind: 'search', creatingActive });
    }
    if (query) {
      reconcileFolderSection('sec:query', 'sidebar-section', '', makeRowItems(filteredEntries, { showArchivedBadge: true }), '<p class="sidebar-empty">没有匹配的群聊</p>');
    } else {
      if (pinnedEntries.length) {
        const pinnedItems = pinnedEntries.map(entry => {
          const html = renderHomePinnedTile(entry);
          return { key: `pin:${entry.key}`, sig: html, renderHtml: () => html };
        });
        sectionItems.push({ key: 'sec:pinned', kind: 'pinned', items: pinnedItems });
      }
      if (defaultEntries.length || archivedEntries.length || !homeOrg.folders.length) {
        const collapsed = isFolderCollapsed(DEFAULT_FOLDER_ID);
        const rows = makeRowItems(defaultEntries);
        if (archivedEntries.length) {
          const previewNames = archivedEntries.slice(0, 3).map(e => e.title).join('、')
            + (archivedEntries.length > 3 ? ` 等 ${archivedEntries.length} 个群` : '');
          const hasSelectedArchived = archivedEntries.some(e => e.selected);
          const archHtml = `<button type="button" class="contact-row archive-assistant-row ${hasSelectedArchived ? 'selected' : ''}" data-action="open-archive-assistant" title="归档群助手（${archivedEntries.length} 个已归档群聊）">
            <span class="contact-avatar-wrap"><span class="archive-assistant-avatar" aria-hidden="true">${icon('archive', 20)}</span></span>
            <span class="contact-copy"><span class="contact-heading"><strong>归档群助手</strong><span class="archive-assistant-count">${archivedEntries.length}</span></span><span class="contact-preview">${esc(previewNames)}</span></span>
          </button>`;
          rows.push({ key: 'row:__archive_assistant__', sig: archHtml, renderHtml: () => archHtml });
        }
        const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="${DEFAULT_FOLDER_ID}"><span class="folder-header-label"><span>群聊</span>${icon('chevronDown', 13)}</span><span class="folder-count">${defaultEntries.length + archivedEntries.length}</span></button>${claimListActions()}</div>`;
        reconcileFolderSection('sec:default', `sidebar-section folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, rows, '<p class="sidebar-empty">点右侧 + 开始建一个新群</p>');
      }
      for (const folder of homeOrg.folders) {
        const folderKeys = new Set(folder.keys || []);
        const folderEntries = unpinnedEntries.filter(entry => folderKeys.has(entry.key));
        const collapsed = isFolderCollapsed(folder.id);
        const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="${esc(folder.id)}" data-folder-id="${esc(folder.id)}"><span class="folder-header-label"><span>${esc(folder.name)}</span>${icon('chevronDown', 13)}</span><span class="folder-count">${folderEntries.length}</span></button>${claimListActions()}</div>`;
        reconcileFolderSection(`sec:folder:${folder.id}`, `sidebar-section folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, makeRowItems(folderEntries), '<p class="sidebar-empty">右键任意群聊可移入此分组</p>');
      }
      if (systemEntries.length) {
        const collapsed = isFolderCollapsed('__system__');
        const headerHtml = `<div class="folder-header-row"><button type="button" class="folder-header ${collapsed ? 'collapsed' : ''}" data-action="toggle-folder" data-id="__system__"><span class="folder-header-label"><span>系统</span>${icon('chevronDown', 13)}</span><span class="folder-count">${systemEntries.length}</span></button>${claimListActions()}</div>`;
        reconcileFolderSection('sec:system', `sidebar-section folder-section system-folder-section ${collapsed ? 'is-collapsed' : ''}`, headerHtml, makeRowItems(systemEntries), '');
      }
    }
  }

  // Reconcile sidebar sections inside .contacts-scroll
  if (!scrollHost._secMap) scrollHost._secMap = new Map();
  const secMap = scrollHost._secMap;
  const desiredSecs = new Set();
  for (const spec of sectionItems) {
    desiredSecs.add(spec.key);
    let rec = secMap.get(spec.key);
    if (spec.kind === 'search') {
      if (!rec) {
        const el = parseSingleElement(`<section class="sidebar-section sidebar-search-section">
          <div class="sidebar-search-row">
            <div class="sidebar-search-bar">
              <span class="sidebar-search-icon" aria-hidden="true">${icon('search', 15)}</span>
              <input id="room-search" value="${esc(ui.roomQuery)}" placeholder="搜索群聊" aria-label="搜索群聊">
              <button type="button" class="sidebar-search-close" data-action="toggle-search" title="关闭搜索" aria-label="关闭搜索">${icon('close', 14)}</button>
            </div>
            <button type="button" class="folder-action-btn is-create ${spec.creatingActive ? 'selected' : ''}" data-action="new-room" title="新建群聊" aria-label="新建群聊" aria-pressed="${spec.creatingActive}">${icon('plus', 17)}</button>
          </div>
        </section>`);
        rec = { el };
        secMap.set(spec.key, rec);
      } else {
        const input = $('#room-search', rec.el);
        if (input && input !== document.activeElement && input.value !== ui.roomQuery) input.value = ui.roomQuery;
        const createBtn = $('.is-create', rec.el);
        if (createBtn) {
          createBtn.classList.toggle('selected', spec.creatingActive);
          createBtn.setAttribute('aria-pressed', String(spec.creatingActive));
        }
      }
    } else if (spec.kind === 'pinned') {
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
    } else if (spec.kind === 'folder') {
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
    } else {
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

  // 3. Sidebar footer controls (patched only on change)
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

  $('.app-shell').classList.toggle('mobile-room', ui.view === 'chat' && ui.mobileRoom);
  $('.app-shell').classList.toggle('management-open', ui.view !== 'chat');
}

function safeHref(raw) {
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
function richText(value) {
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
function botMention(id, label) {
  const bot = botById(id); if (!bot) return esc(label || nameOf(id));
  return `<button type="button" class="bot-mention" data-action="open-bot-details" data-id="${esc(id)}" style="--member-color:${esc(botAvatar(bot).color)}">@${esc(label || bot.name)}</button>`;
}
const refType = { room:'会话', event:'消息', file:'文件', workspace_file:'工作区活文件', bot:'Bot', session:'执行会话', conversation:'内部对话', call:'调用', wakeup:'订阅' };
const roomRef = id => ({ kind:'room', id });
const messageRef = id => ({ kind:'event', id });

function refLabel(ref) {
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

function renderReference(ref, action = 'open-reference') {
  if (ref?.access === 'redacted') {
    return `<span class="reference-chip" style="opacity:.65;cursor:default" title="该来源位于私有或异群空间，当前受限">${icon('link', 14)}<span>受限来源 (${esc(String(ref.id || '').slice(0, 8))})</span></span>`;
  }
  if (ref?.kind === 'workspace_file') {
    return `<button type="button" class="reference-chip" data-action="${action}" data-kind="workspace_file" data-workspace-id="${esc(ref.workspace_id)}" data-path="${esc(ref.path)}">${icon('file', 14)}<span>${esc(refLabel(ref))}</span></button>`;
  }
  return `<button type="button" class="reference-chip" data-action="${action}" data-kind="${esc(ref.kind)}" data-id="${esc(ref.id)}">${icon(ref.kind === 'file' ? 'file' : 'link', 14)}<span>${esc(refLabel(ref))}</span></button>`;
}

function formatMemoryScope(appliesTo = []) {
  if (!Array.isArray(appliesTo) || !appliesTo.length) return '默认范围';
  return appliesTo.map(scope => {
    if (scope.kind === 'bot') return '全群通用（个人偏好）';
    if (scope.kind === 'room') return `仅限本群（${roomById(scope.id)?.name || scope.id.slice(0, 8)}）`;
    return `${refType[scope.kind] || scope.kind} ${scope.id.slice(0, 8)}`;
  }).join(' · ');
}

function renderBotMemorySection(bot) {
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

function renderDelivery(message) {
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

function renderRoomSuspendedBanner() {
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

function getPromptDraft(msgId) {
  let draft = ui.promptDrafts.get(msgId);
  if (!draft) { draft = {}; ui.promptDrafts.set(msgId, draft); }
  return draft;
}

function isPromptReady(prompt, draft) {
  if (!prompt?.questions?.length) return false;
  return prompt.questions.every(q => {
    if (q.required === false) return true;
    const item = draft?.[q.id];
    const hasSelected = Array.isArray(item?.selected) && item.selected.length > 0;
    const hasCustom = typeof item?.custom === 'string' && item.custom.trim().length > 0;
    return q.mode === 'text' ? hasCustom : (hasSelected || hasCustom);
  });
}

function resolvePromptTarget(msgId, explicitRoomId = null) {
  if (!msgId) return null;
  const currentRoom = roomById(ui.roomId);
  if (!explicitRoomId || explicitRoomId === ui.roomId) {
    const timeline = mergedRoomMessages(ui.roomId, ui.messages);
    const local = timeline.find(item => item.id === msgId);
    if (local?.prompt) return { room: currentRoom, message: local, crossRoom: false };
  }
  for (const r of (state.rooms || [])) {
    if (explicitRoomId && r.id !== explicitRoomId) continue;
    const list = Array.isArray(r.pending_prompts) ? r.pending_prompts : (r.pending_prompt ? [r.pending_prompt] : []);
    const hit = list.find(p => p.message_id === msgId && p.prompt?.questions?.length);
    if (hit) {
      return {
        room: r,
        crossRoom: r.id !== ui.roomId,
        hubKey: `q:${r.id}:${hit.message_id}`,
        hubItem: buildHubQuestionVirtual(r, hit),
        message: {
          id: hit.message_id,
          roomId: r.id,
          senderId: hit.sender_id || r.lead_bot_id || 'system',
          senderName: hit.sender_name || nameOf(hit.sender_id || r.lead_bot_id),
          content: hit.content || hit.preview || '',
          prompt: hit.prompt,
          createdAt: hit.created_at || r.updatedAt,
        },
      };
    }
  }
  return null;
}

function clearRoomPendingPromptOptimistic(roomId, msgId = null, taskId = null) {
  const targetRoom = roomById(roomId);
  if (!targetRoom) return;
  const currentList = Array.isArray(targetRoom.pending_prompts)
    ? targetRoom.pending_prompts
    : (targetRoom.pending_prompt ? [targetRoom.pending_prompt] : []);
  const nextList = currentList.filter(p => {
    if (msgId && p.message_id === msgId) return false;
    if (taskId && p.task_id === taskId) return false;
    if (!msgId && !taskId && p.kind === 'reply') return false;
    return true;
  });
  if (nextList.length) {
    targetRoom.pending_prompts = nextList;
    targetRoom.pending_prompt = { ...nextList[0], count: nextList.length };
  } else {
    delete targetRoom.pending_prompts;
    delete targetRoom.pending_prompt;
  }
}

function scheduleHubItemExit(key, { kind, item, statusText, tone = 'ok', holdMs = 1150 } = {}) {
  if (!key || !item) return;
  const prev = ui.exitingHubItems.get(key);
  if (prev?.timers) {
    for (const t of prev.timers) clearTimeout(t);
  }
  const entry = {
    key,
    kind,
    item,
    statusText: statusText || '已完成',
    tone,
    vanishing: false,
    timers: [],
  };
  ui.exitingHubItems.set(key, entry);
  const t1 = setTimeout(() => {
    const cur = ui.exitingHubItems.get(key);
    if (!cur || cur !== entry) return;
    cur.vanishing = true;
    render();
  }, Math.max(400, holdMs));
  const t2 = setTimeout(() => {
    const cur = ui.exitingHubItems.get(key);
    if (!cur || cur !== entry) return;
    ui.exitingHubItems.delete(key);
    render();
  }, Math.max(400, holdMs) + 280);
  entry.timers.push(t1, t2);
  render();
}

function isInstantSingleChoicePrompt(prompt) {
  return Boolean(
    prompt &&
    (prompt.kind || 'question') !== 'secret' &&
    prompt.questions?.length === 1 &&
    prompt.questions[0].mode === 'single' &&
    (prompt.questions[0].options?.length || 0) > 0
  );
}

function syncPromptSubmitButton(msgId, cardEl, targetRoomId = null) {
  if (!cardEl) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const btn = cardEl.querySelector('[data-action="prompt-submit"]');
  if (!btn || !resolved?.message?.prompt) return;
  const prompt = resolved.message.prompt;
  const draft = ui.promptDrafts.get(msgId) || {};
  if (isInstantSingleChoicePrompt(prompt)) {
    const q = prompt.questions[0];
    const hasCustom = Boolean((draft[q.id]?.custom || '').trim());
    btn.hidden = !hasCustom;
    btn.disabled = !ui.protocolReady || ui.promptSubmitting.has(msgId) || !hasCustom;
    return;
  }
  const ready = isPromptReady(prompt, draft);
  btn.hidden = false;
  btn.disabled = !ui.protocolReady || ui.promptSubmitting.has(msgId) || !ready;
}

function buildTimelineCtx(timeline) {
  const byId = new Map();
  const promptAnswers = new Map();
  const latestMentionByBot = new Map();
  for (const item of timeline || []) {
    if (item?.id) byId.set(item.id, item);
    if (!item?._delivery && item?.promptResponse?.prompt_message_id && (item.promptResponse.skipped || item.promptResponse.answers?.length)) {
      const pid = item.promptResponse.prompt_message_id;
      if (!promptAnswers.has(pid)) {
        promptAnswers.set(pid, {
          by: item.senderId,
          messageId: item.id,
          answeredAt: item.createdAt,
          ...(item.promptResponse.skipped ? { skipped: true } : {}),
          ...(item.promptResponse.secret_delivery ? { secret_delivery: item.promptResponse.secret_delivery } : {}),
          answers: item.promptResponse.answers || [],
        });
      }
    }
    if (!item?._delivery && Array.isArray(item?.mentions) && item.mentions.length) {
      for (const botId of item.mentions) {
        if (botId && botId !== 'user') latestMentionByBot.set(botId, item.id);
      }
    }
  }
  const activeBots = new Set([
    ...(ui.roomActivities || []).filter(a => a.phase && a.phase !== 'fast_read').map(a => a.bot_id),
    ...(ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).map(e => e.execution_actor?.id || e.bot_id),
  ].filter(Boolean));
  return { byId, promptAnswers, latestMentionByBot, activeBots };
}

function findPromptAnswer(message, timeline, ctx = null) {
  if (message.promptAnswer && (message.promptAnswer.skipped || message.promptAnswer.closed || message.promptAnswer.answers?.length)) return message.promptAnswer;
  if (ctx?.promptAnswers) return ctx.promptAnswers.get(message.id) || null;
  const reply = (timeline || []).find(item => !item._delivery && item.promptResponse?.prompt_message_id === message.id);
  if (reply?.promptResponse && (reply.promptResponse.skipped || reply.promptResponse.answers?.length)) {
    return { by: reply.senderId, messageId: reply.id, answeredAt: reply.createdAt,
      ...(reply.promptResponse.skipped ? { skipped: true } : {}),
      ...(reply.promptResponse.secret_delivery ? { secret_delivery: reply.promptResponse.secret_delivery } : {}),
      answers: reply.promptResponse.answers || [] };
  }
  return null;
}

function renderMessagePrompt(message, timeline, { targetRoomId = null, ctx = null } = {}) {
  const prompt = message?.prompt;
  if (!prompt?.questions?.length) return '';
  const kind = prompt.kind || 'question';
  const kindLabel = kind === 'secret' ? '隐私输入' : kind === 'permission' ? '权限确认' : kind === 'confirm' ? '操作确认' : '待你选择';
  const descHtml = prompt.description ? `<p class="prompt-description">${esc(prompt.description)}</p>` : '';
  const targetRoomAttr = targetRoomId ? ` data-target-room="${esc(targetRoomId)}"` : '';
  const answered = findPromptAnswer(message, timeline, ctx);
  if (answered) {
    if (answered.closed) {
      return `<div class="prompt-card is-${esc(kind)} is-answered is-closed" data-prompt-msg="${esc(message.id)}">
        <div class="prompt-card-head"><span class="prompt-kind-badge is-closed">已翻篇</span><span class="prompt-closed-reason">${esc(answered.reason || '已随对话推进')}</span></div>
      </div>`;
    }
    if (answered.skipped) {
      return `<div class="prompt-card is-${esc(kind)} is-answered is-skipped" data-prompt-msg="${esc(message.id)}">
        <div class="prompt-card-head"><span class="prompt-kind-badge is-skipped">${kind === 'secret' ? '已取消' : '已跳过'}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
        ${descHtml}
        <div class="prompt-answer-row"><span class="prompt-answer-q">${kind === 'secret' ? '已取消本次隐私输入' : '已跳过本次选择，由 Bot 自行处理'}</span></div>
      </div>`;
    }
    const doneLabel = kind === 'secret' ? '已提交' : kind === 'permission' ? '已确认权限' : kind === 'confirm' ? '已确认' : '已提交选择';
    const rows = answered.answers.map(ans => {
      if (ans.redacted) {
        return `<div class="prompt-answer-row"><span class="prompt-answer-q">${esc(ans.label || ans.question_id)}</span><span class="prompt-answer-redacted">••••••</span></div>`;
      }
      const parts = [...(ans.selected_labels || [])];
      if (ans.custom_text) parts.push(ans.custom_text);
      return `<div class="prompt-answer-row"><span class="prompt-answer-q">${esc(ans.label || ans.question_id)}</span><span class="prompt-answer-v">${esc(parts.join(' · ') || '—')}</span></div>`;
    }).join('');
    return `<div class="prompt-card is-${esc(kind)} is-answered" data-prompt-msg="${esc(message.id)}">
      <div class="prompt-card-head"><span class="prompt-kind-badge is-done">${icon('check', 13)} ${esc(doneLabel)}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
      ${descHtml}
      <div class="prompt-answer-list">${rows}</div>
    </div>`;
  }
  const busy = ui.promptSubmitting.has(message.id);
  if (kind === 'secret') {
    const openLabel = prompt.submit_label || (prompt.secret_target?.kind === 'hub_login' ? '登录' : '填写');
    return `<div class="prompt-card is-secret" data-prompt-msg="${esc(message.id)}"${targetRoomAttr}>
      <div class="prompt-card-head">
        <span class="prompt-kind-badge">${icon('shield', 13)} 隐私输入</span>
        ${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}
      </div>
      ${descHtml}
      <div class="prompt-card-foot">
        <button type="button" class="secondary-button prompt-skip-btn" data-action="prompt-skip" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="primary-button prompt-submit-btn prompt-secret-open-btn" data-action="prompt-secret-open" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>${busy ? '提交中…' : esc(openLabel)}</button>
      </div>
    </div>`;
  }
  const draft = ui.promptDrafts.get(message.id) || {};
  const ready = isPromptReady(prompt, draft);
  const instantSingle = isInstantSingleChoicePrompt(prompt);
  const instantCustom = instantSingle && Boolean(prompt.questions[0].allow_custom);
  const hasInstantCustomText = instantCustom && Boolean((draft[prompt.questions[0].id]?.custom || '').trim());
  const submitLabel = prompt.submit_label || (kind === 'permission' ? '确认授权' : kind === 'confirm' ? '确认' : '提交选择');
  const questionsHtml = prompt.questions.map((q, qIndex) => {
    const qDraft = draft[q.id] || { selected: [], custom: '' };
    const modeTag = q.mode === 'multi' ? '多选' : q.mode === 'text' ? '填写' : '单选';
    const optionsHtml = q.mode !== 'text' ? `<div class="prompt-options">${(q.options || []).map(opt => {
      const selected = qDraft.selected.includes(opt.id);
      const toneClass = opt.tone === 'primary' ? 'tone-primary' : opt.tone === 'danger' ? 'tone-danger' : '';
      const optElId = `prompt-opt-${message.id}-${q.id}-${opt.id}`;
      return `<button type="button" id="${esc(optElId)}" class="prompt-option ${selected ? 'selected' : ''} ${toneClass}"
        data-action="prompt-toggle" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-opt-id="${esc(opt.id)}" data-mode="${esc(q.mode)}"${instantSingle ? ' data-instant="1"' : ''}${targetRoomAttr}
        aria-pressed="${selected}" ${!ui.protocolReady || busy ? 'disabled' : ''}>
        <span class="prompt-option-indicator ${q.mode === 'multi' ? 'is-checkbox' : 'is-radio'}" aria-hidden="true">${selected ? icon('check', 12) : ''}</span>
        <span class="prompt-option-copy">
          <span class="prompt-option-label">${esc(opt.label)}${busy && selected && instantSingle ? '<em class="prompt-rec-badge">提交中…</em>' : opt.recommended ? '<em class="prompt-rec-badge">推荐</em>' : ''}</span>
          ${opt.description ? `<small class="prompt-option-desc">${esc(opt.description)}</small>` : ''}
        </span>
      </button>`;
    }).join('')}</div>` : '';
    const inputId = `prompt-input-${message.id}-${q.id}`;
    const placeholder = q.custom_placeholder || (q.mode === 'text' ? '请输入回答，按 Enter 提交…' : q.mode === 'multi' ? '补充说明或自填其他选项（选填，Enter 提交）' : '或自定义填写其他想法（Enter 提交）…');
    const customHtml = (q.mode === 'text' || q.allow_custom)
      ? `<div class="prompt-custom-wrap"><input type="text" id="${esc(inputId)}" class="prompt-custom-input"
          data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-mode="${esc(q.mode)}"${targetRoomAttr}
          value="${esc(qDraft.custom || '')}" placeholder="${esc(placeholder)}" ${busy ? 'disabled' : ''}></div>`
      : '';
    const allSelected = q.mode === 'multi' && (q.options || []).length > 0 && (q.options || []).every(opt => qDraft.selected.includes(opt.id));
    const selectAllBtn = q.mode === 'multi' && (q.options || []).length > 1
      ? `<button type="button" class="text-button" style="font-size:12px;padding:0 4px" data-action="prompt-select-all" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}"${targetRoomAttr} ${busy ? 'disabled' : ''}>${allSelected ? '取消全选' : '全选'}</button>`
      : '';
    return `<div class="prompt-question" data-qid="${esc(q.id)}">
      <div class="prompt-question-head">
        <span class="prompt-question-label">${prompt.questions.length > 1 ? `${qIndex + 1}. ` : ''}${esc(q.label)}</span>
        <span class="prompt-question-meta">${selectAllBtn}${esc(modeTag)}${q.required === false ? ' · 选填' : ''}</span>
      </div>
      ${optionsHtml}${customHtml}
    </div>`;
  }).join('');
  const submitBtnHtml = !instantSingle
    ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy || !ready ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
    : instantCustom
      ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${hasInstantCustomText ? '' : 'hidden'} ${!ui.protocolReady || busy || !hasInstantCustomText ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
      : '';
  return `<div class="prompt-card is-${esc(kind)}" data-prompt-msg="${esc(message.id)}"${targetRoomAttr}>
    <div class="prompt-card-head"><span class="prompt-kind-badge">${esc(kindLabel)}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
    ${descHtml}
    <div class="prompt-questions">${questionsHtml}</div>
    <div class="prompt-card-foot">
      ${!instantSingle || instantCustom ? '<span class="prompt-enter-hint">Enter 提交</span>' : ''}
      <button type="button" class="secondary-button prompt-skip-btn" data-action="prompt-skip" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>跳过</button>
      ${submitBtnHtml}
    </div>
  </div>`;
}

function openSecretPromptModal(msgId, targetRoomId = null) {
  const nodeId = activeNodeId(), hubState = window.SummonHub?.state;
  const localPrompt = nodeId && hubState?.mode === 'local' && nodeId === hubState.localNodeId;
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt || prompt.kind !== 'secret') return;
  window.SummonSecretInput?.openForPrompt?.(message, {
    onStart: () => {
      ui.promptSubmitting.add(msgId);
      render();
    },
    onError: () => {
      ui.promptSubmitting.delete(msgId);
      render();
    },
    onSubmitted: async ({ answers, secret_delivery, summaryText }) => {
      const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
        ? [message.senderId] : [];
      const payload = {
        text: summaryText,
        mentions,
        reply_to: messageRef(message.id),
        prompt_response: {
          prompt_message_id: message.id,
          answers,
          ...(secret_delivery ? { secret_delivery } : {}),
        },
      };
      try {
        const paired = localPrompt && ['hub_login', 'hub_register'].includes(secret_delivery?.target_kind);
        if (resolved.crossRoom) {
          await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() }, { nodeId: paired ? hubState.localNodeId : nodeId });
          clearRoomPendingPromptOptimistic(room.id, message.id);
          if (resolved.hubKey && resolved.hubItem) {
            scheduleHubItemExit(resolved.hubKey, {
              kind: 'question',
              item: resolved.hubItem,
              statusText: `已安全提交至「${room.name || '群聊'}」`,
              tone: 'ok',
              holdMs: 1200,
            });
          }
          scheduleRefresh(180);
        } else {
          const entry = queueLocalMessage(room.id, payload, [], paired ? hubState.localNodeId : nodeId);
          await sendLocalMessage(entry, true);
        }
      } finally {
        ui.promptSubmitting.delete(msgId);
        render();
      }
    },
  });
}

async function submitPromptCard(msgId, targetRoomId = null) {
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt?.questions?.length) return;
  const draft = ui.promptDrafts.get(msgId) || {};
  if (!isPromptReady(prompt, draft)) {
    toast('请先完成必选项', true);
    return;
  }
  const answers = [];
  const summaryLines = [];
  const shortParts = [];
  for (const q of prompt.questions) {
    const item = draft[q.id] || { selected: [], custom: '' };
    const optMap = new Map((q.options || []).map(o => [o.id, o.label]));
    const selected_ids = (item.selected || []).filter(id => optMap.has(id));
    const selected_labels = selected_ids.map(id => optMap.get(id));
    const custom_text = (item.custom || '').trim();
    if (!selected_ids.length && !custom_text) continue;
    answers.push({
      question_id: q.id,
      label: q.label,
      selected_ids,
      selected_labels,
      ...(custom_text ? { custom_text } : {}),
    });
    const parts = [...selected_labels];
    if (custom_text) parts.push(selected_labels.length ? `补充：${custom_text}` : custom_text);
    shortParts.push(parts.join('、'));
    summaryLines.push(prompt.questions.length === 1 ? `已选择：${parts.join('、')}` : `${q.label}：${parts.join('、')}`);
  }
  if (!answers.length) return;
  const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
    ? [message.senderId] : [];
  const payload = {
    text: summaryLines.join('\n'),
    mentions,
    reply_to: messageRef(message.id),
    prompt_response: { prompt_message_id: message.id, answers },
  };
  ui.promptSubmitting.add(msgId);
  render();
  try {
    if (resolved.crossRoom) {
      await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() });
      ui.promptDrafts.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
      clearRoomPendingPromptOptimistic(room.id, message.id);
      const compactAns = shortParts.filter(Boolean).join(' · ').slice(0, 60);
      if (resolved.hubKey && resolved.hubItem) {
        scheduleHubItemExit(resolved.hubKey, {
          kind: 'question',
          item: resolved.hubItem,
          statusText: compactAns ? `已提交至「${room.name || '群聊'}」：${compactAns}` : `已提交至「${room.name || '群聊'}」`,
          tone: 'ok',
          holdMs: 1200,
        });
      }
      scheduleRefresh(180);
    } else {
      const entry = queueLocalMessage(room.id, payload, []);
      await sendLocalMessage(entry, true);
      ui.promptDrafts.delete(msgId);
      ui.collapsedPromptDocks.delete(msgId);
      ui.expandedPromptDocks.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
    }
  } finally {
    ui.promptSubmitting.delete(msgId);
    render();
  }
}

async function skipPromptCard(msgId, targetRoomId = null) {
  if (!msgId || ui.promptSubmitting.has(msgId) || !ui.protocolReady) return;
  const resolved = resolvePromptTarget(msgId, targetRoomId);
  const room = resolved?.room;
  const message = resolved?.message;
  const prompt = message?.prompt;
  if (!room || !prompt?.questions?.length) return;
  const mentions = message.senderId && message.senderId !== 'user' && message.senderId !== 'system' && (room.members || []).includes(message.senderId)
    ? [message.senderId] : [];
  const kind = prompt.kind || 'question';
  const payload = {
    text: kind === 'secret' ? '已取消' : kind === 'permission' ? '已跳过权限确认' : '已跳过选择，由你自行处理',
    mentions,
    reply_to: messageRef(message.id),
    prompt_response: { prompt_message_id: message.id, skipped: true, answers: [] },
  };
  ui.promptSubmitting.add(msgId);
  render();
  try {
    if (resolved.crossRoom) {
      await api(roomPath(room.id) + '/messages', 'POST', { ...payload, clientId: newClientId() });
      ui.promptDrafts.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
      clearRoomPendingPromptOptimistic(room.id, message.id);
      if (resolved.hubKey && resolved.hubItem) {
        scheduleHubItemExit(resolved.hubKey, {
          kind: 'question',
          item: resolved.hubItem,
          statusText: `${kind === 'secret' ? '已取消' : '已跳过'} · 「${room.name || '群聊'}」`,
          tone: 'muted',
          holdMs: 950,
        });
      }
      scheduleRefresh(180);
    } else {
      const entry = queueLocalMessage(room.id, payload, []);
      await sendLocalMessage(entry, true);
      ui.promptDrafts.delete(msgId);
      ui.collapsedPromptDocks.delete(msgId);
      ui.expandedPromptDocks.delete(msgId);
      if (ui.activePromptMsgId === msgId) ui.activePromptMsgId = null;
    }
  } finally {
    ui.promptSubmitting.delete(msgId);
    render();
  }
}

function collectRoomPendingActions(room) {
  if (!room?.id || isArchivedRoom(room)) return [];
  const timeline = ui.messagesRoomId === room.id ? mergedRoomMessages(room.id, ui.messages) : [];
  const structured = [];
  const pending = room.pending_prompt;
  const openReply = pending?.kind === 'reply' ? { type: 'reply', kind: 'reply', message: {
    id: pending.message_id, senderId: pending.sender_id, senderName: pending.sender_name,
  } } : null;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const msg = timeline[i];
    if (!msg || msg.senderId === 'user' || msg.senderId === 'system') continue;
    if (msg.prompt?.questions?.length) {
      if (!findPromptAnswer(msg, timeline)) {
        structured.push({ type: 'prompt', kind: msg.prompt.kind || 'question', message: msg });
      }
    }
  }
  const rank = item => (['secret', 'permission', 'confirm'].includes(item.kind) ? 0 : item.kind === 'question' ? 1 : 2);
  structured.sort((a, b) => rank(a) - rank(b));
  const items = openReply ? [...structured, openReply] : structured;
  if (!items.length) {
    const waitingTasks = (ui.roomTasks || []).filter(t => {
      if (!t || !['waiting', 'awaiting_user'].includes(t.status) || t.gate?.locked || t.user_replied_at || t.runtime_status) return false;
      const hasAwaitingStep = Array.isArray(t.steps) && t.steps.some(s => s.status === 'awaiting_user');
      const text = `${t.status_label || ''} ${t.waiting_reason || ''}`;
      return Boolean(t.status === 'awaiting_user' || t.has_prompt || hasAwaitingStep || /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|决定|意见)/i.test(text));
    });
    if (waitingTasks.length) {
      items.push({ type: 'task_waiting', kind: 'task_waiting', task: waitingTasks[0] });
    }
  }
  return items;
}

function renderDockInlinePromptForm(message) {
  const prompt = message?.prompt;
  if (!prompt?.questions?.length) return '';
  const kind = prompt.kind || 'question';
  const draft = ui.promptDrafts.get(message.id) || {};
  const busy = ui.promptSubmitting.has(message.id);
  const ready = isPromptReady(prompt, draft);
  const instantSingle = isInstantSingleChoicePrompt(prompt);
  const instantCustom = instantSingle && Boolean(prompt.questions[0].allow_custom);
  const hasInstantCustomText = instantCustom && Boolean((draft[prompt.questions[0].id]?.custom || '').trim());
  const submitLabel = prompt.submit_label || (kind === 'permission' ? '确认授权' : kind === 'confirm' ? '确认' : '提交选择');
  const questionsHtml = prompt.questions.map((q, qIndex) => {
    const qDraft = draft[q.id] || { selected: [], custom: '' };
    const modeTag = q.mode === 'multi' ? '多选' : q.mode === 'text' ? '填写' : '单选';
    const optionsHtml = q.mode !== 'text' ? `<div class="prompt-options">${(q.options || []).map(opt => {
      const selected = qDraft.selected.includes(opt.id);
      const toneClass = opt.tone === 'primary' ? 'tone-primary' : opt.tone === 'danger' ? 'tone-danger' : '';
      return `<button type="button" class="prompt-option ${selected ? 'selected' : ''} ${toneClass}"
        data-action="prompt-toggle" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-opt-id="${esc(opt.id)}" data-mode="${esc(q.mode)}"${instantSingle ? ' data-instant="1"' : ''}
        aria-pressed="${selected}" ${!ui.protocolReady || busy ? 'disabled' : ''}>
        <span class="prompt-option-indicator ${q.mode === 'multi' ? 'is-checkbox' : 'is-radio'}" aria-hidden="true">${selected ? icon('check', 12) : ''}</span>
        <span class="prompt-option-copy">
          <span class="prompt-option-label">${esc(opt.label)}${busy && selected && instantSingle ? '<em class="prompt-rec-badge">提交中…</em>' : opt.recommended ? '<em class="prompt-rec-badge">推荐</em>' : ''}</span>
          ${opt.description ? `<small class="prompt-option-desc">${esc(opt.description)}</small>` : ''}
        </span>
      </button>`;
    }).join('')}</div>` : '';
    const placeholder = q.custom_placeholder || (q.mode === 'text' ? '请输入回答，按 Enter 提交…' : '补充说明或自填其他想法（选填）…');
    const customHtml = (q.mode === 'text' || q.allow_custom)
      ? `<div class="prompt-custom-wrap"><input type="text" class="prompt-custom-input"
          data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-mode="${esc(q.mode)}"
          value="${esc(qDraft.custom || '')}" placeholder="${esc(placeholder)}" ${busy ? 'disabled' : ''}></div>`
      : '';
    const allSelected = q.mode === 'multi' && (q.options || []).length > 0 && (q.options || []).every(opt => qDraft.selected.includes(opt.id));
    const selectAllBtn = q.mode === 'multi' && (q.options || []).length > 1
      ? `<button type="button" class="text-button" style="font-size:12px;padding:0 4px" data-action="prompt-select-all" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" ${busy ? 'disabled' : ''}>${allSelected ? '取消全选' : '全选'}</button>`
      : '';
    return `<div class="prompt-question" data-qid="${esc(q.id)}">
      <div class="prompt-question-head">
        <span class="prompt-question-label">${prompt.questions.length > 1 ? `${qIndex + 1}. ` : ''}${esc(q.label)}</span>
        <span class="prompt-question-meta">${selectAllBtn}${esc(modeTag)}${q.required === false ? ' · 选填' : ''}</span>
      </div>
      ${optionsHtml}${customHtml}
    </div>`;
  }).join('');
  const submitBtnHtml = !instantSingle
    ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}" ${!ui.protocolReady || busy || !ready ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
    : instantCustom
      ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}" ${hasInstantCustomText ? '' : 'hidden'} ${!ui.protocolReady || busy || !hasInstantCustomText ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
      : '';
  return `<div class="pending-dock-inline-form">
    <div class="prompt-card is-${esc(kind)}" data-prompt-msg="${esc(message.id)}">
      <div class="prompt-questions">${questionsHtml}</div>
      <div class="prompt-card-foot">
        ${!instantSingle || instantCustom ? '<span class="prompt-enter-hint">Enter 提交</span>' : ''}
        <button type="button" class="secondary-button prompt-skip-btn" data-action="prompt-skip" data-msg-id="${esc(message.id)}" ${!ui.protocolReady || busy ? 'disabled' : ''}>跳过</button>
        ${submitBtnHtml}
      </div>
    </div>
  </div>`;
}

function renderPendingPromptDock(room) {
  const pending = collectRoomPendingActions(room).filter(item => item.type === 'prompt');
  if (!pending.length) return '';
  const top = pending[0];
  const extraCount = pending.length > 1 ? `<span class="pending-dock-count">+${pending.length - 1}</span>` : '';
  const msg = top.message;
  const prompt = msg.prompt;
  const kind = top.kind;
  const dockKey = msg.id;
  const collapsed = ui.collapsedPromptDocks.has(dockKey);
  const isStrong = kind === 'confirm' || kind === 'permission' || kind === 'secret';
  const badgeText = kind === 'secret' ? '隐私输入' : kind === 'permission' ? '权限确认' : kind === 'confirm' ? '待你确认' : '待你选择';
  const title = prompt.title || prompt.questions?.[0]?.label || badgeText;
  const busy = ui.promptSubmitting.has(msg.id);
  if (collapsed) {
    return `<div class="pending-prompt-dock ${isStrong ? 'is-confirm' : 'is-question'} is-collapsed" role="region" aria-label="${esc(badgeText)}">
      <div class="pending-dock-main">
        <span class="pending-dock-pulse" aria-hidden="true"></span>
        <span class="pending-dock-badge">${esc(badgeText)}</span>
        <div class="pending-dock-copy"><div class="pending-dock-head"><strong>${esc(title)}</strong>${extraCount}</div></div>
        <div class="pending-dock-actions">
          <button type="button" class="primary-button small-button" data-action="prompt-dock-expand" data-dock-key="${esc(dockKey)}">展开</button>
        </div>
      </div>
    </div>`;
  }
  const singleChoiceQ = kind !== 'secret' && prompt.questions?.length === 1 && prompt.questions[0].mode === 'single' && (prompt.questions[0].options?.length || 0) > 0 && prompt.questions[0].options.length <= 5
    ? prompt.questions[0]
    : null;
  const autoExpandForm = kind !== 'secret' && !singleChoiceQ;
  const formExpanded = kind !== 'secret' && (autoExpandForm || ui.expandedPromptDocks.has(dockKey));
  const draft = ui.promptDrafts.get(msg.id) || {};
  const qDraft = singleChoiceQ ? (draft[singleChoiceQ.id] || { selected: [], custom: '' }) : null;
  const quickChoicesHtml = singleChoiceQ && !formExpanded
    ? `<div class="pending-dock-choices">${singleChoiceQ.options.map(opt => {
        const sel = qDraft.selected.includes(opt.id);
        return `<button type="button" class="pending-dock-chip ${sel ? 'is-selected' : ''} ${opt.recommended ? 'is-recommended' : ''}" data-action="prompt-toggle" data-instant="1" data-msg-id="${esc(msg.id)}" data-qid="${esc(singleChoiceQ.id)}" data-opt-id="${esc(opt.id)}" data-mode="single" title="${esc(opt.description || opt.label)}" ${!ui.protocolReady || busy ? 'disabled' : ''}>${esc(opt.label)}${busy && sel ? ' · 提交中…' : opt.recommended ? ' · 推荐' : ''}</button>`;
      }).join('')}</div>`
    : '';
  const inlineFormHtml = formExpanded ? renderDockInlinePromptForm(msg) : '';
  const toggleDetailBtn = kind === 'secret'
    ? `<button type="button" class="primary-button small-button" data-action="prompt-secret-open" data-msg-id="${esc(msg.id)}">安全填写</button>`
    : singleChoiceQ
      ? `<button type="button" class="text-button" data-action="prompt-dock-toggle-form" data-dock-key="${esc(dockKey)}">${formExpanded ? '简洁选项' : (singleChoiceQ.allow_custom ? '详细/自定义' : '看详情')}</button>`
      : '';
  return `<div class="pending-prompt-dock ${isStrong ? 'is-confirm' : 'is-question'}" role="region" aria-label="${esc(badgeText)}">
    <div class="pending-dock-main">
      <span class="pending-dock-pulse" aria-hidden="true"></span>
      ${avatar(msg.senderId, 24, '')}
      <div class="pending-dock-copy">
        <div class="pending-dock-head">
          <span class="pending-dock-badge">${esc(badgeText)}</span>
          <strong>${esc(title)}</strong>
          ${extraCount}
        </div>
        ${prompt.description ? `<div class="pending-dock-desc">${esc(prompt.description.slice(0, 220))}</div>` : ''}
      </div>
      <div class="pending-dock-actions">
        ${toggleDetailBtn}
        <button type="button" class="text-button" data-action="jump-to-prompt-msg" data-msg-id="${esc(msg.id)}">定位</button>
        ${!formExpanded ? `<button type="button" class="text-button" data-action="prompt-skip" data-msg-id="${esc(msg.id)}" ${busy ? 'disabled' : ''}>跳过</button>` : ''}
        <button type="button" class="text-button" data-action="prompt-dock-collapse" data-dock-key="${esc(dockKey)}">收起</button>
      </div>
    </div>
    ${quickChoicesHtml}
    ${inlineFormHtml}
  </div>`;
}

function syncDocumentTitle() {
  const allRooms = [...(state.rooms || [])];
  const hasConfirm = allRooms.some(r => !isArchivedRoom(r) && ['confirm', 'permission', 'secret'].includes(r.pending_prompt?.kind));
  const hasReply = !hasConfirm && allRooms.some(r => !isArchivedRoom(r) && Boolean(r.pending_prompt));
  const next = hasConfirm ? '[待你确认] Summon Bot' : hasReply ? '[等你回复] Summon Bot' : 'Summon Bot';
  if (document.title !== next) document.title = next;
}

function activeRoomPendingRequests() {
  const items = [];
  for (const exec of ui.roomExecutions || []) {
    if (!exec?.pending_requests?.length) continue;
    for (const req of exec.pending_requests) {
      const key = JSON.stringify([exec.execution_ref, exec.control_version, req.request_id]);
      items.push({ exec, req, key });
    }
  }
  return items;
}

function execSkipChoiceId(choices = []) {
  return choices.find(c => ['cancel', 'decline', 'deny'].includes(c.id))?.id || null;
}

const EXEC_SECRET_HINT_RE = /password|passwd|passphrase|token|secret|api[_\s-]?key|credential|otp|2fa|\bpin\b|密码|口令|密钥|令牌|验证码/i;

function isExecPromptSecret(key, question = '') {
  if (ui.execPromptMasked.has(key)) return ui.execPromptMasked.get(key);
  return EXEC_SECRET_HINT_RE.test(String(question || ''));
}

function renderRoomPendingPrompts() {
  const items = activeRoomPendingRequests();
  if (!items.length) return '';
  return `<div class="chat-pending-prompts">${items.map(({ exec, req, key }) => {
    const isApproval = req.kind === 'approval';
    const busy = ui.execPromptBusy.has(key);
    const currentVal = ui.execPromptDrafts.get(key) ?? '';
    const choices = req.choices || [];
    const isSecretText = !choices.length && isExecPromptSecret(key, req.question);
    const skipId = execSkipChoiceId(choices);
    const actorLabel = nameOf(exec.execution_actor?.id || exec.bot_id);
    const keySlug = key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const inputId = 'exec-prompt-' + keySlug;
    const body = choices.length
      ? `<div class="prompt-options">${choices.map(choice => {
          const cid = choice.id;
          const selected = currentVal === cid;
          const toneClass = cid === 'accept' ? 'tone-primary' : ['deny', 'decline', 'cancel'].includes(cid) ? 'tone-danger' : '';
          return `<button type="button" id="${esc('exec-opt-' + keySlug + '-' + cid)}" class="prompt-option ${selected ? 'selected' : ''} ${toneClass}"
            data-action="exec-prompt-select" data-exec-key="${esc(key)}" data-choice-id="${esc(cid)}" aria-pressed="${selected}" ${!ui.protocolReady || busy ? 'disabled' : ''}>
            <span class="prompt-option-indicator is-radio" aria-hidden="true">${selected ? icon('check', 12) : ''}</span>
            <span class="prompt-option-copy"><span class="prompt-option-label">${esc(choice.label || cid)}${busy && selected ? '<em class="prompt-rec-badge">提交中…</em>' : ''}</span></span>
          </button>`;
        }).join('')}</div>`
      : `<div class="prompt-custom-wrap"><input type="${isSecretText ? 'password' : 'text'}" id="${esc(inputId)}" class="exec-prompt-input prompt-custom-input"
          data-exec-key="${esc(key)}" value="${esc(currentVal)}" placeholder="${isSecretText ? '隐私输入（Enter 提交）' : '输入回答，按 Enter 提交…'}"
          ${isSecretText ? 'autocomplete="off" spellcheck="false"' : ''} ${busy ? 'disabled' : ''}></div>`;
    const secretToggleBtn = !choices.length
      ? `<button type="button" class="exec-secret-toggle ${isSecretText ? 'active' : ''}" data-action="exec-prompt-toggle-secret" data-exec-key="${esc(key)}" data-question="${esc(req.question || '')}" ${busy ? 'disabled' : ''}>${icon('lock', 12)} 隐私</button>`
      : '';
    const footHtml = !choices.length
      ? `<div class="prompt-card-foot">
          <span class="prompt-enter-hint">Enter 提交</span>
          <button type="button" class="primary-button prompt-submit-btn ${isSecretText ? 'prompt-secret-open-btn' : ''}" data-action="exec-prompt-submit" data-exec-key="${esc(key)}" ${!ui.protocolReady || busy || !String(currentVal).trim() ? 'disabled' : ''}>${busy ? '提交中…' : isSecretText ? '提交' : isApproval ? '确认审批' : '提交回答'}</button>
        </div>`
      : skipId
        ? `<div class="prompt-card-foot">
            <button type="button" class="secondary-button prompt-skip-btn" data-action="exec-prompt-skip" data-exec-key="${esc(key)}" ${!ui.protocolReady || busy ? 'disabled' : ''}>跳过</button>
          </div>`
        : '';
    return `<div class="prompt-card exec-pending-card ${isSecretText ? 'is-secret' : isApproval ? 'is-permission' : 'is-question'}" data-exec-key="${esc(key)}">
      <div class="prompt-card-head">
        <span class="prompt-kind-badge">${isSecretText ? `${icon('shield', 12)} 隐私输入` : isApproval ? '执行权限审批' : '执行会话提问'}</span>
        <strong class="prompt-title">${esc(actorLabel)}${exec.engine ? ` · ${esc(exec.engine)}` : ''}</strong>
        ${secretToggleBtn}
      </div>
      ${req.question ? `<p class="exec-pending-question">${esc(req.question)}</p>` : ''}
      ${body}
      ${footHtml}
    </div>`;
  }).join('')}</div>`;
}

async function submitExecPromptCard(key, overrideValue = null) {
  const item = activeRoomPendingRequests().find(entry => entry.key === key);
  if (!item || ui.execPromptBusy.has(key) || !ui.protocolReady) return;
  const val = String(overrideValue ?? ui.execPromptDrafts.get(key) ?? '').trim();
  if (!val) return;
  const isSecretText = !overrideValue && !(item.req.choices || []).length && isExecPromptSecret(key, item.req.question);
  ui.execPromptBusy.add(key);
  render();
  try {
    if (isSecretText && item.exec.execution_ref?.kind === 'session') {
      await api('/api/secrets/deliver', 'POST', {
        target: {
          kind: 'session_input',
          session_id: item.exec.execution_ref.id,
          control_version: item.exec.control_version,
          request_id: item.req.request_id,
        },
        fields: { input: val },
      }, { clientId: newClientId() });
    } else {
      await api('/api/executions/input', 'POST', {
        target: item.exec.execution_ref,
        kind: 'reply',
        control_version: item.exec.control_version,
        request_id: item.req.request_id,
        input: val,
      }, { clientId: newClientId() });
    }
    ui.execPromptDrafts.delete(key);
    ui.execPromptMasked.delete(key);
    toast(overrideValue ? '已跳过该执行请求' : isSecretText ? '已提交' : item.req.kind === 'approval' ? '已提交审批决定' : '已提交执行回答');
    await refresh();
  } finally {
    ui.execPromptBusy.delete(key);
    render();
  }
}

async function skipExecPromptCard(key) {
  const item = activeRoomPendingRequests().find(entry => entry.key === key);
  if (!item) return;
  const skipId = execSkipChoiceId(item.req.choices || []);
  if (!skipId) return;
  return submitExecPromptCard(key, skipId);
}

const MESSAGE_ACK_DELAY_MS = 1000;
let ackRevealTimer = null;
let ackRevealTargetAt = 0;

function scheduleAckReveal(targetAt) {
  const delay = Math.max(20, targetAt - Date.now() + 20);
  if (ackRevealTimer && ackRevealTargetAt && ackRevealTargetAt <= targetAt + 10) return;
  if (ackRevealTimer) clearTimeout(ackRevealTimer);
  ackRevealTargetAt = targetAt;
  ackRevealTimer = setTimeout(() => {
    ackRevealTimer = null;
    ackRevealTargetAt = 0;
    if (ui.view === 'chat') render();
  }, delay);
}

function resolveMessageAcks(message, timeline, ctx = null) {
  const candidates = [];
  const seen = new Set();
  for (const item of message.acks || []) {
    if (!item?.botId || seen.has(item.botId)) continue;
    seen.add(item.botId);
    candidates.push({ botId: item.botId, label: item.label || '收到', at: parseTimestampMs(item.at) });
  }
  const mentions = message.mentions || [];
  if (mentions.length && !message._delivery) {
    const activeBots = ctx?.activeBots || new Set([
      ...(ui.roomActivities || []).filter(a => a.phase && a.phase !== 'fast_read').map(a => a.bot_id),
      ...(ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).map(e => e.execution_actor?.id || e.bot_id),
    ].filter(Boolean));
    for (const botId of mentions) {
      if (botId === 'user' || seen.has(botId) || !activeBots.has(botId)) continue;
      const isLatest = ctx?.latestMentionByBot
        ? ctx.latestMentionByBot.get(botId) === message.id
        : ([...timeline].reverse().find(m => !m._delivery && (m.mentions || []).includes(botId))?.id === message.id);
      if (isLatest) {
        seen.add(botId);
        candidates.push({ botId, label: '收到', at: 0 });
      }
    }
  }
  if (!candidates.length) return [];
  const nowMs = Date.now();
  const msgAt = parseTimestampMs(message.createdAt);
  const minRevealAt = msgAt > 0 ? msgAt + MESSAGE_ACK_DELAY_MS : 0;
  const visible = [];
  for (const item of candidates) {
    const revealAt = Math.max(minRevealAt, item.at || 0);
    if (revealAt > nowMs) {
      scheduleAckReveal(revealAt);
      continue;
    }
    const fresh = revealAt > 0 && (nowMs - revealAt) < 550;
    visible.push({ botId: item.botId, label: item.label, fresh });
  }
  return visible;
}

function renderMessageAcks(message, timeline, ctx = null) {
  const acks = resolveMessageAcks(message, timeline, ctx);
  if (!acks.length) return '';
  return `<div class="message-acks" aria-label="快捷确认">${acks.map(ack => {
    const appearance = botAvatar(ack.botId);
    return `<span class="message-ack-pill ${ack.fresh ? 'is-fresh' : ''}" style="--ack-color:${esc(appearance.color || 'var(--ok)')}">
      <span class="message-ack-badge">${icon('check', 11)}<span>${esc(ack.label)}</span></span>
      <span class="message-ack-sep" aria-hidden="true"></span>
      ${face(appearance, 15, { static: true })}
      <span class="message-ack-name">${esc(nameOf(ack.botId))}</span>
    </span>`;
  }).join('')}</div>`;
}

function isInternalOnlyMessage(message) {
  if (!message || typeof message !== 'object') return false;
  if (message.internalOnly === true || message.internal_only === true) return true;
  const content = String(message.content || '').trim();
  const details = String(message.details || '').trim();
  return !content && Boolean(details) && !(message.attachments?.length) && !message.prompt && !message.promptResponse;
}

function renderTaskHandoffList(handoffs = []) {
  if (!handoffs.length) return '';
  return `<div class="task-handoff-items">${handoffs.map(item => {
    const senderId = item.sender_id || item.senderId;
    const senderLabel = item.sender_name || item.senderName || nameOf(senderId);
    const body = item.details || '';
    const timeStr = item.created_at || item.createdAt ? formatTime(item.created_at || item.createdAt) : '';
    return `<div class="task-handoff-item">
      <div class="task-handoff-head">
        <strong>${esc(senderLabel)}</strong>
        ${timeStr ? `<time>${esc(timeStr)}</time>` : ''}
      </div>
      <div class="task-handoff-body">${richText(body)}</div>
    </div>`;
  }).join('')}</div>`;
}

const HUB_FILTER_LABELS = { all: '全部', question: '待处理', idea: '建议', relay: '通知', reminder: '提醒' };

function buildHubQuestionVirtual(room, pending) {
  const senderId = pending.sender_id || room?.lead_bot_id || 'system';
  return {
    _hubVirtual: 'question',
    _hubKey: `q:${room.id}:${pending.message_id || pending.task_id || 'pending'}`,
    id: pending.message_id || `task-${pending.task_id}`,
    roomId: room.id,
    roomName: room.name || '群聊',
    senderId,
    senderName: pending.sender_name || nameOf(senderId) || room.name || '伙伴',
    kind: pending.kind || 'question',
    title: pending.title || '',
    preview: pending.preview || '',
    content: pending.content || pending.preview || pending.title || '',
    taskId: pending.task_id || null,
    prompt: pending.prompt || null,
    createdAt: pending.created_at || room.updatedAt || new Date().toISOString(),
  };
}

function buildHubIdeaVirtual(idea) {
  const eggId = idea.source_bot_id || eggBotMember()?.id || 'system';
  return {
    _hubVirtual: 'idea',
    _hubKey: `idea:${idea.id}`,
    id: `idea:${idea.id}`,
    ideaId: idea.id,
    idea,
    senderId: eggId,
    senderName: idea.source_bot_name || nameOf(eggId) || 'EggBot',
    sourceRoomId: idea.room_id || null,
    sourceRoomName: idea.source_room_name || (idea.room_id ? roomById(idea.room_id)?.name : '') || '',
    createdAt: idea.updated_at || idea.created_at || new Date().toISOString(),
  };
}

function collectHubLiveItems() {
  const items = [];
  const exitingKeys = new Set(ui.exitingHubItems.keys());
  for (const r of (state.rooms || [])) {
    if (!r?.id || isArchivedRoom(r) || isSummonHubRoom(r)) continue;
    const list = Array.isArray(r.pending_prompts) ? r.pending_prompts : (r.pending_prompt ? [r.pending_prompt] : []);
    for (const pending of list) {
      if (!pending) continue;
      const virtual = buildHubQuestionVirtual(r, pending);
      if (exitingKeys.has(virtual._hubKey)) continue;
      items.push(virtual);
    }
  }
  for (const idea of (state.openIdeas || [])) {
    if (!idea?.id) continue;
    const virtual = buildHubIdeaVirtual(idea);
    if (exitingKeys.has(virtual._hubKey)) continue;
    items.push(virtual);
  }
  for (const exiting of ui.exitingHubItems.values()) {
    if (exiting?.item) items.push({ ...exiting.item, _exiting: exiting });
  }
  return items;
}

function isLegacySupersededHubCard(message) {
  const card = message?.card;
  if (!card) return false;
  if (card.kind === 'idea') return true;
  if (card.kind === 'relay' && ['待确认', '等你回复'].includes(card.badge)) return true;
  return false;
}

function renderHubNotificationBubble(message, roomId) {
  const card = message.card;
  const kind = card.kind || 'relay';
  const status = card.status || 'open';
  const isActed = status !== 'open';
  const hubRoom = roomById(roomId);
  const sourceRoom = card.source_room_id ? roomById(card.source_room_id) : null;
  const canJumpSource = Boolean(card.source_room_id && card.source_room_id !== roomId && sourceRoom);

  const senderLabel = kind === 'reminder'
    ? (nameOf(hubRoom?.lead_bot_id) || 'Summon')
    : (card.source_room_name || card.title || '动态');
  const avatarSlot = kind === 'reminder'
    ? (hubRoom?.lead_bot_id && botById(hubRoom.lead_bot_id)
        ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(hubRoom.lead_bot_id)}" aria-label="查看 ${esc(senderLabel)}">${avatar(hubRoom.lead_bot_id, 36, '')}</button>`
        : `<span class="message-avatar">${groupAvatar(hubRoom, 36, '')}</span>`)
    : sourceRoom
      ? `<button class="message-avatar-button" data-action="jump-card-source" data-room="${esc(sourceRoom.id)}" data-msg-id="${esc(card.source_message_id || '')}" aria-label="打开 ${esc(sourceRoom.name)}">${groupAvatar(sourceRoom, 36, '')}</button>`
      : (card.source_bot_id && botById(card.source_bot_id)
          ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(card.source_bot_id)}" aria-label="查看 ${esc(nameOf(card.source_bot_id))}">${avatar(card.source_bot_id, 36, '')}</button>`
          : `<span class="message-avatar">${groupAvatar(hubRoom, 36, '')}</span>`);

  const tagHtml = kind === 'reminder'
    ? '<span class="bubble-inline-tag is-reminder">提醒</span>'
    : card.urgent
      ? `<span class="bubble-inline-tag is-urgent">${esc(card.badge || '告警')}</span>`
      : '';
  const createdHint = kind === 'reminder' && card.created_from_at
    ? `<span class="bubble-submeta">设于 ${esc(formatTime(card.created_from_at, true))}</span>`
    : '';
  const moreBtn = `<button type="button" class="bubble-hover-more" data-action="open-bubble-menu" data-id="${esc(message.id)}" title="更多操作" aria-label="更多操作">⋯</button>`;

  const bodyText = card.summary || message.content || '';
  const foldedItems = Array.isArray(card.items) && card.items.length > 1 ? card.items : null;
  const titleLine = kind === 'relay' && card.title && card.title !== senderLabel
    ? `<div class="bubble-card-title">${esc(card.title)}</div>`
    : '';
  const foldHtml = foldedItems
    ? `<details class="bubble-fold">
        <summary>已合并近 20 分钟内 ${foldedItems.length} 条同类动态</summary>
        <ul class="bubble-fold-list">${foldedItems.map(it => `<li ${it.delivery_meta?.result_id ? `data-result-id="${esc(it.delivery_meta.result_id)}" data-result-revision="${esc(it.delivery_meta.result_revision || 1)}"` : ''}>
          <span class="bubble-fold-time">${esc(it.at ? formatTime(it.at) : '')}</span>
          <span class="bubble-fold-text">${esc(it.summary || '')}</span>
          ${canJumpSource && it.source_message_id ? `<button type="button" class="text-button" data-action="jump-card-source" data-room="${esc(card.source_room_id)}" data-msg-id="${esc(it.source_message_id)}">定位</button>` : ''}
        </li>`).join('')}</ul>
      </details>`
    : '';

  let footHtml = '';
  if (kind === 'relay' && canJumpSource) {
    footHtml = `<div class="bubble-source-foot">
      <button type="button" class="bubble-source-link" data-action="jump-card-source" data-room="${esc(card.source_room_id)}" data-msg-id="${esc(card.source_message_id || '')}">去「${esc(sourceRoom.name)}」↗</button>
    </div>`;
  } else if (kind === 'mandate') {
    if (card.status === 'open') {
      footHtml = `<div class="bubble-action-row">
        <button type="button" class="bubble-action-btn" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="revoke_mandate">拒绝/撤销</button>
        <button type="button" class="bubble-action-btn is-primary" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="confirm_mandate">确认授权（v${esc(card.mandate_version || 1)}）</button>
      </div>`;
    } else if (card.status === 'confirmed') {
      footHtml = `<div class="bubble-action-row">
        <span class="bubble-settled-note">${esc(card.status_label || '已授权生效')}</span>
        <button type="button" class="bubble-action-btn" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="pause_mandate">暂停委托</button>
        <button type="button" class="bubble-action-btn" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="revoke_mandate">撤销委托</button>
      </div>`;
    } else if (card.status_label) {
      footHtml = `<div class="bubble-source-foot"><span class="bubble-settled-note">${esc(card.status_label)}</span></div>`;
    }
  } else if (kind === 'reminder') {
    if (!isActed) {
      footHtml = `<div class="bubble-action-row">
        <button type="button" class="bubble-action-btn" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="snooze_reminder">1 小时后再提醒</button>
        <button type="button" class="bubble-action-btn is-primary" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="ack">知道了</button>
      </div>`;
    } else if (card.status_label) {
      footHtml = `<div class="bubble-source-foot"><span class="bubble-settled-note">${esc(card.status_label)}</span></div>`;
    }
  }

  const cardResultMeta = card.delivery_meta || message.delivery_meta || null;
  const resultAttrs = cardResultMeta?.result_id
    ? `data-result-id="${esc(cardResultMeta.result_id)}" data-result-revision="${esc(cardResultMeta.result_revision || 1)}"`
    : '';
  return `<article data-message-id="${esc(message.id)}" ${resultAttrs} data-motion-key="message:${esc(message.clientId || message.id)}"
      class="chat-message incoming in-group hub-bubble is-${esc(kind)} ${card.urgent ? 'is-urgent' : ''}">
    ${avatarSlot}
    <div class="bubble-column">
      <div class="message-identity">
        <strong>${esc(senderLabel)}</strong>
        ${tagHtml}
        ${createdHint}
        <time datetime="${esc(message.createdAt)}" title="${esc(formatTime(message.createdAt, true))}">${formatTime(message.createdAt)}</time>
        ${moreBtn}
      </div>
      <div class="message-bubble" tabindex="0">
        ${titleLine}
        <div class="message-content">${richText(bodyText)}</div>
        ${foldHtml}
        ${footHtml}
      </div>
    </div>
  </article>`;
}

function renderHubQuestionBubble(item) {
  const exiting = item._exiting || null;
  const senderId = item.senderId;
  const sourceRoom = roomById(item.roomId);
  const avatarSlot = botById(senderId)
    ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(senderId)}" aria-label="查看 ${esc(item.senderName)}">${avatar(senderId, 36, '')}</button>`
    : sourceRoom
      ? `<button class="message-avatar-button" data-action="jump-card-source" data-room="${esc(sourceRoom.id)}" data-msg-id="${esc(item.id || '')}" aria-label="打开 ${esc(sourceRoom.name)}">${groupAvatar(sourceRoom, 36, '')}</button>`
      : `<span class="message-avatar">${avatar(senderId, 36, '')}</span>`;

  const originBtn = `<button type="button" class="bubble-origin-pill" data-action="jump-card-source" data-room="${esc(item.roomId)}" data-msg-id="${esc(item.kind !== 'task_waiting' ? item.id : '')}">来自「${esc(item.roomName)}」↗</button>`;

  if (exiting) {
    return `<article data-message-id="${esc(item._hubKey)}" data-virtual="1" data-motion-key="hub:${esc(item._hubKey)}"
        class="chat-message incoming in-group hub-bubble is-ephemeral-bubble is-settled-feedback is-tone-${esc(exiting.tone || 'ok')} ${exiting.vanishing ? 'is-vanishing' : ''}">
      ${avatarSlot}
      <div class="bubble-column">
        <div class="message-identity">
          <strong>${esc(item.senderName)}</strong>
          ${originBtn}
          <time datetime="${esc(item.createdAt)}" title="${esc(formatTime(item.createdAt, true))}">${formatTime(item.createdAt)}</time>
        </div>
        <div class="message-bubble">
          <div class="bubble-feedback-line">${exiting.tone === 'ok' ? icon('check', 14) : ''}<span>${esc(exiting.statusText)}</span></div>
        </div>
      </div>
    </article>`;
  }

  const hasStructuredPrompt = Boolean(item.prompt?.questions?.length);
  let innerHtml = '';
  if (hasStructuredPrompt) {
    const virtualMsg = {
      id: item.id,
      roomId: item.roomId,
      senderId: item.senderId,
      senderName: item.senderName,
      content: item.content,
      prompt: item.prompt,
      createdAt: item.createdAt,
    };
    const contextText = item.content && item.content !== item.prompt.title ? `<div class="message-content">${richText(item.content)}</div>` : '';
    innerHtml = `${contextText}${renderMessagePrompt(virtualMsg, [], { targetRoomId: item.roomId })}`;
  } else {
    const bodyText = item.content || item.preview || item.title || '等待你的回复';
    const busy = ui.dismissingRooms.has(composerKey(item.roomId));
    const isTargetReplying = ui.hubCrossReply?.roomId === item.roomId && (!item.id || ui.hubCrossReply.messageId === item.id);
    innerHtml = `
      ${item.kind === 'task_waiting' && item.title && item.title !== bodyText ? `<div class="bubble-card-title">${esc(item.title)}</div>` : ''}
      <div class="message-content">${richText(bodyText)}</div>
      <div class="bubble-action-row">
        <button type="button" class="bubble-action-btn" data-action="dismiss-awaiting-reply" data-target-room="${esc(item.roomId)}" data-hub-key="${esc(item._hubKey)}" ${item.taskId ? `data-task-id="${esc(item.taskId)}"` : ''} ${item.kind === 'reply' && item.id ? `data-msg-id="${esc(item.id)}"` : ''} ${busy ? 'disabled' : ''}>${busy ? '处理中…' : '不用等'}</button>
        <button type="button" class="bubble-action-btn is-primary ${isTargetReplying ? 'is-active' : ''}" data-action="hub-cross-reply" data-target-room="${esc(item.roomId)}" data-hub-key="${esc(item._hubKey)}" ${item.taskId ? `data-task-id="${esc(item.taskId)}"` : ''} ${item.kind === 'reply' && item.id ? `data-msg-id="${esc(item.id)}"` : ''}>回复到原群</button>
      </div>`;
  }

  return `<article data-message-id="${esc(item._hubKey)}" data-virtual="1" data-motion-key="hub:${esc(item._hubKey)}"
      class="chat-message incoming in-group hub-bubble is-ephemeral-bubble is-hub-question"
      style="--member-color:${esc(botAvatar(senderId).color)}">
    ${avatarSlot}
    <div class="bubble-column">
      <div class="message-identity">
        <strong>${esc(item.senderName)}</strong>
        ${originBtn}
        <time datetime="${esc(item.createdAt)}" title="${esc(formatTime(item.createdAt, true))}">${formatTime(item.createdAt)}</time>
      </div>
      <div class="message-bubble" tabindex="0">
        ${innerHtml}
      </div>
    </div>
  </article>`;
}

function renderHubIdeaBubble(item) {
  const exiting = item._exiting || null;
  const idea = item.idea;
  const senderId = item.senderId;
  const avatarSlot = botById(senderId)
    ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(senderId)}" aria-label="查看 ${esc(item.senderName)}">${avatar(senderId, 36, '')}</button>`
    : `<span class="message-avatar">${avatar(senderId, 36, '')}</span>`;
  const originBtn = item.sourceRoomId && roomById(item.sourceRoomId)
    ? `<button type="button" class="bubble-origin-pill" data-action="jump-card-source" data-room="${esc(item.sourceRoomId)}">关联「${esc(item.sourceRoomName || roomById(item.sourceRoomId)?.name)}」↗</button>`
    : (item.sourceRoomName ? `<span class="bubble-submeta">关联「${esc(item.sourceRoomName)}」</span>` : '');

  if (exiting) {
    return `<article data-message-id="${esc(item._hubKey)}" data-virtual="1" data-motion-key="hub:${esc(item._hubKey)}"
        class="chat-message incoming in-group hub-bubble is-ephemeral-bubble is-settled-feedback is-tone-${esc(exiting.tone || 'ok')} ${exiting.vanishing ? 'is-vanishing' : ''}">
      ${avatarSlot}
      <div class="bubble-column">
        <div class="message-identity">
          <strong>${esc(item.senderName)}</strong>
          <span class="bubble-inline-tag is-idea">建议</span>
          ${originBtn}
          <time datetime="${esc(item.createdAt)}" title="${esc(formatTime(item.createdAt, true))}">${formatTime(item.createdAt)}</time>
        </div>
        <div class="message-bubble">
          <div class="bubble-feedback-line">${exiting.tone === 'ok' ? icon('check', 14) : ''}<span>${esc(exiting.statusText)}</span></div>
        </div>
      </div>
    </article>`;
  }

  const busy = ui.hubIdeaBusy.has(idea.id);
  const isTweaking = ui.draftIdeaTweak?.id === idea.id;
  return `<article data-message-id="${esc(item._hubKey)}" data-virtual="1" data-motion-key="hub:${esc(item._hubKey)}"
      class="chat-message incoming in-group hub-bubble is-ephemeral-bubble is-hub-idea"
      style="--member-color:${esc(botAvatar(senderId).color)}">
    ${avatarSlot}
    <div class="bubble-column">
      <div class="message-identity">
        <strong>${esc(item.senderName)}</strong>
        <span class="bubble-inline-tag is-idea">建议</span>
        ${originBtn}
        <time datetime="${esc(item.createdAt)}" title="${esc(formatTime(item.createdAt, true))}">${formatTime(item.createdAt)}</time>
      </div>
      <div class="message-bubble" tabindex="0">
        ${idea.title ? `<div class="bubble-card-title">${esc(idea.title)}</div>` : ''}
        <div class="message-content">${richText(idea.summary || '')}</div>
        ${idea.suggested_action ? `<div class="bubble-action-hint">建议：${esc(idea.suggested_action)}</div>` : ''}
        <div class="bubble-action-row">
          <button type="button" class="bubble-action-btn" data-action="hub-idea-action" data-idea-id="${esc(idea.id)}" data-idea-action="dismiss" ${busy ? 'disabled' : ''}>不用了</button>
          <button type="button" class="bubble-action-btn" data-action="hub-idea-action" data-idea-id="${esc(idea.id)}" data-idea-action="snooze" ${busy ? 'disabled' : ''}>稍后</button>
          <button type="button" class="bubble-action-btn ${isTweaking ? 'is-active' : ''}" data-action="hub-idea-tweak" data-idea-id="${esc(idea.id)}" ${busy ? 'disabled' : ''}>微调</button>
          <button type="button" class="bubble-action-btn is-primary" data-action="hub-idea-action" data-idea-id="${esc(idea.id)}" data-idea-action="adopt" ${busy ? 'disabled' : ''}>${busy ? '处理中…' : '采纳'}</button>
        </div>
      </div>
    </div>
  </article>`;
}

function formatBubbleContent(raw, room) {
  const html = richText(raw);
  if (!html || !/[@＠]/.test(raw || '')) return html;
  const memberSet = new Set(room?.members || []);
  const bots = [...(state.bots || [])]
    .filter(b => b && b.name)
    .sort((a, b) => {
      const lenDiff = b.name.length - a.name.length;
      if (lenDiff !== 0) return lenDiff;
      return (memberSet.has(b.id) ? 1 : 0) - (memberSet.has(a.id) ? 1 : 0);
    });
  if (!bots.length) return html;
  const parts = html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<[^>]+>)/g);
  return parts.map((segment, index) => {
    if (index % 2 === 1 || !/[@＠]/.test(segment)) return segment;
    let out = '';
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i];
      let matched = null;
      if ((ch === '@' || ch === '＠') && (i === 0 || !/[A-Za-z0-9._-]/.test(segment[i - 1]))) {
        for (const bot of bots) {
          const escapedName = esc(bot.name);
          if (segment.slice(i + 1, i + 1 + escapedName.length) === escapedName) {
            const nextChar = segment[i + 1 + escapedName.length] || '';
            if (isMentionBoundaryAfter(bot.name, nextChar)) {
              matched = { bot, len: escapedName.length };
              break;
            }
          }
        }
      }
      if (matched) {
        const b = matched.bot;
        out += `<button type="button" class="inline-bubble-mention" data-action="open-bot-details" data-id="${esc(b.id)}" style="--member-color:${esc(botAvatar(b).color || 'var(--accent)')}">${avatar(b.id, 16, '')}<span>${esc(b.name)}</span></button>`;
        i += matched.len;
      } else {
        out += ch;
      }
    }
    return out;
  }).join('');
}

function renderChatMessage(message, timeline, grouped, isGroup, previous = null, workingBotIds = null, roomId = ui.roomId, attachedHandoffs = [], ctx = null) {
  if (message?._hubVirtual === 'question') return renderHubQuestionBubble(message);
  if (message?._hubVirtual === 'idea') return renderHubIdeaBubble(message);
  if (message?.card) return renderHubNotificationBubble(message, roomId);
  const sender = message.senderId, own = sender === 'user', platform = ['system', 'platform'].includes(sender);
  const senderLabel = own ? (serverUserProfile()?.displayName || nameOf(sender)) : (message.senderName || nameOf(sender));
  const rawParent = message.replyTo ? (ctx?.byId ? ctx.byId.get(message.replyTo) : timeline.find(item => item.id === message.replyTo)) : null;
  const showReplyQuote = Boolean(message.replyTo && message.replyTo !== previous?.id && !rawParent?.promptResponse);
  const parent = showReplyQuote ? rawParent : null;
  const mentions = message.mentions || [];
  const identity = own || grouped || (!isGroup && !platform) ? '' : `<div class="message-identity"><strong>${esc(senderLabel)}</strong><time datetime="${esc(message.createdAt)}" title="${esc(formatTime(message.createdAt,true))}">${formatTime(message.createdAt)}</time></div>`;
  const ownTime = own && message.createdAt ? `<time class="outgoing-time" datetime="${esc(message.createdAt)}" title="${esc(formatTime(message.createdAt,true))}">${formatTime(message.createdAt)}</time>` : '';
  const msgAvatarKey = `msg:${roomId || ''}:${message.id}`;
  const isSenderWorking = Boolean(workingBotIds?.has(sender));
  const liveMsgKey = isSenderWorking || window.SummonAvatars?.has?.(msgAvatarKey) ? msgAvatarKey : '';
  const avatarSlot = own || (!isGroup && !platform) ? '' : grouped ? '<span class="message-avatar-spacer"></span>' : botById(sender)
    ? `<button class="message-avatar-button" data-action="open-bot-details" data-id="${esc(sender)}" aria-label="查看 ${esc(nameOf(sender))}">${avatar(sender,36,liveMsgKey,isSenderWorking ? 'work' : 'idle')}</button>`
    : `<span class="message-avatar">${avatar(sender,36,'')}</span>`;
  const reply = showReplyQuote ? `<button type="button" class="reply-quote" data-action="open-reference" data-kind="event" data-id="${esc(message.replyTo)}">
    <strong>${esc(parent ? nameOf(parent.senderId) : '引用消息')}</strong><span>${esc(parent ? messagePreview(parent) : '查看原文')}</span></button>` : '';
  const promptHtml = !own ? renderMessagePrompt(message, timeline, { ctx }) : '';
  const detailsHtml = message.details
    ? `<details class="msg-details"><summary>展开技术明细</summary><div class="msg-details-body">${richText(message.details)}</div></details>`
    : '';
  const handoffsHtml = attachedHandoffs.length
    ? `<details class="msg-task-handoffs"><summary>协作过程（${attachedHandoffs.length} 条内部交接）</summary>${renderTaskHandoffList(attachedHandoffs)}</details>`
    : '';
  const { images, fileAttachments, nonImageRefs } = collectMessageMedia(message);
  const msgRoom = roomById(roomId);
  const inlineMentionIds = new Set(extractMentionsFromText(msgRoom, message.content || '', []));
  const topMentions = mentions.filter(id => !inlineMentionIds.has(id));
  return `<article data-message-id="${esc(message.id)}" data-motion-key="message:${esc(message.clientId || message.id)}"
      class="chat-message ${own ? 'outgoing' : 'incoming'} ${isGroup ? 'in-group' : 'direct-message'} ${grouped ? 'continuation' : ''} ${platform ? 'system-message' : ''}"
      style="--member-color:${own || platform ? 'var(--accent)' : esc(botAvatar(sender).color)}">
    ${avatarSlot}
    <div class="bubble-column">${identity}<div class="message-bubble" tabindex="0">${reply}
      ${topMentions.length ? `<div class="bubble-target">${topMentions.map(id => id === 'user' ? `<span>@${esc(ownerName())}</span>` : botMention(id)).join('')}</div>` : ''}
      ${message.content ? `<div class="message-content">${formatBubbleContent(message.content, msgRoom)}</div>` : ''}
      ${detailsHtml}
      ${promptHtml}
      ${renderMessageImageGallery(images)}
      ${renderMessageAttachments(fileAttachments)}
      ${nonImageRefs.length ? `<div class="reference-list">${nonImageRefs.map(ref => renderReference(ref)).join('')}</div>` : ''}
      ${renderMessageAcks(message, timeline, ctx)}
      ${ownTime}
    </div>${handoffsHtml}${renderDelivery(message)}</div></article>`;
}

function mountOrPatchDraftChat(main) {
  const viewKey = 'chat:' + DRAFT_ROOM_ID;
  const egg = eggBotMember();
  const eggAppearance = egg ? botAvatar(egg) : window.SummonAvatars.defaults('bot-default-eggbot-local');
  const accent = eggAppearance.color || '#7D824B';
  const modelBanner = ui.protocolReady && state.modelSettings && !state.modelSettings.activeId
    ? `<div class="message-delivery" role="status" style="margin:8px 16px"><span>尚未配置默认聊天模型，配置后 Bot 即可开始响应。</span>
        <button type="button" class="text-button" data-action="open-settings" data-tab="models">配置模型</button></div>`
    : '';
  const writableWorkspaces = (state.workspaces || []).filter(item => item.write !== false);
  const selectedWs = writableWorkspaces.find(item => item.id === ui.draftWorkspaceId) || null;
  const wsMenu = ui.menu === 'draft-workspace' && writableWorkspaces.length
    ? `<div class="context-menu draft-workspace-menu" aria-label="选择群项目目录">
        ${writableWorkspaces.map(ws => `<button type="button" class="draft-ws-option ${ws.id === ui.draftWorkspaceId ? 'selected' : ''}" data-action="select-draft-workspace" data-id="${esc(ws.id)}">
          <span class="draft-ws-copy"><strong>${esc(ws.name)}</strong><small>${esc(ws.path)}</small></span>
          ${ws.id === ui.draftWorkspaceId ? icon('check', 15) : ''}
        </button>`).join('')}
        ${selectedWs ? `<button type="button" class="draft-ws-option clear" data-action="select-draft-workspace" data-id="">${icon('close', 14)}<span>暂不绑定目录</span></button>` : ''}
      </div>`
    : '';
  const hubOnlineNodes = window.SummonHub?.onlineNodes?.() || [];
  const draftNodePicker = hubOnlineNodes.length > 1
    ? `<label class="draft-ws-pill has-value" style="gap:6px"><span>电脑：</span><select data-hub-select="active-node" aria-label="选择建群电脑" style="border:0;background:transparent;color:inherit;font:inherit;outline:none">${hubOnlineNodes.map(n => `<option value="${esc(n.id)}" ${n.id === window.SummonHub.state.activeNodeId ? 'selected' : ''}>${esc(n.name)}${n.isLocal ? '（本机）' : ''}</option>`).join('')}</select></label>`
    : '';
  const wsPicker = (writableWorkspaces.length || draftNodePicker)
    ? `<div class="draft-composer-bar">${draftNodePicker}${writableWorkspaces.length ? `<div class="menu-anchor">
        <button type="button" class="draft-ws-pill ${selectedWs ? 'has-value' : ''}" data-action="toggle-draft-workspace" aria-expanded="${ui.menu === 'draft-workspace'}" ${ui.creatingRoomBusy ? 'disabled' : ''}>
          ${icon('folder', 15)}<span>${selectedWs ? `目录：${esc(selectedWs.name)}` : '绑定项目目录（可选）'}</span>
        </button>${wsMenu}</div>
        ${selectedWs ? `<button type="button" class="draft-ws-clear" data-action="clear-draft-workspace" aria-label="取消绑定目录" title="取消绑定目录">${icon('close', 14)}</button>` : ''}` : ''}
      </div>`
    : '';
  const draftText = ui.drafts[composerKey(DRAFT_ROOM_ID)] || '';
  const suggestions = NEW_GROUP_SUGGESTIONS.map(item => `
    <button type="button" class="draft-suggestion-card" data-action="draft-suggestion" data-id="${esc(item.id)}" ${!ui.protocolReady || ui.creatingRoomBusy ? 'disabled' : ''}>
      <strong>${esc(item.title)}</strong>
      <small>${esc(item.desc)}</small>
    </button>`).join('');

  let layout = main.firstElementChild;
  if (!layout?.dataset?.persistentDraft || main.dataset.viewKey !== viewKey) {
    $('.messages', main)?._summonChatScroll?.stop();
    main.innerHTML = `<div data-room-id="${DRAFT_ROOM_ID}" data-ready="true" data-persistent-draft="1" class="chat-layout draft-group-layout" style="--accent:${esc(accent)}">
      <section class="conversation">
        <div class="floating-header"><div class="header-left"><button class="mobile-back icon-button" data-action="room-back" aria-label="返回群聊列表">${icon('chevronBack',23)}</button>
          <button type="button" class="sidebar-toggle-btn" data-action="toggle-sidebar" title="收起 / 展开侧栏" aria-label="收起 / 展开侧栏">${icon('panel',18)}</button></div>
          <div class="chat-header-actions"></div></div>
        <div class="messages draft-group-stage" role="region" aria-label="开启新群聊">
          <div class="draft-model-slot" style="display:contents"></div>
          <div class="draft-group-hero">
            <div class="draft-group-avatar" aria-hidden="true">
              ${face(eggAppearance, 116, { key: 'draft-group:eggbot', identity: egg ? `bot:${egg.id}` : 'draft:eggbot', preview: true, intro: true, followPointer: true, state: ui.creatingRoomBusy ? 'work' : 'idle' })}
            </div>
            <div class="draft-group-bubble"></div>
            <div class="draft-group-suggestions" role="group" aria-label="默认建群建议"></div>
          </div>
        </div>
        <div class="composer-wrap draft-composer-wrap">
          <div class="draft-ws-slot" style="display:contents"></div>
          <form id="message-form" class="composer" data-room-id="${DRAFT_ROOM_ID}">
            <textarea id="message-input" name="content" rows="1" maxlength="16000" aria-label="描述你想建的群" placeholder="说说想建什么群、要做什么事，或点上方建议直接开始…"></textarea>
            <button type="submit" class="composer-send" aria-label="创建并发送">${icon('send',22)}</button>
          </form>
        </div>
      </section>
    </div>`;
    main.dataset.viewKey = viewKey;
    main._usageSig = null;
    layout = main.firstElementChild;
    layout._refs = {
      modelSlot: $('.draft-model-slot', layout),
      avatarHost: $('.draft-group-avatar', layout),
      bubble: $('.draft-group-bubble', layout),
      suggestions: $('.draft-group-suggestions', layout),
      wsSlot: $('.draft-ws-slot', layout),
      input: $('#message-input', layout),
    };
    window.SummonAvatars?.hydrate?.(layout._refs.avatarHost);
  }
  const refs = layout._refs;
  if (layout.style.getPropertyValue('--accent') !== accent) layout.style.setProperty('--accent', accent);
  if (refs._modelSig !== modelBanner) { refs._modelSig = modelBanner; refs.modelSlot.innerHTML = modelBanner; }
  const avatarSig = `${JSON.stringify(eggAppearance)}|${ui.creatingRoomBusy ? 'work' : 'idle'}`;
  if (refs._avatarSig !== avatarSig) {
    refs._avatarSig = avatarSig;
    window.SummonAvatars?.update?.(refs.avatarHost, eggAppearance, { state: ui.creatingRoomBusy ? 'work' : 'idle' });
  }
  const bubbleHtml = `<span class="draft-group-sender">${esc(egg?.name || 'EggBot')} · 团队孵化</span>
    <h1>${ui.creatingRoomBusy ? '正在为你建群并安排伙伴…' : '你想要建一个什么群呢？'}</h1>
    <p>${ui.creatingRoomBusy ? '群主控与 EggBot 正在就位，马上进入对话。' : '直接告诉我你想推进的项目、长期事务或想要的专员，我会立刻建群、命名并为你配齐团队。'}</p>`;
  if (refs._bubbleSig !== bubbleHtml) { refs._bubbleSig = bubbleHtml; refs.bubble.innerHTML = bubbleHtml; }
  if (refs._suggSig !== suggestions) { refs._suggSig = suggestions; refs.suggestions.innerHTML = suggestions; }
  if (refs._wsSig !== wsPicker) {
    const hadMenu = Boolean($('.draft-workspace-menu', refs.wsSlot));
    refs._wsSig = wsPicker;
    refs.wsSlot.innerHTML = wsPicker;
    if (!hadMenu && ui.menu === 'draft-workspace') {
      const m = $('.draft-workspace-menu', refs.wsSlot);
      if (m) window.SummonMotion?.animateMenuIn?.(m);
    }
  }
  refs.input.disabled = Boolean(ui.creatingRoomBusy);
  if (!refs.input._composing && refs.input.value !== draftText) {
    refs.input.value = draftText;
    resizeComposer(refs.input);
  } else {
    updateComposerButton(refs.input);
  }
}

function botAvatarSig(botOrId) {
  const bot = typeof botOrId === 'string' ? botById(botOrId) : botOrId;
  if (!bot) return String(botOrId || '');
  const a = botAvatar(bot);
  const imgTag = a.image ? `${a.image.length}:${a.image.slice(-24)}` : '';
  return `${bot.revision ?? 0}|${a.shape}|${a.color}|${a.secondary}|${a.ink}|${a.paper}|${imgTag}`;
}

function buildMessageStructuralSig(message, { grouped, isGroup, showReplyQuote, parent, acks, attachedHandoffs, promptAnswer, senderLabel }) {
  const sender = message.senderId;
  const senderAvatar = sender === 'user'
    ? (serverUserProfile()?.avatar ? `u:${serverUserProfile().avatar.length}` : (serverUserProfile()?.displayName || ''))
    : (grouped ? '' : botAvatarSig(sender));
  const promptPart = message.prompt
    ? `${JSON.stringify(message.prompt)}|${JSON.stringify(promptAnswer || null)}|${ui.promptSubmitting.has(message.id)}|${ui.protocolReady}|${JSON.stringify(Object.entries(ui.promptDrafts.get(message.id) || {}).map(([k, v]) => [k, v.selected]))}`
    : '';
  const attPart = message.attachments?.length
    ? message.attachments.map(a => `${a.id}:${a.name}:${a.size}:${a.unavailable}:${a.previewUrl || a.url}`).join('|')
    : '';
  const refPart = message.references?.length ? JSON.stringify(message.references) : '';
  const ackPart = acks.length ? acks.map(a => `${a.botId}:${a.label}`).join(',') : '';
  const handoffPart = attachedHandoffs.length ? attachedHandoffs.map(h => `${h.id}:${h.details?.length || 0}`).join(',') : '';
  const delivPart = message._delivery ? JSON.stringify(message._delivery) : '';
  const replyPart = showReplyQuote ? `${message.replyTo}:${parent?.senderId || ''}:${(parent?.content || '').slice(0, 80)}` : '';
  return `${message.id}|${message.clientId || ''}|${sender}|${senderLabel}|${senderAvatar}|${message.createdAt || ''}|${message.updatedAt || ''}|${grouped ? 1 : 0}|${isGroup ? 1 : 0}|${replyPart}|${(message.mentions || []).join(',')}|${message.content || ''}|${message.details || ''}|${attPart}|${refPart}|${ackPart}|${handoffPart}|${delivPart}|${promptPart}`;
}

function mountOrPatchChat(main, activeChatKey) {
  if (window.SummonHub?.state?.initialized && !window.SummonHub.onlineNodes().length) {
    const key = 'chat:no-nodes';
    const html = window.SummonHub.renderNoOnlineNodesEmpty();
    if (main.dataset.viewKey !== key || main._usageSig !== html) {
      $('.messages', main)?._summonChatScroll?.stop();
      main.innerHTML = html;
      main._usageSig = html;
      main.dataset.viewKey = key;
    }
    return;
  }
  const room = ui.creatingRoom ? null : roomById(ui.roomId);
  if (!room) {
    mountOrPatchDraftChat(main);
    return;
  }

  const viewKey = 'chat:' + room.id;
  const bot = currentBot(), isGroup = !directRoom(room), isHub = isSummonHubRoom(room);
  const members = (room?.members || []).filter(id => id !== 'user').map(botById).filter(Boolean);
  const title = room?.name || '消息';
  const archived = isArchivedRoom(room);
  const liveWorkItems = archived ? [] : collectRoomActivityItems(room, members);
  const liveWork = archived ? null : summarizeRoomWork(room, liveWorkItems);
  const workingBotIds = new Set(liveWorkItems.map(item => item.botId));
  const timeline = mergedRoomMessages(ui.roomId, ui.messages);
  const timelineCtx = buildTimelineCtx(timeline);
  const isCompanion = isHub || roomPresentation(room) === 'companion';
  const accent = currentAccent();
  const isReady = ui.messagesRoomId === room.id;

  let layout = main.firstElementChild;
  const samePersistentRoom = Boolean(
    layout?.dataset?.persistentChat === '1' &&
    layout.dataset.roomId === room.id &&
    layout.dataset.archived === String(archived) &&
    main.dataset.viewKey === viewKey
  );
  const wasReady = samePersistentRoom && layout.dataset.ready === 'true';

  if (!samePersistentRoom) {
    $('.messages', main)?._summonChatScroll?.stop();
    const composerHtml = archived
      ? `<div class="composer-wrap"><div class="archived-room-bar" role="status">
          <div class="archived-room-bar-copy">${icon('archive', 18)}<span>该群聊已归档到群助手，Bot 自动唤醒已暂停，历史记录与资料均已保留。</span></div>
          <button type="button" class="primary-button small-button" data-action="restore-room" data-id="${esc(room.id)}">移出归档继续聊天</button>
        </div></div>`
      : `<div class="composer-wrap">
          <div class="composer-banners"></div>
          <div class="composer-shell-wrap">
            <div class="composer-mention-popover-host"></div>
            <div class="composer-glow-fx" aria-hidden="true"><div class="composer-glow-halo"></div><div class="composer-glow-ring"></div></div>
            <div class="composer-shell" data-composer-shell aria-live="polite">
              <div class="composer-top-slot"></div>
              <form id="message-form" class="composer" data-room-id="${esc(room.id)}">
                <div class="composer-plus-anchor menu-anchor">
                  <button class="composer-plus" type="button" data-action="toggle-attach-menu" aria-label="添加图片或文件" aria-expanded="false">${icon('plus', 22)}</button>
                  <div class="composer-attach-menu-host"></div>
                </div>
                <div id="message-input" class="composer-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="消息内容" spellcheck="true" data-placeholder=""></div>
                <div class="composer-tools"></div>
                <button type="submit" class="composer-send" aria-label="发送消息">${icon('send', 22)}</button>
              </form>
            </div>
          </div>
        </div>`;

    main.innerHTML = `<div data-persistent-chat="1" data-room-id="${esc(room.id)}" data-archived="${archived}" data-ready="${isReady}" class="chat-layout ${ui.detailOpen ? 'detail-open' : ''} ${isCompanion ? 'is-companion' : ''} ${isHub ? 'is-summon-hub' : ''}" style="--accent:${esc(accent)}">
      <section class="conversation">
        <div class="floating-header"></div>
        <div class="messages ${isGroup ? 'group-messages' : ''} ${isHub ? 'is-hub-messages' : ''}" role="log" aria-label="聊天记录"></div>
        <div class="prompts-host" style="display:contents"></div>
        ${composerHtml}
      </section>
    </div>`;
    main.dataset.viewKey = viewKey;
    main._usageSig = null;
    layout = main.firstElementChild;
    layout._refs = {
      header: $('.floating-header', layout),
      messages: $('.messages', layout),
      promptsHost: $('.prompts-host', layout),
      banners: $('.composer-banners', layout),
      shellWrap: $('.composer-shell-wrap', layout),
      shell: $('.composer-shell', layout),
      composerTop: $('.composer-top-slot', layout),
      plusBtn: $('.composer-plus', layout),
      attachMenuHost: $('.composer-attach-menu-host', layout),
      input: $('#message-input', layout),
      tools: $('.composer-tools', layout),
      sendBtn: $('.composer-send', layout),
    };
    if (layout._refs.input) {
      closeComposerMentionPopover();
      setComposerEditorValue(layout._refs.input, ui.drafts[composerKey(room.id)] || '', room);
      resizeComposer(layout._refs.input);
    }
    installChatScrollTracking(layout._refs.messages, true);
  } else {
    layout.dataset.ready = String(isReady);
    layout.classList.toggle('detail-open', Boolean(ui.detailOpen));
    layout.classList.toggle('is-companion', isCompanion);
    layout.classList.toggle('is-summon-hub', isHub);
    if (layout.style.getPropertyValue('--accent') !== accent) layout.style.setProperty('--accent', accent);
  }

  const refs = layout._refs;

  // 1. Floating Header (only re-render when structural header state changes; never on 1s timer tick)
  const activeHubFilter = isHub ? (ui.hubFilter || 'all') : 'all';
  const headerAvatarState = bot
    ? `${bot.id}:${botAvatarSig(bot)}:${workingBotIds.has(bot.id) ? 1 : 0}`
    : `${(room.members || []).slice(0, 4).map(id => `${id}:${botById(id) ? botAvatarSig(id) : ''}:${workingBotIds.has(id) ? 1 : 0}`).join('|')}`;
  const headerSig = `${room.id}|${title}|${archived}|${members.length}|${liveWork ? `${liveWork.headerText}|${liveWork.startedAt}|${liveWork.hasWaitingInput}|${liveWork.isQuiet}` : ''}|${isHub ? `${activeHubFilter}|${ui.menu === 'hub-filter'}` : ''}|${!!ui.detailOpen}|${bot ? botActivity(bot).text : ''}|${headerAvatarState}`;
  if (refs._headerSig !== headerSig) {
    const hadFilterMenu = Boolean($('.hub-filter-menu', refs.header));
    refs._headerSig = headerSig;
    const subtitleHtml = archived
      ? `<small>${esc(`已归档 · ${members.length} 位伙伴`)}</small>`
      : liveWork
        ? `<small class="chat-title-live ${liveWork.hasWaitingInput ? 'is-waiting' : liveWork.isQuiet ? 'is-quiet' : ''}">
            <i class="chat-title-live-dot" aria-hidden="true"></i>
            <span>${esc(liveWork.headerText)}</span>
            <span class="chat-title-live-timer" data-live-timer data-started-at="${liveWork.startedAt}">${esc(formatElapsedClock(liveWork.elapsedMs))}</span>
          </small>`
        : (isHub ? '<small>日常 · 随时开口</small>' : isGroup ? `<small>${esc(`${members.length} 位伙伴`)}</small>` : bot ? `<small>${esc(botActivity(bot).text)}</small>` : '');
    const hubFilterMenu = isHub && ui.menu === 'hub-filter'
      ? `<div class="context-menu hub-filter-menu" role="menu" aria-label="按类型筛选">
          ${Object.entries(HUB_FILTER_LABELS).map(([k, label]) => `<button type="button" data-action="hub-filter-set" data-filter="${k}" class="${activeHubFilter === k ? 'is-active' : ''}"><span>${label}</span>${activeHubFilter === k ? icon('check', 15) : ''}</button>`).join('')}
        </div>`
      : '';
    const hubHeaderActions = isHub
      ? `<div class="menu-anchor">
          <button type="button" class="hub-filter-pill ${activeHubFilter !== 'all' ? 'is-filtered' : ''}" data-action="hub-filter-toggle" aria-expanded="${ui.menu === 'hub-filter'}" title="按动态类型筛选">
            <span>${esc(HUB_FILTER_LABELS[activeHubFilter] || '全部')}</span>${icon('chevronDown', 13)}
          </button>${hubFilterMenu}
        </div>`
      : '';
    refs.header.innerHTML = `<div class="header-left"><button class="mobile-back icon-button" data-action="room-back" aria-label="返回会话">${icon('chevronBack',23)}</button>
        <button type="button" class="sidebar-toggle-btn" data-action="toggle-sidebar" title="收起 / 展开侧栏" aria-label="收起 / 展开侧栏">${icon('panel',18)}</button></div>
      <button type="button" class="chat-title-pill ${liveWork ? 'is-working' : ''}" data-action="toggle-details" aria-expanded="${!!ui.detailOpen}" title="${isHub ? '查看待触发提醒、常驻伙伴与偏好' : '展开右侧会话详情侧栏'}">${bot ? avatar(bot.id,30,`slot:title:${room.id}`,workingBotIds.has(bot.id) ? 'work' : 'idle') : groupAvatar(room,30,`slot:title-group:${room.id}`)}
        <span class="chat-title-copy"><strong>${esc(title)}</strong>${subtitleHtml}</span></button>
      <div class="chat-header-actions">${archived
          ? `<button type="button" class="secondary-button small-button" data-action="restore-room" data-id="${esc(room.id)}">移出归档</button>`
          : hubHeaderActions}</div>`;
    window.SummonAvatars?.hydrate?.(refs.header);
    if (!hadFilterMenu && isHub && ui.menu === 'hub-filter') {
      const m = $('.hub-filter-menu', refs.header);
      if (m) window.SummonMotion?.animateMenuIn?.(m);
    }
  }

  // 2. Keyed Messages Stream (zero rebuild of unchanged messages, zero image re-decode, zero avatar rebuild)
  refs.messages.classList.toggle('group-messages', isGroup);
  refs.messages.classList.toggle('is-hub-messages', isHub);

  const handoffsByTask = new Map();
  for (const task of currentRoomTasks(room)) {
    if (task?.id && Array.isArray(task.handoffs) && task.handoffs.length) {
      handoffsByTask.set(task.id, [...task.handoffs]);
    }
  }
  for (const item of timeline) {
    if (isInternalOnlyMessage(item) && item.taskId) {
      const existing = handoffsByTask.get(item.taskId) || [];
      if (!existing.some(h => h.id === item.id)) {
        existing.push(item);
        handoffsByTask.set(item.taskId, existing);
      }
    }
  }
  const baseVisible = timeline
    .filter(message => !message.promptResponse && !isInternalOnlyMessage(message))
    .filter(message => !(isHub && isLegacySupersededHubCard(message)));
  const mergedHubStream = isHub
    ? [...baseVisible, ...collectHubLiveItems()].sort((a, b) => (parseTimestampMs(a.createdAt) || 0) - (parseTimestampMs(b.createdAt) || 0))
    : baseVisible;
  const visibleTimeline = mergedHubStream.filter(message => {
    if (activeHubFilter === 'all') return true;
    if (activeHubFilter === 'question') return message._hubVirtual === 'question';
    if (activeHubFilter === 'idea') return message._hubVirtual === 'idea';
    return message.card?.kind === activeHubFilter;
  });
  const lastBotMsgIdByTask = new Map();
  for (const item of visibleTimeline) {
    if (item.taskId && item.senderId !== 'user' && !item._hubVirtual) lastBotMsgIdByTask.set(item.taskId, item.id);
  }

  const streamItems = [];
  if (ui.protocolReady && state.modelSettings && !state.modelSettings.activeId) {
    const html = `<div class="message-delivery" role="status" style="margin:8px 16px"><span>尚未配置默认聊天模型，配置后 Bot 即可开始响应。</span>
        <button type="button" class="text-button" data-action="open-settings" data-tab="models">配置模型</button></div>`;
    streamItems.push({ key: 'preamble:model', sig: html, renderHtml: () => html });
  }
  if (!isHub && room?.pins?.length) {
    const html = `<div class="room-pins"><strong>置顶</strong>${room.pins.map(ref => renderReference(ref)).join('')}</div>`;
    streamItems.push({ key: 'preamble:pins', sig: html, renderHtml: () => html });
  }
  if (ui.historyCursor) {
    const html = '<button class="text-button room-history" data-action="older-messages">更早的消息</button>';
    streamItems.push({ key: 'preamble:history', sig: html, renderHtml: () => html });
  }

  if (visibleTimeline.length) {
    let previousDay = '';
    for (let index = 0; index < visibleTimeline.length; index++) {
      const message = visibleTimeline[index];
      const previous = visibleTimeline[index - 1];
      const elapsed = Date.parse(message.createdAt) - Date.parse(previous?.createdAt);
      const day = formatDay(message.createdAt);
      if (day !== previousDay) {
        const dayHtml = `<div class="date-divider">${esc(day)}</div>`;
        streamItems.push({ key: `day:${day}`, sig: dayHtml, renderHtml: () => dayHtml });
      }
      const grouped = !message.card && !previous?.card && !message._hubVirtual && !previous?._hubVirtual && day === previousDay && previous?.senderId === message.senderId && !previous?.prompt && elapsed >= 0 && elapsed <= 120000;
      previousDay = day;
      const attachedHandoffs = (!message._hubVirtual && message.taskId && lastBotMsgIdByTask.get(message.taskId) === message.id)
        ? (handoffsByTask.get(message.taskId) || [])
        : [];
      const itemKey = message._hubVirtual ? `hub:${message._hubKey || message.id}` : `msg:${message.id}`;
      if (message._hubVirtual || message.card) {
        const html = renderChatMessage(message, timeline, grouped, isGroup, previous, workingBotIds, room.id, attachedHandoffs, timelineCtx);
        streamItems.push({ key: itemKey, sig: html, animatable: true, renderHtml: () => html });
      } else {
        const sender = message.senderId, own = sender === 'user';
        const senderLabel = own ? (serverUserProfile()?.displayName || nameOf(sender)) : (message.senderName || nameOf(sender));
        const rawParent = message.replyTo ? timelineCtx.byId.get(message.replyTo) : null;
        const showReplyQuote = Boolean(message.replyTo && message.replyTo !== previous?.id && !rawParent?.promptResponse);
        const parent = showReplyQuote ? rawParent : null;
        const acks = resolveMessageAcks(message, timeline, timelineCtx);
        const promptAnswer = message.prompt ? findPromptAnswer(message, timeline, timelineCtx) : null;
        const sig = buildMessageStructuralSig(message, { grouped, isGroup, showReplyQuote, parent, acks, attachedHandoffs, promptAnswer, senderLabel });
        const isSenderWorking = Boolean(workingBotIds.has(sender));
        const msgAvatarKey = `msg:${room.id}:${message.id}`;
        const liveMsgKey = isSenderWorking || window.SummonAvatars?.has?.(msgAvatarKey) ? msgAvatarKey : '';
        const avatarSig = `${isSenderWorking ? 1 : 0}|${liveMsgKey}`;
        streamItems.push({
          key: itemKey,
          sig,
          avatarSig,
          animatable: true,
          renderHtml: () => renderChatMessage(message, timeline, grouped, isGroup, previous, workingBotIds, room.id, attachedHandoffs, timelineCtx),
          onAvatarSync: !own && !grouped && botById(sender) ? el => {
            const faceEl = el.querySelector('.message-avatar-button [data-paper-avatar]');
            if (faceEl) {
              window.SummonAvatars?.update?.(faceEl, botAvatar(sender), {
                key: liveMsgKey,
                static: !liveMsgKey,
                identity: `bot:${sender}`,
                state: isSenderWorking ? 'work' : 'idle',
              });
            }
          } : null,
        });
      }
    }
  } else {
    const emptyHtml = !isReady
      ? `<div class="conversation-empty">${groupAvatar(room,86)}<p>正在读取消息…</p></div>`
      : activeHubFilter !== 'all'
        ? `<div class="conversation-empty"><p>当前没有「${esc(HUB_FILTER_LABELS[activeHubFilter])}」记录</p><button type="button" class="secondary-button small-button" data-action="hub-filter-set" data-filter="all">查看全部</button></div>`
        : isHub
          ? `<div class="conversation-empty">${groupAvatar(room,86)}<p>随手问点什么、搜动态，或说“几天后提醒我…”</p></div>`
          : `<div class="conversation-empty">${groupAvatar(room,86)}<p>还没有消息</p></div>`;
    streamItems.push({ key: 'empty', sig: emptyHtml, renderHtml: () => emptyHtml });
  }

  // Only capture scroll anchor if older history is being prepended above the current viewport!
  const prevFirstMsg = refs._firstMsgId || '';
  const nextFirstMsg = visibleTimeline[0]?.id || '';
  const prependingOlder = samePersistentRoom && wasReady && prevFirstMsg && nextFirstMsg && prevFirstMsg !== nextFirstMsg && !refs.messages._summonChatScroll?.followBottom;
  const savedPrependScroll = prependingOlder ? captureChatScroll(refs.messages) : null;
  refs._firstMsgId = nextFirstMsg;

  reconcileKeyedChildren(refs.messages, streamItems, { animateNew: samePersistentRoom && wasReady && isReady, preserveDetails: true });

  if (savedPrependScroll) {
    restoreChatScroll(refs.messages, savedPrependScroll);
  } else if (!samePersistentRoom || (!wasReady && isReady)) {
    refs.messages.scrollTop = refs.messages.scrollHeight;
    installChatScrollTracking(refs.messages, true);
  } else if (refs.messages._summonChatScroll?.followBottom) {
    refs.messages._summonChatScroll.schedule();
  }

  // 3. Pending execution prompt cards between messages and composer
  const promptsHtml = archived ? '' : renderRoomPendingPrompts();
  const activeInExecPrompt = document.activeElement?.matches?.('.exec-prompt-input') && refs.promptsHost.contains(document.activeElement);
  const promptsSig = activeInExecPrompt
    ? refs._promptsSig
    : promptsHtml;
  if (refs._promptsSig !== promptsSig) {
    refs._promptsSig = promptsSig;
    refs.promptsHost.innerHTML = promptsHtml;
  }

  // 4. Persistent Composer (NEVER destroys <form id="message-form"> or <textarea id="message-input">)
  if (!archived) {
    patchChatComposer(refs, room, members, liveWorkItems, liveWork);
  }

  // 5. Detail Panel (direct child of .chat-layout, animated directly without ghostOf cloning)
  const existingPanel = layout.querySelector(':scope > .detail-panel:not([aria-hidden="true"])');
  if (ui.detailOpen && room) {
    const detailHtml = renderDetailPanel(room, ui.profileBotId ? profileBot() : null);
    if (!existingPanel) {
      const panelEl = parseSingleElement(detailHtml);
      if (panelEl) {
        panelEl._detailSig = detailHtml;
        layout.append(panelEl);
        window.SummonAvatars?.hydrate?.(panelEl);
        window.SummonMotion?.animatePanelIn?.(panelEl);
      }
    } else if (existingPanel._detailSig !== detailHtml) {
      const prevSection = existingPanel.dataset.section;
      const prevScroll = existingPanel.scrollTop;
      const selBefore = ui.avatarEditing ? window.SummonMotion?.capture?.(existingPanel) : null;
      const nextEl = parseSingleElement(detailHtml);
      if (nextEl) {
        existingPanel.className = nextEl.className;
        existingPanel.dataset.section = nextEl.dataset.section || '';
        existingPanel.innerHTML = nextEl.innerHTML;
        existingPanel._detailSig = detailHtml;
        if (prevSection === existingPanel.dataset.section) existingPanel.scrollTop = prevScroll;
        else existingPanel.scrollTop = 0;
        if (selBefore) window.SummonMotion?.hydrate?.(existingPanel, selBefore);
        else window.SummonAvatars?.hydrate?.(existingPanel);
      }
    }
  } else if (existingPanel) {
    window.SummonMotion?.animatePanelOut?.(existingPanel);
  }
}

function selectedMentions(room) {
  const value = ui.draftTargets[composerKey(room.id)];
  return (Array.isArray(value) ? value : value ? [value] : []).filter(id => room.members.includes(id));
}

const LIVE_EXEC_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);

function formatLiveStatusText(raw) {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[。！？!?,，；;…\.]+$/u, '');
  if (!cleaned) return '正在处理中';
  if (/^(正在|等待|准备|已)/.test(cleaned)) return cleaned;
  const sep = /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '';
  return `正在${sep}${cleaned}`;
}

const WORK_QUIET_THRESHOLD_MS = 75000;
const WORK_PHASE_RANK = { waiting_input: 5, session: 4, tool: 3, thinking: 2, planned: 1, fast_read: 0 };

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatElapsedClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatQuietDuration(ms) {
  const totalSec = Math.max(1, Math.floor((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

function collectRoomActivityItems(room, members) {
  const seen = new Set(), items = [];
  for (const act of ui.roomActivities || []) {
    const botId = act.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    items.push({
      botId,
      name: nameOf(botId),
      text: act.text || '正在处理中',
      workSummary: act.work_summary || null,
      phase: act.phase || 'thinking',
      ref: act.execution_ref || null,
      startedAt: parseTimestampMs(act.started_at),
      updatedAt: parseTimestampMs(act.updated_at || act.started_at),
    });
  }
  for (const exec of ui.roomExecutions || []) {
    if (!LIVE_EXEC_STATUSES.has(exec.status)) continue;
    const botId = exec.execution_actor?.id || exec.bot_id;
    if (!botId || !botById(botId) || seen.has(botId)) continue;
    seen.add(botId);
    const needsInput = ['needs_input', 'awaiting_input'].includes(exec.status);
    const text = needsInput
      ? (exec.pending_requests?.[0]?.question ? `等待输入：${exec.pending_requests[0].question}` : '等待你的输入')
      : formatLiveStatusText(exec.live_progress || exec.work_summary || '正在执行任务');
    items.push({
      botId,
      name: nameOf(botId),
      text,
      workSummary: exec.work_summary || null,
      phase: needsInput ? 'waiting_input' : 'session',
      ref: exec.execution_ref,
      startedAt: parseTimestampMs(exec.created_at),
      updatedAt: parseTimestampMs(exec.updated_at || exec.created_at),
    });
  }
  if (!items.length && room?.id) {
    const opt = ui.optimisticRoomWork?.[room.id];
    if (opt && Date.now() - opt.startedAt <= 12000 && botById(opt.botId)) {
      items.push({
        botId: opt.botId,
        name: nameOf(opt.botId),
        text: room.auto_title_pending ? '正在理解需求并命名群聊' : '正在工作',
        workSummary: null,
        phase: 'thinking',
        ref: null,
        startedAt: opt.startedAt,
        updatedAt: opt.startedAt,
      });
    }
  }
  return items;
}

function summarizeRoomWork(room, items) {
  if (!room?.id) return null;
  if (!items.length) {
    delete ui.roomWorkEpoch[room.id];
    return null;
  }
  const nowMs = Date.now();
  const prev = ui.roomWorkEpoch[room.id];
  const liveExecutions = (ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status));
  const candidateStarts = [
    prev?.startedAt || 0,
    ...items.map(it => it.startedAt),
    ...liveExecutions.map(e => parseTimestampMs(e.created_at)),
  ].filter(ts => ts > 0 && ts <= nowMs + 60000);
  const startedAt = candidateStarts.length ? Math.min(...candidateStarts) : nowMs;

  const signatureText = items.map(it => `${it.botId}:${it.phase}:${it.text}:${it.workSummary || ''}`).join('|');
  const candidateUpdates = [
    prev?.lastUpdateAt || 0,
    ...items.map(it => it.updatedAt),
    ...liveExecutions.map(e => parseTimestampMs(e.updated_at || e.created_at)),
  ].filter(ts => ts > 0 && ts <= nowMs + 60000);
  let lastUpdateAt = candidateUpdates.length ? Math.max(...candidateUpdates) : startedAt;
  if (!prev || prev.signatureText !== signatureText) {
    lastUpdateAt = Math.max(lastUpdateAt, nowMs);
  }

  const burstExecs = (ui.roomExecutions || []).filter(e => {
    if (LIVE_EXEC_STATUSES.has(e.status)) return true;
    const created = parseTimestampMs(e.created_at);
    const updated = parseTimestampMs(e.updated_at || e.created_at);
    return (created >= startedAt - 10000) || (updated >= startedAt);
  });
  const liveCount = burstExecs.filter(e => LIVE_EXEC_STATUSES.has(e.status)).length;
  const doneCount = burstExecs.filter(e => ['completed', 'failed', 'cancelled', 'stopped'].includes(e.status)).length;
  const totalCount = liveCount + doneCount;
  const prevTotal = prev?.totalCount || 0;
  const prevDone = prev?.doneCount || 0;
  if (totalCount !== prevTotal || doneCount !== prevDone) {
    lastUpdateAt = Math.max(lastUpdateAt, nowMs);
  }

  const hasWaitingInput = items.some(it => it.phase === 'waiting_input');
  const elapsedMs = Math.max(0, nowMs - startedAt);
  const quietMs = Math.max(0, nowMs - lastUpdateAt);
  const isQuiet = !hasWaitingInput && quietMs >= WORK_QUIET_THRESHOLD_MS;

  ui.roomWorkEpoch[room.id] = {
    startedAt,
    lastUpdateAt,
    signatureText,
    totalCount,
    doneCount,
    wasQuiet: isQuiet,
  };

  const ranked = [...items].sort((a, b) => (WORK_PHASE_RANK[b.phase] ?? 1) - (WORK_PHASE_RANK[a.phase] ?? 1));
  const primary = ranked[0];
  const substantive = ranked.filter(it => it.phase !== 'fast_read');
  const displayItems = substantive.length ? substantive : ranked;
  const actorLabel = displayItems.length > 1 ? `${primary.name} 等 ${displayItems.length} 位` : primary.name;
  const headerText = hasWaitingInput
    ? '等待你的输入'
    : isQuiet
      ? `${primary.name} 等待响应`
      : displayItems.length > 1
        ? `${displayItems.length} 位伙伴工作中`
        : `${primary.name} 工作中`;
  const batchText = totalCount >= 2
    ? (doneCount > 0 ? `${doneCount} / ${totalCount}` : `${liveCount} 项并行`)
    : '';
  const progressPct = totalCount >= 3 && doneCount > 0
    ? Math.max(6, Math.min(96, Math.round((doneCount / totalCount) * 100)))
    : null;

  return {
    primary,
    items: displayItems,
    startedAt,
    lastUpdateAt,
    elapsedMs,
    quietMs,
    hasWaitingInput,
    isQuiet,
    actorLabel,
    headerText,
    batchText,
    progressPct,
    liveCount,
    doneCount,
    totalCount,
  };
}

function currentRoomWorkState(room) {
  if (!room?.id) return null;
  if (ui.roomId === room.id && ui.roomWorkState && ui.roomWorkState._roomId === room.id) return ui.roomWorkState;
  return room.work_state || null;
}

function currentRoomTasks(room) {
  if (!room?.id) return [];
  const ws = currentRoomWorkState(room);
  if (ws && Array.isArray(ws.tasks)) {
    return ws.tasks.filter(task => task && task.status !== 'cancelled');
  }
  const raw = (ui.roomId === room.id && Array.isArray(ui.roomTasks))
    ? ui.roomTasks
    : (Array.isArray(room.tasks) ? room.tasks : []);
  return raw.filter(task => task && task.status !== 'cancelled');
}

function selectedRoomTask(room) {
  const tasks = currentRoomTasks(room);
  if (!tasks.length) return null;
  const preferredId = ui.selectedTaskIdByRoom[composerKey(room.id)];
  if (preferredId) {
    const found = tasks.find(t => t.id === preferredId);
    if (found) return found;
  }
  return tasks[0];
}

function taskHasAlert(task) {
  return Boolean(task?.alert && !task.alert.resolved);
}

function goalStepSnapshot(task) {
  if (!task) return null;
  const steps = Array.isArray(task.steps) ? task.steps : [];
  const total = steps.length;
  const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length;
  const active = steps.find(s => s.status === 'in_progress')
    || steps.find(s => s.status === 'waiting' || s.status === 'awaiting_user')
    || steps.find(s => s.status === 'blocked')
    || steps.find(s => s.status === 'pending')
    || steps.at(-1)
    || null;
  const activeIdx = active ? steps.findIndex(s => s.id === active.id) + 1 : total;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return { steps, total, done, active, activeIdx, pct };
}

function goalIntentBadge(task) {
  if (task?.intent === 'execute') {
    return { text: '施工执行', cls: 'is-execute', title: '你已授权施工执行模式' };
  }
  return { text: '调研探讨', cls: 'is-inquiry', title: '只读调研与方案探讨模式（不动线上服务）' };
}

function renderGoalStepMarker(step, index) {
  if (step.status === 'done') return '<span class="goal-step-marker is-done" aria-label="已完成">✓</span>';
  if (step.status === 'in_progress') return '<span class="goal-step-marker is-progress" aria-label="进行中"><span class="goal-step-pulse"></span></span>';
  if (step.status === 'waiting' || step.status === 'awaiting_user') return '<span class="goal-step-marker is-waiting" aria-label="等待中">◷</span>';
  if (step.status === 'blocked') return '<span class="goal-step-marker is-blocked" aria-label="受阻">!</span>';
  if (step.status === 'skipped') return '<span class="goal-step-marker is-skipped" aria-label="已跳过">—</span>';
  return `<span class="goal-step-marker is-pending" aria-label="待执行">${index + 1}</span>`;
}

function findUnansweredRoomPrompt(room) {
  if (!room?.id || ui.roomId !== room.id) return null;
  const timeline = mergedRoomMessages(room.id, ui.messages);
  for (let i = timeline.length - 1; i >= 0; i--) {
    const msg = timeline[i];
    if (msg.senderId === 'user' || !msg.prompt?.questions?.length) continue;
    if (!findPromptAnswer(msg, timeline)) return msg;
  }
  return null;
}

function goalAwaitingContext(room, task, snap) {
  const promptMsg = task?.has_prompt ? findUnansweredRoomPrompt(room) : null;
  const promptText = promptMsg?.prompt?.title || promptMsg?.prompt?.questions?.[0]?.label || '';
  const waitReason = task?.waiting_reason || '';
  const stepNote = snap?.active?.note || '';
  const detail = promptText || waitReason || stepNote;
  return {
    hasExplicitQuestion: Boolean(detail),
    detail,
    badgeText: task?.status_label || (promptText ? '待你确认' : '等待中'),
    promptMsg,
  };
}

async function loadRoomExecutionPage(id, more = false) {
  if (!id) return;
  const page = more ? ui.roomHistoryPage : { id, items:[], cursor:null };
  if (!page || page.id !== id || page.loading || more && !page.cursor) return;
  ui.roomHistoryPage = page;
  const generation = ui.nodeGeneration;
  page.loading = true;
  render();
  try {
    const next = await api('/api/executions?order=recent&room=' + encodeURIComponent(id) +
      (more ? '&cursor=' + encodeURIComponent(page.cursor) : ''));
    if (ui.roomHistoryPage !== page || ui.roomId !== id || generation !== ui.nodeGeneration) return;
    page.items.push(...next.items);
    page.cursor = next.next_cursor; page.error = '';
  } catch (error) {
    if (ui.roomHistoryPage !== page || generation !== ui.nodeGeneration) return;
    if (more && error.status === 409) return loadRoomExecutionPage(id);
    page.error = error.message;
  } finally { page.loading = false; if (ui.roomHistoryPage === page) render(); }
}

function formatCompactNextDue(ms) {
  const diff = Math.max(0, Number(ms || 0) - Date.now());
  if (diff < 60_000) return '即将执行';
  const min = Math.round(diff / 60_000);
  if (min < 60) return `${min}m 后`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem ? `${h}h ${rem}m 后` : `${h}h 后`;
}

function renderRoomExecutionDrawer(room, liveItems) {
  if (ui.openRoomExecution !== room.id) return '';
  const ws = currentRoomWorkState(room);
  const tasks = currentRoomTasks(room);
  const openPrompts = Array.isArray(ws?.open_prompts) ? ws.open_prompts : [];
  const liveExecutions = (Array.isArray(ws?.live_executions) ? ws.live_executions : (ui.roomExecutions || []))
    .filter(e => LIVE_EXEC_STATUSES.has(e.status))
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  const wakeups = Array.isArray(ws?.active_wakeups) ? ws.active_wakeups : [];

  const lockedTask = tasks.find(t => t.gate?.locked) || null;
  const stalledTask = !lockedTask ? tasks.find(t => t.stalled) : null;
  const sessionExecs = liveExecutions.filter(e => e.execution_ref?.kind === 'session');
  const boundSessionIds = new Set();

  const formatGoalProgress = task => {
    if (task.gate?.total) {
      return `${Math.min(task.gate.total, task.gate.current ?? 0)}/${task.gate.total}`;
    }
    const steps = Array.isArray(task.steps) ? task.steps : [];
    if (steps.length > 1) {
      const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length;
      if (task.status === 'completed') return `${steps.length}/${steps.length} 阶段`;
      const activeIdx = task.progress?.current_step_index || Math.min(steps.length, done + 1);
      return `阶段 ${activeIdx}/${steps.length}`;
    }
    return '';
  };

  const renderLiveExecRow = (ex, compact = true) => {
    const botId = ex.execution_actor?.id || ex.bot_id;
    const actorName = botId ? nameOf(botId) : executionLabel(ex);
    const isWait = ['needs_input', 'awaiting_input'].includes(ex.status);
    const quietMs = Number(ex.silent_ms || 0);
    const isQuiet = !isWait && quietMs >= 120_000;
    const tone = (isWait || isQuiet) ? 'warn' : 'ok';
    const isLive = !isWait && !isQuiet;
    // Prioritize Bot's clean work_summary over raw truncated live_progress!
    const primaryText = isWait
      ? (ex.waiting_reason || ex.pending_requests?.[0]?.question || '等待处理')
      : (ex.work_summary || ex.live_progress || executionLabel(ex));
    const startedMs = parseTimestampMs(ex.created_at) || 0;
    const elapsed = isLive && startedMs ? formatElapsedClock(Date.now() - startedMs) : '';
    const openAttrs = ex.execution_ref
      ? `data-action="open-execution" data-kind="${esc(ex.execution_ref.kind)}" data-id="${esc(ex.execution_ref.id)}"`
      : '';
    if (compact) {
      return `
        <div class="work-live-item ${ex.execution_ref ? 'is-clickable' : ''}" ${openAttrs}>
          <div class="work-live-left">
            <span class="work-dot is-sm is-${esc(tone)} ${isLive ? 'is-live' : ''}"></span>
            <span class="work-live-actor">${esc(actorName)}</span>
            <span class="work-live-sep">·</span>
            <span class="work-live-text is-${esc(tone)} ${isLive ? 'shimmer-status' : ''}">${esc(primaryText)}</span>
          </div>
          <div class="work-live-right">
            ${elapsed ? `<span class="work-row-time" ${startedMs ? `data-live-timer data-started-at="${startedMs}"` : ''}>${esc(elapsed)}</span>` : ''}
            ${ex.execution_ref ? '<span class="work-row-log-hint">日志 ›</span>' : ''}
          </div>
        </div>
      `;
    }
    return `
      <div class="work-row ${ex.execution_ref ? 'is-clickable' : ''}" ${openAttrs}>
        <div class="work-row-top">
          <div class="work-row-left">
            <span class="work-dot is-${esc(tone)} ${isLive ? 'is-live' : ''}"></span>
            <span class="work-row-title">${esc(primaryText)}</span>
            <span class="work-row-owner">${esc(actorName)}</span>
          </div>
          <div class="work-row-right">
            ${elapsed ? `<span class="work-row-time" ${startedMs ? `data-live-timer data-started-at="${startedMs}"` : ''}>${esc(elapsed)}</span>` : ''}
            ${ex.execution_ref ? '<span class="work-row-log-hint">日志 ›</span>' : ''}
          </div>
        </div>
      </div>
    `;
  };

  // Match live sessions to each top-level goal
  const goalModels = tasks.map(task => {
    const taskSessionSet = new Set(task.session_ids || []);
    const matched = sessionExecs.filter(e =>
      e.task_id === task.id
      || taskSessionSet.has(e.execution_ref?.id)
      || (tasks.length === 1 && !e.task_id),
    );
    for (const ex of matched) {
      if (ex.execution_ref?.id) boundSessionIds.add(ex.execution_ref.id);
    }
    // Prefer heavy sessions (agy/codex/opencode/pi & long exec); hide 1s read-only exec noise
    const heavy = matched.filter(e => e.is_heavy !== false);
    const displayExecs = heavy.length ? heavy : matched.slice(0, 1);
    return { task, matched, displayExecs };
  });

  // Loose ad-hoc live sessions not bound to any formal goal
  const looseExecs = sessionExecs
    .filter(e => !boundSessionIds.has(e.execution_ref?.id))
    .filter((e, _i, arr) => e.is_heavy !== false || !arr.some(x => x.is_heavy !== false));

  // Fallback synthetic live items if a bot is thinking with no goal & no session yet
  const fallbackLive = (!goalModels.length && !looseExecs.length && Array.isArray(liveItems)) ? liveItems : [];

  if (!goalModels.length && !looseExecs.length && !fallbackLive.length && !openPrompts.length && !wakeups.length) {
    return '';
  }

  const multiGoal = goalModels.length > 1;
  const hasMultipleThings = multiGoal || (goalModels.length + looseExecs.length) > 1 || wakeups.length > 0;
  const singleGoal = goalModels.length === 1 ? goalModels[0].task : null;
  const singleGoalIdle = Boolean(singleGoal && singleGoal.status === 'waiting' && !singleGoal.gate?.locked && !goalModels[0].matched.length);

  const menuHtml = `
    <div class="work-menu-wrap">
      <button type="button" class="work-menu-trigger" data-action="toggle-work-menu" aria-label="更多操作" aria-expanded="${Boolean(ui.workMenuOpen)}">⋯</button>
      ${ui.workMenuOpen ? `<div class="work-menu-pop" role="menu">
        ${singleGoal && (singleGoalIdle || hasMultipleThings) ? `<button type="button" class="work-menu-item is-danger" data-action="cancel-room-task" data-task-id="${esc(singleGoal.id)}">${singleGoalIdle ? (hasMultipleThings ? '关闭此项' : '关闭任务') : '取消当前项'}</button>` : ''}
        <button type="button" class="work-menu-item is-danger" data-action="stop-room">${lockedTask ? '结束任务' : singleGoalIdle ? (hasMultipleThings ? '停止全部' : '停止本群') : hasMultipleThings ? '停止全部' : '停止任务'}</button>
      </div>` : ''}
    </div>
  `;

  // 1. Optional independent open prompt banner (decoupled from goal lifecycle!)
  const promptBannerHtml = openPrompts.length ? `
    <button type="button" class="work-prompt-banner" data-action="jump-open-prompt" data-msg-id="${esc(openPrompts[0].message_id)}">
      <span class="work-dot is-warn"></span>
      <span class="work-prompt-text">待你确认 · ${esc(openPrompts[0].title || openPrompts[0].preview || '点击查看')}</span>
      <span class="work-prompt-go">查看 ›</span>
    </button>
  ` : '';

  // 2. Vertical Roadmap Goals
  const goalsHtml = goalModels.map(({ task, displayExecs }, gIdx) => {
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const livenessState = task.liveness?.state || (displayExecs.length ? 'working' : (task.status === 'waiting' ? 'waiting' : 'idle'));
    const isGoalLive = livenessState === 'working' && !task.gate?.locked && task.status !== 'completed';
    const goalTone = task.status === 'completed' ? 'ok' : (isGoalLive ? 'ok' : 'warn');
    const progText = formatGoalProgress(task);
    const isIdleWaiting = task.status === 'waiting' && !task.gate?.locked && !displayExecs.length;

    let bodyHtml = '';
    if (task.status === 'completed') {
      bodyHtml = `<div class="work-stage-note is-ok">✓ 已完成交付</div>`;
    } else if (steps.length > 1) {
      const doneStages = steps.filter(s => s.status === 'done' || s.status === 'skipped');
      const activeStage = steps.find(s => s.status === 'in_progress')
        || steps.find(s => s.status === 'waiting' || s.status === 'blocked')
        || steps.find(s => s.status === 'pending')
        || null;
      const pendingStages = steps.filter(s => s !== activeStage && !['done', 'skipped'].includes(s.status));
      const doneExpanded = Boolean(ui.expandedDoneStagesByTask[task.id]);

      const doneHtml = doneStages.length ? (
        doneStages.length === 1 && !doneExpanded
          ? `<div class="work-stage-done-one"><span class="work-stage-check">✓</span><span class="work-stage-done-title">${esc(doneStages[0].title)}</span></div>`
          : `<div class="work-stage-done-group">
               <button type="button" class="work-stage-done-toggle" data-action="toggle-done-stages" data-task-id="${esc(task.id)}" aria-expanded="${doneExpanded}">
                 <span class="work-stage-check">✓</span>
                 <span>已完成 ${doneStages.length} 个阶段</span>
                 <span class="work-stage-caret">${doneExpanded ? '▾' : '▸'}</span>
               </button>
               ${doneExpanded ? `<div class="work-stage-done-list">
                 ${doneStages.map(s => `<div class="work-stage-done-item">✓ ${esc(s.title)}</div>`).join('')}
               </div>` : ''}
             </div>`
      ) : '';

      let activeInnerHtml = '';
      if (displayExecs.length) {
        activeInnerHtml = `<div class="work-stage-live-list">${displayExecs.map(ex => renderLiveExecRow(ex, true)).join('')}</div>`;
      } else if (task.gate?.locked) {
        activeInnerHtml = `<div class="work-stage-note is-warn">● ${esc(task.gate.reason || '已完成当前阶段，等你确认')}</div>`;
      } else if (task.stalled || livenessState === 'stalled' || livenessState === 'quiet') {
        const min = Math.max(1, Math.floor((task.liveness?.silent_ms || 120_000) / 60_000));
        activeInnerHtml = `<div class="work-stage-note is-warn">无运行进程 · ${min} 分钟没动静</div>`;
      } else if (task.status === 'waiting') {
        activeInnerHtml = `<div class="work-stage-note is-warn">${esc(task.waiting_reason || '等待中')}</div>`;
      } else if (task.live_summary) {
        activeInnerHtml = `<div class="work-stage-note ${isGoalLive ? 'shimmer-status' : ''}">${esc(task.live_summary)}</div>`;
      }

      const activeHtml = activeStage ? `
        <div class="work-stage-active">
          <div class="work-stage-active-head">
            <div class="work-stage-active-left">
              <span class="work-dot is-sm is-${esc(goalTone)} ${isGoalLive ? 'is-live' : ''}"></span>
              <span class="work-stage-active-title">${esc(activeStage.title)}</span>
            </div>
            ${activeStage.gate_hint ? `<span class="work-stage-hint">${esc(activeStage.gate_hint)}</span>` : ''}
          </div>
          ${activeInnerHtml}
        </div>
      ` : (activeInnerHtml || '');

      const pendingHtml = pendingStages.length ? `
        <div class="work-stage-pending-list">
          ${pendingStages.map(s => `
            <div class="work-stage-pending">
              <div class="work-stage-pending-left">
                <span class="work-stage-circle">○</span>
                <span class="work-stage-pending-title">${esc(s.title)}</span>
              </div>
              ${s.gate_hint ? `<span class="work-stage-hint is-faint">${esc(s.gate_hint)}</span>` : ''}
            </div>
          `).join('')}
        </div>
      ` : '';

      bodyHtml = `${doneHtml}${activeHtml}${pendingHtml}`;
    } else {
      // Single-stage / compact goal
      if (displayExecs.length) {
        bodyHtml = `<div class="work-stage-live-list is-flat">${displayExecs.map(ex => renderLiveExecRow(ex, true)).join('')}</div>`;
      } else if (task.gate?.locked) {
        bodyHtml = `<div class="work-stage-note is-warn">● ${esc(task.gate.reason || '等你确认')}</div>`;
      } else if (task.stalled || livenessState === 'stalled' || livenessState === 'quiet') {
        const min = Math.max(1, Math.floor((task.liveness?.silent_ms || 120_000) / 60_000));
        bodyHtml = `<div class="work-stage-note is-warn">无运行进程 · ${min} 分钟没动静</div>`;
      } else if (task.status === 'waiting') {
        bodyHtml = `<div class="work-stage-note is-warn">${esc(task.waiting_reason || '等待中')}</div>`;
      } else if (task.live_summary) {
        bodyHtml = `<div class="work-stage-note ${isGoalLive ? 'shimmer-status' : ''}">${esc(task.live_summary)}</div>`;
      }
    }

    return `
      <div class="work-goal-block ${gIdx > 0 ? 'has-sep' : ''}">
        <div class="work-goal-head">
          <div class="work-goal-left">
            <span class="work-dot is-${esc(goalTone)} ${isGoalLive ? 'is-live' : ''}"></span>
            <span class="work-goal-title">${esc(task.title)}</span>
            ${progText ? `<span class="work-goal-prog">${esc(progText)}</span>` : ''}
          </div>
          <div class="work-goal-right">
            ${multiGoal ? `<button type="button" class="work-row-cancel" data-action="cancel-room-task" data-task-id="${esc(task.id)}">${isIdleWaiting ? '关闭' : '取消'}</button>` : ''}
            ${gIdx === 0 ? menuHtml : ''}
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;
  }).join('');

  // 3. Loose ad-hoc executions or thinking fallback
  const looseHtml = looseExecs.length ? `
    <div class="work-loose-list ${goalModels.length ? 'has-sep' : ''}">
      ${looseExecs.map((ex, idx) => `
        <div class="work-loose-wrap">
          ${renderLiveExecRow(ex, false)}
          ${!goalModels.length && idx === 0 ? `<div class="work-loose-menu">${menuHtml}</div>` : ''}
        </div>
      `).join('')}
    </div>
  ` : (fallbackLive.length ? `
    <div class="work-loose-list">
      ${fallbackLive.map((it, idx) => `
        <div class="work-row">
          <div class="work-row-top">
            <div class="work-row-left">
              <span class="work-dot is-ok is-live"></span>
              <span class="work-row-title">${esc(it.text || '处理中')}</span>
              <span class="work-row-owner">${esc(it.name || '')}</span>
            </div>
            <div class="work-row-right">${idx === 0 ? menuHtml : ''}</div>
          </div>
        </div>
      `).join('')}
    </div>
  ` : '');

  const wakeupsHtml = wakeups.length ? `
    <div class="work-wakeups-list">
      ${wakeups.map(w => `
        <div class="work-wakeup-row">
          <span class="work-wakeup-text">⏰ ${esc(w.note || `${w.bot_name || ''} 定时提醒`)} · <span class="work-wakeup-due">${esc(formatCompactNextDue(w.next_due))}</span></span>
          <button type="button" class="work-wakeup-close" data-action="pause-room-wakeup" data-wakeup-id="${esc(w.id)}" data-bot-id="${esc(w.bot_id)}" data-revision="${esc(w.revision || 1)}">关闭</button>
        </div>
      `).join('')}
    </div>
  ` : '';

  const gateActionHtml = lockedTask ? `
    <div class="work-gate-action">
      <button type="button" class="work-gate-approve-btn" data-action="approve-room-gate" data-task-id="${esc(lockedTask.id)}" ${lockedTask.gate?.gate_id ? `data-gate-id="${esc(lockedTask.gate.gate_id)}"` : ''} data-goal-revision="${esc(lockedTask.goal_revision || 1)}" data-task-revision="${esc(lockedTask.revision ?? 0)}">继续下一阶段</button>
    </div>
  ` : stalledTask ? `
    <div class="work-gate-action">
      <button type="button" class="work-gate-approve-btn" data-action="resume-room-task" data-task-id="${esc(stalledTask.id)}">继续推进</button>
    </div>
  ` : '';

  return `<section class="bot-execution-drawer work-panel-drawer" role="region" aria-label="任务进度">
    ${promptBannerHtml}
    <div class="work-goals-scroll">${goalsHtml}${looseHtml}</div>
    ${wakeupsHtml}
    ${gateActionHtml}
  </section>`;
}

function renderUnifiedWorkBand(room, items, work, drawerOpen) {
  const isCompanion = roomPresentation(room) === 'companion';
  const ws = isCompanion ? null : currentRoomWorkState(room);
  const summary = ws?.summary || null;

  if (summary?.visible) {
    const tone = summary.tone === 'warn' ? 'warn' : 'ok';
    const isLive = Boolean(summary.live);
    const startedMs = summary.started_at || 0;
    const elapsed = isLive && startedMs > 0 ? formatElapsedClock(Date.now() - startedMs) : '';
    const railDeterminate = summary.rail_pct != null;
    const railPct = railDeterminate ? Math.max(4, Math.min(100, summary.rail_pct)) : 0;

    return `<div class="composer-work-band ${drawerOpen ? 'drawer-open' : ''}">
      <button type="button" class="cwb-main" data-action="toggle-room-executions" aria-expanded="${drawerOpen}">
        <div class="cwb-row">
          <span class="work-dot is-${esc(tone)} ${isLive ? 'is-live' : ''}"></span>
          <span class="cwb-name">${esc(summary.title)}</span>
          ${summary.progress ? `<span class="cwb-batch">${esc(summary.progress)}</span>` : ''}
          ${summary.detail ? `<span class="cwb-sep">·</span><span class="${tone === 'warn' ? 'cwb-waiting' : (isLive ? 'shimmer-status cwb-step' : 'cwb-step')}">${esc(summary.detail)}</span>` : ''}
          ${elapsed ? `<span class="cwb-timer" data-live-timer data-started-at="${startedMs}">${esc(elapsed)}</span>` : ''}
          <span class="cwb-chevron" aria-hidden="true">${drawerOpen ? '▴' : '▾'}</span>
        </div>
      </button>
      <div class="cwb-rail ${railDeterminate ? 'is-determinate' : ''}" aria-hidden="true">
        <span class="cwb-rail-fill" ${railDeterminate ? `style="width:${railPct}%"` : ''}></span>
      </div>
    </div>`;
  }

  if (!work || !items.length) return '';
  const { primary } = work;
  const isWarn = Boolean(work.hasWaitingInput || work.isQuiet);
  const detailText = work.isQuiet
    ? `等待响应（${formatQuietDuration(work.quietMs)}）`
    : primary.text;
  const elapsedLabel = !isWarn ? formatElapsedClock(work.elapsedMs) : '';

  return `<div class="composer-work-band ${drawerOpen ? 'drawer-open' : ''}">
    <button type="button" class="cwb-main" data-action="toggle-room-executions" aria-expanded="${drawerOpen}">
      <div class="cwb-row">
        <span class="work-dot is-${isWarn ? 'warn' : 'ok'} ${isWarn ? '' : 'is-live'}"></span>
        <span class="cwb-name">${esc(work.actorLabel)}</span>
        <span class="cwb-sep">·</span>
        <span class="${isWarn ? 'cwb-waiting' : 'shimmer-status cwb-step'}">${esc(detailText)}</span>
        ${elapsedLabel ? `<span class="cwb-timer" data-live-timer data-started-at="${work.startedAt}">${esc(elapsedLabel)}</span>` : ''}
        <span class="cwb-chevron" aria-hidden="true">${drawerOpen ? '▴' : '▾'}</span>
      </div>
    </button>
    <div class="cwb-rail ${work.progressPct != null ? 'is-determinate' : ''}" aria-hidden="true">
      <span class="cwb-rail-fill" ${work.progressPct != null ? `style="width:${work.progressPct}%"` : ''}></span>
    </div>
  </div>`;
}

let liveWorkClockTimer = null;
function stopLiveWorkClock() {
  if (liveWorkClockTimer) { clearInterval(liveWorkClockTimer); liveWorkClockTimer = null; }
}
function tickLiveWorkTimers() {
  const nowMs = Date.now();
  for (const el of $$('[data-live-timer]')) {
    const startedAt = Number(el.dataset.startedAt || 0);
    if (startedAt > 0) el.textContent = formatElapsedClock(nowMs - startedAt);
  }
  for (const el of $$('[data-live-quiet-duration]')) {
    const updatedAt = Number(el.dataset.updatedAt || 0);
    if (updatedAt > 0) el.textContent = formatQuietDuration(nowMs - updatedAt);
  }
  if (ui.view !== 'chat' || !ui.roomId) return;
  const epoch = ui.roomWorkEpoch[ui.roomId];
  if (!epoch) {
    if (!$('[data-live-timer]')) stopLiveWorkClock();
    return;
  }
  const shouldBeQuiet = (nowMs - epoch.lastUpdateAt) >= WORK_QUIET_THRESHOLD_MS;
  if (!epoch.wasQuiet && shouldBeQuiet) {
    render();
  }
}
function ensureLiveWorkClock() {
  const hasTimers = Boolean($('[data-live-timer]'));
  if (!hasTimers) { stopLiveWorkClock(); return; }
  tickLiveWorkTimers();
  if (!liveWorkClockTimer) {
    liveWorkClockTimer = setInterval(() => {
      if (document.hidden) return;
      if (!$('[data-live-timer]')) { stopLiveWorkClock(); return; }
      tickLiveWorkTimers();
    }, 1000);
  }
}
function syncBotActivityDock() {
  ensureLiveWorkClock();
}

let taskSwipeStart = null;
document.addEventListener('touchstart', event => {
  const target = event.target?.closest?.('[data-task-swipe-band]');
  if (!target || event.touches.length !== 1) return;
  taskSwipeStart = { x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now() };
}, { passive: true });
document.addEventListener('touchend', event => {
  if (!taskSwipeStart || !ui.roomId) return;
  const start = taskSwipeStart;
  taskSwipeStart = null;
  if (Date.now() - start.at > 800 || !event.changedTouches.length) return;
  const dx = event.changedTouches[0].clientX - start.x;
  const dy = event.changedTouches[0].clientY - start.y;
  if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
  const tasks = currentRoomTasks(roomById(ui.roomId));
  if (tasks.length < 2) return;
  const cur = selectedRoomTask(roomById(ui.roomId));
  const curIdx = Math.max(0, tasks.findIndex(t => t.id === cur?.id));
  const nextIdx = dx < 0 ? (curIdx + 1) % tasks.length : (curIdx - 1 + tasks.length) % tasks.length;
  ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = tasks[nextIdx].id;
  render();
}, { passive: true });

function patchChatComposer(refs, room, members, liveWorkItems, liveWork) {
  const ck = composerKey(room.id);
  const items = liveWorkItems ?? collectRoomActivityItems(room, members);
  const work = liveWork !== undefined ? liveWork : summarizeRoomWork(room, items);
  const drawerOpen = ui.openRoomExecution === room.id;
  const drawer = drawerOpen ? renderRoomExecutionDrawer(room, items) : '';
  const workBand = renderUnifiedWorkBand(room, items, work, drawerOpen);
  const hasWorkShell = Boolean(workBand || drawer);
  const wsSummary = currentRoomWorkState(room)?.summary || null;
  const workStateClass = (wsSummary?.visible ? (wsSummary.tone === 'warn' ? 'is-waiting' : '') : (work?.hasWaitingInput ? 'is-waiting' : work?.isQuiet ? 'is-quiet' : ''));

  const references = ui.draftReferences[ck] || [];
  const selectedReply = ui.draftReplies[ck];
  const anchoredTask = ui.draftTaskByRoom[ck];
  const inlineQuoteItems = [];
  if (anchoredTask) {
    inlineQuoteItems.push(`<div class="composer-inline-quote is-task">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">任务</span>
        <span class="composer-quote-text">针对「${esc(anchoredTask.title)}」补充/纠偏</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-task-anchor" aria-label="取消任务关联">${icon('close', 14)}</button>
    </div>`);
  }
  if (isSummonHubRoom(room) && ui.hubCrossReply) {
    const cr = ui.hubCrossReply;
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">回原群</span>
        <span class="composer-quote-author">${esc(cr.roomName)} · ${esc(cr.senderName)}：</span>
        <span class="composer-quote-text">${esc(cr.preview)}</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon('close', 14)}</button>
    </div>`);
  }
  if (isSummonHubRoom(room) && ui.draftIdeaTweak) {
    const tw = ui.draftIdeaTweak;
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-idea-tweak">
      <div class="composer-quote-body">
        <span class="task-anchor-badge">微调建议</span>
        <span class="composer-quote-text">${esc(tw.title || tw.summary || 'EggBot 建议')}</span>
      </div>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-idea-tweak" aria-label="取消微调建议">${icon('close', 14)}</button>
    </div>`);
  }
  if (selectedReply) {
    const replyLabel = selectedReply.card
      ? (selectedReply.card.source_room_name || selectedReply.card.title || '动态卡片')
      : nameOf(selectedReply.senderId);
    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply">
      <button type="button" class="composer-quote-jump" data-action="jump-to-prompt-msg" data-msg-id="${esc(selectedReply.id)}" data-no-press-scale title="定位到原消息">
        ${selectedReply.card ? '' : avatar(selectedReply.senderId, 16, '')}
        <span class="composer-quote-author">${esc(replyLabel)}：</span>
        <span class="composer-quote-text">${esc(messagePreview(selectedReply))}</span>
      </button>
      <button type="button" class="icon-button composer-quote-close" data-action="cancel-reply" aria-label="取消回复">${icon('close', 14)}</button>
    </div>`);
  }
  const hasInlineContext = inlineQuoteItems.length > 0;
  const inlineContext = hasInlineContext ? `<div class="composer-context">${inlineQuoteItems.join('')}</div>` : '';
  const suspendedBanner = renderRoomSuspendedBanner();
  const pendingItems = collectRoomPendingActions(room);
  const hasStructuredPrompt = pendingItems.some(it => it.type === 'prompt');
  const pendingPromptDock = hasStructuredPrompt ? renderPendingPromptDock(room) : '';
  const topPendingReply = pendingItems.find(it => it.type === 'reply');
  const task = roomPresentation(room) === 'companion' ? null : selectedRoomTask(room);
  const hasTaskWaitingUser = pendingItems.some(it => it.type === 'task_waiting') || Boolean(
    task && !task.gate?.locked && !task.user_replied_at && !task.runtime_status &&
    (task.status === 'awaiting_user' || (task.status === 'waiting' && (
      task.has_prompt ||
      (Array.isArray(task.steps) && task.steps.some(s => s.status === 'awaiting_user')) ||
      /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|决定|意见)/i.test(`${task.status_label || ''} ${task.waiting_reason || ''}`)
    )))
  );
  const awaitingReplyGlow = !hasStructuredPrompt && !activeRoomPendingRequests().length && Boolean(
    topPendingReply || hasTaskWaitingUser || work?.hasWaitingInput
  );
  const dismissWaitingBtn = awaitingReplyGlow && Boolean(topPendingReply || hasTaskWaitingUser)
    ? `<button type="button" class="composer-dismiss-wait" data-action="dismiss-awaiting-reply" ${ui.dismissingRooms.has(composerKey(ui.roomId)) ? 'disabled' : ''} ${topPendingReply ? `data-msg-id="${esc(topPendingReply.message.id)}"` : ''} title="关闭等待回复（告诉 Bot 不用等）" aria-label="关闭等待回复"><span>不回复</span>${icon('close', 13)}</button>`
    : '';
  const composerPlaceholder = isSummonHubRoom(room) && ui.hubCrossReply
    ? `直接回复到「${ui.hubCrossReply.roomName}」…`
    : isSummonHubRoom(room) && ui.draftIdeaTweak
      ? '说说想怎么调整这条建议…'
      : selectedReply
        ? `回复 ${selectedReply.card ? (selectedReply.card.source_room_name || selectedReply.card.title || '该动态') : nameOf(selectedReply.senderId)}…`
        : topPendingReply
          ? `回复 ${topPendingReply.message.senderName || nameOf(topPendingReply.message.senderId)}…`
          : hasTaskWaitingUser
            ? '输入回复以继续任务…'
            : isSummonHubRoom(room)
              ? '随手问点什么、搜动态，或说“几天后提醒我…”'
              : `给 ${room.name} 发消息`;

  // Banners / prompt dock / draft attachments / draft references
  const refsHtml = references.length
    ? `<div class="reference-list draft-references">${references.map(ref => `<span>${renderReference(ref)}
      <button type="button" class="icon-button" aria-label="移除引用" data-action="remove-reference" data-kind="${esc(ref.kind)}" ${ref.kind === 'workspace_file' ? `data-workspace-id="${esc(ref.workspace_id)}" data-path="${esc(ref.path)}"` : `data-id="${esc(ref.id)}"`}>${icon('close',14)}</button></span>`).join('')}</div>`
    : '';
  const bannersHtml = `${suspendedBanner}${pendingPromptDock}${renderAttachmentDrafts()}${refsHtml}`;
  const activeInPromptDock = document.activeElement?.matches?.('.prompt-custom-input') && refs.banners.contains(document.activeElement);
  if (!activeInPromptDock && refs._bannersSig !== bannersHtml) {
    refs._bannersSig = bannersHtml;
    refs.banners.innerHTML = bannersHtml;
    window.SummonAvatars?.hydrate?.(refs.banners);
  }

  // Shell classes (GPU glow halo & ring toggled purely via class!)
  refs.shellWrap.classList.toggle('has-expanded-radius', hasWorkShell || hasInlineContext);
  refs.shellWrap.classList.toggle('is-awaiting-reply', awaitingReplyGlow);
  refs.shell.classList.toggle('has-work', hasWorkShell);
  refs.shell.classList.toggle('has-context', hasInlineContext);
  refs.shell.classList.toggle('drawer-open', drawerOpen);
  refs.shell.classList.toggle('is-waiting', workStateClass === 'is-waiting');
  refs.shell.classList.toggle('is-quiet', workStateClass === 'is-quiet');
  refs.shell.classList.toggle('has-pending-prompt', hasStructuredPrompt);
  refs.shell.classList.toggle('is-awaiting-reply', awaitingReplyGlow);

  // Top slot (drawer + work band + inline context): ignore live ticking elapsed strings in sig!
  const topHtml = `${drawer}${workBand}${inlineContext}`;
  const topSig = topHtml.replace(/(data-live-timer[^>]*>)[^<]*/g, '$1').replace(/(data-live-quiet-duration[^>]*>)[^<]*/g, '$1');
  if (refs._composerTopSig !== topSig) {
    refs._composerTopSig = topSig;
    refs.composerTop.innerHTML = topHtml;
    window.SummonAvatars?.hydrate?.(refs.composerTop);
  }

  // Permanent <form id="message-form"> & <textarea id="message-input">
  const sending = ui.sendingRooms.has(ck);
  if (refs.plusBtn.disabled !== sending) refs.plusBtn.disabled = sending;
  const attachOpen = ui.menu === 'attach' && !sending;
  refs.plusBtn.setAttribute('aria-expanded', String(attachOpen));
  if (refs.attachMenuHost) {
    const atLimit = attachmentDrafts(room.id).length >= attachmentLimit;
    const attachMenuHtml = attachOpen
      ? `<div class="context-menu composer-attach-menu" role="menu">
          <button type="button" role="menuitem" data-action="attach-image" ${atLimit ? 'disabled' : ''}>${icon('image', 17)}<span>图片</span></button>
          <button type="button" role="menuitem" data-action="attach-file" ${atLimit ? 'disabled' : ''}>${icon('folder', 17)}<span>文件</span></button>
        </div>`
      : '';
    if (refs._attachMenuSig !== attachMenuHtml) {
      refs._attachMenuSig = attachMenuHtml;
      refs.attachMenuHost.innerHTML = attachMenuHtml;
      if (attachOpen) {
        const m = $('.composer-attach-menu', refs.attachMenuHost);
        if (m) window.SummonMotion?.animateMenuIn?.(m);
      }
    }
  }
  if (isRichComposer(refs.input)) {
    if (refs.input.dataset.placeholder !== composerPlaceholder) refs.input.dataset.placeholder = composerPlaceholder;
  } else if (refs.input.placeholder !== composerPlaceholder) {
    refs.input.placeholder = composerPlaceholder;
  }
  const desiredDraft = ui.drafts[ck] || '';
  if (!refs.input._composing && getComposerText(refs.input) !== desiredDraft) {
    setComposerEditorValue(refs.input, desiredDraft, room);
    resizeComposer(refs.input);
  } else {
    updateComposerButton(refs.input);
  }

  // Tools slot (inline @mentions replaced the old right-side @ menu button)
  const toolsHtml = `${dismissWaitingBtn}<button class="icon-button composer-secret-btn" type="button" data-action="open-secret-input" title="凭据保险箱 / 隐私输入" aria-label="凭据保险箱">${icon('shield',18)}</button>`;
  if (refs._toolsSig !== toolsHtml) {
    refs._toolsSig = toolsHtml;
    refs.tools.innerHTML = toolsHtml;
  }
}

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

  const webhooks = ui.roomWebhooks || [];
  const webhooksBody = ui.hubShowWebhooks ? `<div class="hub-webhooks-drawer">
    <div class="profile-section-heading"><span>直连入站 Webhook</span><button type="button" class="icon-button" data-action="add-webhook" data-room="${esc(room.id)}" aria-label="新建入站 Webhook">${icon('plus', 18)}</button></div>
    ${webhooks.length ? webhooks.map(item => {
      const preferredUrl = webhookPreferredUrl(item);
      return `<div class="wakeup-row webhook-card">
        <div class="wakeup-copy">
          <strong>${esc(item.name)} <span class="settings-pill">${item.mode === 'event' ? 'AI 事件' : '通知卡'}</span></strong>
          <small>${item.enabled ? '已启用' : '已停用'} · 触发 ${item.trigger_count || 0} 次</small>
          ${preferredUrl ? `<code class="webhook-card-url">${esc(preferredUrl)}</code>` : ''}
        </div>
        <div class="webhook-card-actions">
          <button type="button" class="text-button" data-action="copy-webhook-url" data-url="${esc(preferredUrl)}" data-path="${esc(item.short_path || item.ingest_path)}">复制</button>
          <button type="button" class="text-button" data-action="test-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">测试</button>
          <button type="button" class="text-button danger-text" data-action="delete-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">删除</button>
        </div>
      </div>`;
    }).join('') : '<p class="panel-empty">尚未绑定直连 Webhook。</p>'}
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

function renderDetailPanel(room, bot) {
  if (!bot && isSummonHubRoom(room)) {
    if (ui.detailTab !== 'executions') return renderSummonHubDetailPanel(room);
    const page = ui.roomHistoryPage?.id === room.id ? ui.roomHistoryPage : null;
    let body = (page?.items || []).map(item => `<button class="profile-record record-button" data-action="open-execution" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}">
      <strong>${esc(item.work_summary || executionLabel(item))}</strong><small>${esc(labels[item.status] || item.status)} · ${esc(nameOf(item.bot_id || item.execution_actor?.id))}</small></button>`).join('');
    if (page?.error) body += `<p class="panel-empty">${esc(page.error)}</p><button class="text-button" data-action="room-execution-history">重新读取</button>`;
    if (page?.cursor) body += `<button class="text-button" data-action="more-room-executions" ${page.loading ? 'disabled' : ''}>加载更多执行记录</button>`;
    if (!body) body = `<p class="panel-empty">${page && !page.loading ? '暂无执行记录' : '正在读取执行记录…'}</p>`;
    return `<aside class="detail-panel is-hub-detail" data-section="hub:${esc(room.id)}:executions"><div class="detail-panel-inner">
      <div class="detail-panel-toolbar"><button class="text-button" data-action="detail-tab" data-tab="details">← 返回</button><button class="round-button" data-action="close-details" aria-label="关闭详情">${icon('close', 20)}</button></div>
      <div class="detail-panel-body">${body}</div>
    </div></aside>`;
  }
  const tab = ui.detailTab;
  const tabs = bot ? [{ id:'details', label:'详情' }] :
    [{ id:'members', label:'成员' }, { id:'library', label:'资料' }, { id:'pins', label:'置顶' }, { id:'executions', label:'执行' }, { id:'details', label:'订阅' }];
  let body;
  if (bot && ui.avatarEditing) body = renderAvatarPicker('edit');
  else if (tab === 'members') {
    const workingIds = roomWorkingBotIds(room);
    const mem = ui.roomMemory?.roomId === room.id ? ui.roomMemory : null;
    const draftValue = ui.roomMemoryDraft?.roomId === room.id ? ui.roomMemoryDraft.content : (mem?.content || '');
    const memMeta = mem?.loaded
      ? (mem.updated_at ? `最近更新：${formatTime(mem.updated_at, true)}` : '尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）')
      : '正在读取…';
    const playbookHtml = isProjectPlaybookRoom(room) ? `<details class="room-playbook-details" data-room-memory-details="1" ${ui.roomMemoryOpen ? 'open' : ''}>
      <summary class="room-playbook-summary">
        <span>项目活规矩</span>
        <small>${mem?.loaded ? (mem.entry_count ? `${mem.entry_count} 条` : '未记录') : '读取中…'}</small>
      </summary>
      <p class="room-playbook-hint">仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。</p>
      <form id="room-memory-form" class="settings-host-profile-form" data-room-id="${esc(room.id)}">
        <textarea name="content" rows="7" maxlength="8000" placeholder="## 项目基线与现状&#10;- [topic] 线上版本、部署路径或架构锚点&#10;&#10;## 实操避坑与探针口径&#10;- [topic] 节点真名、固定探针号或避坑要点" ${!mem?.loaded || ui.roomMemorySaving ? 'disabled' : ''}>${esc(draftValue)}</textarea>
        <div class="settings-host-profile-foot">
          <span class="settings-host-profile-meta">${esc(memMeta)}</span>
          <button type="submit" class="primary-button small-button" ${!ui.protocolReady || !mem?.loaded || ui.roomMemorySaving ? 'disabled' : ''}>${ui.roomMemorySaving ? '保存中…' : '保存活规矩'}</button>
        </div>
      </form>
    </details>` : '';
    body = `<div class="profile-members">${room.members.map(id => {
      const memberBot = botById(id);
      const badge = room.lead_bot_id === id || memberBot?.role_id === 'group-lead' ? '主控'
        : memberBot?.role_id === 'eggbot' ? '孵化' : '';
      const isWorking = workingIds.has(id);
      const memberKey = `detail-member:${room.id}:${id}`;
      const liveKey = memberBot && (isWorking || window.SummonAvatars?.has?.(memberKey)) ? memberKey : '';
      return `<button ${id === 'user' ? 'disabled' : 'data-action="open-bot-details"'} data-id="${esc(id)}">${avatar(id,44,liveKey,isWorking ? 'work' : 'idle')}<span>${esc(nameOf(id))}${badge ? ` <em class="member-role-badge">${esc(badge)}</em>` : ''}</span></button>`;
    }).join('')}
      ${isArchivedRoom(room) ? '' : `<button data-action="edit-room" class="add-member">${icon('edit',22)}<span>编辑成员</span></button>`}</div>${playbookHtml}`;
  } else if (tab === 'library') {
    const space = roomRef(room.id);
    const filesList = (ui.roomFiles && ui.roomFiles.length) ? ui.roomFiles : (room.room_files || []);
    body = `<div class="profile-section-heading"><span>本群共享资料与约定</span><button class="icon-button" data-action="add-file" data-kind="${space.kind}" data-space="${esc(space.id)}" aria-label="新增资料">${icon('plus',20)}</button></div>
      ${filesList.map(file => {
        const pinned = room.pins.some(ref => sameRef(ref,file.ref));
        return `<div class="pin-row"><button class="profile-record record-button" data-action="open-file" data-id="${esc(file.id)}"><strong>${esc(file.name || file.path)}</strong><small>v${esc(file.revision ?? 1)}</small></button>
          <button class="text-button" data-action="${pinned ? 'unpin' : 'pin'}" data-kind="file" data-id="${esc(file.id)}">${pinned ? '取消置顶' : '置顶'}</button></div>`;
      }).join('') || '<p class="panel-empty">没有资料</p>'}`;
  } else if (tab === 'executions') {
    const page = ui.roomHistoryPage?.id === room.id ? ui.roomHistoryPage : null;
    body = (page?.items || []).map(item => `<button class="profile-record record-button" data-action="open-execution" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}">
      <strong>${esc(item.work_summary || executionLabel(item))}</strong><small>${esc(labels[item.status] || item.status)} · ${esc(nameOf(item.bot_id || item.execution_actor?.id))}</small></button>`).join('');
    if (page?.error) body += `<p class="panel-empty">${esc(page.error)}</p><button class="text-button" data-action="room-execution-history">重新读取</button>`;
    if (page?.cursor) body += `<button class="text-button" data-action="more-room-executions" ${page.loading ? 'disabled' : ''}>加载更多执行记录</button>`;
    if (!body) body = `<p class="panel-empty">${page && !page.loading ? '暂无执行记录' : '正在读取执行记录…'}</p>`;
  } else if (tab === 'pins') {
    body = room.pins.map(ref => `<div class="pin-row">${renderReference(ref)}<button class="text-button" data-action="unpin" data-kind="${esc(ref.kind)}" data-id="${esc(ref.id)}">取消置顶</button></div>`).join('') || '<p class="panel-empty">没有置顶</p>';
  } else if (bot) {
    body = `<p class="subtle" style="margin:0 0 10px;font-size:var(--text-caption)">${esc(formatBotModelSummary(bot))}</p><div class="profile-prompt">${esc(bot.instructions || '')}</div>${renderBotFolderSection(bot)}${renderBotMemorySection(bot)}<div class="profile-more-actions">
      <button data-action="edit-bot" data-id="${esc(bot.id)}">编辑 Bot</button>${renderBotControls(bot)}</div>`;
  } else {
    const wakeups = ui.roomWakeups || [];
    const webhooks = ui.roomWebhooks || [];
    const base = wakeups.filter(item => item.rule.kind === 'room_base');
    const extra = wakeups.filter(item => item.rule.kind !== 'room_base');
    const runnable = wakeups.filter(item => item.enabled && botById(item.bot_id)?.enabled &&
      (item.rule.kind === 'room_base' || item.rule.kind === 'event' && item.rule.type === 'message'));
    const allMessages = runnable.some(({ rule }) => rule.mode === 'all' || rule.kind === 'event' && !rule.author && !rule.ref);
    const webhookRows = webhooks.map(item => {
      const preferredUrl = webhookPreferredUrl(item);
      const lastInfo = item.last_triggered_at ? ` · 最近 ${formatTime(item.last_triggered_at, true)}` : '';
      return `<div class="wakeup-row webhook-card">
      <div class="wakeup-copy">
        <strong>${esc(item.name)} <span class="settings-pill">${item.mode === 'event' ? 'AI 事件' : '静默通知'}</span></strong>
        <small>${item.enabled ? '已启用' : '已停用'}${item.bot_id ? ` · ${esc(nameOf(item.bot_id))}` : ''} · 触发 ${item.trigger_count || 0} 次${esc(lastInfo)}</small>
        ${preferredUrl ? `<code class="webhook-card-url">${esc(preferredUrl)}</code>` : ''}
      </div>
      <div class="webhook-card-actions">
        <button type="button" class="text-button" data-action="copy-webhook-url" data-url="${esc(preferredUrl)}" data-path="${esc(item.short_path || item.ingest_path)}">${item.hub_url ? '复制短链' : '复制地址'}</button>
        <button type="button" class="text-button" data-action="test-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">测试</button>
        <button type="button" class="text-button" data-action="webhook-logs" data-room="${esc(room.id)}" data-id="${esc(item.id)}">记录</button>
        <button type="button" class="text-button" data-action="edit-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">编辑</button>
        <button type="button" class="text-button" data-action="rotate-webhook-token" data-room="${esc(room.id)}" data-id="${esc(item.id)}">换 Token</button>
        <button type="button" class="text-button" data-action="toggle-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">${item.enabled ? '停用' : '启用'}</button>
        <button type="button" class="text-button danger-text" data-action="delete-webhook" data-room="${esc(room.id)}" data-id="${esc(item.id)}">删除</button>
      </div>
    </div>`;
    }).join('');
    body = `<div class="profile-section-heading"><span>入站 Webhook（外部推送）</span><button class="icon-button" data-action="add-webhook" data-room="${esc(room.id)}" aria-label="新建入站 Webhook">${icon('plus',20)}</button></div>
      ${webhookRows || '<p class="panel-empty">暂无外部入站 Webhook</p>'}
      <div class="profile-section-heading"><span>基础关注</span><button class="text-button" data-action="edit-room">编辑会话</button></div>
      ${base.map(renderWakeupRow).join('') || '<p class="panel-empty">没有成员关注</p>'}
      <div class="profile-section-heading"><span>自定义订阅</span><button class="icon-button" data-action="add-wakeup" data-room="${esc(room.id)}" aria-label="添加订阅">${icon('plus',20)}</button></div>
      ${extra.map(renderWakeupRow).join('') || '<p class="panel-empty">没有自定义订阅</p>'}
      ${wakeups.length && !runnable.length ? '<p class="panel-empty">当前没有启用的消息关注可唤醒 Bot。</p>'
        : runnable.length && !allMessages && !runnable.some(item => item.rule.message_count) ? '<p class="panel-empty">本群消息仅按上方定向关注和筛选条件唤醒。</p>' : ''}`;
  }
  const showBackToRoom = Boolean(bot && !directRoom(room));
  const toolbarLeft = showBackToRoom
    ? `<button type="button" class="text-button" data-action="back-to-room-details">${icon('back', 15)} 返回群聊</button>`
    : `<span class="subtle" style="font-size:var(--text-caption)">${bot ? (ui.avatarEditing ? '编辑头像' : '伙伴详情') : '会话详情'}</span>`;
  const archived = isArchivedRoom(room);
  const footer = bot
    ? `<div class="detail-panel-footer"><button type="button" class="secondary-button" data-action="edit-bot" data-id="${esc(bot.id)}">编辑 Bot</button>${renderBotControls(bot)}</div>`
    : archived
      ? `<div class="detail-panel-footer"><button type="button" class="primary-button" data-action="restore-room" data-id="${esc(room.id)}">移出归档</button><button type="button" class="secondary-button" data-action="copy-conversation">复制文字</button>${room.deletable ? '<button type="button" class="text-button" data-action="delete-group">删除群聊</button>' : ''}</div>`
      : `<div class="detail-panel-footer"><button type="button" class="secondary-button" data-action="edit-room">编辑会话</button><button type="button" class="secondary-button" data-action="copy-conversation">复制文字</button>${room.deletable ? '<button type="button" class="text-button" data-action="delete-group">删除群聊</button>' : ''}</div>`;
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

const ENGINE_DISPLAY_NAMES = { pi: 'Pi 会话', exec: '本机命令', agy: 'Antigravity (AGY)', codex: 'Codex', opencode: 'OpenCode (ACP)', 'claude-code': 'Claude Code', 'grok-build': 'Grok Build' };
const executionLabel = item => item.kind === 'conversation'
  ? '内部对话'
  : (ENGINE_DISPLAY_NAMES[item.engine] || (state.engines || []).find(e => e.id === item.engine)?.name || item.engine || '执行会话');
const executionError = item => [item.last_error?.exit_code != null ? `退出码 ${item.last_error.exit_code}` : null, item.last_error?.code, item.last_error?.message].filter(Boolean).join(' · ');

function renderBotControls(bot) {
  if (bot.archived_at) {
    return `<button class="secondary-button" data-action="restore-bot" data-id="${esc(bot.id)}">恢复归档</button>
      ${bot.deletable ? `<button class="text-button" data-action="delete-bot" data-id="${esc(bot.id)}">彻底删除</button>` : ''}`;
  }
  return `<button class="secondary-button" data-action="toggle-bot" data-id="${esc(bot.id)}">${bot.enabled ? '暂停 Bot' : '恢复 Bot'}</button>
    ${bot.archivable ? `<button class="text-button" data-action="archive-bot" data-id="${esc(bot.id)}">归档</button>` : ''}
    ${bot.deletable ? `<button class="text-button" data-action="delete-bot" data-id="${esc(bot.id)}">删除</button>` : ''}`;
}

function describeWakeup(rule) {
  if (rule.kind === 'room_base') return rule.mode === 'all' ? '所有消息' :
    rule.message_count ? `@ 或回复，或累计 ${rule.message_count} 条新消息` : '仅 @ 或回复';
  if (rule.kind === 'event') return [rule.type === 'message' ? '消息' : rule.type, !rule.room && '所有可访问会话',
    rule.author && '作者 · ' + nameOf(rule.author.id), rule.ref && refLabel(rule.ref)].filter(Boolean).join(' · ');
  return formatTime(rule.at,true) + (rule.interval_ms ? ' · 每 ' + rule.interval_ms / 60000 + ' 分钟' : ' · 单次');
}

function formatPreciseTime(value) {
  if (!value) return '—';
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(time);
}

function describeWakeupRun(run) {
  const outcomeLabels = {
    pending: '待处理',
    sent_message: '已发群报',
    opened_session: '已开任务',
    quiet_no_action: '静默无动作',
    failed: '处理失败',
  };
  const label = outcomeLabels[run.outcome] || run.outcome;
  const parts = [];
  if (run.scheduled_at) parts.push(`触发 ${formatPreciseTime(run.scheduled_at)}`);
  if (run.enqueued_at) parts.push(`入队 ${formatPreciseTime(run.enqueued_at)}`);
  parts.push(`消费 ${run.consumed_at ? formatPreciseTime(run.consumed_at) : '待消费'}`);
  parts.push(`结果 ${label}${run.misfired ? '（迟到补发）' : ''}${run.error ? ' · ' + run.error : ''}`);
  return parts.join(' · ');
}

function renderWakeupRow(item) {
  const latestRun = Array.isArray(item.recent_runs) && item.recent_runs[0];
  return `<div class="wakeup-row"><div class="wakeup-copy"><strong>${esc(nameOf(item.bot_id))}</strong><span>${esc(describeWakeup(item.rule))}</span>
    ${item.rule.room && ui.view !== 'chat' ? `<small>${esc(roomById(item.rule.room)?.name || item.rule.room)}</small>` : ''}
    ${item.archived ? '<small>单次已归档</small>' : ''}
    ${item.disabled_reason === 'scope_unavailable' ? '<small>范围失权已自动停用</small>' : ''}
    ${item.skipped_count ? `<small>停机跳过 ${esc(item.skipped_count)} 次</small>` : ''}
    ${latestRun ? `<small class="wakeup-run">最近回执：${esc(describeWakeupRun(latestRun))}</small>` : ''}
    ${botById(item.bot_id)?.enabled === false ? '<small>Bot 已暂停</small>' : ''}</div>
    ${item.archived ? '' : `<button class="text-button" data-action="edit-wakeup" data-id="${esc(item.id)}">编辑</button>
    <button class="text-button" data-action="toggle-wakeup" data-id="${esc(item.id)}">${item.enabled ? '停用' : '启用'}</button>`}
    ${item.rule.kind !== 'room_base' ? `<button class="text-button" data-action="delete-wakeup" data-id="${esc(item.id)}">删除</button>` : ''}</div>`;
}

function handleAvatarAction(action, element) {
  if (action === 'avatar-greet') return window.SummonAvatars?.greet(element);
  if (action === 'edit-avatar') {
    ui.avatarSelectionRevision++;
    ui.avatarEditing = !ui.avatarEditing;
    ui.avatarDraft = { ...botAvatar(profileBot()) };
    ui.avatarTab = 'bot';
    return render();
  }
  if (action === 'avatar-tab') {
    ui.avatarTab = element.dataset.tab;
    return render();
  }
  if (action === 'avatar-save-retry') return persistAvatar();
  if (['avatar-shape','avatar-template','avatar-random','avatar-reset'].includes(action)) {
    ui.avatarSelectionRevision++;
    if (action === 'avatar-shape') ui.avatarDraft = { ...ui.avatarDraft,shape:element.dataset.shape,image:null };
    if (action === 'avatar-template') {
      const template = window.SummonAvatars.templates.find(item => item.id === element.dataset.template);
      if (template) { const { id,name,...palette } = template; ui.avatarDraft = { ...ui.avatarDraft,...palette,image:null }; }
    }
    if (action === 'avatar-random') {
      const { shapes,colors } = window.SummonAvatars;
      ui.avatarDraft = { ...ui.avatarDraft,shape:shapes[Math.floor(Math.random() * shapes.length)].id,color:colors[Math.floor(Math.random() * colors.length)],image:null };
    }
    if (action === 'avatar-reset') ui.avatarDraft = window.SummonAvatars.defaults(profileBot()?.id,0);
    return updateAvatarPicker(element.dataset.mode || 'edit');
  }
}

async function changeAvatarInput(input) {
  const key = input.dataset.avatarCustom;
  if (key) {
    if (!['color', 'secondary', 'ink', 'paper'].includes(key)) return;
    ui.avatarSelectionRevision++;
    ui.avatarDraft = { ...ui.avatarDraft, [key]: input.value, image: null };
    if (input.dataset.mode === 'create') {
      const root = $('#create-avatar-preview');
      root.innerHTML = face(ui.avatarDraft, 144, { key: 'slot:create-preview', preview: true });
      hydrateMotion(root);
    } else {
      await persistAvatar();
    }
    return;
  }
  const file = input.files?.[0], botId = profileBot()?.id;
  if (!file || !botId) return;
  const revision = ++ui.avatarSelectionRevision;
  try {
    const source = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('无法读取图片。')); reader.readAsDataURL(file); });
    const img = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('无法打开这张图片。')); image.src = source; });
    const canvas = document.createElement('canvas'), ratio = Math.min(1, 256 / Math.max(img.width, img.height));
    canvas.width = Math.max(1, Math.round(img.width * ratio)); canvas.height = Math.max(1, Math.round(img.height * ratio));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/png');
    if (image.length > 400000) throw new Error('这张图片缩放后仍然过大，请选择较小的图片。');
    if (profileBot()?.id !== botId || !ui.avatarEditing || revision !== ui.avatarSelectionRevision) return;
    ui.avatarDraft = { ...ui.avatarDraft, image }; if (await persistAvatar()) toast('头像已更新');
  } catch (error) { if (revision === ui.avatarSelectionRevision) toast(error.message, true); }
}

function renderAvatarPicker(mode = 'create') {
  const selected = window.SummonAvatars.normalize(ui.avatarDraft || botAvatar(profileBot())), tab = ui.avatarTab || 'bot';
  const save = mode === 'edit' ? avatarSaves.get(profileBot()?.id) : null;
  const saveStatus = save?.error ? `<div class="avatar-save-status error" role="status">头像尚未保存<button type="button" data-action="avatar-save-retry">重试</button><small>${esc(save.error)}</small></div>` : save && (save.running || save.savedVersion !== save.version) ? '<div class="avatar-save-status" role="status">正在保存…</div>' : mode === 'edit' ? '<div class="avatar-save-status" aria-hidden="true"></div>' : ''; 
  const picker = `<div class="shape-grid">${window.SummonAvatars.shapes.map(shape => `<button type="button" class="shape-choice ${selected.shape === shape.id && !selected.image ? 'selected' : ''}" data-action="avatar-shape" data-shape="${shape.id}" data-mode="${mode}" aria-label="${shape.label}" aria-pressed="${selected.shape === shape.id}">${face({ ...selected, shape: shape.id, image: null }, 52, { static: true })}<small>${shape.label}</small></button>`).join('')}</div><div class="avatar-palettes">${window.SummonAvatars.templates.map(p => `<button type="button" data-action="avatar-template" data-template="${p.id}" data-mode="${mode}" title="${p.name}" aria-label="${p.name}" aria-pressed="${selected.color === p.color && selected.secondary === p.secondary}" style="background:linear-gradient(135deg,${p.color} 82%,${p.secondary} 82%)">${p.name}</button>`).join('')}</div><details class="avatar-custom" ${ui.avatarCustomOpen ? 'open' : ''}><summary>自定义颜色</summary>${[['color','纸片颜色'],['secondary','衬纸颜色'],['ink','边线颜色'],['paper','眼睛留白']].map(([key,label])=>`<label>${label}<input type="color" data-avatar-custom="${key}" data-mode="${mode}" value="${selected[key]}"></label>`).join('')}</details>`;

  return `${saveStatus}<div class="avatar-picker ${mode === 'create' ? 'create-picker' : ''}">${mode === 'edit' ? `<div class="avatar-tabs">${[{ id: 'bot', label: 'Bot' }, { id: 'generate', label: '生成' }, { id: 'upload', label: '上传' }].map(item => `<button type="button" class="${tab === item.id ? 'active' : ''}" data-action="avatar-tab" data-tab="${item.id}">${item.label}</button>`).join('')}<button class="avatar-reset" type="button" data-action="avatar-reset">重置</button></div>` : ''}${mode === 'create' || tab === 'bot' ? picker : tab === 'generate' ? `<div class="avatar-tool"><p>随机组合造型与颜色</p><button class="secondary-button" data-action="avatar-random" type="button">${icon('spark', 18)}生成一个造型</button></div>` : `<div class="avatar-tool"><p>使用自己的图片</p><label class="upload-label" for="avatar-upload">${icon('upload', 23)}选择图片</label><input id="avatar-upload" type="file" accept="image/*" hidden><small>所选图片将缩放为头像</small></div>`}</div>`;
}
function openCreateBot() {
  window.SummonAvatars?.release('slot:create-preview');
  ui.avatarSelectionRevision++;
  ui.avatarEditing = false;
  ui.avatarCustomOpen = false;
  ui.avatarDraft = window.SummonAvatars.normalize({ shape: 'cercle',color:'#7D824B' });
  ui.menu = null; render();
  const modal = $('#modal'); captureMotion($('#modal-content')); modal.classList.remove('settings-modal'); modal.classList.add('create-bot-modal');
  $('#modal-content').innerHTML = `<div class="modal-header"><h2>创建新 Bot</h2><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 24)}</button></div><form id="modal-form" class="create-bot-form"><div class="create-bot-body"><button type="button" id="create-avatar-preview" class="create-avatar-preview" data-action="avatar-greet" aria-label="和 Bot 打招呼">${face(ui.avatarDraft, 144, { key: 'slot:create-preview', identity: 'create-preview', preview: true, intro: true, followPointer: true })}</button><input id="create-bot-name" name="name" placeholder="给你的 Bot 起个名字" aria-label="Bot 名字" required maxlength="100" autocomplete="off"><div class="create-picker-scroll"><div id="create-avatar-picker">${renderAvatarPicker('create')}</div><div class="form-error" role="alert"></div></div></div><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">取消</button><button id="create-bot-submit" class="primary-button" type="submit" disabled>创建</button></div></form>`;
  $('#modal-form').onsubmit = async event => {
    event.preventDefault(); const form = event.target, button = $('#create-bot-submit', form), name = $('#create-bot-name', form).value.trim(), avatar = { ...ui.avatarDraft }; if (!name) return;
    button.disabled = true; $('.form-error', event.target).textContent = '';
    try { const bot = await api('/api/bots', 'POST', { name, instructions:'', avatar }); const ownsDialog = modal.open && $('#modal-form') === form; if (ownsDialog) await closeModal(modal); const stillOwns = $('#modal-form') === form; if (ownsDialog && stillOwns) ui.avatarDraft = null; await refresh(); toast(`${bot.name} 已创建`); }
    catch (error) { if (form.isConnected) $('.form-error', form).textContent = error.message; else toast(error.message, true); } finally { button.disabled = false; }
  };
  showModal(modal);
  if (!matchMedia('(pointer:coarse)').matches) $('#create-bot-name').focus({ preventScroll: true });
}
async function persistAvatar() {
  const bot = profileBot(); if (!bot) return;
  const botId = bot.id;
  let entry = avatarSaves.get(botId);
  if (!entry) { entry = { version: 0, savedVersion: 0, running: false, error: null, target: null }; avatarSaves.set(botId, entry); }
  entry.target = { ...ui.avatarDraft }; entry.version++; entry.error = null;
  bot.avatar = { ...entry.target }; render();
  if (entry.running) return entry.promise;
  entry.running = true;
  entry.promise = (async () => {
    while (entry.savedVersion !== entry.version) {
      const version = entry.version, target = { ...entry.target };
      try {
        const saved = await api(`/api/bots/${encodeURIComponent(botId)}`, 'PATCH', { avatar: target });
        entry.savedVersion = version;
        if (version === entry.version) {
          const current = botById(botId); if (current) Object.assign(current, saved);
          if (profileBot()?.id === botId && ui.avatarEditing) ui.avatarDraft = { ...saved.avatar };
        }
      } catch (error) {
        if (version !== entry.version) continue;
        entry.error = error.message; toast(`头像未保存：${error.message}`, true); break;
      }
    }
    entry.running = false;
    if (!entry.error && entry.savedVersion === entry.version) scheduleRefresh();
    render();
    return !entry.error;
  })();
  return entry.promise;
}
function updateAvatarPicker(mode) {
  if (mode === 'create') { const root = $('#modal-content'), motion = captureMotion(root); $('#create-avatar-preview').innerHTML = face(ui.avatarDraft, 144, { key: 'slot:create-preview', identity: 'create-preview', preview: true, followPointer: true }); $('#create-avatar-picker').innerHTML = renderAvatarPicker('create'); hydrateMotion(root, motion); }
  else return persistAvatar();
}
document.addEventListener('change', async event => {
  if (event.target.dataset.action === 'upload-owner-avatar') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || ui.userProfileSaving) return;
    if (!ui.protocolReady) {
      toast('服务尚未连接，请稍后再试', true);
      return;
    }
    ui.userProfileSaving = true;
    refreshOpenSettingsBody();
    try {
      const source = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('无法读取图片，请换一张重试'));
        reader.readAsDataURL(file);
      });
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('无法打开这张图片，请换一张重试'));
        image.src = source;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器暂不支持图片处理，请换个浏览器重试');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 512, 512);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const cropSize = Math.min(img.width, img.height);
      const sx = Math.floor((img.width - cropSize) / 2);
      const sy = Math.floor((img.height - cropSize) / 2);
      ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, 512, 512);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('图片格式转换失败，请换一张图片');
      if (window.SummonHub?.state?.authenticated) {
        await window.SummonHub.uploadAvatar(dataUrl);
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      } else {
        const saved = await api('/api/user-profile/avatar', 'PUT', { dataUrl });
        state.userProfile = saved;
      }
      saveLocalProfile({ localAccepted: true });
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      render();
      toast('头像已更新');
    } catch (error) {
      toast(userProfileErrorMessage(error, '头像上传失败，请换一张图片重试'), true);
    } finally {
      ui.userProfileSaving = false;
      refreshOpenSettingsBody();
    }
    return;
  }
  if (event.target.dataset.hubSelect === 'active-node') {
    const nextId = event.target.value;
    if (nextId && window.SummonHub) await window.SummonHub.switchNode(nextId);
    return;
  }
  if (event.target.dataset.avatarCustom || event.target.id === 'avatar-upload') return changeAvatarInput(event.target);
});

// Use the visible phone viewport without replacing controls or interrupting IME input.
function syncMobileViewport() {
  const viewport = window.visualViewport, root = document.documentElement;
  if (!displayMedia.matches) {
    if (root.classList.contains('keyboard-open')) {
      root.style.removeProperty('--mobile-vh'); root.style.removeProperty('--mobile-vtop'); root.style.removeProperty('--mobile-page-top'); root.classList.remove('keyboard-open');
    }
    return;
  }
  const messages = $('.messages'), atBottom = messages && (messages._summonChatScroll?.followBottom || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40);
  const zoom = Number(getComputedStyle(root).zoom) || 1;
  const editing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const units = readViewportUnits();
  // Root height is affected by our own layout. Use viewport units instead so
  // keyboard detection cannot toggle itself while the shell is being resized.
  const layoutHeight = Math.max(innerHeight, parseFloat(units.vh) || 0);
  // Scale removes pinch-zoom's reduction from keyboard detection; an input's
  // automatic zoom must not disable fitting a genuinely open keyboard.
  const keyboardOpen = editing && !!viewport && layoutHeight - viewport.height * viewport.scale > 100;
  // A dismissed iOS keyboard can leave a stale visual viewport. Let CSS own
  // the full height unless an input is focused and the keyboard reduces it.
  if (keyboardOpen) {
    root.style.setProperty('--mobile-vh', `${viewport.height / zoom}px`);
    root.style.setProperty('--mobile-vtop', `${Math.max(0, viewport.offsetTop) / zoom}px`);
    const pageTop = Number.isFinite(viewport.pageTop) ? viewport.pageTop : window.scrollY + viewport.offsetTop;
    root.style.setProperty('--mobile-page-top', `${Math.max(0, pageTop) / zoom}px`);
  } else {
    root.style.removeProperty('--mobile-vh'); root.style.removeProperty('--mobile-vtop'); root.style.removeProperty('--mobile-page-top');
    // Only the inner panels scroll. Undo WebKit's document pan after dismissal.
    if ((!viewport || Math.abs(viewport.scale - 1) < .02) && window.scrollY) window.scrollTo(window.scrollX, 0);
  }
  root.classList.toggle('keyboard-open', keyboardOpen);
  if (atBottom) messages._summonChatScroll?.schedule();
}
let viewportFrame = 0;
function queueViewportSync() {
  if (!displayMedia.matches) return;
  cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(syncMobileViewport);
}
window.visualViewport?.addEventListener('resize', queueViewportSync);
window.visualViewport?.addEventListener('scroll', queueViewportSync);
window.addEventListener('resize', () => {
  const input = $('#message-input');
  if (input) input._cachedMaxHeight = 0;
  queueViewportSync();
  syncBotActivityDock();
}, { passive: true });
window.addEventListener('scroll', queueViewportSync, { passive: true });
window.addEventListener('pageshow', queueViewportSync);
window.addEventListener('orientationchange', queueViewportSync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) queueViewportSync(); });
displayMedia.addEventListener('change', applyDisplayPreferences);
window.addEventListener('storage', event => { if (event.key === displayPreferenceKey || event.key === null) { displayPreferences = readDisplayPreferences(); displaySaved = true; applyDisplayPreferences(); } });
document.addEventListener('focusin', queueViewportSync);
document.addEventListener('focusout', () => {
  queueViewportSync();
  // iOS reports intermediate sizes during its keyboard dismissal animation.
  setTimeout(queueViewportSync, 120); setTimeout(queueViewportSync, 350);
});
window.addEventListener('pagehide', () => { persistClientSession(); });
syncMobileViewport();

document.addEventListener('toggle', event => {
  if (event.target.matches?.('.avatar-custom')) ui.avatarCustomOpen = event.target.open;
  if (event.target.matches?.('[data-room-memory-details]')) {
    ui.roomMemoryOpen = event.target.open;
    if (event.target.open && ui.roomId && ui.roomMemory?.roomId !== ui.roomId) {
      void loadRoomMemory(ui.roomId, { silent: true });
    }
  }
}, true);
document.addEventListener('input', event => {
  const form = event.target?.closest?.('#room-memory-form');
  if (form && event.target.name === 'content') {
    ui.roomMemoryDraft = { roomId: form.dataset.roomId || ui.roomId, content: event.target.value };
  }
});

const initialView = location.hash.slice(1);
if (tabs.some(tab => tab.id === initialView)) ui.view = initialView;
applyDisplayPreferences();
renderTopbar();
(async () => {
  if (window.SummonHub) {
    const initResult = await window.SummonHub.init({
      toast,
      onNodesUpdated: () => {
        ui.lastSidebarHtml = null;
        closeFloatingMenus();
        renderTopbar();
        refreshOpenSettingsBody();
        if (!window.SummonHub.onlineNodes().length) render();
      },
      onActiveNodeChanged: nextNodeId => {
        resetNodeView(nextNodeId);
        render();
        if (nextNodeId && ui.cacheReady) void refresh(true);
      },
      onActiveNodeEvent: change => syncActiveView(change),
      onUserProfileUpdated: () => {
        ui.lastSidebarHtml = null;
        ui.lastMainHtml = null;
        render();
        refreshOpenSettingsBody();
      },
      onStreamState: connected => {
        ui.streamConnected = connected;
        renderTopbar();
        if (connected) syncActiveView();
      },
      onAuthSuccess: () => {
        ui.stateSnapshot = null;
        ui.stateCursor = null;
        ui.lastSidebarHtml = null;
        refreshOpenSettingsBody();
        void refresh(true);
      },
      onChooseLocal: () => {
        saveLocalProfile({ localAccepted: true });
        ui.lastSidebarHtml = null;
        renderTopbar();
        toast('已切换为本地账户，随时可点左下角头像登录云端');
      },
    });
    if (initResult?.requiresAuth) {
      ui.loading = false;
      render();
      return;
    }
  }
  window.SummonSecretInput?.configure?.({
    api,
    toast,
    onAfterChange: () => void refresh(),
  });
  window.SummonOnboarding?.bind?.({
    api,
    toast,
    refresh,
    onRender: render,
    onEnterMaintenanceRoom: async ({ preview = false, roomId = BOT_MAINTENANCE_ROOM_ID } = {}) => {
      if (preview) return;
      await refresh(true);
      const targetId = roomById(roomId) ? roomId : (roomById(BOT_MAINTENANCE_ROOM_ID)?.id || defaultGroupRoom()?.id);
      if (targetId) await selectRoom(targetId);
      else await openNewGroupDraft();
    },
    onEnterNewGroup: async ({ preview = false, roomId = BOT_MAINTENANCE_ROOM_ID } = {}) => {
      if (preview) return;
      await refresh(true);
      const targetId = roomById(roomId) ? roomId : (roomById(BOT_MAINTENANCE_ROOM_ID)?.id || defaultGroupRoom()?.id);
      if (targetId) await selectRoom(targetId);
      else await openNewGroupDraft();
    },
  });
  window.SummonDesktop?.onPreviewOnboarding?.(() => {
    window.SummonOnboarding?.startPreview?.();
  });
  if (window.SummonDesktop?.isOnboardingWindow) {
    window.SummonOnboarding?.preopen?.(window.SummonDesktop.initialOnboardingStage || 'model');
  }
  await restoreCachedState();
  await refresh();
  if (isPresenceWindowFocused()) handleWindowPresenceChange(true);
  if (new URLSearchParams(location.search).get('onboarding') === 'preview') {
    window.SummonOnboarding?.startPreview?.();
  }
})();
setInterval(() => { if (!ui.streamConnected && navigator.onLine && !document.hidden) syncActiveView(); }, 3000);
setInterval(() => {
  if (!ui.protocolReady || navigator.onLine === false) return;
  if (isPresenceActivelyViewing()) {
    presenceReportedIdle = false;
    reportPresenceTransition('heartbeat', { roomId: ui.roomId });
  } else if (!presenceReportedIdle) {
    presenceReportedIdle = true;
    reportPresenceTransition('hidden');
  }
}, 30000);
window.addEventListener('offline', () => { setProtocol(false, '当前离线。草稿和待确认的发送已保留。'); persistClientSession(); });
window.addEventListener('online', () => {
  syncActiveView();
  for (const rid of Object.keys(readPendingVisibilityMap())) void flushVisibilitySnapshot(rid);
});
document.addEventListener('toggle', event => {
  if (event.target?.matches?.('details.bubble-fold') && event.target.open && ui.roomId) {
    scheduleVisibilitySnapshot(ui.roomId);
  }
}, true);
document.addEventListener('input', event => {
  notePresenceInteraction();
  if (event.target?.id === 'message-input') cancelIdleGapPresence();
});
for (const evt of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'pointermove']) {
  window.addEventListener(evt, notePresenceInteraction, { passive: true });
}
let lastPresenceActive = isPresenceWindowFocused();
function syncWindowActivity() {
  const focusedNow = isPresenceWindowFocused();
  document.documentElement.classList.toggle('summon-inactive', !focusedNow);
  window.SummonAvatars?.setActive?.(!document.hidden);
  if (focusedNow !== lastPresenceActive) {
    lastPresenceActive = focusedNow;
    if (focusedNow) {
      tickLiveWorkTimers();
      syncActiveView();
      presenceLastInteractionAt = Date.now();
      presenceReportedIdle = false;
    } else {
      presenceReportedIdle = true;
    }
    handleWindowPresenceChange(focusedNow);
  }
}
window.addEventListener('blur', syncWindowActivity);
window.addEventListener('focus', syncWindowActivity);
document.addEventListener('visibilitychange', syncWindowActivity);
window.SummonDesktop?.onWindowActive?.(active => { desktopWindowActive = Boolean(active); syncWindowActivity(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncActiveView(); else persistClientSession(); });
syncWindowActivity();
