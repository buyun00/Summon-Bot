import { TAU } from './appearance.js';
import { deg2rad, expressionsMap, projectEyes } from './expressions.js';
import { posesMap } from './poses.js';
import { sampleRadius, silPoints } from './shapes.js';

const UNIT = 100, WANDER_YAW = 7.1, WANDER_PITCH = 5.5, DRIFT_PAD = Math.hypot(0.006, 0.007) * UNIT;
const ZERO_OFFSET = { x: 0, y: 0 };
const offsetMemo = new WeakMap();
function eyeFootprints(face, sil, radii) {
  const out = [];
  const proj = projectEyes(face.gaze, UNIT, face.split);
  for (let i = 0; i < 2; i++) {
    const o = proj[i];
    if (o.depth <= 0.02) continue;
    const eye = face.eyes[i];
    const rad = deg2rad(eye.tilt ?? 0), ct = Math.cos(rad), st = Math.sin(rad);
    const a = o.a * ct + o.c * st, b = o.b * ct + o.d * st;
    const c = -o.a * st + o.c * ct, d = -o.b * st + o.d * ct;
    const hw = Math.max(eye.w * UNIT, 0.01) / 2, hh = Math.max(eye.h * UNIT, 0.01) / 2;
    const r = Math.min(hw, hh), tall = hh > hw, seg = tall ? hh - r : hw - r;
    const radScale = sampleRadius(radii, Math.atan2(o.y, o.x) - sil.rot);
    out.push({ x: o.x * radScale, y: o.y * radScale, ax: (tall ? c : a) * seg, ay: (tall ? d : b) * seg, r, m: [a, b, c, d] });
  }
  return out;
}
function segDist(contour, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
  let best2 = Infinity, bx = 0, by = 0;
  for (let i = 0; i < contour.length; i++) {
    const pt = contour[i];
    let t = len2 > 0 ? ((pt.x - x1) * dx + (pt.y - y1) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const fx = x1 + t * dx - pt.x, fy = y1 + t * dy - pt.y;
    const d2 = fx * fx + fy * fy;
    if (d2 < best2) { best2 = d2; bx = fx; by = fy; }
  }
  const d = Math.sqrt(best2);
  return { d, ux: d > 1e-9 ? bx / d : 0, uy: d > 1e-9 ? by / d : 0 };
}
function evalMargin(contour, prints, ox, oy) {
  let minM = Infinity;
  for (const s of prints) {
    const x = s.x + ox, y = s.y + oy;
    const q = segDist(contour, x - s.ax, y - s.ay, x + s.ax, y + s.ay);
    const [a, b, c, d] = s.m;
    const m = s.r * Math.hypot(a * q.ux + b * q.uy, c * q.ux + d * q.uy) + DRIFT_PAD;
    if (q.d - m < minM) minM = q.d - m;
  }
  return minM;
}
function computeFaceOffset(poseDef, radii, expr) {
  if (!poseDef?.baseBody) return ZERO_OFFSET;
  const sampleTimes = poseDef.samples || (() => {
    const p0 = poseDef.pose(0), p1 = poseDef.pose(poseDef.duration);
    const sig = p => JSON.stringify([p.gaze, p.split, p.eyes, p.sil.rot, p.sil.cx, p.sil.cy, p.sil.sx, p.sil.sy]);
    return sig(p0) === sig(p1) ? [0] : [0, poseDef.duration * 0.5, poseDef.duration];
  })();
  const cases = [];
  for (const t of sampleTimes) {
    const p = poseDef.pose(t);
    const contour = silPoints({ ...p.sil, radii }, UNIT);
    const calContour = silPoints(p.sil, UNIT);
    const face = poseDef.baseFace && expr ? { gaze: expr.gaze, split: expr.split, eyes: expr.eyes } : { gaze: p.gaze, split: p.split, eyes: p.eyes };
    for (const dy of [-WANDER_YAW, WANDER_YAW]) {
      for (const dp of [-WANDER_PITCH, WANDER_PITCH]) {
        const f = { ...face, gaze: { yaw: face.gaze.yaw + dy, pitch: face.gaze.pitch + dp, roll: face.gaze.roll } };
        cases.push({ prints: eyeFootprints(f, p.sil, radii), ref: eyeFootprints(f, p.sil, p.sil.radii), contour, calContour });
      }
    }
  }
  if (!cases.length) return ZERO_OFFSET;
  const score = (x, y) => { let m = Infinity; for (const item of cases) m = Math.min(m, evalMargin(item.contour, item.prints, x, y)); return m; };
  let target = Infinity;
  for (const item of cases) target = Math.min(target, evalMargin(item.calContour, item.ref, 0, 0));
  let cx = 0, cy = 0;
  for (const p of cases[0].prints) { cx -= p.x / cases[0].prints.length; cy -= p.y / cases[0].prints.length; }
  const maxR = Math.max(0.35 * UNIT, Math.hypot(cx, cy) * 1.25);
  target = Math.min(target, score(cx, cy));
  const s0 = score(0, 0);
  if (s0 >= target && s0 >= 0) return ZERO_OFFSET;
  const goal = Math.max(target, 0);
  let bestD = Infinity, bestX = 0, bestY = 0, fbScore = s0, fbX = 0, fbY = 0;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU, dx = Math.cos(a), dy = Math.sin(a);
    if (score(dx * maxR, dy * maxR) < goal) {
      for (const k of [0.3, 0.6, 1]) {
        const sc = score(dx * maxR * k, dy * maxR * k);
        if (sc > fbScore) { fbScore = sc; fbX = dx * maxR * k; fbY = dy * maxR * k; }
      }
      continue;
    }
    let lo = 0, hi = maxR;
    for (let j = 0; j < 8; j++) {
      const mid = (lo + hi) * 0.5;
      if (score(dx * mid, dy * mid) >= goal) hi = mid; else lo = mid;
    }
    if (hi < bestD) { bestD = hi; bestX = dx * hi; bestY = dy * hi; }
  }
  const rx = bestD === Infinity ? fbX : bestX;
  const ry = bestD === Infinity ? fbY : bestY;
  return { x: +(rx / UNIT).toFixed(6), y: +(ry / UNIT).toFixed(6) };
}
function getFaceOffset(radii, poseId, exprId) {
  if (!radii) return ZERO_OFFSET;
  let map = offsetMemo.get(radii);
  if (!map) { map = new Map(); offsetMemo.set(radii, map); }
  const poseDef = posesMap.get(poseId);
  if (!poseDef?.baseBody) return ZERO_OFFSET;
  const effectiveExprId = poseDef.baseFace ? (exprId || '') : '';
  const key = `${poseId}|${effectiveExprId}`;
  let cached = map.get(key);
  if (!cached) {
    cached = computeFaceOffset(poseDef, radii, effectiveExprId ? expressionsMap.get(effectiveExprId) : null);
    map.set(key, cached);
  }
  return cached;
}

export { getFaceOffset };
