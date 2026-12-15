import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

const instant = '2026-01-09T06:08:00.000Z';
const root = resolve('/capability-test');
const home = resolve('/fixture-home');
const tools = resolve('/fixture-tools');
const engine = {
  id: 'sample', name: 'Sample', protocol: 'bridge', installed: true, available: true,
  script_ready: true, script: 'bridge.mjs', detected_path: join(tools, 'sample.exe'),
};
const connection = { id: 'c', kind: 'api', model: 'm', web: true, x: false };
let host;

// Use synthetic paths. The real profile and its submodules run against one in-memory
// file system, including atomic writes, discovery, child process I/O and cleanup.
const adapters = {
  'node:os': { homedir: () => home },
  'node:fs': {
    existsSync: path => host.files.has(path) || host.dirs.has(path),
    statSync: path => {
      if (host.inaccessible === path) throw new Error('denied');
      return { isFile: () => host.files.has(path), mode: 0o755 };
    },
    readdirSync: path => host.dirs.get(path),
    readFileSync: path => host.files.get(path),
    mkdirSync: path => { host.trace.push(['mkdir', path]); },
    writeFileSync: (path, data) => { host.files.set(path, data); host.trace.push(['write', path]); },
    renameSync: (from, to) => {
      host.trace.push(['rename', from, to]);
      if (host.failCommit) throw new Error('commit failed');
      host.files.set(to, host.files.get(from));
      host.files.delete(from);
    },
    rmSync: path => { host.files.delete(path); host.trace.push(['remove', path]); },
  },
  'node:child_process': { spawn: spawnFixture },
  './service.mjs': {
    acpBridgeScriptPath: 'fixture-acp.mjs',
    expandHomePath: path => path,
    extraToolDirs: () => [tools],
    detectHostCommand: name => {
      host.lookups.push(name);
      return host.commands.get(name);
    },
  },
  './acp-bridge.mjs': {
    probeAcpCapabilities: async request => {
      host.acpCalls.push(request);
      return host.acp();
    },
  },
  '../services/web-search.mjs': { supportsSearchSource: (conn, source) => Boolean(conn?.[source]) },
  '../../bot/src/agent/connections.mjs': {
    connectionModel: conn => {
      if (conn.invalid) throw new Error('no model');
      return { id: conn.model, api: conn.resolvedApi || conn.api, baseUrl: conn.baseUrl };
    },
  },
  '../shared/vision-cache.mjs': {
    visionCacheKey: (conn, id, api, base) => [conn.id, id, api, base].join('/'),
    readVisionCacheByKey: (_, key) => host.vision.get(key),
  },
  '../shared/vision-probe.mjs': {
    pickCanaryQuad: last => {
      host.picks.push(last);
      const quad = last ? 'second' : 'first';
      return { quad, sig: quad };
    },
    generateFourQuadPng: (quad, size) => Buffer.from(quad + size),
    parseFourQuadrantAnswer: text => ({ text, refusal: text === 'refused' }),
    quadMatches: ({ text }, quad) => text === quad,
  },
};

const enginesRoot = new URL('../../capabilities/engines/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(enginesRoot) || !Object.hasOwn(adapters, specifier)) {
      return next(specifier, context);
    }
    const names = Object.keys(adapters[specifier]).join(',');
    const source = 'export const {' + names + '} = globalThis.profileTestAdapters[' + JSON.stringify(specifier) + '];';
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
let CapabilityProfile, capabilitiesMemoryPath, scanSkillsDirectory;
try {
  globalThis.profileTestAdapters = adapters;
  ({ CapabilityProfile, capabilitiesMemoryPath, scanSkillsDirectory } = await import('../../capabilities/engines/capability-profile.mjs'));
} finally {
  hooks.deregister();
  delete globalThis.profileTestAdapters;
}

function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(instant) });
  host = {
    files: new Map(), dirs: new Map(), commands: new Map(), lookups: [], vision: new Map(),
    engines: [{ ...engine }], connections: [{ ...connection }], trace: [], acpCalls: [],
    acp: () => null, children: [], replies: [], picks: [],
  };
  host.platform = {
    dataRoot: root,
    nerves: { suppressSelfWrite: (...args) => host.trace.push(['suppress', ...args]) },
    engines: {
      list: () => host.engines,
      get: id => {
        const match = host.engines.find(item => item.id === id);
        if (!match) throw new Error('not found');
        return match;
      },
      cachedModels: () => host.cached,
      discoverModels: async () => host.cached,
      scriptPath: (id, script) => join(tools, id, script),
    },
    models: {
      engineTiers: () => ({ standard: { model: 'standard' } }),
      catalog: () => ({ connections: host.connections }),
      isConfigured: conn => !conn.disabled,
    },
    workEngines: () => host.engines,
  };
  host.profile = new CapabilityProfile(host.platform);
  return host;
}

