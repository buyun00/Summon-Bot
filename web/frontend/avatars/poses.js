import { TAU, clamp, ease, lerp } from './appearance.js';
import {
  BASE_GAZE, BASE_SPLIT, EYE_H, EYE_W, cometMinScale, cometSeeds, deg2rad, notifBaseR, notifDist,
  notifNotchGap, notifPop, orbitSeeds, playSeeds, sampleBurstDots, thinkBaseR, thinkPeak, thinkXs,
} from './expressions.js';
import { capsulePoly, circleSil, raycastPoly, silFromPreset } from './shapes.js';

const pairEyes = (w, h) => [{ w, h, open: 1 }, { w, h, open: 1 }];
function makePose(overrides = {}) {
  return {
    sil: circleSil(1), offX: 0, offY: 0, gaze: { ...BASE_GAZE }, split: BASE_SPLIT,
    eyes: pairEyes(EYE_W, EYE_H), eyeAlpha: 1, bodyAlpha: 1, dots: [], arcs: [],
    notif: null, dotsBehind: false, ...overrides,
  };
}

const exclaimCy = -0.1875;
const exclaimRadii = raycastPoly(capsulePoly(0, -0.505, 0.132, 0, 0.13, 0.075), 0, exclaimCy);
const alertBarRadii = raycastPoly(capsulePoly(0, -0.2535, 0.1345, 0, 0.2535, 0.1345), 0, 0);
const exclaimSil = (ov = {}) => ({ radii: [...exclaimRadii], rot: 0, cx: 0, cy: exclaimCy, sx: 1, sy: 1, ...ov });
const alertBarSil = (ov = {}) => ({ radii: [...alertBarRadii], rot: 0, cx: 0, cy: 0, sx: 1, sy: 1, ...ov });
const alertDotPts = capsulePoly(0, 0, 0.118, 0, 0.172, 0.012);
const alertDotPath2D = (() => {
  const path = new Path2D();
  for (let i = 0; i < alertDotPts.length; i++) {
    const pt = alertDotPts[i];
    if (i === 0) path.moveTo(pt.x * 100, pt.y * 100);
    else path.lineTo(pt.x * 100, pt.y * 100);
  }
  path.closePath();
  return path;
})();
const triOrbit = rot => silFromPreset('triangle', { rot, cx: -0.213 * Math.sin(rot), cy: 0.213 * Math.cos(rot) });
const thinkPulse = (t, i) => {
  const p = ((((t - i * 0.5) / 1.5) % 1) + 1) % 1;
  return clamp((p < 0.5 ? 0.5 - 0.5 * Math.cos(p * TAU) : 0) * 2);
};

