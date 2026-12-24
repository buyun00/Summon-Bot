import test from 'node:test';
import assert from 'node:assert/strict';
import * as platform from '../../capabilities/platform/contract.mjs';
import { roleIds } from '../../capabilities/bot-management/roles.mjs';

const { tools, toolNames, validateTool, idOf, identity, assertRevision, page } = platform;
const room = { kind: 'room', id: 'room-1' };
const bot = { kind: 'bot', id: 'b' };
const event = { kind: 'event', id: 'e' };
const file = { kind: 'workspace_file', workspace_id: 'w', path: 'notes' };
const props = name => tools.find(tool => tool.name === name).inputSchema.properties;
const convert = (name, args) => tools.find(tool => tool.name === name).toPlatformArgs(args);

function invalid(name, args, message) {
  assert.throws(() => validateTool(name, args), {
    code: 'invalid_arguments', status: 400, message: 'Invalid arguments for ' + name + ': ' + message,
  });
}

test('the platform exposes the versioned tool registry in a stable order', () => {
  assert.deepEqual(Object.keys(platform), [
    'assertRevision', 'idOf', 'identity', 'keyOf', 'page', 'protocolVersion',
    'readTools', 'reject', 'sameIdentity', 'sameRef', 'toolNames', 'tools', 'user', 'validateTool',
  ]);
  assert.equal(platform.protocolVersion, 3);
  assert.deepEqual([...platform.readTools], ['find', 'read', 'inspect_visual']);
  assert.deepEqual(toolNames, [
    'find', 'read', 'send', 'save_file', 'create_bot', 'configure_bot', 'create_room', 'configure_room',
    'detach_to_focus', 'promote_focus', 'open_session', 'configure_session', 'update_task', 'send_input', 'stop_session', 'inspect_visual', 'set_wakeup',
    'configure_workspace', 'record_memory', 'manage_settings', 'manage_hub', 'manage_update',
    'manage_webhooks', 'manage_field', 'web_search',
  ]);
  assert.deepEqual(tools.map(tool => tool.name), toolNames);
  assert.deepEqual(tools.filter(tool => tool.toPlatformArgs).map(tool => tool.name),
    ['send', 'update_task', 'set_wakeup', 'record_memory']);
  assert.ok(Object.isFrozen(tools) && Object.isFrozen(toolNames));
  for (const tool of tools) {
    assert.ok(Object.isFrozen(tool));
    assert.deepEqual(Object.keys(tool), ['name', 'description', 'inputSchema', 'toPlatformArgs']);
    assert.ok(tool.description.length > 0);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(Object.hasOwn(tool.inputSchema, 'additionalProperties'), false);
  }
  assert.throws(() => validateTool('unknown', null), {
    code: 'tool_not_found', status: 404, message: 'Unknown platform tool',
  });
});

test('lean schemas share primitives and keep their distinct reference and model shapes', () => {
  assert.strictEqual(props('find').scope, props('save_file').space);
  assert.strictEqual(props('open_session').resource_refs.items, props('manage_field').artifact_refs.items);
  assert.notStrictEqual(props('read').ref, props('find').scope);
  assert.strictEqual(props('create_bot').model, props('configure_bot').model);
  assert.deepEqual(props('create_bot').role_id.enum, roleIds);
  assert.deepEqual(props('configure_bot').role_id.enum, [...roleIds, null]);
  assert.strictEqual(props('update_task').steps.items, props('update_task').step_updates.items);
  assert.strictEqual(props('update_task').title, props('send').message.properties.prompt.properties.title);
  assert.strictEqual(props('manage_settings').connection_id, props('manage_webhooks').bot_id);
  assert.strictEqual(props('send_input').target, props('stop_session').target);
  assert.notStrictEqual(props('manage_settings').desktop_font, props('manage_settings').mobile_font);
  assert.deepEqual(Object.keys(props('send').message.properties), [
    'to', 'text', 'details', 'attachments', 'references', 'mentions', 'reply_to', 'task_id',
    'delivery_result_id', 'delivery_result_revision',
    'presentation', 'supersedes', 'correction_note', 'directed', 'quiet',
    'awaiting_reply', 'urgent', 'severity', 'surface_to_summon', 'close_prompts', 'end_turn', 'prompt',
  ]);
  assert.deepEqual(tools.find(tool => tool.name === 'send').inputSchema.required, ['message']);
  assert.equal(Object.hasOwn(tools.find(tool => tool.name === 'update_task').inputSchema, 'required'), false);
});

