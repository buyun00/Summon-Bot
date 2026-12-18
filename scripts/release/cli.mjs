import { appendFile, copyFile, mkdir, readdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { copyTree, parseArgs, readJson, writeJson } from '../build/files.mjs';
import { describeArtifacts, inside, publishRelease, removeInside, sameRelease, validateRelease } from './repository.mjs';
import { installerName } from './targets.mjs';
import { signMacDmg } from './macos-dmg.mjs';
import { finalizeGithubRelease, prepareGithubRelease, stageGithubPackage } from './github.mjs';
import { localWindowsRelease } from './availability.mjs';
import { readInstallationState } from '../installation/installation-state.mjs';
import { loadLocalEnv } from '../installation/local-env.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadLocalEnv([join(sourceRoot, '.env')]);
const buildRoot = join(sourceRoot, '.relay/client-builds');
const { options, positional } = parseArgs(process.argv.slice(2));
const command = positional[0] || 'help';
const flag = name => options[name] === true || options[name] === 'true';
const dataRoot = resolve(options['data-root'] || process.env.SUMMON_DATA_ROOT || join(sourceRoot, '../Relay-Bot-data'));
const repositoryRoot = join(dataRoot, 'client-releases');

async function run(executable, args, { cwd = sourceRoot, env = process.env } = {}) {
  await new Promise((done, fail) => {
    const child = spawn(executable, args, { cwd, env, stdio: 'inherit', windowsHide: true });
    child.once('error', fail);
    child.once('exit', code => code === 0 ? done() : fail(new Error(`${basename(executable)} exited with code ${code}`)));
  });
}
const sourceCommit = () => {
  const result = spawnSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : null;
};
const buildSourceCommit = ['web', 'desktop', 'desktop-tauri', 'desktop-lite', 'android', 'ios', 'all'].includes(command) ? sourceCommit() : null;
async function outputDirectory(name) {
  await mkdir(buildRoot, { recursive: true });
  return mkdtemp(join(buildRoot, name + '-'));
}
async function describeBuild(input, platform, arch, { release, sourceCommit, candidate, mainFile }) {
  const files = await describeArtifacts(input);
  const metadata = validateRelease({ ...release, platform, arch, files, mainFile, sourceCommit, notes: options.notes || '' });
  await writeJson(join(input, 'artifact.json'), { ...metadata, ...(candidate ? { candidate: true } : {}) });
}
async function reportBuild(platform, arch, output) {
  console.log(JSON.stringify({ built: true, platform, arch, output }));
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `output=${output.replaceAll('\\', '/')}\n`);
}
async function publish(input) {
  const artifact = await readJson(join(input, 'artifact.json'));
  if (artifact.candidate || !artifact.sourceCommit) throw new Error('Build the release from its selected commit before publishing');
  const metadata = validateRelease(artifact);
  if (flag('github')) {
    const expected = await readJson(join(sourceRoot, 'release.json'));
    if (!sameRelease(metadata, { ...expected, sourceCommit: process.env.GITHUB_SHA })) {
      throw new Error('Package does not match release.json and the selected GitHub Actions commit');
    }
    await stageGithubPackage(input, expected.githubRepository, artifact);
  } else {
    if (metadata.platform !== 'windows' || process.platform !== 'win32') throw new Error('Local publishing is for Windows packages only; GitHub releases build in GitHub Actions');
    const record = await publishRelease(repositoryRoot, input, metadata);
    console.log(JSON.stringify({ published: true, platform: record.platform, arch: record.arch, version: record.version,
      directory: join(repositoryRoot, record.platform, record.arch, record.directory), ...(record.cleanupPending ? { cleanupPending: record.cleanupPending } : {}) }));
  }
  if (inside(buildRoot, input)) await removeInside(buildRoot, input).catch(error => console.warn(`Published package; build cleanup pending: ${error.message}`));
}
async function buildLiteDesktop({ platform, arch, output, candidate, commit }) {
  const release = await readJson(join(sourceRoot, 'release.json'));
  const mainFile = installerName({ ...release, platform, arch });
  const env = candidate
    ? Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('APPLE_')))
    : process.env;
  // The Lite entry point selects the host target and reads the root release.json.
  await run(process.execPath, ['desktop-lite/build.mjs', ...(candidate ? ['--candidate'] : [])], { env });
  const bundle = join(sourceRoot, 'desktop-lite/src-tauri/target/release/bundle', platform === 'macos' ? 'dmg' : 'nsis');
  const extension = platform === 'macos' ? '.dmg' : '.exe';
  const packages = (await readdir(bundle, { withFileTypes: true }))
    .filter(file => file.isFile() && file.name.toLowerCase().endsWith(extension));
  if (packages.length !== 1) throw new Error(`Expected exactly one Lite ${extension} installer in ${bundle}`);
  await copyFile(join(bundle, packages[0].name), join(output, mainFile));
  return { release, mainFile, sourceCommit: candidate ? null : commit };
}

