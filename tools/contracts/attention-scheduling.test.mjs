import assert from 'node:assert/strict';
import test from 'node:test';
import { AttentionScheduler } from '../../capabilities/platform/attention-scheduler.mjs';
import { ActivationNerves } from '../../capabilities/platform/activation-nerves.mjs';
import { CognitionResolver } from '../../capabilities/platform/cognition-resolver.mjs';
import { manageField } from '../../capabilities/platform/field-actions.mjs';
import { InferenceSpeedService } from '../../capabilities/platform/inference-speed.mjs';
import { at, memory, worker } from './platform-fixture.mjs';
import { AttentionField } from '../../capabilities/platform/attention-field.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';

test('budget rejects before consumption, new evidence bypasses the fuse but not an explicit limit', () => {
  const usage = { calls: 40, total_tokens: 64 };
  const s = new AttentionScheduler({
    platform: {
      resources: {
        problemUsage: () => usage,
        recentAutonomousCallCount: () => 18,
      },
    },
  });
  assert.equal(s.consumeDailyAutonomousBudget(1, 1).count, 1);
  assert.equal(s.consumeDailyAutonomousBudget(2, 1).code, 'daily_autonomous_call_cap');
  assert.equal(s.autonomousModelCalls, 1);
  assert.equal(s.checkProblemBudget('x').code, 'problem_short_window_runaway_fuse');
  assert.equal(s.checkProblemBudget('x', { hasNewEvidence: true }).allowed, true);
  assert.equal(s.checkProblemBudget('x', { hasNewEvidence: true, maxCalls: 40 }).code, 'problem_call_cap');
  assert.equal(s.checkProblemBudget('x', { hasNewEvidence: true, maxTokens: 64 }).code, 'problem_token_cap');
});

test('screening filters before deduplication and rotates before prioritising signals', () => {
  const cursors = new Map();
  const s = new AttentionScheduler({ platform: {}, cognitionStore: {
    getCursor: k => cursors.get(k), saveCursor: (k, v) => cursors.set(k, v),
  } });
  const cycle = () => s.structuralPreScreen([
    { id: 'a', authorized: false }, { id: 'a' }, { id: 'a' },
    { id: 'b', processed_evidence_version: 1, pending_reactivation_signals: ['wake'] },
    { id: 'c' }, { id: 'd', processed_evidence_version: 1 },
  ], { nowMs: 0, cursorKey: 'queue', persistCursor: true, maxK: 2 }).map(i => i.id);
  assert.deepEqual(cycle(), ['b', 'a']);
  assert.deepEqual(cursors.get('queue'), { last_id: 'b', total_eligible: 3, batch_size: 2 });
  assert.deepEqual(cycle(), ['a', 'c']);
});

test('experiment continuation retains the original clock and one mandate charge', t => {
  const { store, record, events } = memory(t);
  const s = new AttentionScheduler({ platform: { store }, cognitionStore: { recordMandateRun: record('run') } });
  s.activeExperiments.set('e', { experiment_id: 'e', mandate_id: 'm', status: 'prepared' });
  s.attachPendingSession('e', '1');
  s.markExperimentRunning('e', '1');
  t.mock.timers.tick(1000);
  const next = s.markExperimentRunning('e', '2');
  assert.deepEqual(next.session_ids, ['1', '2']);
  assert.equal(next.started_at, at);
  assert.equal(events.length, 1);
  assert.equal(s.activeExperimentCountForMandate('m'), 1);
  s.markExperimentUnknown('e', '2');
  assert.equal(s.markExperimentRunning('e', '3'), null);
  assert.equal(s.attachPendingSession('e', '3').reason, 'experiment_not_active:unknown_start');
});

test('presence yields to typing, clears on room switch, and expires devices and self writes independently', t => {
  const nerves = new ActivationNerves({ ...memory(t), field: {} });
  const input = { room_id: 'r', composing: true };
  nerves.suppressSelfWrite('root/docs', 1500);
  nerves.recordPresenceTransition(input);
  assert.equal(nerves.isSelfWriteSuppressed('root/docs/test'), true);
  assert.equal(nerves.recordPresenceTransition({ type: 'room_entered', room_id: 'r' }).reason, 'user_composing');
  t.mock.timers.tick(1500);
  assert.equal(nerves.isSelfWriteSuppressed('root/docs/test'), false);
  assert.equal(nerves.isUserComposing('r'), true);
  nerves.recordPresenceTransition({ room_id: 'r', active_room_id: null });
  assert.equal(nerves.isUserComposing(), false);
  assert.equal(nerves.isUserActivelyViewingRoom('r'), false);
  t.mock.timers.tick(60001);
  assert.deepEqual(nerves.activeDeviceSummary(), []);
});

