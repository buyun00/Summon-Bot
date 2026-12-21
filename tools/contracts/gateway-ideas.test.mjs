import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../capabilities/gateway/api.mjs';
import { botMaintenanceRoomId, summonHubRoomId } from '../../capabilities/bot-management/roles.mjs';

const ideaPath = '/api/field/ideas/i%2F1/action';
const cardPath = '/api/messages/m%2F1/card-action';
const origin = { id: 'work', name: 'Work', members: ['b1'] };
const hub = { id: summonHubRoomId, name: 'Hub' };
const maintenance = { id: botMaintenanceRoomId, name: 'Maintenance' };
const idea = {
  id: 'i/1', room_id: origin.id, title: 'Daily', summary: 'summary', suggested_action: 'action',
  source_bot_id: 'b1', decision_id: 'd1', status: 'open',
};

function fixture({ current = idea, rooms = [hub, origin], sent = { message: { id: 's1' } }, fail, decisions = [] } = {}) {
  const calls = [];
  const platform = {
    field: {
      getIdea: id => { calls.push(['get', id]); return current; },
      actOnIdea(id, action, options) {
        calls.push(['act', id, action, options]);
        return { ...current, status: action };
      },
    },
    syncIdeaCard: item => calls.push(['sync', item]),
    async executeTool(...args) {
      calls.push(['tool', ...args]);
      if (fail === 'send') throw new Error('send failed');
      return { result: sent, call_id: 'call-1' };
    },
    cognitionStore: {
      listDecisions: opts => { calls.push(['list', opts]); return decisions; },
      recordDecisionOutcome: (...args) => calls.push(['outcome', ...args]),
      recordDecisionBehavioralFact(...args) {
        calls.push(['fact', ...args]);
        if (fail === 'record') throw new Error('record failed');
      },
    },
  };
  const room = {
    rooms: id => { calls.push(['rooms', id]); return rooms; },
    getMessage: id => {
      calls.push(['message', id]);
      return { id, card: { idea_id: idea.id }, updated: calls.some(([op]) => op === 'act') };
    },
  };
  const route = createApi({ platform, room });
  const post = (action, extra = {}, path = ideaPath) =>
    route('POST', path, new URLSearchParams(), { action, clientId: 'r1', ...extra });
  return { calls, post };
}

test('adoption sends once, then saves the idea and links the adoption fact to the sent message', async () => {
  const { post, calls } = fixture();
  const result = await post(' Adopted ');
  assert.deepEqual(result, { ...idea, status: 'adopt', dispatched_room_id: 'work', dispatched_room_name: 'Work' });
  assert.deepEqual(calls, [
    ['get', 'i/1'], ['rooms', 'user'],
    ['tool', 'send', {
      to: { kind: 'room', id: 'work' }, text: '采纳后台建议「Daily」：action', mentions: [{ kind: 'bot', id: 'b1' }],
    }, { actor: { kind: 'user', id: 'user' }, clientId: 'r1' }],
    ['act', 'i/1', 'adopt', { dispatchedRoomId: 'work', dispatchedMessageId: 's1' }],
    ['fact', 'd1', {
      event_type: 'user_adopted_idea', idea_id: 'i/1', source_kind: 'user_message', source_id: 's1',
      summary: '用户采纳了建议「Daily」（仅记录方向采纳事实，实际效果待后续独立证据核验）',
    }],
  ]);
});

for (const [target, choices] of [
  [hub, [{ ...origin, archived_at: 'yesterday' }, maintenance, hub]],
  [maintenance, [{ id: 'fallback' }, maintenance, { ...hub, archived_at: 'yesterday' }]],
  [{ id: 'fallback' }, [{ id: 'fallback' }]],
]) {
  test('adoption fallback selects ' + target.id + ' and omits non-member mentions', async () => {
    const { post, calls } = fixture({ rooms: choices, current: { ...idea, suggested_action: '' }, sent: { id: 'short' } });
    const result = await post('adopt');
    assert.deepEqual(calls[2][2], { to: { kind: 'room', id: target.id }, text: '采纳后台建议「Daily」：summary' });
    assert.equal(result.dispatched_room_name, target.name || null);
    assert.equal(calls[3][3].dispatchedMessageId, 'short');
  });
}

