import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
const noop = () => {};

const listeners = {};
globalThis.document = {
  addEventListener(name, fn) { listeners[name] = fn; },
  querySelector: () => null, querySelectorAll: () => [],
};
globalThis.SummonModelIcons = { svg: () => '<svg/>' };
const timers = [];
globalThis.setInterval = (fn, period) => timers.push({ fn, period });

await import('../../web/frontend/models.js');
const models = globalThis.SummonModels;
const calls = [];
const data = { presets: [], connections: [], tanks: [] };
const api = async (...args) => {
  calls.push(args);
  if (args[0] === '/api/engines') throw Error('engine list unavailable');
  if (args[0] === '/api/host-experience') return { content: 'my notes' };
  return data;
};
const hooks = { api, toast: noop, refresh: noop, render: noop };
const ui = { esc: x => String(x ?? ''), icon: () => '' };

test('settings render before loading and preserve custom thinking levels without duplicates', () => {
  assert.match(models.render({ ...ui, embedded: true }), /models-embedded/);
  assert.deepEqual(models.thinkingChoices(['low', 'low', 'off'], 'high'), ['off', 'low', 'high']);
  assert.equal(models.sidebar(ui), '');
});

test('usage polling starts once, concurrent loads share requests and optional errors are tolerated', async () => {
  await Promise.all([models.load(api, noop, noop, noop), models.load(api, noop, noop, noop)]);
  await models.load(api, noop, noop, noop);
  assert.deepEqual(calls.splice(0), [
    ['/api/model-settings/usage', 'POST', { force: false }], ['/api/model-settings'],
    ['/api/engines'], ['/api/host-experience'],
  ]);
  assert.deepEqual(timers.map(t => t.period), [60000]);
  assert.equal(models.current(), data);
  assert.match(models.render(ui), /my notes/);
  await models.reload(api, noop, noop, noop);
  assert.deepEqual(calls.splice(0).map(c => c[0]), ['/api/model-settings', '/api/engines', '/api/host-experience']);
});

test('sidebar honors explicit slots, hidden alerts, quota details and close', async () => {
  const tanks = ['first', 'second', 'third'].map(id => ({ id, name: id, shortLabel: id, alert: id === 'first' }));
  models.sync({ tanks, sidebarSlots: [{ tankId: 'third' }, { tankId: 'second' }] });
  const closed = models.sidebar(ui);
  assert.match(closed, /quota-more-badge is-low[^>]*>\+1/);
  assert.ok(closed.indexOf('third') >= 0 && closed.indexOf('third') < closed.indexOf('second'));
  await models.act('models-quota', { dataset: { id: 'third' } }, hooks);
  assert.match(models.sidebar(ui), /model-quota-popover/);
  await models.act('models-quota-close', {}, hooks);
  assert.equal(models.sidebar(ui), closed);
});

test('active selection, clearing and removal preserve API payloads and refresh ordering', async () => {
  const el = { dataset: { id: 'a/b' } };
  calls.length = 0;
  for (const action of ['models-activate', 'models-deactivate', 'models-remove']) {
    await models.act(action, el, { ...hooks, refresh: () => calls.push(['refresh']) });
  }
  assert.deepEqual(calls, [
    ['/api/model-settings/active', 'POST', { id: 'a/b' }], ['refresh'],
    ['/api/model-settings/active', 'POST', { id: null }], ['refresh'],
    ['/api/model-settings/connections/a%2Fb', 'DELETE', {}], ['refresh'],
  ]);
});

test('an engine toggle refreshes both sources after the write and recovers from a failed request', async () => {
  const events = [];
  let fail = true;
  const provided = {
    ...hooks, toast: (...args) => events.push(args), refresh: () => events.push('refresh'),
    api: async (...args) => {
      events.push(args);
      if (fail) throw Error('offline');
      if (args[1] === 'PATCH') return { enabled: true, name: 'helper' };
      return args[0] === '/api/engines' ? { items: [] } : data;
    },
  };
  const el = { dataset: { id: 'a/b', enabled: '1' } };
  await models.act('models-engine-toggle', el, provided);
  fail = false;
  await models.act('models-engine-toggle', el, provided);
  const write = ['/api/engines/a%2Fb', 'PATCH', { enabled: true }];
  assert.deepEqual(events, [write, ['offline', true], write, ['/api/model-settings'], ['/api/engines'],
    ['已启用「helper」'], 'refresh']);
});

test('a pending connectivity test rejects duplicate clicks and surfaces unsupported vision', async () => {
  const deferred = Promise.withResolvers();
  const events = [];
  const provided = { ...hooks, toast: (...args) => events.push(args), api: async (...args) => {
    events.push(args);
    return args[1] === 'POST' ? deferred.promise : data;
  } };
  const el = { dataset: { id: 'x/y' } };
  const first = models.act('models-test', el, provided);
  await models.act('models-test', el, provided);
  deferred.resolve({ latencyMs: 5, vision: { status: 'unsupported' } });
  await first;
  assert.deepEqual(events, [['/api/model-settings/connections/x%2Fy/test', 'POST', {}],
    ['连通 5ms · 实测不支持看图，仅可用于快读/观察', true], ['/api/model-settings']]);
});

test('editor tab changes use the requested subscription and keep unsaved host notes on background sync', async () => {
  await models.load(api, noop, noop, noop);
  for (const kind of ['codex', 'grok', 'api']) {
    await models.act('models-chat-tab', { dataset: { kind } }, hooks);
    assert.ok(models.render(ui).includes('is-selected'));
  }
  listeners.input({ target: { closest: selector => selector === '#host-experience-form', name: 'content', value: 'draft notes' } });
  models.syncHostExperience({ content: 'remote notes' });
  assert.match(models.render(ui), /draft notes/);
  assert.doesNotMatch(models.render(ui), /remote notes/);
});
