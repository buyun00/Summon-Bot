import assert from 'node:assert/strict';
import test from 'node:test';
import { DeliveryDispatcher } from '../../bot/src/runtime/dispatch.mjs';
import { parseFastReadResponse } from '../../bot/src/runtime/fast-read-decision.mjs';
import { BotStore } from '../../bot/src/storage/store.mjs';
import { Inbox } from '../../bot/src/storage/inbox.mjs';
import { runtimeRecords as R } from '../../bot/src/storage/runtime-records.mjs';
import {
  clearMemberWatch, listMemberWatches, registerMemberWatch,
  listMemberTemporaryFocus, setMemberTemporaryFocus,
} from '../../capabilities/bot-management/service.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';
import { ToolFileWrites } from '../../capabilities/platform/tool-files.mjs';
import { fixture as taskFixture } from './task-fixture.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function decide(targets) {
  const input = { items: [{ message_id: 'question', targets, track: 'deep', elevated_effort: 'high' }] };
  const result = parseFastReadResponse({ content: [{ type: 'text', text: JSON.stringify(input) }] }, ['question']);
  assert.equal(result.ok, true);
  return result.decisions.get('question');
}

test('fast read records a passive observation without a wake and treats hints and interrupts as actionable', () => {
  assert.equal(decide([{ to: 'progress', action: 'record' }]).route, 'quiet');
  assert.equal(decide([{ to: 'progress', action: 'hint' }]).work_kind, 'progress');
  assert.equal(decide([{ to: 'main', action: 'interrupt' }]).route, 'main');
});

for (const mainFirst of [true, false]) {
  test('one message splits progress by live task and reuses main and team routes, main first = ' + mainFirst, t => {
    const store = new BotStore(':memory:');
    t.after(() => store.close());
    const inbox = new Inbox(store, lead.id);
    inbox.putConversation({ id: 'main', kind: 'room', owner: lead, space: room });
    inbox.receive({ id: 'delivery', bot_id: lead.id, event: { id: 'question', type: 'message', author: user, space: room } });
    const dispatcher = new DeliveryDispatcher({
      platform: { canReadSpace: () => true, deliveries: { roomObservation: () => null },
        tasks: { rawForRoom: id => id === room.id ? [
          { id: 'abcd1234-first', status: 'active' }, { id: 'efab5678-second', status: 'waiting' },
        ] : [] } },
      jobs: { active: new Map(), starting: new Set() },
      controls: { register: (_, conv) => conv, conversationActive: () => true },
      ledger: { findCompletedRoomReply: () => null }, pulseGlance: () => null, fastRead: () => null,
    });
    const targets = [
      { to: 'main', action: 'interrupt' },
      { to: 'team_management', action: 'wake', matter_key: 'hire' },
      { to: 'team_management', action: 'hint', matter_key: 'assign' },
      { to: 'progress', action: 'hint', matter_key: 'abcd1234-first' },
      { to: 'progress', action: 'wake', matter_key: 'abcd1234' },
      { to: 'progress', action: 'wake', matter_key: 'efab5678' },
      { to: 'research', action: 'record' },
    ];
    const choice = decide(mainFirst ? targets : targets.toReversed());
    const [pending] = inbox.pending();
    const groups = new Map();
    dispatcher.classifyRoute(inbox, lead, { ...pending, fast_read_decision: choice.route, fast_read_track: choice.track,
      fast_read_targets: choice.targets, elevated_effort: choice.elevated_effort }, groups, new Map(), new Map());
    for (const group of groups.values()) dispatcher.assignGroup(inbox, lead, group);
    const rows = store.listRecords(R.run);
    const owners = rows.map(run => inbox.conversation(run.conversation_id));
    assert.deepEqual(owners.map(c => c.work_kind ? c.work_kind + '/' + c.matter_key : c.id).sort(),
      ['main', 'progress/abcd1234', 'progress/efab5678', 'team_management/default']);
    assert.equal(new Set(rows.flatMap(r => r.route_ids)).size, 4);
    for (const row of rows) {
      assert.equal(row.route_ids.length, 1);
      const route = store.getRecord(R.route, row.route_ids[0]);
      assert.equal(route.event_id, 'question');
      assert.equal(route.run_id, row.id);
    }
    const main = rows.find(r => r.conversation_id === 'main');
    assert.equal(main.elevated_deep, true);
    assert.equal(main.requested_effort, 'high');
  });
}

test('a specialist keeps a self-registered watch across a lead cleanup until it expires', t => {
  const { store } = memory(t);
  const scope = { roomId: room.id, botId: worker.id };
  const watch = { ...scope, watchKey: 'review', waitFor: 'draft', expiresCondition: new Date(Date.parse(at) + 1000).toISOString() };
  const first = registerMemberWatch(store, watch);
  const second = registerMemberWatch(store, { ...watch, waitFor: 'revised draft' });
  assert.equal(first.id, second.id);
  assert.equal(second.version, 2);
  registerMemberWatch(store, { ...scope, watchKey: 'handoff', waitFor: 'files', setBy: lead.id });
  registerMemberWatch(store, { ...watch, roomId: 'other', expiresCondition: '' });
  assert.equal(clearMemberWatch(store, { ...scope, actorId: lead.id }), 1);
  assert.deepEqual(listMemberWatches(store, scope), [second]);
  t.mock.timers.tick(1000);
  assert.deepEqual(listMemberWatches(store, scope), []);
  assert.equal(listMemberWatches(store, { roomId: 'other' }).length, 1);
  assert.equal(clearMemberWatch(store, { roomId: 'other', actorId: worker.id }), 1);
});

