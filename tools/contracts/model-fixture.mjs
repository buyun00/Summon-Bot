import { registerHooks } from 'node:module';

// Load the real service and pure catalog rules, replacing only the host boundaries.
// The service constructor, serialized catalog writes and all public methods run normally.
let host;
const mockBindings = {
  readFile: async path => {
    if (host.files.has(path)) return host.files.get(path);
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  },
  existsSync: path => host.files.has(path),
  readFileSync: path => host.files.get(path),
  connectionPath: () => 'catalog',
  readConnectionCatalog: () => structuredClone(host.catalog),
  saveModelJson: async (path, data) => {
    host.trace.push(path === 'catalog' ? 'init' : 'usage');
    if (path === 'catalog') host.catalog = structuredClone(data);
    host.files.set(path, JSON.stringify(data));
  },
  modelConnection: (_, id) => host.catalog.connections.find(entry => entry.id === id),
  connectionRuntime: () => ({ models: host.runtime }),
  localCodexAuthPath: () => 'sample-codex',
  localGrokAuthPath: () => 'sample-grok',
  localGrokLogin: data => data,
  codexCredential: data => data,
  decodeModelToken: () => ({ email: 'example@invalid.test', 'https://api.openai.com/auth': { chatgpt_account_id: 'sample' } }),
  grokProxyHeaders: () => ({}),
  ModelCredentialStore: class {
    async read(id) { return host.authorized.has(id) ? { key: 'example' } : null; }
    async modify(id, fn) { await fn(); host.authorized.add(id); }
    async pruneUnreferenced() { host.trace.push('prune'); }
    async updateCatalog(fn, key) {
      const next = structuredClone(host.catalog);
      fn(next);
      if (host.writeError) throw host.writeError;
      if (key) host.authorized.add(key.id);
      host.catalog = next;
      host.trace.push('commit');
    }
  },
  setDefaultVisionCachePath() {},
  readVisionCacheEntry: () => null,
  visionCacheKey: (conn, model) => conn.id + '/' + model,
  readVisionCacheByKey: (_, key) => host.vision.get(key),
  invalidateVisionCacheEntry: (_, key) => host.vision.delete(key),
  pruneVisionCacheForConnection: (_, id) => host.trace.push('prune:' + id),
  probeChatModelVision: async input => {
    host.trace.push('vision:' + input.modelId);
    host.probes.push(input);
    return host.probe(input);
  },
};
const bindings = new Map([
  ['node:fs', ['existsSync', 'readFileSync']],
  ['node:fs/promises', ['readFile']],
  ['connections.mjs', ['connectionPath', 'readConnectionCatalog', 'saveModelJson', 'modelConnection', 'connectionRuntime',
    'localCodexAuthPath', 'localGrokAuthPath', 'localGrokLogin', 'codexCredential', 'decodeModelToken', 'grokProxyHeaders', 'ModelCredentialStore']],
  ['vision-cache.mjs', ['setDefaultVisionCachePath', 'readVisionCacheEntry', 'visionCacheKey', 'readVisionCacheByKey', 'invalidateVisionCacheEntry', 'pruneVisionCacheForConnection']],
  ['vision-probe.mjs', ['probeChatModelVision']],
]);
const modelsRoot = new URL('../../capabilities/models/', import.meta.url).href;
const connections = new URL('../../bot/src/agent/connections.mjs', import.meta.url).href;
const adapters = registerHooks({
  resolve(specifier, context, next) {
    const original = next(specifier, context);
    if (!context.parentURL?.startsWith(modelsRoot) && context.parentURL !== connections) return original;
    const names = bindings.get(specifier.split('/').at(-1)) || bindings.get(specifier);
    if (!names) return original;
    const code = 'export * from ' + JSON.stringify(original.url) + '; export const { ' + names.join(',') + ' } = globalThis.modelTestBindings;';
    return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
  },
});
let ModelConnections;
try {
  globalThis.modelTestBindings = mockBindings;
  ({ ModelConnections } = await import('../../capabilities/models/service.mjs'));
} finally {
  adapters.deregister();
  delete globalThis.modelTestBindings;
}

const api = (id, extra = {}) => ({
  id, kind: 'api', name: id, provider: 'custom', api: 'openai-completions',
  model: id + '-chat', baseUrl: 'https://example.invalid/v1', allowNoKey: true, ...extra,
});
const slot = (connection_id = 'a', model = connection_id + '-chat', thinking_level = null) => ({ connection_id, model, thinking_level });
const entry = id => host.catalog.connections.find(conn => conn.id === id);

function setup(t, overrides = {}) {
  host = {
    catalog: { schemaVersion: 3, connections: [api('a'), api('b')], activeId: 'a', roleRouting: {}, engineRouting: {},
      workStyle: 'balanced', autoConfig: { customized: true }, ...overrides },
    trace: [], probes: [], events: [], files: new Map(), vision: new Map(), authorized: new Set(),
    probe: () => ({ status: 'supported', checked_at: 'sample', latencyMs: 2 }),
    runtime: {
      getAuth: async () => ({ auth: { apiKey: 'example' } }),
      streamSimple: () => [{ type: 'text_delta', delta: ' OK ' }, { type: 'done' }],
    },
    response: () => ({ data: [] }),
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    host.trace.push('fetch:' + url);
    return { ok: true, json: () => host.response(String(url), init) };
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = new ModelConnections({
    dataRoot: 'memory', emit: (type, value) => { host.events.push([type, value]); host.trace.push(type); },
    model: { ...api('first'), apiKey: 'example' },
  });
  return service;
}

// Keep write-path observations distinct from asynchronous rendering and quota fetches.
function editing(t, overrides) {
  const service = setup(t, overrides);
  t.mock.method(service, 'snapshot', async () => { host.trace.push('snapshot'); return { activeId: host.catalog.activeId }; });
  t.mock.method(service, 'refreshUsage', async force => { host.trace.push('refresh:' + force); });
  return service;
}

export { host, setup, editing, api, slot, entry };
