import { blitToSlot, currentDark, quantizePx, refreshThemeTokens } from './bitmap.js';
import { DEFAULT_VIEW_SPAN, eyeColorFor, mixHex } from './appearance.js';
import { PaperRig, STATES, WORK_SCHEDULE } from './rig.js';
import { blinkTimes, sampleBlink } from './expressions.js';
import { renderFrameToCanvas } from './paint.js';
import { posesMap } from './poses.js';

// ==================== SHARED LIVE ACTOR ENGINE ====================
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let pointerPos = null;
let lastPointerMove = 0;
let windowActive = typeof document !== 'undefined' ? !document.hidden : true;
let rafId = 0;
let lastTickMs = 0;
let sleepTimer = 0;

const actors = new Map(); // actorId -> AvatarActor
const slotKeyIndex = new Map(); // slotKey -> actorId
const slotRecords = new WeakMap(); // span.summon-bot-face -> SlotRecord
const visibleSlots = new Set(); // Set<SlotRecord>

function canRun() {
  return windowActive && !document.hidden && !reducedMotion.matches;
}
function stopLoop() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = 0; }
  lastTickMs = 0;
}

let io = null;
function getObserver() {
  if (io || typeof IntersectionObserver === 'undefined') return io;
  io = new IntersectionObserver(entries => {
    let becameVisible = false;
    for (const entry of entries) {
      const slot = slotRecords.get(entry.target);
      if (!slot) continue;
      if (entry.isIntersecting) {
        slot.rect = entry.boundingClientRect;
        if (!visibleSlots.has(slot)) {
          visibleSlots.add(slot);
          becameVisible = true;
          if (slot.actor) {
            slot.actor.needsDraw = true;
            if (slot.actor.lastCanvas && slot.actor.lastFrame) {
              blitToSlot(slot, slot.actor.lastCanvas, slot.actor.lastFrame, currentDark);
            }
          }
        }
      } else {
        visibleSlots.delete(slot);
      }
    }
    if (becameVisible) scheduleTick();
  }, { root: null, rootMargin: '80px', threshold: 0 });
  return io;
}

class AvatarActor {
  constructor(actorId, appearance, state, identity, viewSpan) {
    this.id = actorId;
    this.appearance = appearance;
    this.rig = new PaperRig(appearance.shape, state, identity || `${appearance.shape}|${appearance.color}`);
    this.requested = state;
    this.viewSpan = viewSpan || DEFAULT_VIEW_SPAN;
    this.time = 0;
    this.seen = performance.now();
    this.lastWallMs = this.seen;
    this.nextWakeAt = 0;
    this.completedUntil = 0;
    this.preview = false;
    this.nextExpression = 0;
    this.workRollAt = state === 'work' ? WORK_SCHEDULE.rollPeriod : 0;
    this.activeGesture = null;
    this.gestureUntil = 0;
    this.lastGesture = null;
    this.followPointer = false;
    this.aiming = false;
    this.tracking = false;
    this.lastAimKey = '';
    this.palette = {};
    this.paletteFrom = {};
    this.paletteTarget = {};
    this.paletteChanged = 0;
    this.paletteSettled = true;
    this.slots = new Set();
    this.slotKeys = new Set();
    this.offscreen = document.createElement('canvas');
    this.offCtx = this.offscreen.getContext('2d');
    this.lastFrame = null;
    this.lastCanvas = this.offscreen;
    this.lastThemeDark = currentDark;
    this.needsDraw = true;
    this.setAppearance(appearance);
  }

  setAppearance(next) {
    if (next.shape !== this.appearance.shape) {
      this.rig.setShape(next.shape, this.time);
      this.needsDraw = true;
    }
    const target = { paint: next.color, back: next.secondary, eyes: eyeColorFor(next.color, next.paper), edge: next.ink };
    if (
      target.paint !== this.paletteTarget.paint ||
      target.back !== this.paletteTarget.back ||
      target.eyes !== this.paletteTarget.eyes ||
      target.edge !== this.paletteTarget.edge
    ) {
      this.paletteFrom = { ...this.palette };
      this.paletteTarget = target;
      this.paletteChanged = this.time;
      const instant = !this.palette.paint || reducedMotion.matches;
      if (instant) this.palette = { ...target };
      this.paletteSettled = instant;
      this.needsDraw = true;
    }
    this.appearance = next;
    if (!this.paletteSettled) this.paintPalette();
  }

