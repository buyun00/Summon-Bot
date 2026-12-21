import assert from 'node:assert/strict';
import test from 'node:test';
import { page } from './web-page.mjs';

function control(value = '') {
  const handlers = {};
  return { value, addEventListener: (type, fn) => { handlers[type] = fn; }, fire: (type, event = {}) => handlers[type](event) };
}

function dialog(context) {
  const classes = new Set();
  const modal = {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
    classList: {
      add: name => classes.add(name), contains: name => classes.has(name),
      remove: (...names) => names.forEach(name => classes.delete(name)),
    },
  };
  const nodes = { '#modal': modal, '#modal-content': {} };
  modal.querySelector = nodes['#modal-content'].querySelector = context.document.querySelector = key => nodes[key] || null;
  return nodes;
}

// Minimal tree operations used by the actual keyed reconciler, including node identity and order.
function sidebarFixture(context) {
  const search = control();
  search.setAttribute = (name, value) => { search[name] = value; };
  function element(tag = '') {
    const children = [];
    return {
      children, style: {}, classList: { toggle() {} }, writes: 0,
      get firstElementChild() { return children[0]; },
      get nextElementSibling() { return this.parent.children[this.parent.children.indexOf(this) + 1]; },
      get isConnected() { return Boolean(this.parent); },
      get markup() { return (this.html || '') + children.map(child => child.markup).join(''); },
      set innerHTML(html) {
        this.writes++;
        this.html = html;
        if (tag === 'template') {
          const child = element();
          child.innerHTML = html;
          this.content = { firstElementChild: child };
        }
      },
      append(...items) { items.forEach(child => this.insertBefore(child, null)); },
      insertBefore(child, before) {
        child.remove();
        children.splice(before ? children.indexOf(before) : children.length, 0, child);
        child.parent = this;
      },
      remove() {
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      },
      replaceWith(next) { this.parent.insertBefore(next, this); this.remove(); },
      querySelector: key => key === '#room-search' ? search : null,
    };
  }
  const sidebar = element(), scroll = element(), controls = element(), strip = element(), shell = element();
  sidebar.querySelector = key => ({ '.contacts-scroll': scroll, '.sidebar-controls': controls, '.sidebar-node-strip': strip })[key];
  context.document.querySelector = key => ({ '#contact-sidebar': sidebar, '.app-shell': shell })[key];
  context.document.createElement = element;
  context.SummonModels = { sidebar: () => '<quota>' };
  return { sidebar, scroll, controls, strip, search };
}

test('sidebar preserves unchanged contacts and orders the hub, pins, other rooms and archive drawer', async () => {
  const { context, state, room, ui, act, events } = await page();
  const { sidebar, scroll, controls, strip } = sidebarFixture(context);
  context.SummonHub.renderNodeFilterBar = () => '<node>';
  state.rooms.push({ ...room, id: 'room-default-summon', name: 'Hub', pending_prompt: { kind: 'confirm' } },
    { ...room, id: 'room-default-bot-maintenance', name: 'System' });
  state.archivedRooms = [{ ...room, id: 'old', name: '<Archive>', archived_at: '2026-01-01' }];
  context.renderTopbar();
  const first = scroll.firstElementChild;
  context.renderTopbar();
  assert.equal(scroll.firstElementChild, first);
  assert.deepEqual([sidebar.writes, controls.writes, strip.writes], [1, 1, 1]);
  assert.match(first.markup, /待确认/);
  assert.equal(scroll.markup.match(/data-action="toggle-search"/g)?.length, 1);
  room.revision = 1;
  context.refresh = async () => {
    room.shelf_policy = 'pinned';
    context.renderTopbar();
  };
  await act('home-pin', { id: room.id, key: 'room:' + room.id });
  assert.deepEqual(events, [['/api/rooms/r%2F1/shelf-policy', 'PATCH', { shelf_policy: 'pinned', revision: 1 }, undefined]]);
  assert.match(scroll.children[1].markup, /pinned-tile/);
  assert.match(scroll.children[2].markup, /&lt;Archive&gt;/);
  assert.match(scroll.children[3].markup, /System/);
  ui.archiveDrawerOpen = true;
  context.renderTopbar();
  assert.equal(scroll.children.length, 3);
  assert.match(scroll.children[0].markup, /close-archive-assistant/);
  assert.match(scroll.children[1].markup, /id="room-search"/);
  assert.match(scroll.children[2].markup, /data-id="old"/);
  assert.doesNotMatch(scroll.markup, /pinned-tile/);
});

