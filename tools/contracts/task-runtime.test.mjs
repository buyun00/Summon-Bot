import assert from 'node:assert/strict';
import test from 'node:test';
import { taskRecords } from '../../capabilities/platform/tasks.mjs';
import { sessionRecords } from '../../capabilities/platform/executions.mjs';
import { fixture, at, lead, lock, user, worker } from './task-fixture.mjs';

test('observer can finish steps but only an explicit task update closes the goal', t => {
  const { create, tasks, session, effects, log, update: edit } = fixture(t);
  const single = create();
  const update = (task, options) => tasks.recordObserverUpdate('r', task.id, options);
  const close = { complete_solo_task: true, expected_revision: 1, step_updates: [{ id: 's1', status: 'done' }] };
  const stale = update(single, { ...close, live_summary: '仅摘要', expected_revision: 0 });
  assert.deepEqual([stale.status, stale.steps[0].status, stale.live_summary], ['active', 'in_progress', '仅摘要']);
  const gated = update(create({ gate: lock }), close);
  assert.deepEqual([gated.status, gated.steps[0].status], ['waiting', 'in_progress']);
  const active = create();
  session('live', { task_id: active.id });
  assert.equal(update(active, close).status, 'active');
  const unchanged = update(active, { step_updates: [{ id: 's1', status: 'in_progress' }], milestone: '检查' });
  assert.equal(unchanged.steps[0].status, 'done');
  assert.equal(tasks.recordObserverPanel(active.id, { milestone: '检查' }).milestones.length, 1);
  log.length = 0;
  const observed = update(single, close);
  assert.deepEqual([observed.status, observed.steps[0].status], ['active', 'done']);
  assert.deepEqual(effects(), ['room', 'execution']);
  log.length = 0;
  assert.equal(edit({ task_id: single.id, status: 'completed' }, lead).status, 'completed');
  assert.deepEqual(effects(), ['sync_outcome', 'feedback', 'dismiss', 'close', 'delivered', 'room', 'execution']);
  assert.equal(update(single, close), null);
});

test('session and message resolution honor explicit bindings, origins, owners and open stages', t => {
  const { tasks, create, session, store } = fixture(t);
  const one = create({ origin_message_id: 'first' });
  const two = create({ owner: 'worker', origin_message_id: 'second' });
  assert.equal(tasks.resolveMessageTask('r', 'lead', { explicitTaskId: two.id }), two.id);
  assert.equal(tasks.resolveMessageTask('r', 'lead', { originMessageId: 'second' }), two.id);
  assert.equal(tasks.resolveMessageTask('r', null, { mentions: ['worker'] }), two.id);
  assert.equal(tasks.resolveMessageTask('r', null), null);
  const current = session('current', { origin_message_id: 'first' });
  assert.equal(tasks.bindSession(current), one.id);
  assert.equal(tasks.bindSession(current), one.id);
  assert.deepEqual(tasks.get(one.id).session_ids, ['current']);
  assert.equal(tasks.findBySession('current').id, one.id);
  const live = session('live', { task_id: two.id, engine: 'pi' });
  const revoked = session('dead', { task_id: two.id, authority_revoked: true });
  assert.equal(tasks.bindSession(live), two.id);
  assert.equal(tasks.findBySession(live.id).id, two.id);
  const bound = tasks.get(two.id);
  assert.deepEqual(tasks.liveSessionsForTask(bound), [live]);
  assert.deepEqual(tasks.liveSessionsForTask(bound, [live, live, revoked, current]), [live]);
  store.save('rooms', { id: 'r', mode: 'direct' });
  assert.equal(tasks.bindSession(current), null);
});

test('session liveness uses fresher Pi children, active bots and distinct task states', t => {
  const { tasks, create, session, platform } = fixture(t);
  const task = create();
  session('parent', { engine: 'pi', task_id: task.id });
  t.mock.timers.tick(130_000);
  assert.equal(tasks.view(task.id).liveness.state, 'quiet');
  const activity = { task_id: task.id, phase: 'tool', bot_id: 'worker', text: '**查询**' };
  assert.equal(tasks.computeTaskLiveness(task, [activity]).activity_text, '查询');
  platform.executions.openChildren = () => [{ id: 'child', updated_at: new Date().toISOString(), live_progress: '生成' }];
  const live = tasks.computeTaskLiveness(task);
  assert.deepEqual([live.state, live.activity_text, live.silent_ms, live.active_bot_ids], ['working', '生成', 0, ['worker']]);
  assert.equal(tasks.computeTaskLiveness(task, [], [], [{ status: 'needs_input' }]).state, 'waiting');
  assert.equal(tasks.computeTaskLiveness(task, [], [], []).state, 'stalled');
});

