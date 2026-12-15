import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext, Script } from 'node:vm';

const frontend = new URL('../../web/frontend/', import.meta.url);
const html = readFileSync(new URL('index.html', frontend), 'utf8');
const scripts = Array.from(html.matchAll(/<script defer src="\/((?:app|webhooks)\.js)"/g), ([, name]) => {
  const filename = fileURLToPath(new URL(name, frontend));
  return new Script(readFileSync(filename, 'utf8'), { filename });
});
const base = '/api/rooms/r%2F1/webhooks';
const path = base + '/id%252F2';

// Run the actual deferred scripts in order. Pause startup at Hub initialization, before any I/O.
function page({ reply = {}, enabled = true } = {}) {
  const context = createContext({
    location: { origin: 'https://app.invalid', hash: '' }, navigator: {},
    document: {
      hidden: true, addEventListener() {}, querySelectorAll: () => [],
      querySelector: selector => selector === '#modal' ? { addEventListener() {} } : null,
      documentElement: { style: { setProperty() {} }, classList: { toggle() {}, contains: () => false } },
    },
    addEventListener() {}, setInterval() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    SummonHub: { init: () => new Promise(() => {}) },
  });
  context.window = context;
  for (const script of scripts) script.runInContext(context);
  const { ui, state } = runInContext('({ ui, state })', context);
  const room = { id: 'r/1', name: 'Team', members: ['user'] };
  const item = { id: 'id%2F2', short_id: 'short01', name: '<CI>', enabled, mode: 'event', short_path: '/h/short01' };
  state.rooms = [room];
  ui.roomId = room.id;
  ui.roomWebhooks = [item];
  const events = [], dialogs = [], timers = [];
  const act = (action, data = {}) => context.act(action, { dataset: { id: item.id, ...data } });
  Object.assign(context, {
    api: async (...args) => { events.push(structuredClone(args)); return reply; },
    toast: text => events.push(text),
    loadCurrent: async () => { events.push('reload'); },
    render: () => { events.push('render'); },
    openModal: (title, description, content, save, label) => { dialogs.push({ title, description, content, save, label }); },
    setTimeout: (fn, ms) => { events.push(ms); timers.push(fn); },
  });
  return { act, ui, state, room, item, events, dialogs, timers, context };
}

test('creation normalizes fields, reloads and displays the returned token after confirmation', async () => {
  const reply = { token: 'sample<1>', hub_url: 'https://hub.invalid/h/1', ingest_path: '/local', webhook: { name: 'Deploy' } };
  const { act, state, room, events, dialogs, timers } = page({ reply });
  state.bots = [{ id: 'one', name: '<Bot>' }];
  room.members.push('one', 'missing');
  room.lead_bot_id = 'one';
  await act('add-webhook');
  assert.deepEqual(events, []);
  assert.match(dialogs[0].content, /value="one" selected>&lt;Bot&gt;/);
  assert.doesNotMatch(dialogs[0].content, /value="(?:user|missing)"/);
  assert.match(dialogs[0].content, /name="push_apns" checked/);
  await dialogs[0].save(new URLSearchParams({ name: ' Deploy ', bot_id: 'one', push_apns: 'on', instructions: ' ship ' }));
  assert.deepEqual(events, [[base, 'POST', { name: 'Deploy', mode: 'notify', bot_id: 'one', push_apns: true, instructions: 'ship' }], 'reload', 'render', 60]);
  assert.equal(dialogs.length, 1);
  timers[0]();
  assert.match(dialogs[1].content, /sample&lt;1&gt;/);
  assert.ok(dialogs[1].content.includes(reply.hub_url));
  assert.ok(dialogs[1].content.includes('https://app.invalid/local'));
});

