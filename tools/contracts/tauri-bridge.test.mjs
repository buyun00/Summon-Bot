import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../desktop-tauri/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const bridge = new vm.Script(read('bridge.js'), { filename: 'bridge.js' });

function desktop(label, pathname = '/') {
  const calls = [], callbacks = [], handlers = {};
  const window = {
    __SUMMON_TAURI_WINDOW__: label,
    __TAURI_INTERNALS__: {
      invoke: async (command, args) => {
        calls.push([command, structuredClone(args)]);
        return command === 'plugin:event|listen' ? calls.length : {};
      },
      transformCallback(handler) { return callbacks.push(handler) - 1; },
    },
  };
  const document = {
    addEventListener(name, fn) { handlers[name] = fn; },
    getElementById: () => null,
    querySelector: () => ({}),
  };
  const storage = new Map();
  bridge.runInNewContext({
    window, document, URLSearchParams, location: { pathname, search: '?from_installer=1&onboarding_window=bot' },
    sessionStorage: { getItem: name => storage.get(name), setItem: (name, value) => storage.set(name, value) },
  });
  return { boot: window.SummonBoot, main: window.SummonDesktop, calls, callbacks, handlers };
}

function permissions(label) {
  const capability = JSON.parse(read('src-tauri/capabilities/' + label + '.json'));
  assert.deepEqual(capability.windows, [label]);
  return capability.permissions.filter(p => p.startsWith('allow-')).map(p => p.slice(6).replaceAll('-', '_'));
}

test('Tauri registers the complete build manifest and both window command sets', () => {
  const manifest = read('src-tauri/build.rs').match(/\.commands\(&\[([^\]]+)\]/)?.[1];
  const registration = read('src-tauri/src/lib.rs').match(/tauri::generate_handler!\s*\[([^\]]+)\]/)?.[1];
  assert.ok(manifest && registration);
  const declared = [...manifest.matchAll(/"(\w+)"/g)].map(m => m[1]);
  const registered = registration.split(',').map(s => s.trim().split('::').at(-1)).filter(Boolean);
  assert.deepEqual(registered, declared);
  assert.deepEqual(registered.toSorted(), [...new Set([...permissions('intro'), ...permissions('main')])].sort());
});

test('intro bridge exposes only startup and shared update commands', async () => {
  const { boot, main, calls } = desktop('intro', '/index.html');
  assert.equal(main, undefined);
  assert.equal(boot.fromInstaller, true);
  for (const op of ['ready', 'info', 'introDone', 'checkForUpdates', 'installUpdate']) await boot[op]();
  assert.deepEqual(calls.map(([name]) => name), ['boot_ready', 'boot_info', 'boot_intro_done', 'check_update', 'install_update']);
  assert.deepEqual(calls.map(([name]) => name).sort(), permissions('intro').sort());
  assert.equal(desktop('main', '/preview').main, undefined);
  assert.equal(desktop('popup-1').main, undefined);
});

test('main bridge preserves command arguments, one session retry, and the native drag plugin', async () => {
  const { boot, main, calls, handlers } = desktop('main');
  assert.equal(boot, undefined);
  assert.equal(main.initialOnboardingStage, 'bot');
  handlers.DOMContentLoaded();
  handlers.DOMContentLoaded();
  await main.getInfo();
  await main.setTheme(1);
  await main.pickDirectory();
  await main.openAttachment({ url: '/api/attachments/file' });
  await main.morphWindow('engine', { duration: '500' });
  await main.previewDesktopIntro();
  await main.checkForUpdates();
  await main.installUpdate();
  await main.startDragging();
  await main.minimizeWindow();
  await main.toggleMaximize();
  await main.closeWindow();
  await main.isMaximized();
  await main.readDroppedFile('drop-2');
  assert.deepEqual(calls, [
    ['desktop_ensure_session', {}], ['desktop_info', {}], ['set_theme', { dark: true }], ['pick_directory', {}],
    ['open_attachment', { url: '/api/attachments/file', name: 'file' }], ['morph_window', { stage: 'engine', duration: 500 }],
    ['preview_desktop_intro', {}], ['check_update', {}], ['install_update', {}], ['plugin:window|start_dragging', {}],
    ['window_minimize', {}], ['window_toggle_maximize', {}], ['window_close', {}], ['window_is_maximized', {}],
    ['read_dropped_file', { dropId: 'drop-2' }],
  ]);
  const names = calls.map(([name]) => name === 'plugin:window|start_dragging' ? 'window_start_dragging' : name);
  assert.deepEqual(names.sort(), permissions('main').sort());
});

test('Tauri emits the event names used by both bridges and listeners detach cleanly', async () => {
  const intro = desktop('intro'), workspace = desktop('main');
  const events = new Set();
  for (const [fixture, surface] of [[intro, intro.boot], [workspace, workspace.main]]) {
    for (const [name, listen] of Object.entries(surface)) {
      if (!name.startsWith('on')) continue;
      const payloads = [];
      const detach = listen(value => payloads.push(value));
      const [, { event, handler }] = fixture.calls.at(-1);
      events.add(event);
      const emit = fixture.callbacks[handler];
      emit({ payload: 'ready' });
      detach();
      emit({ payload: 'stale' });
      await Promise.resolve();
      assert.deepEqual(payloads, [name === 'onWindowActive' ? true :
        ['onOpenUpdates', 'onInstallRequested', 'onPreviewOnboarding'].includes(name) ? undefined : 'ready']);
      const [unsubscribe, args] = fixture.calls.at(-1);
      assert.equal(unsubscribe, 'plugin:event|unlisten');
      assert.equal(args.event, event);
    }
  }
  const src = new URL('src-tauri/src/', root);
  const emitted = readdirSync(src, { recursive: true }).filter(path => path.endsWith('.rs')).flatMap(path =>
    [...read('src-tauri/src/' + path).matchAll(/\.emit\(\s*"(summon:[^"]+)"/g)].map(m => m[1]));
  assert.equal(events.size, 8);
  assert.deepEqual(new Set(emitted), events);
});
