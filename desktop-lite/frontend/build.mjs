import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLf, replaceExactOnce } from './build/transform.mjs';
import { scopeCache, scopeState, scopeDrafts, restoreRoomData } from './build/session.mjs';
import { warnDraft, guardSend } from './build/composer.mjs';
import {
  wireLifecycle, switchComputer, guardSync, scopeRequests, retainOfflineChat,
} from './build/navigation.mjs';
import { limitUploads, updateDropLimit, openAttachment, previewReference } from './build/attachments.mjs';
import { renderSettings, brandTitle, adaptWebhooks } from './build/settings.mjs';

const frontendSrcDir = dirname(fileURLToPath(import.meta.url));
const liteDir = resolve(frontendSrcDir, '..');
const repoRoot = resolve(liteDir, '..');
const webFrontendDir = join(repoRoot, 'web', 'frontend');
const webAssetsManifestPath = join(repoRoot, 'web', 'backend', 'frontend-assets.mjs');
const releaseJsonPath = join(repoRoot, 'release.json');
const distDir = join(liteDir, 'dist');

async function copyDirectoryRecursive(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

async function transformDistFile(relPath, transformFn) {
  const absPath = join(distDir, relPath);
  const raw = await readFile(absPath, 'utf8');
  const normalized = normalizeLf(raw);
  const next = await transformFn(normalized, relPath.replace(/\\/g, '/'));
  if (next === normalized) {
    throw new Error(`[lite-frontend-build] Transform produced no changes for ${relPath}`);
  }
  await writeFile(absPath, next, 'utf8');
}

async function collectFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collectFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function readReleaseMeta() {
  const raw = await readFile(releaseJsonPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (typeof parsed?.version !== 'string' || !parsed.version.trim()) {
    throw new Error('[lite-frontend-build] release.json is missing a valid version string.');
  }
  return {
    version: parsed.version.trim(),
    buildNumber: Number.isInteger(parsed.buildNumber) ? parsed.buildNumber : 0,
  };
}

async function installOverlays(releaseMeta) {
  // Write release metadata and copy clean Lite module boundary replacements.
  await writeFile(
    join(distDir, 'lite-release.js'),
    `window.__SUMMON_LITE_RELEASE__ = Object.freeze(${JSON.stringify(releaseMeta)});\n`,
    'utf8',
  );

  const moduleOverlays = [
    ['lite-bootstrap.js', 'lite-bootstrap.js'],
    ['lite-hub.js', 'hub.js'],
    ['lite-transport.js', 'lite-transport.js'],
    ['lite-nodes.js', 'lite-nodes.js'],
    ['lite-account.js', 'lite-account.js'],
    ['lite-hub-views.js', 'lite-hub-views.js'],
    ['lite-onboarding.js', 'onboarding.js'],
    ['lite-clients.js', 'clients.js'],
    ['lite-session.js', 'lite-session.js'],
    ['lite-preview.js', 'lite-preview.js'],
    ['lite.css', 'lite.css'],
  ];
  for (const [srcName, destName] of moduleOverlays) {
    const srcContent = normalizeLf(await readFile(join(frontendSrcDir, srcName), 'utf8'));
    await writeFile(join(distDir, destName), srcContent, 'utf8');
  }
}

async function assembleShell() {
  // Build-time SVG sprite injection + Lite script/style assembly in index.html.
  const rawSprite = normalizeLf(await readFile(join(webFrontendDir, 'icons', 'ai-brands.svg'), 'utf8'));
  const hiddenSprite = replaceExactOnce(
    rawSprite,
    'icons/ai-brands.svg',
    'hide-root-svg',
    '<svg ',
    '<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;fill:currentColor;stroke:none" ',
  );

  await transformDistFile('index.html', (html, label) => {
    let out = html;
    out = replaceExactOnce(out, label, 'document-title', '<title>Summon Bot</title>', '<title>Summon Bot Lite</title>');
    out = replaceExactOnce(out, label, 'update-before-handshake', '<p>正在打开你的工作空间</p>',
      '<p>正在打开你的工作空间</p><button type="button" class="secondary-button small-button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>');
    out = replaceExactOnce(
      out,
      label,
      'inject-lite-bootstrap',
      '  <script defer src="/hub.js"></script>',
      [
        '  <link rel="stylesheet" href="/lite.css">',
        '  <script src="/lite-release.js"></script>',
        '  <script src="/lite-bootstrap.js"></script>',
        '  <script type="module" src="/hub.js"></script>',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'inject-lite-preview',
      '  <script type="module" src="/app.js"></script>',
      [
        '  <script type="module" src="/lite-preview.js"></script>',
        '  <script type="module" src="/app.js"></script>',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'suppress-full-client-download-banner-button',
      '<button type="button" data-action="client-downloads" data-protocol-download hidden>客户端下载</button>',
      '<span data-protocol-download hidden></span><button type="button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>',
    );
    out = replaceExactOnce(out, label, 'inject-model-icon-sprite', '<!-- MODEL_ICON_SPRITE -->', hiddenSprite);
    return out;
  });
}

async function verifyFrontend(releaseMeta) {
  // Self-verify generated dist integrity (sprite injection, manifest completeness, CSP inline handler absence).
  const finalIndex = await readFile(join(distDir, 'index.html'), 'utf8');
  if (finalIndex.includes('<!-- MODEL_ICON_SPRITE -->') || !finalIndex.includes('<svg aria-hidden="true"')) {
    throw new Error('[lite-frontend-build] Verification failed: MODEL_ICON_SPRITE was not injected into dist/index.html.');
  }

  const { frontendAssets } = await import(new URL(`file:///${webAssetsManifestPath.replace(/\\/g, '/')}`).href);
  const requiredRelPaths = [
    'index.html',
    'lite-release.js',
    'lite-bootstrap.js',
    'lite-preview.js',
    'lite.css',
    ...[...frontendAssets.values()].map(([rel]) => rel),
  ];
  for (const rel of requiredRelPaths) {
    const s = await stat(join(distDir, rel)).catch(() => null);
    if (!s?.isFile()) {
      throw new Error(`[lite-frontend-build] Verification failed: missing required dist asset ${rel}`);
    }
  }

  const allDistFiles = await collectFiles(distDir);
  for (const file of allDistFiles) {
    if (!/\.(?:html|js|mjs)$/i.test(file)) continue;
    const text = await readFile(file, 'utf8');
    if (/<[a-zA-Z][^>`]*\s+on(?:click|change|input|submit|keydown|keyup|focus|blur)\s*=\s*["']/i.test(text)) {
      throw new Error(`[lite-frontend-build] CSP script-src-attr violation (inline event attribute) in ${relative(distDir, file)}`);
    }
  }

  console.log(`[lite-frontend-build] Built Summon Bot Lite frontend v${releaseMeta.version} (${releaseMeta.buildNumber}) -> ${distDir} (${allDistFiles.length} files).`);
}

async function build() {
  const webStat = await stat(webFrontendDir).catch(() => null);
  if (!webStat?.isDirectory()) {
    throw new Error(`[lite-frontend-build] Missing upstream web/frontend directory at ${webFrontendDir}`);
  }

  const releaseMeta = await readReleaseMeta();

  await rm(distDir, { recursive: true, force: true });
  await copyDirectoryRecursive(webFrontendDir, distDir);

  await installOverlays(releaseMeta);
  await assembleShell();

  await transformDistFile('cache.js', scopeCache);
  await transformDistFile('app/state.js', scopeState);
  await transformDistFile('app/session.js', scopeDrafts);
  await transformDistFile('app/room-data.js', restoreRoomData);

  await transformDistFile('app/composer.js', warnDraft);
  await transformDistFile('app/send-message.js', guardSend);

  await transformDistFile('app.js', wireLifecycle);
  await transformDistFile('app/navigation.js', switchComputer);
  await transformDistFile('app/sync.js', guardSync);
  await transformDistFile('app/client.js', scopeRequests);
  await transformDistFile('app/chat.js', retainOfflineChat);

  await transformDistFile('app/attachments.js', limitUploads);
  await transformDistFile('app/editor-events.js', updateDropLimit);
  await transformDistFile('app/actions/room.js', openAttachment);
  await transformDistFile('app/references.js', previewReference);

  await transformDistFile('app/settings.js', renderSettings);
  await transformDistFile('app/render.js', brandTitle);
  await transformDistFile('webhooks.js', adaptWebhooks);

  await verifyFrontend(releaseMeta);
}

await build();
