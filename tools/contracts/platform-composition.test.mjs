import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { callRecords } from '../../capabilities/platform/calls.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { SummonPlatform } from '../../capabilities/platform/platform.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

// Exercise real constructor wiring without starting watchers, installing defaults or running an engine.
function fixture(t) {
  const base = memory(t);
  const { store, record } = base;
  const workspace = { id: 'w', name: 'Design Docs', path: resolve('tools'), write: false };
  const platform = new SummonPlatform({
    ...base, models: {}, workspaces: [workspace],
    dataRoot: resolve('unused-host-path'), releaseRoot: resolve('unused-release-path'),
  });
  platform.nerves.start = record('start');
  platform.projects.ensureRoomWorkspace = room => ({ kind: 'workspace', id: 'ws-room-' + room.id,
    name: 'Room', path: resolve('unused-host-path', room.id), write: true, role: 'room_default' });
  const runtime = { notifyRoomActivity: record('activity'), setDraining: record('drain') };
  const exec = {};
  const chat = { attachments: {}, messageRow: { get: id => ({ id }) }, projectMessage: m => ({ ...m, projected: true }) };
  platform.attach({ room: chat, runtime, exec });
  store.save('rooms', { ...room, name: 'Planning', mode: 'group', members: [worker.id], attached_workspaces: [{ kind: 'workspace', id: workspace.id }] });
  store.save(botRecords, { ...worker, name: 'Worker', enabled: true, control: { control_version: 1 } });
  const send = (id, sender = worker, options = {}) => platform.recordRoomMessageActivity({
    roomId: room.id, id, senderId: sender.id, senderName: sender.id, content: '  note  ' + id, createdAt: at, ...options,
  });
  return { ...base, platform, workspace, send, runtime, exec, chat };
}

test('room activities keep a bounded log per room and exclude only the caller’s own calls', t => {
  const { platform, send, topics } = fixture(t);
  assert.equal(platform.recordRoomMessageActivity({ roomId: room.id }), null);
  for (let i = 1; i <= 34; i++) send(String(i), worker, { callId: 'c' + i });
  const last = send('35', lead);
  send('other', lead, { roomId: 'other' });
  assert.equal(last.summary, '发送群消息：note 35');
  assert.equal(platform.currentRoomActivitySeq('other'), 1);
  assert.equal(platform.currentRoomActivitySeq(room.id), 35);
  const recent = (...args) => platform.recentRoomActivities(room.id, ...args).map(entry => entry.seq);
  assert.equal(recent().length, 32);
  assert.equal(recent()[0], 4);
  assert.deepEqual(recent(32, worker.id), [35]);
  assert.deepEqual(recent(32, worker.id, new Set(['c34'])), [33, 35]);
  assert.equal(topics().filter(name => name === 'activity').length, 36);
});

test('structural writes see concurrent user messages before mutation and replay the conflict receipt', async t => {
  const { platform, send, store } = fixture(t);
  store.save(conversationRecords, { id: 'thread', kind: 'room', space: room, bot_id: worker.id, control: { state: 'active', control_version: 1 } });
  const context = { actor: worker, call_id: 'create', origin: {
    conversation_id: 'thread', run_id: 'run', event_ids: [], control_version: 1, seen_room_activity_seq: 0,
  } };
  send('new', user);
  const create = () => platform.executeTool('create_room', { members: [worker] }, context);
  const { result } = await create();
  assert.equal(result.status, 'room_activity_changed');
  assert.equal(result.executed, false);
  assert.equal(result.latest_activity_seq, 1);
  assert.deepEqual(result.new_activities.map(a => a.target), [{ kind: 'event', id: 'new' }]);
  assert.equal(platform.calls.get('create').status, 'completed');
  assert.equal((await create()).result.status, result.status);
  assert.equal(store.list('rooms').length, 1);
});

