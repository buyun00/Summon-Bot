import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
const noop = () => {};

const fields = [{ value: 'mock' }, { value: 'mock' }];
let root, keydown, form;
const errorBox = {};
globalThis.document = {
  addEventListener(name, fn) { if (name === 'keydown') keydown = fn; },
  getElementById: () => root,
  body: { appendChild(node) { root = node; } },
  createElement: () => ({
    setAttribute: noop, querySelector: sel => {
      if (sel === '#secret-modal-form') return form;
      return sel === '#secret-modal-error' ? errorBox : null;
    },
    querySelectorAll: key => key === 'input, textarea' ? fields : [],
    remove() { root = null; },
  }),
};

await import('../../web/frontend/secret-input.js');
const panel = window.SummonSecretInput;
const escape = () => keydown({ key: 'Escape', preventDefault: noop });

test('target hints distinguish server, vault, file, and session input', () => {
  assert.ok(Object.isFrozen(panel));
  assert.equal(panel.compactTargetHint(), '');
  assert.equal(panel.compactTargetHint({ kind: 'hub_login', hub_url: 'https://example.invalid' }), 'example.invalid');
  assert.equal(panel.compactTargetHint({ kind: 'vault', vault_name: 'entry' }), 'entry');
  assert.equal(panel.compactTargetHint({ kind: 'file_env' }), '.env');
  assert.equal(panel.compactTargetHint({ kind: 'session_input', label: 'label' }), 'label');
});

test('only secret questions open the panel, sensitive fields stay masked and close wipes inputs', () => {
  panel.openForPrompt({ prompt: { kind: 'choice' } });
  assert.equal(panel.isOpen(), false);
  panel.openForPrompt({ id: 'p', prompt: { kind: 'secret', title: '<title>', questions: [
    { id: 'u', field: 'username', label: 'name' },
    { id: 't', field: 'password', label: 'text' },
    { id: 's', label: 'API Key' },
  ] } });
  assert.equal(panel.isOpen(), true);
  assert.match(root.innerHTML, /&lt;title&gt;/);
  assert.equal(root.innerHTML.match(/type="password"/g)?.length, 2);
  assert.match(root.innerHTML, /autocomplete="current-password"/);
  escape();
  assert.deepEqual(fields.map(x => x.value), ['', '']);
  assert.equal(panel.isOpen(), false);
});

test('standalone env prefills trim and escape keys, independently of optional API failures', async () => {
  const paths = [];
  panel.configure({ api: async path => {
    paths.push(path);
    if (path === '/api/workspaces') throw Error('offline');
    return {};
  } });
  await panel.openStandalone({ envNames: [' A<B ', ' ', 12] });
  assert.deepEqual(paths, ['/api/vault', '/api/secrets/env', '/api/model-settings', '/api/workspaces']);
  assert.match(root.innerHTML, /value="A&lt;B"/);
  await root.onclick({ target: root });
  assert.equal(panel.isOpen(), false);
});

test('Escape cancels a new vault entry before closing the list', async () => {
  await panel.openStandalone();
  const list = root.innerHTML;
  await root.onclick({ target: { closest: sel => sel === '[data-vault-action]' ? { dataset: { vaultAction: 'new' } } : null } });
  assert.notEqual(root.innerHTML, list);
  escape();
  assert.equal(root.innerHTML, list);
  escape();
  assert.equal(panel.isOpen(), false);
});

test('a late standalone response cannot reopen a closed panel', async () => {
  const pending = panel.openStandalone();
  panel.close();
  await pending;
  assert.equal(root, null);
});

test('required answers validate before close and sensitive values stay out of the public receipt', async () => {
  const result = Promise.withResolvers(), events = [];
  const values = { name: '  demo  ', secret: '' };
  form = { elements: { namedItem: id => ({ value: values[id] }) } };
  panel.configure({ api: async (path, method, body) => {
    events.push({ path, method, body });
    return { vault_item: { placeholders: ['reference'] } };
  } });
  panel.openForPrompt({ id: 'm', prompt: {
    kind: 'secret', secret_target: { kind: 'vault' },
    questions: [{ id: 'name', label: 'Name' }, { id: 'secret', label: 'Value', secret: true }],
  } }, {
    onStart: () => events.push(panel.isOpen()), onSubmitted: result.resolve, onError: result.reject,
  });
  form.onsubmit({ preventDefault: noop });
  assert.equal(errorBox.hidden, false);
  assert.match(errorBox.textContent, /Value/);
  assert.equal(panel.isOpen(), true);
  assert.deepEqual(events, []);
  values.secret = '  synthetic input  ';
  form.onsubmit({ preventDefault: noop });
  const receipt = await result.promise;
  assert.equal(events[0], false);
  assert.equal(events[1].path, '/api/secrets/deliver');
  assert.equal(events[1].method, 'POST');
  assert.deepEqual(events[1].body.fields, { name: 'demo', secret: values.secret });
  assert.equal(receipt.answers[1].redacted, true);
  assert.equal(receipt.answers[0].custom_text, 'demo');
  assert.doesNotMatch(JSON.stringify(receipt), /synthetic input/);
  assert.match(receipt.summaryText, /reference/);
  form = undefined;
});