test('sidebar search spans archived rooms and keeps a focused input intact', async () => {
  const { context, state, room, ui } = await page();
  const { scroll, search } = sidebarFixture(context);
  state.archivedRooms = [{ ...room, id: 'old', name: 'Archive', archived_at: '2026-01-01' }];
  ui.searchOpen = true;
  ui.roomQuery = ' ARCH ';
  context.renderTopbar();
  const first = scroll.firstElementChild;
  assert.match(scroll.markup, /data-id="old"/);
  context.document.activeElement = search;
  search.value = 'composing';
  ui.roomQuery = 'team';
  context.renderTopbar();
  assert.equal(search.value, 'composing');
  assert.equal(scroll.firstElementChild, first);
  assert.match(scroll.markup, /Team/);
  assert.doesNotMatch(scroll.markup, /data-id="old"/);
  context.document.activeElement = null;
  context.renderTopbar();
  assert.equal(search.value, 'team');
});

test('general settings distinguish local and signed-in profiles, display controls and unsaved state', async () => {
  const { context, state, ui } = await page();
  state.userProfile = { displayName: '<local>' };
  let html = context.renderSettingsPanelBody('general');
  for (const value of ['&lt;local&gt;', 'open-account-login', 'data-action="refresh"', '正在读取…', 'display-zoom', 'display-font', 'preview-onboarding']) {
    assert.ok(html.includes(value), value);
  }
  context.SummonHub.state = { authenticated: true, user: { username: 'owner', displayName: 'Cloud' } };
  ui.streamConnected = ui.protocolReady = ui.hostProfileSaving = true;
  state.hostProfile = { loaded: true, content: '<note>' };
  html = context.renderSettingsPanelBody('general');
  assert.match(html, /@owner/);
  assert.match(html, /data-hub-action="logout"/);
  assert.match(html, /disabled>&lt;note&gt;/);
  assert.match(html, /disabled>保存中…/);
  assert.doesNotMatch(html, /data-action="refresh"/);
});

test('connection, models and update settings preserve node order, invite loading and workspace access', async () => {
  const { context, state, events } = await page();
  context.document.documentElement.dataset = { localInstance: 'true' };
  context.SummonDesktop = { openConnectionSettings() {} };
  context.SummonHub = {
    state: { activeNodeId: 'a', user: { role: 'admin' } },
    onlineNodes: () => [{ id: 'a', name: 'A', isLocal: true }, { id: 'b', name: 'B' }],
    loadInvites: () => events.push('invites'), renderHubSettingsSection: () => '<hub>',
  };
  context.SummonModels = { render: ({ embedded }) => embedded ? '<models>' : '' };
  state.workspaces = [{ id: 'one', name: '<dir>', path: 'path', write: false }, { id: 'two', revision: 0, write: true }];
  const connection = context.renderSettingsPanelBody('connection');
  assert.match(connection, /value="a" selected>A（本机）/);
  for (const value of ['<hub>', '本机正式实例', '&lt;dir&gt;', '只读', '可写', 'data-id="two"', 'open-secret-input']) {
    assert.ok(connection.includes(value), value);
  }
  assert.doesNotMatch(connection, /data-id="one"/);
  context.SummonHub.state.invitesLoaded = true;
  context.document.documentElement.dataset.localInstance = 'false';
  assert.match(context.renderSettingsPanelBody('connection'), /远程实例/);
  assert.deepEqual(events, ['invites']);
  assert.match(context.renderSettingsPanelBody('models'), /active-node.*<models>/);
  assert.match(context.renderSettingsPanelBody('updates'), /id="client-release-content"/);
  assert.equal(context.renderSettingsPanelBody('other'), context.renderSettingsPanelBody('updates'));
});

test('wakeup settings filter room defaults and carry quiet hours and pagination', async () => {
  const { context, state, ui } = await page();
  assert.match(context.renderSettingsPanelBody('wakeups'), /暂无定时或自定义订阅/);
  state.proactiveSettings = { implicit_proactive_enabled: false, quiet_hours: { enabled: false, start: '22:15', end: '06:45' } };
  state.wakeups = [{ id: 'base', rule: { kind: 'room_base' } }, { id: 'custom', rule: { kind: 'time', at: '2026-01-01' } }];
  ui.listPages = { wakeups: { next_cursor: 'p' } };
  const html = context.renderSettingsPanelBody('wakeups');
  assert.doesNotMatch(html, /data-id="base"|data-field-setting="(?:implicit_proactive_enabled|quiet_enabled)" checked/);
  for (const value of ['22:15', '06:45', 'data-id="custom"', 'more-list', 'open-field-panel']) assert.ok(html.includes(value), value);
});

