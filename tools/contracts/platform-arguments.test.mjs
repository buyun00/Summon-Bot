import assert from 'node:assert/strict';
import test from 'node:test';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { callRecords, waitRecords } from '../../capabilities/platform/calls.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { ToolArguments } from '../../capabilities/platform/tool-arguments.mjs';
import { validateTool } from '../../capabilities/platform/contract.mjs';
import { lead, memory, room, user, worker } from './platform-fixture.mjs';

function setup(t) {
  const { store } = memory(t);
  const context = { actor: worker, conversation: { space: room } };
  const toolArgs = new ToolArguments({
    store,
    calls: { canRead: (actor, call) => call.owner === actor.id },
    tasks: { listForRoom: () => store.list('room-tasks') },
    executions: { canRead: (ref, entry, ctx) => ctx.actor.id === entry.bot_id },
    canReadEvent: (event, ctx) => event.bot_id === ctx.actor.id,
    workspaceRecords: () => [{ id: 'ws-one', name: 'Design' }],
    isActiveSession: session => session.status === 'running',
  });
  store.save('rooms', { ...room, name: 'Studio', members: [worker.id] });
  store.save(botRecords, { ...lead, name: 'Lead' });
  store.save('messages', { id: 'abc123-event', roomId: room.id });
  store.save('messages', { id: 'abc123-second', roomId: 'elsewhere' });
  store.save('room-tasks', { id: 'abc123-task', room_id: room.id, status: 'active' });
  return { store, normalize: (name, args, ctx = context) => toolArgs.normalize(name, args, ctx) };
}

test('a send resolves the target room before its scoped messages, task and mentions', t => {
  const { store, normalize } = setup(t);
  const { rowid } = store.db.prepare("SELECT rowid FROM records WHERE kind='messages' AND id=?").get('abc123-event');
  const args = {
    to: { kind: 'room', id: 'room:Studio' }, reply_to: 'msg:#' + rowid,
    origin_message_id: 'event:abc123', task_id: 'task:abc123', mentions: ['bot:Lead', user],
    references: [{ kind: 'event', id: 'abc123' }],
  };
  assert.deepEqual(normalize('send', args), {
    to: room, reply_to: 'abc123-event', origin_message_id: 'abc123-event', task_id: 'abc123-task',
    mentions: [lead.id, user], references: [{ kind: 'event', id: 'abc123-event' }],
  });
  assert.equal(args.to.id, 'room:Studio');
  assert.equal(args.references[0].id, 'abc123');
  assert.throws(() => normalize('send', { to: 'Missing' }), { code: 'room_not_found' });
  assert.throws(() => normalize('send', {}, { actor: user }), { code: 'invalid_arguments' });
  assert.equal(normalize('send', {}).to, room.id);
});

test('send resolves corrections and mixed file handles in the target room before validation', t => {
  const { store, normalize } = setup(t);
  store.save('platform-files', { id: 'abcdef-file' });
  const args = normalize('send', {
    to: 'Studio', text: 'Update', supersedes: 'event:abc123', presentation: 'article',
    attachments: [
      'file:abcdef',
      { source: { kind: 'workspace', id: 'ws:Design' }, path: ' report.pdf ', name: ' Report ' },
      JSON.stringify({ kind: 'workspace_file', workspace_id: 'Design', path: 'plot.png' }),
    ],
  });
  assert.equal(args.supersedes, 'abc123-event');
  const source = { kind: 'workspace', id: 'ws-one' };
  assert.deepEqual(args.attachments, [
    'abcdef-file', { source, path: 'report.pdf', name: 'Report' }, { source, path: 'plot.png' },
  ]);
  validateTool('send', args);
  for (const extra of [{ presentation: 'other' }, { quiet: 'yes' }, { attachments: [{ source }] }]) {
    assert.throws(() => validateTool('send', { ...args, ...extra }), { code: 'invalid_arguments' });
  }
});

test('short ids filter sessions, conversations, calls, waits and events by their own access rules', t => {
  const { store, normalize } = setup(t);
  for (const [kind, records] of [['session', sessionRecords], ['conversation', conversationRecords],
    ['call', callRecords], ['wait', waitRecords], ['event', 'platform-events']]) {
    for (const actor of [lead, worker]) store.save(records, { id: 'abcdef-' + actor.id, owner: actor.id, bot_id: actor.id });
    const args = { ref: { kind, id: kind + ':abcdef' }, limit: '150' };
    assert.deepEqual(normalize('read', args), { ref: { kind, id: 'abcdef-worker' }, limit: kind === 'session' ? 150 : 100 });
  }
  assert.throws(() => normalize('read', { ref: { kind: 'event', id: 'abc123' } }, { actor: user }), { code: 'ambiguous_id' });
  assert.deepEqual(normalize('read', { ref: { kind: 'room' }, limit: 0 }), { ref: room, limit: 1 });
  assert.equal(normalize('read', { ref: { kind: 'knowledge' } }).ref.id, 'shared');
  assert.deepEqual(normalize('find', { scope: { ...room, id: 'Studio' } }).scope, room);
});

