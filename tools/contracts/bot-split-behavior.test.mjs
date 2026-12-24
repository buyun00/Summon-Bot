import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { memory } from './platform-fixture.mjs';
import { TensionSupervisorService } from '../../capabilities/platform/tension-supervisor.mjs';

const stubs = {
  '/model.mjs': 'export const bindModel = (_, m) => m, boundModel = (_, m) => m, lowestThinkingLevel = () => "low";',
  '/aux-tool-loop.mjs': 'export const runAuxModelWithTools = args => args.runtime.reply(args);',
  '/user-profile.mjs': 'export const userDisplayName = () => "User";',
  '/folders.mjs': 'export const collectBotContextBundle = () => ({}), listBotPrivateMemoryCatalog = () => [], readBotInstructions = () => "";',
  '/memory/store.mjs': `
    export const ROOM_GC_SOFT_CHARS = 4096, ROOM_GC_SOFT_ENTRIES = 128;
    export const readRoomMemory = () => ({ content: '', entry_count: 0 });
    export const readHostProfile = readRoomMemory, readHostExperience = readRoomMemory;
    export const resolveRoomMemoryKey = () => 'r', summarizeMemoryCatalog = () => ({ exists: false });
    export const mutateRoomMemory = () => { throw Error('unexpected mutation'); };
    export const mutateHostProfile = mutateRoomMemory, mutateHostExperience = mutateRoomMemory;
  `,
};
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (ctx.parentURL?.includes('/bot/src/')) {
      for (const [key, code] of Object.entries(stubs)) {
        if (specifier.endsWith(key)) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) };
      }
    }
    return next(specifier, ctx);
  },
});
const { RoomDreamer } = await import('../../bot/src/runtime/room-dreamer.mjs');
const { TensionSupervisorRuntime } = await import('../../bot/src/runtime/tension-supervisor.mjs');
const { FastReadRuntime } = await import('../../bot/src/runtime/fast-read.mjs');
const { ReflectionRuntime } = await import('../../bot/src/runtime/reflection-runtime.mjs');
const { collectPromptContext } = await import('../../bot/src/context/prompt-context.mjs');
const { fitRoomHistory } = await import('../../bot/src/context/room-history.mjs');
hooks.deregister();

const room = { id: 'r', mode: 'group', members: ['b'] };
const selection = { connection_id: 'c', id: 'script', contextWindow: 32000 };
const msg = { id: 'm', sequence: 1, author: { kind: 'user', id: 'user' }, text: 'sample', createdAt: '2025-01-01' };
function fixture(result) {
  const log = [];
  const record = key => (...args) => { log.push([key, ...args]); };
  const platform = {
    store: { get: kind => kind === 'rooms' ? room : null, save: record('save'), list: () => [], transaction: fn => fn() },
    models: { resolveRoomDreamer: () => selection, catalog: () => ({ roleRouting: { reflection: selection } }) },
    room: {
      lastSavedMessage: new Map([['r', msg]]), messageEventFor: m => m,
      publicHistoryForPlatform: () => ({ room, messages: [msg] }), savePublicSummary: record('summary'),
    },
    executions: { liveSessions: () => [] },
    field: { listTensions: () => [], readRecentPulse: () => [], resolveTension: record('resolve'), updateCheckState: record('defer'), recordIdea: record('idea') },
    nerves: { postDreamTension: record('post') },
    cognitionStore: { recordDecision: record('decision'), saveCursor: record('cursor'), upsertFollowUpAction: record('action') },
    resources: { acquire: () => ({ id: 'lease', finish: record('finish') }) },
  };
  const runtime = {
    platform, emit: record('emit'), clean: x => x,
    reply(args) {
      log.push(['model', args.streamOptions.usageContext.purpose]);
      return { message: { stopReason: 'stop' }, text: JSON.stringify(result), totalTokens: 13 };
    },
  };
  return { runtime, platform, log, find: key => log.find(e => e[0] === key)?.[1] };
}