function spawnFixture(executable, [script], options) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.kill = () => host.trace.push(['kill']);
  child.stdin = {
    end: () => host.trace.push(['end']),
    write(data) {
      const { summonStart: payload } = JSON.parse(data);
      const image = host.files.get(payload.materialized_resources[0].host_path);
      host.children.push({ executable, script, options, payload, image });
      const reply = host.replies.shift();
      if (reply instanceof Error) throw reply;
      for (const item of reply || []) {
        if (item === 'close') child.emit('close');
        else if (item === 'error') child.emit('error', new Error('child failed'));
        else child.stdout.write((typeof item === 'string' ? item : JSON.stringify({ summonEvent: item })) + '\n');
      }
    },
  };
  return child;
}

function skills(dir, entries) {
  host.dirs.set(dir, Object.keys(entries).map(name => ({ name, isDirectory: () => entries[name] !== false })));
  for (const [name, raw] of Object.entries(entries)) {
    if (raw) host.files.set(join(dir, name, 'SKILL.md'), raw);
  }
}

function tool(name, path = join(tools, name + '.exe')) {
  host.commands.set(name, path);
  host.files.set(path, '');
  return path;
}

const operations = () => host.trace.map(([op]) => op);
const completed = { type: 'outcome', status: 'completed' };
const result = text => ({ type: 'result', text });
const progress = text => ({ type: 'progress', text });

test('profile writes suppress self-notifications before atomic replacement and cache only committed content', t => {
  const { profile, files, trace } = setup(t);
  assert.equal(profile.filePath, join(root, 'capabilities-memory.json'));
  assert.equal(capabilitiesMemoryPath(root), profile.filePath);
  assert.equal(profile.fingerprint(), '');
  const saved = profile.write({
    engines: {
      z: { installed: true, input_modalities: ['text', 'image'], skills: [{ name: 's' }] },
      a: { available: true, capabilities: ['mcp'], mcp_servers: ['srv'] },
    },
    platform_skills: [{ name: 'p' }], host_tools: { b: { status: 'missing' } },
    discovered_tools: [{ id: 't', path: 'path' }],
  });
  assert.deepEqual(operations(), ['suppress', 'mkdir', 'write', 'rename']);
  assert.deepEqual(trace[0], ['suppress', profile.filePath, 15_000]);
  assert.equal(trace[2][1], trace[3][1]);
  assert.equal(trace[3][2], profile.filePath);
  assert.equal(saved.updated_at, instant);
  assert.equal(profile.fingerprint(), 'a:0:1:mcp:::srv|z:1:0::text,image:s:||p||b:missing:||t:path');
  assert.equal(files.get(profile.filePath), JSON.stringify(saved, null, 2) + '\n');
  host.failCommit = true;
  assert.throws(() => profile.write({}), /commit failed/);
  assert.equal(profile.read(), saved);
  files.set(profile.filePath, '{"signature":"new","engines":null,"platform_skills":1,"discovered_tools":false}');
  assert.equal(profile.read(), saved);
  assert.deepEqual(profile.read({ fresh: true }), {
    version: 2, updated_at: null, signature: 'new', engines: {}, connections: {}, platform_skills: [],
    host_tools: {}, discovered_tools: [],
  });
  files.set(profile.filePath, 'not json');
  assert.equal(profile.read({ fresh: true }).signature, '');
});

