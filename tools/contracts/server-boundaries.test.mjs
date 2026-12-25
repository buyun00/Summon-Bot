import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import test from 'node:test';

// Only replace direct dependencies of the three entry points. HTTP, stores, credentials,
// model setup and the gateway's run.json stay in memory, including on startup errors.
const entries = ['capabilities/gateway/index.mjs', 'relay/src/server.mjs', 'web/backend/server.mjs']
  .map(path => new URL('../../' + path, import.meta.url).href);
const fixture = 'data:text/javascript,' + encodeURIComponent(`
  import { EventEmitter } from 'node:events';
  export const log = [];
  export let server, runner;
  export function createServer(handler) {
    log.push('http');
    server = Object.assign(new EventEmitter(), {
      handler,
      listen(port, host, ready) { log.push('listen'); this.listening = true; ready(); },
      address() { return { port: 8080 }; },
      close(done) { log.push('close'); this.listening = false; done(); },
      closeIdleConnections() {},
    });
    return server;
  }
  export const request = () => { throw new Error('unexpected proxy'); };
  export class WebSocketServer {}
  export class RelayStore {
    ensureBootstrapInvite(value) { log.push('invite'); return value; }
    close() { log.push('store.close'); }
  }
  export class HubPushService {
    async initialize() { log.push('push'); return this; }
    status() { return 'ready'; }
    async close() { log.push('push.close'); }
  }
  export class TunnelManager {
    constructor(config) { this.config = config; }
    listNodes() { return []; }
    ingestHook({ shortId, idempotencyKey }) { return { status: 202, body: { shortId, idempotencyKey } }; }
    closeAll() { log.push('tunnels.close'); }
  }
  export const createHubAccounts = () => ({
    authenticateRequest: req => req.headers.authorization ? { user: { id: 'u' }, session: {} } : null,
  });
  export const readGithubRelease = null, releaseTargets = [], frontendAssets = new Map();
  export const serveClientReleases = null, instanceProof = null, gamePrefix = '/games/', createGameExports = () => [];
  export const createWebAuth = () => () => true;
  export class RelayConnector {
    state = {};
    async initialize() { log.push('relay'); return this; }
    async close() { log.push('relay.close'); }
    activeLocalNodeId() { return 'node'; }
    async authWithHub(action, body) { return { action, body }; }
  }
  export const readFile = async () => '{}', mkdir = async () => {}, writeFile = async () => log.push('run');
  export const assertInstallationWritable = async () => {}, readInstallationState = async () => null;
  export const readUsage = null, usageRange = null, finishUsageTotals = null, emptyUsageTotals = null, USAGE_PRICING = null;
  export const setVaultEnvResolver = () => {}, setActiveRedactionKernel = () => {};
  export const createRedactionKernel = () => ({ error: value => value });
  export const archiveColdPlatformRecords = () => ({ archived: 0 });
  export class RecordStore { close() { log.push('store.close'); } }
  export class IncrementalSync {}
  export const syncPages = null, MAX_ATTACHMENT_REQUEST_BYTES = 1024;
  export class AttachmentStore {
    async uploadStream(req, { name }) {
      if (!name) throw Object.assign(new Error('missing name'), { status: 400 });
      return { name };
    }
  }
  export class SecretService { async hydrate() { log.push('hydrate'); } attach() {} }
  export class SecretBroker { revokeAll() { log.push('revoke'); } }
  export class ModelConnections {
    async initialize() { log.push('models'); return this; }
    attach() {}
    async refreshUsage() { log.push('warm'); }
    async pauseUsage() { log.push('pause'); }
    async probeActiveChatModelsOnStartup() { log.push('probe'); }
    close() {}
  }
  export class SummonPlatform {
    attach() {}
    initializeDefaults() { log.push('defaults'); }
    recoverCalls() { log.push('recover'); }
    tick() {}
  }
  export class ChatroomService {}
  export class ExecRunner { constructor(opts) { runner = opts; } close() {} }
  export class BotRuntime { async initialize() { log.push('runtime'); } close() {} }
  export class PushService extends HubPushService {}
  export const createApi = () => async (method, path) => ({ method, path });
  export const runWebSearch = async (_, body, ctx) => ({ body, ctx });
`);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (entries.includes(context.parentURL) && !['./origins.mjs', './http.mjs', '../platform/contract.mjs'].includes(id)
      && (!id.startsWith('node:') || ['node:http', 'node:https', 'node:fs/promises'].includes(id))) {
      return { url: fixture, shortCircuit: true };
    }
    return next(id, context);
  },
});
const [mock, { startGateway }, { startRelayServer }, { startWeb }] =
  await Promise.all([fixture, ...entries].map(url => import(url))).finally(() => hooks.deregister());

