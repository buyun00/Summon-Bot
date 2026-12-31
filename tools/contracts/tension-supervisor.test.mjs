import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionScheduler } from '../../capabilities/platform/attention-scheduler.mjs';
import { noteTaskDelivered } from '../../capabilities/platform/activation-dreams.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';
import { TensionSupervisorService } from '../../capabilities/platform/tension-supervisor.mjs';
import { normalizeCard } from '../../capabilities/chatroom/message-data.mjs';
import { applyRoomDocUpdates } from '../../bot/src/runtime/dream-archives.mjs';
import { RoomDeepTrackState } from '../../bot/src/runtime/deep-track-state.mjs';
import { resolveDeepTrackTarget } from '../../capabilities/models/deep-resolver.mjs';
import { fixture } from './task-fixture.mjs';

function setup(t) {
  const f = fixture(t);
  const { platform, tasks, store } = f;
  platform.tasks = tasks;
  const service = platform.tensionSupervisor = new TensionSupervisorService(platform);
  const results = new CognitionStore({ store });
  const pending = () => service.getRecord('r')?.pending_triggers || [];
  return { ...f, service, pending, results };
}

test('policy actions survive message normalization and revoke only the selected project and kind', t => {
  const { platform, service, store } = setup(t);
  const cards = [];
  platform.surfaceToSummon = ({ card, kind, summary }) => {
    const message = store.save('messages', { id: 'm' + cards.length, card: normalizeCard({ ...card, kind, summary }) });
    cards.push(message);
    return { surfaced: true, message };
  };
  platform.room.updateMessageCard = (id, patch) => store.save('messages', {
    id, card: normalizeCard({ ...platform.room.getMessage(id).card, ...patch }),
  });
  const options = { roomId: 'r', tank: { id: 'account' }, engineId: 'account' };
  const credit = service.notifyModelPolicyChoice({ ...options, kind: 'credits_deep' });
  const fallback = service.notifyModelPolicyChoice({ ...options, kind: 'engine_unavailable' });
  assert.notEqual(credit.lease_key, fallback.lease_key);
  assert.equal(cards.length, 2);
  const act = (item, action) => service.resolveModelPolicyAction(item.lease_key, action,
    { messageId: item.message_id, decisionId: item.decision_id });
  assert.throws(() => act(credit, 'policy_allow_engine_fallback_window'), { code: 'action_not_offered_by_card' });
  act(credit, 'policy_allow_credits_project_permanent');
  act(fallback, 'policy_allow_engine_fallback_window');
  const card = () => platform.room.getMessage(credit.message_id).card;
  assert.equal(card().status, 'confirmed');
  assert.equal(card().revocable_policy, true);
  assert.equal(service.resolveEffectivePolicyLease({ tankId: 'account', roomId: 'r' }).permanent, true);
  assert.equal(service.resolveEffectivePolicyLease({ tankId: 'account', roomId: 'other' }), null);
  act(credit, 'policy_revoke');
  assert.equal(card().status, 'revoked');
  assert.ok(!card().revocable_policy);
  assert.equal(service.getPolicyLease(credit.lease_key), null);
  assert.equal(service.getPolicyLease(fallback.lease_key).decision, 'allow_engine_fallback');
});

test('the scheduler passes the full autonomous reservation and dispatches hub requests separately', t => {
  const { platform, service, pending } = setup(t);
  const checks = [], batches = [];
  platform.resources = { checkAutonomousBudget: ({ reserveTokens }) => {
    checks.push(reserveTokens);
    return { allowed: reserveTokens <= 500, code: 'user_daily_token_cap' };
  } };
  platform.attentionScheduler = new AttentionScheduler({ platform });
  service.enqueueTrigger('r', { kind: 'regular' });
  service.enqueueTrigger('r', { kind: 'hub_user_directive', from_hub: true });
  platform.runtime.tensionSupervisor = { enqueueRoomReview: (_, batch) => batches.push(batch) };
  assert.equal(service.dispatchRoomIfReady('r'), true);
  assert.deepEqual(batches[0].map(item => item.kind), ['hub_user_directive']);
  service.ackTriggers('r', batches[0].map(item => item.id));
  assert.equal(service.dispatchRoomIfReady('r', Date.now(), { bypassGap: true }), false);
  assert.deepEqual(checks, [8000]);
  assert.equal(pending()[0].kind, 'regular');
  assert.equal(batches.length, 1);
});

