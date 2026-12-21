import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CognitionStore, buildFtsTokens, claimRecords, computeBayesianPreference, decayWeight,
  deliveryResultRecords, normalizeIndependentEvidence, subscriptionRecords, workCaseRecords,
} from '../../capabilities/platform/cognition-store.mjs';
import { at, lead, memory, room } from './platform-fixture.mjs';

function fixture(t) {
  const base = memory(t);
  return { ...base, cognition: new CognitionStore(base) };
}

test('evidence strips duplicates, caps weights and discounts stale or unverified samples', () => {
  const evidence = normalizeIndependentEvidence([
    { kind: 'user_action', id: 'a', weight: 9 }, { kind: 'user_action', id: 'a', weight: 0 },
    { kind: 'tool_result', id: 'b', derived: true }, { kind: 'summary', id: 'c' }, null,
  ], at);
  assert.deepEqual(evidence.map(e => [e.source_id, e.independent, e.learned_at]), [['a', true, at], ['b', false, at], ['c', false, at]]);
  assert.equal(evidence[0].weight, 5);
  assert.equal(decayWeight(at, Date.parse(at) + 3600000, 1), 0.5);
  assert.equal(computeBayesianPreference(evidence, [], { nowMs: Date.parse(at) }).estimate, 0.8571);
  assert.equal(computeBayesianPreference([], evidence).sample_bias, 'complaints_only');
  assert.match(buildFtsTokens('施工计划 Test'), /施工 工计 计划/);
});

test('work cases preserve original requests, merge turns and deduplicate late feedback by aspect', t => {
  const { cognition: c, events } = fixture(t);
  const goal = { id: 'g', title: '交付', room_id: 'r', active_constraints: ['first'], session_ids: ['s'] };
  const session = { id: 's', task_id: 'g', latest_call_id: 'c', status: 'failed' };
  const first = c.archiveWorkCase(goal, { originMessage: { id: 'o', content: 'first', attachments: [{ id: 'f', name: 'a', path: 'hidden' }] }, sessions: [session] });
  assert.equal(first.first_pass_status, 'failed');
  assert.equal(first.original_request_snapshot.attachments[0].path, undefined);
  const second = c.archiveWorkCase({ ...goal, active_constraints: [], status: 'completed' },
    { sessions: [session], originMessage: { id: 'other', content: 'later' } });
  assert.equal(second.original_request_snapshot.text, 'first');
  assert.deepEqual(second.active_constraints, []);
  assert.equal(second.repair_count, 1);
  assert.equal(second.archived_at, at);
  c.recordEngineTurnReceipt(session, 'c', { reported_model: 'A', status: 'completed' });
  const late = c.recordEngineTurnReceipt(session, 'c', { reported_model: 'B', status: 'completed' });
  assert.deepEqual(late.turns.map(turn => turn.reported_model), ['B']);
  assert.equal(late.terminal_status, 'completed');
  const feedback = { source_id: 'm', aspect: 'quality', polarity: 'positive' };
  const one = c.recordWorkCaseFeedback('g', feedback);
  assert.equal(c.recordWorkCaseFeedback(one.id, feedback).revision, one.revision);
  c.recordWorkCaseFeedback('g', { ...feedback, aspect: 'scope' });
  assert.deepEqual(c.getWorkCase('g').user_feedback.map(f => f.aspect), ['quality', 'scope']);
  assert.deepEqual(events.map(([, e]) => e.action), ['work_case_archived', 'work_case_archived']);
});

test('failed case indexing rolls back enriched record, saves a retryable skeleton and emits nothing', t => {
  const { cognition: c, store, events } = fixture(t);
  c._indexWorkCase = () => { throw new Error('index failed'); };
  const saved = c.archiveWorkCase({ id: 'g', title: 'one', status: 'stopped', session_ids: ['s'] });
  assert.ok(saved.archive_pending);
  assert.equal(saved.archive_error, 'index failed');
  assert.equal(store.get(workCaseRecords, saved.id).session_ids, undefined);
  assert.deepEqual(events, []);
});