test('edit preserves the existing mode, explicitly clears the bot and handles an unchecked option', async () => {
  const { act, item, events, dialogs } = page();
  item.push_apns = false;
  item.bot_id = null;
  item.token_preview = 'masked<1>';
  item.instructions = '<note>';
  await act('edit-webhook');
  assert.match(dialogs[0].content, /https:\/\/app\.invalid\/h\/short01/);
  assert.match(dialogs[0].content, /masked&lt;1&gt;/);
  assert.match(dialogs[0].content, /&lt;note&gt;/);
  assert.doesNotMatch(dialogs[0].content, /name="push_apns" checked/);
  await dialogs[0].save(new URLSearchParams({ name: ' Check ' }));
  assert.deepEqual(events, [[path, 'PATCH', { name: 'Check', mode: 'event', bot_id: null, push_apns: false, instructions: '' }], '已保存 Webhook 配置', 'reload', 'render']);
});

test('token rotation waits for confirmation and uses the response short path', async () => {
  const { act, dialogs, timers, events } = page({ reply: { token: 'demo', webhook: { short_path: '/h/new' } } });
  await act('rotate-webhook-token');
  assert.deepEqual(events, []);
  assert.equal(dialogs[0].label, '确认轮换');
  await dialogs[0].save();
  assert.deepEqual(events, [[path, 'PATCH', { rotate: true }], 'reload', 'render', 60]);
  timers[0]();
  assert.equal(dialogs[1].title, 'Token 已轮换（仅显示一次）');
  assert.match(dialogs[1].content, /https:\/\/app\.invalid\/h\/new/);
});

test('rotation uses the supplied example and skips the dialog when the response omits the token', async () => {
  const reply = { token: 'demo', ingest_path: '/ingest', curl_example: 'curl <url>' };
  const { act, dialogs, timers, events } = page({ reply });
  await act('rotate-webhook-token');
  await dialogs[0].save();
  timers.shift()();
  assert.match(dialogs[1].content, /https:\/\/app\.invalid\/ingest/);
  assert.match(dialogs[1].content, /curl &lt;url&gt;/);
  await dialogs[1].save();
  delete reply.token;
  await act('rotate-webhook-token');
  await dialogs[2].save();
  assert.equal(timers.length, 0);
  assert.deepEqual(events.slice(4), [[path, 'PATCH', { rotate: true }], 'reload', 'render']);
});

test('delete waits for confirmation and only reloads after success', async () => {
  const { act, dialogs, events } = page();
  await act('delete-webhook');
  assert.deepEqual(events, []);
  assert.equal(dialogs[0].label, '确认删除');
  await dialogs[0].save();
  assert.deepEqual(events, [[path, 'DELETE', {}], '已删除 Webhook', 'reload']);
});

for (const [mode, notice] of [['event', '已发送测试事件，等待 Bot 处理'], ['notify', '已发送测试通知到本群']]) {
  test('test-webhook uses the button room and reports ' + mode, async () => {
    const { act, ui, events } = page({ reply: { mode } });
    ui.roomId = 'other';
    await act('test-webhook', { room: 'r/1' });
    assert.deepEqual(events, [[path + '/test', 'POST', {}], notice, 'reload', 'render']);
  });
}

test('enable and disable use the displayed state, with no false success on failure', async () => {
  for (const enabled of [true, false]) {
    const { act, events } = page({ enabled });
    await act('toggle-webhook');
    assert.deepEqual(events, [[path, 'PATCH', { enabled: !enabled }], enabled ? 'Webhook 已停用' : 'Webhook 已启用', 'reload', 'render']);
  }
  const { act, events, context } = page();
  const failure = new Error('unavailable');
  context.api = async () => { throw failure; };
  await assert.rejects(act('toggle-webhook'), error => error === failure);
  assert.deepEqual(events, []);
});

test('logs use the 20-entry endpoint and escape untrusted text', async () => {
  const reply = { items: [
    { source: 'test', status: 'ok', preview: '<preview>' },
    { source: 'hub_replay', status: 'deduplicated', queued_at: '2025-01-01' },
    { status: 'error', http_status: 403, error_message: '<disabled>' },
    { source: 'custom', error_code: 'not_ready' },
  ] };
  const { act, dialogs, events } = page({ reply });
  await act('webhook-logs');
  assert.deepEqual(events, [[path + '/logs?limit=20']]);
  for (const text of ['测试', '成功', '已去重', '中枢补推', '离线暂存', '失败（403）', '失败（not_ready）', '&lt;disabled&gt;', '&lt;preview&gt;']) {
    assert.ok(dialogs[0].content.includes(text), text);
  }
  await dialogs[0].save();
  assert.equal(events.length, 1);
  reply.items = null;
  await act('webhook-logs');
  assert.match(dialogs[1].content, /暂无触发记录/);
});

