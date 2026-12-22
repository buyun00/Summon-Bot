import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// The catalog path is an in-memory fixture. No production account store, SDK or fallback transport loads.
const replacements = new Map([
  ['../../bot/src/agent/connections.mjs', `
    export const readConnectionCatalog = fixture => fixture.catalog;
    export const connectionModel = conn => conn;
    export const isOpenCodeConnection = () => false;
    export const officialDeepSeekCompletions = () => false;
    export const modelError = String;
    export class ModelCredentialStore {}
    export const connectionRuntime = conn => ({ models: conn.connectionStore });
  `],
  ['../../capabilities/services/web-search-fallback.mjs', `
    export const BASIC_FALLBACK_ENDPOINT = 'https://fallback.invalid';
    export const BASIC_FALLBACK_PROVIDER = 'offline';
    export const validatePublicFallbackUrl = () => ({ ok: true });
    export const runBasicFallbackSearch = args => ({ channel: 'offline', ...args });
  `],
].map(([path, source]) => [new URL(path, import.meta.url).href, source]));

const hooks = registerHooks({
  load(url, context, next) {
    if (!replacements.has(url)) return next(url, context);
    return { format: 'module', shortCircuit: true, source: replacements.get(url) };
  },
});
const { resolveSearchSurface, runWebSearch } = await import('../../capabilities/services/web-search.mjs')
  .finally(() => hooks.deregister());

function fixture() {
  const calls = [];
  const marks = [];
  const catalog = {
    activeId: 'local',
    connections: [
      { id: 'local', name: 'Local', model: 'chat', api: 'openai-completions', baseUrl: 'https://local.invalid' },
      { id: 'a', name: 'Remote', model: 'main', api: 'openai-responses', baseUrl: 'https://api.x.ai' },
      { id: 'b', name: 'Remote', model: 'other', kind: 'codex', api: 'openai-codex-responses' },
    ],
    searchRouting: { web_search: { prefer: ['a'] } },
  };
  const state = {
    catalog, generation: 0, profile: {}, events: [], engines: [],
    streamSimple(model, input, options) {
      return { async result() {
        const payload = await options.onPayload({ tools: [{ type: 'function' }] });
        calls.push({ id: model.id, input, payload, session: options.sessionId });
        for (const event of state.events) await options.onProviderStreamEvent(event);
        if (state.revoke) state.generation++;
        if (state.error) throw state.error;
        return { content: [{ type: 'text', text: 'answer https://example.org/text' }] };
      } };
    },
  };
  const platform = {
    models: { path: state, isConfigured: () => true },
    workEngines: () => state.engines,
    capabilityProfile: {
      refreshConnections: () => state.profile,
      connectionGeneration: () => state.generation,
      markConnectionNativeTool: (...args) => marks.push(args),
    },
  };
  const search = (args, context) => runWebSearch(platform, { query: ' a  b ', ...args }, context);
  return { platform, catalog, state, calls, marks, search };
}

function event(status, urls = [], type = 'web_search_call') {
  return {
    type: status === 'in_progress' ? 'response.output_item.added' : 'response.output_item.done',
    item: { id: 's1', type, status, action: { query: 'a b', sources: urls.map(url => ({ url })) } },
  };
}

test('search surface and execution agree on basic fallback, engine precedence and explicit routing', async () => {
  const { platform, catalog, state, calls, search } = fixture();
  const surface = resolveSearchSurface(platform);
  assert.equal(surface.basic_fallback.eligible, true);
  assert.equal(surface.other_search_connections[0].web_search.preferred, true);
  assert.deepEqual(await search({ max_results: 45 }), {
    channel: 'offline', query: 'a b', maxResults: 10, signal: null, url: null,
  });
  assert.equal((await search({ source: 'x' })).code, 'adapter_unavailable');
  assert.equal((await search({}, { internalEngineCall: true })).code, 'native_search_unavailable');
  state.engines = [{ id: 'ok', available: true }, { id: 'bad', available: true, runtime_error: 'offline' }];
  const denied = await search();
  assert.equal(denied.basic_fallback_reason, 'work_engines_available');
  assert.deepEqual(denied.available_work_engines.map(e => e.id), ['ok']);
  catalog.searchRouting.web_search.disable = ['a'];
  for (const [connection, code] of [
    ['remote', 'ambiguous_connection'], ['none', 'connection_not_found'],
    ['a', 'blocked_by_search_routing'], ['local', 'adapter_unavailable'],
  ]) assert.equal((await search({ connection })).code, code);
  assert.deepEqual(calls, []);
});