test('handoffs, alerts, failed sessions and sibling recovery keep attribution intact', t => {
  const { tasks, platform, create, session, message, log, effects } = fixture(t);
  const task = create();
  const a = session('a', { task_id: task.id });
  const b = session('b', { task_id: task.id, owner: lead });
  tasks.bindSession(a, task.id);
  tasks.bindSession(b, task.id);
  const note = message({ taskId: task.id, senderId: worker.id, content: '', details: '已交接' });
  log.length = 0;
  tasks.recordHandoffActivity(task.id, note);
  assert.deepEqual(effects(), ['handoff', 'room', 'execution']);
  assert.equal(tasks.view(task.id).handoffs[0].details, note.details);
  log.length = 0;
  const alert = tasks.deliverTaskAlert(task.id, { summary: ' 偏航 ', severity: 'critical' }, { sessionId: 'b' });
  assert.deepEqual([alert.target_session_id, log[0][1], log[0][2].type], ['b', 'lead', 'task.alert']);
  tasks.onSessionStateChange('a', 'failed', { error: '#< CLIXML <Objs ><S S="Error">bad &amp; sad</S></Objs>' });
  assert.equal(tasks.get(task.id).milestones.at(-1).text, '会话异常结束：bad & sad');
  assert.equal(tasks.get(task.id).alert.resolved, false);
  tasks.onSessionStateChange('b', 'stopped');
  assert.equal(tasks.get(task.id).alert.resolved, true);
  platform.store.save('platform-bots', { id: 'worker', enabled: false });
  const redirected = tasks.deliverTaskAlert(task.id, { summary: '提示' }, { sessionId: 'a' });
  assert.equal(redirected.target_session_id, 'b');
  assert.equal(tasks.resolveAlert(task.id), false);
  assert.equal(tasks.resolveAlert(task.id, { sessionId: 'a' }), false);
  assert.equal(tasks.get(task.id).alert.resolved, false);
  assert.equal(tasks.resolveAlert(task.id, { sessionId: 'b' }), true);
  assert.equal(tasks.get(task.id).alert.resolved, true);
});

test('prompt dismissal, user messages and room activity isolate the targeted tasks', t => {
  const { create, tasks, store, session } = fixture(t);
  const task = create();
  const waiting = create({ steps: [{ title: '临时', status: 'waiting' }] });
  const live = create({ steps: [{ title: '继续', status: 'waiting' }] });
  const done = create({ status: 'completed' });
  session('s', { task_id: live.id });
  store.save(taskRecords, { id: task.id, stalled: true, audit_count: 2 });
  tasks.onRoomActivity('r', 'session', task.id);
  assert.equal(tasks.get(task.id).stalled, false);
  tasks.onAwaitingUser('r', '确认', { taskId: task.id });
  assert.equal(tasks.get(task.id).status, 'active');
  assert.deepEqual(tasks.dismissWaiting('r', waiting.id).removedTaskIds, [waiting.id]);
  assert.deepEqual(tasks.dismissWaiting('r', live.id).removedTaskIds, []);
  assert.equal(tasks.get(live.id).steps[0].status, 'pending');
  tasks.onUserMessage('r');
  assert.ok(tasks.get(done.id).panel_hidden_at);
});

test('resume checks goal revision, task revision and mandate before unblocking', t => {
  const { tasks, platform, create, log, effects } = fixture(t);
  const task = create({ steps: [{ title: '等待', status: 'blocked' }], mandate_id: 'policy', mandate_version: '3' });
  const resume = options => tasks.resume('r', task.id, user, options);
  log.length = 0;
  assert.throws(() => resume({ goal_revision: 3 }), { code: 'goal_stale' });
  assert.throws(() => resume({ revision: 3 }), { code: 'task_stale' });
  platform.cognitionStore.checkMandateAuthority = (id, options) => {
    assert.deepEqual([id, options], ['policy', { action: 'local_experiment', expectedVersion: 3 }]);
    return { allowed: false, code: 'revoked' };
  };
  assert.throws(() => resume({}), { code: 'revoked' });
  assert.deepEqual(log, []);
  platform.cognitionStore.checkMandateAuthority = () => ({ allowed: true });
  const { task: active } = resume({ goal_revision: 1, revision: 1 });
  assert.deepEqual([active.status, active.steps[0].status, active.revision], ['active', 'in_progress', 2]);
  assert.deepEqual(effects(), ['enqueue', 'wake', 'room', 'execution']);
});

