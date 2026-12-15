import { TAU, clamp, lerp } from './appearance.js';

function wave(t, period, phase = 0) {
  const r = (t / period) * TAU;
  return 0.55 * Math.sin(r + phase) + 0.3 * Math.sin(2 * r + phase * 1.7 + 1.1) + 0.15 * Math.sin(3 * r + phase * 2.3 + 2.4);
}
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 1831565813) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeArc(seed, t, scale, id, opacity = 1) {
  const start = seed.phase + t * seed.speed * TAU;
  const cosT = Math.cos(seed.tilt), sinT = Math.sin(seed.tilt);
  const depthScale = Math.sqrt(Math.max(0, 1 - seed.k * seed.k));
  const sweep = seed.sweep * TAU;
  const front = [];
  const back = [];
  let curFront = null;
  let curBack = null;
  let prevIsBack = null;
  for (let i = 0; i <= 64; i++) {
    const ang = start + (i / 64) * sweep;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const x = (seed.a * (ca * cosT + sa * -sinT * seed.k) + seed.cx) * scale;
    const y = (seed.a * (ca * sinT + sa * cosT * seed.k) + seed.cy) * scale;
    const isBack = seed.a * sa * depthScale < 0;
    if (isBack) {
      if (prevIsBack !== true) { curBack = []; back.push(curBack); }
      curBack.push(x, y);
    } else {
      if (prevIsBack !== false) { curFront = []; front.push(curFront); }
      curFront.push(x, y);
    }
    prevIsBack = isBack;
  }
  return { id, front, back, width: seed.width * scale, opacity };
}

const rndOrbit = mulberry32(659918);
const orbitSeeds = Array.from({ length: 6 }, (_, i) => ({
  a: 1.3 + rndOrbit() * 0.1, k: 0.05 + rndOrbit() * 0.4,
  tilt: (i / 6) * Math.PI + rndOrbit() * 0.5, speed: 3 + rndOrbit() * 0.7,
  phase: rndOrbit() * TAU, sweep: 0.6 + rndOrbit() * 0.25,
  hue: (i * 360) / 6 + rndOrbit() * 30, hueSpan: 60 + rndOrbit() * 60,
  width: 0.05 + rndOrbit() * 0.012, cx: 0, cy: 0.1,
}));
const playSeeds = Array.from({ length: 4 }, (_, i) => ({
  a: 0.78 + i * 0.2, k: 0.05 + i * 0.02, tilt: -0.62 + i * 0.05,
  speed: 0.3, phase: 0.06 * i, sweep: 0.4, hue: 95 + i * 62, hueSpan: 100,
  width: 0.05, cx: 0, cy: -0.12,
}));
const thinkXs = [-0.557, -0.013, 0.532], thinkBaseR = 0.165, thinkPeak = 1.25;
const rndBurst = mulberry32(48879);
const burstSeeds = Array.from({ length: 5 }, (_, i) => ({ birth: i * 0.2, angle: rndBurst() * TAU, rho: 0.58 + rndBurst() * 0.18 }));
function sampleBurstDots(t, scale) {
  const out = [];
  for (const s of burstSeeds) {
    const age = t - s.birth;
    if (age < 0 || age > 0.62) continue;
    const r = s.rho * 0.75 ** (age * 10);
    const ang = s.angle + (age * 100 * Math.PI) / 180;
    out.push({
      x: Math.cos(ang) * r * scale,
      y: Math.sin(ang) * r * scale,
      r: (0.04 + 0.028 * clamp(age / 0.55)) * scale,
      depth: clamp(1 - r / 0.8),
      opacity: clamp(age / 0.06) * clamp((0.62 - age) / 0.08),
    });
  }
  return out;
}
const rndComet = mulberry32(49383);
const cometSeeds = Array.from({ length: 4 }, (_, i) => {
  const n = i - 1.5;
  return {
    a: 0.85 * (1 + n * 0.03), k: (0.15 / 0.85) * (1 + n * 0.16),
    tilt: (34 * Math.PI) / 180 + n * 0.035, speed: 210 / 360,
    phase: -i * 0.045 + rndComet() * 0.012, sweep: 0.34,
    hue: i * 85 + rndComet() * 20, hueSpan: 80, width: 0.095, cx: 0, cy: 0,
  };
});