test('opening and continuing normalize the same resource references and keep absolute paths', t => {
  const { store, normalize } = setup(t);
  store.save('platform-files', { id: 'abcdef-file' });
  const resource_refs = [
    { ref: { kind: 'workspace_file', workspace_id: 'Design', path: 'style.txt' } },
    { kind: 'file', id: 'file:abcdef', other: true }, { kind: 'event', id: 'abc123' },
  ];
  const opened = normalize('open_session', {
    workspace: 'ws:Design', env: '{"MODE":"demo"}', api_grants: '{bad', task_id: 'abc123',
    work_source: 'room:r', resource_refs,
  });
  assert.deepEqual(opened, {
    workspace: 'ws-one', env: { MODE: 'demo' }, api_grants: '{bad', task_id: 'abc123-task',
    resource_refs: [
      { kind: 'workspace_file', workspace_id: 'ws-one', path: 'style.txt' },
      { kind: 'file', id: 'abcdef-file' }, { kind: 'event', id: 'abc123-event' },
    ],
  });
  assert.deepEqual(normalize('send_input', { target: 'session:s', resource_refs }).resource_refs, opened.resource_refs);
  assert.deepEqual(normalize('open_session', { workspace: '/data/Design', work_source: 'abc123' }),
    { workspace: '/data/Design', work_room: room.id, work_source: 'abc123-event' });
});

test('implicit execution targets distinguish active, resumable, revoked and ambiguous choices', t => {
  const { store, normalize } = setup(t);
  const save = (id, extra = {}) => store.save(sessionRecords, {
    id, status: 'running', origin_room: room, bot_id: worker.id, owner: worker, engine: 'pi', ...extra,
  });
  assert.throws(() => normalize('stop_session', {}), { code: 'execution_not_found' });
  save('revoked', { authority_revoked: true });
  save('active');
  save('done', { status: 'completed', task_id: 'abc123-task' });
  save('unrelated', { status: 'completed' });
  assert.equal(normalize('stop_session', {}).target.id, 'active');
  assert.equal(normalize('send_input', { kind: 'next' }).target.id, 'done');
  save('another');
  assert.throws(() => normalize('stop_session', {}), { code: 'ambiguous_target' });
  store.save(conversationRecords, { id: 'thread', bot_id: worker.id });
  assert.deepEqual(normalize('stop_session', { target: 'conv:thread' }).target, { kind: 'conversation', id: 'thread' });
  assert.throws(() => normalize('stop_session', {}, { actor: user }), { code: 'invalid_arguments' });
});

test('file writes unwrap structured input without changing literal JSON documents', t => {
  const { normalize } = setup(t);
  const text = '{"text":"hello"}';
  const save = (path, content) => normalize('save_file', {
    space: '{"kind":"room","id":"Studio"}', path, content_or_source: content,
  });
  assert.deepEqual(save('notes.md', text), { space: room, path: 'notes.md', content_or_source: 'hello' });
  assert.equal(save('config.JSON', text).content_or_source, text);
  assert.deepEqual(save('log', { kind: 'workspace_file', workspace_id: 'Design', path: 'log' }).content_or_source,
    { source: { kind: 'workspace', id: 'ws-one' }, path: 'log' });
});

test('configuration and field tools infer room scope only where required', t => {
  const { normalize } = setup(t);
  assert.deepEqual(normalize('set_wakeup', { event_or_time: { kind: 'time', room: 'Studio', mode: 'all' } }),
    { bot: worker.id, event_or_time: { kind: 'time', scope: room } });
  assert.deepEqual(normalize('record_memory', {}), { scope: 'room', room: room.id });
  assert.deepEqual(normalize('record_memory', { scope: 'global', room: 'Studio' }), { scope: 'global' });
  assert.deepEqual(normalize('manage_field', { action: 'post', owner_hint: 'Lead', task_id: 'abc123' }),
    { action: 'post', room_id: room.id, owner_hint: lead.id, task_id: 'abc123-task' });
  assert.deepEqual(normalize('update_task', { owner: 'Lead' }), { room: room.id, owner: lead.id });
  assert.deepEqual(normalize('configure_room', {}), { room: room.id });
  assert.deepEqual(normalize('configure_bot', { bot: 'Lead' }), { bot: lead.id });
  assert.deepEqual(normalize('manage_webhooks', { room: 'Studio', bot_id: 'Lead' }), { room: room.id, bot_id: lead.id });
  assert.equal(normalize('manage_update', { room: 'Studio' }).room, room.id);
  assert.equal(normalize('unknown', null), null);
});