const valid = {
  find: { kind: 'room', scope: file, cursor: '' },
  read: { ref: file, revision: 1, limit: 100 },
  send: { to: room, text: 'ok', mentions: [bot, 'user'], references: [file], reply_to: event },
  save_file: { space: room, path: 'notes', content_or_source: { source: { kind: 'workspace', id: 'w' }, path: 'p' } },
  create_bot: { name: 'A', model: { mode: 'follow_connection', connection_id: 'c' }, role_id: roleIds[0] },
  configure_bot: { bot, revision: 0, avatar: { color: '#112233', image: null }, role_id: null },
  create_room: { members: [bot], opening_message: { text: 'hello', mentions: ['user'], references: [file] } },
  configure_room: { room, revision: 1, attached_workspaces: null, pin_add: [file], remove_members: [bot] },
  promote_focus: { room, revision: 1, title: 'Formal Group', add_members: [bot], attached_workspaces: null, shelf_policy: 'auto' },
  open_session: { engine: 'pi', input: { text: 'test' }, workspace: { kind: 'workspace', id: 'w' }, space: room },
  configure_session: { target: 's', work_summary: 'active' },
  update_task: { room, steps: [{ title: 'one' }], step_updates: [{ id: 'a', status: 'skipped' }], gate: null },
  send_input: { target: { kind: 'conversation', id: 'c' }, kind: 'next', input: null, control_version: 1 },
  stop_session: { target: 's', scope: 'target_and_owned_calls' },
  inspect_visual: { targets: [file], question: 'check layout', detail: 'high' },
  set_wakeup: { event_or_time: { kind: 'event', type: 'post', author: { kind: 'platform', id: 'platform' } } },
  configure_workspace: { id: 'w', path: 'p', write: false },
  record_memory: { room, topic: 'status', scope: 'room', replaces: 'old' },
  manage_settings: { action: 'set_model_routing', role_routing: { custom: {} }, search_routing: null, merge: true },
  manage_hub: { action: 'list_devices' },
  manage_update: { action: 'status', source: 'local', room, drain_timeout_ms: 0 },
  manage_webhooks: { action: 'logs', room, limit: 50, bot_id: bot, payload: { arbitrary: true } },
  manage_field: { action: 'post', room_id: room, origin_message_id: event, energy: -0.5, artifact_refs: [file] },
  web_search: { query: 'sample', source: 'x', max_results: 10 },
};

for (const [name, args] of Object.entries(valid)) {
  test(name + ' accepts platform arguments and rejects unknown fields before dispatch', () => {
    const before = structuredClone(args);
    assert.equal(validateTool(name, args), undefined);
    assert.deepEqual(args, before);
    invalid(name, { ...args, unsupported_field: 1 }, 'unknown field "unsupported_field"');
    invalid(name, [], 'arguments must be an object');
  });
}

test('validation reports required, nested and polymorphic errors at the first failing path', () => {
  invalid('open_session', { other: true }, 'missing required field "engine"');
  invalid('send', { message: { text: 'first' } }, 'unknown field "message"');
  invalid('send', { prompt: { questions: [{ id: 'q' }] } }, 'missing required field "prompt.questions[0].label"');
  invalid('send', { prompt: { questions: [{ id: 'q', label: 'L', mode: 'text', options: [{ id: 'a', label: 'A', recommended: 1 }] }] } },
    'prompt.questions[0].options[0].recommended must be a boolean');
  invalid('update_task', { step_updates: [{ title: 'x' }] }, 'missing required field "step_updates[0].id"');
  invalid('update_task', { gate: { locked: 1 } }, 'gate must be null');
  invalid('send_input', { ...valid.send_input, target: room },
    'target.kind expected one of [session, conversation], got "room"');
  invalid('manage_field', { action: 'post', evidence_refs: [{ kind: 'tool_result' }] },
    'missing required field "evidence_refs[0].id"');
  invalid('send', { text: 3, unknown: true }, 'text must be a string');
  invalid('send', { unknown: true, text: 3 }, 'unknown field "unknown"');
  invalid('find', Object.create({ kind: 'bot' }), 'missing required field "kind"');
  invalid('send', JSON.parse('{"__proto__": true}'), 'unknown field "__proto__"');
});

