import { api, refreshOpenSettingsBody } from './commands.js';
import { $, $$ } from './dom.js';
import { resizeComposer } from './input-size.js';
import { captureChatScroll, restoreChatScroll } from './scroll.js';
import { UI_BUILD, ui } from './state.js';
import { notifyAllCanvasesThemeChanged } from './room-canvas/sandbox-host.js';
import { displayMedia, readViewportUnits, syncMobileViewport } from './viewport.js';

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
export function applyServerUiPreferences(serverPrefs) {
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
export function applyTheme() {
  const dark = isDarkTheme();
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0c10' : '#f8f6f1');
  window.SummonDesktop?.setTheme?.(dark);
  notifyAllCanvasesThemeChanged();
  for (const button of $$('[data-action="set-theme"]')) {
    const active = button.dataset.theme === themePreference;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}
export function setThemePreference(mode) {
  if (!['system', 'light', 'dark'].includes(mode)) return;
  themePreference = mode;
  try { localStorage.setItem(themePreferenceKey, mode); } catch {}
  applyTheme();
  scheduleUiPreferencesSync();
}

export let displayDiagnosticSnapshot = null;

export function captureDisplayDiagnostics() {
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
export function rememberDisplayDiagnostics() { displayDiagnosticSnapshot = captureDisplayDiagnostics(); }
// Apply local preferences immediately and sync them with the host through /api/ui-preferences.
const displayPreferenceKey = 'summon:display-preferences:v4';
export const displayDefaults = { desktop: { zoom: 100, font: 100 }, mobile: { zoom: 100, font: 100 } };
const displayBaseZoom = { desktop: 1, mobile: 1 };
export function normalizeDisplayPreferences(value) {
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

export let displayPreferences = readDisplayPreferences();
let displaySaved = true;
export const displayMode = () => window.SummonDesktop || !displayMedia.matches ? 'desktop' : 'mobile';
export function applyDisplayPreferences() {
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
export function changeDisplayPreference(key, value) {
  const mode = displayMode();
  displayPreferences = normalizeDisplayPreferences({ ...displayPreferences, [mode]: { ...displayPreferences[mode], [key]: value } });
  try { localStorage.setItem(displayPreferenceKey, JSON.stringify(displayPreferences)); displaySaved = true; }
  catch { displaySaved = false; }
  applyDisplayPreferences();
  scheduleUiPreferencesSync();
}
export function syncDisplaySettingsControls() {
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

export function installAppearance() {
  systemDarkMedia.addEventListener('change', () => { if (themePreference === 'system') applyTheme(); });
  applyTheme();
  displayMedia.addEventListener('change', applyDisplayPreferences);
  window.addEventListener('storage', event => { if (event.key === displayPreferenceKey || event.key === null) { displayPreferences = readDisplayPreferences(); displaySaved = true; applyDisplayPreferences(); } });
}