  paintPalette() {
    if (this.paletteSettled) return;
    const raw = reducedMotion.matches ? 1 : Math.min(1, (this.time - this.paletteChanged) / 0.42);
    const k = 1 - (1 - raw) ** 3;
    for (const [prop, targetHex] of Object.entries(this.paletteTarget)) {
      const fromHex = this.paletteFrom[prop] || targetHex;
      this.palette[prop] = raw >= 1 ? targetHex : mixHex(fromHex, targetHex, k);
    }
    if (raw >= 1) this.paletteSettled = true;
  }

  clearWorkGesture() {
    this.workRollAt = 0;
    this.activeGesture = null;
    this.gestureUntil = 0;
  }

  pickWorkGesture() {
    let pool = WORK_SCHEDULE.gestures.filter(id => id !== this.lastGesture && posesMap.has(id));
    if (!pool.length) pool = WORK_SCHEDULE.gestures.filter(id => posesMap.has(id));
    if (!pool.length) return null;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.lastGesture = chosen;
    return chosen;
  }

  resetAim() {
    if (!this.aiming) return;
    this.rig.engine.setLook(null, this.time - (reducedMotion.matches ? 0.45 : 0), 0.45);
    for (const slot of this.slots) {
      slot.el.style.removeProperty('--paper-look-x');
      slot.el.style.removeProperty('--paper-look-y');
      slot.el.style.removeProperty('--paper-look-tilt');
    }
    this.aiming = false;
    this.tracking = false;
    this.lastAimKey = '';
    this.needsDraw = true;
  }

  changeMotion(motion, morphOverride = null, clock = null) {
    if (motion !== this.rig.motion && !(pointerPos && this.tracking)) this.resetAim();
    this.rig.setMotion(motion, this.time, morphOverride, clock);
    this.needsDraw = true;
  }

  setMotion(next) {
    if (next === this.requested) return;
    const completed = !reducedMotion.matches && next === 'idle' && (this.requested === 'work' || this.requested === 'think');
    this.requested = next;
    this.clearWorkGesture();
    if (completed) {
      this.completedUntil = this.time + WORK_SCHEDULE.completion.duration;
      this.changeMotion('done', WORK_SCHEDULE.completion.morph);
      return;
    }
    this.completedUntil = 0;
    if (next === 'work') {
      this.workRollAt = this.time + WORK_SCHEDULE.rollPeriod;
      this.changeMotion('work', WORK_SCHEDULE.morph);
    } else {
      this.changeMotion(next);
    }
  }

  syncRequestedFromSlots() {
    let desired = 'idle';
    let anyPreview = false;
    let anyFollow = false;
    for (const slot of this.slots) {
      if (!slot.el.isConnected) continue;
      if (slot.preview) anyPreview = true;
      if (slot.followPointer) anyFollow = true;
      if (slot.requestedState && slot.requestedState !== 'idle') desired = slot.requestedState;
    }
    this.preview = anyPreview;
    this.followPointer = anyFollow;
    this.setMotion(desired);
  }

  greet(intro = false, targetEl = null) {
    if (reducedMotion.matches) return;
    this.changeMotion('expression:heureux');
    this.completedUntil = this.time + 1.8;
    this.nextExpression = this.time + 5;
    this.needsDraw = true;
    if (intro) {
      const el = targetEl || this.slots.values().next().value?.el;
      if (el?.animate) {
        const anim = el.animate(
          [
            { opacity: 0, transform: 'translateY(18px) scale(.08)' },
            { opacity: 1, transform: 'translateY(-5px) scale(1.08)', offset: 0.65 },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 820, delay: 120, easing: 'cubic-bezier(.22,.8,.22,1)', fill: 'both' },
        );
        anim.finished.then(() => anim.cancel()).catch(() => {});
      }
    }
  }