test('cancelling a goal stops its sessions but preserves bots still needed by another goal', async t => {
  const { create, tasks, session, log, effects, platform } = fixture(t);
  const task = create({ steps: [{ owner: 'worker', title: '执行' }] });
  const other = create();
  session('own', { task_id: task.id });
  session('other', { task_id: other.id, owner: lead });
  const failure = new Error('stop failed');
  platform.executions.stop = async (...args) => { log.push(['stop', ...args]); throw failure; };
  log.length = 0;
  const result = await tasks.cancel('r', task.id);
  assert.deepEqual([result.cancelled_task_ids, result.stopped_sessions], [[task.id], 1]);
  assert.deepEqual(result.work_state.tasks.map(x => x.id), [other.id]);
  assert.deepEqual(effects(), ['sync_outcome', 'close', 'purge', 'pause', 'room', 'execution', 'stop', 'bots', 'failed', 'purge', 'force', 'room', 'execution']);
  assert.deepEqual(log[6][1], { target: { kind: 'session', id: 'own' }, scope: 'target_and_owned_calls' });
  assert.deepEqual(log[7], ['bots', 'r', ['worker']]);
  assert.equal(log[8][2], failure);
  assert.deepEqual(log[10], ['force', 'r', ['own']]);
});

test('whole-room stop includes loose sessions, spares revoked sessions and clears staged proposals', t => {
  const { tasks, session, log, effects, create } = fixture(t);
  session('loose');
  session('revoked', { authority_revoked: true });
  tasks.stageProposal('r', { id: 'staged' });
  const empty = tasks.cancelAllForRoomSync('r', user, { pauseWakeups: false });
  assert.deepEqual(empty.sessionIds, ['loose']);
  assert.deepEqual(tasks.listStagedProposals('r'), []);
  assert.deepEqual(effects(), ['destroy', 'purge', 'room', 'execution']);
  const task = create();
  session('linked', { task_id: task.id });
  log.length = 0;
  const all = tasks.cancelAllForRoomSync('r');
  assert.deepEqual(all.sessionIds, ['linked', 'loose']);
  assert.deepEqual(effects(), ['sync_outcome', 'close', 'destroy', 'purge', 'pause', 'room', 'execution']);
  log.length = 0;
  assert.equal(tasks.cancelSyncSubtree('r', 'unknown').cancelledIds.length, 0);
  assert.deepEqual(log, []);
});

test('watchdog observes idle and repeat thresholds, stalls after two audits and honors draining', t => {
  const { tasks, create, platform, log } = fixture(t);
  const { id } = create();
  const tick = ms => { t.mock.timers.tick(ms); tasks.tick(); return tasks.get(id); };
  platform.draining = true;
  assert.equal(tick(119_999).audit_count, 0);
  platform.draining = false;
  assert.equal(tick(0).audit_count, 0);
  assert.equal(tick(1).audit_count, 1);
  assert.equal(tick(179_999).audit_count, 1);
  assert.equal(tick(1).audit_count, 2);
  assert.equal(tick(180_000).stalled, true);
  assert.equal(tick(180_000).stalled, true);
  assert.deepEqual(log.filter(x => x[0] === 'enqueue').map(x => x[2].audit_attempt), [1, 2]);
});

test('pending deliveries, wakeups, pauses, prompts and live activities each suppress audits', t => {
  const { tasks, store, platform, create, session } = fixture(t);
  const task = create();
  t.mock.timers.tick(200_000);
  const quiet = () => { tasks.tick(); assert.equal(tasks.get(task.id).audit_count, 0); };
  store.save('platform-deliveries', { id: 'd', status: 'pending', room_id: 'r', parent_task_id: task.id });
  assert.equal(tasks.roomHasPendingDeliveries('r'), true);
  quiet();
  store.remove('platform-deliveries', 'd');
  platform.deliveries.listRoomTimeWakeups = () => [{ next_due: Date.now() + 1, task_id: task.id, interval_ms: 10 }];
  quiet();
  platform.deliveries.listRoomTimeWakeups = () => [];
  platform.deliveries.roomChainState = () => ({ paused: true });
  quiet();
  platform.deliveries.roomChainState = () => null;
  platform.room.listOpenPrompts = () => [{}];
  quiet();
  platform.room.listOpenPrompts = () => [];
  platform.runtime.roomActivities = () => [{ phase: 'thinking', bot_id: 'worker' }];
  quiet();
  platform.runtime.roomActivities = () => [];
  session('busy', { task_id: task.id });
  quiet();
  store.remove(sessionRecords, 'busy');
  tasks.tick();
  assert.equal(tasks.get(task.id).audit_count, 1);
});

