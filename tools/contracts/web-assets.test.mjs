import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { frontendAssets } from '../../web/backend/frontend-assets.mjs';
import { page } from './web-page.mjs';

const frontend = new URL('../../web/frontend/', import.meta.url);

test('the HTML loads Webhooks before both module entry points and serves the declared assets', () => {
  const html = readFileSync(new URL('index.html', frontend), 'utf8');
  const scripts = Array.from(html.matchAll(/<script\s+(defer|type="module") src="\/([^"]+)"/g), match => match.slice(1));
  assert.deepEqual(scripts.slice(-3), [
    ['defer', 'webhooks.js'], ['type="module"', 'app.js'], ['type="module"', 'clients.js'],
  ]);
  for (const [, file] of scripts) assert.deepEqual(frontendAssets.get('/' + file), [file, 'text/javascript']);
  for (const [path, [file]] of frontendAssets) {
    assert.equal(path, file === 'index.html' ? '/' : '/' + file);
    assert.ok(existsSync(new URL(file, frontend)), file);
  }
});

test('desktop and Relay allow every module reachable from a page, with no cycles or stale modules', async () => {
  const graph = new Map();
  const relative = url => new URL(url).href.slice(frontend.href.length).split('?')[0];
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      if (context.parentURL?.startsWith(frontend.href)) {
        assert.ok(resolved.url.startsWith(frontend.href), specifier);
        const parent = relative(context.parentURL);
        if (!graph.has(parent)) graph.set(parent, new Set());
        graph.get(parent).add(relative(resolved.url));
      }
      return resolved;
    },
  });
  try {
    const { context } = await page();
    assert.equal(typeof context.SummonClients.install, 'function');
    assert.equal(typeof context.SummonOpenSettings, 'function');
  } finally {
    hooks.deregister();
  }
  const visited = new Set();
  function visit(file, stack = []) {
    assert.ok(!stack.includes(file), [...stack, file].join(' -> '));
    if (visited.has(file)) return;
    assert.deepEqual(frontendAssets.get('/' + file), [file, 'text/javascript']);
    visited.add(file);
    for (const dep of graph.get(file) || []) visit(dep, [...stack, file]);
  }
  visit('app.js');
  visit('clients.js');
  for (const [file] of frontendAssets.values()) if (file.startsWith('app/')) assert.ok(visited.has(file), file);
});