test('bound native call isolates tools, retains model override and verifies only structured sources', async () => {
  const { platform, state, calls, marks, search } = fixture();
  const surface = resolveSearchSurface(platform, { connectionId: 'a' });
  assert.deepEqual(surface.inline_native.tools.map(t => t.tool.type), ['web_search', 'x_search']);
  state.events = [event('in_progress'), event('completed', ['https://example.org/1', 'https://example.org/2'])];
  const result = await search({ max_results: 1 }, { boundModel: { connection_id: 'a', model_id: 'alt' } });
  assert.equal(result.ok, true);
  assert.equal(result.model, 'alt');
  assert.equal(result.evidence_status, 'verified_with_sources');
  assert.deepEqual(result.citations.map(c => c.url), ['https://example.org/1']);
  assert.deepEqual(result.text_urls, ['https://example.org/text']);
  assert.deepEqual(calls.map(c => c.session), ['summon-search-a']);
  assert.deepEqual(calls[0].payload.tools, [{ type: 'web_search' }]);
  assert.equal(calls[0].input.messages.length, 1);
  assert.equal(marks[0][2].evidence, 'tool_execution');
});

test('X search requires X post evidence and never substitutes ordinary web citations', async () => {
  const { state, calls, search } = fixture();
  for (const [url, degraded] of [['https://example.org/1', true], ['https://x.com/person/status/123', false]]) {
    state.events = [event('completed', [url], 'x_search_call')];
    const result = await search({ connection_id: 'a', source: 'x' });
    assert.equal(result.ok, true);
    assert.equal(result.degraded, degraded);
    assert.deepEqual(calls.at(-1).payload.tools, [{ type: 'x_search' }]);
  }
});

test('missing, partial and failed server calls never establish support', async () => {
  const { state, marks, search } = fixture();
  for (const [events, code] of [
    [[], 'search_not_executed'], [[event('in_progress')], 'search_incomplete'],
    [[event('failed')], 'provider_search_tool_error'],
  ]) {
    state.events = events;
    const result = await search({ connection: 'a' });
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
  }
  assert.deepEqual(marks.map(([, , record]) => record.availability), ['unknown']);
});

test('transient failures preserve support, protocol rejection records unsupported, cooldown skips calls', async () => {
  const { state, calls, marks, catalog, search } = fixture();
  catalog.activeId = 'a';
  state.error = Object.assign(new Error('rate limited'), { httpStatus: 429 });
  assert.equal((await search()).code, 'rate_limited');
  assert.equal(marks[0][2].status, undefined);
  state.error = Object.assign(new Error('unsupported web_search'), { httpStatus: 400 });
  assert.equal((await search({ connection: 'a' })).code, 'pinned_connection_failed');
  assert.equal(marks[1][2].status, 'unsupported');
  const cached = { status: 'supported', availability: 'rate_limited', availability_at: new Date().toISOString() };
  state.profile.connections = { a: { native_tools: { web_search: cached } } };
  assert.equal((await search({ connection: 'a' })).code, 'temporarily_unavailable');
  assert.deepEqual(calls.map(c => c.id), ['a', 'a']);
});

test('revocation during native search discards both late results and errors without writing capability records', async () => {
  const { state, marks, search } = fixture();
  state.revoke = true;
  state.events = [event('completed')];
  for (const error of [null, new Error('timeout')]) {
    state.error = error;
    const result = await search({ connection: 'b' });
    assert.equal(result.tool_execution_status, 'discarded');
    assert.equal(result.code, 'connection_revoked_or_changed');
    assert.equal(result.summary, undefined);
  }
  assert.deepEqual(marks, []);
});
