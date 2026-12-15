import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Record calls made by the real renderer. This is a canvas double, not a pixel comparison.
const previous = new Map();
function use(key, value) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
after(() => {
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

const frames = new Map(), events = new Map(), visible = new Set();
const operations = [];
let dark = false, now = 1000, nextId = 0, changeTheme;
function record(name, args) {
  assert.ok(args.filter(arg => typeof arg === 'number').every(Number.isFinite), name);
  operations.push(name);
}

function canvas() {
  const node = { tagName: 'CANVAS', width: 0, height: 0, style: {}, setAttribute() {}, paints: 0 };
  const ctx = new Proxy({
    canvas: node,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createPattern: () => ({}),
    createLinearGradient(...args) { record('gradient', args); return { addColorStop() {} }; },
    drawImage(...args) { node.paints++; record('blit', args); },
  }, {
    get: (target, name) => target[name] ?? ((...args) => record(name, args)),
  });
  node.getContext = () => ctx;
  return node;
}
const listen = (type, fn) => events.set(type, fn);
const reduced = { matches: false, addEventListener: listen };
use('window', { devicePixelRatio: 2, addEventListener: listen });
use('document', {
  hidden: false, documentElement: { classList: { contains: () => dark } },
  createElement: canvas, querySelectorAll: () => [...visible], addEventListener: listen,
});
use('getComputedStyle', () => ({ getPropertyValue: () => '' }));
use('performance', { now: () => now });
use('innerWidth', 1000);
use('innerHeight', 800);
use('matchMedia', () => reduced);
use('MutationObserver', class {
  constructor(fn) { changeTheme = fn; }
  observe() {}
});
use('Path2D', class {
  constructor() { return new Proxy(this, { get: (_, name) => (...args) => record(name, args) }); }
});
use('requestAnimationFrame', fn => { frames.set(++nextId, fn); return nextId; });
use('cancelAnimationFrame', id => frames.delete(id));
await import('../../web/frontend/avatars.js');
const avatars = window.SummonAvatars;

function slot(key, extra = {}) {
  return {
    tagName: 'SPAN', isConnected: true, style: { setProperty() {}, removeProperty() {} },
    dataset: { paperAvatar: '{}', avatarKey: key, paperSize: '40', paperState: 'work', ...extra },
    matches: () => true, closest: () => null,
    replaceChildren(child) { this.firstElementChild = child; },
    getBoundingClientRect: () => ({ left: 20, top: 30, width: 40, height: 40 }),
  };
}

function step(ms = 60) {
  now += ms;
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(now);
}

test('catalog and default palettes keep known identities stable', () => {
  assert.equal(avatars.shapes.length, 8);
  assert.equal(avatars.templates.length, 12);
  assert.ok(Object.isFrozen(avatars));
  assert.equal(avatars.defaults('bot-engineer').shape, 'squircle');
  assert.equal(avatars.defaults('bot-qa').color, '#867399');
  assert.deepEqual(avatars.defaults('new.bot', 5), avatars.defaults('new.bot', 7));
  for (const id of ['idle', 'work', 'wait', 'done', 'asleep', 'failed', 'alert', 'wink']) assert.ok(avatars.states.includes(id), id);
});

test('normalization rejects unsupported image sources, escapes attributes and clamps dimensions', () => {
  const value = avatars.normalize({ image: 'https://example.invalid/private', color: '#aabbcc', shape: 'unknown' });
  assert.equal(value.image, null);
  assert.equal(value.shape, 'cercle');
  assert.equal(value.color, '#AABBCC');
  assert.match(avatars.render({}, 3, { key: 'a"&<', viewSpan: 240 }), /data-avatar-key="a&quot;&amp;&lt;"/);
  assert.match(avatars.render({}, 3), /data-paper-size="8"/);
  assert.match(avatars.render({ image: 'data:image/png;base64,AA==' }, 888), /^<img .*width="512"/);
  assert.match(avatars.render({}, 50, { key: 'k', preview: true }), /data-paper-static="false" data-paper-preview="true"/);
});

test('static thumbnails reuse a cached drawing until the theme changes', () => {
  const node = slot('thumb', { paperStatic: 'true' });
  visible.add(node);
  avatars.hydrate(node);
  const c = node.firstElementChild;
  assert.equal(c.width, 120);
  assert.equal(c.paints, 1);
  avatars.hydrate(node);
  assert.equal(c.paints, 1);
  dark = true;
  changeTheme();
  assert.equal(c.paints, 2);
  assert.ok(operations.includes('gradient'));
  visible.delete(node);
  dark = false;
  changeTheme();
  assert.equal(avatars.has('thumb'), false);
});

test('live avatars share identity, release slots independently and stop when hidden', () => {
  const a = slot('row', { paperIdentity: 'shared' }), b = slot('detail', { paperIdentity: 'shared' });
  avatars.hydrate({ querySelectorAll: () => [a, b] });
  assert.equal(avatars.has('row'), true);
  assert.equal(avatars.has('detail'), true);
  assert.equal(frames.size, 1);
  step();
  step();
  assert.ok(a.firstElementChild.paints > 1);
  assert.equal(a.firstElementChild.paints, b.firstElementChild.paints);
  avatars.release('row');
  assert.equal(avatars.has('row'), false);
  assert.equal(avatars.has('detail'), true);
  document.hidden = true;
  events.get('visibilitychange')();
  assert.equal(frames.size, 0);
  document.hidden = false;
  events.get('visibilitychange')();
  assert.equal(frames.size, 1);
  avatars.release('detail');
  step();
  assert.equal(frames.size, 0);
});

test('preview follows a pointer, respects reduced motion and turns into a static image slot', () => {
  const a = slot('preview', { paperFollowPointer: 'true', paperPreview: 'true' });
  avatars.hydrate(a);
  events.get('pointermove')({ pointerType: 'mouse', clientX: 300, clientY: 400 });
  step();
  avatars.greet(a);
  step();
  reduced.matches = true;
  events.get('change')();
  assert.equal(frames.size, 0);
  assert.ok(avatars.update(a, { shape: 'capsule' }, { static: true, size: 999 }));
  assert.equal(a.style.width, '512px');
  assert.equal(a.firstElementChild.width, 320);
  assert.equal(avatars.has('preview'), false);
  assert.equal(avatars.update(a, { image: 'data:image/webp;base64,AA==' }), false);
  reduced.matches = false;
  events.get('change')();
  avatars.setActive(false);
  assert.equal(frames.size, 0);
  avatars.setActive(true);
  step(5100);
});

test('malformed data and image elements do not allocate a canvas', () => {
  const invalid = slot('bad', { paperAvatar: '{' });
  avatars.hydrate(invalid);
  assert.equal(invalid.firstElementChild, undefined);
  const img = { ...slot('image'), tagName: 'IMG' };
  avatars.hydrate(img);
  assert.equal(avatars.update(img, {}), false);
  assert.equal(img.firstElementChild, undefined);
});

test('every shape can render every supported state at both theme settings with finite coordinates', () => {
  for (const theme of [false, true]) {
    dark = theme;
    changeTheme();
    for (const { id: shape } of avatars.shapes) {
      const node = slot('', { paperStatic: 'true' });
      for (const state of avatars.states) {
        operations.length = 0;
        assert.ok(avatars.update(node, { shape }, { state }));
        assert.ok(operations.includes('blit'), shape + ' ' + state);
        assert.equal(operations.filter(v => v === 'save').length, operations.filter(v => v === 'restore').length);
      }
    }
  }
});