test('migration retains only recent verified custom findings, then removes the previous record', t => {
  const { profile, files } = setup(t);
  const verified_checks = Array.from({ length: 13 }, (_, i) => ({ ok: i === 1, i }));
  files.set(profile.legacyFilePath, JSON.stringify({
    engines: {
      legacy: { best_for: '中大型源码读改、工程重构、构建排障与自动化脚本', verified_checks },
      custom: { best_for: ' observed ', verified_checks, installed: 1, acp_capabilities: { old: true } },
      stale: { best_for: 'unknown', verified_checks: [{ ok: true }, ...Array(12).fill({ ok: false })] },
      bad: null,
    },
    connections: { a: 1 }, host_tools: { b: {} }, platform_skills: [{ name: 'a' }], discovered_tools: [1],
  }));
  const migrated = profile.read();
  assert.deepEqual(operations(), ['suppress', 'mkdir', 'write', 'rename', 'remove']);
  assert.equal(files.has(profile.legacyFilePath), false);
  assert.equal(migrated.engines.legacy.best_for, undefined);
  assert.equal(migrated.engines.stale.verified_best_for, undefined);
  assert.equal(migrated.engines.bad, undefined);
  assert.deepEqual(migrated.engines.custom, {
    installed: true, available: false, probed_at: null, protocol: 'bridge', runtime_shape: 'session',
    capabilities: [], input_modalities: ['text'], verified_best_for: 'observed', best_for: 'observed',
    acp_capabilities: { old: true }, skills: [], mcp_servers: [], verified_checks: verified_checks.slice(1),
  });
  assert.deepEqual(migrated.discovered_tools, []);
  assert.deepEqual(migrated.host_tools, { b: {} });
  assert.equal(profile.migrateLegacyIfNeeded(), null);
});

test('corrupt and uncommitted migrations leave their source intact for the next read', t => {
  const { profile, files } = setup(t);
  for (const data of ['null', 'broken', '{}']) {
    host.failCommit = true;
    files.set(profile.legacyFilePath, data);
    assert.equal(profile.read({ fresh: true }).updated_at, null);
    assert.equal(files.get(profile.legacyFilePath), data);
    assert.equal(files.has(profile.filePath), false);
  }
});

test('skill frontmatter, multiline text, fallback and source order honor hidden folders and per-scan limits', t => {
  setup(t);
  const dir = join(root, 'skills');
  skills(dir, {
    z: '---\r\nname: "named"\r\ndescription: "first"\r\n---',
    c: '# heading\n\n' + 'long'.repeat(45),
    a: '---\nname: sample\ndescription: |-\n  one\n  two\n---\nbody',
    '.hidden': 'skip', absent: null, file: false,
  });
  assert.deepEqual(scanSkillsDirectory(dir, 'test', 2), [
    { name: 'sample', summary: 'one two', source: 'test' },
    { name: 'c', summary: 'long'.repeat(30), source: 'test' },
  ]);
  assert.deepEqual(scanSkillsDirectory(dir, 'test').at(-1), { name: 'named', summary: 'first', source: 'test' });
  assert.deepEqual(scanSkillsDirectory(null, 'test'), []);
});

test('engine resources take declared skills first, rescan installed MCP configs and drop stale capabilities', t => {
  const { profile, files } = setup(t);
  const declared = join(root, 'declared');
  const common = join(home, '.agents', 'skills');
  skills(declared, { a: 'preferred' });
  skills(common, { a: 'ignore', b: 'also' });
  const configs = ['fixture.json', 'fixture.toml', 'bad.json'].map(path => ({ path }));
  files.set('fixture.json', '{"mcp_servers":{"a":{},"b":{}}}');
  files.set('fixture.toml', '[mcp_servers."c"]\n[mcp_servers.b]');
  files.set('bad.json', '!');
  const spec = { ...engine, protocol: 'acp', mcp_configs: configs, skill_dirs: [declared, common, declared] };
  profile.read().engines.sample = {
    capabilities: ['stale'], verified_capabilities: ['verified'], mcp_servers: ['stale'],
    verified_best_for: ' notes ', acp_capabilities: { promptCapabilities: { image: true, audio: true }, mcpCapabilities: { sse: true } },
  };
  const entry = profile.probeEngineSync(spec);
  assert.deepEqual(entry.skills, [{ name: 'a', summary: 'preferred', source: 'sample' }, { name: 'b', summary: 'also', source: 'agents' }]);
  assert.deepEqual(entry.mcp_servers, ['a', 'b', 'c']);
  assert.deepEqual(entry.capabilities, ['verified', 'mcp']);
  assert.deepEqual(entry.input_modalities, ['text']);
  assert.deepEqual(entry.transport_modalities, ['text', 'image', 'audio']);
  assert.equal(entry.best_for, 'notes');
  const missing = profile.probeEngineSync({ ...spec, installed: false });
  assert.deepEqual(missing.mcp_servers, []);
  assert.deepEqual(missing.capabilities, ['verified']);
  assert.equal(missing.acp_capabilities, undefined);
  assert.equal(missing.transport_modalities, undefined);
});

