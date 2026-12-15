import assert from 'node:assert/strict';
import test from 'node:test';
import { AttentionField, tensionRecords } from '../../capabilities/platform/attention-field.mjs';
import { manageField } from '../../capabilities/platform/field-actions.mjs';
import { at, lead, memory, user, worker } from './platform-fixture.mjs';

const prior = '2026-01-01T00:00:00.000Z';

function fixture(t, patch = {}) {
  const base = memory(t);
  const field = new AttentionField({ ...base, dataRoot: '.' });
  const platform = { field, nerves: { triggerFieldActivate: base.record('activate') } };
  const initial = base.store.save(tensionRecords, {
    id: 'test-tension', status: 'active', visibility: 'shared_signal', revision: 3,
    delivery_owner: lead.id, last_progress_at: prior, contributions: [], ...patch,
  });
  const read = () => field.getTension(initial.id);
  const step = (options = {}, actor = worker) => manageField(platform,
    { id: initial.id, action: 'claim_step', step_key: '  review  ', ...options }, { actor });
  return { ...base, initial, read, step };
}

test('claim persists the sub-step and leaves delivery ownership and real progress unchanged', t => {
  const { step, events, read } = fixture(t);
  const claimed = step({ revision: 3 });
  assert.equal(claimed.revision, 4);
  assert.equal(claimed.updated_at, at);
  assert.equal(claimed.last_progress_at, prior);
  assert.equal(claimed.delivery_owner, lead.id);
  assert.equal(claimed.status, 'active');
  assert.deepEqual(read().contributions, [{
    step_key: 'review', owner_bot_id: worker.id, status: 'claimed',
    artifact_refs: [], summary: '', updated_at: at,
  }]);
  assert.deepEqual(events, [['field', { action: 'claim_step', id: claimed.id, step_key: 'review' }]]);
});

test('reclaiming retains the same step and its previous summary and artifacts', t => {
  const artifact = { kind: 'file', id: 'f' };
  const { step, read } = fixture(t, { contributions: [
    { step_key: 'review', status: 'released', summary: 'existing', artifact_refs: [artifact] },
  ] });
  step();
  step({ revision: 4 });
  assert.deepEqual(read().contributions, [{
    step_key: 'review', owner_bot_id: worker.id, status: 'claimed',
    summary: 'existing', artifact_refs: [artifact], updated_at: at,
  }]);
  assert.equal(read().last_progress_at, prior);
});

test('wrong actor, stale revision and competing claim leave records and events intact', t => {
  const { step, read, initial, events } = fixture(t, { contributions: [
    { step_key: 'review', owner_bot_id: lead.id, status: 'claimed' },
  ] });
  assert.throws(() => step({}, user), { code: 'claim_forbidden' });
  assert.throws(() => step({ revision: 2 }), { code: 'revision_conflict' });
  assert.throws(() => step(), { code: 'step_already_claimed' });
  assert.deepEqual(read(), initial);
  assert.deepEqual(events, []);
});

test('release keeps the old progress clock, completion advances it and notifies the delivery owner', t => {
  const { step, read, topics } = fixture(t);
  step({ action: 'contribute_step', step_status: 'released' });
  assert.equal(read().last_progress_at, prior);
  step({ action: 'contribute_step', step_status: 'done', summary: 'checked' });
  assert.equal(read().last_progress_at, at);
  assert.deepEqual(topics(), ['field', 'field', 'activate']);
});
