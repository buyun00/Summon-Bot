import {
  blitToSlot, currentDark, detectRingKind, getStaticBitmap, quantizePx, refreshThemeTokens,
  staticBitmapCache,
} from './avatars/bitmap.js';
import { DEFAULT_VIEW_SPAN, defaults, normalize, shapes, templates } from './avatars/appearance.js';
import { STATES } from './avatars/rig.js';
import {
  AvatarActor, actors, getObserver, installMotionListeners, io, reducedMotion, scheduleTick,
  setActive, slotKeyIndex, slotRecords, visibleSlots,
} from './avatars/motion.js';

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function render(config = {}, size = 40, options = {}) {
  const r = normalize(config);
  const px = Math.max(8, Math.min(512, Number(size) || 40));
  if (r.image) {
    return `<img class="summon-bot-face" src="${r.image}" width="${px}" height="${px}" alt="" style="object-fit:cover;border-radius:22%;flex:none">`;
  }
  const state = options.state || 'idle';
  const isStatic = !(!options.static && options.key);
  const viewSpan = Number(options.viewSpan) > 0 ? Number(options.viewSpan) : DEFAULT_VIEW_SPAN;
  const avatarJson = escAttr(JSON.stringify(r));
  return `<span class="summon-bot-face" aria-hidden="true" data-paper-avatar="${avatarJson}" data-avatar-key="${escAttr(options.key || '')}" data-paper-identity="${escAttr(options.identity || '')}" data-paper-state="${escAttr(state)}" data-paper-static="${isStatic}" data-paper-preview="${Boolean(options.preview)}" data-paper-intro="${Boolean(options.intro)}" data-paper-follow-pointer="${Boolean(options.followPointer)}" data-paper-size="${px}"${viewSpan !== DEFAULT_VIEW_SPAN ? ` data-paper-view-span="${viewSpan}"` : ''} style="width:${px}px;height:${px}px"><canvas class="summon-bot-canvas" aria-hidden="true"></canvas></span>`;
}

function paintStaticSlot(slot, appearance, state, viewSpan, ringKind, cssSize) {
  const { el: node, canvas } = slot;
  // Detach from any previous live actor
  if (slot.actor) {
    const prevActor = slot.actor;
    prevActor.slots.delete(slot);
    if (slot.slotKey) {
      prevActor.slotKeys.delete(slot.slotKey);
      if (slotKeyIndex.get(slot.slotKey) === prevActor.id) slotKeyIndex.delete(slot.slotKey);
    }
    slot.actor = null;
    visibleSlots.delete(slot);
    io?.unobserve(node);
  }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const bucketPx = quantizePx(Math.ceil(cssSize * 1.5 * dpr));
  const sig = `${appearance.shape}|${appearance.color}|${appearance.secondary}|${appearance.ink}|${appearance.paper}|${state}|${currentDark ? 1 : 0}|${bucketPx}|${viewSpan}|${ringKind}|${cssSize}`;
  if (slot.staticSig === sig && canvas.width > 0) return;
  slot.staticSig = sig;
  const bmp = getStaticBitmap(appearance, state, currentDark, bucketPx, viewSpan);
  blitToSlot(slot, bmp.canvas, bmp.frame, currentDark);
}

function resolveSlot(node, canvas, cssSize, viewSpan, ringKind) {
  let ringChanged = false;
  let slot = slotRecords.get(node);
  if (!slot) {
    slot = { el: node, canvas, ctx: null, cssSize, viewSpan, ringKind, actor: null, rect: null, staticSig: '' };
    slotRecords.set(node, slot);
  } else {
    ringChanged = slot.ringKind !== ringKind || slot.cssSize !== cssSize;
    slot.canvas = canvas;
    slot.cssSize = cssSize;
    slot.viewSpan = viewSpan;
    slot.ringKind = ringKind;
  }
  return { slot, ringChanged };
}

function attachSlot(node, now) {
  let appearance;
  try { appearance = normalize(JSON.parse(node.dataset.paperAvatar || '{}')); } catch { return; }
  let canvas = node.firstElementChild;
  if (!canvas || canvas.tagName !== 'CANVAS') {
    canvas = document.createElement('canvas');
    canvas.className = 'summon-bot-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    node.replaceChildren(canvas);
  }

  const cssSize = Math.max(8, Math.min(512, Number(node.dataset.paperSize) || parseFloat(node.style.width) || 40));
  const viewSpan = Number(node.dataset.paperViewSpan) > 0 ? Number(node.dataset.paperViewSpan) : DEFAULT_VIEW_SPAN;
  const isStatic = node.dataset.paperStatic === 'true';
  const slotKey = node.dataset.avatarKey || '';
  const identity = node.dataset.paperIdentity || '';
  const state = node.dataset.paperState || 'idle';
  const preview = node.dataset.paperPreview === 'true';
  const intro = node.dataset.paperIntro === 'true';
  const followPointer = node.dataset.paperFollowPointer === 'true';
  const ringKind = detectRingKind(node);

  const { slot, ringChanged } = resolveSlot(node, canvas, cssSize, viewSpan, ringKind);

  if (isStatic || !slotKey) {
    return paintStaticSlot(slot, appearance, state, viewSpan, ringKind, cssSize);
  }

  slot.staticSig = '';
  slot.slotKey = slotKey;
  slot.requestedState = state;
  slot.preview = preview;
  slot.followPointer = followPointer;

  // Shared actor for regular bot slots; dedicated actor for preview / followPointer / intro / non-bot slots
  const isShared = Boolean(identity && !preview && !followPointer && !intro);
  const actorId = isShared ? `shared:${identity}|${viewSpan}` : `slot:${slotKey}`;

  if (slot.actor && slot.actor.id !== actorId) {
    slot.actor.slots.delete(slot);
    slot.actor = null;
  }

  let actor = actors.get(actorId);
  const isNew = !actor;
  if (!actor) {
    actor = new AvatarActor(actorId, appearance, state, identity || slotKey, viewSpan);
    actors.set(actorId, actor);
  } else if (identity) {
    actor.rig.setSeed(identity);
  }

  slot.actor = actor;
  actor.slots.add(slot);
  actor.slotKeys.add(slotKey);
  slotKeyIndex.set(slotKey, actorId);
  actor.setAppearance(appearance);
  actor.syncRequestedFromSlots();
  actor.seen = now;
  actor.lastWallMs = now;

  const obs = getObserver();
  if (obs) {
    obs.observe(node);
  } else {
    visibleSlots.add(slot);
  }

  if (ringChanged) actor.needsDraw = true;
  // Immediate first paint so the slot is never blank before IntersectionObserver fires
  if (isNew || actor.needsDraw || canvas.width === 0 || reducedMotion.matches) {
    actor.drawAndBlit(now / 1000, [slot]);
  } else if (actor.lastFrame && actor.lastCanvas) {
    blitToSlot(slot, actor.lastCanvas, actor.lastFrame, currentDark);
  }

  if (isNew && intro) actor.greet(true, node);
}

