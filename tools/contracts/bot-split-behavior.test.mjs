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
    export const tryNormalizeTopicSlug = raw => { const s = String(raw || '').trim().toLowerCase(); return s || null; };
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

test('clean autonomous review advances cursor to latest room sequence and settles dormant without chat pagination', async t => {
  const { platform, service, supervisor, review } = supervisorFixture(t, { verdict: 'ok' });
  const track = supervisor.getOrCreateTrack('r');
  track.lastReviewedSeq = 1;
  const rows = Array.from({ length: 43 }, (_, n) => ({ ...msg, id: 'm' + n, sequence: n + 2, content: 'item' }));
  platform.room.lastSavedMessage.set('r', rows.at(-1));
  service.enqueueTrigger('r', { kind: 'regular' });
  await review();
  assert.equal(track.lastReviewedSeq, 44);
  const rec = service.getRecord('r');
  assert.equal(rec.status, 'dormant');
  assert.deepEqual(rec.pending_triggers, []);
});

for (const changed of [false, true]) {
  test('completion audit routes lead_advice only to room lead for the original completed revision, changed=' + changed, async t => {
    const task = { id: 'goal', room_id: 'r', status: 'completed', goal_revision: 2, done_criteria: 'handoff' };
    const { service, platform, runtime, store, cards, sent, review } = supervisorFixture(t, {
      verdict: 'correct',
      lead_advice: { task_id: task.id, advice_kind: 'direction', problem_key: 'handoff', text: 'Check handoff' },
    });
    store.save('rooms', { ...room, lead_bot_id: 'b' });
    store.save('platform-bots', { id: 'b', name: 'Lead', enabled: true });
    const stewardEvents = [];
    platform.tasks = {
      get: () => task,
      rawForRoom: () => [task],
      enqueueStewardEvent: (_room, leadId, payload) => { stewardEvents.push({ leadId, ...payload }); return payload; },
    };
    service.enqueueTrigger('r', { kind: 'normal_completion_audit', task_id: task.id, goal_revision: 2 });
    const respond = runtime.reply;
    runtime.reply = args => {
      if (args.streamOptions?.usageContext?.stage === 'direction_check') {
        return {
          message: { stopReason: 'stop' },
          text: JSON.stringify({
            task_checks: [{
              task_id: task.id,
              objective_match: 'matched',
              real_path: 'Task marked completed without verified handoff',
              gap: 'Confirm handoff before closing',
              problem_key: 'handoff',
              verdict: 'correct',
            }],
          }),
          totalTokens: 13,
        };
      }
      if (changed) Object.assign(task, { status: 'active', goal_revision: 3 });
      return respond(args);
    };
    await review();
    assert.deepEqual(cards, []);
    assert.deepEqual(sent, []);
    assert.deepEqual(
      stewardEvents.map(e => [e.leadId, e.task_id, e.goal_revision, e.type]),
      changed ? [] : [['b', 'goal', 2, 'tension.advice']],
    );
  });
}