test('diagnostics respect mandate state, escape entries, and refresh the open panel without scrolling', async () => {
  const { context, state, ui, room } = await page({ reply: { tensions: [], ideas: [], proactive_settings: { l4_shadow_enabled: true } } });
  const nodes = dialog(context);
  const body = nodes['.field-modal-body'] = { scrollTop: 27 };
  state.fieldOverview = {
    tensions: [{ id: 't', domain: 'external.watch', room_id: room.id, subject: '<subject>', contributions: ['x'] }],
    mandates: ['draft', 'active', 'paused', 'revoked'].map(status => ({ id: status, status, version: 3 })),
    ideas: [{ id: 'i', summary: '<idea>' }], recent_pulse: [{ tag: '<pulse>' }],
    wake_stats: { tripped: true },
  };
  ui.protocolReady = false;
  context.openFieldPanel();
  const html = nodes['#modal-content'].innerHTML;
  for (const value of ['冷却中', '外部追踪', '已协同 1 步', '&lt;subject&gt;', '&lt;idea&gt;', '&lt;pulse&gt;', 'jump-field-room']) {
    assert.ok(html.includes(value), value);
  }
  assert.deepEqual([...html.matchAll(/data-id="(\w+)" data-version="3" data-mandate-action="(\w+)"/g)].map(m => m.slice(1)), [
    ['draft', 'confirm'], ['draft', 'revoke'], ['active', 'pause'], ['active', 'revoke'], ['paused', 'resume'], ['paused', 'revoke'],
  ]);
  ui.protocolReady = true;
  await context.loadFieldOverview();
  assert.equal(body.scrollTop, 27);
  assert.match(body.innerHTML, /data-action="toggle-l4-shadow" data-enabled="0"/);
  assert.match(body.innerHTML, /当前没有活跃/);
  assert.doesNotMatch(body.innerHTML, /未决建议记录|脱敏跨群状态信号/);
});

async function profile(signedIn = false) {
  const { context, ui, state, events } = await page();
  const nodes = dialog(context);
  const form = nodes['#profile-editor-form'] = { elements: { displayName: control(' Ada ') } };
  const save = nodes['#profile-editor-save'] = {};
  const stage = nodes['#profile-crop-stage'] = { ...control(), setPointerCapture: id => events.push(['capture', id]) };
  const clear = nodes['#profile-avatar-clear'] = control();
  const file = nodes['#profile-avatar-file'] = control();
  const zoom = nodes['#profile-zoom-range'] = control('1');
  const draws = [];
  const canvas = {
    getContext: () => ({ clearRect() {}, fillRect() {}, fillText() {}, drawImage: (_, ...args) => draws.push(args) }),
    toDataURL(type, quality) { events.push([this.width, this.height, type, quality]); return 'data:mock'; },
  };
  nodes['#profile-crop-canvas'] = canvas;
  context.document.createElement = () => canvas;
  context.Image = class { width = 400; height = 200; set src(value) { this.onload(); } };
  context.FileReader = class { readAsDataURL(file) { this.result = file; this.onload(); } };
  context.refreshOpenSettingsBody = () => events.push('settings');
  if (signedIn) context.SummonHub = {
    state: { authenticated: true, user: { username: 'Before', avatarUrl: 'mock' } },
    updateProfile: name => events.push(['cloud', name]), clearAvatar: () => events.push('clear'),
  };
  context.openUserProfileModal();
  return { context, ui, state, events, draws, stage, save, clear, file, zoom, modal: nodes['#modal'],
    name: form.elements.displayName, submit: () => form.onsubmit({ preventDefault() {} }) };
}