async function buildDesktopTauri(expected = null) {
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Tauri desktop builds run on Windows or macOS');
  const lite = command === 'desktop-lite';
  const platform = process.platform === 'win32' ? 'windows' : 'macos';
  const edition = lite ? 'lite' : 'tauri';
  const arch = `${process.arch}-${edition}`;
  if (process.arch !== (platform === 'macos' ? 'arm64' : 'x64') ||
      (options.arch && ![process.arch, arch].includes(options.arch))) throw new Error('Unsupported Tauri desktop architecture');
  const candidate = flag('candidate');
  const packageOnly = flag('package-only');
  if (packageOnly && (process.env.GITHUB_ACTIONS !== 'true' || candidate || flag('github') || flag('publish') || command === 'all')) {
    throw new Error('Use --package-only for the separate GitHub Actions packaging step');
  }
  if (candidate && (flag('github') || flag('publish') || command === 'all')) throw new Error('Candidate builds cannot publish');
  if (!candidate && !buildSourceCommit) throw new Error('Select a Git commit to build a Tauri desktop release');
  if (expected && platform === 'windows' && await localWindowsRelease(repositoryRoot, expected)) return;
  const output = await outputDirectory(`${platform}-${arch}`);
  const build = lite ? buildLiteDesktop : (await import(pathToFileURL(join(sourceRoot, 'desktop-tauri/build.mjs')))).buildTauriDesktop;
  const built = await build({ platform, arch, output, candidate, commit: buildSourceCommit });
  if (platform === 'macos' && !candidate && process.env.GITHUB_ACTIONS === 'true') {
    // The full build converts the DMG after Tauri exits. Staple the final bytes
    // before measuring the installer for either edition's update manifest.
    signMacDmg(join(output, built.mainFile), arch);
  }
  await describeBuild(output, platform, arch, { ...built, candidate });
  if (!candidate && !packageOnly && (platform === 'windows' || flag('publish') || flag('github'))) await publish(output);
  else await reportBuild(platform, arch, output);
}