test('live access changes invalidate all tokens for the session without touching a second session', t => {
  const { store } = memory(t);
  const resolver = new CognitionResolver({ platform: { store, isActiveSession: () => true } });
  const issue = id => resolver.issueSessionQueryToken({
    session: store.save('platform-sessions', { id }), roomId: 'r', actor: worker,
  }).token;
  store.save('rooms', { id: 'r', members: [worker.id] });
  const [first, second, other] = ['s', 's', 'other'].map(issue);
  assert.equal(resolver.verifySessionQueryToken(first).binding.room_id, 'r');
  store.save('rooms', { id: 'r', members: [] });
  assert.throws(() => resolver.verifySessionQueryToken(first), { code: 'cognition_access_revoked' });
  assert.throws(() => resolver.verifySessionQueryToken(second), { code: 'cognition_token_revoked' });
  assert.equal(resolver.revokeTokensForRoom('r'), 1);
  assert.throws(() => resolver.verifySessionQueryToken(other), { code: 'cognition_token_revoked' });
});

test('field actions check membership before dispatch and do not expose hidden tensions', () => {
  const platform = { roomMembers: () => [], field: { getTension: () => ({}), canReadTension: () => false } };
  const call = action => manageField(platform, { action, id: 't', room_id: 'other' }, { actor: worker });
  for (const action of ['propose_decision', 'post', 'record_idea']) {
    assert.throws(() => call(action), { code: 'field_forbidden' });
  }
  assert.throws(() => call('claim_delivery'), { code: 'tension_not_found' });
});

test('in-flight accounting is scoped and idempotent even after a duplicate completion', t => {
  const speed = new InferenceSpeedService(memory(t));
  for (const id of ['a', 'a', 'b']) speed.markInFlight('s', id, true);
  speed.markInFlight('other', 'b', true);
  assert.equal(speed.inFlightCount('s'), 2);
  for (const id of ['b', 'b', 'a']) speed.markInFlight('s', id, false);
  assert.equal(speed.inFlightCount('s'), 0);
  assert.equal(speed.inFlightCount('other'), 1);
});

test('posting, merging and dismissing a tension preserves its identity, visibility and independent evidence', t => {
  const base = memory(t);
  base.store.save('rooms', { id: 'r', mode: 'direct', members: ['user', worker.id] });
  const field = new AttentionField({ ...base, dataRoot: '.' });
  const input = { domain: 'room.work', room_id: 'r', subject: 'work', summary: 'first' };
  const a = field.postTension(input);
  const b = field.postTension({ ...input, summary: 'second', visibility: 'shared_signal' });
  assert.equal(b.id, a.id);
  assert.equal(b.revision, a.revision + 1);
  assert.equal(b.evidence_version, a.evidence_version);
  assert.equal(b.visibility, 'domain_private');
  const dismissed = field.dismissTension(b.id, b.revision, { kind: 'user', id: 'user' });
  assert.equal(field.postTension(input, worker).revision, dismissed.revision);
  assert.equal(field.postTension(input, worker).status, 'dismissed');
});

test('follow-ups cancel stopped rooms, retry a busy investigation and count only actual enqueues', () => {
  const states = [], claims = [];
  const actions = ['gone', 'stopped', 'busy', 'accepted'].map(id => ({ id, room_id: id, action_kind: 'investigate' }));
  const scheduler = new AttentionScheduler({
    platform: {
      store: { get: (_, id) => id === 'gone' ? null : { id } },
      deliveries: { roomStopEpoch: id => Number(id === 'stopped') },
      runtime: { reflection: { enqueueInvestigation: item => ({ queued: item.id === 'accepted' }) } },
    },
    cognitionStore: {
      listFollowUpActions: () => actions,
      updateFollowUpAction: (id, update) => states.push([id, update.status, update.retry_reason]),
      claimFollowUpAction: id => { claims.push(id); return { id }; },
    },
  });
  assert.deepEqual(scheduler.dispatchPendingActions(), { checked: 4, dispatched: 1, cancelled: 2 });
  assert.deepEqual(claims, ['busy', 'accepted']);
  assert.deepEqual(states, [
    ['gone', 'cancelled', 'room_archived_or_missing'],
    ['stopped', 'cancelled', 'room_stop_epoch_advanced'],
    ['busy', 'failed_retryable', 'investigation_queue_busy'],
  ]);
});