test('stopped queries keep their original permissions after resume, even alongside a new hub instruction', t => {
  const { platform, service } = setup(t);
  let stopped = true;
  platform.deliveries.isRoomStopped = () => stopped;
  service.instructSupervisor({ roomId: 'r', instruction: 'Report', sourceMessageId: 'first' });
  stopped = false;
  t.mock.timers.tick(10);
  service.instructSupervisor({ roomId: 'r', instruction: 'Proceed', sourceMessageId: 'second' });
  const batches = [];
  platform.runtime.tensionSupervisor = { enqueueRoomReview: (_, batch) => batches.push(batch) };
  assert.equal(service.dispatchRoomIfReady('r'), true);
  assert.deepEqual(batches[0].map(item => item.message_id), ['first']);
  assert.equal(batches[0][0].read_only_stopped, true);
  service.ackTriggers('r', batches[0].map(item => item.id));
  assert.equal(service.dispatchRoomIfReady('r'), true);
  assert.deepEqual(batches[1].map(item => item.message_id), ['second']);
  assert.ok(!batches[1][0].read_only_stopped);
});

test('orphaned triggers become pending again and only a failed item waits for its retry', t => {
  const { service, platform, pending } = setup(t);
  service.enqueueTrigger('r', { kind: 'hub_user_directive', anchor: 'old' });
  const id = pending()[0].id;
  service.markTriggersInFlight('r', [id]);
  const restarted = new TensionSupervisorService(platform);
  assert.equal(restarted.recoverOrphanedInFlight('r'), 1);
  assert.equal(pending()[0].state, 'pending');
  restarted.releaseTriggersOnFailure('r', [id], { backoffMs: 5000 });
  const batches = [];
  platform.runtime.tensionSupervisor = { enqueueRoomReview: (_, batch) => batches.push(batch) };
  restarted.enqueueTrigger('r', { kind: 'hub_user_directive', anchor: 'fresh' });
  assert.deepEqual(batches[0].map(item => item.anchor), ['fresh']);
  restarted.ackTriggers('r', batches[0].map(item => item.id));
  assert.equal(restarted.dispatchRoomIfReady('r', Date.now() + 4999), false);
  assert.equal(restarted.dispatchRoomIfReady('r', Date.now() + 5000), true);
  assert.deepEqual(batches[1].map(item => item.id), [id]);
});

test('only time watches register and retired artifact/stage hooks stay no-ops', t => {
  const { service, create, pending } = setup(t);
  const task = create({ intent: 'execute' });
  assert.equal(service.registerWatch('r', { kind: 'artifact_version', artifact_result_id: 'asset' }), null);
  assert.equal(service.registerWatch('r', { kind: 'task_stage', task_id: task.id, goal_revision: task.goal_revision }), null);
  assert.equal(service.onArtifactVersionRegistered({ roomId: 'r', taskId: task.id, resultId: 'asset', resultRevision: 1 }), 0);
  assert.equal(service.onTaskStageChanged('r', task, [{ id: 's1', status: 'done' }]), 0);
  const dueIso = new Date(Date.now() + 60_000).toISOString();
  const watch = service.registerWatch('r', {
    key: 'main-path',
    kind: 'time',
    task_id: task.id,
    goal_revision: task.goal_revision,
    next_check_at: dueIso,
    expected_outcome: 'User-visible chat sync live',
  });
  assert.equal(watch.kind, 'time');
  assert.equal(watch.goal_revision, task.goal_revision);
  assert.equal(watch.expected_outcome, 'User-visible chat sync live');
  assert.deepEqual(service.listWatches('r').map(w => w.key), ['main-path']);
  service.tick(Date.parse(dueIso) + 1000);
  assert.deepEqual(service.listWatches('r'), []);
  const trig = pending().find(item => item.kind === 'watch_time_due');
  assert.ok(trig);
  assert.equal(trig.expected_outcome, 'User-visible chat sync live');
  assert.equal(trig.goal_revision, task.goal_revision);
});