test('shared results order files by freshness and skip private, unfinished and own sessions', t => {
  const { platform, store } = fixture(t);
  platform.files.listRoomMetadata = () => [
    { id: 'old', updated_at: '2025' }, { id: 'new', createdAt: at, owner: worker },
  ];
  const session = { origin_room: room, status: 'completed', work_summary: 'ready', bot_id: lead.id };
  for (const extra of [
    { id: 'own', bot_id: worker.id }, { id: 'private', private_work: true },
    { id: 'pending', status: 'opening' }, { id: 'other', origin_room: null },
    { id: 'shared-session', origin_room: null, project_room: room },
  ]) store.save(sessionRecords, { ...session, ...extra });
  const { files, sessions } = platform.roomSharedResults(room.id, { excludeBotId: worker.id, limit: 1 });
  assert.deepEqual(files.map(f => [f.id, f.updated_by]), [['new', 'Worker']]);
  assert.deepEqual(sessions.map(s => s.read_ref), [{ kind: 'session', id: 'shared-s' }]);
});

test('read-only tool dispatch resolves room names and workspace handles without creating a call', async t => {
  const { platform, store, workspace } = fixture(t);
  const args = { kind: 'workspace', scope: { kind: 'room', id: 'room:Planning' }, query: 'design' };
  const found = await platform.executeTool('find', args, { actor: user });
  assert.equal(found.call_id, null);
  assert.deepEqual(found.result.items.map(item => item.id), ['w']);
  assert.equal(args.scope.id, 'room:Planning');
  const ref = { kind: 'workspace', id: 'ws:w' };
  assert.deepEqual(await platform.invoke('read', { ref }, { actor: user }), workspace);
  store.save('rooms', { id: 'second', name: 'Planning', mode: 'group', members: [] });
  await assert.rejects(platform.executeTool('find', args, { actor: user }), { code: 'ambiguous_id' });
  assert.deepEqual(store.list(callRecords), []);
});

test('workspace listings and nested file reads share the same read-only grant and recheck a moved root', async t => {
  const { platform, workspace } = fixture(t);
  const scope = { kind: 'workspace', id: workspace.id };
  const ref = { kind: 'workspace_file', workspace_id: workspace.id, path: 'plan.md' };
  let recheck;
  platform.files.listWorkspace = (args, grant, _protected, check) => {
    assert.equal(args.query, 'plan');
    assert.equal(grant.write, false);
    recheck = check;
    return { items: [ref] };
  };
  platform.files.readWorkspace = (args, grant, _protected, _check, context) => {
    assert.deepEqual(args.ref, scope);
    assert.equal(grant.write, false);
    assert.deepEqual(context.actor, user);
    return { path: args.path, content: 'draft' };
  };
  const { items } = await platform.find({ kind: 'file', scope, query: 'plan' }, { actor: user });
  assert.deepEqual(await platform.read({ ref: items[0] }, { actor: user }), { path: 'plan.md', content: 'draft' });
  recheck();
  workspace.path = resolve('tools/contracts');
  assert.throws(recheck, { code: 'workspace_changed' });
});

test('group history visibility does not grant file writes, and a read-only workspace survives attachment', t => {
  const { platform, store, workspace, chat } = fixture(t);
  assert.equal(platform.attachments, chat.attachments);
  assert.equal(platform.canReadRoomHistory(lead, room), true);
  assert.equal(platform.files.canWriteSpace(lead, room), false);
  assert.equal(platform.files.canWriteSpace(worker, room), true);
  store.save('rooms', { id: room.id, archivedAt: at });
  assert.equal(platform.canReadRoomHistory(lead, room), true);
  assert.equal(platform.canReadRoomHistory(worker, room), true);
  assert.equal(platform.files.canWriteSpace(worker, room), false);
  const ref = { kind: 'workspace', id: workspace.id };
  assert.deepEqual(platform.bindAttachedWorkspaces([ref, ref.id, 'ws-room-r'], user, 'group'), [ref]);
  assert.throws(() => platform.bindAttachedWorkspaces([ref], user, 'direct'), { code: 'workspace_forbidden' });
  assert.equal(platform.files.projectFileAccess(ref, { actor: user }).write, false);
  assert.throws(() => platform.files.projectFileAccess(ref, { actor: user }, true), { code: 'workspace_forbidden' });
  assert.throws(() => platform.authorizedDirectory('relative'), { code: 'workspace_forbidden' });
});