async function androidEnvironment() {
  const javaHome = process.env.JAVA_HOME || (process.platform === 'win32' ? 'C:/Program Files/Android/Android Studio/jbr' : '');
  const java = javaHome ? join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  const signingVariables = ['SUMMON_ANDROID_KEYSTORE', 'SUMMON_ANDROID_KEY_ALIAS', 'SUMMON_ANDROID_STORE_PASSWORD', 'SUMMON_ANDROID_KEY_PASSWORD'];
  if (signingVariables.some(name => process.env[name]) || process.env.CI) {
    if (!signingVariables.every(name => process.env[name])) throw new Error('Provide all four existing Android signing credentials; CI never generates a new signing identity');
    return { java, env: { ...process.env } };
  }
  const signingPath = join(dataRoot, 'config/signing/android.json');
  const signing = await readJson(signingPath).catch(error => {
    if (error.code === 'ENOENT') throw new Error('Configure the existing Android signing identity before building an APK');
    throw error;
  });
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
    || (process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'Android/Sdk') : '');
  return { java, env: { ...process.env, ...(javaHome ? { JAVA_HOME: javaHome } : {}), ...(sdk ? { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk } : {}),
    SUMMON_ANDROID_KEYSTORE: resolve(dirname(signingPath), signing.keystore), SUMMON_ANDROID_KEY_ALIAS: signing.alias,
    SUMMON_ANDROID_STORE_PASSWORD: signing.storePassword, SUMMON_ANDROID_KEY_PASSWORD: signing.keyPassword } };
}
async function buildAndroid() {
  const { java, env } = await androidEnvironment();
  const candidate = flag('candidate') || !flag('github');
  if (flag('publish') || flag('candidate') && flag('github')) throw new Error('Publish Android through the GitHub Actions release job');
  if (!candidate && !buildSourceCommit) throw new Error('Select a Git commit to build the Android release');
  const output = await outputDirectory('android-universal');
  const stage = await mkdtemp(join(output, 'source-'));
  let release;
  try {
    if (candidate) {
      await copyFile(join(sourceRoot, 'release.json'), join(stage, 'release.json'));
      await copyTree(join(sourceRoot, 'android'), join(stage, 'android'), name =>
        !name.split('/').some(part => ['build', '.gradle', '.kotlin'].includes(part)));
    } else {
      const { exportCommittedPaths } = await import('../build/build.mjs');
      await exportCommittedPaths(sourceRoot, stage, buildSourceCommit, ['android', 'release.json']);
    }
    const wrapper = join(stage, 'android/gradle/wrapper/gradle-wrapper.properties');
    if (env.SUMMON_GRADLE_DISTRIBUTION) {
      const properties = await readFile(wrapper, 'utf8');
      await writeFile(wrapper, properties.replace(/^distributionUrl=.*$/m, `distributionUrl=${pathToFileURL(env.SUMMON_GRADLE_DISTRIBUTION).href}`));
    }
    const android = join(stage, 'android');
    await run(java, ['-classpath', join(android, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
      '--no-daemon', '--console=plain', 'assembleRelease'], { cwd: android, env });
    release = await readJson(join(stage, 'release.json'));
    const mainFile = installerName({ ...release, platform: 'android', arch: 'universal' });
    await copyFile(join(android, 'app/build/outputs/apk/release/app-release.apk'), join(output, mainFile));
    await describeBuild(output, 'android', 'universal', { release, candidate, mainFile, sourceCommit: candidate ? null : buildSourceCommit });
  } finally {
    if (!flag('keep-build-cache')) await removeInside(output, stage);
  }
  if (candidate) await reportBuild('android', 'universal', output);
  else await publish(output);
}
async function buildIos() {
  if (process.platform !== 'darwin') throw new Error('iOS archives must be built on Mac with Xcode');
  const release = await readJson(join(sourceRoot, 'release.json'));
  const output = await outputDirectory('ios');
  const archive = join(output, 'Summon Bot.xcarchive');
  await run('xcodebuild', ['-project', join(sourceRoot, 'ios/Summon.xcodeproj'), '-scheme', 'SummonBot', '-configuration', 'Release',
    '-destination', 'generic/platform=iOS', '-archivePath', archive, '-derivedDataPath', join(output, 'DerivedData'),
    '-allowProvisioningUpdates', `MARKETING_VERSION=${release.version}`, `CURRENT_PROJECT_VERSION=${release.buildNumber}`,
    ...(process.env.SUMMON_APPLE_TEAM_ID ? [`DEVELOPMENT_TEAM=${process.env.SUMMON_APPLE_TEAM_ID}`] : []), 'archive']);
  await removeInside(output, join(output, 'DerivedData'));
  if (options['export-options']) await run('xcodebuild', ['-exportArchive', '-archivePath', archive,
    '-exportPath', join(output, 'export'), '-exportOptionsPlist', resolve(options['export-options']), '-allowProvisioningUpdates']);
  console.log(JSON.stringify({ built: true, platform: 'ios', version: release.version, output, sourceCommit: buildSourceCommit }));
}
async function prepareWeb({ committedOnly = false, reuse = false } = {}) {
  if (process.platform !== 'win32') throw new Error('The existing production installation runs on Windows');
  const { readTauriDeployment } = await import('../installation/install.mjs');
  const { releaseRoot: base } = await readTauriDeployment(dataRoot);
  const state = reuse ? await readInstallationState(dataRoot) : null;
  const previous = existsSync(join(base, 'release-manifest.json'))
    ? await readJson(join(base, 'release-manifest.json')).catch(() => null)
    : null;
  if (committedOnly && !buildSourceCommit) throw new Error('Select a Git commit for the web release');
  if (state?.phase === 'done' && previous?.sourceMode === 'git-archive' && state.target_build === previous.buildId
      && previous.sourceCommit === buildSourceCommit) {
    return { alreadyInstalled: true, expected: previous };
  }
  const { buildRelease } = await import('../build/build.mjs');
  const { releaseRoot } = await buildRelease({ sourceRoot, bundleNode: true, committedOnly, commit: committedOnly ? buildSourceCommit : undefined });
  const expected = await readJson(join(releaseRoot, 'release-manifest.json'));
  return { releaseRoot, expected, protocolChanged: Boolean(previous && previous.protocolVersion !== expected.protocolVersion) };
}

async function deployWeb({ releaseRoot }) {
  const { runInstallation } = await import('../installation/install.mjs');
  const installed = await runInstallation({ releaseRoot, dataRoot, sourceRoot,
    drainTimeoutMs: Number(options['drain-timeout-ms']),
    onProgress: result => console.log(JSON.stringify(result)) });
  console.log(JSON.stringify({ deployed: true, buildId: installed.buildId, sourceCommit: installed.sourceCommit, state: installed.runtimeState,
    ...(installed.cleanupPending ? { cleanupPending: installed.cleanupPending } : {}) }));
}
async function setTauriCargoVersion(version) {
  const directory = join(sourceRoot, 'desktop-tauri/src-tauri');
  const manifestPath = join(directory, 'Cargo.toml');
  if (!existsSync(manifestPath)) return;
  const lockPath = join(directory, 'Cargo.lock');
  const manifest = await readFile(manifestPath, 'utf8');
  const lock = await readFile(lockPath, 'utf8');
  // Only change the local app package. Cargo's lock format and dependency versions stay intact.
  const appVersion = /^(\[\[package\]\]\r?\nname = "summon-bot-tauri"\r?\nversion = )"[^"\r\n]+"$/gm;
  if (lock.match(appVersion)?.length !== 1) throw new Error('Expected exactly one summon-bot-tauri package in Cargo.lock');
  await writeFile(manifestPath, manifest.replace(/^version = "[^"]+"$/m, `version = "${version}"`));
  await writeFile(lockPath, lock.replace(appVersion, `$1"${version}"`));
}
async function setVersion() {
  const current = await readJson(join(sourceRoot, 'release.json'));
  const nextVersion = current.version.split('.').map(Number); nextVersion[2]++;
  const release = { ...current, version: options.version || nextVersion.join('.'), buildNumber: Number(options['build-number'] || current.buildNumber + 1) };
  if (!/^\d+\.\d+\.\d+$/.test(release.version) || !Number.isSafeInteger(release.buildNumber) || release.buildNumber < 1) throw new Error('Use a numeric x.y.z version and a positive build number');
  await setTauriCargoVersion(release.version);
  await writeJson(join(sourceRoot, 'release.json'), release);
  for (const directory of ['', 'bot', 'web', 'capabilities', 'desktop-tauri']) {
    const path = join(sourceRoot, directory, 'package.json');
    if (!existsSync(path)) continue;
    const value = await readJson(path); await writeJson(path, { ...value, version: release.version });
  }
  for (const directory of ['', 'desktop-tauri']) {
    const path = join(sourceRoot, directory, 'package-lock.json');
    if (!existsSync(path)) continue;
    const value = await readJson(path); value.version = release.version;
    for (const [name, entry] of Object.entries(value.packages || {})) if (name === '' || (!directory && ['bot', 'web', 'capabilities'].includes(name))) entry.version = release.version;
    await writeJson(path, value);
  }
  const tauriConf = join(sourceRoot, 'desktop-tauri/src-tauri/tauri.conf.json');
  if (existsSync(tauriConf)) {
    const value = await readJson(tauriConf);
    await writeJson(tauriConf, { ...value, version: release.version });
  }
  const project = join(sourceRoot, 'ios/Summon.xcodeproj/project.pbxproj');
  await writeFile(project, (await readFile(project, 'utf8')).replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${release.buildNumber};`)
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${release.version};`));
  console.log(JSON.stringify(release));
}
async function main() {
  if (command === 'help') { console.log('Summon Bot release: version | web | desktop | desktop-tauri | desktop-lite | android | ios | publish --input DIR | all | prepare-github | finalize-github; Windows desktop builds publish locally; --publish (Windows local only) | --package-only / --github (GitHub Actions only)'); return; }
  if (flag('github') && process.env.GITHUB_ACTIONS !== 'true') throw new Error('GitHub packages must build and publish in GitHub Actions; local Windows builds stay in the local release directory');
  if (command === 'prepare-github' || command === 'finalize-github') {
    if (!flag('github') || !process.env.GITHUB_SHA) throw new Error('Manage the shared release in GitHub Actions with --github');
    const release = await readJson(join(sourceRoot, 'release.json'));
    const expected = { ...release, sourceCommit: process.env.GITHUB_SHA };
    if (command === 'prepare-github') return prepareGithubRelease(release.githubRepository, expected);
    return finalizeGithubRelease(release.githubRepository, expected, flag('allow-partial'));
  }
  if (command === 'version') return setVersion();
  if (command === 'web') return deployWeb(await prepareWeb({ committedOnly: flag('committed-only') }));
  if (['desktop', 'desktop-tauri', 'desktop-lite'].includes(command)) return buildDesktopTauri();
  if (command === 'android') return buildAndroid();
  if (command === 'ios') return buildIos();
  if (command === 'publish') { if (!options.input) throw new Error('Provide --input with the completed build directory'); return publish(resolve(options.input)); }
  if (command === 'all') {
    if (process.platform === 'win32') {
      const next = await prepareWeb({ committedOnly: true, reuse: true });
      if (next.protocolChanged) { await buildDesktopTauri(next.expected); }
      if (!next.alreadyInstalled) await deployWeb(next);
      if (!next.protocolChanged) await buildDesktopTauri(next.expected);
    }
    else if (process.platform === 'darwin') { await buildDesktopTauri(); }
    else throw new Error('Run platform builds on Windows or Mac');
    return;
  }
  throw new Error(`Unknown release command: ${command}`);
}

