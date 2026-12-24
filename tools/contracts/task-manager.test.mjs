import assert from 'node:assert/strict';
import test from 'node:test';
import { taskRecords } from '../../capabilities/platform/tasks.mjs';
import { gateVerificationCacheRecords } from '../../capabilities/platform/cognition-store.mjs';
import { fixture, at, lead, lock, user, worker } from './task-fixture.mjs';

test('creation preserves defaults, actor, origin and the emitted view', t => {
  const { create, tasks, effects, log } = fixture(t);
  const task = create({ title: '  一  行\n标题 ', origin_message_id: 'm', owner: '@worker Bee', live_summary: ' 起步 ' });
  assert.equal(task.title, '一 行 标题');
  assert.deepEqual([task.room_id, task.owner_bot_id, task.origin_message_id, task.status, task.intent], ['r', 'worker', 'm', 'active', 'inquiry']);
  assert.deepEqual(task.steps, [{ id: 's1', title: task.title, owner: 'worker', status: 'in_progress', updated_at: at }]);
  assert.deepEqual([task.revision, task.goal_revision, task.updated_by, task.live_summary_scope, task.created_at], [1, 1, user, 'task', at]);
  assert.deepEqual(task, tasks.view(task.id));
  assert.deepEqual(effects(), ['sync_outcome', 'room', 'execution']);
  assert.deepEqual(log.slice(1), [
    ['emit', 'room', { id: 'r' }],
    ['emit', 'execution', { room_id: 'r', task_id: task.id }],
  ]);
});

for (const [code, status, change, actor] of [
  ['room_not_found', 404, { room: 'other' }], ['room_forbidden', 403, {}, { kind: 'bot', id: 'outsider' }],
  ['task_not_found', 404, { task_id: 'bad' }], ['invalid_task', 400, {}],
  ['invalid_task', 400, { title: '  ' }], ['invalid_task', 400, { title: 'a', intent: 'unknown' }],
  ['invalid_task', 400, { title: 'b', steps: [{ title: 'c', status: 'bad' }] }],
  ['invalid_task', 400, { title: 'c', replace_steps: true, steps: [] }],
  ['invalid_task', 400, { title: 'd', gate: [] }],
  ['invalid_task', 400, { title: 'e', steps: Array(13).fill({ title: 's' }) }],
]) {
  test('invalid update leaves no records or effects ' + code + ' ' + (change.title ?? ''), t => {
    const { update, store, log } = fixture(t);
    assert.throws(() => update(change, actor), { code, status });
    assert.deepEqual(store.list(taskRecords), []);
    assert.deepEqual(log, []);
  });
}