test('already adopted synchronizes the card without dispatch or a second fact', async () => {
  const current = { ...idea, status: 'adopted' };
  const { post, calls } = fixture({ current });
  assert.deepEqual(await post('adopt'), { ...current, kind: 'idea', dispatched_room_id: null, already_adopted: true });
  assert.deepEqual(calls, [['get', 'i/1'], ['sync', current]]);
});

for (const [input, expected, operations] of [
  [{ current: null }, { status: 404, code: 'idea_not_found' }, ['get']],
  [{ rooms: [] }, { status: 409, code: 'room_unavailable' }, ['get', 'rooms']],
  [{ fail: 'send' }, { message: 'send failed' }, ['get', 'rooms', 'tool']],
]) {
  test('failed adoption stops at ' + operations.at(-1), async () => {
    const { post, calls } = fixture(input);
    await assert.rejects(post('adopt'), expected);
    assert.deepEqual(calls.map(([op]) => op), operations);
  });
}

test('dispatch=false records a user action, ignoring a failed feedback write', async () => {
  const { post, calls } = fixture({ fail: 'record' });
  const result = await post('adopt', { dispatch: false });
  assert.deepEqual(calls.map(([op]) => op), ['get', 'act', 'fact']);
  assert.equal(result.dispatched_room_id, null);
  assert.equal(calls.at(-1)[2].source_kind, 'user_action');
  assert.equal(calls.at(-1)[2].source_id, 'idea_adopt:i/1');
});

for (const [action, eventType, sourceId] of [
  ['snooze', 'user_snoozed_idea', 'idea_snooze:i/1'],
  ['dismiss', 'user_dismissed_idea', 'idea_dismiss:i/1'],
  [' Dismissed ', 'user_dismissed_idea', 'idea_dismiss:i/1'],
]) {
  test('feedback for ' + action + ' records only a behavioral fact on the matching decision', async () => {
    const current = { ...idea, decision_id: null, tension_id: 't1' };
    const decisions = [{ id: 'unrelated', tension_id: 't2', prediction: {} }, { id: 'empty', tension_id: 't1' },
      { id: 'correct', tension_id: 't1', prediction: {} }];
    const { post, calls } = fixture({ current, decisions });
    const result = await post(action, { snooze_hours: 3 });
    assert.equal(result.dispatched_room_id, null);
    assert.deepEqual(calls[0], ['act', 'i/1', action, { snoozeHours: 3, reason: null }]);
    assert.deepEqual(calls[1], ['list', { room_id: 'work', limit: 40 }]);
    assert.deepEqual(calls.map(([op]) => op), ['act', 'list', 'fact']);
    const [, id, feedback] = calls[2];
    assert.deepEqual([id, feedback.event_type, feedback.idea_id, feedback.source_kind, feedback.source_id],
      ['correct', eventType, 'i/1', 'user_action', sourceId]);
    assert.equal(Object.hasOwn(feedback, 'verdict'), false);
  });
}

test('idea card reads the updated message after applying the normalized action', async () => {
  const { post, calls } = fixture();
  const result = await post(' Snoozed ', { snooze_hours: 2 }, cardPath);
  assert.deepEqual(calls, [['message', 'm/1'], ['act', 'i/1', 'snoozed', { snoozeHours: 2, reason: null }], ['message', 'm/1']]);
  assert.deepEqual(result, { ok: true, message: { id: 'm/1', card: { idea_id: 'i/1' }, updated: true },
    idea: { ...idea, status: 'snoozed', dispatched_room_id: null, dispatched_room_name: null }, dispatched_room_id: null });
});

test('adoption from a card returns its target even without a matching decision', async () => {
  const { post, calls } = fixture({ current: { ...idea, decision_id: null } });
  const result = await post('adopt', {}, cardPath);
  assert.equal(result.dispatched_room_id, 'work');
  assert.deepEqual(calls.map(([op]) => op), ['message', 'get', 'rooms', 'tool', 'act', 'message']);
});

test('an unscoped idea without a prediction dispatches without inventing a message ID or feedback', async () => {
  const current = { ...idea, decision_id: null, tension_id: 'unmatched', room_id: null, source_bot_id: null };
  const { post, calls } = fixture({ current, sent: {} });
  const result = await post('adopt');
  assert.equal(result.dispatched_room_id, hub.id);
  assert.deepEqual(calls.slice(3), [
    ['act', 'i/1', 'adopt', { dispatchedRoomId: hub.id, dispatchedMessageId: null }],
    ['list', { room_id: null, limit: 40 }],
  ]);
});
