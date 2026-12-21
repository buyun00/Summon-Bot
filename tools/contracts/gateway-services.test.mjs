import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';

const user = { kind: 'user', id: 'user' };
function fixture() {
  const calls = [];
  const fn = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  const platform = {
    runtime: { resumeRecoveredRuns: fn('resume') }, nerves: { onConnectionChanged: fn('connection'), onEngineChanged: fn('engine') },
    initializeDefaults: fn('initialize'), revokeSessions: fn('revoke'),
  };
  const room = {}, models = { catalog: () => 'catalog', requireConnection: fn('require') };
  const route = createApi({ platform, models, room, emit: fn('emit') });
  const request = (method, path, body = {}, query = '') => route(method, '/api/' + path, new URLSearchParams(query), body);
  return { platform, room, models, calls, fn, request };
}

test('visibility snapshots coerce sequence numbers and ignore malformed result lists', async () => {
  const { request, platform } = fixture();
  platform.cognitionStore = { recordClientVisibilitySnapshot: value => value };
  const path = 'delivery/visibility';
  assert.deepEqual(await request('POST', path, { visible_results: 1 }), {
    user_id: 'user', device_id: 'web-default', room_id: null, last_read_seq: null, visible_results: [],
  });
  const data = { room_id: 'r', device_id: 'ios', visible_results: ['result'], last_read_seq: '4' };
  assert.deepEqual(await request('POST', path, data), { ...data, user_id: 'user', last_read_seq: 4 });
});

test('cognition and field views keep room filters, result limits and shadow counts', async () => {
  const { request, platform } = fixture();
  const room_id = 'r';
  const mandates = [{ status: 'active' }, { status: 'paused' }];
  platform.cognitionStore = {
    listClaims: () => Array(100).fill('claim'),
    listWorkCases: ({ limit }) => [limit],
    listOpenQuestions: () => Array(60).fill('question'),
    listDecisions: ({ limit }) => [{ shadow: true, limit }, {}],
    listMandates: params => params.status ? [params] : mandates,
    listUndisplayedResults: params => [params],
  };
  platform.field = {
    listTensions: value => { assert.equal(value.platform, platform); return [value.actor]; },
    listIdeas: value => [value], readRecentPulse: () => 'pulse',
  };
  platform.deliveries = { autonomousWakeStats: () => 3 };
  platform.nerves = { readProactiveSettings: () => 'settings', activeDeviceSummary: () => 'active' };
  assert.deepEqual(await request('GET', 'mandates', {}, 'room=r&status=active'), { items: [{ status: 'active', room_id }] });
  const overview = await request('GET', 'cognition/overview', {}, 'room=r');
  assert.deepEqual([overview.claims.length, overview.work_cases, overview.open_questions.length, overview.decisions[0].limit], [80, [40], 40, 40]);
  assert.deepEqual(overview.undisplayed_results, [{ user_id: 'user', room_id }]);
  assert.deepEqual(await request('GET', 'field/overview', {}, 'room=r&include_closed=1'), {
    tensions: [user], ideas: [{ room_id, includeClosed: true }], mandates,
    follow_up_actions: [], subscriptions: [], active_experiments: [], budget_ledger: null,
    recent_decisions: [{ shadow: true, limit: 100 }, {}],
    cognition_summary: {
      work_cases: 1, open_questions: 60, external_event_tensions: 0, followup_tensions: 0,
      autonomous_discoveries: 0, discovery_batches: 0, shadow_decisions: 1, calibrated_decisions: 0,
      pending_actions: 0, active_experiments: 0, subscriptions: 0, active_mandates: 1,
    },
    recent_pulse: 'pulse', wake_stats: 3, proactive_settings: 'settings', active_devices: 'active',
  });
});

test('hub detail orders enabled time reminders and only signals removed preferences', async () => {
  const { request, platform, calls } = fixture();
  const rule = { kind: 'time', scope: { kind: 'room', id: 'r' } };
  const records = {
    rooms: [{ id: 'r', name: 'Room' }], 'platform-bots': [{ id: 'b', name: 'Bot' }],
    'platform-wakeups': [{ id: 'late', enabled: true, rule }, { id: 'disabled', rule }, { enabled: true, rule: { kind: 'event' } },
      { id: 'early', bot_id: 'b', enabled: true, rule, next_due: '2000-01-01' }, { archived: true, enabled: true, rule }],
  };
  platform.store = { list: kind => records[kind] };
  platform.readSurfacePreferences = () => ['mute'];
  platform.nerves.readProactiveSettings = () => ({});
  platform.removeSurfacePreference = rule => ({ removed: rule === 'mute' });
  const detail = await request('GET', 'summon/detail');
  assert.deepEqual(detail.upcoming_reminders.map(r => [r.id, r.room_name, r.overdue]), [['early', 'Room', true], ['late', 'Room', false]]);
  assert.equal(detail.upcoming_reminders[0].bot_name, 'Bot');
  assert.deepEqual(await request('POST', 'summon/preferences/remove', { rule: 'other' }, 'rule=mute'), { ok: true, removed: false });
  assert.deepEqual(await request('DELETE', 'summon/preferences', {}, 'rule=mute'), { ok: true, removed: true });
  assert.deepEqual(calls, [['emit', 'host_profile']]);
});