test('claims merge unchanged evidence and reset changed propositions, including FTS invalidation', t => {
  const { cognition: c, events } = fixture(t);
  const base = { claim_type: 'preference', scope: room, subject: 'Style', proposition: '施工计划' };
  const positive = { kind: 'user_message', id: 'msg' };
  const first = c.upsertClaim({ ...base, positive_evidence: [positive] });
  assert.equal(first.confidence, 0.6667);
  assert.ok(c.searchFts('施工').some(row => row.record_id === first.id));
  const mixed = c.upsertClaim({ ...base, subject: 'style', positive_evidence: [positive], negative_evidence: [{ kind: 'user_action', id: 'neg' }] });
  assert.equal(mixed.id, first.id);
  assert.equal(mixed.confidence, 0.5);
  assert.equal(mixed.positive_evidence.length, 1);
  const revised = c.upsertClaim({ ...base, proposition: '材料', negative_evidence: [{ kind: 'user_action', id: 'other' }] });
  assert.equal(revised.prior_propositions[0].proposition, base.proposition);
  assert.equal(revised.positive_evidence.length, 0);
  assert.equal(revised.sample_bias, 'complaints_only');
  assert.equal(c.searchFts('施工').length, 0);
  assert.deepEqual(c.invalidateByEvidence('user_action', 'other'), { affected_claims: 1 });
  assert.equal(c.getClaim(first.id).status, 'revoked');
  assert.equal(c.listClaims().length, 0);
  assert.equal(c.rebuildFtsIndex(), 0);
  assert.deepEqual(events.map(([, e]) => e.action), ['claim_upsert', 'claim_upsert', 'claim_upsert']);
});

test('claim supersession is atomic with indexing and decisions never rewrite the prediction', t => {
  const { store, cognition: c } = fixture(t);
  const claim = c.upsertClaim({ subject: 'a', proposition: 'one', claim_type: 'instruction', confidence: 1 });
  assert.equal(claim.confidence, 0.65);
  const index = c._indexClaim;
  c._indexClaim = value => { if (value.id !== claim.id) throw new Error('new claim failed'); };
  assert.throws(() => c.upsertClaim({ subject: 'b', proposition: 'two', supersedes_ids: [claim.id] }), /new claim failed/);
  c._indexClaim = index;
  assert.equal(store.list(claimRecords).length, 1);
  assert.equal(c.getClaim(claim.id).status, 'active');
  const d = c.recordDecision({ prediction: { confidence: 0.8, claim_id: claim.id } });
  assert.throws(() => c.recordDecisionOutcome(d.id, { observed_at: '2025-01-01' }), { code: 'pre_decision_evidence' });
  assert.throws(() => c.recordDecisionOutcome(d.id, { source_kind: 'summary' }), { code: 'non_independent_evidence' });
  for (const source_id of ['a', 'a', 'b']) c.recordDecisionOutcome(d.id, { source_id, verdict: 'miss' });
  const [result] = c.listDecisions();
  assert.equal(result.outcomes.length, 2);
  assert.equal(result.calibrated_confidence, 0.338);
  assert.deepEqual(result.prediction, d.prediction);
  assert.equal(c.getClaim(claim.id).auto_apply_paused, true);
});

