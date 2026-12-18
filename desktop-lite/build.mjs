import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = dirname(fileURLToPath(import.meta.url));
const { version, buildNumber } = JSON.parse(readFileSync(join(base, '..', 'release.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(buildNumber) || buildNumber < 1) {
  throw new Error('Invalid version or buildNumber in release.json');
}

const mac = process.platform === 'darwin' && process.arch === 'arm64';
const windows = process.platform === 'win32' && process.arch === 'x64';
if (!mac && !windows) throw new Error('Summon Bot Lite requires a macOS arm64 or Windows x64 host');
if (windows && buildNumber > 65535) throw new Error('Windows build number exceeds 16 bits');

const candidate = process.argv.includes('--candidate');
if (mac && !candidate) {
  const env = process.env;
  const signing = env.APPLE_SIGNING_IDENTITY || (env.APPLE_CERTIFICATE && env.APPLE_CERTIFICATE_PASSWORD);
  const notary = (env.APPLE_API_KEY && env.APPLE_API_ISSUER && env.APPLE_API_KEY_PATH)
    || (env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID);
  if (!signing || !notary) throw new Error('macOS releases require Apple signing and notarization credentials');
}

const unsignedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('APPLE_')));
function run(cwd, env, script, ...args) {
  const result = spawnSync(process.execPath, [join(base, script), ...args], { cwd, stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(dirname(base), unsignedEnv, 'frontend/build.mjs');
if (!statSync(join(base, 'dist/index.html')).isFile()) throw new Error('Missing Lite entry page');

// Pass the distribution only after the frontend build. A source-only cargo check needs no staged UI.
// tauri-build maps numeric SemVer build metadata to the fourth Windows version field.
const config = {
  version: windows ? `${version}+${buildNumber}` : version,
  build: { frontendDist: '../dist' },
  ...(mac && { bundle: { macOS: { bundleVersion: String(buildNumber) } } }),
};
run(base, mac && !candidate ? process.env : unsignedEnv,
  'node_modules/@tauri-apps/cli/tauri.js', 'build', '--bundles', mac ? 'app,dmg' : 'nsis',
  '--config', JSON.stringify(config), '--', '--locked');
