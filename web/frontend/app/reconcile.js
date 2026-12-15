export function parseSingleElement(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '').trim();
  return tpl.content.firstElementChild;
}

export function reconcileKeyedChildren(container, items, { animateNew = false, preserveDetails = false } = {}) {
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