test('time watches stay quiet while the room waits solely on the user', t => {
  const { service, create, pending } = setup(t);
  const task = create({ intent: 'execute', status: 'waiting', waiting_on: 'user', waiting_reason: '等你确认' });
  const dueIso = new Date(Date.now() + 60_000).toISOString();
  service.registerWatch('r', {
    key: 'user-wait',
    kind: 'time',
    task_id: task.id,
    goal_revision: task.goal_revision,
    next_check_at: dueIso,
    expected_outcome: 'Resume after approval',
  });
  service.tick(Date.parse(dueIso) + 1000);
  assert.deepEqual(service.listWatches('r').map(w => w.key), ['user-wait']);
  assert.equal(pending().some(item => item.kind === 'watch_time_due'), false);
});

test('periodic check enqueues room-wide alongside unrelated pending triggers without binding to task 0', t => {
  const { service, create, pending, store } = setup(t);
  const first = create({ title: 'First', intent: 'execute' });
  const second = create({ title: 'Second', intent: 'execute' });
  service.enqueueTrigger('r', { kind: 'watch_time_due', anchor: 'watch_time:w1', task_id: first.id, goal_revision: 1 });
  const dueMs = Date.now() + 30 * 60_000;
  service.tick(dueMs);
  const periodic = pending().filter(item => item.kind === 'periodic_stagnation_check');
  assert.equal(periodic.length, 1);
  assert.equal(periodic[0].anchor, 'stagnation:r');
  assert.equal(periodic[0].task_id, undefined);
  assert.equal(periodic[0].goal_revision, undefined);
  assert.equal(pending().some(item => item.kind === 'watch_time_due'), true);
  // Subsequent ticks deduplicate the already queued periodic trigger.
  service.tick(dueMs + 60_000);
  assert.equal(pending().filter(item => item.kind === 'periodic_stagnation_check').length, 1);
  // Stopping one of two tasks keeps the room-wide periodic trigger; stopping the last task prunes it and goes dormant.
  store.save('room-tasks', { id: first.id, status: 'cancelled' });
  service.onTaskStopped('r', first.id);
  assert.equal(pending().filter(item => item.kind === 'periodic_stagnation_check').length, 1);
  store.save('room-tasks', { id: second.id, status: 'cancelled' });
  service.onTaskStopped('r', second.id);
  assert.equal(pending().filter(item => item.kind === 'periodic_stagnation_check').length, 0);
  assert.equal(service.getRecord('r').status, 'dormant');
});

test('a displayed return digest for the previous goal never hides the next revision', t => {
  const { platform, results } = setup(t);
  platform.cognitionStore = results;
  platform.field = {};
  const nerves = { platform, postDreamTension() {} };
  const task = { id: 'goal', title: 'Review', room_id: 'r', goal_revision: 1 };
  noteTaskDelivered(nerves, task);
  const prior = { room_id: 'r', result_id: 'task:goal', result_revision: 1 };
  results.registerDeliveryResult({ ...prior, channel: 'summon_hub', message_id: 'digest', status: 'delivered' });
  results.recordClientVisibilitySnapshot({ device_id: 'desktop', visible_results: [prior] });
  assert.equal(results.listUndisplayedResults().length, 0);
  noteTaskDelivered(nerves, { ...task, goal_revision: 2 });
  results.recordClientVisibilitySnapshot({ device_id: 'phone', visible_results: [prior] });
  assert.deepEqual(results.listUndisplayedResults().map(r => [r.result_id, r.result_revision]), [['task:goal', 2]]);
  results.registerDeliveryResult({ room_id: 'r', result_id: 'artifact', result_revision: 4, task_id: 'goal',
    goal_revision: 3, channel: 'source_room', message_id: 'delivered', status: 'delivered' });
  noteTaskDelivered(nerves, { ...task, goal_revision: 3 });
  assert.ok(!results.listUndisplayedResults().some(r => r.result_id === 'task:goal' && r.result_revision === 3));
});

test('a pending send is not evidence of delivery for adoption', t => {
  const { platform, create, update, results, store, message } = setup(t);
  const task = create();
  platform.cognitionStore.markResultConfirmed = args => results.markResultConfirmed(args);
  const row = results.registerDeliveryResult({ room_id: 'r', task_id: task.id, result_id: 'asset',
    channel: 'source_room', message_id: 'queued', status: 'pending' });
  message({ id: 'adopt', replyTo: 'queued' });
  update({ task_id: task.id, status: 'completed', user_adopted: true, user_message_id: 'adopt' });
  assert.equal(store.get('delivery-results', row.id).adopted_state, 'unknown');
});