test('workspace revisions protect changes and removal, with one event per accepted edit', t => {
  const { platform, topics } = fixture(t);
  const item = platform.configureWorkspace({ id: 'test', name: ' Test ', path: resolve('tools/contracts') });
  assert.equal(item.name, 'Test');
  assert.equal(item.revision, 1);
  const next = platform.configureWorkspace({ id: item.id, revision: 1, write: false });
  assert.equal(next.revision, 2);
  assert.throws(() => platform.configureWorkspace({ id: item.id, revision: 1, remove: true }), { code: 'revision_conflict' });
  assert.equal(platform.workspaceAvailable(item.id), true);
  platform.configureWorkspace({ id: item.id, revision: 2, remove: true });
  assert.equal(platform.workspaceAvailable(item.id), false);
  assert.deepEqual(topics(), ['start', 'workspace', 'workspace', 'workspace']);
});

test('call routing retains each recipient once before queueing, and resolves owners and message metadata', t => {
  const { store, platform, events, record } = fixture(t);
  const { calls, executions, deliveries } = platform;
  const target = { kind: 'session', id: 's' };
  const meta = { origin_room: room, origin_message_id: 'm', owner_conversation_id: 'c' };
  store.save(sessionRecords, { ...meta, id: 's', execution_actor: worker, space: room });
  store.save(conversationRecords, { id: 'c', bot_id: lead.id });
  assert.deepEqual(calls.sessionMeta(target), meta);
  assert.equal(calls.resolveTargetOwner(target), worker.id);
  assert.equal(calls.resolveTargetOwner({ kind: 'conversation', id: 'c' }), lead.id);
  assert.deepEqual(calls.spaceFor(target), room);
  assert.deepEqual(calls.resolveMessage('m'), { id: 'm', projected: true });
  assert.equal(calls.inSharedRoom(worker, [room.id]), true);
  assert.equal(calls.inSharedRoom(lead, [room.id]), false);
  assert.equal(calls.canReadTarget(lead, room, {}, null), true);
  executions.retainUndelivered = record('retain');
  deliveries.queueEvent = record('queue');
  const event = { id: 'e' };
  const waits = [worker, worker, lead].map(bot => ({ bot_id: bot.id }));
  calls.deliver(event, waits, false);
  assert.deepEqual(events.slice(1), [['retain', event, worker.id], ['retain', event, lead.id], ['queue', event, waits, false]]);
});

test('active records and per-session checks agree for unknown disconnects and terminal states', t => {
  const { store, platform } = fixture(t);
  const records = ['running', 'completed', 'unknown', 'cancelled', 'idle', 'opening', 'failed', 'stopped', 'unsupported', 'not_submitted']
    .map(status => ({ id: status, status }));
  records.push({ id: 'safe', status: 'unknown', safe_to_disconnect: true });
  for (const session of records) store.save(sessionRecords, session);
  const active = ['running', 'unknown', 'opening'];
  assert.deepEqual(records.filter(s => platform.isActiveSession(s)).map(s => s.id), active);
  assert.deepEqual(platform.activeSessionRecords().map(s => s.id), active);
});