  aim(primarySlot) {
    if (!this.followPointer || reducedMotion.matches) {
      this.resetAim();
      return;
    }
    let rect = primarySlot?.rect;
    if ((!rect || !rect.width) && primarySlot?.el?.isConnected) {
      rect = primarySlot.el.getBoundingClientRect();
      primarySlot.rect = rect;
    }
    if (pointerPos && canRun() && rect && rect.width > 0 && rect.height > 0) {
      const aimKey = `${Math.round(pointerPos.x)},${Math.round(pointerPos.y)},${Math.round(rect.left)},${Math.round(rect.top)}`;
      if (aimKey === this.lastAimKey && this.tracking) return;
      this.lastAimKey = aimKey;
      const tx = Math.tanh((pointerPos.x - rect.left - rect.width * 0.5) / Math.max(180, innerWidth * 0.35));
      const ty = Math.tanh((pointerPos.y - rect.top - rect.height * 0.5) / Math.max(140, innerHeight * 0.35));
      this.rig.engine.setLook({ yaw: tx * 32, pitch: -ty * 25, mix: 1, spin: 0, wander: 0 }, this.time, 0.22);
      for (const slot of this.slots) {
        if (!slot.followPointer) continue;
        slot.el.style.setProperty('--paper-look-x', `${(tx * 1.6).toFixed(2)}px`);
        slot.el.style.setProperty('--paper-look-y', `${(ty * 1.25).toFixed(2)}px`);
        slot.el.style.setProperty('--paper-look-tilt', `${(tx * 4).toFixed(2)}deg`);
      }
      this.aiming = true;
      this.tracking = true;
      this.needsDraw = true;
    } else if (this.tracking) {
      this.rig.engine.holdLook(this.time);
      this.tracking = false;
      this.lastAimKey = '';
    }
  }

  isTransitioning() {
    if (this.rig.motion !== 'idle') return true;
    if (this.completedUntil > 0 && this.time < this.completedUntil) return true;
    if (!this.paletteSettled) return true;
    const eng = this.rig.engine;
    const curMorph = (eng.curMorph ?? posesMap.get(eng.cur)?.morph ?? 0.5) + 0.06;
    if (eng.prev !== null && this.time - eng.tCur < curMorph) return true;
    if (this.time - eng.shapeAt < 0.5 || this.time - eng.exprAt < 0.5 || this.time - eng.lookAt < eng.lookMorph + 0.06) return true;
    return false;
  }

  isActive(now) {
    if (this.isTransitioning()) return true;
    if (this.time - this.rig.engine.blinkAt < 0.24) return true;
    if (sampleBlink(this.time) < 0.999) return true;
    if (this.followPointer && pointerPos && now - lastPointerMove < 700) return true;
    return false;
  }

  nextWakeMs() {
    let waitSec = 4;
    if (this.time > 890) this.time = this.time % 880;
    for (let i = 0; i < blinkTimes.length; i++) {
      if (blinkTimes[i] > this.time) { waitSec = Math.min(waitSec, blinkTimes[i] - this.time); break; }
    }
    if (this.preview && this.requested === 'idle' && this.nextExpression > this.time) {
      waitSec = Math.min(waitSec, this.nextExpression - this.time);
    }
    return Math.max(80, Math.min(5000, Math.round(waitSec * 1000)));
  }