test('runtime skips archived rooms, counts live work once and continues past a failed stop', async () => {
  const { request, platform, room, calls } = fixture();
  room.rooms = () => [{ id: 'r' }, { id: 'archived', archived_at: true }, { id: 'quiet' }];
  platform.activeSessionRecords = () => ['s'];
  platform.executions = { liveConversationIds: () => new Set(['c']) };
  platform.runtime.roomActivities = id => id === 'r' ? ['a', 'b'] : [];
  platform.tasks = { buildWorkState: id => id === 'r' ? { live_executions: ['e'], summary: { detail: 'running' } } : {} };
  platform.stopRoom = async (id, actor, opts) => {
    calls.push([id, actor, opts]);
    if (id === 'r') throw new Error('closed');
  };
  assert.deepEqual(await request('GET', 'runtime/activity'), {
    running: true, active_executions: 2, active_conversations: 1, active_rooms: [{ id: 'r', name: 'r', detail: 'running' }],
  });
  assert.deepEqual(await request('POST', 'runtime/stop-all'), { stopped: true, room_ids: ['quiet'] });
  assert.deepEqual(calls, [['r', user, { pauseWakeups: false }], ['quiet', user, { pauseWakeups: false }]]);
});

test('runtime falls back to session and conversation counts even without any listed rooms', async () => {
  const { request, platform, room } = fixture();
  room.rooms = () => null;
  platform.activeSessionRecords = () => [];
  assert.deepEqual(await request('GET', 'runtime/activity'), {
    running: false, active_executions: 0, active_conversations: 0, active_rooms: [],
  });
  assert.deepEqual(await request('POST', 'runtime/stop-all'), { stopped: true, room_ids: [] });
  platform.activeSessionRecords = () => ['one', 'two'];
  assert.equal((await request('GET', 'runtime/activity')).active_executions, 2);
  platform.activeSessionRecords = () => [];
  platform.executions = { liveConversationIds: () => new Set(['one']) };
  assert.equal((await request('GET', 'runtime/activity')).running, true);
});

test('capability lookup resolves the right Bot and knowledge preserves its directory', async () => {
  const { request, platform } = fixture();
  platform.store = { get: (...args) => args };
  platform.capabilities = { dir: () => 'caps', list: ({ lookupBot }) => lookupBot('bot'), get: (id, { lookupBot }) => lookupBot(id) };
  platform.knowledge = { dir: () => 'docs', list: () => ['one'] };
  assert.deepEqual(await request('GET', 'capabilities'), { dir: 'caps', items: ['platform-bots', 'bot'] });
  assert.deepEqual(await request('GET', 'capabilities/c%2F1'), ['platform-bots', 'c/1']);
  assert.deepEqual(await request('GET', 'knowledge'), { dir: 'docs', items: ['one'] });
});

test('engine discovery, updates and file writes preserve routing and event order', async () => {
  const { request, platform, models, calls, fn } = fixture();
  const item = { id: 'e', enabled: true, available: true };
  platform.engines = {
    list: fn('list', [item]), get: fn('get', item), saveAcpEngine: fn('save', item),
    setEnabled: fn('enabled', { ...item, enabled: false, available: false }),
    removeEngine: fn('remove', 'removed'), readFile: fn('read', { content: 'text' }), writeFile: fn('write', { size: 2 }),
  };
  models.engineStaminaSummary = value => value.enabled ? 10 : 0;
  models.ensureEngineRouting = fn('routing');
  assert.deepEqual(await request('GET', 'engines'), { items: [{ ...item, stamina: 10 }], discovered: [], known_tools: {} });
  assert.deepEqual(await request('GET', 'engines/e'), { ...item, stamina: 10 });
  assert.deepEqual(calls.splice(0), [['list', { fresh: true }], ['get', 'e', { fresh: true }]]);
  const emitted = [['emit', 'engine'], ['emit', 'models.changed']];
  assert.deepEqual(await request('POST', 'engines', item), { ...item, stamina: 10 });
  assert.deepEqual(calls.splice(0), [['save', item], ...emitted, ['engine', 'e', { reason: 'acp_saved', enabled: true }], ['routing', 'e']]);
  assert.equal((await request('PATCH', 'engines/e', { enabled: false })).stamina, null);
  assert.deepEqual(calls.splice(0), [['get', 'e', { fresh: true }], ['enabled', 'e', false], ...emitted, ['engine', 'e', { reason: 'disabled', enabled: false }]]);
  await request('PATCH', 'engines/e');
  assert.deepEqual(calls.splice(0), [['get', 'e', { fresh: true }], ...emitted, ['routing', 'e']]);
  assert.deepEqual(await request('GET', 'engines/e/file', {}, 'path=p'), { engine_id: 'e', content: 'text' });
  for (const method of ['PUT', 'POST']) assert.deepEqual(await request(method, 'engines/e/file', { path: 'p', content: 'ok' }), { engine_id: 'e', size: 2 });
  assert.deepEqual(calls.splice(0), [['read', 'e', 'p'], ['write', 'e', 'p', 'ok'], ['emit', 'engine'], ['write', 'e', 'p', 'ok'], ['emit', 'engine']]);
  assert.equal(await request('DELETE', 'engines/e'), 'removed');
  assert.deepEqual(calls, [['remove', 'e'], ...emitted]);
});