async function request(url, { method = 'GET', body, headers } = {}) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method, url, headers: { host: 'localhost:8080', 'content-type': 'application/json', ...headers },
  });
  const res = Object.assign(new EventEmitter(), {
    frames: [],
    writeHead(status) { this.status = status; this.headersSent = true; },
    write(frame) { this.frames.push(frame); },
    end(value) { this.body = value && JSON.parse(value); this.ended = true; },
  });
  await mock.server.handler(req, res);
  // Gateway handlers track their promise internally instead of returning it.
  await new Promise(resolve => setImmediate(resolve));
  return res;
}

test('web initializes relay first, validates origins, separates hub errors and refuses requests during close', async t => {
  mock.log.length = 0;
  const options = { gatewayUrl: 'http://gateway.invalid', gatewayToken: 'local' };
  await assert.rejects(startWeb({ ...options, gatewayToken: '' }), /gatewayToken/);
  const web = await startWeb(options);
  t.after(async () => { if (mock.server.listening) await web.close(); });
  assert.deepEqual(mock.log, ['relay', 'http', 'listen']);
  assert.equal((await request('/hub/health')).body.localNodeId, 'node');
  assert.equal((await request('/', { headers: { host: 'other.invalid' } })).status, 403);
  assert.equal((await request('/api/internal/native-search')).status, 404);
  const login = body => request('/hub/auth/login', { method: 'POST', body });
  assert.deepEqual((await login('{}')).body, { action: 'login', body: {} });
  assert.equal((await login('[]')).status, 400);
  await web.close();
  assert.equal((await request('/hub/health')).status, 503);
  assert.deepEqual(mock.log.slice(-2), ['relay.close', 'close']);
});

test('relay keeps webhook and health public, gates user routes and ends SSE before closing the store', async t => {
  mock.log.length = 0;
  const relay = await startRelayServer({ bootstrapInvite: 'fixture' });
  t.after(async () => { if (mock.server.listening) await relay.close(); });
  assert.equal(relay.bootstrapInvite, 'fixture');
  assert.deepEqual(mock.log, ['invite', 'push', 'http', 'listen']);
  assert.equal((await request('/hub/health')).body.push, 'ready');
  assert.equal((await request('/hub/nodes')).status, 401);
  assert.equal((await request('/h/key')).status, 405);
  const hook = await request('/h/key', { method: 'POST', body: '{"idempotency_key":" a "}' });
  assert.deepEqual(hook.body, { shortId: 'key', idempotencyKey: 'a' });
  const events = await request('/hub/events', { headers: { authorization: 'fixture' } });
  relay.tunnels.config.onNodeEvent('u', 'n', { id: 1 });
  assert.deepEqual(events.frames.map(frame => JSON.parse(frame.slice(6)).type), ['connected', 'node.event']);
  await relay.close();
  assert.equal(events.ended, true);
  assert.deepEqual(mock.log.slice(-4), ['tunnels.close', 'push.close', 'close', 'store.close']);
  assert.equal((await request('/hub/health')).status, 503);
});

const roots = { dataRoot: '.', releaseRoot: '.', token: 'fixture' };

test('relay pairs and renames nodes for an authenticated user and reports malformed JSON', async t => {
  const relay = await startRelayServer();
  t.after(() => relay.close());
  const headers = { authorization: 'Bearer fixture' };
  relay.store.pairNode = (id, data) => ({ ...data, id: id + '-node' });
  relay.store.renameNode = (_, id, name) => ({ id, name });
  relay.tunnels.updateNodeName = (id, name) => { relay.tunnels.node = { id, name }; };
  relay.tunnels.describeNode = () => relay.tunnels.node;
  const paired = await request('/hub/nodes/pair', { method: 'POST', headers, body: '{"name":"old"}' });
  assert.equal(paired.status, 201);
  assert.deepEqual(paired.body, { nodeId: 'u-node', name: 'old' });
  const rename = body => request('/hub/nodes/u-node', { method: 'PATCH', headers, body });
  assert.equal((await rename('[]')).body.code, 'invalid_json');
  assert.deepEqual((await rename('{"name":"new"}')).body.node, { name: 'new', id: 'u-node' });
});