  drawAndBlit(clock, targetSlots) {
    let maxCss = 40;
    for (const slot of targetSlots) {
      if (slot.cssSize > maxCss) maxCss = slot.cssSize;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = quantizePx(Math.ceil(maxCss * 1.5 * dpr));
    if (this.offscreen.width !== px || this.offscreen.height !== px) {
      this.offscreen.width = px;
      this.offscreen.height = px;
    }
    const frame = this.rig.sample(this.time, clock);
    this.lastFrame = frame;
    this.lastThemeDark = currentDark;
    if (this.offCtx) {
      renderFrameToCanvas(this.offCtx, px, this.viewSpan, frame, this.palette, currentDark);
    }
    this.needsDraw = false;
    for (const slot of targetSlots) {
      blitToSlot(slot, this.offscreen, frame, currentDark);
    }
  }

  step(dt, clock, targetSlots) {
    if (this.time > 895 && this.rig.motion === 'idle' && !this.completedUntil) this.time = this.time % 880;
    this.time += dt;
    if (!this.paletteSettled) this.paintPalette();
    if (this.completedUntil && this.time >= this.completedUntil) {
      this.completedUntil = 0;
      this.changeMotion(this.requested, this.requested === 'work' ? WORK_SCHEDULE.morph : null, clock);
    }
    if (this.requested === 'work' && !this.completedUntil) {
      if (this.activeGesture) {
        if (this.time >= this.gestureUntil) {
          this.activeGesture = null;
          this.gestureUntil = 0;
          this.workRollAt = this.time + WORK_SCHEDULE.rollPeriod;
          this.changeMotion('work', WORK_SCHEDULE.morph, clock);
        }
      } else if (this.workRollAt && this.time >= this.workRollAt) {
        if (Math.random() < WORK_SCHEDULE.gestureChance) {
          const gesture = this.pickWorkGesture();
          if (gesture) {
            const dur = STATES[gesture]?.duration || posesMap.get(gesture)?.duration || 1.8;
            this.activeGesture = gesture;
            this.gestureUntil = this.time + dur;
            this.workRollAt = 0;
            this.changeMotion(gesture, WORK_SCHEDULE.morph, clock);
          } else {
            this.workRollAt = this.time + WORK_SCHEDULE.rollPeriod;
          }
        } else {
          this.workRollAt = this.time + WORK_SCHEDULE.rollPeriod;
        }
      }
    }
    if (this.preview && this.requested === 'idle' && !this.completedUntil && this.time >= this.nextExpression) {
      const exprs = ['curieux', 'heureux', 'attentif', 'timide'];
      this.changeMotion('expression:' + exprs[Math.floor(Math.random() * exprs.length)]);
      this.completedUntil = this.time + 1.8;
      this.nextExpression = this.time + 5 + Math.random() * 3;
    }
    this.drawAndBlit(clock, targetSlots);
  }

  dispose() {
    this.offscreen.width = 0;
    this.offscreen.height = 0;
    this.slots.clear();
    for (const k of this.slotKeys) {
      if (slotKeyIndex.get(k) === this.id) slotKeyIndex.delete(k);
    }
    this.slotKeys.clear();
  }
}

// ==================== MAIN ANIMATION LOOP (PER-ACTOR SLEEP, ZERO CONTAGION) ====================
const FRAME_INTERVAL_MS = 1000 / WORK_SCHEDULE.fps;

function collectVisibleSlots(actorId, actor, now) {
  const targetSlots = [];
  let connectedCount = 0;
  for (const slot of actor.slots) {
    if (!slot.el.isConnected) {
      actor.slots.delete(slot);
      if (slot.slotKey) {
        actor.slotKeys.delete(slot.slotKey);
        if (slotKeyIndex.get(slot.slotKey) === actorId) slotKeyIndex.delete(slot.slotKey);
      }
      visibleSlots.delete(slot);
      io?.unobserve(slot.el);
      continue;
    }
    connectedCount++;
    if (visibleSlots.has(slot)) targetSlots.push(slot);
  }
  if (!connectedCount && now - actor.seen > 5000) {
    actor.dispose();
    actors.delete(actorId);
  }
  return targetSlots;
}

function tickLoop(now) {
  rafId = 0;
  if (!canRun() || !actors.size) return;
  if (lastTickMs && now - lastTickMs < FRAME_INTERVAL_MS) {
    rafId = requestAnimationFrame(tickLoop);
    return;
  }
  const baseDt = lastTickMs ? Math.min((now - lastTickMs) / 1000, 0.064) : 0;
  lastTickMs = now;
  const clock = now / 1000;

  let anyActive = false;
  let minWakeDelay = 5000;
  let hasVisibleActors = false;

  for (const [actorId, actor] of actors) {
    const targetSlots = collectVisibleSlots(actorId, actor, now);
    if (!targetSlots.length) continue;
    hasVisibleActors = true;

    if (actor.followPointer || actor.aiming) {
      actor.aim(targetSlots[0]);
    }

    const activeNow = actor.isActive(now);
    const dueWake = actor.nextWakeAt > 0 && now >= actor.nextWakeAt;
    const themeDirty = actor.lastThemeDark !== currentDark;

    if (!activeNow && !dueWake && !actor.needsDraw && !themeDirty) {
      const rem = actor.nextWakeAt > now ? actor.nextWakeAt - now : actor.nextWakeMs();
      if (actor.nextWakeAt <= now) actor.nextWakeAt = now + rem;
      minWakeDelay = Math.min(minWakeDelay, rem);
      continue;
    }

    let stepDt = baseDt;
    if (actor.lastWallMs && now - actor.lastWallMs > 150) {
      stepDt = Math.min((now - actor.lastWallMs) / 1000, 5);
    }
    actor.seen = now;
    actor.lastWallMs = now;
    actor.step(stepDt, clock, targetSlots);

    if (actor.isActive(now)) {
      anyActive = true;
      actor.nextWakeAt = 0;
    } else {
      const waitMs = actor.nextWakeMs();
      actor.nextWakeAt = now + waitMs;
      minWakeDelay = Math.min(minWakeDelay, waitMs);
    }
  }

  if (anyActive) {
    rafId = requestAnimationFrame(tickLoop);
  } else if (hasVisibleActors && canRun()) {
    lastTickMs = 0;
    if (!sleepTimer) {
      sleepTimer = setTimeout(() => { sleepTimer = 0; scheduleTick(); }, Math.max(80, Math.min(5000, Math.round(minWakeDelay))));
    }
  } else {
    lastTickMs = 0;
  }
}

function scheduleTick() {
  if (!canRun() || !actors.size) return;
  if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = 0; }
  if (!rafId) {
    lastTickMs = 0;
    rafId = requestAnimationFrame(tickLoop);
  }
}