function supervisorFixture(t, result) {
  const f = fixture(result);
  const { platform, runtime } = f;
  const { store } = memory(t);
  platform.store = store;
  store.save('rooms', room);
  const cards = [], sent = [];
  platform.room.send = (_, message) => { sent.push(message); return { message: { id: 'sent' } }; };
  platform.surfaceToSummon = input => { cards.push(input); return { surfaced: true, message: { id: 'hub' } }; };
  const service = platform.tensionSupervisor = new TensionSupervisorService(platform);
  const supervisor = new TensionSupervisorRuntime(runtime);
  t.after(() => supervisor.close());
  const review = () => supervisor.runRoomReview('r', service.getRecord('r').pending_triggers, new AbortController(), 'run');
  return { ...f, service, supervisor, store, cards, sent, review };
}

test('a read-only hub reply cannot reset resumed work or advance its review cursor', async t => {
  const { service, supervisor, review, platform, runtime, cards, sent } = supervisorFixture(t, {
    hub_reply: { summary: 'Report' }, public_correction: { text: 'Must not send' },
    ledger_summary: 'stale', trigger_doc_sync: { reason: 'stale' },
  });
  let stopped = true;
  platform.deliveries = { isRoomStopped: () => stopped };
  platform.room.recentMessages = () => [msg];
  service.instructSupervisor({ roomId: 'r', instruction: 'Status' });
  const respond = runtime.reply;
  runtime.reply = args => {
    stopped = false;
    service.enqueueTrigger('r', { kind: 'user_room_message' });
    return respond(args);
  };
  await review();
  assert.equal(cards[0].summary, 'Report');
  assert.equal(sent.length, 0);
  const rec = service.getRecord('r');
  assert.equal(rec.status, 'active');
  assert.equal(rec.ledger.summary, '');
  assert.deepEqual(rec.pending_triggers.map(item => item.kind), ['user_room_message']);
  assert.equal(supervisor.getOrCreateTrack('r').lastReviewedSeq, 0);
});

test('a missing policy reply is reported separately without claiming success for both cards', async t => {
  const { service, review, platform, cards } = supervisorFixture(t, {
    hub_reply: { summary: 'Both saved' },
    model_policy_decisions: [{ lease_key: 'one', action: 'allow' }],
  });
  const saved = [], notes = [];
  platform.room.getMessage = () => ({ card: { status: 'open' } });
  platform.room.updateMessageCard = (id, patch) => notes.push([id, patch.updated_status_note]);
  service.resolveModelPolicyAction = (key, action) => { saved.push([key, action]); return { status_label: 'Saved' }; };
  for (const key of ['one', 'two']) {
    service.enqueueTrigger('r', { anchor: key, kind: 'hub_decision_reply', hub_message_id: key,
      policy_lease_key: key, allowed_policy_actions: ['allow'] });
  }
  await review();
  assert.deepEqual(saved, [['one', 'allow']]);
  assert.equal(notes[0][0], 'two');
  assert.ok(notes[0][1]);
  assert.doesNotMatch(cards[0].summary, /Both saved/);
  assert.match(cards[0].summary, /one.*Saved/);
  assert.match(cards[0].summary, /two.*待澄清/);
});

test('an autonomous review defers on lease failure and settles the retry with observed usage', async t => {
  const { service, platform, review, find } = supervisorFixture(t, { verdict: 'ok' });
  service.enqueueTrigger('r', { kind: 'regular' });
  const acquire = platform.resources.acquire;
  platform.resources.acquire = () => { throw Error('no capacity'); };
  await review();
  assert.equal(find('model'), undefined);
  const [item] = service.getRecord('r').pending_triggers;
  assert.equal(item.state, 'pending');
  assert.ok(item.retry_after_ms > Date.now());
  t.mock.timers.tick(item.retry_after_ms - Date.now());
  platform.resources.acquire = acquire;
  await review();
  assert.equal(find('model'), 'tension_supervisor');
  assert.equal(find('finish').tokens, 13);
  assert.deepEqual(service.getRecord('r').pending_triggers, []);
});