test('copy prefers an explicit URL, falls back to the local path and tolerates clipboard rejection', async () => {
  const { act, context, events } = page();
  context.navigator.clipboard = { writeText: async url => { events.push(url); } };
  await act('copy-webhook-url', { url: 'https://hub.invalid/h/1', path: '/local' });
  context.navigator.clipboard = { writeText: async () => { throw new Error('denied'); } };
  await act('copy-webhook-url', { path: '/local' });
  await act('copy-webhook-url');
  assert.deepEqual(events, ['https://hub.invalid/h/1', '已复制钩子地址', 'https://app.invalid/local']);
});

test('missing selection and archived form targets make no requests or dialogs', async () => {
  const { act, room, ui, events, dialogs } = page();
  room.archived_at = '2025-01-01';
  await act('add-webhook');
  await act('edit-webhook');
  await act('add-webhook', { room: 'missing' });
  for (const action of ['edit-webhook', 'test-webhook', 'toggle-webhook', 'delete-webhook', 'rotate-webhook-token', 'webhook-logs']) {
    await act(action, { id: 'missing' });
    await act(action, { room: undefined, id: undefined });
  }
  ui.roomId = null;
  await act('delete-webhook');
  ui.roomWebhooks = undefined;
  await act('test-webhook', { room: room.id });
  assert.deepEqual(events, []);
  assert.deepEqual(dialogs, []);
});

test('room and hub panels choose the right links and available actions', async () => {
  const { act, room, item, events, context } = page();
  const hub = { ...room, id: 'room-default-summon' };
  assert.doesNotMatch(context.renderDetailPanel(hub), /data-action="add-webhook"/);
  item.hub_url = 'https://hub.invalid/h/1';
  const panel = context.renderDetailPanel(room);
  assert.match(panel, /&lt;CI&gt;/);
  assert.match(panel, /data-url="https:\/\/hub\.invalid\/h\/1"/);
  for (const action of ['add-webhook', 'edit-webhook', 'test-webhook', 'toggle-webhook', 'rotate-webhook-token', 'webhook-logs', 'copy-webhook-url', 'delete-webhook']) {
    assert.ok(panel.includes('data-action="' + action + '"'), action);
  }
  await act('toggle-hub-webhooks');
  assert.deepEqual(events, ['render', 'reload', 'render']);
  const drawer = context.renderDetailPanel(hub);
  assert.match(drawer, /data-action="test-webhook" data-room="room-default-summon"/);
  assert.doesNotMatch(drawer, /data-action="(?:edit-webhook|toggle-webhook|webhook-logs|rotate-webhook-token)"/);
  delete item.hub_url;
  delete item.short_path;
  item.ingest_path = '/ingest';
  assert.match(context.renderDetailPanel(room), /data-url="https:\/\/app\.invalid\/ingest"/);
});

test('incomplete and disabled hooks keep their room metadata without fabricating a URL', () => {
  const { room, item, ui, context } = page({ enabled: false });
  delete item.short_path;
  Object.assign(item, { mode: 'notify', bot_id: 'owner', last_triggered_at: '2025-01-01', trigger_count: 3 });
  const panel = context.renderDetailPanel(room);
  assert.match(panel, /静默通知/);
  assert.match(panel, /已停用 · owner · 触发 3 次 · 最近/);
  assert.doesNotMatch(panel, /webhook-card-url/);
  ui.hubShowWebhooks = true;
  const drawer = context.renderDetailPanel({ ...room, id: 'room-default-summon' });
  assert.match(drawer, /通知卡/);
  assert.match(drawer, /已停用 · 触发 3 次<\/small>/);
  ui.roomWebhooks = undefined;
  assert.match(context.renderDetailPanel(room), /暂无外部入站 Webhook/);
});
