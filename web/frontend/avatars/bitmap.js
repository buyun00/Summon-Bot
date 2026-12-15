import { eyeColorFor } from './appearance.js';
import { PaperRig } from './rig.js';
import { deg2rad } from './expressions.js';
import { renderFrameToCanvas } from './paint.js';

// ==================== THEME + GROUP RING CACHE (ZERO PER-FRAME getComputedStyle) ====================
let currentDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
let ringColors = { base: '#f1eee7', active: '#e4e0d6', pill: '#fffdf8' };
function refreshThemeTokens() {
  if (typeof document === 'undefined') return;
  currentDark = document.documentElement.classList.contains('dark');
  try {
    const cs = getComputedStyle(document.documentElement);
    ringColors = {
      base: cs.getPropertyValue('--group-ring').trim() || (currentDark ? '#12141a' : '#f1eee7'),
      active: cs.getPropertyValue('--group-ring-active').trim() || (currentDark ? '#252832' : '#e4e0d6'),
      pill: cs.getPropertyValue('--group-ring-pill').trim() || (currentDark ? '#1b1e28' : '#fffdf8'),
    };
  } catch {}
}

function detectRingKind(el) {
  if (!el.closest('.group-face')) return '';
  if (el.closest('.chat-title-pill')) return 'pill';
  if (el.closest('.group-tile.selected')) return 'active';
  return 'base';
}

function quantizePx(px) {
  if (px <= 64) return 64;
  if (px <= 96) return 96;
  if (px <= 128) return 128;
  if (px <= 192) return 192;
  if (px <= 256) return 256;
  return 320;
}

function blitToSlot(slot, srcCanvas, frame, isDark) {
  const canvas = slot.canvas;
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetPx = Math.max(24, Math.min(320, Math.round(slot.cssSize * 1.5 * dpr)));
  if (canvas.width !== targetPx || canvas.height !== targetPx) {
    canvas.width = targetPx;
    canvas.height = targetPx;
  }
  const ctx = slot.ctx || (slot.ctx = canvas.getContext('2d'));
  if (!ctx) return;
  ctx.clearRect(0, 0, targetPx, targetPx);

  if (slot.ringKind && frame?.bodyPath2D && frame.bodyAlpha > 0.005) {
    const ringColor = ringColors[slot.ringKind] || ringColors.base;
    const unitScale = targetPx / (slot.viewSpan * 1.5);
    const strokeCss = Math.min(8, Math.max(3, slot.cssSize * 0.28));
    ctx.save();
    ctx.translate(targetPx * 0.5, targetPx * 0.5);
    ctx.scale(unitScale, unitScale);
    ctx.globalAlpha = frame.bodyAlpha;
    ctx.fillStyle = ringColor;
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = (strokeCss * dpr) / unitScale;
    ctx.lineJoin = 'round';
    if (!isDark) {
      ctx.save();
      ctx.translate(4.5, 5.5);
      ctx.rotate(deg2rad(-3));
      ctx.fill(frame.bodyPath2D);
      ctx.stroke(frame.bodyPath2D);
      ctx.restore();
    }
    ctx.fill(frame.bodyPath2D);
    ctx.stroke(frame.bodyPath2D);
    ctx.restore();
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, 0, 0, targetPx, targetPx);
}

// ==================== STATIC BITMAP CACHE (SHARED ACROSS ALL IDLE SLOTS) ====================
const staticBitmapCache = new Map();
function getStaticBitmap(appearance, state, isDark, bucketPx, viewSpan) {
  const key = `${appearance.shape}|${appearance.color}|${appearance.secondary}|${appearance.ink}|${appearance.paper}|${state}|${isDark ? 1 : 0}|${bucketPx}|${viewSpan}`;
  let entry = staticBitmapCache.get(key);
  if (entry) return entry;
  const rig = new PaperRig(appearance.shape, state, `${appearance.shape}|${appearance.color}`);
  const frame = rig.sample(0, 0);
  const palette = {
    paint: appearance.color,
    back: appearance.secondary,
    eyes: eyeColorFor(appearance.color, appearance.paper),
    edge: appearance.ink,
  };
  const canvas = document.createElement('canvas');
  canvas.width = bucketPx;
  canvas.height = bucketPx;
  const ctx = canvas.getContext('2d');
  if (ctx) renderFrameToCanvas(ctx, bucketPx, viewSpan, frame, palette, isDark);
  entry = { canvas, frame };
  if (staticBitmapCache.size >= 160) {
    const firstKey = staticBitmapCache.keys().next().value;
    if (firstKey !== undefined) {
      const old = staticBitmapCache.get(firstKey);
      if (old?.canvas) old.canvas.width = old.canvas.height = 0;
      staticBitmapCache.delete(firstKey);
    }
  }
  staticBitmapCache.set(key, entry);
  return entry;
}

export {
  blitToSlot, currentDark, detectRingKind, getStaticBitmap, quantizePx, refreshThemeTokens,
  staticBitmapCache,
};
