import { $ } from './dom.js';
import { persistClientSession } from './session.js';
import { syncBotActivityDock } from './work-band.js';

// Use the visible phone viewport without replacing controls or interrupting IME input.

let viewportFrame = 0;
function queueViewportSync() {
  if (!displayMedia.matches) return;
  cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(syncMobileViewport);
}

export function readViewportUnits() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;top:0;width:0;height:100vh;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const units = { vh: style.height, safeTop: style.paddingTop, safeBottom: style.paddingBottom };
  probe.style.height = '100dvh'; units.dvh = getComputedStyle(probe).height; probe.remove();
  return units;
}

export const displayMedia = matchMedia('(max-width:640px) and (pointer:coarse)');

export function syncMobileViewport() {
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

export function installViewport() {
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
  document.addEventListener('focusin', queueViewportSync);
  document.addEventListener('focusout', () => {
    queueViewportSync();
    // iOS reports intermediate sizes during its keyboard dismissal animation.
    setTimeout(queueViewportSync, 120); setTimeout(queueViewportSync, 350);
  });
  window.addEventListener('pagehide', () => { persistClientSession(); });
  syncMobileViewport();
}