function hydrate(root = document) {
  if (!root) return;
  const now = performance.now();
  const list = [];
  if (root.matches?.('[data-paper-avatar]')) list.push(root);
  if (root.querySelectorAll) {
    for (const el of root.querySelectorAll('[data-paper-avatar]')) list.push(el);
  }
  for (const node of list) {
    if (node.tagName === 'IMG') continue;
    attachSlot(node, now);
  }
  scheduleTick();
}

function update(elOrRoot, config, options = {}) {
  const node = elOrRoot?.matches?.('[data-paper-avatar]') ? elOrRoot : elOrRoot?.querySelector?.('[data-paper-avatar]');
  if (!node || node.tagName === 'IMG') return false;
  const r = normalize(config);
  if (r.image) return false;
  node.dataset.paperAvatar = JSON.stringify(r);
  if (options.state !== undefined) node.dataset.paperState = options.state || 'idle';
  if (options.key !== undefined) node.dataset.avatarKey = options.key || '';
  if (options.identity !== undefined) node.dataset.paperIdentity = options.identity || '';
  if (options.static !== undefined) node.dataset.paperStatic = String(Boolean(options.static));
  if (options.preview !== undefined) node.dataset.paperPreview = String(Boolean(options.preview));
  if (options.followPointer !== undefined) node.dataset.paperFollowPointer = String(Boolean(options.followPointer));
  if (options.size !== undefined) {
    const px = Math.max(8, Math.min(512, Number(options.size) || 40));
    node.dataset.paperSize = String(px);
    node.style.width = `${px}px`;
    node.style.height = `${px}px`;
  }
  if (options.viewSpan !== undefined) node.dataset.paperViewSpan = String(options.viewSpan);
  attachSlot(node, performance.now());
  scheduleTick();
  return true;
}

function greet(root) {
  if (!root) return;
  const nodes = root.matches?.('[data-avatar-key]') ? [root] : [...root.querySelectorAll('[data-avatar-key]')];
  for (const node of nodes) {
    const key = node.dataset.avatarKey || '';
    const actorId = slotKeyIndex.get(key);
    const actor = actorId ? actors.get(actorId) : null;
    actor?.greet(false, node);
  }
  scheduleTick();
}

function release(key) {
  if (!key) return;
  const actorId = slotKeyIndex.get(key);
  slotKeyIndex.delete(key);
  if (!actorId) return;
  const actor = actors.get(actorId);
  if (!actor) return;
  actor.slotKeys.delete(key);
  for (const slot of actor.slots) {
    if (slot.slotKey === key) {
      actor.slots.delete(slot);
      visibleSlots.delete(slot);
      io?.unobserve(slot.el);
    }
  }
  if (!actor.slots.size) {
    actor.dispose();
    actors.delete(actorId);
  }
}

function hasKey(key) {
  if (!key) return false;
  const actorId = slotKeyIndex.get(key);
  if (!actorId) return false;
  const actor = actors.get(actorId);
  if (!actor) return false;
  return actor.requested !== 'idle' || actor.isTransitioning();
}

function redrawAllForTheme() {
  refreshThemeTokens();
  staticBitmapCache.clear();
  const now = performance.now();
  for (const actor of actors.values()) {
    actor.needsDraw = true;
    actor.lastThemeDark = currentDark;
  }
  if (typeof document !== 'undefined') {
    for (const node of document.querySelectorAll('.summon-bot-face[data-paper-avatar]')) {
      attachSlot(node, now);
    }
  }
  scheduleTick();
}

installMotionListeners(redrawAllForTheme);

Object.assign(window, {
  SummonAvatars: Object.freeze({
    shapes,
    colors: templates.map(item => item.color),
    templates,
    normalize,
    defaults,
    render,
    hydrate,
    update,
    greet,
    release,
    has: hasKey,
    setActive,
    capture() {},
    states: Object.keys(STATES),
  }),
});