test('focused reviews preserve last_periodic_check_at, last_periodic_summary, and omitted open_concerns while tailoring snapshot', async t => {
  const baseMs = Date.parse('2026-12-31T05:35:00.000Z');
  const task = {
    id: 'goal', room_id: 'r', intent: 'execute', status: 'active', goal_revision: 1, title: 'Refactor',
    steps: [{ id: 's2', title: 'Memory', status: 'pending', owner: null, note: 'internal note' }],
  };
  let nextReply = {
    verdict: 'ok',
    ledger_summary: 'Global allocation: evaluate parallel node work',
    open_concerns: ['memory gap'],
    resolved_concerns: ['old ui nit'],
  };
  const { service, platform, runtime, review } = supervisorFixture(t, {});
  t.mock.timers.setTime(baseMs);
  platform.tasks = { get: id => (id === task.id ? task : null), rawForRoom: () => [task] };
  const capturedDeltas = [];
  runtime.reply = args => {
    const rawText = args.messages.at(-1)?.content?.[0]?.text || '{}';
    capturedDeltas.push(JSON.parse(rawText));
    // Simulate 60s model thinking time before commit.
    t.mock.timers.tick(60_000);
    return { message: { stopReason: 'stop' }, text: JSON.stringify(nextReply), totalTokens: 13 };
  };
  service.registerWatch('r', {
    key: 'ui-future', kind: 'time', task_id: task.id, goal_revision: 1,
    next_check_at: new Date(baseMs + 30 * 60_000).toISOString(), reason: 'UI details', expected_outcome: 'Aligned UI',
  });
  service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
  await review();

  const afterPeriodic = service.getRecord('r');
  // last_periodic_check_at records snapshot capture time (05:35:00), not completion time (05:36:00).
  assert.equal(afterPeriodic.last_periodic_check_at, new Date(baseMs).toISOString());
  assert.equal(afterPeriodic.ledger.last_periodic_summary, 'Global allocation: evaluate parallel node work');
  assert.deepEqual(afterPeriodic.ledger.open_concerns.map(c => [c.kind, c.summary]), [['general', 'memory gap']]);
  // Pure periodic snapshot collapses future watches and omits step notes.
  assert.equal(capturedDeltas[0].review_scope, 'global_periodic');
  assert.equal(capturedDeltas[0].tasks[0].steps[0].note, undefined);
  assert.deepEqual(capturedDeltas[0].open_watches, [{
    id: capturedDeltas[0].open_watches[0].id,
    key: 'ui-future',
    next_check_at: new Date(baseMs + 30 * 60_000).toISOString(),
  }]);

  // Focused review omits open_concerns and writes its own summary; global state must stay intact.
  nextReply = { verdict: 'ok', ledger_summary: 'Focused UI check passed' };
  service.enqueueTrigger('r', { kind: 'watch_time_due', anchor: 'watch_time:ui', task_id: task.id, goal_revision: 1 });
  await review();

  const afterFocused = service.getRecord('r');
  assert.equal(afterFocused.last_periodic_check_at, new Date(baseMs).toISOString());
  assert.equal(afterFocused.ledger.last_periodic_summary, 'Global allocation: evaluate parallel node work');
  assert.equal(afterFocused.ledger.summary, 'Focused UI check passed');
  assert.deepEqual(afterFocused.ledger.open_concerns.map(c => [c.kind, c.summary]), [['general', 'memory gap']]);
  assert.equal(capturedDeltas[1].review_scope, 'focused_review');
  assert.equal(capturedDeltas[1].window_execution_summary, undefined);
  assert.equal(capturedDeltas[1].dossier.recent_resolved_concerns, undefined);

  // Next review is a combined batch (periodic + focused watch_time_due): must stay clean (no step notes, no focused summary, future watches collapsed).
  nextReply = { verdict: 'ok' };
  service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
  service.enqueueTrigger('r', { kind: 'watch_time_due', anchor: 'watch_time:due_now', task_id: task.id, goal_revision: 1, expected_outcome: 'Due item' });
  await review();
  assert.equal(capturedDeltas[2].review_scope, 'combined_global_and_focused');
  assert.equal(capturedDeltas[2].dossier.last_periodic_summary, 'Global allocation: evaluate parallel node work');
  assert.equal(capturedDeltas[2].dossier.summary, undefined);
  assert.equal(capturedDeltas[2].dossier.recent_resolved_concerns, undefined);
  assert.equal(capturedDeltas[2].tasks[0].steps[0].note, undefined);
  assert.equal(capturedDeltas[2].open_watches[0].reason, undefined);
  assert.ok(capturedDeltas[2].window_execution_summary);
  assert.equal(service.getRecord('r').ledger.last_periodic_summary, 'Global allocation: evaluate parallel node work');
});

