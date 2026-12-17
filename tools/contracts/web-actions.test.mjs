import assert from 'node:assert/strict';
import test from 'node:test';
import { page } from './web-page.mjs';

test('page wiring installs submit, desktop update and visibility handlers once per page', async () => {
  const { context, listeners, ui } = await page();
  for (const type of ['submit', 'summon-desktop-update', 'paste', 'hashchange']) assert.equal(listeners.get(type).length, 1, type);
  assert.ok(listeners.get('visibilitychange').length);
  listeners.get('summon-desktop-update')[0]({ detail: { status: 'checking' } });
  assert.equal(ui.desktopUpdate.status, 'checking');
  assert.equal(typeof context.SummonOpenSettings, 'function');
  assert.match(context.SummonPageNav('usage'), /Token 用量/);
});

test('unknown operations and object property names never dispatch', async () => {
  const { act, events } = await page();
  for (const key of ['unknown', 'constructor', 'toString', '__proto__']) assert.equal(await act(key), undefined);
  assert.deepEqual(events, []);
});

test('model, usage and secret input integrations keep their own argument shapes', async () => {
  const { context, act } = await page();
  context.SummonUsage = { act: (name, element, api, render) => [name, typeof api, typeof render] };
  context.SummonModels = { act: (name, element, { api, render, toast }) => [name, typeof api, typeof render, typeof toast] };
  context.SummonSecretInput = { openStandalone: data => structuredClone(data) };
  assert.deepEqual(await act('usage-next'), ['usage-next', 'function', 'function']);
  assert.deepEqual(await act('models-refresh'), ['models-refresh', 'function', 'function', 'function']);
  assert.deepEqual(await act('open-secret-input', { envNames: ' A, B , ' }), { tab: 'env', envNames: ['A', 'B'] });
});

test('settings constrain display values per screen and keep local profile names escaped', async () => {
  const { context, state } = await page();
  const normalized = context.normalizeDisplayPreferences({ desktop: { zoom: 20, font: 192 }, mobile: { zoom: 119.6 } });
  assert.deepEqual(structuredClone(normalized), { desktop: { zoom: 50, font: 160 }, mobile: { zoom: 120, font: 100 } });
  state.userProfile = { name: 'A<B' };
  assert.match(context.renderSettingsPanelBody('general'), /显示|主题/);
  assert.doesNotMatch(context.renderSettingsPanelBody('general'), /A<B/);
});

test('pinning and unpinning a conversation persist the same entry key', async () => {
  const { act, storage } = await page();
  const keys = () => JSON.parse(storage.get('summon:homeOrg:v1')).pinnedKeys;
  await act('home-pin', { key: 'node/room' });
  assert.deepEqual(keys(), ['node/room']);
  await act('home-pin', { key: 'node/room' });
  assert.deepEqual(keys(), []);
});

for (const [action, menu] of [['toggle-apps', 'apps'], ['toggle-chat-menu', 'chat-menu'],
  ['toggle-draft-workspace', 'draft-workspace'], ['toggle-attach-menu', 'attach']]) {
  test(action + ' toggles only its own menu', async () => {
    const { ui, act, events } = await page();
    await act(action);
    assert.equal(ui.menu, menu);
    await act(action);
    assert.equal(ui.menu, null);
    assert.deepEqual(events, ['render', 'render']);
  });
}

test('room detail navigation resets the avatar editor and reloads between renders', async () => {
  const { ui, act, events } = await page();
  ui.avatarEditing = true;
  await act('detail-tab', { tab: 'members' });
  assert.equal(ui.detailTab, 'members');
  assert.equal(ui.avatarEditing, false);
  assert.deepEqual(events, ['render', 'reload', 'render']);
});

test('draft workspace, room task anchor and replies are scoped to the selected room', async () => {
  const { ui, act, key, room } = await page();
  const k = key(room.id);
  await act('select-draft-workspace', { id: 'project' });
  await act('select-draft-workspace', { id: 'second' });
  assert.deepEqual([...ui.draftWorkspaceIds], ['project', 'second']);
  await act('select-draft-workspace', { id: 'project' });
  assert.deepEqual([...ui.draftWorkspaceIds], ['second']);
  await act('clear-draft-workspace');
  assert.deepEqual([...ui.draftWorkspaceIds], []);
  ui.messages = [{ id: 'm', senderId: 'a', content: 'source' }];
  await act('reply-message', { id: 'm', room: 'foreign' });
  assert.equal(ui.draftReplies[k], undefined);
  await act('reply-message', { id: 'm', room: room.id });
  assert.equal(ui.draftReplies[k].content, 'source');
  await act('cancel-reply');
  assert.equal(ui.draftReplies[k], undefined);
  ui.roomTasks = [{ id: 't', title: 'Goal' }];
  await act('anchor-task-reply', { taskId: 't' });
  assert.deepEqual(structuredClone(ui.draftTaskByRoom[k]), { id: 't', title: 'Goal' });
  await act('cancel-task-anchor');
  assert.equal(ui.draftTaskByRoom[k], undefined);
});