test('safe integer bounds, finite numbers and array length limits apply recursively', () => {
  invalid('web_search', { query: 'x', max_results: 11 }, 'max_results must be an integer >= 1 and <= 10');
  invalid('manage_settings', { action: 'get', desktop_zoom: 49 }, 'desktop_zoom must be an integer >= 50 and <= 160');
  invalid('manage_settings', { action: 'get', mobile_font: 160.5 }, 'mobile_font must be an integer >= 90 and <= 160');
  invalid('configure_room', { revision: Number.MAX_SAFE_INTEGER + 1 }, 'revision must be an integer >= 0');
  for (const energy of [NaN, Infinity, -Infinity, '2']) {
    invalid('manage_field', { action: 'post', energy }, 'energy must be a finite number');
  }
  invalid('create_room', { members: 'user' }, 'members must be an array');
  assert.equal(validateTool('create_room', { members: Array(1000).fill(bot) }), undefined);
  invalid('create_room', { members: Array(1001).fill(bot) }, 'members exceeds max length 1000');
});

test('settings keep distinct model guidance and runtime alternatives', () => {
  const advertised = props('manage_settings');
  assert.equal(advertised.env_slots.type, 'array');
  assert.match(advertised.role_routing.description, /fast_read/);
  for (const args of ['acp', ['acp', '--demo']]) {
    validateTool('manage_settings', {
      action: 'save_acp_engine', args, env_slots: args, enabled: null, context_window: null, connection_id: null,
      role_routing: { fast_read: { connection_id: 'c' } }, engine_routing: {}, search_routing: null,
    });
  }
  invalid('manage_settings', { action: 'get', args: 1 }, 'args must be an array');
  invalid('manage_settings', { action: 'get', role_routing: null }, 'role_routing must be an object');
  invalid('manage_settings', { action: 'get', force: 'false' }, 'force must be a boolean');
});

test('send flattens nested arguments without losing siblings or mutating prompt options', () => {
  const option = { id: 'o', label: 'yes', recommended: 'false' };
  const question = { id: 'q', label: 'Pick', mode: 'single', required: 'true', allow_custom: 'false', secret: 'false', options: [option] };
  const input = {
    text: 'old', to: room, mentions: '["user"]', references: JSON.stringify([file]), attachments: '["a"]',
    message: JSON.stringify({ text: 'new', awaiting_reply: 'true', end_turn: 'false' }),
    surface_to_summon: 'true', close_prompts: '["old"]',
    prompt: { kind: 'question', questions: [question], secret_target: '{"kind":"env"}' },
    prompt_response: '{"prompt_message_id":"earlier","answers":[]}',
  };
  const before = structuredClone(input);
  const result = convert('send', input);
  assert.deepEqual(input, before);
  assert.deepEqual(result, {
    text: 'new', to: room, mentions: ['user'], references: [file], attachments: ['a'], awaiting_reply: true,
    end_turn: false, surface_to_summon: true, close_prompts: ['old'],
    prompt: { kind: 'question', secret_target: { kind: 'env' }, questions: [
      { ...question, required: true, allow_custom: false, secret: false, options: [{ ...option, recommended: false }] },
    ] },
    prompt_response: { prompt_message_id: 'earlier', answers: [] },
  });
  assert.strictEqual(result.to, room);
  validateTool('send', result);
});

test('nested JSON parsing preserves plain strings, malformed data and non-object arguments', () => {
  const option = '{"id":"a","label":"A","recommended":"true"}';
  const question = JSON.stringify({ options: JSON.stringify([option, null]), required: 'True' });
  const prompt = JSON.stringify({ questions: JSON.stringify([question, 0]) });
  const result = convert('send', { message: { prompt }, mentions: '[bad', attachments: '[] ', references: 'plain' });
  assert.deepEqual(result, {
    prompt: { questions: [{ required: 'True', options: [{ id: 'a', label: 'A', recommended: true }, null] }, 0] },
    mentions: '[bad', attachments: [], references: 'plain',
  });
  assert.deepEqual(convert('send', { message: '{broken', prompt: '  ' }), { message: '{broken', prompt: '  ' });
  for (const name of ['send', 'update_task', 'record_memory']) {
    for (const value of [null, 0, [], 'raw']) assert.strictEqual(convert(name, value), value);
  }
});