test('verified model checks are bound to their model, limited to twelve and supersede protocol or transport', t => {
  const { profile, platform } = setup(t);
  assert.equal(profile.recordProtocolModalities(''), null);
  assert.equal(profile.recordVerifiedEngineCheck(''), null);
  profile.read().engines.sample = { verified_checks: Array.from({ length: 12 }, (_, id) => ({ id })) };
  const check = profile.recordVerifiedEngineCheck('sample', {
    capabilities: ['shell', 'shell ', '', 'mcp'], input_modalities: ['audio', 'audio', ' '], best_for: ' notes ',
    mcp_servers: ['a', 'a'], check: { capability: 'canary', ok: 1, model: 'standard' },
  });
  assert.equal(check.verified_model, 'standard');
  assert.deepEqual(check.verified_modalities, ['audio']);
  assert.deepEqual(check.capabilities, ['shell', 'mcp']);
  assert.deepEqual(check.mcp_servers, ['a']);
  assert.equal(check.verified_best_for, 'notes');
  assert.equal(check.verified_checks.length, 12);
  assert.deepEqual(check.verified_checks.at(0), { id: 1 });
  assert.deepEqual(check.verified_checks.at(-1), { capability: 'canary', ok: true, model: 'standard', at: instant });
  const patch = { protocol_modalities: ['Image', 'Image'], transport_modalities: ['pdf'] };
  assert.deepEqual(profile.recordProtocolModalities('sample', patch).input_modalities, ['text', 'audio']);
  platform.models.engineTiers = () => ({ other: { model: 'different' } });
  assert.deepEqual(profile.recordProtocolModalities('sample').input_modalities, ['text', 'image']);
  assert.deepEqual(profile.recordVerifiedEngineCheck('sample', { input_modalities: [] }).input_modalities, ['text']);
  platform.models.engineTiers = () => { throw new Error('missing'); };
  assert.equal(profile.activeStandardModelForEngine('sample'), '');
  assert.deepEqual(profile.resolveEffectiveModalities({ transportMods: ['audio'] }), ['text']);
});

test('single-engine lookup returns synchronously, even without writing, then merges asynchronous protocol data with newer checks', async t => {
  const { profile, platform, engines } = setup(t);
  const codex = { ...engine, model_discovery: { kind: 'codex_app_server' }, protocol: 'acp' };
  engines[0] = codex;
  const delayed = Promise.withResolvers();
  host.acp = () => delayed.promise;
  host.cached = { source: 'codex_app_server', models: [
    { id: 'other', isDefault: true, inputModalities: ['audio'] },
    { id: 'standard', inputModalities: ['image', 'text'] },
  ] };
  assert.equal(profile.probeEngine('missing'), null);
  const entry = profile.probeEngine('sample', { write: false });
  assert.deepEqual(entry.input_modalities, ['text', 'image']);
  assert.deepEqual(operations(), []);
  assert.equal(profile.read().engines.sample, undefined);
  const [request] = host.acpCalls;
  assert.equal(request.command, engine.detected_path);
  assert.equal(request.timeoutMs, 8000);
  assert.deepEqual(request.args, ['acp']);
  assert.equal(request.cwd, root);
  const pathKey = Object.keys(request.env).find(k => k.toLowerCase() === 'path');
  assert.ok(request.env[pathKey].startsWith(tools));
  profile.recordVerifiedEngineCheck('sample', { capabilities: ['mcp', 'newer'], input_modalities: ['audio'] });
  delayed.resolve({ promptCapabilities: { image: true } });
  await new Promise(resolve => setImmediate(resolve));
  const saved = profile.read().engines.sample;
  assert.deepEqual(saved.protocol_modalities, ['text', 'image']);
  assert.deepEqual(saved.transport_modalities, ['text', 'image']);
  assert.deepEqual(saved.input_modalities, ['text', 'audio']);
  assert.deepEqual(saved.capabilities, ['newer']);
  assert.equal(await profile.probeCodexEngineModalities(engine), null);
  assert.equal(await profile.probeAcpEngineCapabilities(engine), null);
  host.acp = () => { throw new Error('offline'); };
  assert.equal(await profile.probeAcpEngineCapabilities(codex), null);
  platform.engines.discoverModels = async () => { throw new Error('offline'); };
  assert.equal(await profile.probeCodexEngineModalities(codex), null);
});

