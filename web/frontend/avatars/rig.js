import { clamp, ease, lerp, normalizeShape } from './appearance.js';
import {
  computeArc, deg2rad, expressionsMap, lerpExpr, lerpEye, lidScale, projectEyes, sampleAmbient,
} from './expressions.js';
import { getFaceOffset } from './face-offset.js';
import { posesList, posesMap } from './poses.js';
import { buildBodyPath2D, lerpSil, sampleRadius, shapeMap, silPoints } from './shapes.js';

const NEUTRAL_LOOK = { yaw: 0, pitch: 0, mix: 0, spin: 0, wander: 1 };
const lerpLook = (a, b, t) => ({
  yaw: lerp(a.yaw, b.yaw, t), pitch: lerp(a.pitch, b.pitch, t),
  mix: lerp(a.mix, b.mix, t), spin: lerp(a.spin, b.spin, t), wander: lerp(a.wander, b.wander, t),
});
function lerpPose(a, b, t) {
  const r = 1 - t;
  return {
    sil: lerpSil(a.sil, b.sil, t),
    offX: lerp(a.offX, b.offX, t), offY: lerp(a.offY, b.offY, t),
    gaze: { yaw: lerp(a.gaze.yaw, b.gaze.yaw, t), pitch: lerp(a.gaze.pitch, b.gaze.pitch, t), roll: lerp(a.gaze.roll, b.gaze.roll, t) },
    split: lerp(a.split, b.split, t),
    eyes: [lerpEye(a.eyes[0], b.eyes[0], t), lerpEye(a.eyes[1], b.eyes[1], t)],
    eyeAlpha: lerp(a.eyeAlpha, b.eyeAlpha, t),
    bodyAlpha: lerp(a.bodyAlpha, b.bodyAlpha, t),
    dots: [...a.dots.map(d => ({ ...d, opacity: d.opacity * r })), ...b.dots.map(d => ({ ...d, opacity: d.opacity * t }))],
    arcs: [...a.arcs.map(d => ({ ...d, id: `a${d.id}`, opacity: d.opacity * r })), ...b.arcs.map(d => ({ ...d, id: `b${d.id}`, opacity: d.opacity * t }))],
    notif: t < 0.5 ? a.notif : b.notif,
    dotsBehind: t < 0.5 ? a.dotsBehind : b.dotsBehind,
  };
}

const WORK_SCHEDULE = Object.freeze({
  rollPeriod: 7.2,
  gestureChance: 0.6,
  morph: 0.34,
  gestures: Object.freeze(['wink', 'wide', 'notify', 'thinking', 'swirl', 'orbit', 'burst']),
  completion: Object.freeze({ clip: 'wink', morph: 0.3, duration: 1.6 }),
  fps: 30,
});

const STATES = {
  idle: { duration: 6.4, expression: 'neutre', pose: 'idle' },
  think: { duration: 6.4, expression: 'attentif', pose: 'idle' },
  work: { duration: WORK_SCHEDULE.rollPeriod, expression: 'attentif', pose: 'work' },
  done: { duration: WORK_SCHEDULE.completion.duration, expression: 'neutre', pose: WORK_SCHEDULE.completion.clip },
  wait: { duration: 6.4, expression: 'curieux', pose: 'idle' },
  confused: { duration: 6.4, expression: 'confus', pose: 'idle' },
  failed: { duration: 6.4, expression: 'triste', pose: 'idle' },
  asleep: { duration: 6.4, expression: 'somnolent', pose: 'idle' },
};
for (const p of posesList) {
  if (p.id !== 'idle' && !STATES[p.id]) {
    STATES[p.id] = {
      duration: Math.max(p.duration, p.minDuration || 0),
      expression: 'neutre',
      pose: p.id,
      once: ['wink', 'alert', 'exclaim', 'burst', 'swirl'].includes(p.id),
      fullBody: !p.baseBody,
    };
  }
}
for (const exprId of expressionsMap.keys()) {
  STATES[`expression:${exprId}`] = { duration: 6.4, expression: exprId, pose: 'idle' };
}

