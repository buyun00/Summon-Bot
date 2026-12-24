import assert from 'node:assert/strict';
import test from 'node:test';
import { AttentionScheduler } from '../../capabilities/platform/attention-scheduler.mjs';
import { AttentionField } from '../../capabilities/platform/attention-field.mjs';
import { ActivationNerves } from '../../capabilities/platform/activation-nerves.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';
import { manageField } from '../../capabilities/platform/field-actions.mjs';
import { InferenceSpeedService, speedAdviceRecords, speedSettingRecords } from '../../capabilities/platform/inference-speed.mjs';
import { at, memory, worker, user } from './platform-fixture.mjs';

function experiment(t, { cancelled = false, expired = false, fail = false } = {}) {
  const { store, record, events } = memory(t);
  const platform = {
    store, resources: { finish: record('finish') },
    room: { send: (...args) => { record('send')(...args); return fail ? {} : { id: 'published' }; } },
  };
  const cognitionStore = {
    getMandate: () => ({ id: 'm', status: 'active', version: 4, valid_until: expired ? at : null }),
    getFollowUpAction: () => ({ status: cancelled ? 'cancelled' : 'running' }),
    recordMandateRun: record('run'), updateFollowUpAction: record('update'),
    registerDeliveryResult: input => { record('register')(input); return input; },
  };
  const scheduler = new AttentionScheduler({ platform, cognitionStore });
  scheduler.activeExperiments.set('e', {
    experiment_id: 'e', mandate_id: 'm', mandate_version: 4, action_id: 'action',
    status: 'running', delivery_target: 'room:r', room_id: 'r', started_at: at, lease_id: 'lease',
  });
  const complete = () => scheduler.completeExperiment('e', { observedResult: 'done', evaluationVerdict: 'improved' });
  return { platform, scheduler, events, complete };
}

test('experiment without a live session releases its lease before the caller regains control', async t => {
  const { scheduler, events } = experiment(t);
  const task = scheduler.teardownExperiment('e');
  assert.deepEqual(events.map(x => x[0]), ['finish', 'run']);
  assert.equal(scheduler.activeExperiments.has('e'), false);
  assert.equal((await task).status, 'completed');
});

for (const mode of ['success', 'failed', 'expired', 'cancelled']) {
  test('experiment delivery and outcome registration: ' + mode, async t => {
    const { events, complete } = experiment(t, {
      cancelled: mode === 'cancelled', expired: mode === 'expired', fail: mode === 'failed',
    });
    const result = await complete();
    const expected = ['finish', 'run'];
    if (mode === 'success' || mode === 'failed') expected.push('send');
    expected.push('register');
    if (mode !== 'cancelled') expected.push('update');
    assert.deepEqual(events.map(x => x[0]), expected);
    assert.equal(result.delivered, mode === 'success');
    assert.equal(result.delivery_result.status, mode === 'success' ? 'delivered' : mode === 'failed' ? 'failed' : 'generated');
    if (mode === 'success') {
      const [, target, body, sender, opts] = events[2];
      assert.deepEqual([target, body.delivery_meta.result_id, sender, opts.skipDelivery, opts.webhookNotify],
        ['r', 'experiment:e', 'system', true, false]);
    }
    if (mode === 'failed') assert.equal(result.delivery_error, 'room_send_returned_no_message_id');
    if (mode === 'expired') assert.equal(result.delivery_skipped_reason, 'mandate_expired');
    if (mode === 'cancelled') assert.equal(result.delivery_skipped_reason, 'action_cancelled');
  });
}

test('room membership, drafts, subscriptions and idea state share the same actor and room', t => {
  const base = memory(t);
  const field = new AttentionField({ ...base, dataRoot: '.' });
  const cognitionStore = new CognitionStore(base);
  const platform = { ...base, field, cognitionStore, roomMembers: () => [worker.id] };
  const act = (action, patch = {}, actor = worker) => manageField(platform, { action, room_id: 'r', ...patch }, { actor });
  assert.throws(() => act('register_watch', { target_bot_id: 'other' }), { code: 'field_forbidden' });
  const draft = act('draft_mandate', { title: 'draft', surface_card: false });
  assert.equal(draft.mandate.status, 'draft');
  assert.equal(draft.mandate.delivery_target, 'room:r');
  assert.deepEqual(draft.mandate.scope.rooms, ['r']);
  const sub = act('register_subscription', { source_id: 'hook', visibility: 'shared_signal' });
  assert.equal(sub.room_id, 'r');
  assert.equal(sub.source_room_id, 'r');
  assert.equal(sub.notify_scope, 'room');
  assert.throws(() => act('register_subscription', { source_id: 'global-denied', notify_scope: 'global' }), { code: 'field_forbidden' });
  const globalSub = manageField(platform, { action: 'register_subscription', source_id: 'global-hook', notify_scope: 'global' }, { actor: user });
  assert.equal(globalSub.room_id, null);
  assert.equal(globalSub.notify_scope, 'global');
  assert.throws(() => act('cancel_subscription', { id: globalSub.id }), { code: 'field_forbidden' });
  act('cancel_subscription', { id: globalSub.id }, user);
  assert.equal(cognitionStore.listSubscriptions().find(item => item.id === globalSub.id).enabled, false);
  const idea = act('record_idea', { subject: 'idea', title: 'title', summary: 'body' });
  assert.equal(idea.room_id, 'r');
  assert.equal(field.listIdeas({ room_id: 'r' })[0].id, idea.id);
  assert.equal(field.actOnIdea(idea.id, 'dismiss', { actor: user }).status, 'dismissed');
});