test('a disabled, cooling, or unconfigured manual engine never falls through to an unapproved alternative', () => {
  const base = { catalog: { deepDiscuss: { mode: 'engine', engine_id: 'codex' },
    connections: [{ id: 'chat', model: 'model' }] }, roomId: 'r' };
  const engine = { id: 'codex', available: true, supports_read_only: true };
  const choices = [
    { enginesList: [] },
    { enginesList: [engine] },
    { enginesList: [engine], engineTiersFor: () => ({ deep: { model: 'model' } }),
      burnTracker: { isCoolingDown: () => true } },
  ];
  for (const options of choices) {
    const blocked = [];
    const target = resolveDeepTrackTarget({ ...base, ...options, onPolicyBlocked: info => blocked.push(info) });
    assert.equal(target.mode, 'none');
    assert.equal(target.source, 'manual_engine');
    assert.deepEqual(blocked.map(b => [b.kind, b.engineId, b.roomId]), [['engine_unavailable', 'codex', 'r']]);
  }
});

test('adoption follows the delivered message, preserving unsent revisions and other tasks', t => {
  const { platform, create, update, results, message, store } = setup(t);
  const task = create();
  const other = create({ title: 'Other' });
  platform.cognitionStore.markResultConfirmed = args => results.markResultConfirmed(args);
  const add = (task_id, result_revision, message_id, status = 'delivered') =>
    results.registerDeliveryResult({ user_id: 'user', room_id: 'r', result_id: 'asset', result_revision,
      task_id, goal_revision: 1, channel: 'source_room', message_id, status });
  const one = add(other.id, 1, 'm1'), two = add(task.id, 2, 'm2'), three = add(task.id, 3, null, 'generated');
  const get = row => store.get('delivery-results', row.id);
  message({ id: 'm1', senderId: 'lead', delivery_meta: { result_id: 'asset', result_revision: 1 } });
  function adopt(id, replyTo) {
    message({ id, replyTo });
    update({ task_id: task.id, status: 'completed', user_adopted: true, user_message_id: id });
  }
  adopt('u1', 'm1');
  assert.equal(get(one).task_id, other.id);
  assert.equal(get(one).adopted_state, 'unknown');
  assert.equal(get(two).adopted_state, 'unknown');
  adopt('u2', 'm2');
  assert.equal(get(two).adopted_state, 'adopted');
  assert.equal(get(two).user_message_id, 'u2');
  assert.equal(get(three).adopted_state, 'unknown');
});

test('same-candidate deep targets refresh the effective effort without losing the session', () => {
  const state = new RoomDeepTrackState();
  const target = { mode: 'engine', engine_id: 'codex', candidate_key: 'engine:codex:model', effort: 'max' };
  state.enter('r', 'lead', target);
  state.updateEngineSession('r', { botId: 'lead', sessionId: 's1' });
  const refreshed = state.enter('r', 'lead', { ...target, effort: 'high' });
  assert.equal(refreshed.target_snapshot.effort, 'high');
  assert.equal(refreshed.engine_session_id, 's1');
});

test('concurrent edits defer stale CURRENT writes and allow same-batch atomic writes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'summon-doc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'docs'));
  const current = join(root, 'docs', 'CURRENT.md');
  const initial = '# Index\n\n## A\n\nforeground\n\n## B\n\noriginal\n';
  writeFileSync(current, initial);
  const dream = { platform: { roomWorkspaces: () => ({ roomWorkspace: { path: root } }) }, hasSecret: () => false };
  const update = (section, content) => ({ path: 'docs/CURRENT.md', section, content });
  const apply = (items, stamp) => applyRoomDocUpdates(dream, 'r', items, {
    docStartMtimes: new Map([['docs/current.md', stamp]]),
  });
  const stamp = statSync(current).mtimeMs;
  for (const heading of ['A', '## A']) {
    assert.deepEqual(await apply([update(heading, 'stale')], stamp - 1000), { updated: [], failed: ['docs/CURRENT.md'] });
    assert.equal(readFileSync(current, 'utf8'), initial);
  }
  assert.deepEqual((await apply([update('A', 'first'), update('B', 'second')], stamp)).failed, []);
  const saved = readFileSync(current, 'utf8');
  for (const text of ['foreground', 'first', 'second']) assert.ok(saved.includes(text));
});
