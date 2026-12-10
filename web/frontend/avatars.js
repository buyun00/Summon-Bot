(() => {
  'use strict';

  const shapes = [
    ['cercle', '圆形'], ['galet', '卵石'], ['squircle', '圆角方形'], ['capsule', '胶囊'],
    ['triangle', '三角形'], ['hexagone', '六边形'], ['nuage', '云朵'], ['goutte', '水滴'],
  ].map(([id, label]) => ({ id, label }));

  const templates = [
    ['olive', '橄榄绿', '#7D824B'], ['sage', '鼠尾草', '#648468'], ['clay', '陶土红', '#B2634F'],
    ['apricot', '杏褐色', '#BC8053'], ['ochre', '赭石黄', '#A87932'], ['mist', '雾蓝', '#597C91'],
    ['violet', '灰紫', '#867399'], ['rose', '豆沙粉', '#AF7286'], ['graphite', '石墨蓝', '#4D5C69'],
    ['kraft', '牛皮棕', '#927057'], ['stone', '暖石灰', '#898B80'], ['natural', '原色纸', '#DED1B2'],
  ].map(([id, name, color]) => ({ id, name, color, secondary: '#E6DDC8', ink: '#414A3C', paper: '#FFFBF0' }));

  const DARK_GLASS_PRESETS = new Map([
    ['#867399', { top: '#9a80c6', bottom: '#604b88', edge: 'rgba(220, 202, 252, 0.58)', arc: 'rgba(196, 174, 242, 0.88)' }],
    ['#7D824B', { top: '#969e5a', bottom: '#5e6635', edge: 'rgba(216, 226, 168, 0.52)', arc: 'rgba(194, 206, 138, 0.86)' }],
    ['#597C91', { top: '#6ca0c2', bottom: '#3f6985', edge: 'rgba(182, 224, 248, 0.56)', arc: 'rgba(154, 204, 236, 0.88)' }],
    ['#B2634F', { top: '#cf755e', bottom: '#8c4837', edge: 'rgba(248, 186, 168, 0.56)', arc: 'rgba(235, 160, 140, 0.88)' }],
    ['#648468', { top: '#6ba17a', bottom: '#416b4d', edge: 'rgba(180, 226, 194, 0.54)', arc: 'rgba(154, 208, 170, 0.86)' }],
    ['#4D5C69', { top: '#70889e', bottom: '#46596b', edge: 'rgba(192, 212, 232, 0.52)', arc: 'rgba(164, 188, 212, 0.84)' }],
    ['#898B80', { top: '#989b8e', bottom: '#64675d', edge: 'rgba(218, 220, 212, 0.50)', arc: 'rgba(196, 198, 190, 0.84)' }],
    ['#BC8053', { top: '#d69564', bottom: '#94603a', edge: 'rgba(250, 206, 170, 0.54)', arc: 'rgba(235, 176, 128, 0.86)' }],
    ['#A87932', { top: '#cca04e', bottom: '#8a6523', edge: 'rgba(246, 216, 148, 0.54)', arc: 'rgba(226, 186, 102, 0.86)' }],
    ['#AF7286', { top: '#cb88a0', bottom: '#8a5266', edge: 'rgba(244, 194, 212, 0.56)', arc: 'rgba(224, 162, 184, 0.86)' }],
    ['#927057', { top: '#b28c6e', bottom: '#745740', edge: 'rgba(224, 196, 174, 0.52)', arc: 'rgba(198, 162, 134, 0.84)' }],
    ['#DED1B2', { top: '#d6c8a8', bottom: '#9c8f73', edge: 'rgba(248, 238, 214, 0.54)', arc: 'rgba(226, 212, 180, 0.84)' }],
  ]);

  const DEFAULT_VIEW_SPAN = 210.666;
  const TAU = Math.PI * 2;
  const clamp = (v, min = 0, max = 1) => (v < min ? min : v > max ? max : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = {
    easeOutCubic: t => 1 - (1 - t) ** 3,
    easeInOutCubic: t => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
    easeOutQuint: t => 1 - (1 - t) ** 5,
  };

  const normalizeHex = (v, fallback) => (typeof v === 'string' && /^#[\da-f]{6}$/i.test(v) ? v.toUpperCase() : fallback);
  function normalizeShape(shape) {
    return shapes.some(item => item.id === shape) ? shape : 'cercle';
  }
  function normalize(value = {}) {
    return {
      shape: normalizeShape(value.shape),
      color: normalizeHex(value.color, '#7D824B'),
      secondary: normalizeHex(value.secondary, '#E6DDC8'),
      ink: normalizeHex(value.ink, '#414A3C'),
      paper: normalizeHex(value.paper, '#FFFBF0'),
      image: typeof value.image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image) ? value.image : null,
    };
  }
  function defaults(id, index = 0) {
    const presets = {
      'bot-engineer': ['squircle', 5], 'bot-components': ['hexagone', 0], 'bot-qa': ['nuage', 6],
      lumi: ['cercle', 0], 'bot-lumi': ['cercle', 0], 'bot-entry': ['cercle', 0],
      'bot-chatroom': ['capsule', 1], 'bot-manager': ['hexagone', 8], 'bot-memory': ['galet', 1],
    };
    let h = 5381;
    for (const ch of String(id || `bot-${index}`)) h = (Math.imul(h, 33) ^ ch.codePointAt(0)) >>> 0;
    const [shape, colorIdx] = presets[id] || [shapes[h % shapes.length].id, h % templates.length];
    return normalize({ shape, ...templates[colorIdx], image: null });
  }

  function parseHexRgb(hex) {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  }
  function mixHex(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    const ar = parseInt(a.slice(1, 3), 16), ag = parseInt(a.slice(3, 5), 16), ab = parseInt(a.slice(5, 7), 16);
    const br = parseInt(b.slice(1, 3), 16), bg = parseInt(b.slice(3, 5), 16), bb = parseInt(b.slice(5, 7), 16);
    const h = v => Math.round(v).toString(16).padStart(2, '0');
    return `#${h(ar + (br - ar) * t)}${h(ag + (bg - ag) * t)}${h(ab + (bb - ab) * t)}`;
  }
  function eyeColorFor(fillHex, paperHex) {
    const [r, g, b] = parseHexRgb(fillHex).map(v => v / 255);
    return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.69 ? '#485346' : paperHex;
  }
  function glassForColor(hex) {
    const key = normalizeHex(hex, '#597C91');
    const preset = DARK_GLASS_PRESETS.get(key);
    if (preset) return preset;
    const [r, g, b] = parseHexRgb(key);
    const top = mixHex(key, '#FFFFFF', 0.16);
    const bottom = mixHex(key, '#141820', 0.34);
    const er = Math.min(255, Math.round(r + (255 - r) * 0.48));
    const eg = Math.min(255, Math.round(g + (255 - g) * 0.48));
    const eb = Math.min(255, Math.round(b + (255 - b) * 0.48));
    return {
      top,
      bottom,
      edge: `rgba(${er}, ${eg}, ${eb}, 0.54)`,
      arc: `rgba(${er}, ${eg}, ${eb}, 0.84)`,
    };
  }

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
    if (frame.bodyAlpha > 0.005) {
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

  // ==================== SHARED LIVE ACTOR ENGINE ====================
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let pointerPos = null;
  let lastPointerMove = 0;
  let windowActive = typeof document !== 'undefined' ? !document.hidden && !document.documentElement.classList.contains('summon-inactive') : true;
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
      if (!connectedCount) {
        if (now - actor.seen > 5000) {
          actor.dispose();
          actors.delete(actorId);
        }
        continue;
      }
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

    if (isStatic || !slotKey) {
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
      return;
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

  function setActive(active) {
    windowActive = Boolean(active);
    if (!windowActive) {
      pointerPos = null;
      stopLoop();
    } else {
      scheduleTick();
    }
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

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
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
        windowActive = !document.documentElement.classList.contains('summon-inactive');
        if (windowActive) scheduleTick();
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
})();
