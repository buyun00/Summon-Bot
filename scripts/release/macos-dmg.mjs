import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Match the Developer ID Application identity provisioned by scripts/macos/signing.py.
const team = '6Y29E7PSVF';
const products = {
  'arm64-tauri': { name: 'Summon Bot', id: 'org.lin0.relay.desktop.tauri', binary: 'summon-bot-tauri' },
  'arm64-lite': { name: 'Summon Bot Lite', id: 'org.lin0.summon.lite', binary: 'summon-bot-lite' },
};

function signingPaths() {
  if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || !process.env.RUNNER_TEMP) {
    throw new Error('The macOS release gate requires a macOS Actions runner');
  }
  const dir = join(process.env.RUNNER_TEMP, 'summon-macos-signing');
  return { dir, key: join(dir, 'AuthKey.p8'), p12: join(dir, 'DeveloperID.p12'), keychain: join(dir, 'dmg.keychain-db') };
}

function prepare() {
  const { dir, key } = signingPaths();
  if (!process.env.SUMMON_ASC_PRIVATE_KEY) throw new Error('Missing SUMMON_ASC_PRIVATE_KEY');
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(key, process.env.SUMMON_ASC_PRIVATE_KEY, { mode: 0o600, flag: 'wx' });
  appendFileSync(process.env.GITHUB_OUTPUT, 'key_path=' + key + '\n');
}

// No shell, inherited CI credentials, command arguments or private tool output in errors.
function run(tool, args, { input, label = tool + ' ' + args[0], timeout = 120_000 } = {}) {
  const { HOME, TMPDIR, DEVELOPER_DIR } = process.env;
  const result = spawnSync(tool, args, {
    input, encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME, TMPDIR, DEVELOPER_DIR, LC_ALL: 'C' },
  });
  if (result.status !== 0) {
    throw new Error(label + ' failed (' + (result.error?.code || result.signal || result.status) + ')');
  }
  return result.stdout.trim();
}

// Feed one command at a time to security's stdin so passwords stay out of argv.
function keychainCommand(...args) {
  const input = args.map(arg => JSON.stringify(arg)).join(' ') + '\n';
  if (Buffer.byteLength(input) >= 4096) throw new Error('security command exceeds its input buffer');
  run('security', ['-i'], { input, label: 'security ' + args[0] });
}

function removeIdentity() {
  const { keychain, p12 } = signingPaths();
  try {
    if (existsSync(keychain)) run('security', ['delete-keychain', keychain]);
  } finally {
    rmSync(p12, { force: true });
  }
}

function cleanup() {
  const { dir } = signingPaths();
  try {
    removeIdentity();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

export function signMacDmg(dmg, arch) {
  const { key, p12, keychain } = signingPaths();
  const { APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH } = process.env;
  if (!APPLE_CERTIFICATE || !APPLE_CERTIFICATE_PASSWORD || !APPLE_API_KEY || !APPLE_API_ISSUER ||
      APPLE_API_KEY_PATH !== key || !existsSync(key)) throw new Error('Missing macOS release signing or notarization credentials');

  // Tauri deletes its own temporary keychain. Import the same identity only for
  // the final DMG and explicitly scope both lookup and signing to this keychain.
  const product = products[arch];
  const password = randomBytes(32).toString('hex');
  try {
    writeFileSync(p12, Buffer.from(APPLE_CERTIFICATE, 'base64'), { mode: 0o600, flag: 'wx' });
    keychainCommand('create-keychain', '-p', password, keychain);
    keychainCommand('unlock-keychain', '-p', password, keychain);
    keychainCommand('import', p12, '-f', 'pkcs12', '-P', APPLE_CERTIFICATE_PASSWORD, '-k', keychain, '-T', '/usr/bin/codesign');
    keychainCommand('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain);
    const identities = run('security', ['find-identity', '-v', '-p', 'codesigning', keychain]);
    const matches = [...identities.matchAll(/"(Developer ID Application: [^"\r\n]+)"/g)]
      .map(match => match[1]).filter(name => name.endsWith(' (' + team + ')'));
    if (matches.length !== 1) throw new Error('Expected one valid Summon Developer ID Application identity');
    run('codesign', ['--force', '--timestamp', '--keychain', keychain, '--sign', matches[0], '--identifier', product.id + '.dmg', dmg]);
  } finally {
    removeIdentity();
  }

  console.log('Notarizing final ' + product.name + ' disk image');
  const response = run('xcrun', ['notarytool', 'submit', dmg, '--key', key, '--key-id', APPLE_API_KEY,
    '--issuer', APPLE_API_ISSUER, '--wait', '--timeout', '40m', '--output-format', 'json'],
  { label: 'notarytool submit', timeout: 45 * 60_000 });
  let ticket;
  try { ticket = JSON.parse(response); } catch { throw new Error('Invalid notarytool response'); }
  if (ticket?.status !== 'Accepted') throw new Error('Apple did not accept the final disk image');
  run('xcrun', ['stapler', 'staple', dmg]);
}

function verifySignature(path, identifier, isApp) {
  const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
    ' and certificate leaf[subject.OU] = "' + team + '" and identifier "' + identifier + '"';
  run('codesign', ['--verify', '--strict', '--verbose=2', ...(isApp ? ['--deep'] : []), '-R', requirement, path],
    { label: 'Developer ID signature check for ' + identifier });
  run('xcrun', ['stapler', 'validate', path], { label: 'Stapled ticket check for ' + identifier });
  run('spctl', ['--assess', '--verbose=2', '--type', ...(isApp ? ['execute'] : ['open', '--context', 'context:primary-signature']), path],
    { label: 'Gatekeeper assessment for ' + identifier });
}

export function verifyMacDmg(dmg, { arch, version, buildNumber }) {
  signingPaths();
  const product = products[arch];
  verifySignature(dmg, product.id + '.dmg', false);
  const mount = mkdtempSync(join(process.env.RUNNER_TEMP, 'summon-dmg-'));
  let attached = false;
  try {
    run('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg]);
    attached = true;
    const apps = readdirSync(mount).filter(name => name.endsWith('.app'));
    const app = join(mount, product.name + '.app');
    if (apps.length !== 1 || apps[0] !== product.name + '.app' || !lstatSync(app).isDirectory()) {
      throw new Error('Expected only ' + product.name + '.app in the disk image');
    }
    verifySignature(app, product.id, true);
    const plist = join(app, 'Contents/Info.plist');
    const expected = {
      CFBundleIdentifier: product.id, CFBundleName: product.name, CFBundleExecutable: product.binary,
      CFBundleShortVersionString: version, CFBundleVersion: String(buildNumber),
    };
    for (const [field, value] of Object.entries(expected)) {
      if (run('plutil', ['-extract', field, 'raw', '-o', '-', plist]) !== value) {
        throw new Error(product.name + ' has unexpected ' + field);
      }
    }
    const binary = join(app, 'Contents/MacOS', product.binary);
    if (run('lipo', ['-archs', binary]) !== 'arm64') throw new Error('Expected an Apple Silicon executable');
  } finally {
    if (attached) {
      try { run('hdiutil', ['detach', mount]); }
      catch { run('hdiutil', ['detach', '-force', mount]); }
    }
    if (existsSync(mount)) rmdirSync(mount);
  }
  console.log('Verified signed and notarized DMG and mounted ' + product.name + ' ' + version + ' (' + buildNumber + ')');
}

if (import.meta.main) {
  if (process.argv[2] === 'prepare') prepare();
  else if (process.argv[2] === 'cleanup') cleanup();
  else throw new Error('Use prepare or cleanup');
}
