import {
  applyServerUiPreferences, applyTheme, rememberDisplayDiagnostics, syncDisplaySettingsControls,
} from './appearance.js';
import { avatar } from './avatars.js';
import { readList } from './client.js';
import { api, refresh, render, renderTopbar, toast } from './commands.js';
import { $, esc, formatTime, icon } from './dom.js';
import { ownerIdentity } from './identity.js';
import { captureMotion, showModal } from './modals.js';
import { UI_BUILD, setListPage, state, ui } from './state.js';
import { renderWakeupRow } from './wakeups.js';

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
function renderAccountSettings(connected) {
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
    </div>`;
}

function renderHostProfileSettings() {
  return `<div class="settings-section">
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
    </div>`;
}

function renderDisplaySettings() {
  return `<div class="settings-section display-settings">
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
    </div>`;
}

function renderOnboardingSettings() {
  return `<div class="settings-section">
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

function renderWakeupSettings() {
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

function renderConnectionSettings(connected) {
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

function renderUpdateSettings() {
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

export function renderSettingsPanelBody(tab) {
  const connected = ui.streamConnected && ui.protocolReady;
  if (tab === 'general') {
    return [
      renderAccountSettings(connected),
      renderHostProfileSettings(),
      renderDisplaySettings(),
      renderOnboardingSettings(),
    ].join('\n    ');
  }
  if (tab === 'models') {
    return renderSettingsNodeSelector() + globalThis.SummonModels.render({ esc, icon, embedded: true });
  }
  if (tab === 'wakeups') return renderWakeupSettings();
  if (tab === 'connection') return renderConnectionSettings(connected);
  return renderUpdateSettings();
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
export function renderModelsView(forceSettings = false) {
  render();
  if (forceSettings) refreshOpenSettingsBody(true);
}
export function refreshOpenSettingsBody(force = false) {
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
export async function loadSettingsTabData(tab) {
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
export function openSettingsModal(tab = 'general', releasesUrl = ui.releasesUrl) {
  const modal = $('#modal');
  const alreadySettings = modal.open && modal.classList.contains('settings-modal');
  if (!alreadySettings) {
    rememberDisplayDiagnostics();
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
function openDisplaySettings() { return openSettingsModal('general'); }
