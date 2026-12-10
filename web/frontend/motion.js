/* Targeted UI transitions for persistent keyed DOM nodes. */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const ease = 'cubic-bezier(.22,.8,.22,1)';
  const rings = new Map();
  const dialogRuns = new WeakMap();
  const phone = matchMedia('(max-width:820px)');
  let navigationRun, navigationKey, press, sheetDrag;

  const currentZoom = () => {
    const raw = parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom'));
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  };
  const rect = element => {
    const r = element.getBoundingClientRect();
    const zoom = currentZoom();
    return zoom === 1
      ? { x: r.x, y: r.y, width: r.width, height: r.height }
      : { x: r.x / zoom, y: r.y / zoom, width: r.width / zoom, height: r.height / zoom };
  };
  const animate = (element, frames, duration = 240, options = {}) => {
    if (!element || reduced.matches || !element.animate) return null;
    const animation = element.animate(frames, { duration, easing: ease, fill: 'both', ...options });
    animation.finished.then(() => animation.cancel()).catch(() => {});
    return animation;
  };

  function animateEnter(node, distance = 12, duration = 260) {
    return animate(node, [{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'none' }], duration);
  }

  function animateMenuIn(menu) {
    if (!menu || reduced.matches) return;
    animate(menu, [{ opacity: 0, transform: 'translateY(8px) scale(.86)' }, { opacity: 1, transform: 'scale(1.015)', offset: 0.78 }, { opacity: 1, transform: 'none' }], 300);
    [...menu.querySelectorAll(':scope > button')].forEach((button, index) => {
      animate(button, [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], 180, { delay: 35 + Math.min(index, 6) * 16 });
    });
  }

  function animatePanelIn(panel) {
    if (!panel || reduced.matches) return;
    const width = rect(panel).width;
    const overlay = getComputedStyle(panel).position === 'absolute';
    const inner = panel.querySelector('.detail-panel-inner');
    if (inner) inner.style.width = `${width}px`;
    panel.style.overflow = 'hidden';
    const animation = overlay
      ? animate(panel, [{ opacity: 0.5, transform: 'translateX(45px)' }, { opacity: 1, transform: 'none' }], 300)
      : animate(panel, [{ width: '0px', opacity: 0.35 }, { width: `${width}px`, opacity: 1 }], 300);
    const done = () => { panel.style.overflow = ''; if (inner) inner.style.width = ''; };
    if (animation) animation.finished.then(done).catch(done);
    else done();
  }

  function animatePanelOut(panel) {
    if (!panel || !panel.isConnected) return;
    if (reduced.matches) { panel.remove(); return; }
    const width = rect(panel).width;
    const overlay = getComputedStyle(panel).position === 'absolute';
    const inner = panel.querySelector('.detail-panel-inner');
    if (inner) inner.style.width = `${width}px`;
    panel.inert = true;
    panel.setAttribute('aria-hidden', 'true');
    panel.style.overflow = 'hidden';
    panel.style.pointerEvents = 'none';
    const animation = overlay
      ? animate(panel, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(35px)' }], 240)
      : animate(panel, [{ width: `${width}px`, opacity: 1 }, { width: '0px', opacity: 0 }], 260);
    if (animation) animation.finished.then(() => panel.remove()).catch(() => panel.remove());
    else panel.remove();
  }

  function captureNavigation(next) {
    const shell = document.querySelector('.app-shell');
    const previous = navigationKey ?? (shell.classList.contains('mobile-room') ? document.querySelector('#main-content')?.dataset.viewKey : 'list');
    navigationKey = next;
    if (previous === next || !previous || reduced.matches) return null;
    navigationRun?.();
    return { previous, next, mobile: phone.matches };
  }

  function finishNavigation(snapshot) {
    if (!snapshot || reduced.matches) return;
    const { mobile, next } = snapshot, back = next === 'list';
    const target = document.querySelector(mobile ? (back ? '.contact-sidebar' : '.workspace') : '.main-content');
    if (!target) return;
    const distance = mobile ? Math.min(360, target.clientWidth || 320) : 18, duration = mobile ? 320 : 210;
    const incoming = animate(target, [{ transform: `translateX(${back ? -distance * 0.24 : distance}px)`, opacity: mobile ? 1 : 0.45 }, { transform: 'none', opacity: 1 }], duration);
    const cleanup = () => { incoming?.cancel(); if (navigationRun === cleanup) navigationRun = null; };
    navigationRun = cleanup;
    if (incoming) incoming.finished.then(cleanup).catch(cleanup);
  }

  function captureSelection(root) {
    const selection = new Map();
    if (!root || reduced.matches) return { rootKey: root?.id || 'document', selection };
    const rootKey = root.id || 'document';
    for (const selector of ['.shape-choice.selected', '.color-choice.selected', '.avatar-palettes button[aria-pressed="true"]']) {
      const selected = root.querySelector(selector);
      if (!selected) continue;
      const key = `${rootKey}:${selector}`, active = rings.get(key);
      selection.set(selector, {
        rect: active?.node?.isConnected ? rect(active.node) : rect(selected),
        radius: getComputedStyle(selected).borderRadius,
        value: selected.dataset.shape || selected.dataset.color || selected.dataset.template,
        remaining: active?.node?.isConnected ? Math.max(0, active.until - performance.now()) : 0,
      });
    }
    return { rootKey, selection };
  }

  function moveSelection(root, before) {
    window.SummonAvatars?.hydrate?.(root);
    if (!root || !before?.selection?.size || reduced.matches) return;
    for (const [selector, previous] of before.selection) {
      const selected = root.querySelector(selector);
      if (!selected) continue;
      const sameValue = previous.value === (selected.dataset.shape || selected.dataset.color || selected.dataset.template);
      if (sameValue && !previous.remaining) continue;
      const key = `${before.rootKey}:${selector}`, old = rings.get(key);
      old?.animation?.cancel();
      old?.node?.remove();
      const target = rect(selected);
      if (!target.width) continue;
      const node = document.createElement('div');
      const host = selected.closest('.avatar-picker') || root;
      node.className = 'motion-selection-ring';
      const hostRect = rect(host);
      host.style.position = 'relative';
      Object.assign(node.style, {
        position: 'absolute',
        left: `${target.x - hostRect.x + host.scrollLeft}px`,
        top: `${target.y - hostRect.y + host.scrollTop}px`,
        width: `${target.width}px`,
        height: `${target.height}px`,
        borderRadius: previous.radius,
      });
      selected.classList.add('motion-selection-target');
      host.append(node);
      const duration = sameValue ? previous.remaining : 260;
      const animation = animate(node, [{ transform: `translate(${previous.rect.x - target.x}px,${previous.rect.y - target.y}px) scale(${previous.rect.width / target.width})` }, { transform: 'none' }], duration);
      const entry = { node, animation, until: performance.now() + duration };
      rings.set(key, entry);
      const finish = () => { node.remove(); selected.classList.remove('motion-selection-target'); if (rings.get(key) === entry) rings.delete(key); };
      if (animation) animation.finished.then(finish).catch(finish); else finish();
    }
  }

  function openDialog(dialog) {
    const old = dialogRuns.get(dialog); old?.animation?.cancel();
    dialog.classList.remove('motion-closing');
    if (!dialog.open) dialog.showModal();
    window.SummonAvatars?.hydrate?.(dialog);
    dialog.classList.add('motion-opening');
    const animation = animate(dialog, [{ opacity: phone.matches ? 1 : 0, transform: phone.matches ? 'translateY(105%)' : 'translateY(32px) scale(.96)' }, { opacity: 1, transform: 'translateY(-3px) scale(1.003)', offset: 0.84 }, { opacity: 1, transform: 'none' }], phone.matches ? 480 : 390);
    const entry = { animation }; dialogRuns.set(dialog, entry);
    const finish = () => { if (dialogRuns.get(dialog) === entry) { dialog.classList.remove('motion-opening'); dialogRuns.delete(dialog); animation?.cancel(); } };
    if (animation) animation.finished.then(finish).catch(() => {}); else finish();
  }

  async function closeDialog(dialog) {
    if (!dialog.open) return;
    const old = dialogRuns.get(dialog); old?.animation?.cancel(); dialog.classList.remove('motion-opening'); dialog.classList.add('motion-closing');
    const start = getComputedStyle(dialog).transform;
    dialog.style.transform = '';
    const animation = animate(dialog, [{ opacity: 1, transform: start }, { opacity: phone.matches ? 1 : 0, transform: phone.matches ? 'translateY(110%)' : 'translateY(28px) scale(.975)' }], 300);
    const entry = { animation }; dialogRuns.set(dialog, entry);
    try { if (animation) await animation.finished; } catch { return; }
    if (dialogRuns.get(dialog) !== entry) return;
    dialog.close(); animation?.cancel(); dialog.classList.remove('motion-closing'); dialogRuns.delete(dialog);
  }

  function releasePress() {
    if (!press) return;
    const { node, animation } = press; press = null;
    const scale = getComputedStyle(node).scale; animation?.cancel();
    animate(node, [{ scale }, { scale: '1.025', offset: 0.65 }, { scale: '1' }], 240);
  }

  document.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const handle = event.target.closest('.modal-header');
    if (phone.matches && handle && !event.target.closest('button,input') && handle.closest('dialog')?.open) {
      const dialog = handle.closest('dialog'); dialogRuns.get(dialog)?.animation?.cancel();
      sheetDrag = { dialog, handle, id: event.pointerId, y: event.clientY, start: performance.now(), dy: 0 };
      handle.setPointerCapture(event.pointerId); return;
    }
    const node = event.target.closest('button,summary');
    if (!node || node.disabled || reduced.matches) return;
    if (node.matches('.composer-work-band,.cwb-main,.message-attachment-open,.prompt-option,[data-no-press-scale]')) return;
    releasePress();
    const scale = node.matches('.contact-row,.group-tile,summary,.context-menu button') ? '.975' : '.9';
    const animation = node.animate([{ scale: '1' }, { scale }], { duration: 100, easing: 'ease-out', fill: 'forwards' });
    press = { node, animation, x: event.clientX, y: event.clientY };
  }, { passive: true });

  document.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 9) releasePress();
    if (!sheetDrag || sheetDrag.id !== event.pointerId) return;
    const dy = event.clientY - sheetDrag.y; sheetDrag.dy = Math.max(0, dy);
    sheetDrag.dialog.style.transform = `translateY(${dy > 0 ? dy : dy * 0.15}px)`;
  }, { passive: true });

  function endPointer(event) {
    releasePress();
    if (!sheetDrag || sheetDrag.id !== event.pointerId) return;
    const { dialog, dy, start } = sheetDrag; sheetDrag = null;
    if (event.type !== 'pointercancel' && (dy > 100 || (dy > 35 && dy / (performance.now() - start) > 0.55))) void closeDialog(dialog);
    else { const transform = getComputedStyle(dialog).transform; dialog.style.transform = ''; animate(dialog, [{ transform }, { transform: 'none' }], 320); }
  }

  document.addEventListener('pointerup', endPointer, { passive: true });
  document.addEventListener('pointercancel', endPointer, { passive: true });
  window.addEventListener('blur', releasePress);

  reduced.addEventListener('change', () => {
    if (!reduced.matches) return;
    for (const animation of document.getAnimations()) { try { animation.finish(); } catch { animation.cancel(); } }
    for (const entry of rings.values()) entry.node.remove();
    rings.clear();
  });

  window.SummonMotion = {
    capture: captureSelection,
    hydrate: moveSelection,
    animate,
    animateEnter,
    animateMenuIn,
    animatePanelIn,
    animatePanelOut,
    openDialog,
    closeDialog,
    captureNavigation,
    finishNavigation,
  };
})();
