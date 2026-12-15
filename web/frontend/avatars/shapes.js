import { TAU, lerp } from './appearance.js';
import { deg2rad } from './expressions.js';

const presetRadii = {
  egg: [0.8369, 0.8424, 0.8497, 0.8585, 0.8674, 0.8775, 0.8878, 0.8983, 0.9089, 0.9185, 0.9288, 0.9374, 0.9445, 0.9504, 0.9543, 0.9559, 0.9555, 0.9519, 0.9466, 0.9389, 0.9302, 0.9193, 0.9085, 0.8969, 0.8852, 0.8734, 0.8625, 0.8513, 0.8411, 0.8325, 0.8243, 0.8179, 0.8137, 0.8112, 0.8102, 0.8128, 0.8178, 0.8262, 0.8374, 0.8518, 0.8702, 0.8922, 0.9169, 0.9446, 0.9741, 1.0023, 1.0267, 1.0433, 1.0481, 1.0393, 1.0216, 0.997, 0.9697, 0.9418, 0.9169, 0.8949, 0.876, 0.8604, 0.849, 0.8394, 0.8337, 0.8314, 0.8305, 0.8326],
  hexagon: [0.921, 0.9282, 0.9441, 0.9706, 0.9984, 1.0059, 0.9896, 0.9562, 0.929, 0.9124, 0.9047, 0.9058, 0.9157, 0.9349, 0.9642, 0.9873, 0.9882, 0.9665, 0.9336, 0.9105, 0.8968, 0.8918, 0.8955, 0.908, 0.9293, 0.9611, 0.982, 0.9812, 0.959, 0.9282, 0.9089, 0.8978, 0.8964, 0.9026, 0.9189, 0.9439, 0.9778, 0.999, 0.9964, 0.9713, 0.9439, 0.9274, 0.9196, 0.9206, 0.9308, 0.9502, 0.9799, 1.0121, 1.0226, 1.0071, 0.9752, 0.951, 0.9366, 0.9316, 0.9351, 0.9485, 0.9711, 1.0026, 1.0213, 1.0155, 0.9863, 0.9547, 0.9347, 0.9232],
  triangle: [0.7819, 0.8211, 0.8747, 0.944, 1.0223, 1.096, 1.1401, 1.134, 1.0808, 1.0047, 0.9265, 0.8603, 0.8104, 0.773, 0.745, 0.7273, 0.7151, 0.7118, 0.7148, 0.7245, 0.7427, 0.768, 0.8037, 0.8518, 0.9148, 0.9876, 1.0583, 1.1073, 1.1109, 1.0667, 0.994, 0.9164, 0.8482, 0.7948, 0.7555, 0.7261, 0.7056, 0.6925, 0.6859, 0.6869, 0.6938, 0.7084, 0.7305, 0.7615, 0.804, 0.8595, 0.9311, 1.0092, 1.0791, 1.1171, 1.1054, 1.0501, 0.9779, 0.905, 0.845, 0.799, 0.7656, 0.7413, 0.7258, 0.716, 0.7146, 0.7204, 0.733, 0.7528],
};

const angles64 = Array.from({ length: 64 }, (_, i) => (i / 64) * TAU);
const cos64 = angles64.map(Math.cos);
const sin64 = angles64.map(Math.sin);
const silFromPreset = (name, overrides = {}) => ({ radii: [...presetRadii[name]], rot: 0, cx: 0, cy: 0, sx: 1, sy: 1, ...overrides });
const circleSil = (r, overrides = {}) => ({ radii: Array(64).fill(r), rot: 0, cx: 0, cy: 0, sx: 1, sy: 1, ...overrides });

function lerpSil(a, b, t, out) {
  const res = out ?? { radii: Array(64), rot: 0, cx: 0, cy: 0, sx: 1, sy: 1 };
  for (let i = 0; i < 64; i++) res.radii[i] = lerp(a.radii[i] ?? 1, b.radii[i] ?? 1, t);
  let dr = b.rot - a.rot;
  while (dr > Math.PI) dr -= TAU;
  while (dr < -Math.PI) dr += TAU;
  res.rot = a.rot + dr * t;
  res.cx = lerp(a.cx, b.cx, t);
  res.cy = lerp(a.cy, b.cy, t);
  res.sx = lerp(a.sx, b.sx, t);
  res.sy = lerp(a.sy, b.sy, t);
  return res;
}

function silPoints(sil, scale, out = []) {
  const cr = Math.cos(sil.rot), sr = Math.sin(sil.rot);
  for (let i = 0; i < 64; i++) {
    const r = sil.radii[i] ?? 1;
    const vx = r * cos64[i], vy = r * sin64[i];
    const rx = vx * cr - vy * sr, ry = vx * sr + vy * cr;
    const pt = out[i] ?? { x: 0, y: 0 };
    pt.x = (rx * sil.sx + sil.cx) * scale;
    pt.y = (ry * sil.sy + sil.cy) * scale;
    out[i] = pt;
  }
  out.length = 64;
  return out;
}

function buildBodyPath2D(pts, tension = 1 / 6) {
  const n = pts.length;
  const path = new Path2D();
  if (n < 3) return path;
  path.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    path.bezierCurveTo(
      p1.x + (p2.x - p0.x) * tension,
      p1.y + (p2.y - p0.y) * tension,
      p2.x - (p3.x - p1.x) * tension,
      p2.y - (p3.y - p1.y) * tension,
      p2.x,
      p2.y,
    );
  }
  path.closePath();
  return path;
}