test('onboarding supports both spellings and resumes only the selected connection', async () => {
  const { request, platform, models, calls, fn } = fixture();
  models.select = fn('select');
  platform.startOnboarding = fn('start');
  await request('POST', 'onboarding/start', { connectionId: 'm', check_engine: 'e', skipEngine: true });
  await request('POST', 'onboarding/start', { checkEngine: 'other', choose_engine: true });
  assert.deepEqual(calls, [
    ['select', 'm'], ['initialize'], ['resume', { kind: 'model', id: 'm' }],
    ['start', { checkEngine: 'e', skipEngine: true, chooseEngine: false }],
    ['start', { checkEngine: 'other', skipEngine: false, chooseEngine: true }],
  ]);
});

test('model routing writes initialize, notify and resume only after successful saves', async () => {
  const { request, models, calls, fn } = fixture();
  Object.assign(models, {
    importLocal: fn('import', { importedId: 'one' }), save: fn('save', { savedId: 'two' }),
    saveRouting: fn('routing'), autoRecommend: fn('auto'), select: fn('select'),
  });
  const post = (path, args) => request('POST', 'model-settings/' + path, args);
  const resume = id => ['resume', { kind: 'model', id }];
  await post('local/import', { kind: 'local', activate: true });
  await post('connections', { activate: true });
  await post('routing', { mode: 'auto' });
  await post('auto-recommend', { apply: false });
  await post('active', { id: 'm' });
  assert.deepEqual(calls.splice(0), [
    ['import', 'local', { activate: true }], ['initialize'], ['connection', 'one', { reason: 'import_local' }], resume('one'),
    ['save', { activate: true }], ['initialize'], ['connection', 'two', { reason: 'saved' }], resume('two'),
    ['routing', { mode: 'auto' }], resume(null), ['auto', { apply: false, reason: 'manual' }], resume(null),
    ['select', 'm'], ['initialize'], resume('m'),
  ]);
  models.save = async () => { throw new Error('rejected'); };
  await assert.rejects(post('connections', { activate: true }), /rejected/);
  assert.deepEqual(calls, []);
});

test('inactive model edits use the submitted ID when a save has no explicit result', async () => {
  const { request, models, calls, fn } = fixture();
  models.save = fn('save');
  await request('POST', 'model-settings/connections', { id: 'fallback' });
  assert.deepEqual(calls, [
    ['save', { id: 'fallback' }], ['connection', 'fallback', { reason: 'saved' }], ['resume', { kind: 'model', id: 'fallback' }],
  ]);
});

test('connection actions always require the decoded ID before discovery, login, test or removal', async () => {
  const { request, models, calls, fn } = fixture();
  Object.assign(models, {
    remove: fn('remove', 'removed'), choices: fn('choices'), loginStatus: fn('status'),
    startLogin: fn('start'), cancelLogin: fn('cancel'), testConnection: fn('test'),
  });
  const path = 'model-settings/connections/a%2Fb';
  for (const [method, suffix, expected] of [
    ['GET', '/models', [['choices', 'a/b', true]]], ['GET', '/login', [['status', 'a/b']]],
    ['POST', '/login', [['start', 'a/b']]], ['DELETE', '/login', [['cancel', 'a/b'], ['status', 'a/b']]],
    ['POST', '/test', [['test', 'a/b']]], ['PATCH', '/login', []],
    ['DELETE', '', [['remove', 'a/b'], ['revoke', { kind: 'model', id: 'a/b' }]]],
  ]) {
    const result = await request(method, path + suffix, {}, 'discover=1');
    if (!suffix) assert.equal(result, 'removed');
    assert.deepEqual(calls.splice(0), [['require', 'catalog', 'a/b'], ...expected]);
  }
});
