import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomDreamer } from '../../bot/src/runtime/room-dreamer.mjs';
import { ReflectionRuntime } from '../../bot/src/runtime/reflection-runtime.mjs';
import { FastReadRuntime } from '../../bot/src/runtime/fast-read.mjs';
import { PulseGlanceRuntime } from '../../bot/src/runtime/pulse-glance.mjs';
import { runtimeFactSignature } from '../../bot/src/context/prompt-context.mjs';
import { splitOversizedCompressionRecord } from '../../bot/src/context/room-history.mjs';
import { ModelProvider } from '../../bot/src/agent/provider.mjs';
import { resolveSemanticThinkingLevel } from '../../bot/src/agent/connections.mjs';

test('dream writes retry only unaffected topics and use the new revision', () => {
  const dream = new RoomDreamer({ platform: {} });
  const snapshot = { mtime_ms: 4, entries: [{ topic: 'old', section: 's', text: 'a' }] };
  const fresh = { mtime_ms: 9, entries: [{ topic: 'old', section: 's', text: 'b' }] };
  const ops = [{ topic: 'old' }, { topic: 'new' }];
  const calls = [];
  const result = dream.applySlottedOpsWithMergeRetry(() => fresh, (batch, opts) => {
    calls.push([batch, opts]);
    return { conflict: calls.length === 1 };
  }, ops, snapshot);
  assert.deepEqual(calls, [[ops, { expectedMtimeMs: 4, strict: false }], [[ops[1]], { expectedMtimeMs: 9, strict: false }]]);
  assert.equal(result.conflict, false);
  assert.deepEqual(dream.applySlottedOpsWithMergeRetry(() => fresh, () => ({ conflict: true }), [ops[0]], snapshot),
    { skipped: true, conflict: true });
});

test('reflection stores a single silent decision in one transaction and propagates storage errors', () => {
  const log = [];
  const platform = {
    store: { get: () => null, transaction(fn) { log.push('start'); fn(); log.push('commit'); } },
    cognitionStore: { recordDecision(d) { log.push(d.chosen_option); return d; } },
  };
  const runtime = new ReflectionRuntime({ platform });
  const input = { parsed: {}, roomId: 'r', nowMs: 10, targetKind: 'open_question', targetId: 'q', totalTokens: 12 };
  const result = runtime._persistDecisionAndActions(input);
  assert.deepEqual(log, ['start', 'silent', 'commit']);
  assert.deepEqual(result.createdActionIds, []);
  assert.equal(result.decisionRec.question_id, 'q');
  assert.equal(result.decisionRec.actual_cost.measured_tokens, 12);
  platform.cognitionStore.recordDecision = () => { throw Error('storage failure'); };
  assert.throws(() => runtime._persistDecisionAndActions(input), /storage failure/);
  assert.equal(log.at(-1), 'start');
});

test('fast read rechecks access before discarding a batch and skips cancelled work', async () => {
  const events = [];
  const platform = { getBot: () => ({ enabled: true }), canReadSpace: () => { events.push('check'); return false; } };
  const reader = new FastReadRuntime({ platform, checkInstallation() {}, discard: (_, batch, why) => events.push([batch, why]) });
  const batch = [{ event_id: 'message' }];
  const controller = new AbortController();
  await reader.runBatch({}, { id: 'b' }, 'r', batch, controller);
  controller.abort();
  await reader.runBatch({}, { id: 'b' }, 'r', batch, controller);
  assert.deepEqual(events, ['check', 'check', [batch, 'access_revoked']]);
});

test('glance cancels a stale mandate before processing once, without entering the model', async () => {
  const log = [];
  const platform = {
    field: { getTension: () => ({ status: 'active' }) },
    cognitionStore: {
      getFollowUpAction: id => ({ id, status: 'pending' }),
      getMandate: () => ({ status: 'active', version: 4 }),
      updateFollowUpAction: (id, patch) => log.push([id, patch.status]),
    },
  };
  const glance = new PulseGlanceRuntime({ platform, consumeDeliveries: (_, ids) => log.push(ids) });
  const route = { id: 'r', event_id: 'e', state: 'pending', event: {
    tension_id: 't', trigger_type: 'handoff_main', mandate_id: 'm', mandate_version: 3, action_id: 'action',
  } };
  const inbox = { store: { getRecord: () => route, putRecord: (_, data) => log.push([data.state, data.pulse_glance_decision]) } };
  await glance.runGlance(inbox, {}, route, new AbortController());
  assert.deepEqual(log, [['action', 'cancelled'], ['processed', 'sleep'], ['e']]);
});

