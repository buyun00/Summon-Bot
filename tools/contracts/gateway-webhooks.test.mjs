import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';
import { WebhookManager, webhookRecords, webhookLogRecords, webhookDedupRecords } from '../../capabilities/platform/webhooks.mjs';
import { RecordStore } from '../../capabilities/shared/store.mjs';

const base = '/api/rooms/a%2Fb/webhooks';
const item = base + '/hook%252F1';
const ids = ['a/b', 'hook%2F1'];
const payload = { text: 'hello' };

// Exercise the same public entry before and after extraction. Only replace the manager.
for (const [method, path, body, operation, expected, query] of [
  ['GET', base, {}, 'listForRoom', ['a/b']],
  ['POST', base, { name: 'Build', enabled: false }, 'create', ['a/b', { name: 'Build', enabled: false }]],
  ['PATCH', item, { rotate: true, bot_id: null }, 'update', [...ids, { rotate: true, bot_id: null }]],
  ['DELETE', item, { extra: 1 }, 'remove', ids],
  ['POST', item + '/test', { payload, other: 1 }, 'test', [...ids, payload]],
  ['POST', item + '/test', { payload: false }, 'test', [...ids, false]],
  ['POST', item + '/test', {}, 'test', [...ids, undefined]],
  ['GET', item + '/logs', {}, 'listLogs', [...ids, { limit: 20 }]],
  ['GET', item + '/logs', {}, 'listLogs', [...ids, { limit: 3 }], 'limit=3&limit=5'],
  ['GET', item + '/logs', {}, 'listLogs', [...ids, { limit: 0 }], 'limit='],
  ['GET', item + '/logs', {}, 'listLogs', [...ids, { limit: NaN }], 'limit=invalid'],
]) {
  test([method, path, query || JSON.stringify(body)].join(' '), async t => {
    const result = operation === 'listForRoom' ? [{ id: 'one' }] : { ok: true };
    const invoke = t.mock.fn(() => result);
    const route = createApi({ platform: { webhooks: { [operation]: invoke } } });
    const input = Object.freeze({ ...body, clientId: 'request-1' });
    const response = await route(method, path, new URLSearchParams(query), input, 'request-1');
    assert.deepEqual(invoke.mock.calls.map(call => call.arguments), [expected]);
    if (operation === 'listForRoom') assert.deepEqual(response, { items: result });
    else assert.equal(response, result);
  });
}

test('invalid requests fail before any manager call', async t => {
  const create = t.mock.fn();
  const route = createApi({ platform: { webhooks: { create } } });
  const post = (path, id, header) => route('POST', path, new URLSearchParams(), { clientId: id }, header);
  await assert.rejects(post(base, 'one', 'two'), { code: 'client_id_conflict', status: 409 });
  for (const bad of ['', ' ', 'a\nb', 17, 'x'.repeat(161)]) {
    await assert.rejects(post(base, bad), { code: 'invalid_client_id', status: 400 });
  }
  await assert.rejects(post('/api/rooms/%/webhooks'), URIError);
  await assert.rejects(post(base + '/%/test'), URIError);
  assert.equal(create.mock.callCount(), 0);
});

test('manager errors reach the caller unchanged', async () => {
  const failure = Object.assign(new Error('Unavailable'), { status: 404, code: 'webhook_not_found' });
  const route = createApi({ platform: { webhooks: { remove: () => { throw failure; } } } });
  await assert.rejects(route('DELETE', item, new URLSearchParams(), {}), error => error === failure);
});

test('unmatched paths and verbs fall through without dispatching', async () => {
  const route = createApi({ platform: { webhooks: {} } });
  for (const [method, path] of [
    ['PATCH', base], ['DELETE', base], ['GET', item], ['POST', item], ['GET', item + '/test'],
    ['POST', item + '/logs'], ['PATCH', item + '/test'], ['DELETE', item + '/logs'],
    ['GET', base + '/'], ['GET', item + '/logs/extra'], ['GET', item + '/other'],
    ['GET', base + '-other'], ['POST', '/api/webhooks/one/ingest'],
  ]) assert.equal(await route(method, path, new URLSearchParams(), {}), undefined, method + ' ' + path);
});