test('task and memory adapters normalize only documented booleans and structured values', () => {
  const args = {
    gate: '{"kind":"user_approval","locked":"false"}', steps: '[{"title":"go"}]',
    step_updates: '[{"id":"step"}]', remove_step_ids: '["gone"]', replace_steps: 'true', clear: 'false',
  };
  const task = convert('update_task', args);
  assert.deepEqual(task, {
    gate: { kind: 'user_approval', locked: false }, steps: [{ title: 'go' }], step_updates: [{ id: 'step' }],
    remove_step_ids: ['gone'], replace_steps: true, clear: false,
  });
  assert.equal(args.clear, 'false');
  validateTool('update_task', task);
  assert.deepEqual(convert('update_task', { gate: null }), { gate: null });
  assert.deepEqual(convert('record_memory', { topic: 'x', remove: 'true' }), { topic: 'x', remove: true });
  assert.deepEqual(convert('record_memory', { remove: '1' }), { remove: '1' });
});

test('wakeup subscriptions merge with precedence and normalize recurring reminders', () => {
  const rule = { kind: 'recurring_time', at: 'time', interval_ms: 1000 };
  const input = { subscription: { id: 'a', revision: 3 }, revision: 0, event_or_time: rule };
  const out = convert('set_wakeup', input);
  assert.deepEqual(out, { revision: 3, id: 'a', event_or_time: { ...rule, kind: 'time' } });
  assert.equal(rule.kind, 'recurring_time');
  validateTool('set_wakeup', out);
  assert.deepEqual(convert('set_wakeup', { subscription: 'new', bot }), { bot });
  assert.deepEqual(convert('set_wakeup', { subscription: 'a', id: 'old' }), { id: 'a' });
  assert.deepEqual(convert('set_wakeup', { enabled: true }), { enabled: true });
  invalid('set_wakeup', { event_or_time: rule },
    'event_or_time.kind expected one of [room_base, event, time], got "recurring_time"');
});

test('identity and reference helpers preserve strict ids, null handling and collision-safe keys', () => {
  assert.ok(Object.isFrozen(platform.user));
  assert.deepEqual(identity('user'), platform.user);
  assert.notStrictEqual(identity('user'), platform.user);
  assert.deepEqual(identity({ ...bot, extra: true }), bot);
  assert.deepEqual(identity('b'), bot);
  assert.equal(identity('x'.repeat(256)).id.length, 256);
  for (const invalidIdentity of [room, null, '', 'x'.repeat(257), { kind: 'user', id: 'other' }]) {
    assert.throws(() => identity(invalidIdentity), { code: 'invalid_identity', status: 400 });
  }
  assert.equal(platform.sameIdentity(null, undefined), true);
  assert.equal(platform.sameRef(null, undefined), false);
  assert.equal(platform.sameRef(bot, { ...bot }), true);
  assert.equal(platform.sameIdentity(bot, room), false);
  assert.equal(idOf(room, 'room'), room.id);
  assert.equal(idOf('  id ', 'room'), '  id ');
  assert.equal(idOf('x'.repeat(512), 'bot').length, 512);
  for (const ref of [bot, { ...room, id: '' }, ' ', 'x'.repeat(513)]) {
    assert.throws(() => idOf(ref, 'room'), { code: 'invalid_ref', message: 'Expected a room reference' });
  }
  assert.equal(platform.keyOf('a', 'b', null), '["a","b",null]');
  assert.notEqual(platform.keyOf('a:b', 'c'), platform.keyOf('a', 'b:c'));
});

test('revision, rejection and cursor behavior preserve error codes, details and item references', () => {
  assert.equal(assertRevision(2, 2), undefined);
  assert.throws(() => assertRevision(2, '2'), {
    code: 'revision_conflict', status: 409, message: 'Current revision has changed', details: { revision: 2 },
  });
  assert.throws(() => assertRevision(8, 7, 'version'), { details: { version: 8 } });
  assert.throws(() => platform.reject('no', 'message', 422, { field: 1 }),
    { code: 'no', status: 422, message: 'message', details: { field: 1 } });
  const entries = [room, bot, event];
  const first = page(entries, '', 2);
  assert.deepEqual(first, { items: [room, bot], next_cursor: bot.id });
  assert.strictEqual(first.items[0], room);
  assert.deepEqual(page(entries, first.next_cursor), { items: [event], next_cursor: null });
  assert.deepEqual(page(entries, event.id), { items: [], next_cursor: null });
  assert.deepEqual(page([], null), { items: [], next_cursor: null });
  assert.throws(() => page(entries, 'missing'), { code: 'cursor_expired', status: 409 });
});