test('stale waiting tasks receive one reminder and completed tasks respect final session time', t => {
  const { tasks, create, session, store } = fixture(t);
  const waiting = create({ status: 'waiting' });
  const locked = create({ gate: lock });
  const done = create({ status: 'completed' });
  const tick = ms => { t.mock.timers.tick(ms); tasks.tick(); };
  tick(19_999);
  assert.ok(tasks.get(done.id));
  session('late', { task_id: done.id, status: 'completed', updated_at: new Date().toISOString() });
  tick(1);
  assert.ok(tasks.get(done.id));
  tick(19_999);
  assert.ok(tasks.get(done.id).panel_hidden_at);
  tick(900_000 - 39_999);
  assert.equal(tasks.get(waiting.id).audit_count, 1);
  tick(900_000);
  assert.equal(tasks.get(locked.id).audit_count, 0);
  assert.equal(store.list('platform-events').length, 1);
});

test('existing parent and session records migrate together once', t => {
  const { tasks, store, session } = fixture(t);
  store.save(taskRecords, { id: 'p', room_id: 'r', status: 'awaiting_user', steps: [{ title: 'go', status: 'pending_verify' }] });
  store.save(taskRecords, { id: 'child', parent_id: 'p', room_id: 'r', status: 'active', session_ids: ['c'] });
  store.save(taskRecords, { id: 'obsolete', room_id: 'r', status: 'stopped' });
  session('c', { task_id: 'child' });
  const visible = tasks.buildWorkState('r').tasks;
  assert.equal(visible.length, 1);
  assert.deepEqual([visible[0].id, visible[0].status, visible[0].steps[0].status, visible[0].goal_revision], ['p', 'waiting', 'in_progress', 1]);
  assert.equal(tasks.get('obsolete').status, 'cancelled');
  assert.ok(tasks.get('obsolete').panel_hidden_at);
  assert.equal(store.get(sessionRecords, 'c').task_id, 'p');
  assert.equal(tasks.findBySession('c').id, 'p');
});

test('parallel work sorts by gate, live work, fresh, stalled, waiting and completed status', t => {
  const { create, tasks, platform, store, session } = fixture(t);
  const done = create({ status: 'completed' });
  const waiting = create({ status: 'waiting' });
  const stalled = create();
  store.save(taskRecords, { id: stalled.id, stalled: true });
  const active = create();
  t.mock.timers.tick(1);
  const newer = create();
  const working = create();
  const gated = create({ gate: lock });
  session('parent', { engine: 'pi', task_id: working.id });
  platform.executions.openChildren = () => [{ id: 'child', updated_at: at, live_progress: '旧进展' }];
  platform.executions.roomLiveViews = () => [
    { execution_ref: { kind: 'session', id: 's' }, engine: 'pi' }, { execution_ref: { kind: 'conversation', id: 'c' } },
  ];
  platform.deliveries.listRoomTimeWakeups = () => [{ bot_id: 'lead' }];
  const work = tasks.buildWorkState('r');
  const expected = [gated, working, newer, active, stalled, waiting, done].map(x => x.id);
  assert.deepEqual(tasks.listForRoom('r').map(x => x.id), expected);
  assert.deepEqual(work.tasks.map(x => x.id), expected);
  assert.deepEqual(work.live_executions.map(x => x.is_heavy), [true, false]);
  assert.equal(work.active_wakeups[0].bot_name, 'Captain');
  assert.equal(work.tasks[1].liveness.activity_text, '旧进展');
});

test('message and session fallbacks agree on step owners, single goals and later updates', t => {
  const { tasks, create, session, store } = fixture(t);
  const first = create({ steps: [{ title: 'one', owner: worker }] });
  assert.equal(tasks.bindSession(session('sole', { owner: user })), first.id);
  t.mock.timers.tick(1);
  const second = create({ steps: [{ title: 'two' }] });
  assert.equal(tasks.resolveMessageTask('r', 'worker'), first.id);
  assert.equal(tasks.resolveMessageTask('r', 'lead'), second.id);
  assert.equal(tasks.resolveMessageTask('r', null, { mentions: ['worker'] }), first.id);
  assert.equal(tasks.bindSession(session('from-step')), first.id);
  store.save(taskRecords, { id: first.id, owner_bot_id: 'worker', audit_count: 2 });
  assert.equal(tasks.resolveMessageTask('r', 'worker'), first.id);
  tasks.onSessionStateChange('from-step', 'running');
  assert.equal(tasks.get(first.id).audit_count, 0);
  store.save(taskRecords, { id: first.id, stalled: true, alert: { resolved: false } });
  tasks.onUserMessage('r', first.id);
  assert.equal(tasks.get(first.id).alert.resolved, true);
  assert.equal(tasks.get(first.id).stalled, false);
});