test('a proposal revision retains sample-only soft notice until explicit user expansion', t => {
  const cognition = new CognitionStore(memory(t));
  const proposal = cognition.recordProposalDecision({ room_id: 'r', ai_introduced_choice: 'original' });
  const update = { actor_kind: 'user', source_kind: 'user_decision', actor_id: 'user', room_id: 'r' };
  const check = () => cognition.checkExecutionProposalBoundary({ roomId: 'r', actor: worker, access: 'write' });
  const initial = check();
  assert.equal(initial.allowed, true);
  assert.ok(initial.notices?.some(n => n.code === 'authorization_sample_only_notice'));
  const revised = cognition.addDecisionFeedback(proposal.id, { ...update, verdict: 'revise', revised_choice: 'new' });
  assert.equal(revised.ai_introduced_choice, 'new');
  assert.equal(revised.original_user_request.authorization_scope, 'partial_sample');
  const afterRevise = check();
  assert.equal(afterRevise.allowed, true);
  assert.ok(afterRevise.notices?.some(n => n.code === 'authorization_sample_only_notice'));
  cognition.addDecisionFeedback(proposal.id, { ...update, verdict: 'approve', authorization_scope: 'full_execute' });
  const expanded = check();
  assert.equal(expanded.allowed, true);
  assert.ok(!expanded.notices?.some(n => n.code === 'authorization_sample_only_notice'));
});

test('worker packets, queries and discovery agree on cross-room question visibility', t => {
  const base = memory(t);
  const cognitionStore = new CognitionStore(base);
  const field = new AttentionField({ ...base, dataRoot: '.' });
  const resolver = new CognitionResolver({ platform: { ...base, field }, cognitionStore });
  for (const id of ['r', 'other']) {
    base.store.save('rooms', { id, members: [worker.id] });
    cognitionStore.upsertOpenQuestion({ id, room_id: id, decision_impact: id, unresolved_reason: id, title: id });
  }
  const request = { actor: worker, roomId: 'r', allowCrossRoom: false };
  const directory = resolver.buildDiscoveryDirectory(request);
  assert.equal(directory.open_questions.length, 1);
  assert.equal(directory.open_questions[0].room_id, 'r');
  const packet = resolver.assembleWorkerPacket(request);
  assert.equal(packet.open_items.length, 1);
  assert.equal(packet.open_items[0].decision_impact, 'r');
  assert.equal(packet.room_id, 'r');
  assert.deepEqual(packet.counterexamples, resolver.resolveForQuery(request).counterexamples);
});

test('a failed speed authorization preserves settings, stale advice cannot close a new revision', async t => {
  const base = memory(t);
  const service = new InferenceSpeedService(base);
  base.store.save('rooms', { id: 'r', members: [worker.id] });
  const billing = { requires_explicit_cost_auth: true, mode: 'paid' };
  service.resolveRoomChatTarget = () => ({
    connection: { id: 'c' }, modelId: 'm',
    capabilities: { protocol: 'responses', tiers: { fast: { status: 'supported' } }, billing },
  });
  service.resolveTankForTarget = () => null;
  const args = { speed: 'fast', room_id: 'r' };
  const denied = await service.setSpeed(args, { actor: worker });
  assert.equal(denied.code, 'cost_authorization_required');
  assert.deepEqual(service.listSettings(), []);
  const first = await service.setSpeed(args);
  assert.equal(first.ok, true);
  assert.equal(first.room_speed.active, true);
  const card = service.publishAdvice({ room_id: 'r', message: 'review' });
  assert.equal(card.ok, true);
  const id = first.setting.id;
  base.store.save('inference-speed-settings', { id, revision: first.setting.revision + 1 });
  assert.throws(() => service.actOnAdvice(card.advice.id, { action: 'turn_off' }), { code: 'stale_revision' });
  assert.equal(service.getSetting(id).active, true);
  service.markInFlight(id, 'token', true);
  const result = service.clearSpeed({ room_id: 'r', setting_id: id });
  assert.equal(result.in_flight, true);
  assert.deepEqual(result.cleared_ids, [id]);
  assert.equal(service.getSetting(id).active, false);
});
