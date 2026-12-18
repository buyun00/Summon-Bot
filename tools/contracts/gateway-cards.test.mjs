import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';
import { summonHubRoomId } from '../../capabilities/bot-management/roles.mjs';

const path = '/api/messages/m%2F1/card-action';
const actor = { kind: 'user', id: 'user' };
const now = '2026-01-01T00:00:00.000Z';
const mandateCard = { kind: 'mandate', mandate_id: 'permit', mandate_version: 4 };

function fixture(t, card, { rejectAction = false, hub = { lead_bot_id: 'lead' } } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const calls = [];
  const log = (name, result) => (...args) => {
    calls.push([name, ...args]);
    if (rejectAction) throw new Error('rejected');
    return result;
  };
  const room = {
    getMessage: id => ({ id, card, content: 'fallback' }),
    updateMessageCard: (id, patch) => { calls.push(['update', id, patch]); return { id, card: patch }; },
    ensureSummonHubRoom: log('ensureRoom', {}),
  };
  const platform = {
    cognitionStore: { markResultConfirmed: log('mark'), confirmMandate: log('confirm', { version: 5 }) },
    attentionScheduler: { revokeMandateAndStopExperiments: log('stop', { mandate: { version: 6 }, stopped: 2 }) },
    store: { get: log('store', hub) },
    manager: { ensureSummonLead: log('ensureLead', { id: 'lead' }) },
    executeTool: log('tool', { result: { id: 'wake' }, call_id: 'tool-1' }),
    addSurfacePreference: log('pref', { items: ['saved'] }),
  };
  const route = createApi({ platform, room, emit: log('emit') });
  const post = (action, args = {}) => route('POST', path, new URLSearchParams(), { action, ...args }, 'req-1');
  return { calls, post };
}

for (const revision of [undefined, 2]) {
  test('ack writes the card before confirming result revision ' + (revision ?? 1), async t => {
    const { calls, post } = fixture(t, { delivery_meta: { result_id: 'result', result_revision: revision } });
    const patch = { status: 'acked', status_label: '知道了', acted_at: now };
    assert.deepEqual(await post(' ACK '), { ok: true, message: { id: 'm/1', card: patch } });
    assert.deepEqual(calls, [['update', 'm/1', patch], ['mark', { user_id: 'user', result_id: 'result', result_revision: revision ?? 1 }]]);
  });
}

for (const version of [undefined, 0]) {
  test('mandate confirmation chooses version ' + (version ?? 4) + ' and persists the new version', async t => {
    const { calls, post } = fixture(t, mandateCard);
    const result = await post('confirm_mandate', { version });
    assert.deepEqual(calls, [
      ['confirm', 'permit', { version: version ?? 4, actor, source_message_id: 'm/1' }],
      ['update', 'm/1', { status: 'confirmed', status_label: '已授权生效', mandate_version: 5, acted_at: now }],
    ]);
    assert.deepEqual(result.mandate, { version: 5 });
  });
}

for (const [action, status, label] of [['pause_mandate', 'paused', '已暂停'], ['revoke_mandate', 'revoked', '已撤销']]) {
  test(action + ' stops experiments before updating the card', async t => {
    const { calls, post } = fixture(t, mandateCard);
    const result = await post(action);
    assert.deepEqual(calls, [
      ['stop', 'permit', { actor, reason: status + '_from_card', pauseOnly: status === 'paused' }],
      ['update', 'm/1', { status, status_label: label, mandate_version: 6, acted_at: now }],
    ]);
    assert.equal(result.stopped, 2);
  });
}

test('failed revocation leaves the card untouched', async t => {
  const { post, calls } = fixture(t, mandateCard, { rejectAction: true });
  await assert.rejects(post('revoke_mandate'), /rejected/);
  assert.deepEqual(calls.map(([op]) => op), ['stop']);
});