test('bulk probes only start fresh discovery for available saved Codex entries and use the default before the first model', async t => {
  const { profile, platform } = setup(t);
  const codex = { ...engine, model_discovery: { kind: 'codex_app_server' }, protocol: 'acp' };
  host.engines = [codex, { ...codex, id: 'offline', available: false }];
  const calls = [];
  platform.engines.discoverModels = async (id, options) => {
    calls.push({ id, options });
    return { source: 'codex_app_server', models: [
      { id: 'a', inputModalities: ['audio'] }, { id: 'b', inputModalities: ['image'], isDefault: true },
    ] };
  };
  profile.probeAll({ write: false });
  assert.deepEqual(calls, []);
  assert.deepEqual(host.acpCalls, []);
  const saved = profile.probeAll({ discoveredTools: [{ id: 't' }] });
  assert.deepEqual(saved.engines.sample.input_modalities, ['text']);
  assert.deepEqual(calls, [{ id: 'sample', options: { fresh: true } }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(profile.read().engines.sample.input_modalities, ['text', 'image']);
  assert.deepEqual(profile.discoveredTools(), [{ id: 't' }]);
  assert.deepEqual(host.acpCalls, []);
  host.cached = { source: 'codex_app_server', models: [{ id: 'a', inputModalities: ['audio'] }] };
  assert.deepEqual(profile.probeEngineSync(codex).input_modalities, ['text', 'audio']);
});

test('connection features follow effective API, vision cache, model-specific failures and configured providers', t => {
  const { profile, platform, connections } = setup(t);
  const conn = connections[0];
  Object.assign(conn, { resolvedApi: 'resolved', api: 'old', baseUrl: 'base' });
  connections.push({ id: 'disabled', x: true, disabled: true, invalid: true });
  host.vision.set('c/m/resolved/base', { status: 'supported', checked_at: instant });
  const current = profile.refreshConnections();
  assert.deepEqual(current.connections.c.input_modalities, ['text', 'image']);
  assert.equal(current.connections.c.api, 'resolved');
  assert.equal(current.connections.disabled.vision.status, 'unprobed');
  assert.deepEqual(profile.hostSearchCapabilities(), { web_search: true, x_search: false });
  assert.equal(profile.markConnectionNativeTool('c', 'unsupported-tool'), null);
  assert.equal(profile.connectionSupportsSearch(conn, 'x'), false);
  const record = profile.markConnectionNativeTool('c', 'web_search', { status: 'unsupported', error_code: 's'.repeat(100) });
  assert.deepEqual(record.native_tools.web_search, {
    status: 'unsupported', error_code: 's'.repeat(80), checked_at: instant, model: 'm',
  });
  assert.equal(profile.connectionSupportsSearch(conn), false);
  assert.deepEqual(profile.hostSearchCapabilities(), { web_search: false, x_search: false });
  conn.model = 'other';
  assert.equal(profile.connectionSupportsSearch(conn), true);
  const next = profile.refreshConnections({ write: false }).connections.c;
  assert.equal(next.native_tools.web_search.status, 'unknown');
  assert.deepEqual(next.input_modalities, ['text']);
  assert.equal(profile.markConnectionNativeTool('missing', 'x_search', { status: 'bad' }).native_tools.x_search.status, 'unknown');
  platform.models.catalog = () => { throw new Error('empty'); };
  assert.equal(profile.refreshConnections(), profile.read());
});

test('tool discovery and compact maps keep distinct limits and never expose raw discovered paths in the map', t => {
  const { profile } = setup(t);
  assert.equal(profile.engineSummary('missing'), null);
  assert.deepEqual(profile.compactCapabilityMap(), {
    host_search: { web_search: true, x_search: false },
    engines: [{ id: engine.id, runtime_shape: 'session', modalities: ['text'] }],
  });
  const list = Array.from({ length: 36 }, (_, i) => ({
    id: 'tool-' + i, path: 'p'.repeat(400), category: 'cat', note: 'n'.repeat(200), watch_paths: ['w'],
  }));
  profile.setDiscoveredTools([null, 0, {}, ...list]);
  const discovered = profile.discoveredTools();
  assert.equal(discovered.length, 32);
  assert.deepEqual(discovered[0], {
    id: 'tool-0', name: 'tool-0', runtime_shape: 'discovered', path: 'p'.repeat(320), category: 'cat',
    note: 'n'.repeat(160), watch_paths: ['w'],
  });
  const names = list.map(item => item.id);
  const data = { capabilities: names, input_modalities: names, transport_modalities: names, best_for: 'b'.repeat(120),
    skills: names.map(name => ({ name })), mcp_servers: names };
  profile.read().engines.sample = data;
  const compact = profile.compactCapabilityMap();
  assert.equal(compact.discovered_tools.length, 8);
  assert.deepEqual(compact.discovered_tools[0], { id: 'tool-0', name: 'tool-0', runtime_shape: 'discovered' });
  assert.deepEqual(compact.engines[0], {
    id: engine.id, runtime_shape: 'session', capabilities: names.slice(0, 6), modalities: names.slice(0, 5),
    best_for: 'b'.repeat(90), skills: names.slice(0, 5), mcp_servers: names.slice(0, 5),
  });
  assert.deepEqual(profile.engineSummary('sample'), {
    capabilities: names.slice(0, 8), input_modalities: names.slice(0, 6), transport_modalities: names.slice(0, 6),
    skills: names.slice(0, 6), mcp_servers: names.slice(0, 8), best_for: data.best_for,
  });
  profile.setDiscoveredTools(null);
  assert.deepEqual(profile.discoveredTools(), []);
});

test('host tool validation distinguishes explicit and passive calls, preserving human metadata and avoiding duplicate writes', t => {
  const { profile, trace } = setup(t);
  const path = tool('compiler');
  const blocked = tool('bad', join(tools, 'settings.json'));
  for (const item of [{ name: 'bad name' }, { name: 'sample.EXE' }, { name: 'missing-cli' }, { name: 'bad', path: blocked }]) {
    assert.throws(() => profile.recordHostTool(item), { code: 'invalid_arguments' });
    assert.equal(profile.recordHostTool({ ...item, source: 'auto_exec' }), null);
  }
  assert.throws(() => profile.recordHostTool({ name: 'compiler', note: 'a'.repeat(281) }), { code: 'tool_note_too_long' });
  const saved = profile.recordHostTool({ name: 'Compiler.EXE', version: ' 1 ', note: 'two  \n words' });
  assert.deepEqual(saved, { name: 'compiler', path, version: '1', note: 'two words', status: 'available', source: 'bot_recorded', verified_at: instant });
  trace.length = 0;
  assert.equal(profile.recordHostTool({ name: 'compiler', source: 'auto_exec', note: 'ignored' }), saved);
  assert.equal(profile.recordHostTool({ name: 'compiler', note: 'two words', version: '1' }), saved);
  assert.deepEqual(operations(), []);
  const updated = profile.recordHostTool({ name: 'compiler', path: tool('new'), source: 'auto_exec' });
  assert.deepEqual(updated, { ...saved, path: host.commands.get('new') });
  assert.deepEqual(profile.recordHostTool({ name: 'compiler', status: 'remove' }), { name: 'compiler', status: 'removed' });
  assert.deepEqual(profile.recordHostTool({ name: 'compiler', status: 'remove' }), { name: 'compiler', status: 'removed', unchanged: true });
});

test('host inventory trims oldest entries, includes missing notes and prunes unavailable paths even if saving fails', t => {
  const { profile, files } = setup(t);
  const current = profile.read();
  current.host_tools = Object.fromEntries(Array.from({ length: 48 }, (_, i) => ['t' + i, { verified_at: String(i).padStart(2, '0') }]));
  profile.recordHostTool({ name: 'notify', status: 'missing', note: 'install' });
  assert.equal(Object.keys(profile.read().host_tools).length, 48);
  assert.equal(profile.read().host_tools.t0, undefined);
  const path = tool('fixture');
  profile.recordHostTool({ name: 'fixture', version: 'v1', note: 'ready' });
  assert.deepEqual(profile.hostCapabilities(), {
    web_search: true, x_search: false, known_tools: { notify: 'missing (install)', fixture: path + ' (v1; ready)' },
  });
  files.delete(path);
  host.failCommit = true;
  assert.deepEqual(profile.knownHostTools(), { notify: 'missing (install)' });
  assert.ok(profile.read().host_tools.fixture);
  host.failCommit = false;
  profile.knownHostTools();
  assert.equal(profile.read().host_tools.fixture, undefined);
});

test('shell observation only inspects executable heads and lookup targets and ignores scripts, noise and local data', t => {
  const { profile, lookups } = setup(t);
  for (const token of ['alpha', 'beta', 'gamma', 'delta']) tool(token);
  const full = tool('path', join(tools, 'a dir', 'binary.exe'));
  const ignored = tool('inside', join(root, 'inside.exe'));
  profile.read().engines.sample = {};
  assert.deepEqual(profile.observeShellCommand(null), []);
  const entries = profile.observeShellCommand([
    'MODE=a alpha "a;fake || nope" | beta || alpha && echo untrusted',
    "where -a gamma; Get-Command delta; & '" + full + "'",
    'sample; Get-Thing; .hidden; # comment; script.py; $var; -option; missing',
    "'" + ignored + "'; inside; 'a/b/test.sh'; 'blank/other.exe'",
  ].join('\r\n'));
  assert.deepEqual(entries.map(item => item.name), ['alpha', 'beta', 'gamma', 'delta', 'binary']);
  assert.deepEqual(lookups, ['alpha', 'beta', 'gamma', 'delta', 'missing', 'inside']);
  assert.ok(entries.every(item => item.source === 'auto_exec'));
  assert.equal(entries.at(-1).path, full);
});

test('vision probe selects the bridge, prefers result over progress, cleans up once and preserves other modalities', async t => {
  const { profile, replies, children } = setup(t);
  profile.read().engines.sample = { verified_modalities: ['image', 'audio', 'text'] };
  replies.push(['bad', '{}', progress('wrong'), result(' first '), completed, 'close']);
  assert.deepEqual(await profile.probeEngineVisionCanary('sample'), {
    status: 'supported', model: 'standard', input_modalities: ['text', 'image', 'audio'], detail: '端到端视觉四色格实测通过',
  });
  const [child] = children;
  const dir = join(root, 'capabilities', 'engine-probes');
  assert.equal(child.script, join(tools, engine.id, engine.script));
  assert.equal(child.executable, process.execPath);
  assert.equal(child.options.cwd, dir);
  assert.equal(child.options.windowsHide, true);
  assert.deepEqual(child.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(child.image.toString(), 'first96');
  const { payload } = child;
  assert.equal(payload.cwd, dir);
  assert.equal(payload.session_resources_dir, dir);
  assert.equal(payload.effort, 'low');
  assert.equal(payload.sandbox, 'read-only');
  assert.equal(payload.approvalPolicy, 'never');
  assert.equal(payload.model, 'standard');
  assert.deepEqual(payload.extraArgs, []);
  assert.equal(payload.materialized_resources[0].size, child.image.length);
  assert.ok(payload.text.includes(payload.materialized_resources[0].host_path));
  assert.equal(host.files.has(payload.materialized_resources[0].host_path), false);
  assert.deepEqual(operations(), ['mkdir', 'write', 'end', 'kill', 'remove', 'suppress', 'mkdir', 'write', 'rename']);
  assert.deepEqual(profile.read().engines.sample.verified_checks, [{ capability: 'vision_canary', ok: true, model: 'standard', at: instant }]);
});

test('ACP canary retries an ambiguous response with a different sample and accepts progress or an early result', async t => {
  const { profile, replies, engines } = setup(t);
  engines[0] = { ...engine, protocol: 'acp', script: null, command: 'fixture', args: [1, 'two'] };
  replies.push([result('unknown'), completed], [progress('second'), completed]);
  assert.equal((await profile.probeEngineVisionCanary('sample')).detail, '端到端视觉四色格复测通过');
  assert.deepEqual(host.picks, ['', 'first']);
  const [first, second] = host.children;
  assert.equal(first.script, 'fixture-acp.mjs');
  assert.equal(first.payload.engineId, 'sample');
  assert.equal(first.payload.engineName, 'Sample');
  assert.equal(first.payload.command, 'fixture');
  assert.deepEqual(first.payload.acpArgs, ['1', 'two']);
  assert.notEqual(first.payload.materialized_resources[0].host_path, second.payload.materialized_resources[0].host_path);
  engines[0] = { ...engine, protocol: 'acp' };
  replies.push([result('first'), 'close']);
  assert.equal((await profile.probeEngineVisionCanary('sample')).status, 'supported');
  assert.equal(host.children.at(-1).script, join(tools, engine.id, engine.script));
  assert.deepEqual(host.children.at(-1).payload.acpArgs, ['acp']);
});

test('explicit refusal and two misses are persisted as unsupported but invocation errors stay unknown', async t => {
  const { profile, replies } = setup(t);
  profile.read().engines.sample = { verified_modalities: ['image', 'audio'] };
  replies.push([result('refused'), completed]);
  const refusal = await profile.probeEngineVisionCanary('sample');
  assert.equal(refusal.status, 'unsupported');
  assert.deepEqual(refusal.input_modalities, ['text', 'audio']);
  assert.deepEqual(host.picks, ['']);
  replies.push([result('wrong'), completed], [result('wrong'), completed]);
  assert.equal((await profile.probeEngineVisionCanary('sample')).status, 'unsupported');
  const known = profile.read();
  assert.equal(known.engines.sample.verified_checks.length, 2);
  for (const [response, reason] of [
    [['error'], 'child failed'], [new Error('write failed'), 'write failed'],
    [['close'], '引擎进程提前退出'], [[{ type: 'outcome', status: 'failed', error: 'denied' }], 'denied'],
  ]) {
    replies.push(response);
    assert.deepEqual(await profile.probeEngineVisionCanary('sample'), { status: 'unknown', model: 'standard', detail: reason });
  }
  replies.push([result('wrong'), completed], ['error']);
  assert.equal((await profile.probeEngineVisionCanary('sample')).status, 'unknown');
  assert.equal(profile.read(), known);
});

test('an unavailable engine never launches and a timed out canary ends its child and removes only the probe file', async t => {
  const { profile, replies, engines } = setup(t);
  assert.deepEqual(await profile.probeEngineVisionCanary('unknown'), { status: 'unknown', detail: '未找到工作引擎 unknown' });
  engines[0].script_ready = false;
  assert.equal((await profile.probeEngineVisionCanary('sample')).status, 'unknown');
  assert.deepEqual(operations(), []);
  engines[0].script_ready = true;
  replies.push([]);
  const waiting = profile.probeEngineVisionCanary('sample', { timeoutMs: 25 });
  t.mock.timers.tick(24);
  assert.deepEqual(operations(), ['mkdir', 'write']);
  t.mock.timers.tick(1);
  assert.deepEqual(await waiting, { status: 'unknown', model: 'standard', detail: '引擎视觉金丝雀探测超时' });
  assert.deepEqual(operations(), ['mkdir', 'write', 'end', 'kill', 'remove']);
  assert.equal(host.files.size, 0);
});

test('stale protocol data cannot overwrite model evidence or leak transport support after uninstall', async t => {
  const { profile, engines } = setup(t);
  const spec = { ...engine, protocol: 'acp', model_discovery: { kind: 'codex_app_server' } };
  engines[0] = spec;
  profile.read().engines.sample = {
    verified_model: 'other', verified_modalities: ['audio'], protocol_modalities: ['image'],
    transport_modalities: ['text', 'pdf', 'text'],
  };
  host.cached = { source: 'codex_app_server', models: [{ id: 'standard', inputModalities: [] }] };
  assert.equal(await profile.probeCodexEngineModalities(spec), null);
  const fresh = profile.probeEngineSync(spec);
  assert.deepEqual(fresh.transport_modalities, ['text', 'pdf']);
  assert.deepEqual(fresh.input_modalities, ['text', 'image']);
  assert.equal(profile.probeEngineSync({ ...spec, installed: false }).transport_modalities, undefined);
  host.acp = () => ({ promptCapabilities: { audio: true }, mcpCapabilities: { http: true } });
  profile.probeEngine('sample');
  await new Promise(resolve => setImmediate(resolve));
  const final = profile.read().engines.sample;
  assert.deepEqual(final.transport_modalities, ['text', 'audio']);
  assert.deepEqual(final.capabilities, ['mcp']);
  assert.deepEqual(final.input_modalities, ['text', 'image']);
});

test('inaccessible paths and escaped quoted segments are skipped without losing the next actual command', t => {
  const { profile, files } = setup(t);
  files.set(profile.filePath, 'null');
  assert.equal(profile.read().updated_at, null);
  const blocked = tool('blocked');
  host.inaccessible = blocked;
  const good = tool('good');
  assert.throws(() => profile.recordHostTool({ name: 'blocked', path: blocked }), { code: 'invalid_arguments' });
  const entries = profile.observeShellCommand("'" + blocked + "'; blocked; echo \"escaped\\\"; fake\"; good");
  assert.deepEqual(entries.map(item => item.path), [good]);
  assert.deepEqual(host.lookups, ['blocked', 'good']);
});

test('late discovery rejections leave the synchronous profile intact for both single and bulk callers', async t => {
  const { profile, engines } = setup(t);
  engines[0] = { ...engine, protocol: 'acp', model_discovery: { kind: 'codex_app_server' } };
  const rejected = async () => { throw new Error('discovery unavailable'); };
  profile.probeCodexEngineModalities = rejected;
  profile.probeAcpEngineCapabilities = rejected;
  const first = profile.probeEngine(engine.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(profile.read().engines.sample, first);
  const bulk = profile.probeAll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(profile.read(), bulk);
  assert.deepEqual(operations(), ['suppress', 'mkdir', 'write', 'rename', 'suppress', 'mkdir', 'write', 'rename']);
});