test('local profile saves name and clamped avatar geometry before closing', async () => {
  const { events, draws, stage, save, file, zoom, submit, modal } = await profile();
  assert.equal(modal.open, true);
  file.files = ['image'];
  file.fire('change');
  zoom.value = '2';
  zoom.fire('input');
  stage.fire('pointerdown', { pointerId: 7, clientX: 0, clientY: 0 });
  stage.fire('pointermove', { clientX: 999, clientY: -999 });
  stage.fire('pointerup');
  assert.deepEqual(draws.at(-1), [0, -200, 800, 400]);
  await submit();
  assert.deepEqual(draws.at(-1), [0, -512, 2048, 1024]);
  assert.deepEqual(events, [['capture', 7], ['/api/user-profile', 'PUT', { displayName: 'Ada' }],
    [512, 512, 'image/jpeg', 0.92], ['/api/user-profile/avatar', 'PUT', { dataUrl: 'data:mock' }],
    'render', 'settings', '资料已保存']);
  assert.equal(modal.open, false);
  assert.equal(save.disabled, false);
});

test('cloud profiles ignore dragging an existing avatar and clear it before refreshing', async () => {
  const { stage, events, clear, submit } = await profile(true);
  stage.fire('pointerdown', { pointerId: 2 });
  clear.fire('click');
  await submit();
  assert.deepEqual(events, [['cloud', 'Ada'], 'clear', ['/api/user-profile'], 'render', 'settings', '资料已保存并同步到云端']);
});

test('invalid, duplicate and failed profile saves keep the editor usable', async () => {
  const { context, ui, events, name, save, modal, submit } = await profile();
  name.value = ' ';
  await submit();
  name.value = 'Ada';
  let reject;
  context.api = () => new Promise((_, fail) => { reject = fail; });
  const pending = submit();
  assert.equal(save.disabled, true);
  await submit();
  reject(new Error('请求失败'));
  await pending;
  assert.deepEqual(events, ['名字需要 1–24 个字', '请求失败']);
  assert.equal(modal.open, true);
  assert.equal(ui.userProfileSaving, false);
  assert.equal(save.disabled, false);
});

test('bot editor preserves missing bindings and serializes only changed overrides', async () => {
  const { context, dialogs, events } = await page({ reply: { connections: [{ id: 'c', model: 'one', thinkingLevels: ['low'] }] } });
  const fields = { model_mode: control('none'), connection_id: control('c'), model_id: control('one'), thinking_level: control('') };
  const advanced = {}, connection = {}, choices = [];
  const list = { replaceChildren: (...items) => choices.push(items.map(item => item.value)) };
  const form = { elements: fields, querySelector: () => list, querySelectorAll: selector => [selector === '[data-model-conn]' ? connection : advanced] };
  context.document.querySelector = key => key === '#modal-form' ? form : null;
  context.SummonModels = { thinkingChoices: levels => levels || ['off'] };
  context.Option = class { constructor(label, value) { this.value = value; } };
  const bot = { id: 'a/b', name: '<name>', revision: 3, role_id: 'legacy', model: { mode: 'follow_connection', connection_id: 'old' } };
  await context.openBotEdit(bot);
  const { content, save } = dialogs[0];
  assert.match(content, /old · 当前绑定/);
  assert.match(content, /value="legacy" selected/);
  assert.match(content, /&lt;name&gt;/);
  assert.ok(advanced.hidden && connection.hidden);
  fields.model_mode.value = 'custom';
  fields.model_mode.fire('change');
  assert.ok(!advanced.hidden && !connection.hidden);
  fields.model_id.value = 'different';
  fields.model_id.fire('input');
  assert.deepEqual(choices, [['low'], ['off']]);
  const values = { name: ' Ada ', instructions: ' example ', public_duty: '', role_id: 'legacy', model_mode: 'follow_connection',
    connection_id: 'old', model_id: '', thinking_level: '', fast_connection_id: '', fast_model_id: '', fast_thinking_level: '',
    pi_connection_id: '', pi_model_id: '', pi_thinking_level: '' };
  const data = { get: name => values[name] };
  await save(data);
  values.model_mode = 'custom';
  values.connection_id = '';
  await assert.rejects(save(data), /请选择一个模型连接/);
  Object.assign(values, { connection_id: 'c', role_id: '', fast_model_id: ' two ', pi_thinking_level: ' high ', public_duty: ' help ' });
  await save(data);
  const change = { revision: 3, name: 'Ada', instructions: ' example ' };
  assert.deepEqual(events, [['/api/model-settings'], ['/api/bots/a%2Fb', 'PATCH', change], ['/api/bots/a%2Fb', 'PATCH', {
    ...change, public_duty: 'help', role_id: null, model: { mode: 'custom', connection_id: 'c', thinking_level: null,
      purposes: { fast_read: { id: 'two' }, pi_session: { thinking_level: 'high' } } },
  }]]);
});