function raycastPoly(poly, ox, oy) {
  const out = Array(64).fill(0);
  const n = poly.length;
  for (let i = 0; i < 64; i++) {
    const dx = cos64[i], dy = sin64[i];
    let best = 0;
    for (let j = 0; j < n; j++) {
      const a = poly[j], b = poly[(j + 1) % n];
      const ex = b.x - a.x, ey = b.y - a.y;
      const det = dx * ey - dy * ex;
      if (Math.abs(det) < 1e-9) continue;
      const px = a.x - ox, py = a.y - oy;
      const t = (px * ey - py * ex) / det;
      const u = (px * dy - py * dx) / det;
      if (t > best && u >= 0 && u <= 1) best = t;
    }
    out[i] = best;
  }
  return out;
}

function capsulePoly(x1, y1, r1, x2, y2, r2, steps = 96) {
  const dx = x2 - x1, dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1e-6;
  const ang = Math.atan2(dy, dx);
  const phi = Math.acos(Math.max(-1, Math.min(1, (r1 - r2) / dist)));
  const pts = [];
  for (let i = 0; i <= steps / 2; i++) {
    const a = ang + phi + ((TAU - 2 * phi) * i) / (steps / 2);
    pts.push({ x: x1 + Math.cos(a) * r1, y: y1 + Math.sin(a) * r1 });
  }
  for (let i = 0; i <= steps / 2; i++) {
    const a = ang - phi + (2 * phi * i) / (steps / 2);
    pts.push({ x: x2 + Math.cos(a) * r2, y: y2 + Math.sin(a) * r2 });
  }
  return pts;
}

function sampleRadius(radii, angle) {
  const n = radii.length;
  const idx = ((((angle / TAU) % 1) + 1) % 1) * n;
  const i = Math.floor(idx);
  return lerp(radii[i % n] ?? 1, radii[(i + 1) % n] ?? 1, idx - i);
}

function superellipseRadii(p, rx = 1, ry = 1) {
  return angles64.map((_, i) => (Math.abs(cos64[i] / rx) ** p + Math.abs(sin64[i] / ry) ** p) ** (-1 / p));
}
function unionCirclesRadii(circles) {
  const out = Array(64).fill(0);
  for (let i = 0; i < 64; i++) {
    const dx = cos64[i], dy = sin64[i];
    let best = 0;
    for (const c of circles) {
      const b = dx * c.x + dy * c.y;
      const disc = b * b - (c.x * c.x + c.y * c.y - c.r * c.r);
      if (disc < 0) continue;
      const t = b + Math.sqrt(disc);
      if (t > best) best = t;
    }
    out[i] = best;
  }
  return out;
}
function roundPoly(verts, radius, segs = 10) {
  const n = verts.length, pts = [];
  const normAng = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    return Math.atan2(-dx / len, dy / len);
  };
  for (let i = 0; i < n; i++) {
    const prev = verts[(i - 1 + n) % n], cur = verts[i], next = verts[(i + 1) % n];
    const a0 = normAng(prev, cur);
    let da = normAng(cur, next) - a0;
    while (da > Math.PI) da -= TAU;
    while (da < -Math.PI) da += TAU;
    for (let j = 0; j <= segs; j++) {
      const a = a0 + (da * j) / segs;
      pts.push({ x: cur.x + Math.cos(a) * radius, y: cur.y + Math.sin(a) * radius });
    }
  }
  return pts;
}
function regularRoundedRadii(sides, r, corner, rotDeg = 0) {
  const r0 = deg2rad(rotDeg);
  return raycastPoly(
    roundPoly(
      Array.from({ length: sides }, (_, i) => {
        const a = r0 + (i / sides) * TAU;
        return { x: Math.cos(a) * (r - corner), y: Math.sin(a) * (r - corner) };
      }),
      corner,
    ),
    0,
    0,
  );
}
function normalizeRadii(arr, targetMax = 1) {
  const mx = Math.max(...arr);
  if (mx <= 0) return arr;
  const f = targetMax / mx;
  return arr.map(v => v * f);
}

const shapeCatalog = [
  { id: 'cercle', radii: Array(64).fill(1) },
  { id: 'galet', radii: normalizeRadii(angles64.map(a => 1 + 0.075 * Math.cos(2 * a + 0.5) + 0.035 * Math.cos(3 * a + 2.1)), 1.02) },
  { id: 'squircle', radii: normalizeRadii(superellipseRadii(4.2), 1.15) },
  { id: 'capsule', radii: raycastPoly(capsulePoly(-0.42, 0, 0.62, 0.42, 0, 0.62), 0, 0) },
  { id: 'triangle', radii: regularRoundedRadii(3, 1.12, 0.34, -90) },
  { id: 'hexagone', radii: regularRoundedRadii(6, 1.04, 0.26, 0) },
  { id: 'nuage', radii: normalizeRadii(unionCirclesRadii([{ x: -0.44, y: 0.2, r: 0.54 }, { x: 0.46, y: 0.2, r: 0.5 }, { x: 0.02, y: 0.3, r: 0.6 }, { x: -0.24, y: -0.3, r: 0.48 }, { x: 0.3, y: -0.24, r: 0.44 }]), 1.02) },
  { id: 'goutte', radii: normalizeRadii(raycastPoly(capsulePoly(0, 0.28, 0.66, 0, -0.96, 0.05), 0, 0), 1.04) },
];
const shapeMap = new Map(shapeCatalog.map(item => [item.id, item]));

export {
  buildBodyPath2D, capsulePoly, circleSil, lerpSil, raycastPoly, sampleRadius, shapeMap,
  silFromPreset, silPoints,
};
