import { registerHooks } from 'node:module';
import { afterEach } from 'node:test';

const frontend = new URL('../../web/frontend/', import.meta.url);
let instance = 0;
const previous = new Map();

function installGlobal(key, value) {
  if (!previous.has(key)) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

function resetPage() {
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  previous.clear();
}
afterEach(resetPage);

// Give each test a fresh copy of the actual browser module graph, including its state.
async function loadPage() {
  const query = '?page=' + ++instance;
  const modules = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (!result.url.startsWith(frontend.href)) return result;
      const url = new URL(result.url);
      url.search = query;
      modules.add(url.href);
      return { ...result, url: url.href };
    },
  });
  try {
    const script = path => import(new URL(path, frontend));
    await script('webhooks.js');
    await script('app.js');
    await script('clients.js');
    const commands = await script('app/commands.js');
    const context = Object.assign({}, ...await Promise.all([...modules].map(url => import(url))));
    return new Proxy(context, {
      get(target, key) {
        if (Object.hasOwn(commands, key)) return commands[key];
        return Object.hasOwn(target, key) ? target[key] : globalThis[key];
      },
      set(target, key, value) {
        if (Object.hasOwn(commands, key)) commands.connectApp({ ...commands, [key]: value });
        else installGlobal(key, value);
        return true;
      },
    });
  } finally {
    hooks.deregister();
  }
}

// Pause startup at Hub initialization and keep the browser APIs in this test worker.
export async function page({ reply = {}, enabled = true, transport = false } = {}) {
  resetPage();
  const storage = new Map(), listeners = new Map();
  const classes = new Set();
  const listen = (type, fn) => listeners.set(type, [...(listeners.get(type) || []), fn]);
  const browser = {
    window: globalThis, clearTimeout() {},
    SummonWebhooks: undefined, SummonClients: undefined, SummonOpenSettings: undefined, SummonPageNav: undefined,
    fetch() { throw new Error('Unexpected network request'); },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    location: { origin: 'https://app.invalid', hash: '' }, navigator: {},
    getComputedStyle: element => element.style,
    document: {
      hidden: true, addEventListener: listen, querySelectorAll: () => [],
      querySelector: selector => selector === '#modal' ? { addEventListener() {} } : null,
      documentElement: {
        style: {
          setProperty(name, value) { this[name] = value; },
          getPropertyValue(name) { return this[name] ?? ''; },
        },
        classList: {
          toggle: (name, active) => active ? classes.add(name) : classes.delete(name),
          contains: name => classes.has(name),
        },
      },
    },
    addEventListener: listen, setInterval() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    SummonHub: { init: () => new Promise(() => {}) },
  };
  for (const [key, value] of Object.entries(browser)) installGlobal(key, value);
  const context = await loadPage();
  const { ui, state, composerKey: key } = context;
  const room = { id: 'r/1', name: 'Team', members: ['user'] };
  const item = { id: 'id%2F2', short_id: 'short01', name: '<CI>', enabled, mode: 'event', short_path: '/h/short01' };
  state.rooms = [room];
  ui.roomId = room.id;
  ui.roomWebhooks = [item];
  const events = [], dialogs = [], timers = [];
  const act = (action, data = {}) => context.act(action, { dataset: { id: item.id, ...data } });
  Object.assign(context, {
    ...(!transport && { api: async (...args) => { events.push(structuredClone(args)); return reply; } }),
    toast: text => events.push(text),
    loadCurrent: async () => { events.push('reload'); },
    render: () => { events.push('render'); },
    openModal: (title, description, content, save, label) => { dialogs.push({ title, description, content, save, label }); },
    setTimeout: (fn, ms) => { events.push(ms); timers.push(fn); },
  });
  return { key, listeners, storage, act, ui, state, room, item, events, dialogs, timers, context };
}
