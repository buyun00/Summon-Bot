import { toast } from './app/dom.js';
import { persistClientSession } from './app/session.js';

(() => {
  'use strict';
  const platformNames = { windows: 'Windows', macos: 'macOS', android: 'Android' };
  const DRAG_SELECTOR = '.floating-header, .chat-header-actions, .sidebar-toolbar, .detail-panel-toolbar, .usage-header, .models-header, .page-nav-bar, .ob-window-bar, [data-tauri-drag-region]';
  const NO_DRAG_SELECTOR = 'button, a, input, textarea, select, summary, [contenteditable], .context-menu, .quota-popover, .speed-header-anchor, .speed-popover, summon-wordmark, .chat-title-pill, .ob-window-controls, .summon-window-controls, [data-no-drag]';
  let catalog = null, desktop = null, desktopUpdate = null, failure = '', requestId = 0;
  let customDragBound = false, customControlsMounted = false;
  function updateMaximizeButton(maximized) {
    const btn = document.querySelector('.summon-window-controls [data-win-action="maximize"]');
    if (!btn) return;
    btn.setAttribute('aria-label', maximized ? '向下还原' : '最大化');
    btn.title = maximized ? '向下还原' : '最大化';
    btn.innerHTML = maximized
      ? '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.5h5v5h-5z" fill="none" stroke="currentColor" stroke-width="1"/><path d="M3.5 3.5V1.5h5v5h-2" fill="none" stroke="currentColor" stroke-width="1"/></svg>'
      : '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
  }
  function ensureCustomWindowControls() {
    if (customControlsMounted || !desktop?.customWindowControls) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', ensureCustomWindowControls, { once: true });
      return;
    }
    customControlsMounted = true;
    const bar = document.createElement('div');
    bar.className = 'summon-window-controls';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '窗口控制');
    bar.innerHTML =
      '<button type="button" class="summon-win-btn" data-win-action="minimize" aria-label="最小化" title="最小化"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 5.5h8" stroke="currentColor" stroke-width="1"/></svg></button>' +
      '<button type="button" class="summon-win-btn" data-win-action="maximize" aria-label="最大化" title="最大化"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1"/></svg></button>' +
      '<button type="button" class="summon-win-btn summon-win-close" data-win-action="close" aria-label="关闭" title="关闭"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" stroke-width="1.1"/></svg></button>';
    bar.addEventListener('click', event => {
      const action = event.target.closest('[data-win-action]')?.dataset.winAction;
      if (action === 'minimize') void window.SummonDesktop?.minimizeWindow?.();
      else if (action === 'maximize') void window.SummonDesktop?.toggleMaximize?.().then(max => updateMaximizeButton(Boolean(max))).catch(() => {});
      else if (action === 'close') void window.SummonDesktop?.closeWindow?.();
    });
    document.body.appendChild(bar);
    window.SummonDesktop?.isMaximized?.().then(max => updateMaximizeButton(Boolean(max))).catch(() => {});
    window.SummonDesktop?.onMaximizedChanged?.(max => updateMaximizeButton(Boolean(max)));
  }
  function ensureCustomDragRegion() {
    if (customDragBound || !desktop?.customDragRegion) return;
    // Tauri handles window dragging via startDragging() (with smooth_drag.rs on Windows);
    // never rely on CSS app-region: drag on WebView2, whose NonClientRegionSupport decomposes
    // rounded no-drag cutouts into ~87 1px Chrome_WidgetWin_0 HWNDs and calls SetWindowPos at 60fps.
    customDragBound = true;
    const isMac = desktop?.platform === 'darwin';
    const DRAG_THRESHOLD_PX = 4;
    let macDblPos = null;
    let pendingDrag = null;
    const clearPendingDrag = () => {
      if (!pendingDrag) return;
      window.removeEventListener('mousemove', pendingDrag.onMove, true);
      window.removeEventListener('mouseup', clearPendingDrag, true);
      window.removeEventListener('blur', clearPendingDrag);
      pendingDrag = null;
    };
    const canDragTarget = target => {
      if (!target || typeof target.closest !== 'function') return false;
      if (target.closest(NO_DRAG_SELECTOR)) return false;
      return Boolean(target.closest(DRAG_SELECTOR));
    };
    document.addEventListener('mousedown', event => {
      clearPendingDrag();
      if (event.button !== 0 || (event.detail !== 1 && event.detail !== 2) || !canDragTarget(event.target)) return;
      if (isMac && event.detail === 2) {
        macDblPos = { x: event.clientX, y: event.clientY };
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.detail === 2) {
        void window.SummonDesktop?.toggleMaximize?.().then(max => updateMaximizeButton(Boolean(max))).catch(() => {});
      } else if (isMac) {
        void window.SummonDesktop?.startDragging?.();
      } else {
        const startX = event.screenX;
        const startY = event.screenY;
        const onMove = moveEvent => {
          if ((moveEvent.buttons & 1) === 0) {
            clearPendingDrag();
            return;
          }
          if (Math.hypot(moveEvent.screenX - startX, moveEvent.screenY - startY) < DRAG_THRESHOLD_PX) return;
          clearPendingDrag();
          void window.SummonDesktop?.startDragging?.();
        };
        pendingDrag = { onMove };
        window.addEventListener('mousemove', onMove, true);
        window.addEventListener('mouseup', clearPendingDrag, true);
        window.addEventListener('blur', clearPendingDrag);
      }
    }, true);
    if (isMac) {
      document.addEventListener('mouseup', event => {
        if (!macDblPos) return;
        const origin = macDblPos;
        macDblPos = null;
        if (event.button === 0 && event.detail === 2 && event.clientX === origin.x && event.clientY === origin.y && canDragTarget(event.target)) {
          void window.SummonDesktop?.toggleMaximize?.().then(max => updateMaximizeButton(Boolean(max))).catch(() => {});
        }
      }, true);
    }
  }
  function syncWindowChrome() {
    const root = document.documentElement;
    const insets = desktop?.windowControlsInsets;
    if (!insets) return;
    root.classList.add('desktop-overlay');
    root.dataset.desktopPlatform = desktop.platform;
    root.dataset.desktopEngine = desktop.engine || 'tauri';
    root.style.setProperty('--window-controls-left', (Number(insets.left) || 0) + 'px');
    root.style.setProperty('--window-controls-right', (Number(insets.right) || 0) + 'px');
    ensureCustomWindowControls();
    ensureCustomDragRegion();
  }
  function emitDesktopUpdate() {
    document.dispatchEvent(new CustomEvent('summon-desktop-update', { detail: desktopUpdate || desktop?.update || null }));
  }
  function setDesktopInfo(value) {
    if (value.selectionWarning && value.selectionWarning !== desktop?.selectionWarning) {
      document.dispatchEvent(new CustomEvent('summon-selection-warning', { detail:value.selectionWarning }));
    }
    desktop = value; desktopUpdate = value.update; syncWindowChrome();
    document.documentElement.dataset.localInstance = String(value.localInstance === true);
    emitDesktopUpdate();
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const size = bytes => bytes ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '';
  function statusText() {
    const current = desktopUpdate || desktop?.update;
    if (!current) return '正在读取桌面版本…';
    if (current.status === 'checking') return '正在检查更新…';
    if (current.status === 'downloading') return `正在下载 ${current.version || ''} · ${current.percent || 0}%`;
    if (current.status === 'downloaded') return `${current.version} 已下载，重启即可更新。`;
    if (current.status === 'manual') return `发现 ${current.version}，下载后覆盖安装。`;
    if (current.status === 'unpublished') return '此平台尚未发布新版。';
    if (current.status === 'current') return '已是最新版本。';
    if (current.status === 'error') return '暂时无法检查更新，请稍后重试。';
    return '可检查并下载最新桌面版本。';
  }
  function archLabel(platform, arch) {
    if (platform === 'android') return '';
    return platform === 'macos' ? 'Apple Silicon' : String(arch || '').replace(/-tauri$/, '');
  }
  function compareRelease(left, right) {
    const leftBuild = Number(left?.buildNumber) || 0, rightBuild = Number(right?.buildNumber) || 0;
    if (leftBuild !== rightBuild) return leftBuild - rightBuild;
    const leftParts = String(left?.version || '').split('.').map(Number);
    const rightParts = String(right?.version || '').split('.').map(Number);
    for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
      const diff = (leftParts[i] || 0) - (rightParts[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }
  function mergeReleases(localList, remoteList) {
    const byTarget = new Map();
    for (const item of remoteList || []) byTarget.set(`${item.platform}/${item.arch}`, item);
    for (const item of localList || []) {
      const key = `${item.platform}/${item.arch}`;
      const existing = byTarget.get(key);
      if (!existing || compareRelease(item, existing) >= 0) byTarget.set(key, item);
    }
    return [...byTarget.values()];
  }
  function testflightLink() {
    const raw = catalog?.testflightUrl || catalog?.web?.testflightUrl || '';
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' ? parsed.href : '';
    } catch { return ''; }
  }
  function render() {
    const content = document.querySelector('#client-release-content');
    if (!content) return;
    const releases = catalog?.releases || [];
    const installable = ['downloaded', 'manual'].includes(desktopUpdate?.status);
    const tfUrl = testflightLink();
    const tfOfficial = tfUrl ? new URL(tfUrl).hostname === 'testflight.apple.com' : false;
    content.innerHTML = `${desktop ? `<section class="client-update-card"><div><strong>当前桌面客户端 ${escape(desktop.version)}</strong><p role="status">${escape(statusText())}</p></div><div class="client-update-actions"><button type="button" class="primary-button small-button" data-client-action="${installable ? 'install' : 'check'}" ${['checking', 'downloading'].includes(desktopUpdate?.status) ? 'disabled' : ''}>${desktopUpdate?.status === 'manual' ? '下载更新' : desktopUpdate?.status === 'downloaded' ? '重启并更新' : '检查更新'}</button>${installable ? '<button type="button" class="secondary-button small-button" data-client-action="check">重新检查</button>' : ''}</div></section>` : ''}
      ${failure ? `<div class="client-release-error"><p class="form-error" role="alert">${escape(failure)}</p><button type="button" class="secondary-button small-button" data-client-action="reload">重新获取</button></div>` : ''}
      ${!catalog && !failure ? '<p class="client-release-loading" role="status">正在获取客户端版本…</p>' : ''}
      <div class="client-release-list">${['windows', 'macos', 'android'].map(platform => {
        const records = releases.filter(item => item.platform === platform);
        return `<section class="client-release-row"><div class="client-release-heading"><strong>${platformNames[platform]}</strong><small>${platform === 'android' ? '原生应用 · APK' : '桌面客户端'}</small></div><div class="client-release-actions">${records.length ? records.map(item => {
          const main = item.files.find(file => item.downloadUrl === file.url);
          const url = downloadUrl(item);
          const tag = archLabel(platform, item.arch);
          return `<div><span>${escape(item.version)}${tag ? ` · ${escape(tag)}` : ''}${main ? ` · ${size(main.size)}` : ''}</span>${url ? `<a class="secondary-button small-button" href="${escape(url)}" download>下载${platform === 'android' ? ' APK' : ''}</a>` : ''}</div>`;
        }).join('') : '<span class="subtle">尚未发布</span>'}</div></section>`;
      }).join('')}<section class="client-release-row"><div class="client-release-heading"><strong>iOS</strong><small>SwiftUI 原生 · org.lin0.summon</small></div><div class="client-release-actions">${tfUrl
        ? `<div><span>${tfOfficial ? 'TestFlight 公开测试' : 'TestFlight 测试申请'}</span><a class="secondary-button small-button" href="${escape(tfUrl)}" target="_blank" rel="noopener noreferrer">${tfOfficial ? '加入 TestFlight' : '申请测试'}</a></div>`
        : '<span class="subtle">TestFlight 内部测试</span>'}</div></section></div>`;
  }
  function downloadUrl(item) {
    try {
      const url = new URL(item.downloadUrl, location.origin);
      const local = url.origin === 'http://127.0.0.1:8787' && url.pathname.startsWith('/api/releases/');
      const github = url.origin === 'https://github.com' && url.pathname.startsWith(`/${catalog.githubRepository}/releases/download/`);
      return local || github ? url.href : '';
    } catch { return ''; }
  }
  async function localReleases() {
    try {
      const response = await fetch('http://127.0.0.1:8787/api/releases?local=1', { cache: 'no-store', signal: AbortSignal.timeout(1200) });
      if (!response.ok) return [];
      const value = await response.json();
      return value.releases.map(item => ({ ...item, downloadUrl: new URL(item.downloadUrl, response.url).href,
        files: item.files.map(file => ({ ...file, url: new URL(file.url, response.url).href })) }));
    } catch { return []; }
  }
  let releaseEndpoint = '/api/releases';
  async function load(refresh = false) {
    const id = ++requestId;
    failure = ''; render();
    const local = await localReleases();
    try {
      const endpoint = new URL(releaseEndpoint, location.origin);
      if (endpoint.origin !== location.origin || endpoint.pathname !== '/api/releases') throw new Error('发行目录地址无效');
      if (refresh) endpoint.searchParams.set('refresh', '1');
      const response = await fetch(endpoint, { cache: 'no-store' });
      if (!response.ok) throw new Error('下载信息暂时不可用，请稍后重试。');
      const value = await response.json();
      if (id !== requestId) return;
      catalog = { ...value, releases: mergeReleases(local, value.releases) };
      failure = [value.localError, value.githubError].filter(Boolean).join(' · ');
    } catch (error) {
      if (id === requestId) { catalog = { releases: local }; failure = error.message; }
    }
    if (id === requestId) render();
  }
  async function check() {
    const catalogReload = load(true);
    try { desktopUpdate = await window.SummonDesktop.checkForUpdates(); }
    catch { desktopUpdate = { status: 'error' }; }
    emitDesktopUpdate();
    render();
    await catalogReload;
  }
  async function install() {
    await persistClientSession();
    try { if (!await window.SummonDesktop.installUpdate()) toast('请先完成更新包下载。'); }
    catch { toast('更新未能启动，请稍后重试。', true); }
  }
  async function mount(releasesUrl = '/api/releases') {
    releaseEndpoint = releasesUrl;
    render();
    if (window.SummonDesktop) {
      const catalogReload = load(true);
      try {
        setDesktopInfo(await window.SummonDesktop.getInfo());
        render();
        desktopUpdate = await window.SummonDesktop.checkForUpdates();
      } catch {
        if (!desktop) failure = '无法读取桌面更新状态，请重新打开客户端。';
        else desktopUpdate = { status: 'error' };
      }
      emitDesktopUpdate();
      render();
      await catalogReload;
    } else {
      await load(true);
    }
  }
  async function open(releasesUrl = '/api/releases') {
    if (window.SummonOpenSettings) return window.SummonOpenSettings('updates', releasesUrl);
    return mount(releasesUrl);
  }
  window.SummonClients = Object.freeze({
    open,
    mount,
    check,
    install,
    getDesktopUpdate: () => desktopUpdate || desktop?.update || null,
  });
  document.addEventListener('click', event => {
    const action = event.target.closest('[data-client-action]')?.dataset.clientAction;
    if (action === 'reload') load(true);
    if (action === 'check') check();
    if (action === 'install') install();
  });
  if (window.SummonDesktop) {
    window.SummonDesktop.getInfo().then(value => { setDesktopInfo(value); render(); }).catch(err => { console.error('[SummonDesktop] getInfo failed:', err); });
    window.SummonDesktop.onUpdate(value => { desktopUpdate = value; emitDesktopUpdate(); render(); });
    window.SummonDesktop.onOpenUpdates(open);
    window.SummonDesktop.onInstallRequested(install);
  }
})();