test('FIFO review keeps a continuation until the last unread message and then sleeps', async t => {
  const { platform, service, supervisor, review } = supervisorFixture(t, { verdict: 'ok' });
  const track = supervisor.getOrCreateTrack('r');
  track.lastReviewedSeq = 1;
  const rows = Array.from({ length: 43 }, (_, n) => ({ ...msg, id: 'm' + n, sequence: n + 2, content: 'item' }));
  platform.room.lastSavedMessage.set('r', rows.at(-1));
  platform.room.history = { range: (_, after, end) => rows.filter(m => m.sequence > after && m.sequence <= end) };
  service.enqueueTrigger('r', { kind: 'regular' });
  for (const last of [21, 41, 44]) {
    await review();
    assert.equal(track.lastReviewedSeq, last);
    const rec = service.getRecord('r');
    assert.equal(rec.status, last === 44 ? 'dormant' : 'active');
    assert.deepEqual(rec.pending_triggers.map(item => item.kind), last === 44 ? [] : ['unread_messages_continuation']);
  }
});

for (const changed of [false, true]) {
  test('completion audit commits only the original completed revision, changed=' + changed, async t => {
    const task = { id: 'goal', room_id: 'r', status: 'completed', goal_revision: 2, done_criteria: 'handoff' };
    const { service, platform, runtime, cards, sent, review } = supervisorFixture(t, {
      hub_escalation: { task_id: task.id, summary: 'Review' },
      public_correction: { text: 'Check handoff', target_bot_id: 'b' },
    });
    platform.tasks = { get: () => task, rawForRoom: () => [task] };
    service.enqueueTrigger('r', { kind: 'normal_completion_audit', task_id: task.id, goal_revision: 2 });
    const respond = runtime.reply;
    runtime.reply = args => {
      if (changed) Object.assign(task, { status: 'active', goal_revision: 3 });
      return respond(args);
    };
    await review();
    assert.deepEqual(cards.map(c => [c.taskId, c.goalRevision]), changed ? [] : [['goal', 2]]);
    assert.deepEqual(sent.map(m => m.task_id), changed ? [] : ['goal']);
  });
}