function workPhaseOf(seed) {
  let h = 2166136261;
  for (const ch of String(seed || '')) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return (h % 720) / 100;
}

class PaperEngine {
  static SHAPE_MORPH = 0.45;
  static LOOK_MORPH = 0.24;
  constructor(scale = 100, cur = 'idle', shape = null, expr = null) {
    this.scale = scale;
    this.cur = cur;
    this.prev = null;
    this.frozenStart = null;
    this.tCur = 0;
    this.tPrev = 0;
    this.posePhase = 0;
    this.previousPosePhase = 0;
    this.curMorph = null;
    this.lastClock = null;
    this.blinkAt = -10;
    this.pts = [];
    this.shape = shape;
    this.shapePrev = null;
    this.shapeAt = -10;
    this.expr = expr;
    this.exprPrev = null;
    this.exprAt = -10;
    this.look = NEUTRAL_LOOK;
    this.lookPrev = NEUTRAL_LOOK;
    this.lookAt = -10;
    this.lookMorph = 0.24;
  }
  setExpression(expr, t = 0) {
    if (expr !== this.expr) { this.exprPrev = this.expr; this.expr = expr; this.exprAt = t; }
  }
  exprAtTime(t) {
    if (!this.expr || !this.exprPrev) return this.expr;
    const p = (t - this.exprAt) / PaperEngine.SHAPE_MORPH;
    return p >= 1 ? this.expr : lerpExpr(this.exprPrev, this.expr, ease.easeOutQuint(clamp(p)));
  }
  setShape(radii, t = 0) {
    if (radii !== this.shape) { this.shapePrev = this.shape; this.shape = radii; this.shapeAt = t; }
  }
  shapeAtTime(t) {
    if (!this.shape || !this.shapePrev) return this.shape;
    const p = (t - this.shapeAt) / PaperEngine.SHAPE_MORPH;
    if (p >= 1) return this.shape;
    const k = ease.easeOutQuint(clamp(p));
    return this.shape.map((v, i) => lerp(this.shapePrev[i] ?? v, v, k));
  }
  setLook(look, t, morph = PaperEngine.LOOK_MORPH) {
    if (!look || Number.isFinite(look.yaw + look.pitch + look.mix + look.spin + look.wander)) {
      this.lookPrev = this.lookAtTime(t);
      this.look = look ?? NEUTRAL_LOOK;
      this.lookAt = t;
      this.lookMorph = morph;
    }
  }
  holdLook(t) { this.setLook(this.lookAtTime(t), t); }
  lookAtTime(t) {
    const p = (t - this.lookAt) / this.lookMorph;
    return p >= 1 ? this.look : lerpLook(this.lookPrev, this.look, ease.easeOutQuint(clamp(p)));
  }
  posed(poseDef, t, radii, expr) {
    let p = poseDef.pose(t);
    if (poseDef.baseBody && radii) p = { ...p, sil: { ...p.sil, radii } };
    if (poseDef.baseFace && expr) p = { ...p, gaze: expr.gaze, split: expr.split, eyes: expr.eyes };
    return p;
  }
  offsetAtTime(t, poseId) {
    const blend = (at, dur, a, b) => {
      if (a === b) return b;
      const p = (t - at) / dur;
      if (p >= 1) return b;
      const k = ease.easeOutQuint(clamp(p));
      return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
    };
    const forRadii = radii => blend(
      this.exprAt, PaperEngine.SHAPE_MORPH,
      getFaceOffset(radii, poseId, this.exprPrev?.id ?? null),
      getFaceOffset(radii, poseId, this.expr?.id ?? null),
    );
    return blend(this.shapeAt, PaperEngine.SHAPE_MORPH, forRadii(this.shapePrev), forRadii(this.shape));
  }
  originPose(t, radii, expr, clock = null) {
    if (this.frozenStart) return this.frozenStart;
    if (!this.prev) return null;
    const prevDef = posesMap.get(this.prev);
    const clk = clock ?? this.lastClock;
    const prevT = this.prev === 'work' && clk != null ? clk + this.previousPosePhase : Math.max(0, t - this.tPrev + this.previousPosePhase);
    return this.posed(prevDef, prevT, radii, expr);
  }
  composedPose(t, clock = null) {
    const curDef = posesMap.get(this.cur);
    const radii = this.shapeAtTime(t), expr = this.exprAtTime(t);
    const clk = clock ?? this.lastClock;
    const curT = this.cur === 'work' && clk != null ? clk + this.posePhase : Math.max(0, t - this.tCur + this.posePhase);
    const curPose = this.posed(curDef, curT, radii, expr);
    const morph = this.curMorph ?? curDef.morph;
    const dt = t - this.tCur;
    if (dt >= morph) return curPose;
    const orig = this.originPose(t, radii, expr, clk);
    return orig ? lerpPose(orig, curPose, ease.easeOutQuint(clamp(dt / morph))) : curPose;
  }
  setState(next, t, phase = 0, morphOverride = null, clock = null) {
    if (next === this.cur) return;
    const curMorph = this.curMorph ?? posesMap.get(this.cur).morph;
    const midMorph = this.prev !== null && t - this.tCur < curMorph;
    this.frozenStart = midMorph ? this.composedPose(t, clock) : null;
    this.prev = this.cur;
    this.tPrev = this.tCur;
    this.previousPosePhase = this.posePhase;
    this.posePhase = phase;
    this.cur = next;
    this.tCur = t;
    this.curMorph = morphOverride;
    if (posesMap.get(next)?.blinkIn) this.blinkAt = t;
  }
  sample(t, clock = null) {
    if (clock != null) this.lastClock = clock;
    const sc = this.scale;
    const curDef = posesMap.get(this.cur);
    const radii = this.shapeAtTime(t), expr = this.exprAtTime(t);
    const clk = clock ?? this.lastClock;
    const curT = this.cur === 'work' && clk != null ? clk + this.posePhase : Math.max(0, t - this.tCur + this.posePhase);
    let pose = this.posed(curDef, curT, radii, expr);
    let off = this.offsetAtTime(t, this.cur);
    const morph = this.curMorph ?? curDef.morph;
    const dt = t - this.tCur;
    const orig = dt < morph ? this.originPose(t, radii, expr, clk) : null;
    if (orig) {
      const k = ease.easeOutQuint(clamp(dt / morph));
      pose = lerpPose(orig, pose, k);
      if (this.prev) {
        const po = this.offsetAtTime(t, this.prev);
        off = { x: lerp(po.x, off.x, k), y: lerp(po.y, off.y, k) };
      }
    }
    const hasEyes = pose.eyeAlpha > 0.01;
    const look = this.lookAtTime(t);
    const amb = sampleAmbient(t, { wander: hasEyes ? (this.cur === 'work' ? 0.16 : look.wander) : 0, blink: hasEyes });
    const gaze = {
      yaw: lerp(pose.gaze.yaw, look.yaw, look.mix) + amb.dYaw - look.spin,
      pitch: lerp(pose.gaze.pitch, look.pitch, look.mix) + amb.dPitch,
      roll: pose.gaze.roll + amb.dRoll,
    };
    const blinkProg = clamp((t - this.blinkAt) / 0.2);
    const forcedLid = blinkProg < 1 ? Math.abs(blinkProg * 2 - 1) : 1;
    const lid = Math.min(amb.lid, forcedLid);
    const ox = pose.offX + amb.driftX;
    const oy = pose.offY + amb.driftY;
    const bodyPts = silPoints({ ...pose.sil, cx: pose.sil.cx + ox, cy: pose.sil.cy + oy, sy: pose.sil.sy * amb.breath }, sc, this.pts);
    const bodyPath2D = buildBodyPath2D(bodyPts);
    const radAt = (px, py) => sampleRadius(pose.sil.radii, Math.atan2(py, px) - pose.sil.rot);
    const eyes = [];
    if (hasEyes) {
      const proj = projectEyes(gaze, sc, pose.split);
      for (let i = 0; i < 2; i++) {
        const o = proj[i];
        if (o.depth <= 0.02) continue;
        const eye = pose.eyes[i];
        const rs = radAt(o.x, o.y);
        const rad = deg2rad(eye.tilt ?? 0), ct = Math.cos(rad), st = Math.sin(rad);
        const a = o.a * ct + o.c * st, b = o.b * ct + o.d * st;
        const c = -o.a * st + o.c * ct, d = -o.b * st + o.d * ct;
        const open = lidScale(Math.min(lid, eye.open));
        eyes.push({
          w: Math.max(eye.w * sc, 0.01),
          h: Math.max(eye.h * sc, 0.01),
          a, b: b * open, c, d: d * open,
          tx: o.x * rs + (ox + off.x) * sc,
          ty: o.y * rs + (oy + off.y) * sc,
          alpha: pose.eyeAlpha * clamp(o.depth / 0.12),
        });
      }
    }
    const dots = [];
    for (const dot of pose.dots) {
      if (dot.opacity > 0.01 && dot.r > 5e-4) {
        dots.push({ ...dot, x: (dot.x + ox) * sc, y: (dot.y + oy) * sc, r: dot.r * sc });
      }
    }
    const nScale = pose.notif ? radAt(pose.notif.x, pose.notif.y) : 1;
    const nx = pose.notif ? (pose.notif.x * nScale + ox) * sc : 0;
    const ny = pose.notif ? (pose.notif.y * nScale + oy) * sc : 0;
    const notif = pose.notif ? { x: nx, y: ny, r: pose.notif.r * sc } : null;
    const notch = pose.notif ? { x: nx, y: ny, r: pose.notif.notch * sc } : null;
    const arcs = [];
    for (const arc of pose.arcs) {
      if (arc.opacity > 0.01) arcs.push(computeArc(arc.seed, arc.t, sc, arc.id, arc.opacity));
    }
    return { bodyPath2D, bodyAlpha: pose.bodyAlpha, eyes, dots, dotsBehind: pose.dotsBehind, arcs, notif, notch };
  }
}