const cometMinScale = 0.129, notifDist = 1.003, notifBaseR = 0.15, notifPop = 1.14, notifNotchGap = 0.054;
const BASE_SPLIT = 15.46, EYE_W = 0.186, EYE_H = 0.412, BASE_GAZE = { yaw: 28.49, pitch: 28.62, roll: -13 };
const deg2rad = d => (d * Math.PI) / 180;
function rotBasis(a, b, rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [
    [a[0] * c + b[0] * s, a[1] * c + b[1] * s, a[2] * c + b[2] * s],
    [b[0] * c - a[0] * s, b[1] * c - a[1] * s, b[2] * c - a[2] * s],
  ];
}
function projectEyes(gaze, scale, split = BASE_SPLIT) {
  let fwd = [0, 0, 1], right = [1, 0, 0], up = [0, 1, 0];
  [fwd, right] = rotBasis(fwd, right, deg2rad(gaze.yaw));
  [up, fwd] = rotBasis(up, fwd, deg2rad(gaze.pitch));
  [right, up] = rotBasis(right, up, deg2rad(gaze.roll));
  const side = sign => {
    const [p, ax] = rotBasis(fwd, right, deg2rad(split * sign));
    return { x: p[0] * scale, y: p[1] * scale, a: ax[0], b: ax[1], c: up[0], d: up[1], depth: p[2] };
  };
  return [side(-1), side(1)];
}

const rndBlink = mulberry32(24301);
const blinkTimes = (() => {
  const out = [];
  let t = 1.4;
  while (t < 900) {
    out.push(t);
    t += 1.9 + rndBlink() * 2.7;
    if (rndBlink() < 0.18) { out.push(t); t += 0.24; }
  }
  return out;
})();
const BLINK_DUR = 0.18;
function sampleBlink(t) {
  for (let i = 0; i < blinkTimes.length; i++) {
    const start = blinkTimes[i];
    if (t < start) break;
    const p = (t - start) / BLINK_DUR;
    if (p >= 0 && p <= 1) return p < 0.45 ? 1 - p / 0.45 : (p - 0.45) / 0.55;
  }
  return 1;
}
function sampleAmbient(t, opts = {}) {
  const { wander = 1, blink = true, float = true } = opts;
  return {
    dYaw: (wave(t, 11.3, 0.4) * 5.5 + wave(t, 3.7, 2.1) * 1.6) * wander,
    dPitch: (wave(t, 9.1, 1.3) * 4.2 + wave(t, 4.3, 0.7) * 1.3) * wander,
    dRoll: wave(t, 13.7, 3.2) * 2.2 * wander,
    lid: blink ? sampleBlink(t) : 1,
    driftX: float ? wave(t, 7.9, 1.9) * 0.006 : 0,
    driftY: float ? wave(t, 5.3, 0.3) * 0.007 : 0,
    breath: float ? 1 + Math.sin((t / 3.4) * TAU) * 0.005 : 1,
  };
}
const lidScale = v => 0.06 + 0.94 * clamp(v);

