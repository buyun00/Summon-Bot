import assert from 'node:assert/strict';
import test from 'node:test';
import { find, read } from '../../capabilities/platform/resource-queries.mjs';
import { fixture, lead } from './task-fixture.mjs';
import { memory, user, worker } from './platform-fixture.mjs';

test('capability matches preserve ranking, evidence, eligibility and presentation', async () => {
  const platform = {
    dataRoot: import.meta.dirname,
    engines: { list: () => [{ id: 'zeta', name: 'Build', available: true }] },
    capabilityProfile: {
      read: () => ({ discovered_tools: [{ id: 'zeta', name: 'Source' }] }),
      knownHostTools: () => ({ zeta: 'tool', unset: 'missing zeta' }),
    },
    capabilities: { list: ({ includeBody }) => [
      { id: 'skill', name: 'Build', _body: includeBody ? 'use zeta here' : '' },
      { id: 'hidden', name: 'zeta', enabled: false },
    ] },
  };
  const result = await find(platform, { kind: 'capability', query: 'zeta' }, { actor: user });
  assert.deepEqual(result.items.map(item => item.id), ['engine:zeta', 'cli:zeta', 'discovered:zeta', 'skill', 'cli:unset']);
  assert.equal(result.items[3].evidence, 'use zeta here');
  assert.equal(result.items[4].status, 'missing');
  assert.equal(result.total, 5);
  assert.ok(result.items.every(item => !('_score' in item)));
  const empty = await find(platform, { kind: 'capability', query: 'nosuchmarker' }, { actor: user });
  assert.equal(empty.total, 0);
  assert.ok(empty.hint);
});

test('wait pagination walks past invisible rows and rejects revoked cursors', async t => {
  const platform = memory(t);
  for (let i = 0; i < 110; i++) {
    platform.store.save('platform-waits', {
      id: 'w' + i, call_id: 'c' + i, bot_id: i >= 89 ? worker.id : 'other', session_id: 's', status: 'pending',
    });
  }
  const context = { actor: worker, session: { id: 's' } };
  const first = await find(platform, { kind: 'wait' }, context);
  assert.equal(first.items.length, 20);
  assert.deepEqual([first.items[0].id, first.next_cursor], ['w89', 'w108']);
  const next = await find(platform, { kind: 'wait', cursor: first.next_cursor }, context);
  assert.deepEqual(next.items.map(item => item.id), ['w109']);
  assert.equal(next.next_cursor, null);
  await assert.rejects(find(platform, { kind: 'wait', cursor: first.next_cursor },
    { actor: worker, session: { id: 'other' } }), { code: 'cursor_expired' });
});

test('event search merges visible room messages with permitted records before projecting', async t => {
  const { store } = memory(t);
  store.save('platform-events', { id: 'e', content: 'needle', type: 'notice', createdAt: '2026-01-01' });
  store.save('platform-events', { id: 'hidden', content: 'needle', time: '2026-01-03' });
  const platform = {
    store, actorLabel: () => 'Agent',
    visibility: { canReadEvent: event => event.id !== 'hidden' },
    room: {
      readableRooms: () => [{ id: 'r', name: 'Room' }],
      messages: () => [{ id: 'm', sequence: 2, content: 'Needle', createdAt: '2026-01-02' }],
    },
  };
  const { items } = await find(platform, { kind: 'event', query: 'NEEDLE' }, { actor: user });
  assert.deepEqual(items.map(item => [item.id, item.sender, item.text]), [['#2', 'Agent', 'Needle'], ['e', undefined, 'needle']]);
});

test('scope checks precede lookup, skill paths retain the explicit capability fallback', async () => {
  const platform = {
    visibility: { canReadReference: () => false }, dataRoot: import.meta.dirname,
    capabilities: { readFile: (id, path) => ({ id, path }) },
  };
  const context = { actor: worker };
  await assert.rejects(find(platform, { kind: 'file', scope: { kind: 'room', id: 'x' } }, context), { code: 'scope_unavailable' });
  await assert.rejects(read(platform, { ref: { kind: 'file', id: 'x' } }, context), { code: 'object_not_found' });
  assert.deepEqual(await read(platform, { ref: { kind: 'file', id: 'skills/demo/SKILL.md' } }, context),
    { ref: { kind: 'capability', id: 'demo' }, id: 'demo', path: 'SKILL.md' });
});

test('completed task needs feedback to reopen in place, and current objections block a bot completion', t => {
  const { platform, store, update, tasks, log } = fixture(t);
  store.save('room-tasks', {
    id: 'task-01', title: 'Reopen', room_id: 'r', status: 'completed', revision: 5, goal_revision: 1,
    steps: [{ id: 'phase', title: 'First', owner: lead.id, status: 'in_progress' }],
    panel_hidden_at: '2026-01-03T12:00:00.000Z',
  });
  assert.throws(() => update({ task_id: 'task-01', live_summary: 'ping' }), { code: 'task_already_completed' });
  const reopened = update({ task_id: 'task-01', reopen_reason: 'revise' });
  assert.deepEqual([reopened.id, reopened.revision, reopened.goal_revision, reopened.steps[0].id], ['task-01', 6, 2, 'phase']);
  platform.cognitionStore.listDecisions = () => [
    { id: 'conflict', decision_type: 'proposal', stop_epoch: 4, proposal_status: 'contested' },
  ];
  platform.deliveries.roomStopEpoch = () => 4;
  log.length = 0;
  assert.throws(() => update({ task_id: reopened.id, status: 'completed' }, lead), { code: 'proposal_contested' });
  assert.equal(tasks.get(reopened.id).revision, 6);
  assert.deepEqual(log, []);
  platform.deliveries.roomStopEpoch = () => 5;
  update({ task_id: reopened.id, status: 'completed' }, lead);
});