test('a plain acknowledgement does not confirm a result or affect another card', async t => {
  const { post, calls } = fixture(t, {});
  await post('ack');
  assert.deepEqual(calls, [['update', 'm/1', { status: 'acked', status_label: '知道了', acted_at: now }]]);
});

for (const [minutes, expected] of [[0, 60], [-3, 5], ['90', 90], [2000, 1440]]) {
  test('snoozing ' + minutes + ' schedules ' + expected + ' minutes in the hub before updating', async t => {
    const { post, calls } = fixture(t, minutes ? { summary: '  ping ' } : {}, minutes ? {} : { hub: null });
    const result = await post('snooze_reminder', { minutes });
    assert.deepEqual(calls[0], ['store', 'rooms', summonHubRoomId]);
    if (!minutes) assert.deepEqual(calls.slice(1, 3), [['ensureRoom'], ['ensureLead']]);
    assert.deepEqual(calls.at(-2), ['tool', 'set_wakeup', {
      subscription: 'new', bot: { kind: 'bot', id: 'lead' },
      event_or_time: { kind: 'time', at: new Date(Date.parse(now) + expected * 60000).toISOString(),
        scope: { kind: 'room', id: summonHubRoomId }, note: minutes ? '顺延提醒：ping' : '顺延提醒：fallback' },
    }, { actor, clientId: 'req-1' }]);
    const status_label = expected === 60 ? '已顺延 1 小时' : '已顺延 ' + expected + ' 分钟';
    assert.deepEqual(calls.at(-1), ['update', 'm/1', { status: 'snoozed', status_label, acted_at: now }]);
    assert.deepEqual(result.wakeup, { id: 'wake', call_id: 'tool-1' });
  });
}

for (const rule of ['', '  ' + 'a'.repeat(165)]) {
  test('surface preference uses ' + (rule ? 'trimmed custom text' : 'the source room'), async t => {
    const { post, calls } = fixture(t, { source_room_name: 'desk', title: 'title',
      source_room_id: 'room-1', source_key: 'bot:desk' });
    const expected = rule ? 'a'.repeat(165) : '尽量减少「desk」常规动态上浮到 Summon 主群，仅保留真正需要处理或异常告警的消息';
    const result = await post('less_like_this', { rule });
    assert.equal(result.rule, expected);
    assert.deepEqual(result.preferences, ['saved']);
    const [method, savedRule, { labels, ...scope }] = calls.shift();
    assert.deepEqual([method, savedRule], ['pref', expected]);
    assert.deepEqual(new Set(labels), new Set(['desk', 'title']));
    assert.deepEqual(scope, { sourceRoomId: 'room-1', sourceKey: 'bot:desk', allowUrgent: true });
    assert.deepEqual(calls, [['update', 'm/1',
      { status: 'dismissed', status_label: '已记住少推这类', acted_at: now }], ['emit', 'host_profile']]);
  });
}

test('cards without an idea only update the message', async t => {
  const { post, calls } = fixture(t, {});
  for (const [action, status, status_label] of [
    ['adopt', 'adopted', '已采纳'], ['snoozed', 'snoozed', '已延后 24 小时'], ['dismissed', 'dismissed', '已忽略'],
  ]) {
    await post(action);
    assert.deepEqual(calls.splice(0), [['update', 'm/1', { status, status_label, acted_at: now }]]);
  }
});

for (const [card, code, status] of [[null, 'card_not_found', 404], [{}, 'invalid_card_action', 400]]) {
  test(code + ' does not write anything', async t => {
    const { post, calls } = fixture(t, card);
    await assert.rejects(post('confirm_mandate'), { code, status });
    assert.deepEqual(calls, []);
  });
}

test('idea and card actions accept only POST with one path segment', async () => {
  const route = createApi({ platform: {} });
  for (const url of [path, '/api/field/ideas/i/action']) {
    assert.equal(await route('GET', url, new URLSearchParams(), {}), undefined);
    assert.equal(await route('POST', url + '/more', new URLSearchParams(), {}), undefined);
  }
});
