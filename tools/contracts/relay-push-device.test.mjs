import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RelayStore } from '../../relay/src/store.mjs';

function storeWithTwoUsers() {
  const store = new RelayStore(join(mkdtempSync(join(tmpdir(), 'summon-relay-')), 'relay.sqlite'));
  const insert = store.db.prepare(
    'INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)');
  insert.run('user-a', 'a', 'A', 'x', 'user', '2027-01-01T00:00:00.000Z');
  insert.run('user-b', 'b', 'B', 'x', 'user', '2027-01-01T00:00:00.000Z');
  return store;
}

test('removing another user push device keeps their device and queued notifications', () => {
  const store = storeWithTwoUsers();
  try {
    store.registerPushDevice('user-b', {
      deviceId: 'device-b', token: 'ab'.repeat(32), bundleId: 'org.lin0.summon', environment: 'production',
    });
    store.enqueuePush({
      userId: 'user-b', nodeId: 'node-1', nodeName: 'PC', roomId: 'room-1',
      messageId: 'msg-1', preview: 'hello', notificationId: 'note-1',
    });
    assert.equal(store.listDuePushJobs(Date.now() + 1000).length, 1);

    store.removePushDevice('device-b', 'user-a');
    assert.ok(store.getPushDevice('device-b'), 'device of user-b stays');
    assert.equal(store.listDuePushJobs(Date.now() + 1000).length, 1, 'queued job of user-b stays');

    store.removePushDevice('device-b', 'user-b');
    assert.equal(store.getPushDevice('device-b'), null, 'owner removal drops the device');
    assert.equal(store.listDuePushJobs(Date.now() + 1000).length, 0, 'owner removal drops the queue');
  } finally {
    store.close();
  }
});