test('per-stage outcomes advance monotonically and window summary captures clipped crossing and mid-analysis ops', async t => {
  const startMs = Date.parse('2026-12-31T05:10:00.000Z');
  const snap1Ms = Date.parse('2026-12-31T05:35:00.000Z');
  const task = {
    id: 'goal', room_id: 'r', intent: 'execute', status: 'active', goal_revision: 1, title: 'Refactor',
    steps: [
      { id: 's2', title: 'Memory', status: 'pending', owner: null },
      { id: 's4', title: 'Client', status: 'in_progress', owner: 'client' },
    ],
  };
  let nextReply = {
    verdict: 'ok',
    main_outcome_updates: [{ task_id: 'goal', step_id: 's4', outcome: 'Stage 4 build delivered', source: 'm_new' }],
  };
  const { service, platform, runtime, store, review } = supervisorFixture(t, {});
  t.mock.timers.setTime(snap1Ms);
  platform.tasks = { get: id => (id === task.id ? task : null), rawForRoom: () => [task] };
  platform.actorLabel = id => id;
  store.save('messages', { id: 'm_old', roomId: 'r', senderId: 'client', createdAt: '2026-12-31T05:00:00.000Z', content: 'old' });
  store.save('messages', { id: 'm_new', roomId: 'r', senderId: 'client', createdAt: '2026-12-31T05:30:00.000Z', content: 'new' });
  // Previous periodic snapshot at 05:10:00
  store.save('tension-supervisors', { ...service.ensureRecord('r'), status: 'active', last_periodic_check_at: new Date(startMs).toISOString() });
  // Crossing write op (05:05-05:20 => 10 min inside [05:10, 05:35)) and read op (05:25-05:28 => 3 min)
  store.save('platform-sessions', { id: 'sess_w', origin_room: { id: 'r' }, task_id: 'goal', access: 'write', execution_actor: { id: 'client' }, work_summary: 'Fix auth' });
  store.save('platform-sessions', { id: 'sess_r', origin_room: { id: 'r' }, task_id: 'goal', access: 'read', execution_actor: { id: 'reviewer' }, work_summary: 'Audit' });
  store.save('session-operations', { id: 'op1', session_id: 'sess_w', status: 'completed', started_at: '2026-12-31T05:05:00.000Z', finished_at: '2026-12-31T05:20:00.000Z' });
  store.save('session-operations', { id: 'op2', session_id: 'sess_r', status: 'completed', started_at: '2026-12-31T05:25:00.000Z', finished_at: '2026-12-31T05:28:00.000Z' });

  const capturedDeltas = [];
  runtime.reply = args => {
    if (args.streamOptions?.usageContext?.stage === 'direction_check') {
      return {
        message: { stopReason: 'stop' },
        text: JSON.stringify({
          task_checks: [{
            task_id: 'goal',
            objective_match: 'matched',
            real_path: 'Window execution progressed as expected',
            gap: 'Aligned with current task progress',
            verdict: 'ok',
          }],
        }),
        totalTokens: 13,
      };
    }
    capturedDeltas.push(JSON.parse(args.messages.at(-1)?.content?.[0]?.text || '{}'));
    // Simulate an op that starts and finishes during model analysis (05:35:10 - 05:35:50) before commit at 05:36:00.
    if (capturedDeltas.length === 1) {
      store.save('platform-sessions', { id: 'sess_mid', origin_room: { id: 'r' }, task_id: 'goal', access: 'write', execution_actor: { id: 'node' }, work_summary: 'Node fix' });
      store.save('session-operations', { id: 'op_mid', session_id: 'sess_mid', status: 'completed', started_at: '2026-12-31T05:35:10.000Z', finished_at: '2026-12-31T05:35:50.000Z' });
      t.mock.timers.tick(60_000);
    }
    return { message: { stopReason: 'stop' }, text: JSON.stringify(nextReply), totalTokens: 13 };
  };

  service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
  await review();

  const win1 = capturedDeltas[0].window_execution_summary;
  assert.equal(win1.window_start, '2026-12-31T05:10:00.000Z');
  assert.equal(win1.window_end, '2026-12-31T05:35:00.000Z');
  assert.deepEqual(win1.items.map(i => [i.bot_id, i.access, i.observed_minutes]), [
    ['client', 'write', 10],
    ['reviewer', 'read', 3],
  ]);

  const rec1 = service.getRecord('r');
  assert.equal(rec1.ledger.step_outcomes['goal:s4'].at, '2026-12-31T05:30:00.000Z');
  assert.equal(rec1.ledger.step_outcomes['goal:s2'], undefined);

  // Next review attempts to regress s4 with older (m_old) and undated evidence; both must be rejected.
  t.mock.timers.tick(24 * 60_000); // 06:00:00
  nextReply = {
    verdict: 'ok',
    main_outcome_updates: [
      { task_id: 'goal', step_id: 's4', outcome: 'Older evidence', source: 'm_old' },
      { task_id: 'goal', step_id: 's4', outcome: 'Undated evidence', source: 'no-such-msg' },
    ],
  };
  service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
  await review();

  // Mid-analysis op (05:35:10-05:35:50) appears in window 2 starting at 05:35:00!
  const win2 = capturedDeltas[1].window_execution_summary;
  assert.equal(win2.window_start, '2026-12-31T05:35:00.000Z');
  assert.deepEqual(win2.items.map(i => [i.bot_id, i.access, i.ops_count]), [['node', 'write', 1]]);
  // Snapshot shows s4's known outcome and s2 still unknown; regression attempts did not overwrite s4.
  assert.equal(capturedDeltas[1].tasks[0].steps.find(s => s.id === 's2').last_outcome, 'unknown');
  assert.equal(capturedDeltas[1].tasks[0].steps.find(s => s.id === 's4').last_outcome.at, '2026-12-31T05:30:00.000Z');
  assert.equal(service.getRecord('r').ledger.step_outcomes['goal:s4'].at, '2026-12-31T05:30:00.000Z');
  assert.equal(service.getRecord('r').ledger.step_outcomes['goal:s4'].source, 'm_new');
});