test('empty rooms still refresh prompts, fallback alerts do not enqueue to unavailable owners', async t => {
  const { tasks, create, effects, store, log } = fixture(t);
  assert.deepEqual(tasks.dismissWaiting('r'), { count: 0, botIds: [], removedTaskIds: [] });
  tasks.onUserMessage('r');
  assert.deepEqual(effects(), ['room', 'execution']);
  assert.deepEqual(log, [['emit', 'room', { id: 'r' }], ['emit', 'execution', { room_id: 'r' }]]);
  const task = create();
  log.length = 0;
  tasks.deliverTaskAlert(task.id, { summary: '示例' });
  assert.equal(log[0][1], 'lead');
  store.save('platform-bots', { id: 'lead', enabled: false });
  log.length = 0;
  tasks.deliverTaskAlert(task.id, { summary: '提示' });
  assert.deepEqual(effects(), ['room', 'execution']);
  assert.deepEqual((await tasks.stop('r', task.id)).cancelled_task_ids, [task.id]);
});

test('single-shot room wakeups suppress audits and cancelled rows are cleared on tick', t => {
  const { tasks, platform, store, create, effects, log } = fixture(t);
  const task = create();
  const done = create({ status: 'completed' });
  log.length = 0;
  tasks.recordHandoffActivity(done.id, {});
  assert.deepEqual(effects(), ['room']);
  store.save(taskRecords, { id: done.id, status: 'cancelled' });
  t.mock.timers.tick(120_000);
  platform.deliveries.listRoomTimeWakeups = () => [{ next_due: Date.now() + 2 }];
  tasks.tick();
  assert.equal(tasks.get(task.id).audit_count, 0);
  assert.ok(tasks.get(done.id).panel_hidden_at);
});

test('migration normalizes active labels, legacy waiting steps and old terminal goals', t => {
  const { tasks, store } = fixture(t);
  store.save(taskRecords, { id: 'a', room_id: 'r', status: 'cooling_down', status_label: 'old', steps: [{ status: 'awaiting_user' }] });
  store.save(taskRecords, { id: 'b', room_id: 'r', status: 'completed', steps: [{ status: 'pending' }] });
  const active = tasks.get('a');
  assert.deepEqual([active.status, active.status_label, active.steps[0].status], ['active', null, 'waiting']);
  assert.equal(tasks.get('b').steps[0].status, 'done');
});

test('orphan migration retains linked live work and drops idle children', t => {
  const { tasks, store, session } = fixture(t);
  const orphan = { room_id: 'r', parent_id: 'gone', status: 'active' };
  for (const id of ['live', 'idle']) store.save(taskRecords, { id, ...orphan });
  session('child', { task_id: 'live' });
  assert.deepEqual(tasks.rawForRoom('r').map(x => [x.id, x.parent_id]), [['live', undefined]]);
});

test('room activity refreshes all active goals and a waiting goal with live work can reactivate', t => {
  const { create, tasks, session, update } = fixture(t);
  const active = create();
  const waiting = create({ status: 'waiting' });
  session('s', { task_id: waiting.id });
  t.mock.timers.tick(3000);
  tasks.onRoomActivity('r');
  assert.equal(tasks.get(active.id).last_progress_at, new Date().toISOString());
  assert.equal(tasks.get(waiting.id).last_progress_at, at);
  assert.equal(update({ task_id: waiting.id, live_summary: '继续' }).status, 'active');
});

test('an absent target leaves other work alone and failing bot stop still clears the selected goal', async t => {
  const { create, tasks, platform } = fixture(t);
  const active = create();
  const absent = tasks.cancelSyncSubtree('r', 'missing');
  assert.equal(absent.roomNowEmptyOfActiveTasks, false);
  assert.equal(tasks.get(active.id).status, 'active');
  platform.runtime.stopRoomBots = async () => { throw new Error('gone'); };
  assert.deepEqual((await tasks.cancel('r', active.id)).cancelled_task_ids, [active.id]);
  assert.equal(tasks.get(active.id).status, 'cancelled');
  assert.ok(tasks.get(active.id).panel_hidden_at);
});
