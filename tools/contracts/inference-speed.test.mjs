import assert from 'node:assert/strict';
import test from 'node:test';
import { InferenceSpeedService, speedSettingId, speedSettingRecords } from '../../capabilities/platform/inference-speed.mjs';
import { memory, room } from './platform-fixture.mjs';

function fixture(t, scope = {}) {
  const { store, emit } = memory(t);
  const service = new InferenceSpeedService({ store, emit });
  service.resolveTankForTarget = () => null;
  const id = speedSettingId({ roomId: room.id, ...scope });
  store.save(speedSettingRecords, { id, room_id: room.id, revision: 2, speed: 'fast' });
  return { service, id, get: () => store.get(speedSettingRecords, id) };
}

test('Codex priority receipts preserve the raw default tier and ignore failures from older settings', t => {
  const { service, id, get } = fixture(t);
  const request = { roomId: room.id, settingId: id, settingsRevision: 2, requestedSpeed: 'fast',
    sentWireValue: 'priority', reportedWireValue: 'default', protocol: 'openai-codex-responses' };
  service.recordChatResult(request);
  const saved = get();
  const result = saved.last_result;
  assert.deepEqual([result.status, result.reported_speed, result.reported_wire_value, result.raw_reported_wire_value],
    ['matched', 'fast', 'priority', 'default']);
  service.recordChatResult({ ...request, settingsRevision: 1, httpStatus: 403, errorText: 'service_tier unsupported' });
  assert.deepEqual(get(), saved);
  service.recordChatResult({ ...request, protocol: 'openai-responses' });
  assert.equal(get().last_result.status, 'downgraded_standard');
});

test('task engine receipts inherit only compatible thread tiers and prefer an explicit turn result', t => {
  const { service, get } = fixture(t, { scopeKind: 'task_engine', taskId: 'task' });
  const request = { roomId: room.id, taskId: 'task', sentWireValue: 'priority', inheritedWireValue: 'fast' };
  service.recordEngineResult(request);
  assert.equal(get().last_result.status, 'matched');
  service.recordEngineResult({ ...request, inheritedWireValue: 'default' });
  assert.equal(get().last_result.status, 'unreported');
  service.recordEngineResult({ ...request, reportedWireValue: 'default' });
  assert.equal(get().last_result.status, 'downgraded_standard');
});