test('model subscription records a baseline silently and emits only a real catalog change', t => {
  const base = memory(t);
  const cognitionStore = new CognitionStore(base);
  let model = 'a';
  const platform = {
    ...base, cognitionStore, field: new AttentionField({ ...base, dataRoot: '.' }),
    models: { catalog: () => ({ connections: [{ id: 'conn', model }] }) },
  };
  const scheduler = new AttentionScheduler({ platform, cognitionStore });
  platform.attentionScheduler = scheduler;
  manageField(platform, { action: 'register_subscription', source_type: 'model_catalog', source_id: 'models' }, { actor: user });
  const poll = () => scheduler.pollDueSubscriptions(Date.now(), { forceSourceTypes: ['model_catalog'] });
  assert.equal(poll().changed, 0);
  model = 'b';
  assert.equal(poll().changed, 1);
  assert.equal(platform.field.listTensions({ domain: 'external.watch' }).length, 1);
  assert.equal(poll().changed, 0);
});

test('dream schedule remains private and repeated watermarks do not postpone the timer', t => {
  const base = memory(t);
  const field = new AttentionField({ ...base, dataRoot: '.' });
  const dispatched = [];
  const roomDreamer = { resolveModel: () => true, dispatchTension: item => dispatched.push(item.id) };
  const platform = { ...base, field, runtime: { roomDreamer } };
  const nerves = new ActivationNerves(platform);
  const scheduler = new AttentionScheduler({ platform, cognitionStore: new CognitionStore(base) });
  const input = { mode: 'digest', roomId: 'r', delayMs: 2000, preserveExistingSchedule: true, meta: { trigger_reason: 'busy_watermark' } };
  const item = nerves.postDreamTension(input);
  assert.equal(item.visibility, 'domain_private');
  t.mock.timers.tick(1000);
  assert.equal(nerves.postDreamTension(input).next_check_at, item.next_check_at);
  assert.equal(scheduler.tickDreamTensions().dispatched, 0);
  t.mock.timers.tick(1001);
  assert.equal(scheduler.tickDreamTensions().dispatched, 1);
  assert.deepEqual(dispatched, [item.id]);
});

test('quota sharing masks other room IDs and advice is withdrawn only after all windows reset together', t => {
  const base = memory(t);
  const service = new InferenceSpeedService({ ...base, models: { catalog: () => ({ connections: [] }) } });
  const tank = { id: 'test', usage: {} };
  service.resolveTankForTarget = () => tank;
  for (const id of ['r', 'private-room']) {
    base.store.save('rooms', { id });
    base.store.save(speedSettingRecords, { id: 'speed:' + id, room_id: id, speed: 'fast', active: true, scope_kind: 'room_chat', revision: 1 });
  }
  base.store.save(speedAdviceRecords, { id: 'notice', status: 'open', tank_id: tank.id, room_id: 'r' });
  const sample = (a, b) => {
    tank.usage.windows = [a, b].map((resetsAt, i) => ({
      name: 'window-' + i, remainingPercent: 70, durationMinutes: i ? 10080 : 300, resetsAt,
    }));
    return service.onQuotaUpdated([tank])[0];
  };
  const first = sample('a', 'b');
  assert.equal(first.shared_accelerated_room_count, 2);
  assert.equal(first.snapshot_signature.includes('private-room'), false);
  service.markTankEvaluated(tank.id, first.snapshot_signature);
  assert.equal(sample('a', 'b').changed, false);
  assert.deepEqual(sample('c', 'b').reset_window_names, ['window-0']);
  assert.equal(service.getAdvice('notice').status, 'open');
  sample('d', 'e');
  assert.equal(service.getAdvice('notice').status, 'withdrawn');
});
