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

export {
  DEFAULT_VIEW_SPAN, TAU, clamp, defaults, ease, eyeColorFor, glassForColor, lerp, mixHex,
  normalize, normalizeShape, shapes, templates,
};
