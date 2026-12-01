import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, readdir, realpath, rm, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, parseArgs, readJson, removeInside, within, writeJson } from './files.mjs';
import { assertClientAvailability } from '../release/availability.mjs';
import { currentWriters, enterDrain, finishDrain, installationRequest } from './drain.mjs';
import { advanceInstallation, dataFormat, writeInstallationState } from './installation-state.mjs';
import { stageConfiguration } from './configuration.mjs';
import { acquireServiceLock } from './service-lock.mjs';
import { deploymentPath, startSystem } from './system.mjs';

const launchers = ['Start.ps1', 'Start-Hidden.vbs', 'Stop.ps1', 'Run.cmd'];
const syncRuntimeDirs = ['bot', 'web', 'capabilities', 'bundled-bots', 'bundled-engines', 'bundled-skills', 'scripts', 'node_modules'];
const syncRuntimeFiles = ['package.json', 'release.json', 'release-manifest.json', ...launchers];
async function entries(folder) {
  try { return await readdir(folder, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function candidate(root) {
  const manifest = await readJson(join(root, 'release-manifest.json'));
  if (manifest.application !== 'summon-bot') throw new Error('This package is not a Summon Bot installation');
  if (manifest.format !== 3) throw new Error(`Unsupported installation manifest format: ${manifest.format}`);
  if (manifest.dataFormat !== dataFormat) throw new Error(`Package data format ${manifest.dataFormat} does not match ${dataFormat}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(manifest.buildId || '')) throw new Error('Invalid release buildId');
  if (!Number.isSafeInteger(manifest.buildNumber)) throw new Error('Invalid release buildNumber');
  if (!Number.isSafeInteger(manifest.protocolVersion)) throw new Error('Invalid release protocolVersion');
  return manifest;
}

async function cleanSourceBuilds(sourceRoot) {
  if (!sourceRoot) return;
  for (const entry of await entries(join(sourceRoot, 'dist', 'releases'))) {
    const owner = Number(/\.building-(\d+)$/.exec(entry.name)?.[1]);
    if (owner) {
      try { process.kill(owner, 0); continue; }
      catch (error) { if (error.code !== 'ESRCH') continue; }
    }
    await removeInside(sourceRoot, join(sourceRoot, 'dist', 'releases', entry.name));
  }
}

async function startSelected(config, launcherRoot, previousIntent) {
  if (previousIntent === 'stopped' || config.runIntent === 'stopped') return 'stopped';
  const startScript = join(launcherRoot, 'Start.ps1');
  if (process.platform === 'win32' && existsSync(startScript)) {
    const args = ['-NoProfile', '-NonInteractive', '-File', startScript, '-DataRoot', config.dataRoot, '-RespectIntent'];
    await new Promise((accept, reject) => {
      const launcher = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
      const timer = setTimeout(() => {
        launcher.kill();
        reject(new Error('The Windows launcher did not exit before its startup deadline'));
      }, 420000);
      launcher.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      // A detached service can retain an inherited console handle. The launcher
      // exit reports startup, independently of when all its handles close.
      launcher.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) accept();
        else reject(new Error(`The Windows launcher exited with ${code ?? signal}`));
      });
    });
  } else {
    const services = await startSystem(config, { respectIntent: true });
    if (services.state === 'stopped') return 'stopped';
  }
  return 'running';
}

async function syncTauriRuntime({ releaseRoot, dataRoot, sourceRoot, deployment, manifest, publicOrigin = '',
  onCopyProgress, onProgress, requireClients = false, drainTimeoutMs, signal }) {
  const targetRoot = resolve(deployment.releaseRoot);
  const [target, source, data] = await Promise.all([targetRoot, releaseRoot, dataRoot].map(path => realpath(path)));
  if (within(target, source) || within(source, target)) {
    throw new Error('Build and installed runtime directories must be separate');
  }
  if (within(target, data) || within(data, target) || within(source, data) || within(data, source)) {
    throw new Error('Business data must be separate from the build and the installed runtime');
  }
  if (process.platform === 'win32' && within(target, await realpath(process.execPath))) {
    throw new Error('Run the installer with Node outside the installed runtime directory');
  }
  const bootId = randomUUID();
  const ownership = await acquireServiceLock(dataRoot, 'installation', () => ({ pid: process.pid, bootId, state: 'installing' }));
  try {
    const previousManifest = await candidate(targetRoot).catch(() => null);
    const previous = { ...deployment, dataRoot, releaseRoot: targetRoot };
    const owner = currentWriters(previous);
    const gateway = await owner.gateway();
    if (gateway.state === 'ready') {
      const result = await installationRequest(previous, gateway, 'GET', signal);
      if (result.supportsDrain !== true) throw new Error('The current gateway lacks a protocol drain handler');
    }
    if (requireClients || (previousManifest && previousManifest.protocolVersion !== manifest.protocolVersion)) {
      try {
        await assertClientAvailability({ dataRoot, release: await readJson(join(releaseRoot, 'release.json')), expected: manifest });
      } catch (error) {
        if (requireClients) throw error;
        console.warn(`[Summon Install Warning] Protocol version changed (${previousManifest.protocolVersion} -> ${manifest.protocolVersion}) without all client packages published: ${error.message}`);
      }
    }
    let state = await writeInstallationState(dataRoot, {
      schemaVersion: 1,
      phase: 'prepared',
      migration_id: randomUUID(),
      target_build: manifest.buildId,
      target_format: manifest.dataFormat,
      release_root: targetRoot,
      previous_release: targetRoot,
      previousIntent: deployment.runIntent ?? 'running',
      source_root: sourceRoot ?? deployment.sourceRoot ?? null,
    });
    onProgress?.({ phase: state.phase, buildId: manifest.buildId });
    state = await enterDrain({ dataRoot, state, previous, owner });
    state = await finishDrain({ dataRoot, state, previous, owner, onProgress, timeoutMs: drainTimeoutMs, signal });
    signal?.throwIfAborted();
    state = await advanceInstallation(dataRoot, state, 'converting');
    onProgress?.({ phase: state.phase, buildId: manifest.buildId });
    await owner.assertStopped({ drain: state.drain });

    await rm(join(targetRoot, 'node_modules.tar'), { force: true }).catch(() => {});
    for (const dir of syncRuntimeDirs) {
      const srcDir = join(releaseRoot, dir);
      if (!existsSync(srcDir)) continue;
      const destDir = join(targetRoot, dir);
      await rm(destDir, { recursive: true, force: true });
      await copyTree(srcDir, destDir, undefined, onCopyProgress);
    }
    for (const file of syncRuntimeFiles) {
      const srcFile = join(releaseRoot, file);
      if (!existsSync(srcFile)) continue;
      await copyFile(srcFile, join(targetRoot, file));
    }
    if (sourceRoot && existsSync(join(sourceRoot, 'desktop-tauri', 'boot-helper.mjs'))) {
      await copyFile(join(sourceRoot, 'desktop-tauri', 'boot-helper.mjs'), join(targetRoot, 'tauri-boot-helper.mjs'));
    }
    const targetNode = join(targetRoot, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
    if (!existsSync(targetNode) && existsSync(join(releaseRoot, 'runtime'))) {
      await copyTree(join(releaseRoot, 'runtime'), join(targetRoot, 'runtime'));
    }

    await stageConfiguration({ dataRoot, state, deployment, publicOrigin });
    state = await advanceInstallation(dataRoot, state, 'data_ready');
    const staged = await readJson(join(dataRoot, 'config', `deployment.${state.migration_id}.json`));
    const nextDeployment = { ...staged, installedBuildId: manifest.buildId };
    await writeJson(deploymentPath(dataRoot), nextDeployment);
    const selectedAt = new Date().toISOString();
    state = await advanceInstallation(dataRoot, state, 'runtime_ready', { selected_at: selectedAt });
    onProgress?.({ phase: state.phase, buildId: manifest.buildId });

    signal?.throwIfAborted();
    const runtimeState = await startSelected(nextDeployment, targetRoot, state.previousIntent);
    try {
      await cleanSourceBuilds(state.source_root);
      await unlink(join(dataRoot, 'config', `deployment.${state.migration_id}.json`)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    } catch (error) {
      return { schemaVersion: 1, releaseRoot: targetRoot, buildId: manifest.buildId, dataRoot, selectedAt,
        sourceCommit: manifest.sourceCommit, runtimeState, cleanupPending: error.message };
    }
    await writeInstallationState(dataRoot, {
      schemaVersion: 1,
      phase: 'done',
      target_build: manifest.buildId,
      target_format: manifest.dataFormat,
      release_root: targetRoot,
    });
    return { schemaVersion: 1, releaseRoot: targetRoot, buildId: manifest.buildId, dataRoot, selectedAt,
      sourceCommit: manifest.sourceCommit, runtimeState };
  } finally { await ownership.close(); }
}

export async function readTauriDeployment(dataRoot) {
  const deployment = await readJson(deploymentPath(dataRoot)).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!deployment?.releaseRoot || !existsSync(join(deployment.releaseRoot, 'tauri-boot-helper.mjs'))) {
    throw new Error('Open the installed Summon Bot desktop client to initialize its embedded runtime, then retry the release');
  }
  return deployment;
}

export async function installRelease({ releaseRoot, dataRoot, sourceRoot, publicOrigin = '',
  onCopyProgress, onProgress, requireClients = false, drainTimeoutMs, signal } = {}) {
  signal?.throwIfAborted();
  releaseRoot = resolve(releaseRoot);
  dataRoot = resolve(dataRoot);
  if (sourceRoot) {
    sourceRoot = resolve(sourceRoot);
    const source = await readJson(join(sourceRoot, 'package.json'));
    if (source.name !== 'summon-bot') throw new Error('Invalid Summon Bot source root for build cleanup');
  }
  const manifest = await candidate(releaseRoot);
  const deployment = await readTauriDeployment(dataRoot);
  return syncTauriRuntime({ releaseRoot, dataRoot, sourceRoot, deployment, manifest, publicOrigin,
    onCopyProgress, onProgress, requireClients, drainTimeoutMs, signal });
}

export async function runInstallation(options) {
  const controller = new AbortController();
  const abort = () => controller.abort(Object.assign(new Error('Installation interrupted. Rerun the release command to retry.'), { code: 'INSTALLATION_INTERRUPTED' }));
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try { return await installRelease({ ...options, signal: controller.signal }); }
  catch (error) { controller.signal.throwIfAborted(); throw error; }
  finally { process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { options } = parseArgs(process.argv.slice(2));
  runInstallation({ releaseRoot: options['release-root'], dataRoot: options['data-root'],
    sourceRoot: options['source-root'], publicOrigin: options['public-origin'],
    requireClients: options['require-clients'] === true,
    drainTimeoutMs: Number(options['drain-timeout-ms']),
    onProgress: result => console.log(JSON.stringify(result)),
  }).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