test('workspace references are removed by path and workspace, without removing a namesake', async () => {
  const { ui, act, key, room } = await page();
  const k = key(room.id);
  ui.draftReferences[k] = ['w', 'v'].map(workspace_id => ({ kind: 'workspace_file', workspace_id, path: 'a b' }));
  await act('remove-reference', { kind: 'workspace_file', workspaceId: 'w', path: 'a b' });
  assert.deepEqual(ui.draftReferences[k].map(x => x.workspace_id), ['v']);
});

test('approval sends both revisions to the encoded room and applies the response before rendering', async () => {
  const reply = { work_state: { stop_epoch: 7, tasks: [{ id: 't/1' }], summary: { visible: true } } };
  const { act, ui, events } = await page({ reply });
  ui.workMenuOpen = true;
  await act('approve-room-gate', { gateId: 'g', taskId: 't/1', goalRevision: '2', taskRevision: '8' });
  assert.deepEqual(events, [['/api/rooms/r%2F1/tasks/t%2F1', 'POST',
    { action: 'approve_gate', gate_id: 'g', goal_revision: 2, revision: 8 }], '已继续下一阶段', 'render']);
  assert.equal(ui.roomTasks[0].id, 't/1');
  assert.equal(ui.workMenuOpen, false);
});

test('task cycling skips cancelled work, wraps both ways and hides a closed execution drawer', async () => {
  const { act, context, ui, room } = await page();
  ui.roomTasks = [{ id: 'a', title: 'First', status: 'active' }, { id: 'b', status: 'cancelled' },
    { id: 'c', status: 'waiting', title: 'Other', waiting_reason: 'choose' }];
  assert.equal(context.renderRoomExecutionDrawer(room, []), '');
  await act('prev-room-task');
  assert.equal(context.selectedRoomTask(room).id, 'c');
  await act('next-room-task');
  assert.equal(context.selectedRoomTask(room).id, 'a');
  await act('toggle-room-executions');
  const html = context.renderRoomExecutionDrawer(room, []);
  assert.match(html, /First/);
  assert.match(html, /Other/);
  await act('close-room-executions');
  assert.equal(ui.openRoomExecution, null);
});

test('diagnostic action forwards the revision and always re-enables the original element', async () => {
  const { context, events } = await page();
  const button = { dataset: { id: 'i/1', revision: '7' } };
  await context.act('dismiss-field-tension', button);
  assert.deepEqual(events[0], ['/api/field/tensions/i%2F1/dismiss', 'POST', { revision: 7, reason: '用户已取消关注' }]);
  assert.equal(button.disabled, false);
  context.api = async () => { throw new Error('no access'); };
  await context.act('dismiss-field-tension', button);
  assert.equal(events.at(-1), 'no access');
  assert.equal(button.disabled, false);
});

test('saving proactive preferences propagates the returned settings to both open views', async () => {
  const reply = { quiet_hours: { enabled: false } };
  const { state, context, ui, events } = await page({ reply });
  ui.summonDetail = {};
  state.fieldOverview = {};
  await context.saveProactiveSettingsPatch({ enabled: false });
  assert.deepEqual(events[0], ['/api/proactive-settings', 'PUT', { enabled: false }]);
  assert.equal(state.fieldOverview.proactive_settings, reply);
  assert.equal(ui.summonDetail.proactive_settings, reply);
});

test('a prompt keeps multi-select order, optional fields and select-all toggling', async () => {
  const { act, ui, context } = await page();
  const prompt = { questions: [{ id: 'q', options: [{ id: 'a' }, { id: 'b' }] }, { id: 'note', required: false }] };
  ui.messages = [{ id: 'm', prompt }];
  const data = { msgId: 'm', qid: 'q', mode: 'multi' };
  for (const optId of ['a', 'b', 'a']) await act('prompt-toggle', { ...data, optId });
  const draft = ui.promptDrafts.get('m');
  assert.deepEqual([...draft.q.selected], ['b']);
  assert.equal(context.isPromptReady(prompt, draft), true);
  await act('prompt-select-all', data);
  assert.deepEqual([...draft.q.selected], ['a', 'b']);
  await act('prompt-select-all', data);
  assert.equal(context.isPromptReady(prompt, draft), false);
  assert.equal(context.isPromptReady({ questions: [{ id: 'q', mode: 'text' }] }, { q: { custom: ' ' } }), false);
});

test('prompt docking and masking do not consume answers', async () => {
  const { act, ui } = await page();
  await act('prompt-dock-toggle-form', { dockKey: 'd' });
  assert.equal(ui.expandedPromptDocks.has('d'), true);
  await act('prompt-dock-collapse', { dockKey: 'd' });
  assert.equal(ui.collapsedPromptDocks.has('d'), true);
  assert.equal(ui.expandedPromptDocks.has('d'), false);
  await act('prompt-dock-expand', { dockKey: 'd' });
  assert.equal(ui.collapsedPromptDocks.has('d'), false);
  await act('exec-prompt-toggle-secret', { execKey: 'e', question: '密码' });
  assert.equal(ui.execPromptMasked.get('e'), false);
  assert.equal(ui.execPromptDrafts.size, 0);
});

test('clock labels keep hour and minute thresholds and do not show negative time', async () => {
  const { context } = await page();
  assert.equal(context.formatElapsedClock(3661000), '1:01:01');
  assert.equal(context.formatElapsedClock(-1), '00:00');
  assert.equal(context.formatQuietDuration(61000), '1 分 1 秒');
});