for (const relevantChange of [false, true]) {
  test('pre-send dispatch recheck defers stale advice and protects global summary only on relevant changes, relevant=' + relevantChange, async t => {
    const baseMs = Date.parse('2026-12-31T05:35:00.000Z');
    const task = {
      id: 'goal', room_id: 'r', intent: 'execute', status: 'active', goal_revision: 1, title: 'Refactor',
      steps: [
        { id: 's2', title: 'Memory', status: 'pending', owner: null },
        { id: 's3', title: 'Image', status: 'pending', owner: null },
        { id: 's4', title: 'Client', status: 'in_progress', owner: 'client' },
      ],
    };
    const liveSessions = [
      { id: 's_client_1', origin_room: { id: 'r' }, task_id: 'goal', access: 'write', status: 'running', control: { state: 'active' }, execution_actor: { id: 'client' }, latest_call_id: 'c1' },
    ];
    let nextReply = {
      verdict: 'correct',
      ledger_summary: 'Stale global judgment: s2 has no owner yet',
      lead_advice: { task_id: 'goal', step_id: 's2', problem_key: 'mem', text: 'Start node engineer on s2 in parallel.' },
    };
    const { service, platform, runtime, store, review } = supervisorFixture(t, {});
    t.mock.timers.setTime(baseMs);
    store.save('rooms', { ...room, members: ['b', 'client', 'node', 'image_eng'], lead_bot_id: 'b' });
    store.save('platform-bots', { id: 'b', name: 'Lead', enabled: true });
    store.save('tension-supervisors', {
      ...service.ensureRecord('r'),
      status: 'active',
      ledger: { last_periodic_summary: 'Previous valid global judgment' },
    });
    const stewardEvents = [];
    platform.tasks = {
      get: id => (id === task.id ? task : null),
      rawForRoom: () => [task],
      enqueueStewardEvent: (_room, leadId, payload) => { stewardEvents.push({ leadId, ...payload }); return payload; },
    };
    platform.executions = { liveSessions: () => liveSessions };
    service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
    let callIdx = 0;
    runtime.reply = () => {
      callIdx++;
      if (callIdx === 1) {
        if (relevantChange) {
          // Summon assigns node engineer to s2 and starts work mid-review.
          task.steps[0].owner = 'node';
          task.steps[0].status = 'in_progress';
          liveSessions.push({ id: 's_node_1', origin_room: { id: 'r' }, task_id: 'goal', access: 'write', status: 'running', control: { state: 'active' }, execution_actor: { id: 'node' }, latest_call_id: 'c2' });
        } else {
          // Previously idle unrelated specialist starts an unattributed write session on the same broad goal (e.g. s3).
          liveSessions.push({ id: 's_img_1', origin_room: { id: 'r' }, task_id: 'goal', access: 'write', status: 'running', control: { state: 'active' }, execution_actor: { id: 'image_eng' }, latest_call_id: 'c3' });
        }
      }
      return { message: { stopReason: 'stop' }, text: JSON.stringify(nextReply), totalTokens: 13 };
    };
    await review();
    if (relevantChange) {
      assert.deepEqual(stewardEvents, []);
      // Deferred stale global judgment must NOT overwrite the prior valid global summary.
      const recAfterDefer = service.getRecord('r');
      assert.equal(recAfterDefer.last_periodic_check_at, new Date(baseMs).toISOString());
      assert.equal(recAfterDefer.ledger.last_periodic_summary, 'Previous valid global judgment');
      assert.equal(recAfterDefer.pending_triggers.length, 1);
      assert.equal(recAfterDefer.pending_triggers[0].kind, 'correction_recheck');
      assert.equal(recAfterDefer.pending_triggers[0].from_periodic, true);
      // Periodic correction_recheck confirms new state and updates last_periodic_summary without shifting clock.
      t.mock.timers.tick(10_000);
      nextReply = { verdict: 'ok', ledger_summary: 'Verified: node engineer now running s2 in parallel' };
      await review();
      const recAfterRecheck = service.getRecord('r');
      assert.equal(recAfterRecheck.last_periodic_check_at, new Date(baseMs).toISOString());
      assert.equal(recAfterRecheck.ledger.last_periodic_summary, 'Verified: node engineer now running s2 in parallel');
      assert.deepEqual(recAfterRecheck.pending_triggers, []);
    } else {
      assert.equal(stewardEvents.length, 1);
      assert.equal(stewardEvents[0].step_id, 's2');
      assert.equal(service.getRecord('r').ledger.last_periodic_summary, 'Stale global judgment: s2 has no owner yet');
      assert.deepEqual(service.getRecord('r').pending_triggers, []);
    }
  });
}

