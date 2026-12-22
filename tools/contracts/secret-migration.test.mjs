import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { basename } from 'node:path';
import test from 'node:test';

// Exercise the public hydration path with in-memory fixtures only.
const fixtures = {
  'node:fs': 'export const existsSync = path => globalThis.vaultFixture.exists(path);',
  'node:fs/promises': `
    export * from 'node:fs/promises';
    export const readFile = async path => globalThis.vaultFixture.read(path);
    export const unlink = async path => globalThis.vaultFixture.remove(path);`,
  './vault-crypto.mjs': `
    export const loadOrCreateVaultMasterKey = async () => ({ key: null, protection: {} });
    export const readEncryptedVault = async () => globalThis.vaultFixture.verify();
    export const writeEncryptedVaultAtomically = async (path, key, payload) => globalThis.vaultFixture.save(payload);`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/services/secrets.mjs') && fixtures[specifier]) {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(fixtures[specifier]) };
    }
    return next(specifier, context);
  },
});
const { SecretService } = await import('../../capabilities/services/secrets.mjs');
hooks.deregister();

function fixture(t, files) {
  const events = [];
  const service = new SecretService({ dataRoot: 'fixture' });
  globalThis.vaultFixture = {
    exists: path => Object.hasOwn(files, basename(path)),
    read(path) {
      const name = basename(path);
      events.push('read ' + name);
      if (files[name] instanceof Error) throw files[name];
      return files[name];
    },
    save(payload) {
      events.push('save');
      assert.equal(payload.schemaVersion, 2);
      files['vault.enc'] = structuredClone(payload);
    },
    verify() {
      events.push('verify');
      return structuredClone(files['vault.enc']);
    },
    remove(path) {
      events.push('remove ' + basename(path));
      delete files[basename(path)];
    },
  };
  t.after(() => { delete globalThis.vaultFixture; });
  const warnings = t.mock.method(console, 'warn', () => {});
  return { service, events, warnings: warnings.mock };
}

const item = { id: 'alpha', fields: [{ key: 'value', env_name: 'ALPHA', value: 'mock-alpha' }] };

test('migration preserves encrypted entries, links JSON before env and verifies before removing sources', async t => {
  const { service, events } = fixture(t, {
    'vault.enc': { items: [{ id: 'kept' }] },
    'vault.json': JSON.stringify({ items: [{ id: 'kept', name: 'discard' }, item] }),
    'runtime.env': 'ALPHA=ignored\nexport BETA="mock-beta"\nEMPTY=',
  });
  await service.hydrate();
  assert.deepEqual(events, ['verify', 'read vault.json', 'read runtime.env', 'save', 'verify', 'remove vault.json', 'remove runtime.env']);
  assert.equal(service.vaultItems.length, 3);
  assert.deepEqual(service.vaultItems[0], { id: 'kept' });
  assert.deepEqual(service.vaultItems[1], item);
  assert.deepEqual([...service.secrets()], ['mock-alpha', 'mock-beta']);
  assert.doesNotMatch(JSON.stringify(service.listVaultCatalog()), /mock-alpha|mock-beta/);
});

test('an invalid JSON entry preserves its source independently of a verified env import', async t => {
  const { service, events, warnings } = fixture(t, {
    'vault.json': JSON.stringify({ items: [item, null] }), 'runtime.env': 'ALPHA=ignored',
  });
  await service.hydrate();
  assert.deepEqual(service.vaultItems, [item]);
  assert.deepEqual(events, ['read vault.json', 'read runtime.env', 'save', 'verify', 'remove runtime.env']);
  assert.equal(warnings.callCount(), 1);
});

test('read and parse errors retain both sources without replacing the existing vault', async t => {
  const { service, events, warnings } = fixture(t, {
    'vault.enc': { items: [item] }, 'vault.json': '{', 'runtime.env': new Error('unreadable'),
  });
  await service.hydrate();
  assert.deepEqual(service.vaultItems, [item]);
  assert.deepEqual(events, ['verify', 'read vault.json', 'read runtime.env', 'verify']);
  assert.equal(warnings.callCount(), 2);
});

test('verification missing expected ids and names retains both sources', async t => {
  const { service, events } = fixture(t, {
    'vault.json': JSON.stringify({ items: [item] }), 'runtime.env': 'BETA=mock-beta',
  });
  globalThis.vaultFixture.verify = () => ({ items: [] });
  await service.hydrate();
  assert.deepEqual(events, ['read vault.json', 'read runtime.env', 'save']);
});

test('persist failure rejects hydration before publishing items or unlinking sources', async t => {
  const { service, events } = fixture(t, { 'runtime.env': 'BETA=mock-beta' });
  globalThis.vaultFixture.save = () => { throw new Error('unwritable'); };
  await assert.rejects(service.hydrate(), /unwritable/);
  assert.deepEqual(service.vaultItems, []);
  assert.deepEqual(events, ['read runtime.env']);
});