test('step merge, insertion, removal, explicit replacement and fallback preserve ordered stages', t => {
  const { create, update } = fixture(t);
  const { id: task_id } = create({ steps: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', owner: worker }] });
  t.mock.timers.tick(500);
  const merged = update({ task_id, steps: [{ id: 'a', status: 'done' }, { id: 'x', title: 'X', insert_before: 'b' }],
    step_updates: [{ id: 'x', status: 'pending_verify', note: ' 附注 ' }] });
  assert.deepEqual(merged.steps.map(s => [s.id, s.status]), [['a', 'done'], ['x', 'in_progress'], ['b', 'pending']]);
  assert.equal(merged.steps[2].updated_at, at);
  assert.equal(merged.steps[1].note, '附注');
  assert.equal(merged.goal_revision, 1);
  const replaced = update({ task_id, replace_steps: true, steps: [{ id: 'x' }, { id: 'x', title: 'Y' }] });
  assert.deepEqual(replaced.steps.map(s => s.id), ['x', 'x-2']);
  assert.equal(replaced.goal_revision, 2);
  const reset = update({ task_id, remove_step_ids: ['x', 'x-2'] });
  assert.deepEqual(reset.steps.map(s => s.id), ['s1']);
  assert.equal(reset.goal_revision, 3);
});

test('scope change records the new revision without killing running sessions or silently upgrading them', t => {
  const { store, update, create, session, effects, log } = fixture(t);
  const { id: task_id } = create({ active_constraints: [' 原样 ', { text: '第二条' }] });
  const running = [
    session('old', { task_id, goal_revision: 1 }),
    session('read', { task_id, access: 'read', goal_revision: 1 }),
    session('other', { task_id: 'other', goal_revision: 1 }),
    session('new', { task_id, goal_revision: 2 }),
  ];
  const same = update({ task_id, active_constraints: ['原样', '第二条'], live_summary: '工作中' });
  assert.equal(same.goal_revision, 1);
  log.length = 0;
  const revised = update({ task_id, active_constraints: [] });
  assert.deepEqual([revised.goal_revision, revised.revision], [2, 3]);
  assert.deepEqual(store.get(taskRecords, task_id).active_constraints, []);
  assert.equal(revised.constraint_changes[0].by, 'user');
  assert.deepEqual(effects(), ['sync_outcome', 'feedback', 'room', 'execution']);
  assert.deepEqual(running.map(s => store.get('platform-sessions', s.id)), running);
  assert.equal(log[1][2].aspect, 'scope');
});

test('lead reuses a task by title or origin, specialist proposals stay staged and bounded', t => {
  const { tasks, platform, update, create, effects, log } = fixture(t);
  const task = create({ title: 'Build', origin_message_id: 'origin' });
  assert.equal(update({ title: 'build' }, lead).id, task.id);
  assert.equal(update({ title: 'new', origin_message_id: 'origin' }, lead).id, task.id);
  assert.equal(update({ live_summary: 'working' }, lead).id, task.id);
  log.length = 0;
  const staged = update({ title: 'propose', status: 'completed' }, worker);
  assert.deepEqual([staged.staged, staged.task_id], [true, task.id]);
  assert.deepEqual(effects(), ['enqueue', 'wake']);
  assert.equal(log[0][2].escalation_kind, 'stage_ready');
  platform.models = { resolveTaskObserver: () => ({ id: 'observer' }) };
  for (let i = 0; i < 33; ++i) update({ live_summary: String(i) }, worker);
  assert.equal(tasks.listStagedProposals('r').length, 32);
  assert.equal(tasks.listStagedProposals('r')[0].live_summary, '1');
  assert.equal(tasks.get(task.id).live_summary, 'working');
  assert.equal(effects().filter(x => x === 'staged').length, 33);
});

test('completion closes pending stages once and warns about other waiting goals', t => {
  const { create, update, effects, log } = fixture(t);
  const waiting = create({ status: '等实际结果' });
  const { id: task_id } = create({ steps: [{ title: 'one', owner: worker }, { title: 'two', status: 'skipped' }] });
  log.length = 0;
  const closed = update({ task_id, status: 'completed' });
  assert.deepEqual(closed.steps.map(s => s.status), ['done', 'skipped']);
  assert.deepEqual(closed.remaining_waiting_tasks, [{ id: waiting.id.slice(0, 8), title: waiting.title, waiting_reason: '等实际结果' }]);
  assert.deepEqual(effects(), ['sync_outcome', 'feedback', 'dismiss', 'dismiss', 'close', 'delivered', 'room', 'execution']);
  assert.equal(log[1][2].usability_status, 'delivered');
  log.length = 0;
  assert.equal(update({ task_id, status: 'completed' }).milestones.length, 1);
  assert.deepEqual(effects(), ['sync_outcome', 'dismiss', 'dismiss', 'close', 'room', 'execution']);
});

test('bulk clear spares active, gated and live tasks while a bot cannot force clear a live task', t => {
  const { create, update, session, tasks } = fixture(t);
  const active = create();
  const locked = create({ gate: lock });
  const waiting = create({ status: 'waiting' });
  const live = create({ status: 'waiting' });
  session('s', { task_id: live.id });
  assert.throws(() => update({ task_id: live.id, clear: true }, lead), { code: 'task_has_live_sessions', status: 409 });
  assert.equal(update({ clear: true }).cleared_count, 1);
  assert.equal(tasks.get(waiting.id).status, 'cancelled');
  assert.ok(tasks.get(waiting.id).panel_hidden_at);
  assert.deepEqual(tasks.buildWorkState('r').tasks.map(x => x.id), [locked.id, active.id, live.id]);
  assert.equal(update({ task_id: active.id, clear: true }).cleared, true);
});

test('gate approval checks actor, version, stage and revision before posting one steward event', t => {
  const { create, tasks, log, effects } = fixture(t);
  const before = create({ gate: lock });
  const approve = (options, actor = user) => tasks.approveGate('r', before.id, actor, options);
  log.length = 0;
  assert.throws(() => approve({}, worker), { code: 'gate_approval_forbidden', status: 403 });
  assert.throws(() => approve({}), { code: 'gate_version_required', status: 409 });
  for (const guard of [{ gate_id: 'bad' }, { goal_revision: 4 }, { revision: 4 }, { revision: 1, stage_id: 'other' }]) {
    assert.throws(() => approve(guard), { code: 'gate_stale', status: 409 });
  }
  assert.deepEqual(log, []);
  const { task, work_state } = approve({ gate_id: before.gate.gate_id, stage_id: 's1', source_message_id: 'panel' });
  assert.deepEqual([task.status, task.revision, task.gate.locked, task.gate.released_evidence_id], ['active', 2, false, 'panel']);
  assert.equal(work_state.tasks[0].id, task.id);
  assert.deepEqual(effects(), ['close', 'enqueue', 'wake', 'room', 'execution']);
  assert.equal(log[1][2].type, 'goal.gate_approved');
  assert.throws(() => approve({ revision: 2 }), { code: 'gate_already_unlocked' });
});

test('gate rotation invalidates stale evidence and ordinary actions never release it', t => {
  const { create, tasks, update } = fixture(t);
  const before = create({ gate: lock });
  const task_id = before.id;
  tasks.onUserMessage('r', task_id, { messageId: 'reply' });
  assert.equal(tasks.get(task_id).last_user_reply_message_id, 'reply');
  assert.throws(() => tasks.resume('r', task_id), { code: 'gate_locked' });
  assert.throws(() => update({ task_id, gate: null }, lead), { code: 'gate_locked', status: 403 });
  assert.throws(() => update({ task_id, status: 'completed' }, lead), { code: 'gate_locked', status: 409 });
  assert.throws(() => update({ title: '新目标', intent: 'execute' }, lead), { code: 'gate_locked' });
  const revised = update({ task_id, title: '新范围' });
  assert.notEqual(revised.gate.gate_id, before.gate.gate_id);
  assert.deepEqual([revised.gate.gate_revision, revised.gate.locked_goal_revision], [2, 2]);
  assert.equal(tasks.consumeAndUnlockGateInTx({ roomId: 'r', task: before, releaseMessageId: 'reply' }).code, 'gate_stale');
});

for (const [code, msg] of [
  ['release_message_not_found', { roomId: 'elsewhere' }], ['release_unauthorized_sender', { senderId: 'lead' }],
  ['release_message_predates_lock', { createdAt: '2025-01-01T00:00:00Z' }], ['release_empty_message', { content: '' }],
  ['release_wrong_target', { taskId: 'other' }], ['release_prompt_skipped', { promptResponse: { skipped: true } }],
  ['release_wrong_prompt', { promptResponse: { taskId: 'other' } }], ['release_unverified_prompt', { promptResponse: {} }],
  ['release_needs_disambiguation', { content: '不要继续' }], ['release_needs_disambiguation', { content: '可以吗？' }],
]) {
  test('keep the gate locked for ' + code + ' ' + (msg.content || ''), t => {
    const { tasks, create, message, store } = fixture(t);
    const task = create({ gate: lock });
    message(msg);
    const result = tasks.verifyNaturalLanguageRelease({ task, roomId: 'r', releaseMessageId: 'msg', actor: lead });
    assert.deepEqual([result.approved, result.code], [false, code]);
    assert.equal(tasks.get(task.id).gate.locked, true);
    assert.deepEqual(store.list('gate-consumed-evidence'), []);
  });
}

test('submission validation and evidence consumption roll back in the caller transaction', t => {
  const { create, update, tasks, message, store } = fixture(t);
  const task = create({ gate: lock });
  message({ promptResponse: { taskId: task.id, action: 'approve' } });
  const args = { task_id: task.id, release_message_id: 'msg', status: 'active' };
  assert.throws(() => update({ ...args, steps: [{ id: 's1', status: 'bogus' }] }, lead), { code: 'invalid_task' });
  assert.equal(tasks.get(task.id).gate.locked, true);
  assert.deepEqual(store.list('gate-consumed-evidence'), []);
  assert.deepEqual(store.list(gateVerificationCacheRecords), []);
  const released = update(args, lead);
  assert.deepEqual([released.gate.locked, released.revision, released.gate.released_by.requested_by], [false, 3, 'lead']);
  assert.equal(store.list('gate-consumed-evidence').length, 1);
  const other = create({ gate: lock });
  assert.equal(tasks.evaluateNaturalLanguageRelease({ roomId: 'r', task: other, releaseMessageId: 'msg' }).code, 'release_message_consumed');
});

test('multiple gates go to semantic review unless linked, and prompt validation precedes review', async t => {
  const { create, tasks, platform, message, store } = fixture(t);
  const task = create({ gate: lock });
  const other = create({ gate: lock, title: '其他' });
  const request = { task, roomId: 'r', releaseMessageId: 'msg' };
  message();
  const pending = tasks.evaluateNaturalLanguageRelease(request);
  assert.equal(pending.code, 'release_needs_disambiguation');
  assert.deepEqual(pending.locked_tasks.map(item => item.id).sort(), [task.id, other.id].sort());
  message({ id: 'reply-target', taskId: other.id });
  message({ replyTo: 'reply-target' });
  assert.equal(tasks.evaluateNaturalLanguageRelease(request).code, 'release_wrong_target');
  message({ id: 'p', taskId: task.id, prompt: { kind: 'secret' } });
  message({ replyTo: 'p', content: '', promptResponse: { answers: [{ selected: ['按计划开展'] }] } });
  assert.equal(tasks.evaluateNaturalLanguageRelease(request).code, 'release_wrong_prompt');
  message({ id: 'p', taskId: task.id, prompt: { kind: 'choice' } });
  const judge = t.mock.fn(async ({ message: msg, lockedTasks }) => {
    assert.equal(lockedTasks, null);
    assert.equal(msg.content, '按计划开展');
    assert.ok(!store.inTransaction);
    return 'approve';
  });
  platform.runtime.disambiguateGateRelease = judge;
  assert.equal((await tasks.prepareNaturalLanguageReleaseAsync(request)).approved, true);
  assert.equal(tasks.get(task.id).gate.locked, true);
  assert.equal(store.list('gate-consumed-evidence').length, 0);
  assert.equal((await tasks.verifyNaturalLanguageReleaseAsync(request)).approved, true);
  assert.equal(judge.mock.callCount(), 1);
  assert.equal(tasks.get(task.id).gate.locked, false);
  assert.equal(tasks.get(other.id).gate.locked, true);
});

test('creating another goal with valid evidence releases the previous gate only after validation', t => {
  const { create, tasks, update, message, effects, log } = fixture(t);
  const prior = create({ gate: lock });
  message({ promptResponse: { taskId: prior.id, approved: true } });
  const args = { title: '下一项', intent: 'execute', release_message_id: 'msg' };
  assert.throws(() => update({ ...args, replace_steps: true, steps: [] }, lead), { code: 'invalid_task' });
  assert.equal(tasks.get(prior.id).gate.locked, true);
  log.length = 0;
  assert.notEqual(update(args, lead).id, prior.id);
  assert.deepEqual(effects(), ['sync_outcome', 'close', 'room', 'execution']);
  assert.equal(log[1][2], prior.id);
  assert.equal(tasks.get(prior.id).gate.locked, false);
});

test('invalid approval evidence blocks both a new goal and a change to the locked goal', async t => {
  const { tasks, create, update, message, log, platform } = fixture(t);
  const task = create({ gate: lock });
  message({ content: '请先暂停' });
  platform.runtime.disambiguateGateRelease = async () => 'reject';
  const verdict = await tasks.prepareNaturalLanguageReleaseAsync({ task, roomId: 'r', releaseMessageId: 'msg' });
  assert.equal(verdict.code, 'release_not_approved');
  log.length = 0;
  for (const change of [{ title: '新任务', intent: 'execute' }, { task_id: task.id, status: 'completed' }]) {
    assert.throws(() => update({ ...change, release_message_id: 'msg' }, lead), error =>
      error.code === 'gate_locked' && error.status === 409 && error.details.reason_code === 'release_not_approved');
  }
  assert.equal(tasks.findLockedGateForRoom('r', task.id).revision, task.revision);
  assert.equal(tasks.rawForRoom('r').length, 1);
  assert.deepEqual(log, []);
});

test('semantic lookup failure stays conservative and consumed evidence is scoped to the locked version', async t => {
  const { create, tasks, message, platform, store } = fixture(t);
  const task = create({ gate: lock });
  const req = { task, roomId: 'r', releaseMessageId: 'msg' };
  message({ content: '先按刚才的方案' });
  platform.runtime.disambiguateGateRelease = async () => { throw new Error('unavailable'); };
  assert.equal((await tasks.verifyNaturalLanguageReleaseAsync(req)).code, 'release_verification_unavailable');
  assert.equal(tasks.get(task.id).gate.locked, true);
  assert.deepEqual(store.list(gateVerificationCacheRecords), []);
  assert.deepEqual(store.list('gate-consumed-evidence'), []);
  assert.equal(tasks.consumeAndUnlockGateInTx({ ...req, task: { ...task, goal_revision: 2 } }).code, 'gate_stale');
  platform.runtime.disambiguateGateRelease = async () => 'approve';
  assert.equal((await tasks.verifyNaturalLanguageReleaseAsync(req)).approved, true);
  assert.equal(tasks.evaluateNaturalLanguageRelease(req).idempotent, true);
  assert.equal(tasks.consumeAndUnlockGateInTx(req).code, 'gate_not_locked');
  assert.equal(store.list('gate-consumed-evidence').length, 1);
});

test('a second evidence check protects the gate when consumption appears between reads', t => {
  const { create, tasks, message, store } = fixture(t);
  const task = create({ gate: lock });
  message({ promptResponse: { taskId: task.id, action: 'approve' } });
  const read = store.get.bind(store);
  let reads = 0;
  let concurrentGate = task.gate.gate_id;
  t.mock.method(store, 'get', (kind, id) => {
    if (kind === 'gate-consumed-evidence' && ++reads % 2 === 0) return { gate_id: concurrentGate, task_id: task.id };
    return read(kind, id);
  });
  const consume = () => store.transaction(() => tasks.consumeAndUnlockGateInTx({ task, roomId: 'r', releaseMessageId: 'msg' }));
  assert.equal(consume().idempotent, true);
  concurrentGate = 'other';
  assert.equal(consume().code, 'release_message_consumed');
  assert.equal(tasks.get(task.id).gate.locked, true);
});

test('user unlock and owner fallback preserve the current stage, observer advances pending steps', t => {
  const { tasks, create, update } = fixture(t);
  const { id: task_id } = create({ gate: lock, owner: 'unknown', steps: [{ title: '初稿' }, { title: '结稿' }] });
  const active = update({ task_id, gate: { locked: false }, steps: [{ id: 's1', note: '准备' }], remove_step_ids: ['s2'] });
  assert.deepEqual([active.status, active.owner_bot_id, active.steps.length], ['active', 'lead', 1]);
  const changed = tasks.recordObserverUpdate('r', task_id, { step_updates: [{ id: 's1', status: 'in_progress' }] });
  assert.equal(changed.steps[0].status, 'in_progress');
});

test('outcome sync failure is nonfatal and a stop update cancels and hides the task record in place', async t => {
  const { tasks, create, update, platform } = fixture(t);
  platform.cognitionStore.syncTaskOutcomeToWorkCase = () => { throw new Error('unavailable'); };
  const { id: task_id } = create();
  const original = tasks.cancel.bind(tasks);
  let cancelled;
  t.mock.method(tasks, 'cancel', (...args) => (cancelled = original(...args)));
  assert.deepEqual(update({ task_id, status: 'stopped' }), { room_id: 'r', task_id, cancelled: true, task: null });
  assert.deepEqual((await cancelled).cancelled_task_ids, [task_id]);
  assert.equal(tasks.get(task_id).status, 'cancelled');
  assert.ok(tasks.get(task_id).panel_hidden_at);
});

test('async cleanup failures do not fail the update or discard session evidence', async t => {
  const { tasks, create, update, platform, session, log } = fixture(t);
  const { id: task_id } = create();
  const live = session('s', { task_id, goal_revision: 1 });
  tasks.bindSession(live, task_id);
  platform.executions.stopStaleSession = async () => { throw new Error('already stopped'); };
  platform.runtime.dismissSuspendedRuns = async () => { throw new Error('already dismissed'); };
  log.length = 0;
  const closed = update({ task_id, done_criteria: '已交付', status: 'completed' });
  assert.equal(closed.status, 'completed');
  assert.deepEqual(log[0][1].session_ids, ['s']);
  t.mock.method(tasks, 'cancel', async () => { throw new Error('already closed'); });
  assert.equal(update({ task_id, status: 'cancelled' }).cancelled, true);
  await Promise.resolve();
});

test('specialists stage step removals and a single bot can act as steward without a lead', t => {
  const { tasks, store, update } = fixture(t);
  update({ remove_step_ids: [' a ', '', 'b'], steps: [{ title: 'new' }], replace_steps: true }, worker);
  const [proposal] = tasks.listStagedProposals('r');
  assert.deepEqual(proposal.remove_step_ids, ['a', 'b']);
  assert.equal(proposal.replace_steps, true);
  store.save('rooms', { id: 'r', lead_bot_id: null, members: ['user', 'worker'] });
  assert.equal(update({ title: 'single' }, worker).owner_bot_id, 'worker');
});

test('implicit panel target selects the first locked goal and an unrelated edit preserves the release', t => {
  const { tasks, create, update } = fixture(t);
  create({ title: '不需要审批' });
  const before = create({ gate: lock });
  const { task } = tasks.approveGate('r', null, user, { goal_revision: 1 });
  assert.equal(task.id, before.id);
  const after = update({ task_id: task.id, gate: { label: '继续' } });
  assert.deepEqual(after.gate.released_by, user);
  assert.equal(after.gate.released_evidence_id, task.gate.released_evidence_id);
});