// npm may run on the old global Node. The installer must not keep a removed
// release's node.exe open, so execute on a temporary copy of the current runtime.
if (process.platform === 'win32' && ['web', 'desktop', 'desktop-tauri', 'all'].includes(command)
    && ['24.15.0', '25.8.0'].includes(process.versions.node) && !process.env.SUMMON_RELEASE_RUNNER) {
  try {
    const relayRoot = join(sourceRoot, '.relay');
    await mkdir(relayRoot, { recursive: true });
    const runnerRoot = await mkdtemp(join(relayRoot, 'release-runner-'));
    const runner = join(runnerRoot, 'node.exe');
    try {
      const deployment = existsSync(join(dataRoot, 'config', 'deployment.json'))
        ? await readJson(join(dataRoot, 'config', 'deployment.json')).catch(() => null)
        : null;
      const candidates = [
        process.env.SUMMON_RELEASE_NODE,
        deployment?.releaseRoot && join(deployment.releaseRoot, 'runtime/node.exe'),
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Summon Bot', 'summon-runtime', 'runtime/node.exe'),
      ].filter(Boolean);
      const runtime = candidates.find(candidate => existsSync(candidate));
      if (!runtime) throw new Error('Set SUMMON_RELEASE_NODE to an installed Node runtime with the Windows TCP keepalive fix');
      await copyFile(runtime, runner);
      await run(runner, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env: { ...process.env, SUMMON_RELEASE_RUNNER: '1' } });
    } finally { await removeInside(relayRoot, runnerRoot); }
  } catch (error) { console.error(`Release runner failed: ${error.message}. Use a Node runtime with the Windows TCP keepalive fix.`); process.exitCode = 1; }
} else main().catch(error => { console.error(error.message); process.exit(1); });