test('room signatures ignore completed exec sessions and retain task gate changes', () => {
  const task = { id: 't', gate: { locked: true } };
  const key = () => runtimeFactSignature(JSON.stringify({ type: 'room_tasks', room: { id: 'r' }, tasks: [task] }));
  const initial = key();
  assert.equal(initial.group, 'room_tasks:r');
  task.sessions = [{ engine: 'exec', id: 'x', status: 'completed' }];
  assert.deepEqual(key(), initial);
  task.gate.locked = false;
  assert.notEqual(key().key, initial.key);
});

test('oversized compression preserves Unicode, part order, count and message identity', () => {
  const body = 'sample文字🙂'.repeat(600);
  const parts = splitOversizedCompressionRecord({ id: 'm', text: body }, 256);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p, index) => p.id === 'm' && p.part === index + 1 && p.total_parts === parts.length));
  assert.equal(parts.map(p => p.text_part).join(''), body);
});

test('provider stream emits exactly one terminal error and releases controller on lookup failure', async () => {
  const provider = new ModelProvider({});
  Object.defineProperty(provider.config, 'connectionStore', { get() { throw Error('no catalog'); } });
  const stream = provider.stream({ provider: 'p', id: 'm' }, {});
  const result = await stream.result();
  assert.equal(result.stopReason, 'error');
  assert.match(result.errorMessage, /no catalog/);
  assert.equal(provider.controllers.size, 0);
});

test('semantic thinking level uses enabled levels only', () => {
  assert.equal(resolveSemanticThinkingLevel(['low', 'high'], 'balanced'), 'high');
});

test('reflection keeps private evidence in its room and preserves concurrent signals when advancing a question', () => {
  const events = [];
  const platform = {
    store: {
      transaction(fn) { events.push('start'); fn(); events.push('commit'); },
      get(table, id) {
        if (table === 'rooms' && id === 'private') return { id: 'private', mode: 'direct' };
        if (table === 'messages' && id === 'm') return { roomId: 'private' };
        if (table === 'open-questions') return { id, evidence_version: 4, pending_reactivation_signals: ['new'] };
      },
      save(_, record) { events.push(record.action_ids); },
    },
    cognitionStore: {
      recordDecision(d) { events.push('decision'); return d; },
      upsertFollowUpAction(action) { events.push([action.room_id, action.action_kind]); return { id: 'a' }; },
      upsertOpenQuestion(q) { events.push([q.status, q.pending_reactivation_signals, q.evidence_version_processed]); },
    },
  };
  const reflection = new ReflectionRuntime({ platform });
  const parsed = {
    evidence_refs: [{ source_id: 'm' }],
    chosen_actions: [
      { kind: 'handoff_main', target_room_id: 'public' },
      { kind: 'investigate', target_room_id: 'private' },
      { kind: 'resolve' },
    ],
  };
  reflection._persistDecisionAndActions({
    parsed, roomId: 'private', nowMs: 10, targetKind: 'open_question', targetId: 'q', evidenceVersion: 3,
  });
  assert.deepEqual(events, ['start', 'decision', ['private', 'investigate'], ['a'], ['open', ['new'], 3], 'commit']);
});

test('all three dream modes defer missing models without holding the room lock', async () => {
  const deferred = [];
  const dream = new RoomDreamer({ platform: { field: { updateCheckState(id) { deferred.push(id); } } } });
  for (const mode of ['digest', 'consolidate', 'promote']) {
    const tension = { id: mode, room_id: 'r', meta: { dream_mode: mode } };
    assert.equal(dream.dispatchTension(tension), true);
    assert.equal(dream.dispatchTension(tension), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(dream.activeList(), []);
  }
  assert.deepEqual(deferred, ['digest', 'consolidate', 'promote']);
});