// ==================== PUBLIC RENDER / HYDRATE / UPDATE API ====================

function setActive(active) {
  windowActive = Boolean(active);
  if (!windowActive) {
    pointerPos = null;
    stopLoop();
  } else {
    scheduleTick();
  }
}

// ==================== POINTER & LIFECYCLE LISTENERS (TARGETED, ZERO CONTAGION) ====================
function hasVisiblePointerFollower() {
  for (const slot of visibleSlots) {
    if (slot.followPointer && slot.actor && slot.el.isConnected) return true;
  }
  return false;
}

function refreshPointerSlotRects() {
  for (const slot of visibleSlots) {
    if (slot.followPointer && slot.el.isConnected) {
      slot.rect = slot.el.getBoundingClientRect();
    }
  }
}

function clearPointer() {
  pointerPos = null;
  if (hasVisiblePointerFollower() && canRun()) {
    for (const slot of visibleSlots) {
      if (slot.followPointer && slot.actor) slot.actor.needsDraw = true;
    }
    scheduleTick();
  }
}

function installMotionListeners(redrawAllForTheme) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  refreshThemeTokens();

  const themeObs = new MutationObserver(() => {
    const darkNow = document.documentElement.classList.contains('dark');
    if (darkNow !== currentDark) redrawAllForTheme();
  });
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  window.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') { pointerPos = null; return; }
    if (!canRun() || !hasVisiblePointerFollower()) return;
    pointerPos = { x: e.clientX, y: e.clientY };
    lastPointerMove = performance.now();
    for (const slot of visibleSlots) {
      if (slot.followPointer && slot.actor) slot.actor.needsDraw = true;
    }
    scheduleTick();
  }, { passive: true, capture: true });

  window.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') clearPointer(); }, { passive: true });
  document.addEventListener('pointerleave', clearPointer);
  window.addEventListener('pointercancel', clearPointer);
  window.addEventListener('blur', () => { pointerPos = null; });
  window.addEventListener('resize', () => { refreshPointerSlotRects(); }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      windowActive = false;
      pointerPos = null;
      stopLoop();
    } else {
      windowActive = true;
      scheduleTick();
    }
  });

  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      pointerPos = null;
      stopLoop();
      const clock = performance.now() / 1000;
      for (const actor of actors.values()) {
        actor.resetAim();
        const targets = [...actor.slots].filter(s => s.el.isConnected);
        if (targets.length) actor.drawAndBlit(clock, targets);
      }
    } else {
      scheduleTick();
    }
  });
}

export {
  AvatarActor, actors, getObserver, installMotionListeners, io, reducedMotion, scheduleTick,
  setActive, slotKeyIndex, slotRecords, visibleSlots,
};