test('completing one goal clears only its temporary focus in the current room', t => {
  const { store, create, update } = taskFixture(t);
  const task = create();
  const focus = { roomId: room.id, botId: worker.id, matterKey: task.id, goal: 'check references' };
  setMemberTemporaryFocus(store, focus);
  setMemberTemporaryFocus(store, { ...focus, matterKey: 'keep' });
  setMemberTemporaryFocus(store, { ...focus, roomId: 'other' });
  assert.equal(listMemberTemporaryFocus(store, focus).length, 2);
  update({ task_id: task.id, status: 'completed' }, lead);
  assert.deepEqual(listMemberTemporaryFocus(store, focus).map(f => f.matter_key), ['keep']);
  assert.equal(listMemberTemporaryFocus(store, { roomId: 'other' })[0].matter_key, task.id);
});

function proposal(t, authorization_scope) {
  const base = memory(t);
  const cognition = new CognitionStore(base);
  const decision = cognition.recordProposalDecision({ room_id: room.id, goal_id: 'goal', proposed_by_bot_id: lead.id,
    proposed_turn_id: 'turn', ai_introduced_choice: 'Rebuild index', impact_scope: 'broad_engineering', authorization_scope });
  const check = (patch = {}) => cognition.checkExecutionProposalBoundary({
    actor: worker, roomId: room.id, goalId: 'goal', access: 'write', liveGoalRevision: 1, liveStopEpoch: 0, ...patch,
  });
  const feedback = patch => cognition.addDecisionFeedback(decision.id, { verdict: 'approve', room_id: room.id, ...patch });
  return { cognition, decision, check, feedback };
}

test('discussion keeps unverified user approval blocked while workspace writes emit soft notices', t => {
  const { cognition, check, feedback } = proposal(t, 'discuss_only');
  assert.equal(check({ access: 'read' }).allowed, true);
  const sampleCheck = check({ isSample: true });
  assert.equal(sampleCheck.allowed, true);
  assert.ok(sampleCheck.notices.some(n => n.code === 'authorization_discuss_only_notice'));
  assert.equal(check({ goalId: 'another' }).allowed, true);
  const writes = new ToolFileWrites({ cognitionStore: cognition,
    projects: { roomWorkspaces: () => ({ attachedWorkspaces: [{ id: 'code' }] }) },
    tasks: { rawForRoom: () => [{ id: 'goal', status: 'active' }] } });
  const save = id => writes.checkWorkspaceProposalBoundary({ space: { kind: 'workspace', id } },
    { actor: worker, conversation: { space: room } });
  assert.doesNotThrow(() => save('ws-room-r'));
  assert.doesNotThrow(() => save('code'));
  assert.throws(() => feedback({ source_kind: 'user_decision', actor_id: lead.id }), { code: 'unverified_user_decision' });
  assert.throws(() => feedback({ source_kind: 'user_decision', verified_user_message: { sender_id: 'user', room_id: 'other' } }),
    { code: 'unverified_user_decision' });
  feedback({ source_kind: 'user_decision', actor_kind: 'user', actor_id: user.id });
  assert.ok(check().notices.some(n => n.code === 'authorization_discuss_only_notice'));
  feedback({ source_kind: 'user_decision', actor_kind: 'user', actor_id: user.id, authorization_scope: 'full_execute' });
  assert.equal(check().notices, undefined);
});

test('a verified sample keeps partial authorization visible as a soft notice until expanded', t => {
  const { check, feedback } = proposal(t, 'partial_sample');
  assert.equal(check().allowed, true);
  assert.ok(check().notices.some(n => n.code === 'authorization_sample_only_notice'));
  assert.equal(check({ isSample: true }).allowed, true);
  const result = feedback({ source_kind: 'sample_evidence', verified_evidence_ref: { kind: 'session', id: 'sample' } });
  assert.equal(result.proposal_status, 'approved');
  assert.ok(check().notices.some(n => n.code === 'authorization_sample_only_notice'));
  assert.equal(check({ isSample: true }).allowed, true);
});

test('full execution keeps peer and user notices advisory while honoring stop epochs', t => {
  const { check, decision, cognition, feedback } = proposal(t, 'full_execute');
  const pending = check({ turnId: 'turn' });
  assert.equal(pending.allowed, true);
  assert.equal(pending.notices[0].code, 'proposal_review_pending_notice');
  assert.equal(pending.notices[0].same_turn, true);
  feedback({ actor_id: worker.id, turn_id: 'peer' });
  assert.equal(check().allowed, true);
  const objection = { bot_id: worker.id, impact: 'Missing migration' };
  assert.throws(() => cognition.addDecisionObjection(decision.id, { ...objection, room_id: 'other' }), { code: 'decision_forbidden' });
  cognition.addDecisionObjection(decision.id, { ...objection, room_id: room.id });
  const contested = check();
  assert.equal(contested.allowed, true);
  assert.equal(contested.notices[0].code, 'proposal_peer_objection_notice');
  assert.equal(contested.notices[0].objections[0].impact, objection.impact);
  feedback({ source_kind: 'user_decision', actor_kind: 'user', actor_id: user.id, verdict: 'object' });
  const userContested = check();
  assert.equal(userContested.allowed, true);
  assert.ok(userContested.notices.some(n => n.code === 'proposal_user_objection_notice'));
  assert.equal(check({ isInFlightSteer: true }).allowed, true);
  const staleGoal = check({ isInFlightSteer: true, expectedGoalRevision: 1, liveGoalRevision: 2 });
  assert.equal(staleGoal.allowed, true);
  assert.ok(staleGoal.notices.some(n => n.code === 'goal_revision_stale'));
  assert.equal(check({ access: 'read', stopEpoch: 0, liveStopEpoch: 1 }).code, 'stop_epoch_stale');
});