test('resource revocation stops only dependent active sessions and settles their calls once', async t => {
  const { store, platform, exec } = fixture(t);
  const ws = { kind: 'workspace', id: 'w' };
  const stopped = [];
  exec.stop = ({ session }) => { stopped.push(session.id); return { status: 'stopped' }; };
  for (const item of [
    { id: 'live', workspace_ref: ws }, { id: 'done', status: 'completed', resource_refs: [ws] },
    { id: 'unrelated' }, { id: 'authorized', workspace_ref: ws, execution_actor: worker },
  ]) store.save(sessionRecords, { status: 'running', engine: 'exec', execution_actor: lead, workspace: { path: 'available' }, ...item });
  await platform.revokeSessions(ws);
  await platform.revokeSessions(ws);
  const live = store.get(sessionRecords, 'live');
  assert.equal(live.status, 'stopped');
  assert.equal(live.safe_to_disconnect, true);
  assert.equal(platform.calls.get(live.revocation_call_id).status, 'completed');
  assert.equal(store.get(sessionRecords, 'done').authority_revoked, true);
  for (const id of ['unrelated', 'authorized']) assert.equal(store.get(sessionRecords, id).authority_revoked, undefined);
  assert.deepEqual(stopped, ['live']);
});

test('draining counts native blockers, jobs, model use and pending deliveries in that order', async t => {
  const { platform, runtime, exec, events } = fixture(t);
  exec.drainStatus = () => ({ active: [
    { kind: 'exec', id: 'a', status: 'busy', extra: 'hidden' }, { id: 'b', safe_to_disconnect: true },
  ] });
  runtime.drainStatus = () => ({ active: [{ kind: 'run', id: 'c' }] });
  platform.resources.recordCurrentUsage = () => ({ pending: [{ resource: 'other' }, { resource: 'models', id: 'd' }] });
  platform.deliveries.flushing = true;
  assert.deepEqual(await platform.installDrain({ phase: 'prepared' }), { ready: false, active: [
    { kind: 'exec', id: 'a', status: 'busy' }, { kind: 'run', id: 'c' },
    { kind: 'models', id: 'd', status: 'running' }, { kind: 'delivery', id: 'outbox', status: 'writing' },
  ] });
  assert.deepEqual(await platform.installDrain({ phase: 'cancelled' }), { ready: true, active: [] });
  assert.deepEqual(events.slice(1), [['drain', true], ['drain', false]]);
});

test('enqueue coalesces the flush and rechecks whether the attached runtime has closed', async t => {
  const { platform, runtime } = fixture(t);
  const flushed = [];
  platform.deliveries.flush = async host => { flushed.push(host); };
  const enqueue = id => platform.deliveries.enqueue(worker.id, { type: 'test', id }, [], []);
  enqueue('one');
  enqueue('two');
  assert.deepEqual(flushed, []);
  await setImmediate();
  assert.deepEqual(flushed, [runtime]);
  enqueue('three');
  runtime.closed = true;
  await setImmediate();
  assert.equal(flushed.length, 1);
});

test('settings, field and webhook operations keep their call receipts and room normalization', async t => {
  const { platform } = fixture(t);
  const run = (tool, args) => platform.executeTool(tool, args, { actor: user, call_id: tool });
  const settings = await run('manage_settings', { action: 'get', section: 'workspaces' });
  assert.equal(settings.result.workspaces[0].id, 'w');
  platform.field.recordIdea = args => ({ id: 'proposal', room_id: args.room_id });
  const idea = await run('manage_field', { action: 'record_idea', summary: 'test', room_id: 'Planning' });
  assert.equal(idea.result.room_id, room.id);
  const hooks = await run('manage_webhooks', { action: 'list', room: 'Planning' });
  assert.deepEqual(hooks.result, { action: 'list', room_id: room.id, room_name: 'Planning', archived: false, items: [], use: 'reference' });
  for (const { call_id } of [settings, idea, hooks]) assert.equal(platform.calls.get(call_id).status, 'completed');
});

test('a bot cannot overwrite bundled or other active owners’ capabilities', async t => {
  const { platform, store } = fixture(t);
  store.save(conversationRecords, { id: 'thread', kind: 'room', space: room, bot_id: worker.id, control: { state: 'active', control_version: 1 } });
  platform.capabilities.isBundled = id => id === 'bundled';
  platform.capabilities.readEntry = () => ({ owner_bot: lead.id, owner_alive: true });
  const attempts = [];
  platform.capabilities.writeFile = id => { attempts.push(id); };
  for (const id of ['bundled', 'owned']) {
    const input = { actor: worker, call_id: id, origin: {
      conversation_id: 'thread', run_id: 'run', event_ids: [], control_version: 1,
    } };
    await assert.rejects(platform.executeTool('save_file', {
      space: { kind: 'capability', id }, path: 'a.txt', content_or_source: 'body',
    }, input), { code: 'configuration_forbidden' });
    assert.equal(platform.calls.get(id).status, 'failed');
  }
  assert.deepEqual(attempts, []);
});