test('gateway keeps webhook replay provenance and records attachment completion or failure', async t => {
  const gateway = await startGateway(roots);
  t.after(() => gateway.close());
  const headers = { authorization: 'Bearer fixture', 'x-summon-hub-verified': '1', 'x-summon-hook-source': 'hub_replay' };
  gateway.platform.webhooks = { ingest: (id, auth, body, { source }) => ({ id, auth, body, source }) };
  const hook = await request('/h/sample', { method: 'POST', headers, body: '{"value":4}' });
  assert.deepEqual(hook.body, { id: 'sample', auth: '', body: { value: 4 }, source: 'hub_replay' });
  const recorded = [];
  gateway.platform.calls = {
    begin: () => ({ record: { id: 'file' } }),
    finish(id, status, result) { recorded.push([id, status]); return result; },
    fail(id, error) { recorded.push([id, error.status]); },
  };
  const upload = name => request('/api/attachments', {
    method: 'POST', body: 'file',
    headers: { authorization: headers.authorization, 'x-summon-protocol': '3', 'content-type': 'text/plain', 'x-attachment-name': name },
  });
  assert.deepEqual((await upload('a%20b.txt')).body, { name: 'a b.txt' });
  assert.equal((await upload('')).status, 400);
  assert.deepEqual(recorded, [['file', 'completed'], ['file', 400]]);
});

test('gateway initializes services in order and keeps the engine token isolated from ordinary requests', async t => {
  mock.log.length = 0;
  const gateway = await startGateway({ ...roots, onListening: () => mock.log.push('ready') });
  t.after(() => gateway.close());
  assert.deepEqual(mock.log, ['hydrate', 'models', 'defaults', 'recover', 'runtime', 'push', 'http', 'listen', 'ready', 'run', 'warm', 'probe']);
  const headers = { authorization: 'Bearer fixture' };
  assert.equal((await request('/api/bootstrap')).status, 401);
  assert.equal((await request('/api/bootstrap', { headers })).body.updating, false);
  assert.equal((await request('/api/rooms', { headers })).status, 426);
  assert.deepEqual((await request('/api/health', { headers })).body, { method: 'GET', path: '/api/health' });
  const config = mock.runner.getNativeSearchConfig();
  assert.equal(config.url, gateway.url + '/api/internal/native-search');
  const post = { method: 'POST', headers, body: '{}' };
  assert.equal((await request('/api/internal/native-search', post)).status, 401);
  post.headers = { authorization: 'Bearer ' + config.token };
  assert.equal((await request('/api/internal/cognition-query', post)).status, 401);
  assert.deepEqual((await request('/api/internal/native-search', post)).body, { body: {}, ctx: { internalEngineCall: true } });
  await Promise.all([gateway.close(), gateway.close()]);
  assert.deepEqual(mock.log.slice(-4), ['close', 'revoke', 'push.close', 'store.close']);
});

test('gateway startup failure cleans up before propagating the listening callback error', async () => {
  mock.log.length = 0;
  const failure = new Error('callback failed');
  await assert.rejects(startGateway({ ...roots, onListening: async () => { throw failure; } }), failure);
  assert.deepEqual(mock.log.slice(-5), ['listen', 'close', 'revoke', 'push.close', 'store.close']);
});

test('gateway drain tracks a pending request and rechecks intake after its body arrives', async t => {
  const gateway = await startGateway(roots);
  const body = Promise.withResolvers();
  t.after(() => { body.resolve(); return gateway.close(); });
  const active = [{ kind: 'session', id: 's', status: 'working' }];
  gateway.platform.installDrain = () => ({ active });
  const state = { migration_id: 'migration', phase: 'draining' };
  const req = Object.assign(Readable.from((async function* () {
    await body.promise;
    yield Buffer.from('{}');
  })()), {
    url: '/api/rooms', method: 'POST',
    headers: { authorization: 'Bearer fixture', 'x-summon-protocol': '3', 'content-type': 'application/json' },
  });
  const res = { writeHead(status) { this.status = status; }, end(text) { this.body = JSON.parse(text); } };
  mock.server.handler(req, res);
  await new Promise(resolve => setImmediate(resolve));
  const pending = await gateway.installationDrain(state);
  assert.equal(pending.ready, false);
  assert.deepEqual(pending.active.map(item => item.id), ['s', 'http']);
  active.length = 0;
  mock.log.length = 0;
  // Observe closure of intake before allowing the pending body to finish.
  await gateway.installationDrain({ ...state, intake_closed: true });
  assert.deepEqual(mock.log, ['pause', 'push.close']);
  body.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'updating');
  const drained = await gateway.installationDrain(state);
  assert.deepEqual(drained.started_calls, [{ kind: 'session', id: 's' }]);
  assert.equal(drained.ready, true);
});