test('internal sync and neighboring message receipts stay separate', async () => {
  const route = createApi({
    platform: { webhooks: { exportSyncList: () => ({ hooks: ['sync'] }) } },
    room: { receipt: (...args) => args },
  });
  const get = path => route('GET', path, new URLSearchParams('clientId=msg'), {});
  assert.deepEqual(await get('/api/internal/webhooks-sync'), { hooks: ['sync'] });
  assert.deepEqual(await get('/api/rooms/a%2Fb/messages/receipt'), ['a/b', 'msg', 'user']);
});

test('room isolation, disabled hook, notification deduplication and deletion use real records', async t => {
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  const send = t.mock.fn(() => ({ message: { id: 'm1' } }));
  const platform = { store, emit() {}, room: { send }, isSurfaceMuted: () => true };
  platform.webhooks = new WebhookManager(platform);
  const route = createApi({ platform });
  const request = (method, path, body = {}, query = '') => route(method, path, new URLSearchParams(query), body);
  for (const id of ['a/b', 'other']) store.save('rooms', { id, members: ['user'] });
  store.save(webhookRecords, { id: ids[1], room_id: ids[0], short_id: 'hook01', name: 'Build', mode: 'notify', enabled: false });
  const short = base + '/hook01';
  const notify = () => request('POST', short + '/test', { payload: { text: 'ready', idempotency_key: 'k1' } });
  await assert.rejects(request('POST', base, { name: 'Empty', mode: 'event' }), { code: 'no_target_bot', status: 400 });
  await assert.rejects(request('DELETE', '/api/rooms/other/webhooks/hook01'), { code: 'webhook_not_found', status: 404 });
  await assert.rejects(notify(), { code: 'webhook_disabled', status: 403 });
  assert.equal(send.mock.callCount(), 0);
  const logs = await request('GET', item + '/logs', {}, 'limit=1');
  assert.deepEqual(logs.items.map(x => [x.source, x.error_code]), [['test', 'webhook_disabled']]);
  const edit = await request('PATCH', item, { enabled: true, push_apns: false });
  assert.equal(edit.webhook.revision, 2);
  assert.equal((await notify()).deduplicated, false);
  assert.equal((await notify()).deduplicated, true);
  assert.equal(send.mock.callCount(), 1);
  const [roomId, message, author, options] = send.mock.calls[0].arguments;
  assert.deepEqual([roomId, message, author, options.webhookNotify], ['a/b', { text: 'ready' }, 'system', false]);
  assert.equal((await request('GET', base)).items[0].trigger_count, 1);
  assert.equal((await request('GET', short + '/logs', {}, 'limit=2')).items.length, 2);
  assert.equal(store.list(webhookDedupRecords).length, 1);
  assert.deepEqual(await request('DELETE', short), { id: ids[1], short_id: 'hook01', deleted: true });
  assert.deepEqual(await request('GET', base), { items: [] });
  assert.deepEqual(store.list(webhookLogRecords), []);
  assert.deepEqual(store.list(webhookDedupRecords), []);
});

test('an event test enqueues one private delivery and wakes the runtime once across a retry', async t => {
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  const enqueue = t.mock.fn(), wake = t.mock.fn(), send = t.mock.fn();
  const platform = { store, emit() {}, room: { send }, deliveries: { enqueue }, runtime: { wake } };
  platform.webhooks = new WebhookManager(platform);
  const route = createApi({ platform });
  store.save('rooms', { id: ids[0], members: ['user', 'lead'], lead_bot_id: 'lead' });
  store.save('platform-bots', { id: 'lead', enabled: true });
  store.save(webhookRecords, { id: ids[1], room_id: ids[0], short_id: 'hook01', name: 'Build', mode: 'event' });
  const payload = { build: 7, idempotency_key: 'build-7' };
  const post = () => route('POST', item + '/test', new URLSearchParams(), { payload });
  const first = await post(), retry = await post();
  assert.equal(first.deduplicated, false);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.event_id, first.event_id);
  const [event] = store.list('platform-events');
  assert.equal(event.id, first.event_id);
  assert.equal(event.source, 'test');
  assert.deepEqual(event.payload, payload);
  assert.equal(enqueue.mock.callCount(), 1);
  assert.deepEqual(enqueue.mock.calls[0].arguments.slice(0, 2), ['lead', event]);
  assert.equal(wake.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 0);
});