function botInput(store, callId) {
  store.save(conversationRecords, { id: 'thread', kind: 'room', bot_id: worker.id, space: room,
    control: { state: 'active', control_version: 1 } });
  return { actor: worker, call_id: callId, origin: {
    conversation_id: 'thread', run_id: 'run', event_ids: [], control_version: 1, seen_room_activity_seq: 0,
  } };
}

test('an open session records its actual workspace and leaves failed retries out of recent activity', async t => {
  const { platform, store, runtime } = fixture(t);
  const notices = [];
  runtime.notifyRoomActivity = (id, activity) => notices.push([id, activity.workspace, activity.status]);
  const target = { kind: 'session', id: 'opened' };
  platform.executions.open = async () => {
    store.save(sessionRecords, { ...target, workspace: { path: 'actual' }, access: 'read' });
    return { target, status: 'submitted' };
  };
  const open = id => platform.executeTool('open_session', { engine: 'pi', input: 'test' }, botInput(store, id));
  await open('open');
  assert.deepEqual(notices, [[room.id, 'w', 'started']]);
  const [activity] = platform.recentRoomActivities(room.id);
  assert.equal(activity.status, 'running');
  assert.equal(activity.workspace, 'actual');
  assert.equal(activity.access, 'read');
  assert.deepEqual(activity.target, target);
  platform.executions.open = async () => { throw new Error('open interrupted'); };
  await assert.rejects(open('failed-open'), { call_id: 'failed-open' });
  assert.equal(platform.currentRoomActivitySeq(room.id), 2);
  assert.deepEqual(platform.recentRoomActivities(room.id), [activity]);
});

test('bot creation binds the final target and emits only after the store transaction', async t => {
  const { platform, store } = fixture(t);
  const order = [];
  platform.manager.create = (id, args, context, check) => {
    check();
    order.push(['create', id, store.inTransaction]);
    return { id: 'existing', name: args.name };
  };
  platform.manager.view = bot => bot;
  platform.emit = topic => order.push([topic, store.inTransaction]);
  const args = { name: 'Ada', public_duty: 'edit', instructions: 'help' };
  const { result } = await platform.executeTool('create_bot', args, botInput(store, 'new'));
  assert.deepEqual(order, [['create', 'bot-new', true], ['bot', false]]);
  assert.equal(result.reused, true);
  assert.deepEqual(platform.calls.get('new').target, { kind: 'bot', id: 'existing' });
  assert.deepEqual(platform.recentRoomActivities(room.id)[0].target, { kind: 'bot', id: 'existing' });
});

test('direct send collects workspace attachments before committing and preserves duplicate basenames in order', async t => {
  const { platform, store, workspace, chat } = fixture(t);
  const source = { kind: 'workspace', id: workspace.id };
  const paths = ['first/chart.png', 'second/chart.png'];
  const attachments = paths.map(path => ({ source, path }));
  const saved = [];
  platform.files.collectWorkspaceFile = async (ref, path) => {
    assert.equal(store.inTransaction, false);
    assert.deepEqual(ref, source);
    return { bytes: Buffer.from(path) };
  };
  platform.files.save = (args, ctx, id, collected) => {
    assert.equal(store.inTransaction, true);
    assert.deepEqual(args.space, room);
    assert.equal(args.path, collected.bytes.toString());
    const file = { path: args.path, ref: { kind: 'file', id } };
    saved.push(file);
    return file;
  };
  chat.send = (id, payload) => {
    assert.equal(id, room.id);
    assert.equal(store.inTransaction, true);
    return { sent: true, attachments: payload.attachments };
  };
  const send = call_id => platform.executeTool('send', { to: room, attachments }, { actor: user, call_id });
  const { result } = await send('upload');
  assert.deepEqual(saved.map(f => f.path), paths);
  assert.deepEqual(result.attachments, saved.map(f => f.ref));
  platform.files.collectWorkspaceFile = async (_, path) => {
    if (path === paths[1]) throw new Error('second file unavailable');
    return { bytes: Buffer.from(path) };
  };
  await assert.rejects(send('broken-upload'), /second file unavailable/);
  assert.equal(saved.length, 2);
});