class PaperRig {
  constructor(shapeId, motion = 'idle', seed = '') {
    const def = STATES[motion] || STATES.idle;
    this.motion = STATES[motion] ? motion : 'idle';
    this.changed = 0;
    this.finished = false;
    this.phase = workPhaseOf(seed || shapeId);
    this.engine = new PaperEngine(100, def.pose, shapeMap.get(normalizeShape(shapeId)).radii, expressionsMap.get(def.expression));
    this.engine.posePhase = this.motion === 'work' ? this.phase : 0;
  }
  setSeed(seed) {
    this.phase = workPhaseOf(seed);
    if (this.motion === 'work') this.engine.posePhase = this.phase;
  }
  setShape(shapeId, t) {
    this.engine.setShape(shapeMap.get(normalizeShape(shapeId)).radii, t);
  }
  setMotion(motion, t, morphOverride = null, clock = null) {
    const next = STATES[motion] ? motion : 'idle';
    if (next === this.motion) return;
    this.motion = next;
    this.changed = t;
    this.finished = false;
    const def = STATES[next];
    const morph = morphOverride ?? (next === 'done' ? WORK_SCHEDULE.completion.morph : next === 'work' ? WORK_SCHEDULE.morph : null);
    this.engine.setState(def.pose, t, next === 'work' ? this.phase : 0, morph, clock);
    this.engine.setExpression(expressionsMap.get(def.expression), t);
  }
  sample(t, clock = null) {
    const doneOutAt = Math.max(0, WORK_SCHEDULE.completion.duration - WORK_SCHEDULE.completion.morph);
    if (this.motion === 'done' && !this.finished && t - this.changed >= doneOutAt) {
      this.finished = true;
      this.engine.setState('idle', t, 0, WORK_SCHEDULE.completion.morph, clock);
    }
    return this.engine.sample(t, clock);
  }
}

export { PaperRig, STATES, WORK_SCHEDULE };