const posesList = [
  { id: 'idle', duration: 2.4, morph: 0.45, blinkIn: false, baseFace: true, baseBody: true, pose: () => makePose() },
  {
    id: 'thinking', duration: 2.6, morph: 0.4, baseFace: false, baseBody: false, blinkIn: true,
    pose: t => {
      const mid = thinkPulse(t, 1);
      const spread = 0.3 + 0.7 * ease.easeOutCubic(clamp(t / 0.3));
      return makePose({
        sil: circleSil(thinkBaseR * (1 + (thinkPeak - 1) * mid), { cx: thinkXs[1] }),
        eyeAlpha: 0,
        dots: [0, 2].map(idx => {
          const k = thinkPulse(t, idx);
          return { x: thinkXs[idx] * spread, y: 0, r: thinkBaseR * (1 + (thinkPeak - 1) * k), opacity: 0.55 + 0.45 * k };
        }),
      });
    },
  },
  {
    id: 'wink', duration: 1.6, morph: 0.3, blinkIn: true, baseFace: false, baseBody: true,
    pose: () => makePose({ gaze: { yaw: -5.37, pitch: 4.55, roll: 6.7 }, split: 16.25, eyes: [{ w: 0.236, h: 0.464, open: 1 }, { w: 0.447, h: 0.089, open: 1 }] }),
  },
  {
    id: 'wide', duration: 1.8, morph: 0.55, blinkIn: true, baseFace: false, baseBody: true,
    pose: () => makePose({ gaze: { yaw: 6.92, pitch: -21.96, roll: 11.6 }, split: 18.43, eyes: pairEyes(0.356, 0.875) }),
  },
  {
    id: 'alert', duration: 2.4, minDuration: 2, morph: 0.45, baseFace: false, baseBody: false, blinkIn: false,
    pose: t => {
      const p = clamp(t / 1.5);
      const slide = ease.easeInOutCubic(p) * 0.82 - 0.087;
      const settle = t > 1.6 ? clamp((t - 1.6) / 0.4) : 0;
      const cx = slide * (1 - settle) + 0.1 * settle;
      const bob = Math.sin(t * 2.5 * TAU) * 0.005;
      const rot = deg2rad(17.7);
      return makePose({
        sil: alertBarSil({ rot, cx, cy: -0.325 - bob }),
        eyeAlpha: 0,
        dots: [{ x: cx - Math.sin(rot) * 0.58, y: -0.325 + Math.cos(rot) * 0.58 + bob * 2.8, r: 0.118, path2d: alertDotPath2D, rot: 17.7, opacity: 1 }],
      });
    },
  },
  {
    id: 'notify', duration: 2.2, morph: 0.5, blinkIn: true, baseFace: false, baseBody: true,
    pose: t => {
      const p = clamp(t / 0.45);
      const pop = 1 + (notifPop - 1) * Math.sin(p * Math.PI) * (1 - p * 0.35);
      const r = notifBaseR * (p < 1 ? pop : 1);
      const ang = deg2rad(-42);
      return makePose({
        gaze: { yaw: -21.94, pitch: -5.82, roll: -12.2 }, split: 18.89, eyes: pairEyes(0.505, 0.498),
        notif: { x: Math.cos(ang) * notifDist, y: Math.sin(ang) * notifDist, r, notch: r + notifNotchGap },
      });
    },
  },
  {
    id: 'exclaim', duration: 2, morph: 0.45, baseFace: false, baseBody: false, blinkIn: false,
    pose: () => makePose({ sil: exclaimSil(), eyeAlpha: 0, dots: [{ x: -0.012, y: 0.526, r: 0.113, opacity: 1 }] }),
  },
  {
    id: 'sleep', duration: 2.4, morph: 0.5, baseFace: false, baseBody: false, blinkIn: false,
    pose: t => makePose({ sil: circleSil(0.1585, { cy: 0.11 + Math.sin((TAU / 0.6) * t) * 0.19 }), eyeAlpha: 0 }),
  },
  {
    id: 'egg', duration: 1.8, morph: 0.4, baseFace: false, baseBody: false, blinkIn: true,
    pose: () => makePose({ sil: silFromPreset('egg'), gaze: { yaw: 19.97, pitch: 26.01, roll: -17.1 }, split: 11.07, eyes: pairEyes(0.164, 0.385) }),
  },
  {
    id: 'hexagon', duration: 1.6, morph: 0.4, baseFace: false, baseBody: false, blinkIn: true,
    pose: () => makePose({ sil: silFromPreset('hexagon'), gaze: { yaw: 23.11, pitch: 24.42, roll: -13.3 }, split: 13.37, eyes: pairEyes(0.177, 0.411) }),
  },
  {
    id: 'play', duration: 2, morph: 0.5, baseFace: false, baseBody: false, blinkIn: true,
    pose: t => {
      const alpha = clamp(t / 0.35) * clamp((2.2 - t) / 0.5);
      return makePose({
        sil: triOrbit(0), gaze: { yaw: 12, pitch: -8, roll: -6 }, split: 15, eyes: pairEyes(0.18, 0.34),
        arcs: playSeeds.map((seed, i) => ({ id: `sw${i}`, seed: { ...seed, cx: 0.45 - t * 0.42 }, t, opacity: alpha })),
      });
    },
  },
  {
    id: 'orbit', duration: 3.4, minDuration: 2.5, morph: 0.6, baseFace: false, baseBody: false, blinkIn: false,
    pose: t => {
      const spinRamp = ease.easeInOutCubic(clamp(t / 0.35));
      const rot = -TAU * 1.25 * t * spinRamp;
      const backToCircle = ease.easeInOutCubic(clamp((t - 1.6) / 0.9));
      const tri = triOrbit(rot), cir = circleSil(1, { rot });
      const sil = {
        radii: tri.radii.map((r, i) => r + (cir.radii[i] - r) * backToCircle),
        rot, cx: tri.cx * (1 - backToCircle), cy: tri.cy * (1 - backToCircle), sx: 1, sy: 1,
      };
      const env = clamp(t / 0.8) * clamp((3.6 - t) / 0.9);
      return makePose({
        sil,
        gaze: { yaw: BASE_GAZE.yaw + Math.sin(t * 6.5) * 65 * (1 - backToCircle), pitch: -4 + backToCircle * 32, roll: -13 },
        eyes: pairEyes(0.18, 0.34 + backToCircle * 0.07),
        arcs: orbitSeeds.map((seed, i) => ({ id: `rg${i}`, seed, t, opacity: env * clamp((t - i * 0.13) / 0.3) })),
      });
    },
  },
  {
    id: 'swirl', duration: 1.3, minDuration: 1.3, morph: 0.3, baseFace: true, baseBody: true, blinkIn: true,
    pose: t => makePose({
      arcs: orbitSeeds.slice(0, 3).map((seed, i) => ({ id: `sw${i}`, seed, t, opacity: clamp((t - i * 0.06) / 0.14) * clamp((1.22 - t) / 0.34) })),
    }),
  },
  {
    id: 'burst', duration: 2.6, minDuration: 2.4, morph: 0.4, baseFace: false, baseBody: false, blinkIn: false,
    pose: t => {
      const shrink = 1 - 0.834 * ease.easeOutQuint(clamp(t / 0.7));
      const expand = ease.easeOutQuint(clamp((t - 1.7) / 0.7));
      return makePose({ sil: circleSil(shrink + (1 - shrink) * expand), eyeAlpha: clamp((t - 1.85) / 0.4), dots: sampleBurstDots(t, 1), dotsBehind: true });
    },
  },
  {
    id: 'comet', duration: 2.4, minDuration: 2.4, morph: 0.45, baseFace: false, baseBody: false, blinkIn: false,
    pose: t => {
      const shrink = 1 - (1 - cometMinScale) * ease.easeOutQuint(clamp(t / 0.55));
      const expand = ease.easeOutQuint(clamp((t - 1.85) / 0.6));
      const alpha = clamp((t - 0.15) / 0.25) * clamp((1.95 - t) / 0.3);
      return makePose({
        sil: circleSil(shrink + (1 - shrink) * expand, { cy: Math.sin(clamp(t / 1.7) * Math.PI) * 0.035 }),
        eyeAlpha: clamp((t - 2) / 0.35),
        arcs: cometSeeds.map((seed, i) => ({ id: `cm${i}`, seed, t, opacity: alpha })),
      });
    },
  },
  {
    id: 'work', duration: 7.2, morph: 0.34, baseFace: false, baseBody: true, blinkIn: true,
    samples: [0, 0.95, 1.95, 3.1, 4.2, 5.25, 6.25],
    pose: rawT => {
      const D = 7.2, t = ((rawT % D) + D) % D;
      const beats = [
        { t: 0, yaw: -25, pitch: 14, roll: -9, split: 16.5, lw: 0.215, lh: 0.44, lt: -4, rw: 0.195, rh: 0.39, rt: -4, rot: -0.075, ox: -0.032, oy: -0.024, sx: 0.985, sy: 1.02 },
        { t: 1.05, yaw: 27, pitch: 9, roll: 7, split: 17, lw: 0.21, lh: 0.45, lt: 3, rw: 0.22, rh: 0.46, rt: 3, rot: 0.075, ox: 0.036, oy: -0.015, sx: 1.015, sy: 0.99 },
        { t: 2.1, yaw: 18, pitch: -18, roll: 4, split: 15.8, lw: 0.225, lh: 0.34, lt: 5, rw: 0.225, rh: 0.34, rt: -5, rot: 0.045, ox: 0.022, oy: 0.038, sx: 1.032, sy: 0.968, nod: 1 },
        { t: 3.3, yaw: -22, pitch: -15, roll: -7, split: 16, lw: 0.21, lh: 0.39, lt: -5, rw: 0.21, rh: 0.39, rt: 5, rot: -0.065, ox: -0.03, oy: 0.028, sx: 1.02, sy: 0.98, blink: 1 },
        { t: 4.35, yaw: 3, pitch: 22, roll: -4, split: 18, lw: 0.24, lh: 0.48, lt: 0, rw: 0.24, rh: 0.48, rt: 0, rot: -0.025, ox: 0, oy: -0.042, sx: 0.972, sy: 1.035 },
        { t: 5.35, yaw: -27, pitch: -2, roll: -6, split: 16.2, lw: 0.2, lh: 0.43, lt: 0, rw: 0.215, rh: 0.45, rt: 0, rot: -0.06, ox: -0.034, oy: 0, sx: 0.99, sy: 1.01 },
        { t: 6.25, yaw: 20, pitch: -8, roll: 6, split: 16.6, lw: 0.215, lh: 0.41, lt: 6, rw: 0.215, rh: 0.41, rt: -6, rot: 0.055, ox: 0.024, oy: 0.02, sx: 1.018, sy: 0.984, blink: 1 },
      ];
      let idx = beats.length - 1;
      for (let i = 0; i < beats.length; i++) if (t >= beats[i].t) idx = i;
      const cur = beats[idx], prev = beats[(idx - 1 + beats.length) % beats.length];
      const lt = t - cur.t;
      const eg = ease.easeOutCubic(clamp(lt / 0.26));
      const eb = ease.easeInOutCubic(clamp(lt / 0.44));
      const hold = clamp((lt - 0.24) / 0.35);
      const microY = Math.sin(t * 5.4) * 2.1 * hold;
      const microP = Math.cos(t * 4.1) * 1.4 * hold;
      const nod = cur.nod ? Math.sin(clamp((lt - 0.25) / 0.85) * TAU * 2) * hold : 0;
      let open = 1;
      if (cur.blink && lt >= 0.03 && lt <= 0.19) {
        const bp = (lt - 0.03) / 0.16;
        open = 0.08 + 0.92 * Math.abs(bp * 2 - 1);
      }
      const rot = lerp(prev.rot, cur.rot, eb) + Math.sin(t * 2.9) * 0.014 * hold;
      const ox = lerp(prev.ox, cur.ox, eb);
      const oy = lerp(prev.oy, cur.oy, eb) + Math.sin(t * 3.8) * 0.01 * hold + nod * 0.014;
      const sx = lerp(prev.sx, cur.sx, eb) + nod * 0.014;
      const sy = lerp(prev.sy, cur.sy, eb) - nod * 0.014;
      return makePose({
        sil: circleSil(1, { rot, sx, sy }),
        offX: ox, offY: oy,
        gaze: { yaw: lerp(prev.yaw, cur.yaw, eg) + microY, pitch: lerp(prev.pitch, cur.pitch, eg) + microP - nod * 3.2, roll: lerp(prev.roll, cur.roll, eb) },
        split: lerp(prev.split, cur.split, eg),
        eyes: [
          { w: lerp(prev.lw, cur.lw, eg), h: lerp(prev.lh, cur.lh, eg), tilt: lerp(prev.lt, cur.lt, eg), open },
          { w: lerp(prev.rw, cur.rw, eg), h: lerp(prev.rh, cur.rh, eg), tilt: lerp(prev.rt, cur.rt, eg), open },
        ],
      });
    },
  },
];
const posesMap = new Map(posesList.map(p => [p.id, p]));

// Lazy-memoized eye safe-margin offset calculation (zero startup freeze)

export { posesList, posesMap };