test('workspace writes recheck authorization at commit and room exports reject a revoked grant', async t => {
  const { platform, store, workspace } = fixture(t);
  workspace.write = true;
  const ws = { kind: 'workspace', id: workspace.id };
  const results = [];
  platform.files.prepareWorkspaceWrite = async (args, content, chosen, protectedDirs, recheck) => {
    results.push([content, chosen.ref, store.inTransaction]);
    return () => {
      recheck();
      return { path: args.path, transaction: store.inTransaction };
    };
  };
  const save = (space, source, call_id) => platform.executeTool('save_file', {
    space, path: 'test.txt', content_or_source: source,
  }, { actor: user, call_id });
  const { result } = await save(ws, 'body', 'save');
  assert.deepEqual(result, { path: 'test.txt', transaction: true });
  assert.deepEqual(results, [['body', ws, false]]);
  assert.deepEqual(platform.calls.get('save').target, ws);
  platform.files.collectWorkspaceFile = async () => {
    workspace.path = resolve('tools/contracts');
    return { bytes: Buffer.from('sample') };
  };
  await assert.rejects(save(room, { source: ws, path: 'test.txt' }, 'copy'), { code: 'workspace_changed' });
  assert.equal(platform.calls.get('copy').status, 'failed');
});

test('engine and global memory permissions reject unauthorized writes without touching disk', async t => {
  const { store, platform } = fixture(t);
  const space = { kind: 'engine', id: 'demo' };
  const save = (ref, path, id) => platform.executeTool('save_file', {
    space: ref, path, content_or_source: 'sample',
  }, botInput(store, id));
  await assert.rejects(save(space, 'readme.md', 'engine'), { code: 'configuration_forbidden' });
  await assert.rejects(save(user, 'host-profile.md', 'profile'), { code: 'memory_scope_forbidden' });
  await assert.rejects(save(user, 'host-experience.md', 'experience'), { code: 'memory_write_bypass_forbidden' });
  await assert.rejects(platform.executeTool('record_memory', {
    scope: 'host_profile', topic: 'demo', text: 'sample',
  }, botInput(store, 'memory')), { code: 'memory_scope_forbidden' });
});

test('an inherited project checks both principals and publishes observations using the attached executor', t => {
  const { store, platform, exec } = fixture(t);
  const context = { actor: worker, session: { project_room: room } };
  const scope = submitted_by => platform.roomWork.scope({ work_room: room }, { ...context, submitted_by }, null, room);
  assert.throws(() => scope(lead), { code: 'room_work_forbidden' });
  const group_work = scope(user);
  assert.deepEqual(group_work, { room, source: null });
  assert.equal(platform.cognitionResolver.canActorReadRoom(worker, room.id), true);
  store.save(sessionRecords, { id: 'seen', engine: 'exec', group_work, execution_actor: worker, owner: worker });
  store.save(callRecords, { id: 'collect', target: { kind: 'session', id: 'seen' } });
  exec.clean = event => ({ ...event, cleaned: true });
  platform.roomWork.publish('seen', 'collect', 1, { status: 'ok' });
  platform.roomWork.publish('seen', 'collect', 1, { status: 'again' });
  const observations = store.list('platform-events').filter(e => e.type === 'work.tool');
  assert.equal(observations.length, 1);
  assert.equal(observations[0].cleaned, true);
  assert.equal(observations[0].status, 'ok');
  assert.equal(platform.canReadEvent(observations[0], { actor: lead }), true);
  assert.equal(platform.canReadEvent(observations[0], { actor: worker }), true);
});