test('mixed active and audit tasks never silently borrow task_id and dormant rooms drop stale periodic triggers', async t => {
  const activeTask = { id: 'activeA', room_id: 'r', intent: 'execute', status: 'active', goal_revision: 1, title: 'Active A' };
  const doneTask = { id: 'doneB', room_id: 'r', intent: 'execute', status: 'completed', goal_revision: 2, title: 'Done B' };
  const { service, platform, runtime, store, review, find } = supervisorFixture(t, {
    verdict: 'correct',
    lead_advice: { text: 'Clarify wrap-up without explicit task_id' },
  });
  store.save('rooms', { ...room, lead_bot_id: 'b' });
  store.save('platform-bots', { id: 'b', name: 'Lead', enabled: true });
  const stewardEvents = [];
  let roomTasks = [activeTask, doneTask];
  platform.tasks = {
    get: id => roomTasks.find(item => item.id === id) || null,
    rawForRoom: () => roomTasks,
    enqueueStewardEvent: (_room, leadId, payload) => { stewardEvents.push({ leadId, ...payload }); return payload; },
  };
  const respond = runtime.reply;
  runtime.reply = args => {
    if (args.streamOptions?.usageContext?.stage === 'direction_check') {
      return {
        message: { stopReason: 'stop' },
        text: JSON.stringify({
          task_checks: [{
            task_id: 'doneB',
            objective_match: 'matched',
            real_path: 'Done B delivered expected result',
            gap: 'No direction mismatch on Done B',
            verdict: 'ok',
          }],
        }),
        totalTokens: 13,
      };
    }
    return respond(args);
  };
  service.enqueueTrigger('r', { kind: 'normal_completion_audit', anchor: 'audit:doneB', task_id: 'doneB', goal_revision: 2 });
  await review();
  assert.equal(stewardEvents.length, 1);
  // Must stay unbound (undefined), never wrongly borrowed from activeA or doneB.
  assert.equal(stewardEvents[0].task_id, undefined);

  // When no live execute tasks remain, an unbound periodic_stagnation_check is dropped without waking the model.
  roomTasks = [doneTask];
  service.enqueueTrigger('r', { kind: 'periodic_stagnation_check', anchor: 'stagnation:r' });
  const beforeModelCalls = find('model');
  await review();
  assert.equal(find('model'), beforeModelCalls);
  assert.deepEqual(service.getRecord('r').pending_triggers, []);
  assert.equal(service.getRecord('r').status, 'dormant');
});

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

test('prompt assembly consumes one-shot notices, marks the view and avoids repeat profile facts', async () => {
  const { platform } = fixture({});
  const job = { binding: {}, conversation: { space: { kind: 'room', id: 'r' }, bot_id: 'b' }, pendingFastReadNotices: [{ action: 'interrupt' }] };
  const opts = { boundaryFacts: [], authorizedView: 6, sameRun: [], currentUserName: 'U', isRoomConversation: true };
  const { newFacts } = await collectPromptContext(platform, job, opts);
  const types = facts => facts.map(f => JSON.parse(f.content[0].text).type);
  assert.ok(newFacts.every(f => f.view_revision === 6 && f.runtime_fact));
  assert.ok(types(newFacts).includes('fast_read_notice'));
  assert.ok(types(newFacts).includes('user_profile'));
  assert.equal(job.pendingFastReadNotices.length, 0);
  const next = await collectPromptContext(platform, job, { ...opts, sameRun: newFacts });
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
