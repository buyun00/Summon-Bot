import { TAU, glassForColor } from './appearance.js';
import { deg2rad, mulberry32 } from './expressions.js';

// ==================== SHARED 2D CANVAS RENDERER ====================
let grainCanvas = null;
const grainPatternCache = new WeakMap();
function getPaperGrainPattern(ctx) {
  let pat = grainPatternCache.get(ctx);
  if (pat !== undefined) return pat;
  if (!grainCanvas && typeof document !== 'undefined') {
    try {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 64;
      const gctx = cv.getContext('2d');
      if (gctx) {
        const img = gctx.createImageData(64, 64), data = img.data, rnd = mulberry32(12);
        for (let i = 0; i < data.length; i += 4) {
          const v = rnd();
          const shade = v > 0.5 ? 255 : 24;
          const alpha = Math.round(Math.abs(v - 0.5) * 2 * 180);
          data[i] = shade; data[i + 1] = shade; data[i + 2] = shade; data[i + 3] = alpha;
        }
        gctx.putImageData(img, 0, 0);
        grainCanvas = cv;
      }
    } catch {}
  }
  pat = grainCanvas ? ctx.createPattern(grainCanvas, 'repeat') : null;
  grainPatternCache.set(ctx, pat);
  return pat;
}

function fillRoundedPill(ctx, w, h) {
  const hw = w * 0.5, hh = h * 0.5, r = Math.min(hw, hh);
  ctx.beginPath();
  ctx.moveTo(-hw + r, -hh);
  ctx.lineTo(hw - r, -hh);
  ctx.arcTo(hw, -hh, hw, -hh + r, r);
  ctx.lineTo(hw, hh - r);
  ctx.arcTo(hw, hh, hw - r, hh, r);
  ctx.lineTo(-hw + r, hh);
  ctx.arcTo(-hw, hh, -hw, hh - r, r);
  ctx.lineTo(-hw, -hh + r);
  ctx.arcTo(-hw, -hh, -hw + r, -hh, r);
  ctx.closePath();
  ctx.fill();
}

function strokeArcs(ctx, arcs, key, strokeColor) {
  if (!arcs.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = strokeColor;
  for (const item of arcs) {
    const segs = item[key];
    if (!segs || !segs.length) continue;
    ctx.globalAlpha = item.opacity * 0.8;
    ctx.lineWidth = item.width;
    ctx.beginPath();
    for (const pts of segs) {
      if (pts.length < 4) continue;
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawDots(ctx, dots, fillColor, inkColor, isDark) {
  if (!dots.length) return;
  ctx.save();
  for (const dot of dots) {
    ctx.save();
    ctx.globalAlpha = dot.opacity;
    ctx.fillStyle = dot.color || fillColor;
    if (dot.path2d) {
      ctx.translate(dot.x, dot.y);
      if (dot.rot) ctx.rotate(deg2rad(dot.rot));
      ctx.fill(dot.path2d);
      if (!isDark) {
        ctx.globalAlpha = dot.opacity * 0.12;
        ctx.strokeStyle = inkColor;
        ctx.lineWidth = 0.5;
        ctx.stroke(dot.path2d);
      }
    } else {
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.r, 0, TAU);
      ctx.fill();
      if (!isDark) {
        ctx.globalAlpha = dot.opacity * 0.12;
        ctx.strokeStyle = inkColor;
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.restore();
}

function paintBody(ctx, frame, palette, isDark, glass) {
  ctx.save();
  ctx.globalAlpha = frame.bodyAlpha;

  if (!isDark) {
    ctx.save();
    ctx.translate(4.5, 5.5);
    ctx.rotate(deg2rad(-3));
    ctx.fillStyle = palette.back;
    ctx.fill(frame.bodyPath2D);
    ctx.strokeStyle = '#CFC4AB';
    ctx.lineWidth = 0.65;
    ctx.stroke(frame.bodyPath2D);
    ctx.restore();
  }

  ctx.save();
  ctx.clip(frame.bodyPath2D);
  if (isDark) {
    const grad = ctx.createLinearGradient(0, -100, 0, 100);
    grad.addColorStop(0, glass.top);
    grad.addColorStop(1, glass.bottom);
    ctx.fillStyle = grad;
    ctx.fill(frame.bodyPath2D);
  } else {
    ctx.fillStyle = palette.paint;
    ctx.fill(frame.bodyPath2D);
    const pat = getPaperGrainPattern(ctx);
    if (pat) {
      ctx.save();
      ctx.globalAlpha = frame.bodyAlpha * 0.16;
      ctx.fillStyle = pat;
      ctx.fillRect(-158, -158, 316, 316);
      ctx.restore();
    }
  }

  if (frame.eyes.length) {
    ctx.fillStyle = isDark ? '#ffffff' : palette.eyes;
    for (const eye of frame.eyes) {
      ctx.save();
      ctx.globalAlpha = frame.bodyAlpha * eye.alpha;
      ctx.transform(eye.a, eye.b, eye.c, eye.d, eye.tx, eye.ty);
      fillRoundedPill(ctx, eye.w, eye.h);
      ctx.restore();
    }
  }
  ctx.restore();

  if (isDark) {
    ctx.strokeStyle = glass.edge;
    ctx.lineWidth = 2;
    ctx.stroke(frame.bodyPath2D);
  } else {
    ctx.save();
    ctx.globalAlpha = frame.bodyAlpha * 0.16;
    ctx.strokeStyle = palette.edge;
    ctx.lineWidth = 0.75;
    ctx.stroke(frame.bodyPath2D);
    ctx.restore();
  }

  if (frame.notch) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(frame.notch.x, frame.notch.y, frame.notch.r, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function renderFrameToCanvas(ctx, px, viewSpan, frame, palette, isDark) {
  ctx.clearRect(0, 0, px, px);
  const unitScale = px / (viewSpan * 1.5);
  ctx.save();
  ctx.translate(px * 0.5, px * 0.5);
  ctx.scale(unitScale, unitScale);

  const glass = isDark ? glassForColor(palette.paint) : null;
  const decoColor = isDark ? glass.arc : palette.paint;

  strokeArcs(ctx, frame.arcs, 'back', decoColor);
  if (frame.dotsBehind) drawDots(ctx, frame.dots, decoColor, palette.edge, isDark);

  // Material layer (backing + body + texture/glass + eyes + edge + notch)
  if (frame.bodyAlpha > 0.005) paintBody(ctx, frame, palette, isDark, glass);

  if (!frame.dotsBehind) drawDots(ctx, frame.dots, decoColor, palette.edge, isDark);

  if (frame.notif) {
    ctx.save();
    ctx.fillStyle = '#6A92BA';
    ctx.beginPath();
    ctx.arc(frame.notif.x, frame.notif.y, frame.notif.r, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  strokeArcs(ctx, frame.arcs, 'front', decoColor);
  ctx.restore();
}

export { renderFrameToCanvas };