test('task release is checked outside the write transaction and proceeds cleanly under soft lock', async t => {
  const { store, platform, chat } = fixture(t);
  const order = [];
  const task = { id: 'locked', room_id: room.id, gate: { gate_id: 'gate', locked: true } };
  platform.tasks.get = () => task;
  platform.tasks.isStewardActor = () => true;
  platform.tasks.prepareNaturalLanguageReleaseAsync = async ({ releaseMessageId }) => {
    order.push(['check', releaseMessageId, store.inTransaction]);
    return { approved: releaseMessageId === 'yes', reason: 'missing' };
  };
  platform.tasks.update = () => {
    order.push(['write', store.inTransaction]);
    return { ...task, status: 'waiting' };
  };
  chat.hasUnansweredMessagePrompt = () => false;
  const update = id => platform.executeTool('update_task', {
    task_id: task.id, room: room.id, release_message_id: id, status: 'waiting',
  }, botInput(store, id));
  const softRes = await update('no');
  assert.equal(softRes.result.id, task.id);
  const { result } = await update('yes');
  assert.match(result.prompt_warning, /send.prompt/);
  assert.deepEqual(order, [['check', 'no', false], ['write', true], ['check', 'yes', false], ['write', true]]);
  assert.deepEqual(platform.calls.get('yes').target, room);
});

test('a bot send closes prompts, relays the result and tells the task observer in order', async t => {
  const { platform, store, chat, runtime } = fixture(t);
  const order = [];
  platform.tasks.listForRoom = () => [{ id: 'task', status: 'active', owner_bot_id: worker.id }];
  chat.send = (id, input, author, options) => {
    order.push(['send', id, input.task_id, author, options.callId]);
    return { message: { id: 'msg', content: input.text, taskId: input.task_id } };
  };
  chat.closePrompts = (id, closings) => order.push(['close', id, closings]);
  platform.isSurfaceMuted = () => false;
  platform.surfaceToSummon = input => order.push(['relay', input.sourceMessageId, input.summary]);
  platform.tasks.onRoomActivity = (...args) => order.push(['task', ...args]);
  runtime.taskObserver = { onRoomMessage: (id, message, options) => order.push(['observe', id, options]) };
  const { result } = await platform.executeTool('send', {
    text: 'ready', surface_to_summon: true, close_prompts: ['old'],
  }, botInput(store, 'send'));
  assert.equal(result.message.id, 'msg');
  assert.deepEqual(order, [
    ['send', room.id, 'task', worker.id, 'send'], ['close', room.id, [{ message_id: 'old' }]],
    ['relay', 'msg', 'ready'], ['observe', room.id, { isUser: false }], ['task', room.id, 'bot_message', 'task'],
  ]);
});

test('engine, capability and knowledge saves preserve target binding, index and event order', async t => {
  const { platform, topics, record } = fixture(t);
  platform.rebuildKnowledgeIndex = record('index');
  platform.nerves.suppressSelfWrite = () => {};
  platform.engines.writeFile = (id, path) => ({ path });
  platform.capabilities.writeFile = (id, path) => ({ path });
  platform.knowledge.write = (path, content) => ({ id: path, content });
  const save = (kind, id) => platform.executeTool('save_file', {
    space: { kind, id }, path: 'notes.md', content_or_source: 'hello',
  }, { actor: user, call_id: kind });
  const engine = await save('engine', 'demo');
  assert.equal(engine.result.engine_id, 'demo');
  const capability = await save('capability', 'task');
  assert.equal(capability.result.capability_id, 'task');
  const knowledge = await save('knowledge', 'shared');
  assert.equal(knowledge.result.content, 'hello');
  assert.deepEqual(platform.calls.get('knowledge').target, { kind: 'knowledge', id: 'notes.md' });
  assert.deepEqual(topics(), ['start', 'engine', 'index', 'capability', 'index', 'knowledge']);
});