const eyeSpec = (w, h, tilt = 0, open = 1) => ({ w, h, tilt, open });
const symEyes = (w, h, tilt = 0, open = 1) => [eyeSpec(w, h, tilt, open), eyeSpec(w, h, -tilt, open)];
const expressionsList = [
  { id: 'neutre', gaze: { ...BASE_GAZE }, split: BASE_SPLIT, eyes: [eyeSpec(EYE_W, EYE_H), eyeSpec(EYE_W, EYE_H)] },
  { id: 'attentif', gaze: { yaw: 4, pitch: 5, roll: -4 }, split: 16, eyes: symEyes(0.21, 0.44) },
  { id: 'surpris', gaze: { yaw: 3, pitch: -3, roll: 0 }, split: 19, eyes: symEyes(0.45, 0.47) },
  { id: 'excite', gaze: { yaw: 6, pitch: -14, roll: 0 }, split: 19.5, eyes: symEyes(0.4, 0.56, -10) },
  { id: 'heureux', gaze: { yaw: 5, pitch: 9, roll: 0 }, split: 17, eyes: symEyes(0.27, 0.17, 14) },
  { id: 'hilare', gaze: { yaw: 4, pitch: 14, roll: 0 }, split: 18, eyes: symEyes(0.34, 0.13, 20) },
  { id: 'colere', gaze: { yaw: 3, pitch: 7, roll: 0 }, split: 17, eyes: symEyes(0.34, 0.15, 30) },
  { id: 'triste', gaze: { yaw: 3, pitch: -13, roll: 0 }, split: 16, eyes: symEyes(0.22, 0.4, -28) },
  { id: 'effraye', gaze: { yaw: 2, pitch: -20, roll: 0 }, split: 20.5, eyes: symEyes(0.4, 0.6) },
  { id: 'mefiant', gaze: { yaw: 12, pitch: 6, roll: -6 }, split: 16, eyes: [eyeSpec(0.21, 0.4), eyeSpec(0.22, 0.15)] },
  { id: 'confus', gaze: { yaw: -14, pitch: 3, roll: 8 }, split: 16.5, eyes: [eyeSpec(0.2, 0.44, -18), eyeSpec(0.28, 0.17, 14)] },
  { id: 'curieux', gaze: { yaw: 16, pitch: -9, roll: -15 }, split: 16.5, eyes: [eyeSpec(0.24, 0.46, -8), eyeSpec(0.2, 0.38, -8)] },
  { id: 'fier', gaze: { yaw: 5, pitch: 17, roll: 0 }, split: 17, eyes: symEyes(0.3, 0.15, 18) },
  { id: 'timide', gaze: { yaw: -19, pitch: -14, roll: -7 }, split: 14, eyes: symEyes(0.17, 0.3) },
  { id: 'blase', gaze: { yaw: -22, pitch: 2, roll: 0 }, split: 16, eyes: symEyes(0.3, 0.12) },
  { id: 'somnolent', gaze: { yaw: 6, pitch: -9, roll: -3 }, split: 16, eyes: symEyes(0.2, 0.42, 0, 0.42) },
];
const expressionsMap = new Map(expressionsList.map(item => [item.id, item]));
const lerpEye = (a, b, t) => ({ w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t), tilt: lerp(a.tilt ?? 0, b.tilt ?? 0, t), open: lerp(a.open, b.open, t) });
function lerpExpr(a, b, t) {
  return {
    id: b.id,
    gaze: { yaw: lerp(a.gaze.yaw, b.gaze.yaw, t), pitch: lerp(a.gaze.pitch, b.gaze.pitch, t), roll: lerp(a.gaze.roll, b.gaze.roll, t) },
    split: lerp(a.split, b.split, t),
    eyes: [lerpEye(a.eyes[0], b.eyes[0], t), lerpEye(a.eyes[1], b.eyes[1], t)],
  };
}

export {
  BASE_GAZE, BASE_SPLIT, EYE_H, EYE_W, blinkTimes, cometMinScale, cometSeeds, computeArc, deg2rad,
  expressionsMap, lerpExpr, lerpEye, lidScale, mulberry32, notifBaseR, notifDist, notifNotchGap,
  notifPop, orbitSeeds, playSeeds, projectEyes, sampleAmbient, sampleBlink, sampleBurstDots,
  thinkBaseR, thinkPeak, thinkXs,
};