for (const mode of ['digest', 'consolidate', 'promote']) {
  test('dream ' + mode + ' publishes only after model work and releases the room lock', async () => {
    const { runtime, log, find } = fixture({ ops: [], needs_consolidate: true, policy_ideas: [{ title: 'policy', summary: 'summary' }] });
    const dream = new RoomDreamer(runtime);
    assert.equal(dream.dispatchTension({ id: 't', room_id: 'r', meta: { dream_mode: mode } }), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(dream.activeList(), []);
    assert.equal(find('model'), 'room_dream');
    assert.equal(find('resolve'), 't', JSON.stringify(log));
    assert.equal(find('emit'), 'room_dream.completed');
    if (mode === 'digest') {
      assert.equal(find('post').mode, 'consolidate');
      assert.equal(log.find(e => e[0] === 'summary')[4], 'm');
    }
    if (mode === 'promote') assert.equal(find('idea').title, 'policy');
  });
}

for (const discovery of [true, false]) {
  test('shadow ' + (discovery ? 'discovery' : 'reflection') + ' accounts for the lease without real dispatch', async () => {
    const { platform, runtime, log, find } = fixture({ chosen_option: 'investigate' });
    platform.cognitionResolver = { buildDiscoveryDirectory: () => ({
      as_of: 'stamp', signals_has_more: true, signals_cursor_at: 'at', signals_cursor_id: 'id',
      work_cases_catalog: { has_more: true, cursor_at: 'case-at', cursor_id: 'case-id' },
    }) };
    const run = new ReflectionRuntime(runtime);
    const request = () => discovery ? run.enqueueDiscovery({ batchId: 'batch', shadow: true })
      : run.enqueue({ problemId: 'q', record: { evidence_version: 5 }, shadow: true });
    assert.ok(request().queued);
    assert.equal(request().queued, false);
    await Promise.all([...run.active.values()].map(item => item.done));
    assert.deepEqual(run.activeList(), []);
    assert.equal(find('decision')?.shadow, true, JSON.stringify(log));
    assert.equal(find('decision').chosen_option, 'investigate');
    assert.equal(find('finish').tokens, 13);
    assert.equal(find('action'), undefined);
    if (discovery) {
      assert.equal(find('cursor'), 'discovery_shadow:global');
      const cursor = log.find(e => e[0] === 'cursor')[2];
      assert.deepEqual([cursor.last_reviewed_at, cursor.last_signal_id], ['at', 'id']);
      assert.deepEqual([cursor.case_cursor_at, cursor.case_cursor_id, cursor.case_offset], ['case-at', 'case-id', 0]);
    }
  });
}

test('fast-read routes an addressed bot handoff once, without lowering the room watermark', async () => {
  const { runtime, platform, find } = fixture({});
  const bot = { id: 'b', enabled: true };
  Object.assign(platform, { getBot: () => bot, canReadSpace: () => true, assertRunAllowed() {} });
  Object.assign(platform.room, { room: () => room, publicHistory: () => ({ messages: [] }), observationEnd: () => 0 });
  runtime.checkInstallation = () => {};
  const route = { id: 'route', event_id: 'm', state: 'pending', event: { mentions: ['b'], sequence: 1, author: { kind: 'bot' } } };
  const rows = new Map([[route.id, route], ['r', { read_through_sequence: 7, read_through_id: 'later' }]]);
  const inbox = { store: { transaction: fn => fn(), getRecord: (_, id) => rows.get(id), putRecord: (_, r) => rows.set(r.id, r) } };
  await new FastReadRuntime(runtime).runBatch(inbox, bot, 'r', [route], new AbortController());
  assert.equal(rows.get('route').fast_read_decision, 'main');
  assert.equal(rows.get('r').read_through_id, 'later');
  assert.equal(find('model'), undefined);
});

test('prompt assembly consumes one-shot notices, marks the view and avoids repeat profile facts', () => {
  const { platform } = fixture({});
  const job = { binding: {}, conversation: { space: { kind: 'room', id: 'r' }, bot_id: 'b' }, pendingFastReadNotices: [{ action: 'interrupt' }] };
  const opts = { boundaryFacts: [], authorizedView: 6, sameRun: [], currentUserName: 'U', isRoomConversation: true };
  const { newFacts } = collectPromptContext(platform, job, opts);
  const types = facts => facts.map(f => JSON.parse(f.content[0].text).type);
  assert.ok(newFacts.every(f => f.view_revision === 6 && f.runtime_fact));
  assert.ok(types(newFacts).includes('fast_read_notice'));
  assert.ok(types(newFacts).includes('user_profile'));
  assert.equal(job.pendingFastReadNotices.length, 0);
  const next = collectPromptContext(platform, job, { ...opts, sameRun: newFacts });
  assert.ok(!types(next.newFacts).includes('user_profile'));
});

test('compression failure cannot publish a partial summary', async () => {
  let saved = false;
  const publicRoom = { room_id: 'r', save() { saved = true; } };
  const boundary = { publicRoom, current: [], history: [{ ...msg, text: 'x'.repeat(24000) }] };
  const compress = async () => ({ stopReason: 'length' });
  await assert.rejects(fitRoomHistory({ check() {} }, compress, { role: 'system', content: 'policy' }, [], [], 2000, boundary),
    { code: 'room_summary_incomplete' });
  assert.equal(saved, false);
});