test('mandate confirmation checks actor and version, then enforces scope and rolling usage', t => {
  const { cognition: c, events } = fixture(t);
  const { id } = c.createMandateDraft({ title: 'try', activate: true, room_id: 'r', resources: { engines: ['pi'] } }, lead);
  assert.equal(c.checkMandateAuthority(id).code, 'mandate_draft');
  assert.throws(() => c.confirmMandate(id, { actor: lead }), { code: 'mandate_forbidden', status: 403 });
  assert.throws(() => c.confirmMandate(id, { version: 4 }), { code: 'mandate_stale', status: 409 });
  assert.equal(c.confirmMandate(id, { version: 1 }).version, 2);
  assert.equal(c.checkMandateAuthority(id).code, 'mandate_room_required');
  const check = options => c.checkMandateAuthority(id, { roomId: 'r', ...options });
  for (const [input, code] of [
    [{ expectedVersion: 1 }, 'mandate_version_mismatch'], [{ roomId: 'x' }, 'mandate_room_forbidden'],
    [{ workspacePath: 'area/project' }, 'mandate_workspace_forbidden'], [{ action: 'publish' }, 'mandate_action_forbidden'],
    [{ engineId: 'other' }, 'mandate_engine_not_allowed'],
  ]) assert.equal(check(input).code, code);
  assert.equal(check({ workspacePath: 'area/experiments/test' }).allowed, true);
  c.recordMandateRun(id, { run_id: 'one', status: 'running', duration_minutes: 5 });
  assert.equal(check().code, 'mandate_frequency_exhausted');
  assert.equal(check({ experimentId: 'one' }).allowed, true);
  const { usage_ledger: ledger } = c.recordMandateRun(id, { run_id: 'one', status: 'completed', duration_minutes: 12 });
  assert.deepEqual([ledger.total_runs, ledger.total_minutes], [1, 12]);
  c.pauseMandate(id); c.resumeMandate(id); c.revokeMandate(id);
  assert.equal(c.checkMandateAuthority(id).code, 'mandate_revoked');
  assert.deepEqual(events.map(([, e]) => e.action), ['created', 'confirmed', 'paused', 'resumed', 'revoked']);
});

test('displaying a digest propagates to exact revisions and never regresses the room read position', t => {
  const { cognition: c, store } = fixture(t);
  const child = { result_id: 'child', room_id: 'r' };
  const digest = { result_id: 'digest', room_id: 'r', bundled_results: [child], channel: 'hub', message_id: 'm' };
  c.registerDeliveryResult(child);
  c.registerDeliveryResult({ ...child, result_revision: 2 });
  c.registerDeliveryResult(digest);
  assert.equal(c.registerDeliveryResult(digest).deliveries.length, 1);
  const snapshot = { room_id: 'r', device_id: 'phone', last_read_seq: 7, visible_results: [digest] };
  assert.equal(c.recordClientVisibilitySnapshot(snapshot).updated_count, 1);
  assert.equal(c.recordClientVisibilitySnapshot({ ...snapshot, last_read_seq: 3 }).updated_count, 0);
  assert.equal(store.list('client-read-positions')[0].last_read_seq, 7);
  assert.equal(c.hasDeliveredOrDisplayed(child), true);
  assert.deepEqual(c.listUndisplayedResults().map(r => [r.result_id, r.result_revision]), [['child', 2]]);
  c.markResultConfirmed({ ...child, result_revision: 2, adopted_state: 'accepted' });
  assert.equal(c.listUndisplayedResults().length, 0);
  assert.equal(store.list(deliveryResultRecords).length, 3);
});

test('subscriptions establish a quiet baseline then report only changed versions and reset backoff', t => {
  const { cognition: c, store } = fixture(t);
  const sub = c.upsertSubscription({ source_id: 'models', interval_minutes: 1 });
  assert.equal(sub.interval_minutes, 5);
  const item = { id: 'one', version: 'v1' };
  assert.deepEqual(c.applySubscriptionPoll(sub.id, [item]), { changed: [], baseline: true });
  assert.deepEqual(c.applySubscriptionPoll(sub.id, [item]), { changed: [], baseline: false });
  assert.equal(c.recordSubscriptionFailure(sub.id, 'one').backoff_minutes, 5);
  assert.equal(c.recordSubscriptionFailure(sub.id, 'two').backoff_minutes, 10);
  assert.equal(c.listDueSubscriptions().length, 0);
  const next = c.applySubscriptionPoll(sub.id, [{ ...item, version: 'v2' }], { cursor: 'p' });
  assert.equal(next.changed[0].prev_version, 'v1');
  const saved = store.get(subscriptionRecords, sub.id);
  assert.deepEqual([saved.failure_count, saved.cursor, saved.last_error], [0, 'p', null]);
});
